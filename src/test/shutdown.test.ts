import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { InFlight, inflight } from '../inflight';
import { Telegram } from '../telegram';
import { testConfig } from './helpers';

afterEach(() => vi.unstubAllGlobals());

describe('waiting for unfinished work on a stop', () => {
  it('waits until everything running has finished', async () => {
    const f = new InFlight();
    expect(await f.drain(10)).toBe(true);
    let finish = () => {};
    void f.track('reply', new Promise<void>((r) => (finish = r)));
    void f.track('job', Promise.reject(new Error('failed jobs count as finished')).catch(() => undefined));
    expect(f.size).toBeGreaterThanOrEqual(1);
    setTimeout(() => finish(), 20);
    expect(await f.drain(2000)).toBe(true);
    expect(f.size).toBe(0);
  });

  it('gives up after the wait, then runs the abandon notes', async () => {
    const f = new InFlight();
    const told: string[] = [];
    void f.track('reply', new Promise(() => undefined), async () => told.push('please send it again'));
    void f.track('quiet', new Promise(() => undefined));
    expect(await f.drain(20)).toBe(false);
    expect(f.labels()).toEqual(['reply', 'quiet']);
    await f.abandonAll(100);
    expect(told).toEqual(['please send it again']);
  });
});

describe('Telegram on a stop', () => {
  it('leaves updates that arrive after the stop unconfirmed, so they come again after the restart', async () => {
    const calls: { method: string; body: Record<string, unknown> }[] = [];
    let tg!: Telegram;
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      const method = url.split('/').pop()!;
      calls.push({ method, body: JSON.parse(String(init?.body ?? '{}')) });
      if (method === 'getMe') return Response.json({ ok: true, result: { username: 'bot' } });
      if (method === 'getUpdates') {
        tg.stop(); // the stop arrives while this poll is open
        return Response.json({ ok: true, result: [{ update_id: 7, message: { message_id: 1, chat: { id: 5 }, from: { id: 1 }, text: 'hi' } }] });
      }
      return Response.json({ ok: true, result: true });
    });
    const handled: unknown[] = [];
    tg = new Telegram({ ...testConfig().telegram, token: 't' }, {} as never, () => undefined);
    tg.handleUpdate = async (u) => void handled.push(u);
    await tg.poll();
    expect(handled).toEqual([]);
    expect(calls.filter((c) => c.method === 'getUpdates')).toHaveLength(1);
  });

  it('tracks a reply and, if the stop cannot wait, tells that chat to send it again', async () => {
    const sent: Record<string, unknown>[] = [];
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (url.endsWith('/sendMessage')) sent.push(JSON.parse(String(init?.body)));
      return Response.json({ ok: true, result: true });
    });
    const tg = new Telegram({ ...testConfig().telegram, token: 't' }, {} as never, () => undefined);
    tg.handleUpdate = () => new Promise(() => undefined); // a reply that never finishes
    const before = inflight.size;
    void tg.track({ update_id: 1, message: { message_id: 1, chat: { id: 42 }, from: { id: 1 }, text: 'hello' } } as never);
    expect(inflight.size).toBe(before + 1);
    await inflight.abandonAll(1000);
    expect(sent).toHaveLength(1);
    expect(sent[0].chat_id).toBe('42');
    expect(String(sent[0].text)).toMatch(/send it again/);
  });
});

describe('the container lets the bot stop cleanly', () => {
  it('runs Node directly (npx would swallow the stop signal) and gives replies time to finish', () => {
    expect(readFileSync('Dockerfile', 'utf8')).toMatch(/^CMD \["node", "--import", "tsx", "src\/main.ts"\]$/m);
    const compose = readFileSync('docker-compose.yml', 'utf8');
    expect(compose).toMatch(/stop_grace_period: 3m/);
    expect(compose).toMatch(/WATCHTOWER_TIMEOUT=180s/);
    expect(testConfig().shutdownWaitMs).toBeLessThan(180_000);
  });
});
