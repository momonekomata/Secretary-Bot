import { describe, expect, it } from 'vitest';
import { Store } from '../store';
import { apiRoutes } from '../webapi';
import { moreRoutes } from '../webapi-more';
import { match, type Route } from '../webapp';
import { Replies, replyId } from '../webreplies';
import { NOW } from './helpers';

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
