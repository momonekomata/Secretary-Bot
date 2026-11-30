import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { saveLesson } from '../lessons';
import { Store } from '../store';
import { apiRoutes, type ApiDeps } from '../webapi';
import { WebApp } from '../webapp';
import { NOW } from './helpers';

/** Made-up data only. NOW is 2026-11-07 17:00 in Bangkok. */
const servers: Server[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.close();
});

async function app(extra: Partial<ApiDeps> = {}) {
  const store = new Store(null);
  const chats: { chatKey: string; text: string; forAi?: string }[] = [];
  const routes = apiRoutes({
    cfg: { timezone: 'Asia/Bangkok', wanikaniToken: '', weather: { defaultCity: 'Bangkok', aqiAlert: null } },
    store,
    botName: () => 'Runa',
    now: () => NOW,
    fetchWeather: async () => null,
    fetchWaniKani: async () => ({ reviews: 3, lessons: 1, level: 5, groups: [10, 20, 30, 40, 50] }),
    fetchEvents: async () => [],
    chat: async (chatKey, text, forAi) => {
      chats.push({ chatKey, text, forAi });
      return { text: 'Question 1: …', pictures: [] };
    },
    ...extra,
  });
  const web = new WebApp({ store, publicUrl: 'https://runa.example.com', telegramToken: 'x', allowedUsers: ['1'], routes, now: () => NOW });
  const server = createServer(async (req, res) => void (await web.handle(req, res)));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  servers.push(server);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  // Sign in once with a one-time link, then send the cookie.
  const link = new URL(web.loginLink({ userId: '1', chatKey: 'telegram:1' }));
  const cookie = (await fetch(base + link.pathname + link.search, { redirect: 'manual' })).headers.get('set-cookie')!.split(';')[0];
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`${base}/app/api${path}`, {
      method,
      headers: { cookie, 'x-runa': '1', ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, json: (await res.json()) as any };
  };
  return { store, chats, call };
}

describe('Learn API', () => {
  it('lists lessons newest first with what is due, plus WaniKani and the quiz time', async () => {
    const { store, call } = await app();
    let id = 1;
    let lessons = saveLesson([], { topic: 'Old', subject: 'Japanese', asked: 'a', summary: 's', points: ['p'], examples: ['e'] }, '2026-11-01', () => id++).lessons;
    lessons = saveLesson(lessons, { topic: 'New', subject: 'Japanese', asked: 'b', summary: 's', points: [], examples: [] }, '2026-11-07', () => id++).lessons;
    store.setLessons('telegram:1', lessons);
    store.updateSettings({ quizTime: '20:00' });
    const { json } = await call('GET', '/learn');
    expect(json.lessons.map((l: { topic: string; isDue: boolean }) => [l.topic, l.isDue])).toEqual([
      ['New', false],
      ['Old', true],
    ]);
    expect(json.wanikani.groups).toEqual([10, 20, 30, 40, 50]);
    expect(json).toMatchObject({ quizTime: '20:00', chat: true });
  });

  it('quizzes through the chat (the long instructions go to the AI only), and deletes lessons', async () => {
    const { store, chats, call } = await app();
    store.setLessons('telegram:1', saveLesson([], { topic: '我慢する', subject: 'Japanese', asked: 'a', summary: 's', points: [], examples: ['痛みを我慢した。'] }, '2026-11-01', () => 7).lessons);
    expect((await call('POST', '/quiz', { lessonId: 7 })).json).toEqual({ text: 'Question 1: …', pictures: [] });
    expect(chats[0]).toMatchObject({ chatKey: 'telegram:1', text: '/quiz #7' });
    expect(chats[0].forAi).toContain('痛みを我慢した。');
    expect((await call('POST', '/chat', { text: '  ' })).status).toBe(400);
    expect((await call('POST', '/chat', { text: '騒音を我慢した' })).status).toBe(200);
    expect(chats[1]).toEqual({ chatKey: 'telegram:1', text: '騒音を我慢した', forAi: undefined });
    expect((await call('DELETE', '/lessons/7')).status).toBe(200);
    expect(store.lessons('telegram:1')).toEqual([]);
    expect((await call('POST', '/quiz', {})).status).toBe(404);
  });

  it('sets and clears the daily quiz time', async () => {
    const { store, call } = await app();
    expect((await call('PUT', '/quiz-time', { time: '7pm' })).status).toBe(400);
    expect((await call('PUT', '/quiz-time', { time: '19:30' })).json).toEqual({ quizTime: '19:30' });
    expect((await call('PUT', '/quiz-time', { time: null })).json).toEqual({ quizTime: null });
    expect(store.settings().quizTime).toBeUndefined();
  });
});

