import { describe, expect, it } from 'vitest';
import { Agent } from '../agent';
import { Briefings } from '../briefings';
import { runCommand } from '../commands';
import { buildExport } from '../export';
import {
  currentState,
  eatingMoments,
  fastingNote,
  inWindow,
  parsePlan,
  parseWhen,
  pastFasts,
  reminderTimes,
  streak,
  summarize,
  windowClosingText,
  windowOpenText,
  type FastMark,
} from '../fasting';
import { HealthDb } from '../healthdb';
import { Scheduler } from '../scheduler';
import { Store, type FoodEntry } from '../store';
import { runTool } from '../tools';
import { echoProvider, NOW, testConfig } from './helpers';

const TZ = 'Asia/Bangkok';
const CHAT = 'telegram:1';
/** A Bangkok wall-clock time. */
const bkk = (day: string, hm: string) => new Date(`${day}T${hm}:00+07:00`);

let nextId = 1;
function meal(day: string, hm: string, kcal = 500): FoodEntry {
  return { id: nextId++, ts: bkk(day, hm).toISOString(), day, meal: 'lunch', name: 'Test meal', portion: '1 plate', kcal, protein: 20, carbs: 50, fat: 15 };
}
const mark = (day: string, hm: string, kind: FastMark['kind']): FastMark => ({ ts: bkk(day, hm).toISOString(), kind });

describe('parsePlan', () => {
  it('reads the usual plans', () => {
    expect(parsePlan('16:8')).toBe(16);
    expect(parsePlan('18/6')).toBe(18);
    expect(parsePlan('20:4')).toBe(20);
    expect(parsePlan('14:10')).toBe(14);
    expect(parsePlan('OMAD')).toBe(23);
    expect(parsePlan('16')).toBe(16);
    expect(parsePlan('16h')).toBe(16);
  });
  it('refuses what is not a daily plan', () => {
    expect(parsePlan('16:9')).toBeNull();
    expect(parsePlan('8:16')).toBeNull();
    expect(parsePlan('36')).toBeNull();
    expect(parsePlan('abc')).toBeNull();
  });
});

describe('fasts from the food diary', () => {
  const food = [
    meal('2026-11-05', '12:00'),
    meal('2026-11-05', '15:30'),
    meal('2026-11-05', '19:45'),
    meal('2026-11-06', '07:00', 5), // black coffee: doesn't break the fast
    meal('2026-11-06', '12:15'),
    meal('2026-11-06', '19:00'),
  ];

  it('finds the overnight gaps and ignores gaps between meals and zero-calorie drinks', () => {
    const fasts = pastFasts(eatingMoments(food, []), NOW);
    expect(fasts.map((f) => Math.round(f.hours * 100) / 100)).toEqual([16.5]);
    expect(new Date(fasts[0].start).toISOString()).toBe(bkk('2026-11-05', '19:45').toISOString());
  });

  it('says how long the current fast has run', () => {
    // NOW is 2026-11-07 17:00 in Bangkok, 22 hours after the last meal.
    const st = currentState(eatingMoments(food, []), NOW);
    expect(st).toEqual({ kind: 'fasting', since: bkk('2026-11-06', '19:00').getTime(), hours: 22 });
  });

  it('uses marks: a gap after "end" is the eating window, a gap ending at "start" too', () => {
    const marks = [mark('2026-11-05', '20:00', 'start'), mark('2026-11-06', '12:00', 'end'), mark('2026-11-06', '20:30', 'start')];
    const fasts = pastFasts(eatingMoments([], marks), NOW);
    expect(fasts.map((f) => f.hours)).toEqual([16]);
    expect(currentState(eatingMoments([], [...marks, mark('2026-11-07', '11:00', 'end')]), NOW)).toEqual({ kind: 'eating', since: bkk('2026-11-07', '11:00').getTime() });
  });

  it('is unknown when nothing was logged for days', () => {
    expect(currentState(eatingMoments([meal('2026-11-01', '12:00')], []), NOW)).toEqual({ kind: 'unknown' });
    expect(currentState([], NOW)).toEqual({ kind: 'unknown' });
  });

  it('counts the streak of days that reached the goal, including a fast still running', () => {
    const days = ['2026-11-03', '2026-11-04', '2026-11-05', '2026-11-06'];
    const f = days.flatMap((d) => [meal(d, '12:00'), meal(d, '19:00')]); // 17 h fasts end on 04, 05, 06
    const moments = eatingMoments(f, []);
    const fasts = pastFasts(moments, NOW);
    expect(streak(fasts, currentState(moments, NOW), 16, NOW, TZ)).toBe(4); // 04, 05, 06 + today's running 22 h
    const early = bkk('2026-11-07', '08:00'); // today's fast is 13 h so far: today doesn't count yet, nor break the run
    expect(streak(pastFasts(moments, early), currentState(moments, early), 16, early, TZ)).toBe(3);
    expect(streak(fasts, currentState(moments, NOW), 18, NOW, TZ)).toBe(1); // only today's 22 h reaches 18 h
  });
});

