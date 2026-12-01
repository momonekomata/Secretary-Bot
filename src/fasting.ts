import { t } from './i18n';
import type { FoodEntry } from './store';
import { localClock, parseHHMM, zonedTime } from './time';

/**
 * Intermittent fasting, measured from what the user eats.
 *
 * Every food diary entry is an "eating moment" (drinks under NO_BREAK_KCAL, such as black coffee, don't count). The
 * user can also mark moments without logging food: "start" = I just had my last bite, "end" = I just broke my fast.
 * A fast is a gap of at least MIN_FAST_HOURS between eating moments, except a gap that begins at an "end" mark (that
 * is the eating window) or finishes at a "start" mark (the user was eating until then).
 */

export interface FastingPlan {
  /** Hours of fasting per day, e.g. 16 for 16:8. */
  fastHours: number;
  /** When the eating window opens, "HH:MM" local time. */
  windowStart?: string;
  /** Messages when the window opens and shortly before it closes (needs windowStart). */
  reminders?: boolean;
}

export interface FastMark {
  ts: string;
  kind: 'start' | 'end';
}

export interface FastingData {
  plan?: FastingPlan;
  marks: FastMark[];
}

export interface Moment {
  ts: number;
  kind: 'food' | 'start' | 'end';
}

export interface Fast {
  start: number;
  end: number;
  hours: number;
}

/** Food or drink under this many kcal doesn't break a fast. */
export const NO_BREAK_KCAL = 20;
/** Gaps shorter than this are between meals, not fasts. */
export const MIN_FAST_HOURS = 8;
/** Without an eating moment in this long, the current fast is unknown (the user stopped logging). */
const STALE_HOURS = 72;
/** A fast this close to the goal (in hours) counts as reaching it. */
const GOAL_SLACK_HOURS = 0.1;
const HOUR = 3_600_000;

/** Parses a plan: "16:8", "16/8", "18:6", "20:4", "omad" (23:1) or just the fasting hours, "16". */
export function parsePlan(s: string): number | null {
  const v = s.trim().toLowerCase();
  if (v === 'omad') return 23;
  const pair = /^(\d{1,2})\s*[:/]\s*(\d{1,2})$/.exec(v);
  if (pair) return Number(pair[1]) + Number(pair[2]) === 24 && Number(pair[1]) >= 12 && Number(pair[1]) <= 23 ? Number(pair[1]) : null;
  const n = /^(\d{1,2})h?$/.exec(v);
  return n && Number(n[1]) >= 12 && Number(n[1]) <= 23 ? Number(n[1]) : null;
}

export function planLabel(p: FastingPlan): string {
  return p.fastHours === 23 ? 'OMAD (23:1)' : `${p.fastHours}:${24 - p.fastHours}`;
}

/** The eating window in minutes after local midnight; the end can pass midnight (over 1440). */
export function eatingWindow(p: FastingPlan | undefined): { start: number; end: number } | null {
  const start = p?.windowStart ? parseHHMM(p.windowStart) : null;
  if (start === null || !p) return null;
  return { start, end: start + (24 - p.fastHours) * 60 };
}

export const hhmm = (mins: number) => `${String(Math.floor(mins / 60) % 24).padStart(2, '0')}:${String(mins % 60).padStart(2, '0')}`;

/** Is the local time of `now` inside the eating window? */
export function inWindow(p: FastingPlan | undefined, now: Date, tz: string): boolean | null {
  const w = eatingWindow(p);
  if (!w) return null;
  const c = localClock(now, tz);
  const m = c.hour * 60 + c.minute;
  return (m >= w.start && m < w.end) || m + 1440 < w.end;
}

/** Eating moments from the food diary and the marks, oldest first. */
export function eatingMoments(food: FoodEntry[], marks: FastMark[]): Moment[] {
  return [
    ...food.filter((f) => f.kcal >= NO_BREAK_KCAL).map((f): Moment => ({ ts: Date.parse(f.ts), kind: 'food' })),
    ...marks.map((m): Moment => ({ ts: Date.parse(m.ts), kind: m.kind })),
  ]
    .filter((m) => Number.isFinite(m.ts))
    .sort((a, b) => a.ts - b.ts);
}

