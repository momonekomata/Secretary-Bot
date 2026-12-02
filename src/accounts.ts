// Account balances: bank accounts, e-wallets and cash. The user says how much is in an account (or a slip, alert or
// email shows the balance after a transaction); from then on every logged transaction from or into that account moves
// the balance, so the bot can say how much is in each one. Telling it the balance again re-anchors it and shows how
// far the log was off (spending that was never logged, fees, interest).
import { t } from './i18n';
import { shortDay } from './loans';
import { flowOf, methodOf } from './money';
import type { Store, Txn } from './store';
import { localClock } from './time';

export type Account = NonNullable<import('./store').Budget['accounts']>[number];

const baht = (n: number) => `${n < 0 ? '−' : ''}฿${Math.abs(n).toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
const round = (n: number) => Math.round(n * 100) / 100;

// Words that say what kind of account it is, not which one.
const GENERIC = /\b(bank|account|acct|savings?|current|fixed|deposit|wallet|e-?wallet|no|number|the|my)\b|ธนาคาร|บัญชี|ออมทรัพย์|กระแสรายวัน|ฝากประจำ|เลขที่/gi;
const CASH = /^(cash|เงินสด)$/i;

function accountId(name: string): { digits: string | null; word: string | null } {
  const digits = name.replace(/\D/g, '');
  const word = name.toLowerCase().replace(GENERIC, ' ').match(/[a-z฀-๿]{2,}/)?.[0] ?? null;
  return { digits: digits.length >= 3 ? digits : null, word };
}

/**
 * Whether a transaction's account text means this saved account. By the visible digits when both have them (slips mask
 * account numbers differently: "xxx-x-x1234-x", "x1234"), else by the bank or wallet name.
 */
export function sameAccount(saved: string, other: string): boolean {
  if (!saved.trim() || !other.trim()) return false;
  if (CASH.test(saved.trim())) return CASH.test(other.trim());
  const a = accountId(saved);
  const b = accountId(other);
  if (a.digits && b.digits) {
    const [short, long] = a.digits.length <= b.digits.length ? [a.digits, b.digits] : [b.digits, a.digits];
    return long.includes(short.slice(-4));
  }
  return !!a.word && a.word === b.word;
}

export const findAccount = (accounts: Account[] | undefined, name: string): Account | undefined =>
  accounts?.find((a) => a.name.toLowerCase() === name.trim().toLowerCase()) ?? accounts?.find((a) => sameAccount(a.name, name));

/** How a transaction moves this account: money out of it (−), into it (+), or 0. Card purchases never touch a bank account. */
export function moveOf(x: Txn, acc: Account): number {
  if (x.currency) return 0;
  const cash = CASH.test(acc.name.trim());
  let delta = 0;
  const from = cash ? methodOf(x) === 'cash' || (!!x.account && CASH.test(x.account)) : !!x.account && sameAccount(acc.name, x.account);
  if (from && !(x.category !== 'card_payment' && methodOf(x) === 'card')) delta += flowOf(x.category) === 'in' ? x.amount : -x.amount;
  if (x.toAccount && sameAccount(acc.name, x.toAccount) && flowOf(x.category) !== 'in') delta += x.amount;
  return delta;
}

export interface AccountStatus {
  account: Account;
  /** What the user (or a slip) last said, and when. */
  told: number;
  toldAt: string;
  /** That plus every logged move since. */
  balance: number;
  moves: number;
}

export function accountStatus(txns: Txn[], acc: Account): AccountStatus {
  let balance = acc.balance;
  let moves = 0;
  for (const x of txns) {
    if (x.ts <= acc.balanceAt) continue;
    const d = moveOf(x, acc);
    if (!d) continue;
    balance += d;
    moves++;
  }
  return { account: acc, told: acc.balance, toldAt: acc.balanceAt, balance: round(balance), moves };
}

export const accountStatuses = (store: Store, chatKey: string): AccountStatus[] => (store.budget(chatKey).accounts ?? []).map((a) => accountStatus(store.money(chatKey), a));

/** One line per account, with the total: "🏦 In your accounts: ฿80,500 · ttb x1234 ฿52,300 · Cash ฿1,200". */
export function accountsLine(store: Store, chatKey: string): string | null {
  const all = accountStatuses(store, chatKey);
  if (!all.length) return null;
  const total = round(all.reduce((n, s) => n + s.balance, 0));
  return `${t(`🏦 In your accounts: ${baht(total)}`, `🏦 เงินในบัญชี: ${baht(total)}`)} · ${all.map((s) => `${s.account.name} ${baht(s.balance)}`).join(' · ')}`;
}

/** A longer line for one account: what's in it, and since when it's been worked out. */
export function accountLine(s: AccountStatus, timeZone: string): string {
  const day = shortDay(localClock(new Date(s.toldAt), timeZone).day);
  return s.moves
    ? t(
        `🏦 ${s.account.name}: ${baht(s.balance)} (${baht(s.told)} on ${day}, then ${s.moves} logged transaction(s))`,
        `🏦 ${s.account.name}: ${baht(s.balance)} (${baht(s.told)} เมื่อ ${day} แล้วมี ${s.moves} รายการที่บันทึกไว้)`,
      )
    : t(`🏦 ${s.account.name}: ${baht(s.balance)} (as of ${day})`, `🏦 ${s.account.name}: ${baht(s.balance)} (ณ ${day})`);
}

/** A clean account name, or null. */
export const cleanAccountName = (v: unknown): string | null => String(v ?? '').trim().replace(/\s+/g, ' ').slice(0, 60) || null;

/**
 * Saves what's in an account now (or at `at`); null forgets it. Returns the note on how far the log was off, when the
 * account was already tracked.
 */
export function setAccount(store: Store, chatKey: string, name: string, balance: number | null, at: Date): string {
  const accounts = store.budget(chatKey).accounts ?? [];
  const old = findAccount(accounts, name);
  const rest = accounts.filter((a) => a !== old);
  if (balance === null) {
    store.updateBudget(chatKey, { accounts: rest.length ? rest : undefined });
    return '';
  }
  const before = old ? accountStatus(store.money(chatKey), old).balance : null;
  const next: Account = { name: old?.name ?? name, balance: round(balance), balanceAt: at.toISOString() };
  store.updateBudget(chatKey, { accounts: [...rest, next] });
  if (before === null) return '';
  const diff = round(balance - before);
  if (Math.abs(diff) < 0.01) return t('That matches what I worked out from the log.', 'ตรงกับที่คำนวณจากรายการที่บันทึกไว้');
  return diff < 0
    ? t(
        `That's ${baht(-diff)} less than I worked out from the log (${baht(before)}): some spending, a fee or a transfer out wasn't logged.`,
        `น้อยกว่าที่คำนวณจากรายการ (${baht(before)}) อยู่ ${baht(-diff)}: อาจมีรายจ่าย ค่าธรรมเนียม หรือการโอนออกที่ไม่ได้บันทึก`,
      )
    : t(
        `That's ${baht(diff)} more than I worked out from the log (${baht(before)}): some income, interest or a transfer in wasn't logged.`,
        `มากกว่าที่คำนวณจากรายการ (${baht(before)}) อยู่ ${baht(diff)}: อาจมีรายรับ ดอกเบี้ย หรือการโอนเข้าที่ไม่ได้บันทึก`,
      );
}

/**
 * A slip, alert or email showing the balance after a transaction re-anchors the saved account it came from, unless
 * the user gave a newer balance since.
 */
export function anchorFromTxn(store: Store, chatKey: string, x: Txn, balanceAfter: number): boolean {
  if (!(balanceAfter >= 0) || !x.account) return false;
  const acc = findAccount(store.budget(chatKey).accounts, x.account);
  if (!acc || acc.balanceAt > x.ts) return false;
  const rest = (store.budget(chatKey).accounts ?? []).filter((a) => a !== acc);
  store.updateBudget(chatKey, { accounts: [...rest, { ...acc, balance: round(balanceAfter), balanceAt: x.ts }] });
  return true;
}

/** After logging: the new balance of each saved account the transactions touched. */
export function touchedAccounts(store: Store, chatKey: string, txns: Txn[], timeZone: string): string[] {
  return (store.budget(chatKey).accounts ?? [])
    .filter((a) => txns.some((x) => moveOf(x, a) !== 0))
    .map((a) => accountLine(accountStatus(store.money(chatKey), a), timeZone));
}
