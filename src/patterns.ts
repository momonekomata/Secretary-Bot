import type { HealthDb } from './healthdb';
import { t } from './i18n';
import { flowOf } from './money';
import type { Store, Txn } from './store';
import { localClock, localDay } from './time';

/**
 * Patterns across sleep, steps, spending and food, and the routines in them: worked out by the code from the
 * last 90 days (the AI only words them, when it mentions them). A link is reported only when the difference is
 * both big (20% or more) and clear (about 95% sure it isn't chance), with at least 5 days on each side.
 */

export interface Finding {
  id: string;
  kind: 'link' | 'habit';
  en: string;
  th: string;
  /** For ranking: bigger is more striking. */
  strength: number;
}

/** One day's numbers; missing when that kind of data wasn't recorded on it. */
export interface DayPoint {
  day: string;
  weekday: string;
  /** Sleep that ended on this day (the night before), minutes asleep. */
  sleepMin?: number;
  /** Local "HH:MM" of that sleep. */
  bedtime?: string;
  wake?: string;
  steps?: number;
  /** Spent on food, shopping and fun (THB). */
  spend?: number;
  kcal?: number;
}

/** Everyday spending, where mood and energy show (not rent, bills or loan payments). */
const EVERYDAY = new Set(['food', 'shopping', 'fun']);
const WINDOW_DAYS = 90;

const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const weekdayOf = (day: string) => ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'][new Date(`${day}T00:00:00Z`).getUTCDay()];
const isWeekend = (wd: string) => wd === 'sat' || wd === 'sun';

/** The last `days` finished days (yesterday back), with what was recorded on each. */
export function dailyPoints(store: Store, db: HealthDb | null, chatKey: string, now: Date, timeZone: string, days = WINDOW_DAYS): DayPoint[] {
  const today = localDay(now, timeZone);
  const from = addDays(today, -days);
  const to = addDays(today, -1);
  const points = new Map<string, DayPoint>();
  for (let d = from; d <= to; d = addDays(d, 1)) points.set(d, { day: d, weekday: weekdayOf(d) });
  for (const [day, r] of db?.range(from, to) ?? []) {
    const p = points.get(day);
    if (!p) continue;
    const steps = r.confirmed?.steps ?? r.steps;
    if (steps != null && steps > 0) p.steps = steps;
    if (r.sleep && r.sleep.asleepMin > 60) Object.assign(p, { sleepMin: r.sleep.asleepMin, bedtime: r.sleep.bedtime, wake: r.sleep.wake });
  }
  // Spending counts as 0 on days with nothing logged, but only from the first day anything was logged at all.
  const txns = store.money(chatKey).filter((x) => x.day >= from && x.day <= to && (x.currency ?? 'THB') === 'THB');
  const firstLogged = store.money(chatKey).reduce((m, x) => (x.day < m ? x.day : m), '9999');
  for (const p of points.values()) if (p.day >= firstLogged) p.spend = 0;
  for (const x of txns) if (EVERYDAY.has(x.category) && points.get(x.day)?.spend !== undefined) points.get(x.day)!.spend! += x.amount;
  // Calories only on days with food logged.
  for (const f of store.food(chatKey)) {
    const p = points.get(f.day);
    if (p) p.kcal = (p.kcal ?? 0) + f.kcal;
  }
  return [...points.values()];
}

// --- comparing two groups of days ---

const mean = (a: number[]) => a.reduce((s, x) => s + x, 0) / a.length;
const variance = (a: number[]) => {
  const m = mean(a);
  return a.reduce((s, x) => s + (x - m) ** 2, 0) / Math.max(1, a.length - 1);
};

export interface Comparison {
  a: number;
  b: number;
  nA: number;
  nB: number;
  /** (a - b) / b */
  rel: number;
  /** Difference in standard errors (Welch). */
  z: number;
}

/** Group A against group B, or null when there are too few days or the difference could be chance. */
export function compare(a: number[], b: number[], minDays = 5): Comparison | null {
  if (a.length < minDays || b.length < minDays) return null;
  const ma = mean(a);
  const mb = mean(b);
  if (mb <= 0) return null;
  const se = Math.sqrt(variance(a) / a.length + variance(b) / b.length);
  const z = se > 0 ? (ma - mb) / se : ma === mb ? 0 : Infinity * Math.sign(ma - mb);
  const rel = (ma - mb) / mb;
  if (Math.abs(rel) < 0.2 || Math.abs(z) < 2) return null;
  return { a: ma, b: mb, nA: a.length, nB: b.length, rel, z };
}