/** Finished fasts, oldest first. */
export function pastFasts(moments: Moment[], now: Date): Fast[] {
  const out: Fast[] = [];
  const upTo = moments.filter((m) => m.ts <= now.getTime());
  for (let i = 1; i < upTo.length; i++) {
    const a = upTo[i - 1];
    const b = upTo[i];
    const hours = (b.ts - a.ts) / HOUR;
    if (hours >= MIN_FAST_HOURS && a.kind !== 'end' && b.kind !== 'start') out.push({ start: a.ts, end: b.ts, hours });
  }
  return out;
}

export type FastState = { kind: 'fasting'; since: number; hours: number } | { kind: 'eating'; since: number } | { kind: 'unknown' };

/** Fasting since the last bite, eating since the fast was broken (an "end" mark), or unknown. */
export function currentState(moments: Moment[], now: Date): FastState {
  const last = moments.filter((m) => m.ts <= now.getTime()).at(-1);
  if (!last || now.getTime() - last.ts > STALE_HOURS * HOUR) return { kind: 'unknown' };
  if (last.kind === 'end') return { kind: 'eating', since: last.ts };
  return { kind: 'fasting', since: last.ts, hours: (now.getTime() - last.ts) / HOUR };
}

/** Days in a row (ending today, or yesterday when today's goal isn't reached yet) with a fast that reached the goal. */
export function streak(fasts: Fast[], state: FastState, goalHours: number, now: Date, tz: string): number {
  const goal = goalHours - GOAL_SLACK_HOURS;
  const metDays = new Set(fasts.filter((f) => f.hours >= goal).map((f) => localClock(new Date(f.end), tz).day));
  if (state.kind === 'fasting' && state.hours >= goal) metDays.add(localClock(now, tz).day);
  let n = 0;
  let day = new Date(now);
  if (!metDays.has(localClock(day, tz).day)) day = new Date(day.getTime() - 24 * HOUR);
  while (metDays.has(localClock(day, tz).day)) {
    n++;
    day = new Date(day.getTime() - 24 * HOUR);
  }
  return n;
}

export const duration = (hours: number) => {
  const mins = Math.max(0, Math.round(hours * 60));
  return `${Math.floor(mins / 60)}h ${String(mins % 60).padStart(2, '0')}m`;
};

const clockOf = (ms: number, tz: string) => {
  const c = localClock(new Date(ms), tz);
  return hhmm(c.hour * 60 + c.minute);
};

/** "Mon 30 Nov" in the user's time zone. */
const dayLabel = (ms: number, tz: string) =>
  new Intl.DateTimeFormat('en-GB', { timeZone: tz, weekday: 'short', day: 'numeric', month: 'short' }).format(new Date(ms));

export interface FastingSummary {
  plan?: FastingPlan;
  state: FastState;
  /** Fasts that finished in the last 7 days, newest first. */
  recent: Fast[];
  streak: number;
  goal: number;
  /** Something to show at all (a plan, or any eating moment). */
  active: boolean;
}

export function summarize(data: FastingData, food: FoodEntry[], now: Date, tz: string): FastingSummary {
  const moments = eatingMoments(food, data.marks);
  const fasts = pastFasts(moments, now);
  const state = currentState(moments, now);
  const goal = data.plan?.fastHours ?? 16;
  return {
    plan: data.plan,
    state,
    recent: fasts.filter((f) => now.getTime() - f.end <= 7 * 24 * HOUR).reverse(),
    streak: data.plan ? streak(fasts, state, goal, now, tz) : 0,
    goal,
    active: !!data.plan || !!data.marks.length,
  };
}

