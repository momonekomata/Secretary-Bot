import { FunctionCallingConfigMode, GoogleGenAI, ThinkingLevel, type Content, type GenerateContentParameters, type GenerateContentResponse, type Part } from '@google/genai';
import type { Effort } from '../config';
import type { Usage } from '../models';
import { GEMINI_WEB_TOOLS, runGeminiWebTool } from './gemini-web';
import { MAX_STEPS, OUT_OF_STEPS, type Provider, type TurnRequest, type TurnResult } from './types';

/** The one SDK call the provider needs; injectable for tests. */
export type GenerateContent = (params: GenerateContentParameters) => Promise<GenerateContentResponse>;

/** How long one Gemini call may take before it's given up: chat steps, and speech (a long reply takes longer to say). */
export const GEMINI_TIMEOUT_MS = 150_000;
export const GEMINI_VOICE_TIMEOUT_MS = 180_000;

/**
 * Gives up on a call that hasn't answered in `ms`. The SDK sets no limit of its own, so one connection left hanging
 * would keep her silent, and every later message in that chat would wait behind it. The call is also asked to stop.
 */
export function withTimeout(generate: GenerateContent, ms: number, what = 'Gemini'): GenerateContent {
  return (params) => {
    const controller = new AbortController();
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new Error(`${what} didn't answer within ${Math.round(ms / 1000)} s`));
      }, ms);
    });
    const call = generate({ ...params, config: { ...params.config, abortSignal: controller.signal } });
    return Promise.race([call, late]).finally(() => clearTimeout(timer));
  };
}

export function geminiGenerate(apiKey: string): GenerateContent {
  const ai = new GoogleGenAI({ apiKey });
  return (params) => ai.models.generateContent(params);
}

/**
 * Gemini for voice: speech (TTS) and voice-note transcription. The SDK talks to the stable "v1" API by default,
 * which has no speechConfig ("Unknown name speechConfig at generation_config"); speech needs "v1beta".
 */
export function geminiVoiceGenerate(apiKey: string): GenerateContent {
  const ai = new GoogleGenAI({ apiKey, apiVersion: 'v1beta' });
  return (params) => ai.models.generateContent(params);
}

const LEVELS: Record<Effort, ThinkingLevel> = { low: ThinkingLevel.LOW, medium: ThinkingLevel.MEDIUM, high: ThinkingLevel.HIGH };

/** Responses that came through Vertex AI (marked by VertexGemini), so their cost can be told apart from the API key's. */
const viaVertex = new WeakSet<object>();
/** The model turns those responses carried (the provider sends them back as they are, within the turn). */
const vertexContents = new WeakSet<object>();
export const markVertex = (res: GenerateContentResponse) => {
  if (res && typeof res === 'object') {
    viaVertex.add(res);
    for (const c of res.candidates ?? []) if (c.content) vertexContents.add(c.content);
  }
  return res;
};

/**
 * Google's documented stand-in for a thought signature the receiving endpoint didn't make. Vertex AI and the Gemini
 * API key don't accept each other's signatures ("Corrupted thought signature"), so when a turn moves from one to the
 * other partway through a tool call, the other route's function calls carry this instead (a last resort: the model
 * loses that step's reasoning, not the call itself).
 */
export const SKIP_SIGNATURE = 'skip_thought_signature_validator';

/** `params` for one route: model turns signed by the other route get the stand-in (only those; the rest unchanged). */
export function signaturesFor(params: GenerateContentParameters, route: 'vertex' | 'key'): GenerateContentParameters {
  if (!Array.isArray(params.contents)) return params;
  let changed = false;
  const contents = (params.contents as Content[]).map((c) => {
    const signed = c && typeof c === 'object' && c.role === 'model' && c.parts?.some((p) => p.thoughtSignature);
    if (!signed || vertexContents.has(c) === (route === 'vertex')) return c;
    changed = true;
    const parts = c.parts!.map((p) => {
      if (!p.thoughtSignature) return p;
      const { thoughtSignature: _drop, ...rest } = p;
      return p.functionCall ? { ...rest, thoughtSignature: SKIP_SIGNATURE } : rest;
    });
    return { ...c, parts };
  });
  return changed ? { ...params, contents } : params;
}

export function geminiUsage(model: string, res: GenerateContentResponse): Usage {
  const m = res.usageMetadata;
  const cached = m?.cachedContentTokenCount ?? 0;
  return {
    model,
    input: Math.max(0, (m?.promptTokenCount ?? 0) + (m?.toolUsePromptTokenCount ?? 0) - cached),
    // Thinking tokens are billed as output.
    output: (m?.candidatesTokenCount ?? 0) + (m?.thoughtsTokenCount ?? 0),
    cacheRead: cached,
    via: viaVertex.has(res) ? 'vertex' : 'key',
  };
}

