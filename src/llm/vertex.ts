import { AsyncLocalStorage } from 'node:async_hooks';
import { existsSync, readFileSync } from 'node:fs';
import { GoogleGenAI } from '@google/genai';
import type { Config } from '../config';
import { GEMINI_TIMEOUT_MS, markVertex, withTimeout, type GenerateContent } from './gemini';

/**
 * Gemini through Vertex AI (Google Cloud), so usage goes on the Google Cloud bill, where trial or Cloud credits
 * apply (the Gemini API key from AI Studio isn't covered by them). It needs a service-account key file.
 */
export interface VertexSetup {
  keyFile: string;
  project: string;
  location: string;
}

/** The Vertex AI settings when the key file is there (project from the key unless VERTEX_PROJECT is set), else null. */
export function vertexSetup(cfg: Config['vertex']): VertexSetup | null {
  if (!cfg.enabled || !existsSync(cfg.keyFile)) return null;
  let project = cfg.project;
  if (!project) {
    try {
      project = String(JSON.parse(readFileSync(cfg.keyFile, 'utf8')).project_id ?? '');
    } catch {
      throw new Error(`${cfg.keyFile} is not a readable Google Cloud service-account key (JSON).`);
    }
  }
  if (!project) throw new Error(`No Google Cloud project: set VERTEX_PROJECT, or use a service-account key that has project_id.`);
  return { keyFile: cfg.keyFile, project, location: cfg.location || 'global' };
}

/** How far one Vertex AI call got: when it started, when the request went out, when the answer's headers came. */
export interface CallStages {
  start: number;
  sent?: number;
  headers?: number;
  status?: number;
}
const stages = new AsyncLocalStorage<CallStages>();

/** The Vertex client's fetch: notes when the request goes out and when the answer starts, for the log on a hang. */
export const stagedFetch: typeof fetch = async (input, init) => {
  const st = stages.getStore();
  if (st) st.sent = Date.now();
  const res = await fetch(input, init);
  if (st) {
    st.headers = Date.now();
    st.status = res.status;
  }
  return res;
};

/**
 * Where a call that didn't answer was stuck. The SDK gets a Google sign-in token before it sends the request (that part
 * isn't covered by its own abort signal), then waits for Vertex AI's answer, then reads it.
 */
export function stageNote(st: CallStages): string {
  const at = (t: number) => `${Math.round((t - st.start) / 100) / 10} s`;
  if (!st.sent) return 'stuck before the request was sent (getting the Google sign-in token)';
  if (!st.headers) return `request sent at ${at(st.sent)}, no answer from Vertex AI after that`;
  return `Vertex AI started answering at ${at(st.headers)} (HTTP ${st.status}), but the rest of the answer didn't arrive`;
}

export class VertexGemini {
  private readonly ai: GoogleGenAI;
  /** Calls that failed on Vertex AI today and went to the AI Studio key instead. */
  fallbacks = 0;
  private fallbackDay = '';
  lastError = '';
  /**
   * With the API key as backup, a Vertex AI call gets this long before the key is asked instead (a normal Flash reply
   * takes seconds; one that hangs would otherwise use up the whole limit before the backup is even tried).
   */
  firstTryMs = 60_000;
  /** After Vertex AI hangs or is down, calls go straight to the API key for this long, then Vertex is tried again. */
  pauseMs = 10 * 60_000;
  /** Until when Vertex AI is skipped (ms since 1970); 0 when it isn't. */
  pausedUntil = 0;
  now: () => number = Date.now;

  constructor(
    readonly setup: VertexSetup,
    private readonly log: (...a: unknown[]) => void = console.log,
    ai?: GoogleGenAI,
  ) {
    this.ai = ai ?? new GoogleGenAI({ vertexai: true, project: setup.project, location: setup.location, googleAuthOptions: { keyFilename: setup.keyFile }, httpOptions: { fetch: stagedFetch } });
  }

  /**
   * Gemini via Vertex AI; if a call fails there (or doesn't answer within `firstTryMs`, `timeoutMs` without a backup)
   * and `fallback` (the AI Studio key) is set, that call uses it instead. After an outage, Vertex is skipped for a while.
   */
  generate(fallback: GenerateContent | null, timeoutMs = GEMINI_TIMEOUT_MS, firstTryMs?: number): GenerateContent {
    return async (params) => {
      if (fallback && this.now() < this.pausedUntil) return fallback(params);
      const limit = fallback ? Math.min(timeoutMs, firstTryMs ?? this.firstTryMs) : timeoutMs;
      const st: CallStages = { start: Date.now() };
      try {
        return markVertex(await stages.run(st, () => withTimeout((p) => this.ai.models.generateContent(p), limit, 'Vertex AI')(params)));
      } catch (err) {
        // A time-out says where the call was stuck (the sign-in, Vertex AI's answer, or reading it).
        const e = /didn't answer within/.test(String((err as Error)?.message)) ? new Error(`${(err as Error).message}: ${stageNote(st)}`) : err;
        if (!fallback) throw e;
        this.noteFallback(e);
        if (VertexGemini.isOutage(e)) this.pause();
        return fallback(params);
      }
    };
  }

  /**
   * A time-out, a network error, a rate limit or a server error: Vertex AI itself isn't answering. Not a request it
   * refused (a 400 such as "Invalid thought signature" after a reply came from the key), which the next call may not hit.
   */
  static isOutage(e: unknown): boolean {
    const status = Number((e as { status?: unknown })?.status ?? (e as { code?: unknown })?.code);
    if (/didn't answer within/.test(String((e as Error)?.message ?? ''))) return true;
    return !Number.isFinite(status) || status === 0 || status === 429 || status >= 500;
  }

  private pause() {
    if (this.now() < this.pausedUntil) return;
    this.pausedUntil = this.now() + this.pauseMs;
    this.log(`Vertex AI isn't answering: using the Gemini API key for the next ${Math.round(this.pauseMs / 60_000)} min, then trying Vertex AI again.`);
  }

  private noteFallback(e: unknown) {
    const day = new Date().toISOString().slice(0, 10);
    if (day !== this.fallbackDay) {
      this.fallbackDay = day;
      this.fallbacks = 0;
    }
    this.fallbacks++;
    this.lastError = String((e as Error)?.message ?? e).slice(0, 300);
    // The first few each day go to the log; /status shows the count and the last error.
    if (this.fallbacks <= 3) this.log('Vertex AI call failed, used the Gemini API key instead:', this.lastError);
  }

  /** A free check that Vertex AI answers with this key (counting tokens costs nothing). */
  async check(model: string): Promise<void> {
    await this.ai.models.countTokens({ model, contents: 'hi' });
  }
}
