import { describe, expect, it } from 'vitest';
import { authorized, PEER_MAX_CHARS, PeerApi, type PeerAgent } from '../peer';

const KEY = 'test-api-key-0123456789';
const CHAT = 'telegram:1000';
const AUTH = `Bearer ${KEY}`;

function setup(opts: { key?: string; chatKey?: string; reply?: (text: string) => Promise<string>; sendFails?: boolean } = {}) {
  const sent: { chatKey: string; text: string }[] = [];
  const remembered: { chatKey: string; userSide: string; botSide: string }[] = [];
  const asked: { chatKey: string; text: string; kind?: string }[] = [];
  const taken: string[] = [];
  const agent: PeerAgent = {
    botName: 'Testbot',
    reply: async (input) => {
      asked.push(input);
      return opts.reply ? opts.reply(input.text) : 'You have 2 reminders today.';
    },
    hermes: { take: (k) => (taken.push(`hermes:${k}`), []) },
    pictures: { take: (k) => (taken.push(`pictures:${k}`), []) },
  };
  const api = new PeerApi({
    key: opts.key ?? KEY,
    chatKey: opts.chatKey ?? CHAT,
    agent,
    send: async (chatKey, text) => {
      if (opts.sendFails) throw new Error('send failed');
      sent.push({ chatKey, text });
    },
    remember: (chatKey, userSide, botSide) => remembered.push({ chatKey, userSide, botSide }),
  });
  return { api, sent, remembered, asked, taken };
}

describe('authorized', () => {
  it('accepts only the exact bearer key', () => {
    expect(authorized(`Bearer ${KEY}`, KEY)).toBe(true);
    expect(authorized(`bearer  ${KEY} `, KEY)).toBe(true);
    expect(authorized(`Bearer ${KEY}x`, KEY)).toBe(false);
    expect(authorized(KEY, KEY)).toBe(false);
    expect(authorized(undefined, KEY)).toBe(false);
    expect(authorized('Bearer ', KEY)).toBe(false);
    expect(authorized('Bearer anything', '')).toBe(false);
  });
});

describe('PeerApi', () => {
  it('is off without a key or a chat', async () => {
    for (const s of [setup({ key: '' }), setup({ chatKey: '' })]) {
      expect(s.api.available).toBe(false);
      const out = await s.api.handle('GET', '/api/ping', AUTH, '');
      expect(out.status).toBe(404);
    }
  });

  it('refuses a wrong key before anything else', async () => {
    const s = setup();
    const out = await s.api.handle('POST', '/api/ask', 'Bearer wrong', JSON.stringify({ message: 'hi' }));
    expect(out.status).toBe(401);
    expect(s.asked).toHaveLength(0);
  });

  it('answers ping with the bot name', async () => {
    const out = await setup().api.handle('GET', '/api/ping', AUTH, '');
    expect(out).toEqual({ status: 200, body: { ok: true, bot: 'Testbot' } });
  });

  it('asks the agent in the owner chat, marks the message as from Hermes, and shows the exchange', async () => {
    const s = setup();
    const out = await s.api.handle('POST', '/api/ask', AUTH, JSON.stringify({ message: 'What reminders are due today?' }));
    expect(out).toEqual({ status: 200, body: { reply: 'You have 2 reminders today.' } });
    expect(s.asked).toHaveLength(1);
    expect(s.asked[0].chatKey).toBe(CHAT);
    expect(s.asked[0].kind).toBe('hermes-ask');
    expect(s.asked[0].text).toMatch(/^\[A message from Hermes Agent/);
    expect(s.asked[0].text).toMatch(/What reminders are due today\?$/);
    expect(s.taken).toEqual([`hermes:${CHAT}`, `pictures:${CHAT}`]);
    expect(s.sent).toEqual([{ chatKey: CHAT, text: '💬 Hermes asked me: What reminders are due today?\n\nYou have 2 reminders today.' }]);
  });

  it('stays quiet in the chat with show: false', async () => {
    const s = setup();
    const out = await s.api.handle('POST', '/api/ask', AUTH, JSON.stringify({ message: 'ping', show: false }));
    expect(out.status).toBe(200);
    expect(s.sent).toHaveLength(0);
  });

  it('still answers when showing the exchange fails', async () => {
    const s = setup({ sendFails: true });
    const out = await s.api.handle('POST', '/api/ask', AUTH, JSON.stringify({ message: 'ping' }));
    expect(out).toEqual({ status: 200, body: { reply: 'You have 2 reminders today.' } });
  });

  it('drops prepared Hermes tasks even when the reply fails', async () => {
    const s = setup({ reply: async () => Promise.reject(new Error('AI down')) });
    await expect(s.api.handle('POST', '/api/ask', AUTH, JSON.stringify({ message: 'ping' }))).rejects.toThrow('AI down');
    expect(s.taken).toEqual([`hermes:${CHAT}`, `pictures:${CHAT}`]);
  });

  it('posts a message to the owner chat and keeps it in the history', async () => {
    const s = setup();
    const out = await s.api.handle('POST', '/api/message', AUTH, JSON.stringify({ text: 'The backup finished.' }));
    expect(out).toEqual({ status: 200, body: { ok: true } });
    expect(s.sent).toEqual([{ chatKey: CHAT, text: '📨 From Hermes:\nThe backup finished.' }]);
    expect(s.remembered).toHaveLength(1);
    expect(s.remembered[0].chatKey).toBe(CHAT);
    expect(s.remembered[0].botSide).toMatch(/The backup finished\.$/);
    expect(s.asked).toHaveLength(0);
  });

  it('rejects bad bodies and unknown calls', async () => {
    const s = setup();
    expect((await s.api.handle('POST', '/api/ask', AUTH, 'not json')).status).toBe(400);
    expect((await s.api.handle('POST', '/api/ask', AUTH, '[1]')).status).toBe(400);
    expect((await s.api.handle('POST', '/api/ask', AUTH, JSON.stringify({ message: '   ' }))).status).toBe(400);
    expect((await s.api.handle('POST', '/api/message', AUTH, JSON.stringify({ message: 'wrong field' }))).status).toBe(400);
    expect((await s.api.handle('POST', '/api/ask', AUTH, JSON.stringify({ message: 'x'.repeat(PEER_MAX_CHARS + 1) }))).status).toBe(413);
    expect((await s.api.handle('GET', '/api/ask', AUTH, '')).status).toBe(404);
    expect((await s.api.handle('POST', '/api/other', AUTH, '{}')).status).toBe(404);
    expect(s.asked).toHaveLength(0);
    expect(s.sent).toHaveLength(0);
  });
});
