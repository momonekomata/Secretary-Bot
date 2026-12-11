// Looking back over the log: charges that repeat (subscriptions, memberships, plans), and the summary of a finished
// budget month, sent by itself at the evening money check in the first days of the next one.
import { accountStatus, moveOf } from './accounts';
import { t } from './i18n';
import { shortDay } from './loans';
import { baht, flowOf, labelOf, payeeLines, periodOf, samePayee, totals } from './money';
import type { Store, Txn } from './store';
import { localClock } from './time';

export interface Subscription {
  payee: string;
  /** The latest charge. */
  amount: number;
  cadence: 'monthly' | 'yearly';
  count: number;
  last: string;
  /** When the next charge is expected. */
  next: string;
  /** What it costs per month (a yearly one divided by 12). */
  perMonth: number;
  /** No charge for well over one cycle: probably cancelled. */
  stopped: boolean;
  /** Told by the user (with its charge day), rather than found in the log. */
  saved?: { day: number; month?: number };
}

export type SavedSubscription = NonNullable<import('./store').Budget['subscriptions']>[number];

const dayMs = (d: string) => Date.parse(`${d}T00:00:00Z`);
const gapDays = (a: string, b: string) => Math.round((dayMs(b) - dayMs(a)) / 86_400_000);
const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};
const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/** The same day `months` later, clamped to the month's length. */
function addMonths(day: string, months: number): string {
  const [y, m, d] = day.split('-').map(Number);
  const first = new Date(Date.UTC(y, m - 1 + months, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  return new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), Math.min(d, last))).toISOString().slice(0, 10);
}

/** Groups of charges at the same payee. */
function byPayee(txns: Txn[]): Txn[][] {
  const groups: Txn[][] = [];
  for (const x of txns) {
    const g = groups.find((g) => norm(g[0].payee) === norm(x.payee) || samePayee(g[0].payee, x.payee));
    if (g) g.push(x);
    else groups.push([x]);
  }
  return groups;
}

/** Charges of about the same amount (within `tolerance`), so a shop's subscription stands apart from other purchases there. */
function byAmount(txns: Txn[], tolerance: number): Txn[][] {
  const out: Txn[][] = [];
  for (const x of [...txns].sort((a, b) => a.amount - b.amount)) {
    const g = out[out.length - 1];
    if (g && x.amount <= g[0].amount * (1 + tolerance)) g.push(x);
    else out.push([x]);
  }
  return out.map((g) => g.sort((a, b) => a.day.localeCompare(b.day)));
}

/**
 * Charges that repeat: at the same payee, about the same amount, about once a month (26-35 days apart) or once a year
 * (350-380). Two charges are enough when the amount is the same; shops visited often don't count.
 */
export function findSubscriptions(txns: Txn[], today: string, notSubscriptions: string[] = []): Subscription[] {
  const spending = txns.filter((x) => !x.currency && flowOf(x.category) === 'out' && !['loan', 'transfer'].includes(x.category)).sort((a, b) => a.day.localeCompare(b.day));
  const out: Subscription[] = [];
  for (const group of byPayee(spending)) {
    if (group.length < 2) continue;
    if (!/[\p{L}\p{N}]/u.test(group[0].payee) || /^(unknown|n\/?a|ไม่ทราบ|ไม่ระบุ)$/i.test(group[0].payee.trim())) continue; // no payee ("?"): can't tell what it is
    if (notSubscriptions.some((n) => isNamed(group[0].payee, n))) continue; // the user said it isn't one
    if (group.some((x) => IN_GAME.test(`${x.payee} ${x.note ?? ''}`))) continue; // gems, coins, top-ups in a game
    for (const run of byAmount(group, 0.1)) {
      if (run.length < 2) continue;
      const months = new Set(run.map((x) => x.day.slice(0, 7))).size;
      if (run.length / months > 1.25) continue; // several a month: a shop, not a subscription
      if (differentItems(run)) continue; // notes name different things bought: separate purchases at one price
      const amounts = run.map((x) => x.amount);
      if (run.length === 2 && Math.max(...amounts) > Math.min(...amounts) * 1.02) continue;
      const gaps = run.slice(1).map((x, i) => gapDays(run[i].day, x.day));
      const g = median(gaps);
      const cadence = g >= 26 && g <= 35 ? 'monthly' : g >= 350 && g <= 380 ? 'yearly' : null;
      if (!cadence) continue;
      // A subscription keeps to its cycle: never two charges within three weeks, and most gaps (two in three) on the
      // cycle. Purchases that just happen to be about a month apart on average don't.
      const [lo, hi] = cadence === 'monthly' ? [26, 35] : [350, 380];
      if (gaps.some((d) => d < 20) || gaps.filter((d) => d >= lo && d <= hi).length < Math.ceil((gaps.length * 2) / 3)) continue;
      const last = run[run.length - 1];
      const step = cadence === 'monthly' ? 1 : 12;
      let next = addMonths(last.day, step);
      while (next < today && gapDays(next, today) < 20) next = addMonths(next, step);
      out.push({
        payee: last.payee,
        amount: last.amount,
        cadence,
        count: run.length,
        last: last.day,
        next,
        perMonth: Math.round((cadence === 'monthly' ? last.amount : last.amount / 12) * 100) / 100,
        stopped: gapDays(last.day, today) > (cadence === 'monthly' ? 50 : 410),
      });
    }
  }
  return out.sort((a, b) => Number(a.stopped) - Number(b.stopped) || b.perMonth - a.perMonth);
}

