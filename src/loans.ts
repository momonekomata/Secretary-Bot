// Loans: car, house and personal loans paid in monthly instalments. Each instalment is spending (category "loan"): the
// thing the loan bought was never logged as spending. A saved loan has its instalment and due day, so the bot can
// remind until the payment is logged, and optionally the amount still owed, which each payment lowers (by its
// principal when the interest part is known).
import { lang, t } from './i18n';
import type { Budget, Store, Txn } from './store';
import { cardInfoFor, cardInfos, dueCardBills } from './money';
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

// Keep combining marks (including Thai vowels and tone marks) when normalizing names.
const norm = (s: string) => s.normalize('NFC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, '');
/**
 * Whether a payment's loan name can mean this loan: the same name ("car" for "Car loan"), or one at the start or end
 * of the other ("KBank car loan" for "Car loan", "ttb Flash cash" for "ttb Flash"), never a piece from the middle.
 * findLoan only takes a match when it is the only one.
 */
export function sameLoan(a: string, b: string): boolean {
  const key = (s: string) => norm(s.trim().replace(/\s+(loan|สินเชื่อ)$/i, ''));
  const x = key(a);
  const y = key(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  return short.length >= 3 && (long.startsWith(short) || long.endsWith(short));
}
export function findLoan(loans: Loan[] = [], name: string): Loan | undefined {
  const exact = loans.filter((l) => norm(l.name) === norm(name));
  const matches = exact.length ? exact : loans.filter((l) => sameLoan(l.name, name));
  return matches.length === 1 ? matches[0] : undefined;
}

function paymentsFor(txns: Txn[], loan: Loan, budget: Budget) {
  const cards = loan.revolving ? cardInfos(budget) : [];
  return txns.filter((x) => {
    if (x.currency) return false;
    if (x.category === 'loan' && x.loan) return findLoan(budget.loans, x.loan)?.name === loan.name;
    return x.category === 'card_payment' && !!x.card && cardInfoFor(cards, x.card)?.line === loan.name;
  });
}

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
  /** With an interest rate and the amount owed: when it's paid off at the monthly payment. */
  plan?: PayoffPlan;
}

export interface PayoffPlan {
  /** Monthly payments to go at `payment`; null when it doesn't cover the interest. */
  months: number | null;
  /** Interest paid on the way (estimated). */
  interest: number;
  /** The due date of the last payment. */
  lastDue: string | null;
  payment: number;
  /** About what a month of interest is now: a payment below it never pays the loan off. */
  monthInterest: number;
}

/** Interest by the day at `rate` % a year (how Thai cash cards and personal credit lines charge it). */
const dayRate = (rate: number) => rate / 100 / 365;

/**
 * What a revolving line owes today: the balance the user gave, plus interest by the day, each logged payment paying the
 * interest built up so far before the principal.
 */
export function revolvingOwed(balance: number, balanceAt: string, rate: number, pays: Txn[], today: string): { owed: number; interestPaid: number } {
  let bal = balance;
  let at = balanceAt.slice(0, 10);
  let accrued = 0;
  let interestPaid = 0;
  for (const p of [...pays].filter((x) => x.ts > balanceAt).sort((a, b) => a.ts.localeCompare(b.ts))) {
    accrued += bal * dayRate(rate) * Math.max(0, daysBetween(at, p.day));
    at = p.day > at ? p.day : at;
    const toInterest = Math.min(p.amount, accrued);
    interestPaid += toInterest;
    accrued -= toInterest;
    bal = Math.max(0, bal - (p.amount - toInterest));
  }
  accrued += bal * dayRate(rate) * Math.max(0, daysBetween(at, today));
  const r = (n: number) => Math.round(n * 100) / 100;
  return { owed: r(bal + accrued), interestPaid: r(interestPaid) };
}

/** Month `n` after a due date, on the loan's due day. */
const dueAfter = (due: string, n: number, dueDay: number) => {
  const [y, m] = due.split('-').map(Number);
  return monthDay(y, m - 1 + n, dueDay);
};

/**
 * Paying `payment` a month on what's owed at `rate` % a year (a month's interest is a twelfth of a year's): how many
 * payments, the interest on the way, and the last due date. `firstDue` is the next payment's due date.
 */
export function payoffPlan(owed: number, rate: number, payment: number, firstDue: string, dueDay: number): PayoffPlan {
  const r = rate / 100 / 12;
  const monthInterest = Math.round(owed * r * 100) / 100;
  if (owed <= 0) return { months: 0, interest: 0, lastDue: null, payment, monthInterest: 0 };
  if (payment <= owed * r) return { months: null, interest: 0, lastDue: null, payment, monthInterest };
  let bal = owed;
  let interest = 0;
  let months = 0;
  while (bal > 0.005 && months < 1200) {
    const i = bal * r;
    interest += i;
    bal = bal + i - payment;
    months++;
  }
  return { months, interest: Math.round(interest * 100) / 100, lastDue: dueAfter(firstDue, months - 1, dueDay), payment, monthInterest };
}

/** The monthly payment that pays `owed` off in `months` payments at `rate` % a year. */
export function paymentFor(owed: number, rate: number, months: number): number {
  const r = rate / 100 / 12;
  const p = r > 0 ? (owed * r) / (1 - (1 + r) ** -months) : owed / months;
  return Math.ceil(p);
}

/** "Sep 2027" / "ก.ย. 2570". */
export const monthYear = (day: string) => {
  const [y, m] = day.split('-').map(Number);
  return lang() === 'th' ? `${MONTHS_TH[m - 1]} ${y + 543}` : `${MONTHS[m - 1]} ${y}`;
};

export function loanStatus(txns: Txn[], loan: Loan, today: string, budget: Budget): LoanStatus {
  const due = currentDue(loan, today);
  const pays = paymentsFor(txns, loan, budget);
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
  // A revolving line: interest builds up by the day, and each payment pays it first.
  let owedNow = owed;
  let interestNow = interestPaid;
  if (loan.revolving && loan.rate !== undefined && loan.balance !== undefined && loan.balanceAt) {
    const r = revolvingOwed(loan.balance, loan.balanceAt, loan.rate, pays, today);
    owedNow = r.owed;
    interestNow = r.interestPaid;
  }
  let plan: PayoffPlan | undefined;
  if (loan.rate !== undefined && owedNow !== null && owedNow > 0 && !(loan.end && !loan.revolving)) {
    // The next payment is this due date's, unless it's paid; then next month's.
    const next = paid > 0 ? dueAfter(due, 1, loan.dueDay) : due;
    plan = payoffPlan(owedNow, loan.rate, loan.payment, next, loan.dueDay);
    left = plan.months;
    leftEstimated = true;
  }
  const done = owedNow === 0 || (loan.end !== undefined && left === 0);
  return { loan, due, paid: Math.round(paid * 100) / 100, owed: owedNow, left, leftEstimated, interestPaid: Math.round(interestNow * 100) / 100, done, ...(plan ? { plan } : {}) };
}

/** One sentence on a payoff plan. */
export function planText(p: PayoffPlan): string {
  if (p.months === null)
    return t(
      `⚠️ ${baht(p.payment)} a month doesn't cover the interest (about ${baht(p.monthInterest)} a month), so it never gets paid off: pay more than that.`,
      `⚠️ เดือนละ ${baht(p.payment)} ไม่พอค่าดอกเบี้ย (ประมาณเดือนละ ${baht(p.monthInterest)}) ยอดจะไม่ลดลงเลย ต้องจ่ายมากกว่านี้`,
    );
  if (!p.lastDue) return '';
  return t(
    `at ${baht(p.payment)} a month: paid off around ${monthYear(p.lastDue)} (${p.months} payment(s), about ${baht(Math.round(p.interest))} interest)`,
    `จ่ายเดือนละ ${baht(p.payment)}: หมดประมาณ ${monthYear(p.lastDue)} (${p.months} งวด ดอกเบี้ยรวมประมาณ ${baht(Math.round(p.interest))})`,
  );
}

export function loanStatuses(store: Store, chatKey: string, today: string): LoanStatus[] {
  const budget = store.budget(chatKey);
  return (budget.loans ?? []).map((l) => loanStatus(store.money(chatKey), l, today, budget));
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
  const left = s.plan
    ? ` · ${planText(s.plan)}`
    : s.left !== null && !s.done
      ? s.leftEstimated
        ? t(` (about ${s.left} payment(s), not counting interest)`, ` (ประมาณ ${s.left} งวด ไม่รวมดอกเบี้ย)`)
        : t(` (${s.left} payment(s) to go)`, ` (อีก ${s.left} งวด)`)
      : '';
  const rate = s.loan.rate !== undefined && s.owed !== null && !s.done ? t(` at ${s.loan.rate}% a year`, ` ดอกเบี้ย ${s.loan.rate}% ต่อปี`) : '';
  return t(
    `🏛️ ${s.loan.name}: ${baht(s.loan.payment)} due ${shortDay(s.due)}: ${state}${owed}${rate}${left}`,
    `🏛️ ${s.loan.name}: ${s.loan.revolving ? 'เดือนละ' : 'งวดละ'} ${baht(s.loan.payment)} ครบกำหนด ${shortDay(s.due)}: ${state}${owed}${rate}${left}`,
  );
}

/** Reminders for the evening money check: from a few days before each due date until a payment is logged. */
export function loanDueReminders(store: Store, chatKey: string, now: Date, timeZone: string): string[] {
  const today = localClock(now, timeZone).day;
  const out: string[] = [];
  const covered = new Set(dueCardBills(store, chatKey, today).map(({ info }) => info.line));
  for (const s of loanStatuses(store, chatKey, today)) {
    if (s.done || s.paid > 0) continue;
    if (s.loan.revolving && covered.has(s.loan.name)) continue;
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
  const s = loanStatus(store.money(chatKey), loan, today, store.budget(chatKey));
  return `${loan.name}: ${loanLine(s, today).replace(/^🏛️ [^:]+: /, '')}.${payment.interest ? ` Of this payment, ${baht(payment.interest)} was interest.` : ' If the statement or slip shows the interest part, set it with money_edit (interest) so only the principal comes off the balance.'}`;
}

/** Cleans a loan from the user or the app. Null when it can't be used. */
export function cleanLoan(
  input: { name: unknown; payment: unknown; dueDay: unknown; balance?: unknown; end?: unknown; remindDays?: unknown; lender?: unknown; rate?: unknown; revolving?: unknown },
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
  // The interest rate, % a year: a number, -1 or "off" to remove it, or nothing to keep.
  const rawRate = input.rate === undefined || input.rate === null || input.rate === '' ? undefined : String(input.rate).replace(/[%\s]/g, '');
  const rate = rawRate === undefined ? old?.rate : rawRate === 'off' || Number(rawRate) < 0 ? undefined : Number(rawRate);
  if (rate !== undefined && !(rate >= 0 && rate <= 100)) return null;
  const revolving = input.revolving === undefined || input.revolving === null || input.revolving === '' ? old?.revolving : input.revolving === true || input.revolving === 'true';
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
  keep('end', revolving ? undefined : end || old?.end);
  if (rate !== undefined) next.rate = Math.round(rate * 100) / 100;
  if (revolving) next.revolving = true;
  const r = remind ?? old?.remindDays;
  if (r !== undefined && r !== DEFAULT_LOAN_REMIND_DAYS) next.remindDays = r;
  return next;
}

/** Saves a loan (replacing the one with the same name), or with null forgets it. */
export function setLoan(store: Store, chatKey: string, name: string, loan: Loan | null) {
  const loans = store.budget(chatKey).loans ?? [];
  const old = findLoan(loans, name);
  const rest = loans.filter((l) => l !== old);
  store.updateBudget(chatKey, { loans: loan ? [...rest, loan] : rest.length ? rest : undefined });
}

/**
 * For the AI: when a loan is paid off at what the user pays now or at `payment`, the least that covers the interest, what
 * pays it off in 12 and 24 months, and the interest each way.
 */
export function loanPlanText(store: Store, chatKey: string, loan: Loan, today: string, payment?: number): string {
  const s = loanStatus(store.money(chatKey), loan, today, store.budget(chatKey));
  if (s.owed === null) return `${loan.name}: what is owed isn't saved. Ask the user and save it with loan_set (balance).`;
  if (loan.rate === undefined) return `${loan.name}: the interest rate isn't saved. Ask the user (% a year) and save it with loan_set (rate).`;
  if (s.owed <= 0) return `${loan.name} is paid off.`;
  const next = s.paid > 0 ? dueAfter(s.due, 1, loan.dueDay) : s.due;
  const at = (p: number) => payoffPlan(s.owed!, loan.rate!, p, next, loan.dueDay);
  const now = at(loan.payment);
  const lines = [
    `${loan.name}: ${baht(s.owed)} owed now${loan.revolving ? ' (with the interest built up since the last payment)' : ''}, at ${loan.rate}% a year; about ${baht(now.monthInterest)} of interest a month at this balance.`,
    `Paying ${baht(loan.payment)} a month (what the user pays now): ${planText(now)}.`,
  ];
  if (payment && payment !== loan.payment) {
    const alt = at(payment);
    lines.push(`Paying ${baht(payment)} a month instead: ${planText(alt)}.`);
    if (alt.months !== null && now.months !== null) lines.push(`That is ${now.months - alt.months} payment(s) ${alt.months < now.months ? 'sooner' : 'later'} and ${baht(Math.abs(Math.round(now.interest - alt.interest)))} ${alt.interest < now.interest ? 'less' : 'more'} interest.`);
  }
  for (const months of [12, 24]) {
    const p = paymentFor(s.owed, loan.rate, months);
    const plan = at(p);
    lines.push(`To pay it off in ${months} months: about ${baht(p)} a month (about ${baht(Math.round(plan.interest))} interest${now.months !== null ? `, ${baht(Math.abs(Math.round(now.interest - plan.interest)))} ${plan.interest < now.interest ? 'less' : 'more'} than now` : ''}).`);
  }
  lines.push('Estimates: a month of interest is taken as a twelfth of a year\'s; the bank counts it by the day, so its figures differ a little.');
  return lines.join('\n');
}