/** Visible text of a response (thought summaries excluded). */
export function geminiText(res: GenerateContentResponse): string {
  const parts = res.candidates?.[0]?.content?.parts ?? [];
  return parts
    .filter((p) => p.text && !p.thought)
    .map((p) => p.text)
    .join('')
    .trim();
}

/**
 * Sends a request with a thinking level; if the model rejects thinking settings, retries once without
 * them (not every Gemini model accepts every level).
 */
export async function generateWithThinking(generate: GenerateContent, params: GenerateContentParameters, effort: Effort) {
  try {
    return await generate({ ...params, config: { ...params.config, thinkingConfig: { thinkingLevel: LEVELS[effort] } } });
  } catch (e) {
    const status = (e as { status?: number }).status;
    if (status === 400 && /thinking/i.test(String((e as Error).message))) return generate(params);
    throw e;
  }
}

export class GeminiProvider implements Provider {
  constructor(private readonly generate: GenerateContent) {}

  async run(req: TurnRequest): Promise<TurnResult> {
    const userParts: Part[] = [
      ...(req.documents ?? []).map((d) => ({ inlineData: { mimeType: d.mediaType, data: d.data } })),
      ...(req.images ?? []).map((img) => ({ inlineData: { mimeType: img.mediaType, data: img.data } })),
      { text: req.userText || '(sent a photo)' },
      // Gemini has no mid-conversation system role: the per-turn note rides at the end of the user turn.
      ...(req.note ? [{ text: `\n\n[System note]\n${req.note}` }] : []),
    ];
    const contents: Content[] = [
      ...req.history.map((t) => ({ role: t.role === 'assistant' ? 'model' : 'user', parts: [{ text: t.text }] })),
      { role: 'user', parts: userParts },
    ];
    const specs = [...req.tools, ...(req.webTools ? GEMINI_WEB_TOOLS : [])];
    const webNames = new Set(GEMINI_WEB_TOOLS.map((t) => t.name));
    const tools = specs.length
      ? [{ functionDeclarations: specs.map((t) => ({ name: t.name, description: t.description, parametersJsonSchema: t.parameters })) }]
      : undefined;

    for (let step = 0; step < MAX_STEPS; step++) {
      const res = await generateWithThinking(
        this.generate,
        { model: req.model, contents, config: { systemInstruction: req.system, ...(tools ? { tools } : {}) } },
        req.effort,
      );
      req.onUsage(geminiUsage(req.model, res));

      const candidate = res.candidates?.[0];
      const reason = String(candidate?.finishReason ?? '');
      if (!candidate?.content) {
        if (res.promptFeedback?.blockReason || /SAFETY|PROHIBITED|BLOCKLIST|SPII/.test(reason)) return { text: '', refused: true };
        return { text: '' };
      }

      // Send the model's turn back unchanged: Gemini 3+ attaches thought signatures to its parts.
      contents.push(candidate.content);
      const calls = (candidate.content.parts ?? []).filter((p) => p.functionCall).map((p) => p.functionCall!);
      if (calls.length) {
        const responses = await Promise.all(
          calls.map(async (call): Promise<Part> => {
            const r =
              req.webTools && webNames.has(call.name ?? '')
                ? await runGeminiWebTool(this.generate, req.model, call.name!, call.args ?? {}, req.onUsage)
                : await req.runTool(call.name ?? '', call.args ?? {});
            return {
              functionResponse: { id: call.id, name: call.name, response: r.isError ? { error: r.content } : { output: r.content } },
            };
          }),
        );
        contents.push({ role: 'user', parts: responses });
        continue;
      }

      return { text: geminiText(res), truncated: reason === 'MAX_TOKENS', refused: /SAFETY|PROHIBITED|BLOCKLIST|SPII/.test(reason) };
    }
    // Out of tool steps: one last answer with function calling off, so the reply says what was done and what's left.
    const last = contents[contents.length - 1];
    if (last.role === 'user') last.parts = [...(last.parts ?? []), { text: OUT_OF_STEPS }];
    else contents.push({ role: 'user', parts: [{ text: OUT_OF_STEPS }] });
    const res = await generateWithThinking(
      this.generate,
      {
        model: req.model,
        contents,
        config: { systemInstruction: req.system, ...(tools ? { tools, toolConfig: { functionCallingConfig: { mode: FunctionCallingConfigMode.NONE } } } : {}) },
      },
      req.effort,
    );
    req.onUsage(geminiUsage(req.model, res));
    return { text: geminiText(res), outOfSteps: true };
  }
}