describe('eating window', () => {
  it('knows when the window is open, also across midnight', () => {
    const plan = { fastHours: 16, windowStart: '12:00' };
    expect(inWindow(plan, bkk('2026-11-07', '12:00'), TZ)).toBe(true);
    expect(inWindow(plan, bkk('2026-11-07', '19:59'), TZ)).toBe(true);
    expect(inWindow(plan, bkk('2026-11-07', '20:00'), TZ)).toBe(false);
    const late = { fastHours: 18, windowStart: '20:00' }; // 20:00-02:00
    expect(inWindow(late, bkk('2026-11-07', '01:30'), TZ)).toBe(true);
    expect(inWindow(late, bkk('2026-11-07', '03:00'), TZ)).toBe(false);
    expect(inWindow({ fastHours: 16 }, NOW, TZ)).toBeNull();
  });

  it('gives reminder times only when reminders are on', () => {
    expect(reminderTimes({ fastHours: 16, windowStart: '12:00', reminders: true })).toEqual({ open: '12:00', closing: '19:30' });
    expect(reminderTimes({ fastHours: 16, windowStart: '12:00', reminders: false })).toEqual({ open: '', closing: '' });
    expect(reminderTimes({ fastHours: 16 })).toEqual({ open: '', closing: '' });
  });

  it('writes the window messages', () => {
    const data = { plan: { fastHours: 16, windowStart: '12:00', reminders: true }, marks: [] };
    const open = windowOpenText(data, [meal('2026-11-06', '19:30')], bkk('2026-11-07', '12:00'), TZ)!;
    expect(open).toContain('🍽️ Your eating window is open until 20:00.');
    expect(open).toContain("You've fasted 16h 30m 🎉 (goal 16h).");
    expect(windowClosingText(data, bkk('2026-11-07', '19:30'), TZ)).toContain('closes at 20:00, in 30 minutes');
    // Already started fasting, or the message would come after the window closed: nothing.
    expect(windowClosingText({ ...data, marks: [mark('2026-11-07', '19:10', 'start')] }, bkk('2026-11-07', '19:30'), TZ)).toBeNull();
    expect(windowClosingText(data, bkk('2026-11-07', '20:40'), TZ)).toBeNull();
  });
});

describe('parseWhen', () => {
  it('reads now, HH:MM (today, or yesterday when still ahead) and ISO times', () => {
    expect(parseWhen('', NOW, TZ)).toEqual(NOW);
    expect(parseWhen('11:30', NOW, TZ)).toEqual(bkk('2026-11-07', '11:30'));
    expect(parseWhen('20:15', NOW, TZ)).toEqual(bkk('2026-11-06', '20:15'));
    expect(parseWhen('2026-11-07T09:00:00+07:00', NOW, TZ)).toEqual(bkk('2026-11-07', '09:00'));
    expect(parseWhen('2026-11-09T09:00:00+07:00', NOW, TZ)).toBeNull();
    expect(parseWhen('soon', NOW, TZ)).toBeNull();
  });
});

