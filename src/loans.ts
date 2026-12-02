// Loans: car, house and personal loans paid in monthly instalments. Each instalment is spending (category "loan"): the
// thing the loan bought was never logged as spending. A saved loan has its instalment and due day, so the bot can
// remind until the payment is logged, and optionally the amount still owed, which each payment lowers (by its
// principal when the interest part is known).
import { lang, t } from './i18n';
import type { Store, Txn } from './store';
import { localClock } from './time';

export type Loan = NonNullable<import('./store').Budget['loans']>[number];

export const DEFAULT_LOAN_REMIND_DAYS = 3;
/** A payment counts for a due date when made up to 20 days before it or 10 days after. */
const EARLY_DAYS = 20;
const LATE_DAYS = 10;
/** Overdue warnings stop a week after the due date. */
const OVERDUE_DAYS = 7;

const baht = (n: number) => `฿${n.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
const iso = (d: Date) => d.toISOString().slice(0, 10);
const addDays = (day: string, n: number) => iso(new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000));
const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
/** Day `d` of month `m0` (0-based, may overflow), clamped to the month's length. */
function monthDay(y: number, m0: number, d: number): string {
  const first = new Date(Date.UTC(y, m0, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  return iso(new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), Math.min(d, last))));
}
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTHS_TH = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];
export const shortDay = (day: string) => {
  const [, m, d] = day.split('-').map(Number);
  return `${d} ${(lang() === 'th' ? MONTHS_TH : MONTHS)[m - 1]}`;
};

const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
/** Whether a payment's loan name means this loan: the same words, or one inside the other ("car" and "KBank car loan"). */
export function sameLoan(a: string, b: string): boolean {
  const x = norm(a);
  const y = norm(b);
  return !!x && !!y && (x === y || x.includes(y) || y.includes(x));
}
export const findLoan = (loans: Loan[] | undefined, name: string): Loan | undefined =>
  loans?.find((l) => norm(l.name) === norm(name)) ?? loans?.find((l) => sameLoan(l.name, name));

const paymentsFor = (txns: Txn[], loan: Loan) => txns.filter((x) => x.category === 'loan' && !x.currency && x.loan && sameLoan(x.loan, loan.name));

/** The due date a day is about: this month's, until 10 days after it; then next month's. */
export function currentDue(loan: Pick<Loan, 'dueDay'>, today: string): string {
  const [y, m] = today.split('-').map(Number);
  const here = monthDay(y, m - 1, loan.dueDay);
  return today <= addDays(here, LATE_DAYS) ? here : monthDay(y, m, loan.dueDay);
}

export interface LoanStatus {
  loan: Loan;
  due: string;
  /** Payments logged for this due date. */
  paid: number;
  /** What's still owed, when the balance was given: less the principal of each payment logged since. */
  owed: number | null;
  /** Payments left: counted to the end month when given, else estimated from what's owed (interest not counted). */
  left: number | null;
  leftEstimated: boolean;
  /** The interest part of the payments logged since the balance was given, when known. */
  interestPaid: number;
  done: boolean;
}

export function loanStatus(txns: Txn[], loan: Loan, today: string): LoanStatus {
  const due = currentDue(loan, today);
  const pays = paymentsFor(txns, loan);
  const paid = pays.filter((x) => x.day >= addDays(due, -EARLY_DAYS) && x.day <= addDays(due, LATE_DAYS)).reduce((n, x) => n + x.amount, 0);
  const since = loan.balanceAt ? pays.filter((x) => x.ts > loan.balanceAt!) : [];
  const principal = since.reduce((n, x) => n + x.amount - Math.min(x.interest ?? 0, x.amount), 0);
  const interestPaid = since.reduce((n, x) => n + Math.min(x.interest ?? 0, x.amount), 0);
  const owed = loan.balance !== undefined ? Math.max(0, Math.round((loan.balance - principal) * 100) / 100) : null;
  let left: number | null = null;
  let leftEstimated = false;
  if (loan.end) {
    // Payments from this due date through the end month, less this one if it's paid.
    const [ey, em] = loan.end.split('-').map(Number);
    const [dy, dm] = due.split('-').map(Number);
    left = Math.max(0, (ey - dy) * 12 + (em - dm) + 1 - (paid > 0 ? 1 : 0));
  } else if (owed !== null && loan.payment > 0) {
    left = Math.ceil(owed / loan.payment);
    leftEstimated = true;
  }
  const done = owed === 0 || (loan.end !== undefined && left === 0);
  return { loan, due, paid: Math.round(paid * 100) / 100, owed, left, leftEstimated, interestPaid: Math.round(interestPaid * 100) / 100, done };
}

export function loanStatuses(store: Store, chatKey: string, today: string): LoanStatus[] {
  return (store.budget(chatKey).loans ?? []).map((l) => loanStatus(store.money(chatKey), l, today));
}

/** One line per loan for reports: this month's instalment and what's left. */
export function loanLine(s: LoanStatus, today: string): string {
  const days = daysBetween(today, s.due);
  const state = s.done
    ? t('paid off 🎉', 'ผ่อนครบแล้ว 🎉')
    : s.paid > 0
      ? t(`paid ${baht(s.paid)} ✅`, `จ่ายแล้ว ${baht(s.paid)} ✅`)
      : days < 0
        ? t('⚠️ overdue, no payment logged', '⚠️ เลยกำหนด ยังไม่มีการจ่ายที่บันทึกไว้')
        : days === 0
          ? t('due today', 'ครบกำหนดวันนี้')
          : t(`due in ${days} day(s)`, `อีก ${days} วันครบกำหนด`);
  const owed =
    s.owed !== null && !s.done
      ? t(` · ${baht(Math.round(s.owed))} left`, ` · คงเหลือ ${baht(Math.round(s.owed))}`)
      : '';
  const left =
    s.left !== null && !s.done
      ? s.leftEstimated
        ? t(` (about ${s.left} payment(s), not counting interest)`, ` (ประมาณ ${s.left} งวด ไม่รวมดอกเบี้ย)`)
        : t(` (${s.left} payment(s) to go)`, ` (อีก ${s.left} งวด)`)
      : '';
  return t(
    `🏛️ ${s.loan.name}: ${baht(s.loan.payment)} due ${shortDay(s.due)}: ${state}${owed}${left}`,
    `🏛️ ${s.loan.name}: งวดละ ${baht(s.loan.payment)} ครบกำหนด ${shortDay(s.due)}: ${state}${owed}${left}`,
  );
}

/** Reminders for the evening money check: from a few days before each due date until a payment is logged. */
export function loanDueReminders(store: Store, chatKey: string, now: Date, timeZone: string): string[] {
  const today = localClock(now, timeZone).day;
  const out: string[] = [];
  for (const s of loanStatuses(store, chatKey, today)) {
    if (s.done || s.paid > 0) continue;
    const days = daysBetween(today, s.due);
    if (days > (s.loan.remindDays ?? DEFAULT_LOAN_REMIND_DAYS) || days < -OVERDUE_DAYS) continue;
    const when =
      days > 0
        ? t(`is due in ${days} day(s), on ${shortDay(s.due)}`, `จะครบกำหนดในอีก ${days} วัน (${shortDay(s.due)})`)
        : days === 0
          ? t('is due today', 'ครบกำหนดวันนี้')
          : t(`was due on ${shortDay(s.due)}: no payment logged yet`, `เลยกำหนดเมื่อ ${shortDay(s.due)} แล้ว ยังไม่มีการจ่ายที่บันทึกไว้`);
    out.push(
      t(
        `${days < 0 ? '⚠️' : '🏛️'} The ${s.loan.name} instalment of ${baht(s.loan.payment)} ${when}. Send me the slip or tell me when you've paid it.`,
        `${days < 0 ? '⚠️' : '🏛️'} ค่างวด ${s.loan.name} ${baht(s.loan.payment)} ${when} ส่งสลิปมาหรือบอกเมื่อจ่ายแล้วได้เลย`,
      ),
    );
  }
  return out;
}