/** The /fast view. */
export function formatFasting(s: FastingSummary, now: Date, tz: string): string {
  const lines: string[] = [];
  const w = eatingWindow(s.plan);
  if (s.plan) {
    lines.push(
      t(`⏳ Fasting plan ${planLabel(s.plan)}`, `⏳ แผนอดอาหาร ${planLabel(s.plan)}`) +
        (w ? t(`, eating window ${hhmm(w.start)}–${hhmm(w.end)}`, ` ช่วงกิน ${hhmm(w.start)}–${hhmm(w.end)}`) : ''),
    );
  } else lines.push(t('⏳ Fasting (no plan set)', '⏳ การอดอาหาร (ยังไม่ได้ตั้งแผน)'));

  const st = s.state;
  if (st.kind === 'fasting') {
    const left = s.goal - st.hours;
    const reach = clockOf(st.since + s.goal * HOUR, tz);
    lines.push(
      t(`🕒 Fasting ${duration(st.hours)} since your last bite at ${clockOf(st.since, tz)}`, `🕒 อดมาแล้ว ${duration(st.hours)} ตั้งแต่คำสุดท้ายตอน ${clockOf(st.since, tz)}`),
      left > 0
        ? t(`🎯 ${duration(left)} to go for ${s.goal}h (at ${reach})`, `🎯 อีก ${duration(left)} จะครบ ${s.goal} ชม. (ตอน ${reach})`)
        : t(`🎉 ${s.goal}h goal reached at ${reach}`, `🎉 ครบเป้า ${s.goal} ชม. แล้วตอน ${reach}`),
    );
    lines.push(...stageLines(st.hours), pick(STAGES_NOTE));
    if (inWindow(s.plan, now, tz)) lines.push(t('🍽️ Your eating window is open.', '🍽️ ตอนนี้อยู่ในช่วงกินแล้ว'));
  } else if (st.kind === 'eating') {
    lines.push(
      t(
        `🍽️ Eating since you broke your fast at ${clockOf(st.since, tz)}. Send /fast start after your last meal.`,
        `🍽️ อยู่ในช่วงกิน ตั้งแต่เบรกฟาสต์ตอน ${clockOf(st.since, tz)} ส่ง /fast start หลังมื้อสุดท้ายนะ`,
      ),
    );
  } else {
    lines.push(
      t(
        'No meals logged in the last few days. Log what you eat, or send /fast start after your last bite.',
        'ไม่มีมื้ออาหารที่บันทึกไว้ในช่วงไม่กี่วันนี้ บันทึกสิ่งที่กิน หรือส่ง /fast start หลังคำสุดท้าย',
      ),
    );
  }

  if (s.plan) lines.push(t(`🔥 Streak: ${s.streak} day(s) in a row`, `🔥 ทำต่อเนื่อง ${s.streak} วัน`));
  if (s.recent.length) {
    lines.push('', t('Last 7 days:', '7 วันที่ผ่านมา:'));
    for (const f of s.recent) {
      const ok = f.hours >= s.goal - GOAL_SLACK_HOURS ? '✅' : '▫️';
      lines.push(`${s.plan ? `${ok} ` : '• '}${dayLabel(f.end, tz)}: ${duration(f.hours)} (${clockOf(f.start, tz)}–${clockOf(f.end, tz)})`);
    }
  }
  lines.push(
    '',
    t(
      'Fasts are measured from your food diary (drinks under 20 kcal don\'t count). /fast start · /fast end [HH:MM] · /fast plan 16:8 12:00 · /fast undo · /fast plan off',
      'นับจากบันทึกอาหาร (เครื่องดื่มต่ำกว่า 20 kcal ไม่นับ) /fast start · /fast end [HH:MM] · /fast plan 16:8 12:00 · /fast undo · /fast plan off',
    ),
  );
  return lines.join('\n');
}

/** A short English note for the AI (chat context and the morning briefing); "" when fasting isn't in use. */
export function fastingNote(s: FastingSummary, now: Date, tz: string): string {
  if (!s.active) return '';
  const parts: string[] = [];
  const w = eatingWindow(s.plan);
  parts.push(s.plan ? `plan ${planLabel(s.plan)}${w ? `, eating window ${hhmm(w.start)}-${hhmm(w.end)}` : ''}` : 'no plan set');
  const st = s.state;
  if (st.kind === 'fasting') parts.push(`fasting ${duration(st.hours)} since last bite at ${clockOf(st.since, tz)} (goal ${s.goal}h${st.hours >= s.goal ? ', reached' : ''}; typical stage now: ${fastStage(st.hours).stage.title[0]})`);
  else if (st.kind === 'eating') parts.push(`eating, fast broken at ${clockOf(st.since, tz)}`);
  else parts.push('current fast unknown (no recent meals logged)');
  if (s.plan) parts.push(`streak ${s.streak} day(s)`);
  const last = s.recent[0];
  if (last) parts.push(`last finished fast ${duration(last.hours)} (${dayLabel(last.end, tz)})`);
  if (inWindow(s.plan, now, tz)) parts.push('eating window open now');
  return `Intermittent fasting: ${parts.join('; ')}.`;
}

