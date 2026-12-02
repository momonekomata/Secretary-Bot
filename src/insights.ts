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
}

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
export function findSubscriptions(txns: Txn[], today: string): Subscription[] {
  const spending = txns.filter((x) => !x.currency && flowOf(x.category) === 'out' && !['loan', 'transfer'].includes(x.category)).sort((a, b) => a.day.localeCompare(b.day));
  const out: Subscription[] = [];
  for (const group of byPayee(spending)) {
    if (group.length < 2) continue;
    for (const run of byAmount(group, 0.1)) {
      if (run.length < 2) continue;
      const months = new Set(run.map((x) => x.day.slice(0, 7))).size;
      if (run.length / months > 1.25) continue; // several a month: a shop, not a subscription
      const amounts = run.map((x) => x.amount);
      if (run.length === 2 && Math.max(...amounts) > Math.min(...amounts) * 1.02) continue;
      const gaps = run.slice(1).map((x, i) => gapDays(run[i].day, x.day));
      const g = median(gaps);
      const cadence = g >= 26 && g <= 35 ? 'monthly' : g >= 350 && g <= 380 ? 'yearly' : null;
      if (!cadence) continue;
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

export function subscriptionsText(txns: Txn[], now: Date, timeZone: string): string {
  const today = localClock(now, timeZone).day;
  const all = findSubscriptions(txns, today);
  const active = all.filter((s) => !s.stopped);
  const stopped = all.filter((s) => s.stopped);
  if (!all.length)
    return t(
      '🔁 No repeating charges found yet. I spot them once at least two of the same charge, a month (or a year) apart, are logged.',
      '🔁 ยังไม่พบรายการที่เรียกเก็บซ้ำ จะเห็นได้เมื่อมีรายการเดียวกันบันทึกไว้อย่างน้อยสองครั้ง ห่างกันหนึ่งเดือน (หรือหนึ่งปี)',
    );
  const line = (s: Subscription) =>
    s.cadence === 'monthly'
      ? t(`• ${s.payee} ${baht(s.amount)} monthly (${s.count}×), last ${shortDay(s.last)}, next about ${shortDay(s.next)}`, `• ${s.payee} ${baht(s.amount)} รายเดือน (${s.count} ครั้ง) ล่าสุด ${shortDay(s.last)} ครั้งต่อไปประมาณ ${shortDay(s.next)}`)
      : t(`• ${s.payee} ${baht(s.amount)} yearly (${s.count}×), last ${shortDay(s.last)}, next about ${shortDay(s.next)}`, `• ${s.payee} ${baht(s.amount)} รายปี (${s.count} ครั้ง) ล่าสุด ${shortDay(s.last)} ครั้งต่อไปประมาณ ${shortDay(s.next)}`);
  const perMonth = Math.round(active.reduce((n, s) => n + s.perMonth, 0));
  return [
    t('🔁 Charges that repeat (from what\'s logged):', '🔁 รายการที่เรียกเก็บซ้ำ (จากที่บันทึกไว้):'),
    ...active.map(line),
    ...(active.length ? [t(`About ${baht(perMonth)} a month together (${baht(perMonth * 12)} a year).`, `รวมประมาณเดือนละ ${baht(perMonth)} (ปีละ ${baht(perMonth * 12)})`)] : []),
    ...(stopped.length ? [t(`Seem to have stopped: ${stopped.map((s) => `${s.payee} (last ${shortDay(s.last)})`).join(', ')}.`, `ดูเหมือนหยุดแล้ว: ${stopped.map((s) => `${s.payee} (ล่าสุด ${shortDay(s.last)})`).join(', ')}`)] : []),
  ].join('\n');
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
  const subs = findSubscriptions(all, localClock(now, timeZone).day).filter((s) => !s.stopped);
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