describe('Plan API', () => {
  it('adds a reminder from the form (local time), shows its record, and deletes it', async () => {
    const { store, call } = await app();
    expect((await call('POST', '/reminders', { text: 'x', at: '2026-11-07T08:00' })).status).toBe(400); // already past
    const made = await call('POST', '/reminders', { text: 'Vitamins', at: '2026-11-08T09:00', repeat: 'daily', untilDone: true, everyMin: 5, stopAt: '22:00' });
    expect(made.status).toBe(201);
    expect(store.reminders('telegram:1')[0]).toMatchObject({ dueAt: '2026-11-08T02:00:00.000Z', repeat: 'daily', untilDone: { everyMin: 15, stopAt: '22:00' } });
    store.updateReminder({ ...store.reminders('telegram:1')[0], doneDays: ['2026-11-06'] });
    const plan = (await call('GET', '/plan')).json;
    expect(plan.reminders[0]).toMatchObject({ text: 'Vitamins', untilDone: true, everyMin: 15, stopAt: '22:00' });
    expect(plan.reminders[0].record).toHaveLength(14);
    expect(plan.reminders[0].record.filter((d: { done: boolean }) => d.done)).toEqual([{ day: '2026-11-06', done: true }]);
    expect(plan.tasks).toBeNull(); // no Google Tasks
    expect((await call('DELETE', `/reminders/${made.json.id}`)).status).toBe(200);
    expect(store.reminders('telegram:1')).toEqual([]);
    expect((await call('GET', '/plan')).json.ended).toEqual([expect.objectContaining({ text: 'Vitamins' })]); // the record is kept
  });

  it('adds and ticks off to-dos; Google Tasks says when it is not connected', async () => {
    const { store, call } = await app();
    const t = await call('POST', '/todos', { title: 'Buy rice' });
    expect(t.status).toBe(201);
    expect((await call('GET', '/plan')).json.todos).toEqual([{ id: t.json.id, title: 'Buy rice' }]);
    expect((await call('POST', `/todos/${t.json.id}/done`)).status).toBe(200);
    expect(store.todos('telegram:1')).toEqual([]);
    expect((await call('POST', '/tasks', { title: 'x' })).status).toBe(503);
  });
});

