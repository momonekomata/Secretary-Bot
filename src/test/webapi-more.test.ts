import { describe, expect, it } from 'vitest';
import { Pictures } from '../pictures';
import { Store } from '../store';
import { match, type Route } from '../webapp';
import { moreRoutes, type MoreDeps } from '../webapi-more';
import { NOW } from './helpers';

/** Made-up data only. Calls the routes directly (sign-in and HTTP are covered in webapp.test.ts). */
const PNG = Buffer.from('89504e470d0a1a0a', 'hex');
const user = { userId: '1', chatKey: 'telegram:1' };

function setup(extra: Partial<MoreDeps> = {}) {
  const store = new Store(null);
  let drawn = 0;
  const pictures = new Pictures({
    generate: async () => ({ candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: PNG.toString('base64') } }] }, finishReason: 'STOP' }], usageMetadata: {} }) as never,
    listModels: async () => [{ name: 'models/gemini-x-flash-image', actions: ['generateContent'] }],
    store,
    dataDir: '',
    priceUsd: 0.04,
    guard: () => void drawn++,
    onUsage: () => undefined,
  });
  const chats: unknown[][] = [];
  const routes = moreRoutes({
    cfg: { timezone: 'Asia/Bangkok', defaultModel: 'gemini-3.8-flash', defaultEffort: 'medium', schedule: { briefing: '07:30' } as never, news: { defaultTopics: ['AI'] } as never, anthropicKey: '', geminiKey: 'g', botName: 'Runa' },
    store,
    botName: () => store.settings().botName ?? 'Runa',
    agent: { spentToday: () => 0.05, limits: () => ({ all: { warnUsd: null, capUsd: 3, from: { warnUsd: 'env', capUsd: 'env' } }, gemini: { warnUsd: null, capUsd: null, from: { warnUsd: 'env', capUsd: 'env' } }, claude: { warnUsd: null, capUsd: null, from: { warnUsd: 'env', capUsd: 'env' } } }) },
    pictures,
    chat: async (...a) => {
      chats.push(a);
      return { text: 'Logged!', pictures: [] };
    },
    now: () => NOW,
    ...extra,
  });
  const call = async (method: Route['method'], path: string, body: Record<string, unknown> = {}) => {
    for (const r of routes) {
      const params = r.method === method ? match(r.path, path) : null;
      if (params) {
        try {
          return { status: 200, ...(await r.run({ user, params, body, query: new URLSearchParams() })) };
        } catch (e) {
          return { status: (e as { status?: number }).status ?? 500, json: { error: (e as Error).message } };
        }
      }
    }
    throw new Error(`no route ${method} ${path}`);
  };
  return { store, pictures, call, chats, drawn: () => drawn };
}

describe('Runa page API', () => {
  it('edits the character sheet, personality, name, voice, preferences and memories', async () => {
    const { store, call } = setup();
    expect((await call('PUT', '/character', { section: 'likes', action: 'add', text: 'sweet potatoes' })).json).toEqual({ character: { likes: ['sweet potatoes'] } });
    expect((await call('PUT', '/character', { section: 'birthday', action: 'set', text: '3 March' })).json).toMatchObject({ character: { birthday: ['03-03'] } });
    expect((await call('PUT', '/character', { section: 'wings', action: 'add', text: 'x' })).status).toBe(400);
    await call('PUT', '/character', { section: 'likes', action: 'remove', number: 1 });
    expect(store.settings().character).toEqual({ birthday: ['03-03'] });

    await call('PUT', '/persona', { key: 'butler' });
    expect(store.settings().personaKey).toBe('butler');
    expect((await call('PUT', '/persona', { custom: 'short' })).status).toBe(400);
    await call('PUT', '/persona', { custom: 'A cheerful shiba-inu girl who calls me master.' });
    expect(store.settings()).toMatchObject({ personaKey: 'custom', persona: 'A cheerful shiba-inu girl who calls me master.' });
    await call('PUT', '/name', { name: 'Mali' });
    expect(store.settings().botName).toBe('Mali');

    expect((await call('PUT', '/voice', { voice: 'nobody' })).status).toBe(400);
    await call('PUT', '/voice', { replies: 'always', voice: 'leda', th: 'Leda', ja: 'Autonoe', style: 'cheerful' });
    expect(store.settings()).toMatchObject({ voiceReplies: 'always', ttsVoice: 'Leda', ttsVoiceByLang: { th: 'Leda', ja: 'Autonoe' }, speakingStyle: 'cheerful' });
    await call('PUT', '/voice', { ja: null });
    expect(store.settings().ttsVoiceByLang).toEqual({ th: 'Leda' });

    await call('POST', '/preferences', { text: 'Use emoji' });
    await call('POST', '/preferences', { text: 'use emoji' }); // no duplicate
    expect(store.settings().preferences).toEqual(['Use emoji']);
    await call('DELETE', '/preferences/0');
    expect(store.settings().preferences).toEqual([]);
    const m = store.addMemory('telegram:1', 'Sister: Ploy');
    expect((await call('DELETE', `/memories/${m.id}`)).status).toBe(200);
    expect((await call('GET', '/runa')).json).toMatchObject({ botName: 'Mali', memories: [], personas: expect.arrayContaining([expect.objectContaining({ key: 'butler' })]) });
  });

  it('draws into the gallery, serves a picture, makes it the look, and deletes it', async () => {
    const { pictures, call, drawn } = setup();
    expect((await call('POST', '/pictures', { scene: '' })).status).toBe(400);
    const made = await call('POST', '/pictures', { scene: 'at the beach' });
    expect(made.status).toBe(201);
    const id = (made.json as { item: { id: string; scene: string } }).item.id;
    expect((made.json as { item: { scene: string } }).item.scene).toBe('at the beach');
    expect(drawn()).toBe(1); // the daily-limit check ran
    expect((await call('GET', `/pictures/${id}`)).file).toEqual({ data: PNG, type: 'image/png' });
    expect(pictures.hasReference).toBe(false);
    await call('POST', `/pictures/${id}/reference`);
    expect(pictures.hasReference).toBe(true);
    expect((await call('GET', '/runa')).json).toMatchObject({ pictures: { reference: true, gallery: [expect.objectContaining({ id })] } });
    expect((await call('DELETE', `/pictures/${id}`)).status).toBe(200);
    expect(pictures.gallery()).toEqual([]);
    expect((await call('GET', `/pictures/${id}`)).status).toBe(404);
  });
});

