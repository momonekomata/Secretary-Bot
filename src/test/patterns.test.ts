import { describe, expect, it } from 'vitest';
import { HealthDb } from '../healthdb';
import { useLanguage } from '../i18n';
import { allFindings, compare, dailyPoints, findHabits, findLinks, insightsText, routinesNote, weeklyInsights } from '../patterns';
import { Store } from '../store';
import { MENU } from '../menu';

/** All made up. NOW: Sunday 2026-11-08 12:00 in Bangkok. */
const NOW = new Date('2026-11-08T05:00:00Z');
const TZ = 'Asia/Bangkok';
const chat = 'telegram:1';
const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const weekday = (day: string) => new Date(`${day}T00:00:00Z`).getUTCDay();
const sleep = (min: number, bedtime = '23:30', wake = '07:00') => ({ asleepMin: min, awakeMin: 10, lightMin: min / 2, deepMin: min / 4, remMin: min / 4, bedtime, wake });

/** 90 days where short nights (every 3rd) come with more spending and food, and weekends with more steps. */
function world() {
  const store = new Store(null);
  const db = new HealthDb(null);
  const today = '2026-11-08';
  for (let i = 1; i <= 90; i++) {
    const day = addDays(today, -i);
    const short = i % 3 === 0;
    const wknd = weekday(day) === 0 || weekday(day) === 6;
    db.merge({ [day]: { steps: (wknd ? 11000 : 6000) + (i % 5) * 100, sleep: sleep(short ? 320 + (i % 4) * 5 : 450 + (i % 4) * 5, wknd ? '00:30' : '23:30', wknd ? '09:30' : '06:45') } }, true);
    store.addMoney(chat, { ts: `${day}T05:00:00Z`, day, amount: short ? 600 + (i % 4) * 10 : 250 + (i % 4) * 10, category: 'food', payee: 'Made-up Noodle Shop', source: 'chat' });
    store.addFood(chat, { ts: `${day}T06:00:00Z`, day, meal: 'lunch', name: 'Rice', portion: '1', kcal: short ? 2600 + (i % 3) * 20 : 1900 + (i % 3) * 20, protein: 0, carbs: 0, fat: 0 });
    // Coffee at a made-up cafe on weekday mornings, 08:30 Bangkok time.
    if (!wknd) store.addMoney(chat, { ts: `${day}T01:30:00Z`, day, amount: 75, category: 'food', payee: 'Made-up Cafe', source: 'chat' });
  }
  return { store, db };
}

describe('comparing groups of days', () => {
  it('needs enough days and a difference that is big and clear', () => {
    expect(compare([1, 2, 3, 4], [1, 2, 3, 4, 5])).toBeNull(); // too few
    expect(compare([10, 11, 10, 11, 10], [10, 10, 11, 11, 10])).toBeNull(); // no difference
    expect(compare([10, 30, 5, 40, 2], [10, 12, 15, 9, 11])).toBeNull(); // too noisy to be sure
    const c = compare([20, 21, 22, 20, 21], [10, 11, 10, 11, 10])!;
    expect(c.rel).toBeCloseTo(0.97, 1);
    expect(c.z).toBeGreaterThan(2);
  });
});

describe('patterns across sleep, steps, spending and food', () => {
  it('finds the links that are there, with the computed figures', () => {
    useLanguage(() => 'en');
    const { store, db } = world();
    const points = dailyPoints(store, db, chat, NOW, TZ);
    expect(points).toHaveLength(90);
    const links = findLinks(points);
    const ids = links.map((l) => l.id);
    expect(ids).toContain('sleep-spend-up');
    expect(ids).toContain('sleep-kcal-up');
    expect(ids).toContain('weekend-steps-up');
    const spend = links.find((l) => l.id === 'sleep-spend-up')!;
    expect(spend.en).toMatch(/After nights under 6 hours of sleep you spend about ฿\d/);
    expect(spend.th).toMatch(/หลังคืนที่นอนไม่ถึง 6 ชั่วโมง/);
  });

  it('finds nothing in data without patterns', () => {
    const store = new Store(null);
    const db = new HealthDb(null);
    for (let i = 1; i <= 90; i++) {
      const day = addDays('2026-11-08', -i);
      db.merge({ [day]: { steps: 7000 + (i % 7) * 10, sleep: sleep(400 + (i % 5) * 20) } }, true);
      store.addMoney(chat, { ts: `${day}T05:00:00Z`, day, amount: 300 + ((i * 37) % 50), category: 'shopping', payee: `Shop ${i}`, source: 'chat' });
    }
    expect(findLinks(dailyPoints(store, db, chat, NOW, TZ))).toEqual([]);
    expect(insightsText([])).toMatch(/No clear patterns yet/);
  });

  it('learns routines: places paid often, sleep times', () => {
    const { store, db } = world();
    const habits = findHabits(dailyPoints(store, db, chat, NOW, TZ), store.money(chat), store.food(chat), NOW, TZ);
    const cafe = habits.find((h) => h.id === 'payee-madeup cafe')!;
    expect(cafe.en).toMatch(/Made-up Cafe: about 5 times a week on weekdays, usually around 08:30, about ฿1,6\d\d a month/);
    const nights = habits.find((h) => h.id === 'sleep-times')!;
    expect(nights.en).toMatch(/fall asleep around 23:30 and wake around 06:45; at weekends you wake around 09:30, 2h 45m later/);
    const note = routinesNote(habits);
    expect(note).toMatch(/^Routines seen in the user's logs/);
    expect(note).not.toMatch(/🔂|🛏️/);
  });
});

describe('the weekly note', () => {
  it('sends up to 3 new findings, then waits 4 weeks before repeating one', () => {
    useLanguage(() => 'en');
    const { store, db } = world();
    const first = weeklyInsights(store, db, chat, NOW, TZ)!;
    expect(first.split('\n').filter((l) => /^\S+ /.test(l))).toHaveLength(5); // heading, 3 findings, footer
    const all = allFindings(store, db, chat, NOW, TZ);
    const nextWeek = new Date(NOW.getTime() + 7 * 86_400_000);
    const second = weeklyInsights(store, db, chat, nextWeek, TZ);
    // Different findings the next week (or nothing, when all were told).
    if (second) for (const line of first.split('\n').slice(1, 4)) expect(second).not.toContain(line);
    expect(all.length).toBeGreaterThanOrEqual(4);
  });

  it('is in the menu', () => {
    expect(MENU.some(([c]) => c === 'insights')).toBe(true);
  });
});