function setup() {
  const store = new Store(null);
  const cfg = testConfig({ notifyChats: [CHAT] });
  const agent = new Agent(cfg, store, { gemini: echoProvider().provider }, null, () => NOW);
  const briefings = new Briefings(cfg, store, agent, () => NOW);
  const ctx = { chatKey: CHAT, userId: '1', agent, store, cfg, briefings, status: async () => '', now: () => NOW };
  return { store, cfg, agent, ctx };
}

describe('/fast', () => {
  it('sets a plan, starts and ends fasts, undoes, and shows the streak', async () => {
    const { store, ctx } = setup();
    expect((await runCommand('/fast', ctx))!.text).toContain('⏳ Fasting (no plan set)');

    const planned = (await runCommand('/fast plan 16:8 12:00', ctx))!.text;
    expect(planned).toContain('✅ Plan set: 16:8');
    expect(planned).toContain("I'll tell you when your window opens (12:00) and 30 minutes before it closes (20:00)");
    expect(store.fasting(CHAT).plan).toEqual({ fastHours: 16, windowStart: '12:00', reminders: true });

    expect((await runCommand('/fast start 20:10', ctx))!.text).toBe('⏳ Fast started at 20:10. 16h is at 12:10.');
    expect(store.fasting(CHAT).marks).toEqual([mark('2026-11-06', '20:10', 'start')]);
    const ended = (await runCommand('/fast end 12:40', ctx))!.text;
    expect(ended).toContain('🍽️ Fast ended at 12:40: 16h 30m ✅ (goal 16h)');
    expect(ended).toContain('🔥 Streak: 1 day(s)');

    const view = (await runCommand('/fast', ctx))!.text;
    expect(view).toContain('⏳ Fasting plan 16:8, eating window 12:00–20:00');
    expect(view).toContain('🍽️ Eating since you broke your fast at 12:40');
    expect(view).toContain('✅ Sat 7 Nov: 16h 30m (20:10–12:40)');

    expect((await runCommand('/fast undo', ctx))!.text).toContain('↩️ Removed the fast end');
    expect(store.fasting(CHAT).marks).toHaveLength(1);
    expect((await runCommand('/fast end 25:00', ctx))!.text).toMatch(/HH:MM/);
    expect((await runCommand('/fast plan 9:15', ctx))!.text).toMatch(/^Set a plan like/);
    expect((await runCommand('/fast reminders off', ctx))!.text).toContain('🔕 Fasting reminders off.');
    expect(store.fasting(CHAT).plan?.reminders).toBe(false);
    expect((await runCommand('/fast plan off', ctx))!.text).toContain('Fasting plan removed');
    expect(store.fasting(CHAT).plan).toBeUndefined();
    expect(store.fasting(CHAT).marks).toHaveLength(1);
  });

  it('measures from logged food without any marks', async () => {
    const { store, ctx } = setup();
    store.addFood(CHAT, meal('2026-11-06', '19:00'));
    const view = (await runCommand('/fasting', ctx))!.text;
    expect(view).toContain('🕒 Fasting 22h 00m since your last bite at 19:00');
    expect(view).toContain('🎉 16h goal reached at 11:00');
  });
});