const textHas = (text: string, name: string) => !!norm(name) && norm(text).includes(norm(name));
/** A payee and a name the user gave for it, one inside the other ("Game Studio" for "GAME STUDIO (HK) LTD"). */
const isNamed = (payee: string, name: string) => textHas(payee, name) || textHas(name, payee);

/**
 * True when the charges' notes say different things were bought ("Season pass", then "Lucky bag"): two notes that
 * share no word of 4+ letters (months, years and numbers aside). "Netflix November" and "Netflix December" share one.
 */
export function differentItems(run: Txn[]): boolean {
  const MONTH_WORDS = /^(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*$|^\d+$/;
  const words = (n: string) => new Set(n.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 4 && !MONTH_WORDS.test(w)));
  const notes = run.map((x) => words(x.note ?? '')).filter((w) => w.size);
  if (notes.length < 2) return false;
  for (let i = 0; i < notes.length; i++) for (let j = i + 1; j < notes.length; j++) if ([...notes[i]].some((w) => notes[j].has(w))) return false;
  return true;
}

/** Purchases inside games: bought whenever, often at the same price, never a subscription. */
const IN_GAME = /\b(gems?|diamonds?|crystals?|robux|v-?bucks|gacha|in-?game|game ?top-?up|lucky ?bag)\b|เติมเกม|เติมเพชร|เพชร|กาชา/i;
const sameSub = (s: SavedSubscription, payee: string, amount: number) =>
  (textHas(payee, s.name) || samePayee(payee, s.name)) && Math.abs(amount - s.amount) <= s.amount * 0.15;

/** Day `d` of a month, clamped to its length (the 31st in a short month is its last day). */
function onDay(y: number, m0: number, d: number): string {
  const first = new Date(Date.UTC(y, m0, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  return new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), Math.min(d, last))).toISOString().slice(0, 10);
}

/** The next charge day of a saved subscription, today or later. */
export function nextCharge(s: SavedSubscription, today: string): string {
  const [y, m] = today.split('-').map(Number);
  if (s.cadence === 'yearly') {
    const here = onDay(y, (s.month ?? 1) - 1, s.day);
    return here >= today ? here : onDay(y + 1, (s.month ?? 1) - 1, s.day);
  }
  const here = onDay(y, m - 1, s.day);
  return here >= today ? here : onDay(y, m, s.day);
}

