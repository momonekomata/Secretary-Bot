import { afterEach, describe, expect, it, vi } from 'vitest';
import { Channels } from '../channel';
import { Telegram } from '../telegram';
import { Store } from '../store';
import { apiRoutes } from '../webapi';
import { moreRoutes } from '../webapi-more';
import { match, type Route } from '../webapp';
import { appChatCopy, Replies, replyId } from '../webreplies';
import { NOW, testConfig } from './helpers';

/** Made-up messages only. */
const chat = 'telegram:1';

describe('replies kept for the app', () => {
  it('keeps a reply under its id while it is written and after, for the same chat only', async () => {
    const replies = new Replies();
    let finish!: (v: { text: string }) => void;
    const turn = replies.keep(chat, 'abc-12345', () => new Promise<{ text: string }>((r) => (finish = r)));
    expect(replies.get(chat, 'abc-12345')).toEqual({ pending: true });
    finish({ text: 'Logged ฿555 at the coffee shop ☕' });
    await turn;
    expect(replies.get(chat, 'abc-12345')).toEqual({ text: 'Logged ฿555 at the coffee shop ☕' });
    expect(() => replies.get('telegram:2', 'abc-12345')).toThrow('No such message');
    expect(() => replies.get(chat, 'never-sent-1')).toThrow('No such message');
  });

  it('keeps a failed turn as its error, forgets old replies, and ignores odd ids', async () => {
    let clock = 0;
    const replies = new Replies(() => clock);
    await expect(replies.keep(chat, 'fails-0001', async () => Promise.reject(new Error('AI is down')))).rejects.toThrow('AI is down');
    expect(() => replies.get(chat, 'fails-0001')).toThrow('AI is down');
    await replies.keep(chat, 'old-00001', async () => 'hi');
    clock += 16 * 60_000;
    await replies.keep(chat, 'new-00001', async () => 'hello');
    expect(() => replies.get(chat, 'old-00001')).toThrow('No such message');
    expect(replies.get(chat, 'new-00001')).toBe('hello');
    expect(replyId('../../etc')).toBeNull();
    expect(replyId(42)).toBeNull();
    expect(replyId('1b4e28ba-2fa1-11d2-883f-0016d3cca427')).toBe('1b4e28ba-2fa1-11d2-883f-0016d3cca427');
  });

  it('lets the app collect a chat or photo reply whose request was lost', async () => {
    const store = new Store(null);
    const replies = new Replies();
    const chatFn = async (_c: string, text: string, _f?: string, images?: unknown[]) => ({ text: `Got "${text}"${images ? ' with a photo' : ''}`, pictures: [] });
    const routes: Route[] = [
      ...apiRoutes({ cfg: { timezone: 'Asia/Bangkok', wanikaniToken: '', weather: { defaultCity: 'Bangkok', aqiAlert: null } }, store, botName: () => 'Runa', now: () => NOW, chat: chatFn, replies }),
      ...moreRoutes({ cfg: { timezone: 'Asia/Bangkok', defaultModel: 'x', defaultEffort: 'medium', schedule: {} as never, news: { defaultTopics: [] } as never, anthropicKey: '', geminiKey: '', botName: 'Runa' }, store, botName: () => 'Runa', agent: { spentToday: () => 0, limits: () => ({}) as never }, chat: chatFn, replies }),
    ];
    const call = async (method: Route['method'], path: string, body: Record<string, unknown> = {}) => {
      for (const r of routes) {
        const params = r.method === method ? match(r.path, path) : null;
        if (params) {
          try {
            return { status: 200, json: (await r.run({ user: { userId: '1', chatKey: chat }, params, body, query: new URLSearchParams() })).json };
          } catch (e) {
            return { status: (e as { status: number }).status, json: null };
          }
        }
      }
      throw new Error('no route');
    };
    await call('POST', '/chat', { id: 'text-0001', text: 'coffee 555' });
    expect((await call('GET', '/chat/reply/text-0001')).json).toMatchObject({ text: 'Got "coffee 555"' });
    await call('POST', '/chat/photo', { id: 'photo-0001', text: 'receipt', images: [{ mediaType: 'image/jpeg', data: 'AAAA' }] });
    expect((await call('GET', '/chat/reply/photo-0001')).json).toMatchObject({ text: 'Got "receipt" with a photo' });
    expect((await call('GET', '/chat/reply/lost-00001')).status).toBe(404);
  });
});

describe('silent copies of app chats in Telegram', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('posts both sides, noting photos and drawn pictures', () => {
    expect(appChatCopy({ text: 'coffee for the team', photos: 1, reply: 'Logged ฿555 ☕', pictures: 0, botName: 'Runa' })).toBe(
      '📱 From the app\nYou: 📷×1 coffee for the team\n\nRuna: Logged ฿555 ☕',
    );
    expect(appChatCopy({ text: 'draw yourself', photos: 0, reply: 'Here I am!', pictures: 2, botName: 'Runa' })).toContain('Runa: Here I am! (🖼️ 2 in the app)');
  });

  it('sends without a sound in Telegram, and not at all where that is not possible', async () => {
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal('fetch', async (_u: string, init: RequestInit) => (bodies.push(JSON.parse(String(init.body))), Response.json({ ok: true, result: {} })));
    const channels = new Channels();
    channels.add(new Telegram({ ...testConfig().telegram, token: 't', apiUrl: '' }, {} as never, () => undefined));
    channels.add({ prefix: 'line', send: async () => void bodies.push({ line: true }) });
    expect(await channels.sendSilently('telegram:1', 'copy')).toBe(true);
    expect(bodies).toEqual([{ chat_id: '1', text: 'copy', disable_notification: true }]);
    expect(await channels.sendSilently('line:U1', 'copy')).toBe(false);
    await channels.send('telegram:1', 'a reminder');
    expect(bodies.at(-1)).toEqual({ chat_id: '1', text: 'a reminder' }); // other messages still ring
  });

  it('can be turned off in the app (Telegram sign-ins only)', async () => {
    const store = new Store(null);
    const routes = moreRoutes({ cfg: { timezone: 'Asia/Bangkok', defaultModel: 'x', defaultEffort: 'medium', schedule: {} as never, news: { defaultTopics: [] } as never, anthropicKey: '', geminiKey: '', botName: 'Runa' }, store, botName: () => 'Runa', agent: { spentToday: () => 0, limits: () => ({}) as never } });
    const run = (method: Route['method'], path: string, chatKey: string, body: Record<string, unknown> = {}) =>
      routes.find((r) => r.method === method && r.path === path)!.run({ user: { userId: '1', chatKey }, params: {}, body, query: new URLSearchParams() });
    const view = async (chatKey: string) => ((await run('GET', '/settings', chatKey)).json as { appChatCopies: boolean | null }).appChatCopies;
    expect(await view(chat)).toBe(true);
    await run('PUT', '/app-chat-copies', chat, { on: false });
    expect(store.settings().appChatCopies).toBe(false);
    expect(await view(chat)).toBe(false);
    expect(await view('line:U1')).toBeNull();
    expect(() => run('PUT', '/app-chat-copies', chat, { on: 'yes' })).toThrow('on: true or false');
    await run('PUT', '/app-chat-copies', chat, { on: true });
    expect(store.settings().appChatCopies).toBeUndefined();
  });
});
