import { describe, expect, it } from 'vitest';
import { Agent } from '../agent';
import { Briefings } from '../briefings';
import { Channels } from '../channel';
import { runCommand } from '../commands';
import type { Reviews } from '../review';
import { Scheduler } from '../scheduler';
import { Store } from '../store';
import { runTool } from '../tools';
import { echoProvider, NOW, testConfig } from './helpers';

/** A WaniKani stand-in: "starts" a review and returns its first question. */
const fakeReviews = (started: string[] = []) => ({ enabled: true, start: async (chat: string, n: number) => (started.push(`${chat}:${n}`), `Q1 of ${n}`) }) as unknown as Reviews;

describe('WaniKani reviews that start by themselves', () => {
  it('starts a review with its first question at each saved time, once a day', async () => {
    const cfg = testConfig({ notifyChats: ['test:42'], schedule: { ...testConfig().schedule, weather: '', briefing: '', weekend: '', cleanup: '', money: '', japanese: '' } });
    const store = new Store(null);
    store.updateSettings({ reviewTimes: ['12:00', '20:00'], reviewCount: 5 });
    const sent: string[] = [];
    const channels = new Channels();
    channels.add({ prefix: 'test', send: async (id, text) => void sent.push(`${id}:${text}`) });
    const started: string[] = [];
    const s = new Scheduler(cfg, store, channels, null, () => undefined, null, null, fakeReviews(started));
    const at = (iso: string) => s.tick(new Date(iso)).then(() => new Promise((r) => setTimeout(r, 5)));
    await at('2026-11-07T05:00:30Z'); // 12:00 Bangkok
    await at('2026-11-07T05:01:00Z'); // not again
    expect(sent).toEqual(['42:⏰ WaniKani review time!\n\nQ1 of 5']);
    await at('2026-11-07T13:00:10Z'); // 20:00
    expect(started).toEqual(['test:42:5', 'test:42:5']);
    store.updateSettings({ reviewTimes: undefined });
    await at('2026-11-08T05:00:30Z');
    expect(started).toHaveLength(2); // off: nothing more
  });

  it('is set with /review daily or by the AI, and a reminder is cancelled with /reminders cancel', async () => {
    const cfg = testConfig();
    const store = new Store(null);
    const agent = new Agent(cfg, store, { gemini: echoProvider().provider }, null, () => NOW);
    const cmd = async (text: string) => (await runCommand(text, { chatKey: 'telegram:1', userId: '1', agent, store, cfg, briefings: new Briefings(cfg, store, agent, () => NOW), status: async () => '', now: () => NOW, reviews: fakeReviews() }))?.text ?? '';
    expect(await cmd('/review daily')).toContain('WaniKani reviews: not scheduled');
    expect(await cmd('/review daily 20:00 12:00 5')).toBe('✅ WaniKani reviews: 12:00, 20:00, 5 each');
    expect(store.settings()).toMatchObject({ reviewTimes: ['12:00', '20:00'], reviewCount: 5 });
    expect(await cmd('/review daily 25:00')).toContain('Usage: /review daily');
    expect(await cmd('/review daily off')).toContain('no longer start by themselves');
    expect(store.settings().reviewTimes).toBeUndefined();

    const tool = (input: unknown) => runTool('review_schedule_set', input, { chatKey: 'telegram:1', store, cfg, google: null, now: () => NOW });
    expect((await tool({ times: ['12:00', '20:00'], count: 5, off: false })).content).toContain('Saved. WaniKani reviews: 12:00, 20:00, 5 each');
    expect((await tool({ times: [], count: 10, off: false })).content).toContain('12:00, 20:00, 10 each'); // times kept
    expect((await tool({ times: ['noon'], count: 0, off: false })).content).toContain('Give 1 to 4 times');

    const r = store.addReminder('telegram:1', 'Do 5 reviews', new Date(NOW.getTime() + 3600_000));
    expect(await cmd(`/reminders cancel ${r.id}`)).toBe(`✅ Reminder #${r.id} cancelled.`);
    expect(store.reminders('telegram:1')).toHaveLength(0);
    expect(await cmd('/reminders cancel 999')).toContain('No reminder #999');
  });
});