const baht = (n: number) => `฿${Math.round(n).toLocaleString('en-US')}`;
const thousands = (n: number) => Math.round(n).toLocaleString('en-US');
const hm = (min: number) => `${Math.floor(min / 60)}h ${String(Math.round(min % 60)).padStart(2, '0')}m`;
const hmTh = (min: number) => `${Math.floor(min / 60)} ชม. ${Math.round(min % 60)} นาที`;
const pct = (rel: number) => `${Math.round(Math.abs(rel) * 100)}%`;
const strength = (c: Comparison) => Math.min(Math.abs(c.rel), 3) * Math.min(Math.abs(c.z), 6);

/** Links between sleep, steps, spending and food. */
export function findLinks(points: DayPoint[]): Finding[] {
  const out: Finding[] = [];
  const pick = <K extends keyof DayPoint>(days: DayPoint[], k: K) => days.map((p) => p[k]).filter((v): v is NonNullable<DayPoint[K]> & number => typeof v === 'number');
  const short = points.filter((p) => p.sleepMin !== undefined && p.sleepMin < 360);
  const rested = points.filter((p) => p.sleepMin !== undefined && p.sleepMin >= 420);

  const spend = compare(pick(short, 'spend'), pick(rested, 'spend'));
  if (spend)
    out.push({
      id: `sleep-spend-${spend.rel > 0 ? 'up' : 'down'}`,
      kind: 'link',
      en: `💸 After nights under 6 hours of sleep you spend about ${baht(spend.a)} a day on food, shopping and fun, against ${baht(spend.b)} after 7 hours or more (${pct(spend.rel)} ${spend.rel > 0 ? 'more' : 'less'}; ${spend.nA} and ${spend.nB} days).`,
      th: `💸 หลังคืนที่นอนไม่ถึง 6 ชั่วโมง คุณใช้เงินกับอาหาร ช้อปปิ้ง และความบันเทิงราว ${baht(spend.a)} ต่อวัน เทียบกับ ${baht(spend.b)} หลังนอน 7 ชั่วโมงขึ้นไป (${spend.rel > 0 ? 'มากกว่า' : 'น้อยกว่า'} ${pct(spend.rel)} จาก ${spend.nA} และ ${spend.nB} วัน)`,
      strength: strength(spend),
    });
  const kcal = compare(pick(short, 'kcal'), pick(rested, 'kcal'));
  if (kcal)
    out.push({
      id: `sleep-kcal-${kcal.rel > 0 ? 'up' : 'down'}`,
      kind: 'link',
      en: `🍩 On days after short sleep (under 6 hours) you eat about ${thousands(kcal.a)} kcal, against ${thousands(kcal.b)} after 7 hours or more (${pct(kcal.rel)} ${kcal.rel > 0 ? 'more' : 'less'}).`,
      th: `🍩 วันหลังจากนอนน้อย (ไม่ถึง 6 ชั่วโมง) คุณกินราว ${thousands(kcal.a)} kcal เทียบกับ ${thousands(kcal.b)} kcal หลังนอน 7 ชั่วโมงขึ้นไป (${kcal.rel > 0 ? 'มากกว่า' : 'น้อยกว่า'} ${pct(kcal.rel)})`,
      strength: strength(kcal),
    });
  const steps = compare(pick(short, 'steps'), pick(rested, 'steps'));
  if (steps)
    out.push({
      id: `sleep-steps-${steps.rel > 0 ? 'up' : 'down'}`,
      kind: 'link',
      en: `🚶 After short nights you walk about ${thousands(steps.a)} steps, against ${thousands(steps.b)} after a full night (${pct(steps.rel)} ${steps.rel > 0 ? 'more' : 'fewer'}).`,
      th: `🚶 หลังคืนที่นอนน้อย คุณเดินราว ${thousands(steps.a)} ก้าว เทียบกับ ${thousands(steps.b)} ก้าวหลังนอนเต็มอิ่ม (${steps.rel > 0 ? 'มากกว่า' : 'น้อยกว่า'} ${pct(steps.rel)})`,
      strength: strength(steps),
    });

  // An active day and the sleep that follows it (recorded on the next day).
  const next = new Map(points.map((p) => [p.day, p]));
  const sleepAfter = (days: DayPoint[]) => days.map((p) => next.get(addDays(p.day, 1))?.sleepMin).filter((v): v is number => v !== undefined);
  const active = sleepAfter(points.filter((p) => (p.steps ?? 0) >= 8000));
  const still = sleepAfter(points.filter((p) => p.steps !== undefined && p.steps < 5000));
  const rest = compare(active, still);
  if (rest)
    out.push({
      id: `steps-sleep-${rest.rel > 0 ? 'up' : 'down'}`,
      kind: 'link',
      en: `😴 After days with 8,000+ steps you sleep ${hm(rest.a)}, against ${hm(rest.b)} after days under 5,000.`,
      th: `😴 หลังวันที่เดิน 8,000 ก้าวขึ้นไป คุณนอนได้ ${hmTh(rest.a)} เทียบกับ ${hmTh(rest.b)} หลังวันที่เดินไม่ถึง 5,000 ก้าว`,
      strength: strength(rest),
    });

  // Weekends against weekdays.
  const we = points.filter((p) => isWeekend(p.weekday));
  const wd = points.filter((p) => !isWeekend(p.weekday));
  const weSteps = compare(pick(we, 'steps'), pick(wd, 'steps'), 4);
  if (weSteps)
    out.push({
      id: `weekend-steps-${weSteps.rel > 0 ? 'up' : 'down'}`,
      kind: 'link',
      en: `📅 Weekends: ${thousands(weSteps.a)} steps a day, against ${thousands(weSteps.b)} on weekdays (${pct(weSteps.rel)} ${weSteps.rel > 0 ? 'more' : 'fewer'}).`,
      th: `📅 วันหยุดสุดสัปดาห์คุณเดินวันละ ${thousands(weSteps.a)} ก้าว เทียบกับ ${thousands(weSteps.b)} ก้าวในวันธรรมดา (${weSteps.rel > 0 ? 'มากกว่า' : 'น้อยกว่า'} ${pct(weSteps.rel)})`,
      strength: strength(weSteps),
    });
  const weSpend = compare(pick(we, 'spend'), pick(wd, 'spend'), 4);
  if (weSpend)
    out.push({
      id: `weekend-spend-${weSpend.rel > 0 ? 'up' : 'down'}`,
      kind: 'link',
      en: `📅 Weekends: about ${baht(weSpend.a)} a day on food, shopping and fun, against ${baht(weSpend.b)} on weekdays.`,
      th: `📅 วันหยุดสุดสัปดาห์คุณใช้เงินกับอาหาร ช้อปปิ้ง และความบันเทิงราววันละ ${baht(weSpend.a)} เทียบกับ ${baht(weSpend.b)} ในวันธรรมดา`,
      strength: strength(weSpend),
    });

  // A weekday that stands out for spending.
  const avgOthers = (wdKey: string) => pick(points.filter((p) => p.weekday !== wdKey), 'spend');
  let peak: { wd: string; c: Comparison } | null = null;
  for (const key of ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']) {
    const c = compare(pick(points.filter((p) => p.weekday === key), 'spend'), avgOthers(key), 4);
    if (c && c.rel >= 0.6 && (!peak || c.rel > peak.c.rel)) peak = { wd: key, c };
  }
  if (peak) {
    const names: Record<string, [string, string]> = {
      mon: ['Mondays', 'วันจันทร์'],
      tue: ['Tuesdays', 'วันอังคาร'],
      wed: ['Wednesdays', 'วันพุธ'],
      thu: ['Thursdays', 'วันพฤหัสบดี'],
      fri: ['Fridays', 'วันศุกร์'],
      sat: ['Saturdays', 'วันเสาร์'],
      sun: ['Sundays', 'วันอาทิตย์'],
    };
    const [en, th] = names[peak.wd];
    out.push({
      id: `peak-${peak.wd}`,
      kind: 'link',
      en: `🗓️ ${en} are your big spending day: about ${baht(peak.c.a)} on food, shopping and fun, against ${baht(peak.c.b)} on other days.`,
      th: `🗓️ ${th}เป็นวันที่คุณใช้เงินมากที่สุด: ราว ${baht(peak.c.a)} กับอาหาร ช้อปปิ้ง และความบันเทิง เทียบกับ ${baht(peak.c.b)} ในวันอื่น`,
      strength: strength(peak.c),
    });
  }
  return out.sort((a, b) => b.strength - a.strength);
}

