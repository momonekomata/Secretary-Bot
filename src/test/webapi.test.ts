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
