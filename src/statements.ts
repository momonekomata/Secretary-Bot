// Checking a bank or card statement against the log: which rows on it were never logged, which logged entries aren't
// on it, and whether the totals agree. The AI reads the statement; the matching and the sums are done here, so a
// missed purchase is found by code rather than by the AI's memory. A card statement's total and due date are kept,
// so the bill reminder says what the bank asks for; a bank statement's closing balance re-anchors the account.
import { findAccount, moveOf, setAccount } from './accounts';
import { baht, cardInfoFor, cardSpend, samePayee, setCardInfo, type CardInfo } from './money';
import type { Store, Txn } from './store';
import { zonedTime } from './time';

export interface StatementItem {
  date: string;
  amount: number;
  payee: string;
  /** Money back to the card or into the account (a refund, a payment, a deposit). */
  credit?: boolean;
}

export interface StatementInput {
  kind: 'card' | 'account';
  /** The card or account as the user calls it, with its last digits when shown. */
  name: string;
  /** The first and last day the statement covers. */
  from: string;
  to: string;
  items: StatementItem[];
  /** Card: the new balance / amount to pay. Account: not used. */
  total?: number;
  due?: string;
  minimum?: number;
  /** Account: the balance at the end of the statement. */
  closingBalance?: number;
}

export interface StatementCheck {
  missing: StatementItem[];
  extra: Txn[];
  matched: number;
  itemsTotal: number;
  loggedTotal: number;
  lines: string[];
}

const round = (n: number) => Math.round(n * 100) / 100;
/** "−฿1,500" rather than "฿-1,500". */
const signedBaht = (n: number) => (n < 0 ? `−${baht(-n)}` : baht(n));
const dayMs = (d: string) => Date.parse(`${d}T00:00:00Z`);
const addDays = (d: string, n: number) => new Date(dayMs(d) + n * 86_400_000).toISOString().slice(0, 10);

/** What a logged transaction does on this card or account: + spends or takes money out, − puts it back. */
function loggedFor(store: Store, chatKey: string, s: StatementInput, from: string, to: string): { txn: Txn; out: number }[] {
  const all = store.money(chatKey).filter((x) => x.day >= from && x.day <= to && !x.currency);
  if (s.kind === 'card') return cardSpend(all, s.name, () => true).map((x) => ({ txn: x, out: x.category === 'refund' ? -x.amount : x.amount }));
  const acc = findAccount(store.budget(chatKey).accounts, s.name) ?? { name: s.name, balance: 0, balanceAt: '' };
  return all.map((x) => ({ txn: x, out: -moveOf(x, acc) })).filter((m) => m.out !== 0);
}

/**
 * Matches each statement row to a logged entry: the same amount and direction within 3 days (statements often show
 * the posting date), the same payee preferred. Each logged entry stands for one row only.
 */
