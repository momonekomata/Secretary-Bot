import { afterEach, describe, expect, it, vi } from 'vitest';
import type { GenerateContentResponse } from '@google/genai';
import { Agent } from '../agent';
import { withTimeout, type GenerateContent } from '../llm/gemini';
import type { Provider } from '../llm/types';
import { VertexGemini } from '../llm/vertex';
import { Store } from '../store';
import { Telegram } from '../telegram';
import { NOW, testConfig } from './helpers';

/** A fetch that never answers, until the call's signal gives up on it. */
const hangingFetch = (_input: unknown, init?: RequestInit) =>
  new Promise<Response>((_, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal!.reason)));

describe('A connection left hanging does not keep her silent', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('gives up on a Telegram call that never answers, and the retry gets through', async () => {
    let calls = 0;
    vi.stubGlobal('fetch', (input: unknown, init?: RequestInit) => (calls++ === 0 ? hangingFetch(input, init) : Promise.resolve(Response.json({ ok: true, result: {} }))));
    const logs: string[] = [];
    const tg = new Telegram({ ...testConfig().telegram, token: 't', apiUrl: '' }, {} as never, (...a) => logs.push(a.join(' ')));
    tg.retryMs = [0];
    tg.timeoutMs = 30;
    await tg.send('1', 'hi');
    expect(calls).toBe(2);
    expect(logs[0]).toContain('Telegram sendMessage: no answer within');
  });

  it('ends a stuck poll with an error, so the poll loop starts a new one', async () => {
    vi.stubGlobal('fetch', hangingFetch);
    const tg = new Telegram({ ...testConfig().telegram, token: 't', apiUrl: '' }, {} as never, () => undefined);
    tg.timeoutMs = 30;
    tg.pollSeconds = 0;
    await expect((tg as unknown as { call: (m: string, b: unknown) => Promise<unknown> }).call('getUpdates', {})).rejects.toThrow(/getUpdates: no answer within/);
  });

  it('gives up on a Gemini call that never answers, and asks it to stop', async () => {
    let signal: AbortSignal | undefined;
    const stuck: GenerateContent = (p) => {
      signal = p.config?.abortSignal;
      return new Promise(() => undefined);
    };
    await expect(withTimeout(stuck, 20)({ model: 'm', contents: 'hi' })).rejects.toThrow("Gemini didn't answer within 0 s");
    expect(signal?.aborted).toBe(true);
    const quick: GenerateContent = async () => ({ text: 'ok' }) as GenerateContentResponse;
    expect((await withTimeout(quick, 1000)({ model: 'm', contents: 'hi', config: { temperature: 1 } })).text).toBe('ok');
  });

  it('uses the API key when Vertex AI does not answer in time', async () => {
    const setup = { keyFile: 'k.json', project: 'p', location: 'global' };
    const logs: string[] = [];
    const vertex = new VertexGemini(setup, (...a) => logs.push(a.join(' ')), { models: { generateContent: () => new Promise(() => undefined) } } as never);
    const res = await vertex.generate(async () => ({ text: 'from the key' }) as GenerateContentResponse, 20)({ model: 'm', contents: 'hi' });
    expect(res.text).toBe('from the key');
    expect(logs[0]).toContain("Vertex AI didn't answer within");
  });

  it('answers the next message in a chat even if the one before it is stuck', async () => {
    let n = 0;
    const provider: Provider = {
      run: () => (n++ === 0 ? new Promise(() => undefined) : Promise.resolve({ text: 'answer to the second message' })),
    };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const agent = new Agent(testConfig(), new Store(null), { gemini: provider }, null, () => NOW);
    agent.lockWaitMs = 30;
    void agent.reply({ chatKey: 'telegram:1', text: 'list my subscriptions' });
    expect(await agent.reply({ chatKey: 'telegram:1', text: 'hello?' })).toContain('answer to');
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('still running'));
    warn.mockRestore();
  });
});

describe('Slow replies are logged', () => {
  it('says how long, how many AI calls by which route, and which tools, without the message', async () => {
    const { slowTurnLine } = await import('../agent');
    expect(slowTurnLine('telegram:1', 10_000, 0, ['vertex'], [])).toBeNull();
    expect(slowTurnLine('telegram:1', 300_000, 2_000, ['vertex', 'vertex', 'key'], ['money_insights 0.4 s', 'subscription_set 1.6 s'])).toBe(
      'Agent: slow reply in telegram:1: 300 s (AI 298 s over 3 call(s): vertex 2, key 1; tools 2 s: money_insights 0.4 s, subscription_set 1.6 s)',
    );
  });
});