describe('Settings API', () => {
  it('changes model and effort, sets and clears limits, edits news topics, and shows 30 days of costs', async () => {
    const { store, call } = setup();
    expect((await call('PUT', '/model', { model: 'claude-opus-5-5' })).status).toBe(400); // no Claude key
    expect((await call('PUT', '/model', { model: 'gemini-4-argon' })).status).toBe(200);
    expect((await call('PUT', '/effort', { effort: 'extreme' })).status).toBe(400);
    await call('PUT', '/effort', { effort: 'high' });
    expect(store.settings()).toMatchObject({ model: 'gemini-4-argon', effort: 'high' });

    await call('PUT', '/limits/gemini', { warnUsd: 0.2, capUsd: null });
    expect(store.settings().limits).toEqual({ gemini: { warnUsd: 0.2, capUsd: null } });
    expect((await call('PUT', '/limits/gemini', { capUsd: -1 })).status).toBe(400);
    await call('PUT', '/limits/gemini', { warnUsd: 'env', capUsd: 'env' });
    expect(store.settings().limits).toBeUndefined();

    await call('POST', '/topics', { topic: 'Japan' });
    expect(store.settings().newsTopics).toEqual(['AI', 'Japan']);
    await call('DELETE', '/topics/0');
    expect(store.settings().newsTopics).toEqual(['Japan']);

    store.addUsage({ ts: '2026-11-06T05:00:00Z', kind: 'chat', model: 'gemini-3.8-flash', input: 1, output: 1, cacheRead: 0, cacheWrite: 0, webSearches: 0, cost: 0.03 });
    store.addUsage({ ts: '2026-11-07T05:00:00Z', kind: 'picture', model: 'x-image', input: 0, output: 0, cacheRead: 0, cacheWrite: 0, webSearches: 0, cost: 0.04 });
    const s = (await call('GET', '/settings')).json as { usage: { days: { day: string; cost: number }[]; byKind: { kind: string }[] }; models: { id: string; available: boolean }[]; limits: { scope: string; spent: number }[] };
    expect(s.usage.days).toHaveLength(30);
    expect(s.usage.days.at(-1)).toEqual({ day: '2026-11-07', cost: 0.04 });
    expect(s.usage.byKind.map((k) => k.kind)).toEqual(['picture', 'chat']);
    expect(s.models.find((m) => m.id === 'claude-opus-5-5')!.available).toBe(false);
    expect(s.limits.map((l) => l.scope)).toEqual(['all', 'gemini', 'claude']);
  });

  it('downloads the export, and status says when it is not available', async () => {
    const { call } = setup({ exportZip: () => ({ name: 'x.zip', data: Buffer.from('PK') }) });
    expect((await call('GET', '/export')).file).toEqual({ data: Buffer.from('PK'), type: 'application/zip' });
    expect((await call('GET', '/status')).status).toBe(503);
  });
});

describe('Chat API', () => {
  it('shows the shared history and sends photos (only real images) with the message', async () => {
    const { store, call, chats } = setup();
    store.appendExchange('telegram:1', 'hi', 'hello!', 40);
    expect((await call('GET', '/chat/history')).json).toEqual({ turns: [{ role: 'user', text: 'hi' }, { role: 'assistant', text: 'hello!' }] });
    expect((await call('POST', '/chat/photo', { images: [{ mediaType: 'text/html', data: 'PGh0bWw+' }] })).status).toBe(400);
    const r = await call('POST', '/chat/photo', { text: 'lunch', images: [{ mediaType: 'image/jpeg', data: 'AAAA' }] });
    expect(r.json).toEqual({ text: 'Logged!', pictures: [] });
    expect(chats[0]).toEqual(['telegram:1', 'lunch', undefined, [{ mediaType: 'image/jpeg', data: 'AAAA' }]]);
  });
});
