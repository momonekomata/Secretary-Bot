import { createHmac } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { runCommand } from '../commands';
import { quickReply } from '../line';
import { Store } from '../store';
import { inlineKeyboard } from '../telegram';
import { apiRoutes } from '../webapi';
import { match, verifyInitData, WebApp } from '../webapp';
import { NOW, testConfig } from './helpers';
import { Agent } from '../agent';
import { Briefings } from '../briefings';
import { echoProvider } from './helpers';

const TOKEN = '123:made-up-token';

/** Signs initData the way Telegram does. */
function initData(userId: number, authDate: number, extra: Record<string, string> = {}) {
  const params = new URLSearchParams({ auth_date: String(authDate), query_id: 'q1', user: JSON.stringify({ id: userId, first_name: 'Test' }), ...extra });
  const check = [...params.entries()]
    .map(([k, v]) => `${k}=${v}`)
    .sort()
    .join('\n');
  const secret = createHmac('sha256', 'WebAppData').update(TOKEN).digest();
  params.set('hash', createHmac('sha256', secret).update(check).digest('hex'));
  return params.toString();
}

const servers: Server[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.close();
});

async function serve(store = new Store(null), now = () => NOW) {
  const day = '2026-11-07';
  const routes = apiRoutes({
    cfg: { timezone: 'Asia/Bangkok', wanikaniToken: '', weather: { defaultCity: 'Bangkok', aqiAlert: null } },
    store,
    botName: () => 'Runa',
    now,
    fetchWeather: async () => ({ city: 'Bangkok', temp: 31, desc: 'Sunny', min: 25, max: 33, rain: 10, aqi: 40 }),
    fetchWaniKani: async () => ({ reviews: 42, lessons: 5, level: 12 }),
    fetchEvents: async () => [{ summary: 'Class', start: `${day}T12:00:00Z`, end: `${day}T13:00:00Z` }],
  });
  const web = new WebApp({ store, publicUrl: 'https://runa.example.com', telegramToken: TOKEN, allowedUsers: ['1'], routes, now });
  const server = createServer(async (req, res) => {
    if (!(await web.handle(req, res))) res.writeHead(404).end('not app');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  servers.push(server);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { web, store, base, get: (path: string, headers: Record<string, string> = {}) => fetch(base + path, { headers, redirect: 'manual' }) };
}

describe('web app sign-in', () => {
  it('checks Telegram initData: right token, fresh, untampered', () => {
    const now = 1_800_000_000;
    expect(verifyInitData(initData(1, now - 60), TOKEN, now)).toEqual({ userId: '1' });
    expect(verifyInitData(initData(1, now - 60), 'other:token', now)).toBeNull();
    expect(verifyInitData(initData(1, now - 2 * 86400), TOKEN, now)).toBeNull(); // too old
    expect(verifyInitData(initData(1, now).replace('first_name%22%3A%22Test', 'first_name%22%3A%22Eve'), TOKEN, now)).toBeNull();
    expect(verifyInitData('', TOKEN, now)).toBeNull();
  });

  it('a one-time link signs a browser in with a cookie; the link works once', async () => {
    const { web, get } = await serve();
    expect((await get('/app/api/me')).status).toBe(401);
    const link = web.loginLink({ userId: '1', chatKey: 'telegram:1' });
    expect(link).toMatch(/^https:\/\/runa\.example\.com\/app\/login\?t=[\w-]{20,}$/);
    const path = new URL(link).pathname + new URL(link).search;
    const first = await get(path);
    expect(first.status).toBe(302);
    expect(first.headers.get('location')).toBe('/app/');
    const setCookie = first.headers.get('set-cookie')!;
    expect(setCookie).toMatch(/^runa_s=[\w-]+; Path=\/app; HttpOnly; SameSite=Lax; Max-Age=7776000; Secure$/);
    expect((await get(path)).status).toBe(403); // used up
    const cookie = setCookie.split(';')[0];
    const me = await get('/app/api/me', { cookie });
    expect(me.status).toBe(200);
    expect(await me.json()).toMatchObject({ botName: 'Runa', chatKey: 'telegram:1', tz: 'Asia/Bangkok' });
    expect((await get('/app/api/me', { cookie: 'runa_s=forged' })).status).toBe(401);
  });

  it('Telegram Mini App calls use initData; only allowed users get in', async () => {
    const { get } = await serve();
    const fresh = Math.floor(NOW.getTime() / 1000) - 30;
    expect((await get('/app/api/me', { authorization: `tma ${initData(1, fresh)}` })).status).toBe(200);
    expect((await get('/app/api/me', { authorization: `tma ${initData(2, fresh)}` })).status).toBe(401);
  });

  it('changes need the X-Runa header (so other sites cannot post for the user)', async () => {
    const { store, base } = await serve();
    const r = store.addReminder('telegram:1', 'Vitamins', new Date('2026-11-07T02:00:00Z'), 'daily', { everyMin: 60, stopAt: '21:00' });
    const auth = `tma ${initData(1, Math.floor(NOW.getTime() / 1000))}`;
    expect((await fetch(`${base}/app/api/reminders/${r.id}/done`, { method: 'POST', headers: { authorization: auth } })).status).toBe(403);
    const ok = await fetch(`${base}/app/api/reminders/${r.id}/done`, { method: 'POST', headers: { authorization: auth, 'x-runa': '1' } });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ reminder: { id: r.id, doneToday: true } });
    expect(store.reminders('telegram:1')[0].doneDays).toEqual(['2026-11-07']);
  });

  it('serves the pages, routes unknown screens to the app, and never files outside web/', async () => {
    const { get } = await serve();
    const index = await get('/app/');
    expect(index.status).toBe(200);
    expect(index.headers.get('content-type')).toContain('text/html');
    expect(index.headers.get('content-security-policy')).toContain("frame-ancestors 'self' https://web.telegram.org");
    expect(await (await get('/app/learn')).text()).toContain('<title>Runa</title>');
    expect((await get('/app/manifest.webmanifest')).headers.get('content-type')).toBe('application/manifest+json');
    expect((await get('/app/sw.js')).headers.get('service-worker-allowed')).toBe('/app/');
    expect((await get('/app/nothing.js')).status).toBe(404);
    expect((await get('/app/..%2f..%2fsrc%2fconfig.ts')).status).not.toBe(200);
    expect(await (await get('/elsewhere')).text()).toBe('not app');
  });
});