describe('fasting for the AI', () => {
  it('has tools to read, mark and plan, with English results', async () => {
    const { store, cfg } = setup();
    const ctx = { chatKey: CHAT, store, cfg, google: null, now: () => NOW };
    expect((await runTool('fasting_plan', { plan: '18:6', window_start: '13:00', reminders: '' }, ctx)).content).toContain('plan 18:6, eating window 13:00-19:00');
    expect(store.fasting(CHAT).plan).toEqual({ fastHours: 18, windowStart: '13:00', reminders: true });
    const marked = await runTool('fasting_mark', { kind: 'start', at: '2026-11-06T19:00:00+07:00' }, ctx);
    expect(marked.content).toContain('Recorded: fast started at');
    expect(marked.content).toContain('fasting 22h 00m since last bite at 19:00 (goal 18h, reached; typical stage now: Autophagy and cellular cleanup)');
    const status = (await runTool('fasting_status', {}, ctx)).content;
    expect(status).toContain('streak 1 day(s)');
    expect(status).toContain('No finished fasts');
    expect((await runTool('fasting_mark', { kind: 'end', at: 'tomorrow' }, ctx)).isError).toBe(true);
    expect((await runTool('fasting_plan', { plan: 'off', window_start: '', reminders: '' }, ctx)).content).toContain('removed');
  });

  it('puts a fasting line in the per-turn note only when fasting is in use', () => {
    const { store } = setup();
    store.addFood(CHAT, meal('2026-11-06', '19:00'));
    const s = () => summarize(store.fasting(CHAT), store.food(CHAT), NOW, TZ);
    expect(fastingNote(s(), NOW, TZ)).toBe('');
    store.setFastingPlan(CHAT, { fastHours: 16 });
    expect(fastingNote(s(), NOW, TZ)).toBe('Intermittent fasting: plan 16:8; fasting 22h 00m since last bite at 19:00 (goal 16h, reached; typical stage now: Autophagy and cellular cleanup); streak 1 day(s).');
  });

  it('runs the window reminders from the scheduler at the plan times', async () => {
    const { store, cfg } = setup();
    const sent: string[] = [];
    const channels = { send: async (_c: string, text: string) => void sent.push(text) } as never;
    const scheduler = new Scheduler(cfg, store, channels, null, () => undefined);
    const job = (k: string) => scheduler.jobs.find((j) => j.key === k)!;
    expect(job('fast-open').at).toBe('');
    store.setFastingPlan(CHAT, { fastHours: 16, windowStart: '12:00', reminders: true });
    expect(job('fast-open').at).toBe('12:00');
    expect(job('fast-closing').at).toBe('19:30');
    await job('fast-open').run();
    expect(sent[0]).toMatch(/^🍽️ Your eating window is open until 20:00\./);
  });

  it('exports the fasts', () => {
    const { store } = setup();
    store.addFood(CHAT, meal('2026-11-05', '19:00'));
    store.addFood(CHAT, meal('2026-11-06', '11:30'));
    const out = buildExport(store, new HealthDb(null), CHAT, TZ, NOW);
    expect(out.summary).toContain('fasting.csv (1 fasts)');
  });
});

describe('stages of a fast', () => {
  it('names the stage and the next one by hours fasted', async () => {
    const { fastStage, stageLines, stagesView, FAST_STAGES } = await import('../fasting');
    expect(fastStage(0).stage.title[0]).toBe('Digesting');
    expect(fastStage(5).stage.title[0]).toBe('Insulin level decreases');
    expect(fastStage(9).stage.title[0]).toBe('Glycogen breakdown');
    const k = fastStage(17.5);
    expect(k.stage.title[0]).toBe('Ketosis begins!');
    expect(k.next?.title[0]).toBe('Autophagy and cellular cleanup');
    expect(k.toNext).toBe(0.5);
    expect(fastStage(80)).toMatchObject({ next: null, toNext: null });
    expect(stageLines(17.5)).toEqual([
      '⚡ Ketosis begins!: Your liver turns fat into ketones, an extra fuel for your brain and muscles.',
      '⏭️ Next: ♻️ Autophagy and cellular cleanup in 0h 30m',
    ]);
    const v = stagesView(17.5);
    expect(v).toHaveLength(FAST_STAGES.length);
    expect(v.filter((s) => s.reached).map((s) => s.hours)).toEqual([0, 4, 8, 12, 16]);
    expect(v.find((s) => s.current)!.hours).toBe(16);
    expect(stagesView(null).some((s) => s.reached)).toBe(false);
  });
});