// --- routines ---

/** "HH:MM" as minutes after noon, so a bedtime of 23:30 comes before 01:00. */
const fromNoon = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return ((h * 60 + m - 720 + 1440) % 1440);
};
const clockFromNoon = (min: number) => {
  const total = Math.round(min + 720) % 1440;
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
};
const median = (a: number[]) => {
  const s = [...a].sort((x, y) => x - y);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};

const payeeKey = (p: string) => p.toLowerCase().replace(/\s+/g, ' ').replace(/[^\p{L}\p{N} ]/gu, '').trim();

/** Routines: places paid often, sleep times, late eating. */
export function findHabits(points: DayPoint[], txns: Txn[], food: { ts: string; day: string }[], now: Date, timeZone: string): Finding[] {
  const out: Finding[] = [];
  const today = localDay(now, timeZone);
  const since = addDays(today, -60);

  // Places paid at least 6 times in 60 days.
  const groups = new Map<string, Txn[]>();
  for (const x of txns) {
    if (x.day < since || x.day >= today || flowOf(x.category) !== 'out' || !x.payee || ['own', 'savings', 'card_payment', 'loan', 'transfer'].includes(x.category)) continue;
    const k = payeeKey(x.payee);
    if (k) groups.set(k, [...(groups.get(k) ?? []), x]);
  }
  for (const list of groups.values()) {
    if (list.length < 6) continue;
    const perWeek = list.length / (60 / 7);
    const weekdays = list.filter((x) => !isWeekend(weekdayOf(x.day))).length / list.length;
    const when = weekdays >= 0.85 ? ['on weekdays', 'ในวันธรรมดา'] : weekdays <= 0.15 ? ['at weekends', 'ในวันหยุด'] : ['', ''];
    // The time of day, when the entries have real times (12:00 exactly is what an entry without a time gets) and agree.
    const mins = list.map((x) => localClock(new Date(x.ts), timeZone)).filter((c) => !(c.hour === 12 && c.minute === 0)).map((c) => c.hour * 60 + c.minute);
    let at: [string, string] = ['', ''];
    if (mins.length >= 4) {
      const s = [...mins].sort((a, b) => a - b);
      const q1 = s[Math.floor(s.length / 4)];
      const q3 = s[Math.floor((s.length * 3) / 4)];
      if (q3 - q1 <= 120) {
        const m = Math.round(median(mins) / 15) * 15;
        const clock = `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
        at = [`, usually around ${clock}`, ` มักจะราว ${clock}`];
      }
    }
    const monthly = (list.reduce((s, x) => s + x.amount, 0) / 60) * 30;
    const name = list[list.length - 1].payee;
    out.push({
      id: `payee-${payeeKey(name)}`,
      kind: 'habit',
      en: `🔂 ${name}: about ${perWeek >= 1 ? `${perWeek.toFixed(perWeek < 3 ? 1 : 0)} times a week` : `${(perWeek * 4.3).toFixed(0)} times a month`}${when[0] ? ` ${when[0]}` : ''}${at[0]}, about ${baht(monthly)} a month.`,
      th: `🔂 ${name}: ราว${perWeek >= 1 ? `สัปดาห์ละ ${perWeek.toFixed(perWeek < 3 ? 1 : 0)} ครั้ง` : `เดือนละ ${(perWeek * 4.3).toFixed(0)} ครั้ง`}${when[1] ? `${when[1]}` : ''}${at[1]} ประมาณเดือนละ ${baht(monthly)}`,
      strength: monthly / 500,
    });
  }

  // Sleep times: weeknights against weekend nights (the nights before Saturday and Sunday).
  const nights = points.filter((p) => p.bedtime && p.wake);
  const workNights = nights.filter((p) => !isWeekend(p.weekday));
  const weekendNights = nights.filter((p) => isWeekend(p.weekday));
  if (workNights.length >= 8) {
    const bed = median(workNights.map((p) => fromNoon(p.bedtime!)));
    const wake = median(workNights.map((p) => fromNoon(p.wake!)));
    let extra: [string, string] = ['', ''];
    if (weekendNights.length >= 3) {
      const weWake = median(weekendNights.map((p) => fromNoon(p.wake!)));
      if (weWake - wake >= 90) extra = [`; at weekends you wake around ${clockFromNoon(weWake)}, ${hm(weWake - wake)} later`, ` วันหยุดตื่นราว ${clockFromNoon(weWake)} ช้ากว่า ${hmTh(weWake - wake)}`];
    }
    out.push({
      id: 'sleep-times',
      kind: 'habit',
      en: `🛏️ On weeknights you usually fall asleep around ${clockFromNoon(bed)} and wake around ${clockFromNoon(wake)}${extra[0]}.`,
      th: `🛏️ คืนวันธรรมดาคุณมักหลับราว ${clockFromNoon(bed)} และตื่นราว ${clockFromNoon(wake)}${extra[1]}`,
      strength: 1 + (extra[0] ? 1 : 0),
    });
  }

  // Eating late: food logged after 22:00 on many of the days with food.
  const foodDays = new Map<string, boolean>();
  for (const f of food) {
    if (f.day < since || f.day >= today) continue;
    const c = localClock(new Date(f.ts), timeZone);
    foodDays.set(f.day, (foodDays.get(f.day) ?? false) || c.hour >= 22 || c.hour < 3);
  }
  const late = [...foodDays.values()].filter(Boolean).length;
  if (foodDays.size >= 14 && late / foodDays.size >= 0.3)
    out.push({
      id: 'late-eating',
      kind: 'habit',
      en: `🌙 You eat after 10 pm on ${late} of the ${foodDays.size} days with food logged.`,
      th: `🌙 คุณกินหลัง 4 ทุ่มใน ${late} จาก ${foodDays.size} วันที่บันทึกอาหาร`,
      strength: (late / foodDays.size) * 3,
    });
  return out.sort((a, b) => b.strength - a.strength);
}

export function allFindings(store: Store, db: HealthDb | null, chatKey: string, now: Date, timeZone: string): Finding[] {
  const points = dailyPoints(store, db, chatKey, now, timeZone);
  return [...findLinks(points), ...findHabits(points, store.money(chatKey), store.food(chatKey), now, timeZone)];
}

/** /insights and the insights tool: everything found, links first. */
export function insightsText(findings: Finding[]): string {
  const links = findings.filter((f) => f.kind === 'link');
  const habits = findings.filter((f) => f.kind === 'habit');
  if (!findings.length)
    return t(
      "🔍 No clear patterns yet. I look at the last 90 days of sleep, steps, spending and food, and only mention a pattern when it's big and clearly not chance. More logged days help.",
      '🔍 ยังไม่เห็นรูปแบบที่ชัดเจน ฉันดูข้อมูลการนอน ก้าวเดิน การใช้เงิน และอาหารย้อนหลัง 90 วัน และจะบอกเฉพาะรูปแบบที่ชัดเจนจริงๆ ยิ่งบันทึกมากวันยิ่งช่วยได้',
    );
  const pick = (f: Finding) => t(f.en, f.th);
  return [
    links.length ? t('🔍 Patterns in the last 90 days:', '🔍 รูปแบบในช่วง 90 วันที่ผ่านมา:') : '',
    ...links.map(pick),
    habits.length ? (links.length ? '\n' : '') + t('🔂 Your routines:', '🔂 กิจวัตรของคุณ:') : '',
    ...habits.map(pick),
  ]
    .filter(Boolean)
    .join('\n');
}

/** The weekly note: up to 3 findings not mentioned in the last 4 weeks, or null when there's nothing new. */
export function weeklyInsights(store: Store, db: HealthDb | null, chatKey: string, now: Date, timeZone: string): string | null {
  const today = localDay(now, timeZone);
  const fresh = allFindings(store, db, chatKey, now, timeZone).filter((f) => {
    const last = store.ranOn(`insight:${chatKey}:${f.id}`);
    return !last || last <= addDays(today, -28);
  });
  const chosen = [...fresh.filter((f) => f.kind === 'link'), ...fresh.filter((f) => f.kind === 'habit')].slice(0, 3);
  if (!chosen.length) return null;
  for (const f of chosen) store.markRan(`insight:${chatKey}:${f.id}`, today);
  return [t('🔍 Something I noticed this week:', '🔍 สิ่งที่ฉันสังเกตเห็นสัปดาห์นี้:'), ...chosen.map((f) => t(f.en, f.th)), t('(/insights shows everything I see.)', '(/insights เพื่อดูทั้งหมด)')].join('\n');
}

/** For the AI's context: the user's routines, in English, kept short. */
export function routinesNote(findings: Finding[]): string {
  const habits = findings.filter((f) => f.kind === 'habit').slice(0, 4);
  if (!habits.length) return '';
  return `Routines seen in the user's logs (use them naturally when relevant, e.g. for suggestions or reminders; don't recite them):\n${habits.map((h) => `- ${h.en.replace(/^\S+\s/, '')}`).join('\n')}`;
}