describe('Today', () => {
  it('gathers reminders, food, fasting, lessons, money, weather, WaniKani and calendar', async () => {
    const store = new Store(null);
    const chat = 'telegram:1';
    store.addReminder(chat, 'Vitamins', new Date('2026-11-08T02:00:00Z'), 'daily', { everyMin: 60, stopAt: '21:00' });
    store.addReminder(chat, 'Next week thing', new Date('2026-11-14T02:00:00Z'), 'none');
    store.addFood(chat, { ts: '2026-11-07T05:00:00Z', day: '2026-11-07', meal: 'lunch', name: 'Khao man gai', portion: '1', kcal: 596, protein: 25, carbs: 70, fat: 20 });
    store.addMoney(chat, { ts: '2026-11-07T05:00:00Z', day: '2026-11-07', amount: 120, category: 'food', payee: 'Shop', source: 'chat' });
    store.updateBudget(chat, { monthly: 20000 });
    const { get } = await serve(store);
    const res = await get('/app/api/today', { authorization: `tma ${initData(1, Math.floor(NOW.getTime() / 1000))}` });
    const d = await res.json();
    expect(d.reminders).toEqual([expect.objectContaining({ text: 'Vitamins', untilDone: true, doneToday: false })]); // next week's isn't today
    expect(d.food).toMatchObject({ kcal: 596, items: 1 });
    expect(d.money).toMatchObject({ today: 120, month: 120, budget: 20000, any: true });
    expect(d.weather).toMatchObject({ city: 'Bangkok', aqi: 40 });
    expect(d.wanikani).toEqual({ reviews: 42, lessons: 5, level: 12 });
    expect(d.calendar).toEqual([{ summary: 'Class', start: '2026-11-07T12:00:00Z', end: '2026-11-07T13:00:00Z' }]);
    expect(d.quiz).toEqual({ due: 0, topics: [], total: 0 });
  });
});

describe('/app and its buttons', () => {
  it('/app gives a Mini App button and a one-time sign-in link; without PUBLIC_URL it explains', async () => {
    const store = new Store(null);
    const cfg = testConfig();
    const agent = new Agent(cfg, store, { gemini: echoProvider().provider }, null, () => NOW);
    const ctx = { chatKey: 'telegram:1', userId: '1', agent, store, cfg, briefings: new Briefings(cfg, store, agent, () => NOW), status: async () => '' };
    const web = new WebApp({ store, publicUrl: 'https://runa.example.com', telegramToken: TOKEN, allowedUsers: ['1'], routes: [] });
    const r = (await runCommand('/app', { ...ctx, webapp: web }))!;
    expect(r.text).toContain('https://runa.example.com/app/');
    expect(r.buttons![0][0]).toMatchObject({ webApp: 'https://runa.example.com/app/' });
    expect(r.buttons![1][0].url).toMatch(/\/app\/login\?t=/);
    const none = new WebApp({ store, publicUrl: '', telegramToken: TOKEN, allowedUsers: ['1'], routes: [] });
    expect((await runCommand('/app', { ...ctx, webapp: none }))!.text).toMatch(/needs PUBLIC_URL/);
  });

  it('Telegram and LINE turn link buttons into link buttons', () => {
    expect(inlineKeyboard([[{ label: 'Open', command: '/app', webApp: 'https://x/app/' }, { label: 'Link', command: '/app', url: 'https://x/l' }, { label: 'Cmd', command: '/help' }]])).toEqual({
      inline_keyboard: [[{ text: 'Open', web_app: { url: 'https://x/app/' } }, { text: 'Link', url: 'https://x/l' }, { text: 'Cmd', callback_data: '/help' }]],
    });
    expect(quickReply([[{ label: 'Open', command: '/app', webApp: 'https://x/app/' }, { label: 'Link', command: '/app', url: 'https://x/l' }]])).toEqual({
      items: [{ type: 'action', action: { type: 'uri', label: 'Link', uri: 'https://x/l' } }],
    });
  });

  it('matches API paths with parameters', () => {
    expect(match('/reminders/:id/done', '/reminders/12/done')).toEqual({ id: '12' });
    expect(match('/reminders/:id/done', '/reminders/12')).toBeNull();
  });
});

describe('app updates', () => {
  it('serves every app file with no-cache and an ETag, answering 304 when unchanged', async () => {
    const { get } = await serve();
    for (const path of ['/app/', '/app/app.js', '/app/views/today.js', '/app/app.css']) {
      const r = await get(path);
      expect(r.headers.get('cache-control')).toBe('no-cache');
      const etag = r.headers.get('etag')!;
      expect(etag).toMatch(/^"[\w-]+"$/);
      expect((await get(path, { 'if-none-match': etag })).status).toBe(304);
    }
  });
});