/** A saved subscription from what the user said: a name, an amount, and a charge date (or a day of the month). */
export function cleanSubscription(name: unknown, amount: unknown, cadence: unknown, when: unknown): SavedSubscription | null {
  const n = String(name ?? '').trim().replace(/\s+/g, ' ').slice(0, 60);
  const a = Math.round(Number(String(amount ?? '').replace(/[,฿]/g, '')) * 100) / 100;
  const c = cadence === 'yearly' ? 'yearly' : 'monthly';
  const w = String(when ?? '').trim();
  const date = /^(\d{4})-(\d{2})-(\d{2})$/.exec(w);
  const day = date ? Number(date[3]) : /^\d{1,2}$/.test(w) ? Number(w) : NaN;
  const month = date ? Number(date[2]) : undefined;
  if (n.replace(/[\s.,'’-]+/g, '').length < 2 || !(a > 0) || !(day >= 1 && day <= 31) || (c === 'yearly' && !(month && month >= 1 && month <= 12))) return null;
  return { name: n, amount: a, cadence: c, day, ...(c === 'yearly' ? { month } : {}) };
}

/** Saves one (replacing the one with the same name), or with null removes the one called `name`. Returns the one replaced or removed. */
export function setSubscription(store: Store, chatKey: string, name: string, sub: SavedSubscription | null): SavedSubscription | undefined {
  const all = store.budget(chatKey).subscriptions ?? [];
  const key = norm(sub?.name ?? name);
  const old = all.find((s) => norm(s.name) === key) ?? (sub ? undefined : all.find((s) => textHas(s.name, name) || textHas(name, s.name)));
  const rest = all.filter((s) => s !== old);
  // Saving one undoes an earlier "that's not a subscription" for the same name.
  const not = (store.budget(chatKey).notSubscriptions ?? []).filter((n) => !(sub && isNamed(sub.name, n)));
  store.updateBudget(chatKey, { subscriptions: sub ? [...rest, sub] : rest.length ? rest : undefined, notSubscriptions: not.length ? not : undefined });
  return old;
}

/**
 * "That's not a subscription" (or /subscriptions remove): forgets a saved one with that name, and when the charges
 * were only found in the log, stops counting that payee as one. `notOne` says so even when a saved one was forgotten.
 * Returns what changed, or null when nothing by that name was found.
 */
export function dismissSubscription(store: Store, chatKey: string, name: string, today: string, notOne = false): { forgot?: string; ignored?: string } | null {
  const forgot = setSubscription(store, chatKey, name, null)?.name;
  const found = findSubscriptions(store.money(chatKey), today, store.budget(chatKey).notSubscriptions).find((f) => isNamed(f.payee, name));
  const ignore = (notOne || !forgot) && (found || notOne) ? (found?.payee ?? name.trim()) : undefined;
  if (ignore) {
    const not = store.budget(chatKey).notSubscriptions ?? [];
    if (!not.some((n) => norm(n) === norm(ignore))) store.updateBudget(chatKey, { notSubscriptions: [...not, ignore].slice(-100) });
  }
  if (!forgot && !ignore) return null;
  return { ...(forgot ? { forgot } : {}), ...(ignore ? { ignored: ignore } : {}) };
}

/** What /subscriptions remove and the app say after dismissSubscription. */
export function dismissedText(r: { forgot?: string; ignored?: string } | null, name: string): string {
  if (!r) return t(`🔁 Nothing called "${name}" among your subscriptions.`, `🔁 ไม่พบ "${name}" ในรายการค่าสมาชิก`);
  if (r.ignored) return t(`🔁 Got it: ${r.ignored} isn't a subscription. I won't list it or remind you about it again.`, `🔁 รับทราบ: ${r.ignored} ไม่ใช่ค่าสมาชิก จะไม่แสดงหรือเตือนอีก`);
  return t(`🔁 Forgot ${r.forgot}.`, `🔁 ลบ ${r.forgot} แล้ว`);
}

/** The subscriptions the user told about (with their charges found in the log), then the ones found only in the log. */
export function allSubscriptions(store: Store, chatKey: string, today: string): Subscription[] {
  const saved = store.budget(chatKey).subscriptions ?? [];
  const txns = store.money(chatKey).filter((x) => !x.currency && flowOf(x.category) === 'out');
  const told: Subscription[] = saved.map((s) => {
    const hits = txns.filter((x) => sameSub(s, x.payee, x.amount) || (!!x.note && textHas(x.note, s.name) && Math.abs(x.amount - s.amount) <= s.amount * 0.15)).sort((a, b) => a.day.localeCompare(b.day));
    return {
      payee: s.name,
      amount: s.amount,
      cadence: s.cadence,
      count: hits.length,
      last: hits[hits.length - 1]?.day ?? '',
      next: nextCharge(s, today),
      perMonth: Math.round((s.cadence === 'monthly' ? s.amount : s.amount / 12) * 100) / 100,
      stopped: false,
      saved: { day: s.day, ...(s.month ? { month: s.month } : {}) },
    };
  });
  const found = findSubscriptions(store.money(chatKey), today, store.budget(chatKey).notSubscriptions).filter((f) => !saved.some((s) => sameSub(s, f.payee, f.amount)));
  return [...told.sort((a, b) => b.perMonth - a.perMonth), ...found];
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTHS_TH = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];

export function subscriptionsText(store: Store, chatKey: string, now: Date, timeZone: string): string {
  const today = localClock(now, timeZone).day;
  const all = allSubscriptions(store, chatKey, today);
  const active = all.filter((s) => !s.stopped);
  const stopped = all.filter((s) => s.stopped);
  if (!all.length)
    return t(
      '🔁 No repeating charges yet. Tell me about a subscription ("Netflix ฿419 on the 5th"), or I spot them once at least two of the same charge, a month (or a year) apart, are logged.',
      '🔁 ยังไม่มีรายการที่เรียกเก็บซ้ำ บอกได้เลยว่ามีค่าสมาชิกอะไรบ้าง ("Netflix ฿419 ทุกวันที่ 5") หรือฉันจะเห็นเองเมื่อมีรายการเดียวกันบันทึกไว้อย่างน้อยสองครั้ง ห่างกันหนึ่งเดือน (หรือหนึ่งปี)',
    );
  const line = (s: Subscription) => {
    if (s.saved) {
      const when =
        s.cadence === 'monthly'
          ? t(`monthly on day ${s.saved.day}`, `รายเดือน ทุกวันที่ ${s.saved.day}`)
          : t(`yearly on ${s.saved.day} ${MONTHS[(s.saved.month ?? 1) - 1]}`, `รายปี ทุก ${s.saved.day} ${MONTHS_TH[(s.saved.month ?? 1) - 1]}`);
      const seen = s.last ? t(`last charge logged ${shortDay(s.last)}`, `เรียกเก็บล่าสุดที่บันทึกไว้ ${shortDay(s.last)}`) : t('no charge logged yet', 'ยังไม่มีรายการที่บันทึกไว้');
      return t(`• 📌 ${s.payee} ${baht(s.amount)} ${when}, next ${shortDay(s.next)} (${seen})`, `• 📌 ${s.payee} ${baht(s.amount)} ${when} ครั้งต่อไป ${shortDay(s.next)} (${seen})`);
    }
    return s.cadence === 'monthly'
      ? t(`• ${s.payee} ${baht(s.amount)} monthly (${s.count}×), last ${shortDay(s.last)}, next about ${shortDay(s.next)}`, `• ${s.payee} ${baht(s.amount)} รายเดือน (${s.count} ครั้ง) ล่าสุด ${shortDay(s.last)} ครั้งต่อไปประมาณ ${shortDay(s.next)}`)
      : t(`• ${s.payee} ${baht(s.amount)} yearly (${s.count}×), last ${shortDay(s.last)}, next about ${shortDay(s.next)}`, `• ${s.payee} ${baht(s.amount)} รายปี (${s.count} ครั้ง) ล่าสุด ${shortDay(s.last)} ครั้งต่อไปประมาณ ${shortDay(s.next)}`);
  };
  const perMonth = Math.round(active.reduce((n, s) => n + s.perMonth, 0));
  return [
    t('🔁 Your subscriptions and charges that repeat (📌 = you told me; the rest are found in the log):', '🔁 ค่าสมาชิกและรายการที่เรียกเก็บซ้ำ (📌 = คุณบอกไว้ ที่เหลือพบจากรายการที่บันทึก):'),
    ...active.map(line),
    ...(active.length ? [t(`About ${baht(perMonth)} a month together (${baht(perMonth * 12)} a year).`, `รวมประมาณเดือนละ ${baht(perMonth)} (ปีละ ${baht(perMonth * 12)})`)] : []),
    ...(stopped.length ? [t(`Seem to have stopped: ${stopped.map((s) => `${s.payee} (last ${shortDay(s.last)})`).join(', ')}.`, `ดูเหมือนหยุดแล้ว: ${stopped.map((s) => `${s.payee} (ล่าสุด ${shortDay(s.last)})`).join(', ')}`)] : []),
  ].join('\n');
}

const addDay = (d: string, n: number) => new Date(dayMs(d) + n * 86_400_000).toISOString().slice(0, 10);

/**
 * For the evening money check: what's charged tomorrow (saved subscriptions on their day, and ones found in the log
 * on the expected day), once per charge, unless that charge is already logged.
 */
export function subscriptionReminders(store: Store, chatKey: string, now: Date, timeZone: string): string[] {
  const today = localClock(now, timeZone).day;
  const tomorrow = addDay(today, 1);
  const due = allSubscriptions(store, chatKey, tomorrow).filter((s) => !s.stopped && s.next === tomorrow && !(s.last && gapDays(s.last, tomorrow) <= 5));
  const fresh = due.filter((s) => {
    const key = `sub-remind:${chatKey}:${norm(s.payee)}`;
    if (store.ranOn(key) === tomorrow) return false;
    store.markRan(key, tomorrow);
    return true;
  });
  if (!fresh.length) return [];
  const item = (s: Subscription) => `${s.payee} ${baht(s.amount)}${s.saved ? '' : t(' (likely, from past charges)', ' (น่าจะ จากรายการที่ผ่านมา)')}`;
  return [t(`🔁 Charged tomorrow: ${fresh.map(item).join(' · ')}. Make sure there's enough on the card or account.`, `🔁 พรุ่งนี้จะถูกเรียกเก็บ: ${fresh.map(item).join(' · ')} ตรวจสอบว่ามีเงินในบัตรหรือบัญชีพอ`)];
}

/**
 * A note when the log shows a repeating charge that wasn't there before (the first time this runs, what's already
 * there is taken as known, so it doesn't announce them all at once).
 */
export function newSubscriptionNotes(store: Store, chatKey: string, now: Date, timeZone: string): string[] {
  const today = localClock(now, timeZone).day;
  const found = allSubscriptions(store, chatKey, today).filter((s) => !s.saved && !s.stopped);
  const key = (s: Subscription) => `${norm(s.payee)}:${s.cadence}`;
  const seen = store.budget(chatKey).subscriptionsSeen;
  const keys = found.map(key);
  if (!seen) {
    store.updateBudget(chatKey, { subscriptionsSeen: keys });
    return [];
  }
  const fresh = found.filter((s) => !seen.includes(key(s)));
  if (!fresh.length) return [];
  store.updateBudget(chatKey, { subscriptionsSeen: [...seen, ...fresh.map(key)].slice(-200) });
  return fresh.map((s) =>
    s.cadence === 'monthly'
      ? t(`🔁 New repeating charge spotted: ${s.payee} ${baht(s.amount)} a month (${s.count} charges, last ${shortDay(s.last)}). I'll remind you the evening before the next one, about ${shortDay(s.next)}. /subscriptions lists them all.`, `🔁 พบรายการเรียกเก็บซ้ำใหม่: ${s.payee} ${baht(s.amount)} ต่อเดือน (${s.count} ครั้ง ล่าสุด ${shortDay(s.last)}) จะเตือนตอนเย็นก่อนครั้งถัดไป ประมาณ ${shortDay(s.next)} ดูทั้งหมดที่ /subscriptions`)
      : t(`🔁 New yearly charge spotted: ${s.payee} ${baht(s.amount)} a year (last ${shortDay(s.last)}, next about ${shortDay(s.next)}). /subscriptions lists them all.`, `🔁 พบรายการเรียกเก็บรายปีใหม่: ${s.payee} ${baht(s.amount)} ต่อปี (ล่าสุด ${shortDay(s.last)} ครั้งถัดไปประมาณ ${shortDay(s.next)}) ดูทั้งหมดที่ /subscriptions`),
  );
}

const signed = (n: number) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${baht(Math.abs(Math.round(n)))}`;
const change = (now: number, before: number) => {
  if (!before) return now ? t('new', 'ใหม่') : '';
  const p = Math.round(((now - before) / before) * 100);
  return p === 0 ? t('same as before', 'เท่าเดิม') : `${p > 0 ? '↑' : '↓'} ${Math.abs(p)}%`;
};

/** A finished budget month (`back` months ago) against the one before it. Null when nothing was logged in it. */
export function monthSummary(store: Store, chatKey: string, now: Date, timeZone: string, back = 1): string | null {
  const budget = store.budget(chatKey);
  const all = store.money(chatKey);
  const p = periodOf(now, timeZone, budget.startDay, back);
  const q = periodOf(now, timeZone, budget.startDay, back + 1);
  const txns = all.filter((x) => x.day >= p.from && x.day < p.to);
  if (!txns.length) return null;
  const before = all.filter((x) => x.day >= q.from && x.day < q.to);
  const cur = totals(txns);
  const prev = totals(before);
  const lines = [t(`📊 ${p.label}: how the month went`, `📊 ${p.label}: สรุปทั้งเดือน`)];
  lines.push(
    t(`Spent ${baht(Math.round(cur.spent))}`, `ใช้ไป ${baht(Math.round(cur.spent))}`) +
      (budget.monthly ? t(` of ${baht(budget.monthly)} (${Math.round((cur.spent / budget.monthly) * 100)}%)`, ` จากงบ ${baht(budget.monthly)} (${Math.round((cur.spent / budget.monthly) * 100)}%)`) : '') +
      (before.length ? t(` · ${change(cur.spent, prev.spent)} vs ${baht(Math.round(prev.spent))} the month before`, ` · ${change(cur.spent, prev.spent)} เทียบกับ ${baht(Math.round(prev.spent))} เดือนก่อน`) : ''),
  );
  if (cur.income) lines.push(t(`Income ${baht(Math.round(cur.income))} · net ${signed(cur.income - cur.spent)}`, `รายรับ ${baht(Math.round(cur.income))} · สุทธิ ${signed(cur.income - cur.spent)}`));
  const cats = Object.entries(cur.byCategory).sort((a, b) => b[1] - a[1]).slice(0, 6);
  for (const [c, n] of cats) {
    const was = prev.byCategory[c] ?? 0;
    const limit = budget.categories?.[c];
    lines.push(`• ${labelOf(c)} ${baht(Math.round(n))}${limit ? ` / ${baht(limit)}${n > limit ? ' ⚠️' : ''}` : ''}${before.length ? ` (${change(n, was)})` : ''}`);
  }
  // What stands out: categories up by at least 30% and ฿1,000.
  const up = Object.entries(cur.byCategory)
    .filter(([c, n]) => before.length && n - (prev.byCategory[c] ?? 0) >= 1000 && n >= (prev.byCategory[c] ?? 0) * 1.3)
    .map(([c, n]) => `${labelOf(c)} ${signed(n - (prev.byCategory[c] ?? 0))}`);
  if (up.length) lines.push(t(`Up the most: ${up.join(', ')}.`, `เพิ่มขึ้นมากที่สุด: ${up.join(', ')}`));
  const big = txns
    .filter((x) => !x.currency && flowOf(x.category) === 'out')
    .sort((a, b) => b.amount - a.amount)
    .slice(0, 3);
  if (big.length) lines.push(t(`Biggest: ${big.map((x) => `${baht(x.amount)} ${x.payee} (${shortDay(x.day)})`).join(' · ')}`, `รายการใหญ่สุด: ${big.map((x) => `${baht(x.amount)} ${x.payee} (${shortDay(x.day)})`).join(' · ')}`));
  lines.push(...payeeLines(txns, budget.payees));
  for (const a of budget.accounts ?? []) {
    const moved = txns.reduce((n, x) => n + moveOf(x, a), 0);
    const nowBal = accountStatus(all, a).balance;
    lines.push(t(`🏦 ${a.name}: ${signed(moved)} over the month (logged), now ${baht(nowBal)}`, `🏦 ${a.name}: ${signed(moved)} ตลอดเดือน (ตามที่บันทึก) ตอนนี้ ${baht(nowBal)}`));
  }
  const subs = allSubscriptions(store, chatKey, localClock(now, timeZone).day).filter((s) => !s.stopped);
  if (subs.length) {
    const perMonth = Math.round(subs.reduce((n, s) => n + s.perMonth, 0));
    lines.push(t(`🔁 Repeating charges: about ${baht(perMonth)} a month (${subs.length}; /subscriptions)`, `🔁 รายการเรียกเก็บซ้ำ: ประมาณเดือนละ ${baht(perMonth)} (${subs.length} รายการ; /subscriptions)`));
  }
  return lines.join('\n');
}

/**
 * The summary of the month that just ended, once, at the first evening money check of the new budget month (or the
 * two days after, if that one was missed).
 */
export function monthEndSummary(store: Store, chatKey: string, now: Date, timeZone: string): string | null {
  const p = periodOf(now, timeZone, store.budget(chatKey).startDay);
  const today = localClock(now, timeZone).day;
  if (gapDays(p.from, today) > 2) return null;
  const key = `month-summary:${chatKey}`;
  if (store.ranOn(key) === p.from) return null;
  const text = monthSummary(store, chatKey, now, timeZone, 1);
  store.markRan(key, p.from);
  return text;
}