describe('Health API', () => {
  it('gives the food diary by day, body numbers, weights and 14 days of watch data', async () => {
    const { HealthDb } = await import('../healthdb');
    const db = new HealthDb(null);
    db.merge({ '2026-11-06': { steps: 9000, sleep: { asleepMin: 400, awakeMin: 20, lightMin: 240, deepMin: 70, remMin: 90, bedtime: '23:30', wake: '07:00' } }, '2026-10-01': { steps: 1 } }, true);
    const { store, call } = await app({ healthDb: db });
    const chat = 'telegram:1';
    const e = store.addFood(chat, { ts: '2026-11-07T05:00:00Z', day: '2026-11-07', meal: 'lunch', name: 'Khao man gai', portion: '1 plate', kcal: 596, protein: 25, carbs: 70, fat: 20 });
    store.addFood(chat, { ts: '2026-11-06T05:00:00Z', day: '2026-11-06', meal: 'dinner', name: 'Pad thai', portion: '1 plate', kcal: 600, protein: 20, carbs: 80, fat: 20 });
    store.logWeight(chat, '2026-11-01', 55.4);
    const today = (await call('GET', '/health')).json;
    expect(today.food).toMatchObject({ kcal: 596, entries: [expect.objectContaining({ name: 'Khao man gai', meal: 'lunch' })] });
    expect(today.weights).toEqual([{ day: '2026-11-01', kg: 55.4 }]);
    expect(today.watch).toEqual([expect.objectContaining({ day: '2026-11-06', steps: 9000, sleep: expect.objectContaining({ deep: 70, rem: 90, light: 240, awake: 20 }) })]); // older days left out
    expect(today.body.missing).toBeTruthy();
    expect((await call('GET', '/health?day=2026-11-06')).json.food.kcal).toBe(600);
    expect((await call('DELETE', `/food/${e.id}`)).status).toBe(200);
    expect(store.food(chat, '2026-11-07')).toEqual([]);
  });

  it('searches and deletes the personal food database', async () => {
    const { store, call } = await app();
    const chat = 'telegram:1';
    const saved = store.saveFood(chat, { name: 'Test crackers', brand: 'Acme', barcode: '8850000000001', serving: '1 pack (60 g)', kcal: 280, protein: 5, carbs: 40, fat: 11, source: 'label' });
    expect((await call('GET', '/fooddb?q=acme')).json.items.map((f: { name: string }) => f.name)).toEqual(['Test crackers']);
    expect((await call('GET', '/fooddb?q=nothing')).json.items).toEqual([]);
    expect((await call('DELETE', `/fooddb/${saved.id}`)).status).toBe(200);
  });
});

describe('Money API', () => {
  it('sums the budget month by category and day, recategorises and deletes', async () => {
    const { store, call } = await app();
    const chat = 'telegram:1';
    store.updateBudget(chat, { monthly: 20000, categories: { food: 6000 } });
    const add = (day: string, amount: number, category: string, payee: string) => store.addMoney(chat, { ts: `${day}T05:00:00Z`, day, amount, category, payee, source: 'chat' });
    const a = add('2026-11-02', 450, 'food', 'MK');
    add('2026-11-07', 120, 'food', '7-Eleven');
    add('2026-11-05', 2500, 'bills', 'Internet');
    add('2026-11-01', 45000, 'salary', 'Employer');
    add('2026-10-20', 999, 'shopping', 'Last month');
    const m = (await call('GET', '/money')).json;
    expect(m).toMatchObject({ back: 0, spent: 3070, income: 45000, budget: 20000 });
    expect(m.categories.map((c: { key: string; spent: number; budget: number | null }) => [c.key, c.spent, c.budget])).toEqual([
      ['bills', 2500, null],
      ['food', 570, 6000],
    ]);
    expect(m.daily).toHaveLength(7); // 1–7 November
    expect(m.daily.find((x: { day: string }) => x.day === '2026-11-05').spent).toBe(2500);
    expect(m.txns.map((x: { payee: string }) => x.payee)).toEqual(['7-Eleven', 'Internet', 'MK', 'Employer']);
    expect((await call('GET', '/money?category=food')).json.txns).toHaveLength(2);
    expect((await call('GET', '/money?back=1')).json.spent).toBe(999);
    expect((await call('PUT', `/money/${a.id}`, { category: 'nope' })).status).toBe(400);
    expect((await call('PUT', `/money/${a.id}`, { category: 'shopping' })).status).toBe(200);
    expect(store.money(chat).find((x) => x.id === a.id)!.category).toBe('shopping');
    expect((await call('DELETE', `/money/${a.id}`)).status).toBe(200);
    expect((await call('POST', '/money/scan')).status).toBe(503);
  });

  it('scans email when Gmail is connected', async () => {
    const { call } = await app({ scanEmail: async () => 'Read 3 emails: 1 payment logged.' });
    expect((await call('POST', '/money/scan')).json).toEqual({ summary: 'Read 3 emails: 1 payment logged.' });
  });
});