export function checkStatement(store: Store, chatKey: string, s: StatementInput): StatementCheck {
  // Entries a few days either side count too, but only ones a row matches; extras are only from inside the period.
  const logged = loggedFor(store, chatKey, s, addDays(s.from, -3), addDays(s.to, 3));
  const used = new Set<number>();
  const missing: StatementItem[] = [];
  const signed = (i: StatementItem) => (i.credit ? -i.amount : i.amount);
  // A charge converted from another currency at an estimated rate matches the bank's baht within 5% (at least ฿2).
  const close = (l: { txn: Txn; out: number }, want: number) =>
    l.txn.orig ? Math.sign(l.out) === Math.sign(want) && Math.abs(l.out - want) <= Math.max(2, Math.abs(want) * 0.05) : Math.abs(l.out - want) < 0.005;
  const near = (i: StatementItem, l: { txn: Txn; out: number }) => close(l, signed(i)) && Math.abs(dayMs(l.txn.day) - dayMs(i.date)) <= 3 * 86_400_000 && !used.has(l.txn.id);
  const fixed: string[] = [];
  const lines0: string[] = [];
  for (const i of [...s.items].sort((a, b) => a.date.localeCompare(b.date))) {
    const options = logged.filter((l) => near(i, l));
    // An exact amount beats an estimated one.
    const exact = options.filter((l) => Math.abs(l.out - signed(i)) < 0.005);
    const pool = exact.length ? exact : options;
    const best = pool.find((l) => samePayee(l.txn.payee, i.payee)) ?? pool.sort((a, b) => Math.abs(dayMs(a.txn.day) - dayMs(i.date)) - Math.abs(dayMs(b.txn.day) - dayMs(i.date)))[0];
    if (!best) {
      missing.push(i);
      continue;
    }
    used.add(best.txn.id);
    const o = best.txn.orig;
    if (o && Math.abs(best.out - signed(i)) >= 0.005) {
      // The statement shows what the bank really charged: it replaces the estimate.
      const was = best.txn.amount;
      store.updateMoney(chatKey, best.txn.id, { amount: i.amount, orig: { ...o, rate: Math.round((i.amount / o.amount) * 10000) / 10000 } });
      best.out = signed(i);
      fixed.push(`#${best.txn.id} ${o.amount} ${o.currency}: ${baht(was)} estimated, now ${baht(i.amount)} as on the statement`);
    }
  }
  const inside = logged.filter((l) => l.txn.day >= s.from && l.txn.day <= s.to);
  const extra = inside.filter((l) => !used.has(l.txn.id)).map((l) => l.txn);
  const itemsTotal = round(s.items.reduce((n, i) => n + signed(i), 0));
  const loggedTotal = round(inside.reduce((n, l) => n + l.out, 0));

  if (fixed.length) lines0.push(`Set to what the bank charged (they were converted from another currency at an estimated rate): ${fixed.join('; ')}.`);
  const head = `${s.kind === 'card' ? 'Card' : 'Account'} statement for ${s.name}, ${s.from} to ${s.to}: ${s.items.length} row(s), net ${signedBaht(itemsTotal)}; logged ${used.size + extra.length} matching entr(y/ies), net ${signedBaht(loggedTotal)}.`;
  const lines = [head, ...lines0];
  lines.push(
    missing.length
      ? `NOT LOGGED (${missing.length}, net ${signedBaht(round(missing.reduce((n, i) => n + signed(i), 0)))}):\n${missing.map((i) => `- ${i.date} ${i.credit ? '+' : ''}${baht(i.amount)} ${i.payee}`).join('\n')}`
      : 'Every row on the statement is logged.',
  );
  if (extra.length)
    lines.push(
      `LOGGED BUT NOT ON THE STATEMENT (${extra.length}): ${extra.map((x) => `#${x.id} ${x.day} ${baht(x.amount)} ${x.payee}`).join('; ')}. Maybe on the next statement, logged on the wrong ${s.kind}, a duplicate, or a wrong amount: ask the user before changing anything.`,
    );
  if (s.kind === 'card' && s.total !== undefined) {
    const diff = round(s.total - itemsTotal);
    if (Math.abs(diff) >= 1)
      lines.push(
        `The statement says ${baht(s.total)} to pay, ${baht(Math.abs(diff))} ${diff > 0 ? 'more' : 'less'} than its rows add up to: an earlier balance carried over, interest, fees, or a row that wasn't read. Check before saying the rows are complete.`,
      );
  }
  return { missing, extra, matched: used.size, itemsTotal, loggedTotal, lines };
}

/** Keeps a card statement's total and due date (and sets the card's dates from it if they weren't set). */
export function saveCardStatement(store: Store, chatKey: string, s: StatementInput): string | null {
  if (s.kind !== 'card' || s.total === undefined || !s.due) return null;
  const infos = store.budget(chatKey).cards ?? [];
  const old = cardInfoFor(infos, s.name);
  const info: CardInfo = {
    ...(old ?? { name: s.name, statementDay: Number(s.to.slice(8, 10)), dueDay: Number(s.due.slice(8, 10)) }),
    statement: { closed: s.to, total: round(s.total), due: s.due, ...(s.minimum ? { minimum: round(s.minimum) } : {}) },
  };
  setCardInfo(store, chatKey, info.name, info);
  return old
    ? `Saved: ${info.name} statement to ${s.to}, ${baht(s.total)} due ${s.due}${s.minimum ? ` (minimum ${baht(s.minimum)})` : ''}. The bill reminder uses it.`
    : `Saved: ${info.name} statement to ${s.to}, ${baht(s.total)} due ${s.due}. Its statement day (${info.statementDay}) and due day (${info.dueDay}) are set from it, so bills are reminded and checked from now on.`;
}

/** Re-anchors a tracked account to a bank statement's closing balance (as of the end of its last day). */
export function anchorFromStatement(store: Store, chatKey: string, s: StatementInput, timeZone: string): string | null {
  if (s.kind !== 'account' || s.closingBalance === undefined || !(s.closingBalance >= 0)) return null;
  const acc = findAccount(store.budget(chatKey).accounts, s.name);
  const [y, m, d] = s.to.split('-').map(Number);
  const at = new Date(zonedTime(y, m, d, 23, 59, timeZone).getTime() + 59_000);
  if (!acc) return `${s.name} isn't tracked yet. Offer to track it: account_set with ${s.closingBalance} would start it from the statement's closing balance (call it with the statement's end as the user's balance only if they agree).`;
  if (acc.balanceAt >= at.toISOString()) return `${acc.name}: the user gave a newer balance than this statement, so it's left as is.`;
  const note = setAccount(store, chatKey, acc.name, s.closingBalance, at);
  return `${acc.name} set to the statement's closing balance ${baht(s.closingBalance)} as of ${s.to}. ${note}`;
}