/** For the AI after a loan payment is logged: where the loan stands, or what's missing to track it. */
export function loanPaymentNote(store: Store, chatKey: string, payment: Txn, today: string): string {
  const loans = store.budget(chatKey).loans ?? [];
  if (!payment.loan) {
    return loans.length
      ? `Which loan #${payment.id} paid is unknown: ask the user (${loans.map((l) => l.name).join(', ')}) and set it with money_edit (loan).`
      : 'To remind the user before each instalment and track what is still owed, offer to save this loan with loan_set (name, instalment, due day, and the amount owed if they know it).';
  }
  const loan = findLoan(loans, payment.loan);
  if (!loan) return `"${payment.loan}" isn't a saved loan. Saved: ${loans.map((l) => l.name).join(', ') || 'none'}. Offer to save it with loan_set, or fix the name with money_edit.`;
  const s = loanStatus(store.money(chatKey), loan, today);
  return `${loan.name}: ${loanLine(s, today).replace(/^🏛️ [^:]+: /, '')}.${payment.interest ? ` Of this payment, ${baht(payment.interest)} was interest.` : ' If the statement or slip shows the interest part, set it with money_edit (interest) so only the principal comes off the balance.'}`;
}

/** Cleans a loan from the user or the app. Null when it can't be used. */
export function cleanLoan(
  input: { name: unknown; payment: unknown; dueDay: unknown; balance?: unknown; end?: unknown; remindDays?: unknown; lender?: unknown },
  old: Loan | undefined,
  now: Date,
): Loan | null {
  const num = (v: unknown) => (v === undefined || v === null || v === '' ? undefined : Number(String(v).replace(/[,฿\s]/g, '')));
  const name = String(input.name ?? '').trim().slice(0, 60) || old?.name;
  const payment = num(input.payment) ?? old?.payment;
  const dueDay = num(input.dueDay) ?? old?.dueDay;
  const balance = num(input.balance);
  const remind = num(input.remindDays);
  const end = String(input.end ?? '').trim();
  const lender = String(input.lender ?? '').trim().slice(0, 60);
  if (!name || payment === undefined || dueDay === undefined) return null;
  if (!(payment > 0 && payment < 10_000_000) || !(Number.isInteger(dueDay) && dueDay >= 1 && dueDay <= 31)) return null;
  if (balance !== undefined && !(balance >= 0 && balance < 1_000_000_000)) return null;
  if (remind !== undefined && !(Number.isInteger(remind) && remind >= 0 && remind <= 14)) return null;
  if (end && !/^\d{4}-(0[1-9]|1[0-2])$/.test(end)) return null;
  const next: Loan = { name, payment: Math.round(payment * 100) / 100, dueDay };
  const keep = <K extends keyof Loan>(k: K, v: Loan[K] | undefined) => (v !== undefined ? (next[k] = v) : undefined);
  keep('lender', lender || old?.lender);
  if (balance !== undefined) {
    next.balance = Math.round(balance * 100) / 100;
    next.balanceAt = now.toISOString();
  } else if (old?.balance !== undefined) {
    next.balance = old.balance;
    next.balanceAt = old.balanceAt;
  }
  keep('end', end || old?.end);
  const r = remind ?? old?.remindDays;
  if (r !== undefined && r !== DEFAULT_LOAN_REMIND_DAYS) next.remindDays = r;
  return next;
}

/** Saves a loan (replacing the one with the same name), or with null forgets it. */
export function setLoan(store: Store, chatKey: string, name: string, loan: Loan | null) {
  const rest = (store.budget(chatKey).loans ?? []).filter((l) => norm(l.name) !== norm(findLoan(store.budget(chatKey).loans, name)?.name ?? name));
  store.updateBudget(chatKey, { loans: loan ? [...rest, loan] : rest.length ? rest : undefined });
}