/** The full picture for the AI (fasting_status), in English. */
export function fastingReport(s: FastingSummary, now: Date, tz: string): string {
  const head = fastingNote({ ...s, active: true }, now, tz);
  const list = s.recent.map((f) => `- ${dayLabel(f.end, tz)}: ${duration(f.hours)} (${clockOf(f.start, tz)} to ${clockOf(f.end, tz)})${f.hours >= s.goal - GOAL_SLACK_HOURS ? ', goal reached' : ''}`);
  return [head, list.length ? `Fasts finished in the last 7 days, newest first:\n${list.join('\n')}` : 'No finished fasts (8 hours or more) in the last 7 days.'].join('\n');
}

/** Times of the window reminders ("HH:MM"): when it opens, and 30 minutes before it closes; "" when off. */
export function reminderTimes(p: FastingPlan | undefined): { open: string; closing: string } {
  const w = eatingWindow(p);
  if (!w || !p?.reminders) return { open: '', closing: '' };
  return { open: hhmm(w.start), closing: hhmm(w.end - 30) };
}

/** The "window is open" message, or null when reminders are off. */
export function windowOpenText(data: FastingData, food: FoodEntry[], now: Date, tz: string): string | null {
  const w = eatingWindow(data.plan);
  if (!w || !data.plan?.reminders) return null;
  const s = summarize(data, food, now, tz);
  const head = t(`🍽️ Your eating window is open until ${hhmm(w.end)}.`, `🍽️ ถึงช่วงกินแล้ว ถึง ${hhmm(w.end)}`);
  if (s.state.kind !== 'fasting') return head;
  const ok = s.state.hours >= s.goal - GOAL_SLACK_HOURS;
  return `${head}\n${t(
    `You've fasted ${duration(s.state.hours)}${ok ? ` 🎉 (goal ${s.goal}h)` : ` (goal ${s.goal}h)`}. Streak: ${s.streak} day(s).`,
    `อดมาแล้ว ${duration(s.state.hours)}${ok ? ` 🎉 (เป้า ${s.goal} ชม.)` : ` (เป้า ${s.goal} ชม.)`} ทำต่อเนื่อง ${s.streak} วัน`,
  )}`;
}

/** The "window closes soon" message, or null when reminders are off or the user already started fasting. */
export function windowClosingText(data: FastingData, now: Date, tz: string): string | null {
  const w = eatingWindow(data.plan);
  if (!w || !data.plan?.reminders || !inWindow(data.plan, now, tz)) return null; // e.g. sent late after a restart
  const lastStart = data.marks.filter((m) => m.kind === 'start' && Date.parse(m.ts) <= now.getTime()).at(-1);
  if (lastStart && now.getTime() - Date.parse(lastStart.ts) < 2 * HOUR) return null; // already fasting
  return t(
    `⏰ Your eating window closes at ${hhmm(w.end)}, in 30 minutes. Send /fast start after your last bite (or just tell me what you ate).`,
    `⏰ ช่วงกินจะปิดตอน ${hhmm(w.end)} อีก 30 นาที ส่ง /fast start หลังคำสุดท้าย (หรือบอกฉันว่ากินอะไรไปก็ได้)`,
  );
}

/** What the fasting actions need from the store. */
export interface FastingStore {
  fasting(chatKey: string): FastingData;
  food(chatKey: string): FoodEntry[];
  addFastMark(chatKey: string, mark: FastMark): void;
}

/** Records "fast started" (last bite) or "fast ended" (broke the fast) at `at`, and says how it stands. */
export function markFast(store: FastingStore, chatKey: string, kind: FastMark['kind'], at: Date, now: Date, tz: string): string {
  const before = eatingMoments(store.food(chatKey), store.fasting(chatKey).marks).filter((m) => m.ts < at.getTime()).at(-1);
  store.addFastMark(chatKey, { ts: at.toISOString(), kind });
  const s = summarize(store.fasting(chatKey), store.food(chatKey), now, tz);
  const time = clockOf(at.getTime(), tz);
  if (kind === 'start') {
    const reach = clockOf(at.getTime() + s.goal * HOUR, tz);
    return t(`⏳ Fast started at ${time}. ${s.goal}h is at ${reach}.`, `⏳ เริ่มอดอาหารตอน ${time} ครบ ${s.goal} ชม. ตอน ${reach}`);
  }
  const fast = s.recent.find((f) => f.end === at.getTime());
  if (fast) {
    const ok = fast.hours >= s.goal - GOAL_SLACK_HOURS;
    return (
      t(
        `🍽️ Fast ended at ${time}: ${duration(fast.hours)} ${ok ? `✅ (goal ${s.goal}h)` : `(goal ${s.goal}h)`}`,
        `🍽️ จบการอดอาหารตอน ${time}: ${duration(fast.hours)} ${ok ? `✅ (เป้า ${s.goal} ชม.)` : `(เป้า ${s.goal} ชม.)`}`,
      ) + (s.plan ? t(`\n🔥 Streak: ${s.streak} day(s)`, `\n🔥 ทำต่อเนื่อง ${s.streak} วัน`) : '')
    );
  }
  const since = before ? t(` (${duration((at.getTime() - before.ts) / HOUR)} since ${clockOf(before.ts, tz)})`, ` (${duration((at.getTime() - before.ts) / HOUR)} ตั้งแต่ ${clockOf(before.ts, tz)})`) : '';
  return t(`🍽️ Fast ended at ${time}${since}.`, `🍽️ จบการอดอาหารตอน ${time}${since}`);
}

/**
 * When a mark happened: "" or "now" is now; "HH:MM" is that time today, or yesterday when that is still ahead; an
 * ISO 8601 time is used as is. Null when it can't be read or is in the future.
 */
export function parseWhen(arg: string, now: Date, tz: string): Date | null {
  const v = arg.trim().toLowerCase();
  if (!v || v === 'now') return now;
  const mins = parseHHMM(v.replace('.', ':'));
  if (mins !== null) {
    const [y, mo, d] = localClock(now, tz).day.split('-').map(Number);
    let at = zonedTime(y, mo, d, Math.floor(mins / 60), mins % 60, tz);
    if (at.getTime() > now.getTime()) at = new Date(at.getTime() - 24 * HOUR);
    return at;
  }
  const iso = Date.parse(arg.trim());
  return Number.isFinite(iso) && iso <= now.getTime() + 60_000 ? new Date(Math.min(iso, now.getTime())) : null;
}

// --- stages of a fast ---

export interface FastStage {
  /** Hours since the last bite when this stage typically begins. */
  hours: number;
  icon: string;
  title: [string, string];
  detail: [string, string];
}

/**
 * What typically happens in the body as a fast goes on. Timings are common approximations (they vary with the person,
 * the last meal and activity), shown for motivation, not as medical facts.
 */
export const FAST_STAGES: FastStage[] = [
  { hours: 0, icon: '🍽️', title: ['Digesting', 'กำลังย่อยอาหาร'], detail: ['Blood sugar rises after your meal and insulin moves it into your cells.', 'น้ำตาลในเลือดสูงขึ้นหลังมื้ออาหาร อินซูลินพาน้ำตาลเข้าสู่เซลล์'] },
  { hours: 4, icon: '📉', title: ['Insulin level decreases', 'อินซูลินลดลง'], detail: ['Blood sugar settles and insulin falls, so your body stops storing and starts using its reserves.', 'น้ำตาลในเลือดคงที่และอินซูลินลดลง ร่างกายเลิกเก็บสะสมและเริ่มใช้พลังงานสำรอง'] },
  { hours: 8, icon: '🔋', title: ['Glycogen breakdown', 'สลายไกลโคเจน'], detail: ['Your liver breaks down stored glycogen to keep blood sugar steady.', 'ตับสลายไกลโคเจนที่สะสมไว้ เพื่อรักษาระดับน้ำตาลในเลือด'] },
  { hours: 12, icon: '🔥', title: ['Fat burning', 'เริ่มเผาผลาญไขมัน'], detail: ['Glycogen runs low and your body turns more and more to fat for energy.', 'ไกลโคเจนเริ่มหมด ร่างกายหันมาใช้ไขมันเป็นพลังงานมากขึ้นเรื่อยๆ'] },
  { hours: 16, icon: '⚡', title: ['Ketosis begins!', 'เข้าสู่คีโตซิส!'], detail: ['Your liver turns fat into ketones, an extra fuel for your brain and muscles.', 'ตับเปลี่ยนไขมันเป็นคีโตน พลังงานสำรองสำหรับสมองและกล้ามเนื้อ'] },
  { hours: 18, icon: '♻️', title: ['Autophagy and cellular cleanup', 'ออโตฟาจีและการซ่อมแซมเซลล์'], detail: ['Cells start recycling old and damaged parts; this cleanup builds as the fast goes on.', 'เซลล์เริ่มรีไซเคิลส่วนที่เก่าและเสียหาย และจะเพิ่มขึ้นเมื่ออดนานขึ้น'] },
  { hours: 24, icon: '🧬', title: ['Deeper ketosis and autophagy', 'คีโตซิสและออโตฟาจีเข้มข้นขึ้น'], detail: ['Ketones keep rising and growth hormone goes up, which helps protect muscle.', 'คีโตนเพิ่มขึ้นต่อเนื่อง และโกรทฮอร์โมนสูงขึ้น ช่วยปกป้องกล้ามเนื้อ'] },
  { hours: 48, icon: '💪', title: ['Growth hormone high', 'โกรทฮอร์โมนสูง'], detail: ['Growth hormone is well above normal and insulin sensitivity improves. Fasts this long are best done with a doctor\'s advice.', 'โกรทฮอร์โมนสูงกว่าปกติมาก และความไวต่ออินซูลินดีขึ้น การอดนานขนาดนี้ควรปรึกษาแพทย์'] },
  { hours: 72, icon: '🛡️', title: ['Immune cell renewal', 'ฟื้นฟูเซลล์ภูมิคุ้มกัน'], detail: ['Old immune cells are broken down and new ones made. Very long fasts need medical supervision.', 'เซลล์ภูมิคุ้มกันเก่าถูกสลายและสร้างใหม่ การอดนานมากควรอยู่ในความดูแลของแพทย์'] },
];

const pick = (pair: [string, string]) => t(pair[0], pair[1]);

/** The stage at `hours` into a fast, the next one, and how long until it. */
export function fastStage(hours: number): { index: number; stage: FastStage; next: FastStage | null; toNext: number | null } {
  let index = 0;
  for (const [i, st] of FAST_STAGES.entries()) if (hours >= st.hours) index = i;
  const next = FAST_STAGES[index + 1] ?? null;
  return { index, stage: FAST_STAGES[index], next, toNext: next ? next.hours - hours : null };
}

/** The stages in the current language, for the app (with which are reached). */
export function stagesView(hours: number | null) {
  const cur = hours === null ? -1 : fastStage(hours).index;
  return FAST_STAGES.map((st, i) => ({ hours: st.hours, icon: st.icon, title: pick(st.title), detail: pick(st.detail), reached: i <= cur, current: i === cur }));
}

/** Two lines for /fast: the stage now, and the next one. */
export function stageLines(hours: number): string[] {
  const { stage, next, toNext } = fastStage(hours);
  return [
    `${stage.icon} ${pick(stage.title)}: ${pick(stage.detail)}`,
    ...(next && toNext !== null ? [t(`⏭️ Next: ${next.icon} ${pick(next.title)} in ${duration(toNext)}`, `⏭️ ถัดไป: ${next.icon} ${pick(next.title)} ในอีก ${duration(toNext)}`)] : []),
  ];
}

export const STAGES_NOTE = ["(Typical timings; they vary from person to person. Not medical advice.)", '(เวลาโดยประมาณ แตกต่างกันในแต่ละคน ไม่ใช่คำแนะนำทางการแพทย์)'] as [string, string];
