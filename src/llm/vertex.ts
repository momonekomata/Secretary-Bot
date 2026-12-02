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
    this.ai = ai ?? new GoogleGenAI({ vertexai: true, project: setup.project, location: setup.location, googleAuthOptions: { keyFilename: setup.keyFile } });
  }

  /**
   * Gemini via Vertex AI; if a call fails there (or doesn't answer within `firstTryMs`, `timeoutMs` without a backup)
   * and `fallback` (the AI Studio key) is set, that call uses it instead. After an outage, Vertex is skipped for a while.
   */
  generate(fallback: GenerateContent | null, timeoutMs = GEMINI_TIMEOUT_MS, firstTryMs?: number): GenerateContent {
    return async (params) => {
      if (fallback && this.now() < this.pausedUntil) return fallback(params);
      const limit = fallback ? Math.min(timeoutMs, firstTryMs ?? this.firstTryMs) : timeoutMs;
      try {
        return markVertex(await withTimeout((p) => this.ai.models.generateContent(p), limit, 'Vertex AI')(params));
      } catch (e) {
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