describe('Vertex AI that hangs', () => {
  const setup = { keyFile: 'k.json', project: 'p', location: 'global' };
  const key: GenerateContent = async () => ({ text: 'from the key' }) as GenerateContentResponse;

  it('gets a shorter first try when the API key backs it up, then is skipped for a while', async () => {
    let vertexCalls = 0;
    const logs: string[] = [];
    const vertex = new VertexGemini(setup, (...a) => logs.push(a.join(' ')), { models: { generateContent: () => (vertexCalls++, new Promise(() => undefined)) } } as never);
    let clock = 1_000_000;
    vertex.now = () => clock;
    vertex.firstTryMs = 20;
    const gen = vertex.generate(key, 60_000);
    expect((await gen({ model: 'm', contents: 'hi' })).text).toBe('from the key'); // gave up after 20 ms, not 60 s
    expect(logs.some((l) => l.includes('using the Gemini API key for the next 10 min'))).toBe(true);
    expect((await gen({ model: 'm', contents: 'hi' })).text).toBe('from the key');
    expect(vertexCalls).toBe(1); // skipped while paused
    clock += 10 * 60_000 + 1;
    await gen({ model: 'm', contents: 'hi' });
    expect(vertexCalls).toBe(2); // tried again afterwards
  });

  it('is not skipped after a request it refused, only after an outage', async () => {
    const refused = Object.assign(new Error('Invalid thought signature.'), { status: 400 });
    expect(VertexGemini.isOutage(refused)).toBe(false);
    expect(VertexGemini.isOutage(Object.assign(new Error('busy'), { status: 503 }))).toBe(true);
    expect(VertexGemini.isOutage(Object.assign(new Error('quota'), { status: 429 }))).toBe(true);
    expect(VertexGemini.isOutage(new Error('fetch failed'))).toBe(true);
    let vertexCalls = 0;
    const vertex = new VertexGemini(setup, () => undefined, { models: { generateContent: () => (vertexCalls++, Promise.reject(refused)) } } as never);
    const gen = vertex.generate(key);
    await gen({ model: 'm', contents: 'hi' });
    await gen({ model: 'm', contents: 'hi' });
    expect(vertexCalls).toBe(2);
    expect(vertex.pausedUntil).toBe(0);
  });

  it('keeps its whole time limit when there is no backup', async () => {
    const vertex = new VertexGemini(setup, () => undefined, { models: { generateContent: () => new Promise(() => undefined) } } as never);
    vertex.firstTryMs = 10;
    const started = Date.now();
    await expect(vertex.generate(null, 60)({ model: 'm', contents: 'hi' })).rejects.toThrow("Vertex AI didn't answer");
    expect(Date.now() - started).toBeGreaterThanOrEqual(55);
  });
});

describe('Where a Vertex AI call that hangs was stuck', () => {
  const setup = { keyFile: 'k.json', project: 'p', location: 'global' };
  afterEach(() => vi.unstubAllGlobals());

  it('names the stage: the sign-in, the answer, or reading it', async () => {
    const { stageNote } = await import('../llm/vertex');
    expect(stageNote({ start: 0 })).toBe('stuck before the request was sent (getting the Google sign-in token)');
    expect(stageNote({ start: 0, sent: 400 })).toBe('request sent at 0.4 s, no answer from Vertex AI after that');
    expect(stageNote({ start: 0, sent: 400, headers: 1500, status: 200 })).toBe("Vertex AI started answering at 1.5 s (HTTP 200), but the rest of the answer didn't arrive");
  });

  it('adds the stage to the time-out in the log', async () => {
    const { stagedFetch } = await import('../llm/vertex');
    vi.stubGlobal('fetch', hangingFetch);
    const run = async (generateContent: () => Promise<unknown>) => {
      const logs: string[] = [];
      const vertex = new VertexGemini(setup, (...a) => logs.push(a.join(' ')), { models: { generateContent } } as never);
      vertex.firstTryMs = 20;
      await vertex.generate(async () => ({ text: 'key' }) as GenerateContentResponse)({ model: 'm', contents: 'hi' });
      return logs[0];
    };
    expect(await run(() => new Promise(() => undefined))).toContain("didn't answer within 0 s: stuck before the request was sent");
    expect(await run(async () => stagedFetch('https://aiplatform.test/x', { signal: AbortSignal.timeout(1000) }))).toMatch(/didn't answer within 0 s: request sent at 0(\.\d)? s, no answer from Vertex AI/);
  });

  it('the SDK sends its requests through the fetch it is given', async () => {
    const { GoogleGenAI } = await import('@google/genai');
    const urls: string[] = [];
    const fake: typeof fetch = async (input) => {
      urls.push(String(input instanceof Request ? input.url : input));
      return Response.json({ candidates: [{ content: { role: 'model', parts: [{ text: 'ok' }] } }] });
    };
    const ai = new GoogleGenAI({ apiKey: 'test', httpOptions: { fetch: fake } });
    expect((await ai.models.generateContent({ model: 'gemini-3.8-flash', contents: 'hi' })).text).toBe('ok');
    expect(urls).toHaveLength(1);
  });
});
