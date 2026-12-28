import { AsyncLocalStorage } from 'node:async_hooks';
import { randomBytes } from 'node:crypto';
import type { Button } from './commands';
import type { Google } from './google';
import { t } from './i18n';
import { findDuplicate, txnLine } from './money';
import type { Store, Trashed, TrashKind, Txn } from './store';

/**
 * Safety nets for what the AI deletes.
 * - Memories, food and water entries, transactions, preferences and lessons go to a bin for a day: the reply gets an
 *   ↩️ Undo button, and /undo (or the undo_delete tool) brings them back.
 * - A calendar event isn't deleted by the AI at all: it's prepared, and deleted only when the user taps the button.
 */

const shorten = (s: string, n = 40) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

// --- what a reply deleted, for the buttons under it ---

/** What was deleted, and the calendar deletions prepared (their codes), while one reply was written. */
interface ReplyActions {
  deleted: Trashed[];
  codes: string[];
}
/**
 * The reply being written. It follows that reply's own calls, so another message in the same chat (a quick /help while
 * the AI is still writing) can't take its buttons.
 */
const current = new AsyncLocalStorage<ReplyActions>();

/** Runs `reply` and returns its result with what it deleted and the calendar deletions it prepared. */
export async function withActions<T>(reply: () => Promise<T>): Promise<{ result: T; deleted: Trashed[]; calendar: CalendarAsk }> {
  const actions: ReplyActions = { deleted: [], codes: [] };
  const result = await current.run(actions, reply);
  return { result, deleted: actions.deleted, calendar: calendarAsk(actions.codes) };
}

// --- deleting into the bin (the tools use these) ---

function toBin(store: Store, chatKey: string, kind: TrashKind, label: string, item: unknown, extra: Trashed['extra'], now: Date): Trashed {
  const actions = current.getStore();
  const x = store.trashItem(chatKey, kind, label, item, extra, now, actions?.deleted[0]?.group);
  actions?.deleted.push(x);
  return x;
}

export function deleteMemory(store: Store, chatKey: string, id: number, now = new Date()): Trashed | null {
  return store.atomically(() => {
    const m = store.memories(chatKey).find((x) => x.id === id);
    if (!m || !store.removeMemory(chatKey, id)) return null;
    return toBin(store, chatKey, 'memory', t(`memory #${id} "${shorten(m.text, 30)}"`, `ความจำ #${id} "${shorten(m.text, 30)}"`), m, undefined, now);
  });
}

export function deleteFood(store: Store, chatKey: string, id: number, now = new Date()): Trashed | null {
  return store.atomically(() => {
    const water = store.water(chatKey).filter((w) => w.foodId === id);
    const f = store.removeFood(chatKey, id);
    if (!f) return null;
    return toBin(store, chatKey, 'food', `${shorten(f.name, 30)} (${f.kcal} kcal)`, f, water.length ? { water } : undefined, now);
  });
}

export function deleteWater(store: Store, chatKey: string, id: number, now = new Date()): Trashed | null {
  return store.atomically(() => {
    const w = store.removeWater(chatKey, id);
    if (!w) return null;
    return toBin(store, chatKey, 'water', t(`drink ${w.ml} ml`, `น้ำ ${w.ml} มล.`), w, undefined, now);
  });
}

/** Whether two transactions could be the same payment (a date-only one, from a statement, matches loosely). */
function samePayment(a: Txn, b: Txn): boolean {
  const ref = (x: Txn) => x.ref?.replace(/\s+/g, '');
  if (ref(a) && ref(b)) return ref(a) === ref(b);
  return !!findDuplicate([a], b, true);
}

export function deleteMoney(store: Store, chatKey: string, id: number, now = new Date()): Trashed | null {
  return store.atomically(() => {
    const x = store.removeMoney(chatKey, id, true);
    if (!x) return null;
    // Look-alikes beside it now, or that were beside it when they were deleted themselves.
    const alongside = [
      ...store.money(chatKey).filter((y) => samePayment(y, x)).map((y) => y.id),
      ...store.trashed(chatKey, now).filter((b) => b.kind === 'money' && b.extra?.alongside?.includes(x.id)).map((b) => (b.item as Txn).id),
    ];
    return toBin(store, chatKey, 'money', `#${x.id} ${shorten(x.payee || '?', 24)} ฿${x.amount.toLocaleString('en-US')}`, x, { alongside }, now);
  });
}

export function deletePreference(store: Store, chatKey: string, index: number, now = new Date()): Trashed | null {
  const prefs = store.settings().preferences ?? [];
  if (!(index >= 0 && index < prefs.length)) return null;
  return store.atomically(() => {
    store.updateSettings({ preferences: prefs.filter((_, j) => j !== index) });
    return toBin(store, chatKey, 'preference', t(`preference "${shorten(prefs[index], 30)}"`, `ความชอบ "${shorten(prefs[index], 30)}"`), prefs[index], { index }, now);
  });
}

export function deleteLesson(store: Store, chatKey: string, id: number, now = new Date()): Trashed | null {
  const lessons = store.lessons(chatKey);
  const l = lessons.find((x) => x.id === id);
  if (!l) return null;
  return store.atomically(() => {
    store.setLessons(chatKey, lessons.filter((x) => x.id !== id));
    return toBin(store, chatKey, 'lesson', t(`lesson #${id} ${shorten(l.topic, 30)}`, `บทเรียน #${id} ${shorten(l.topic, 30)}`), l, undefined, now);
  });
}

// --- bringing back ---

/**
 * A logged transaction that looks like the deleted `x` and wasn't there beside it, if any: its slip or statement was
 * probably sent again, and bringing `x` back as well would count the payment twice.
 */
function loggedAgain(store: Store, x: Trashed): Txn | undefined {
  if (x.kind !== 'money') return undefined;
  const old = x.item as Txn;
  const beside = x.extra?.alongside;
  // Deleted before `alongside` was kept: ids come from one counter, so what was logged since has a higher number.
  return store.money(x.chatKey).find((y) => (beside ? !beside.includes(y.id) : y.id > x.id) && samePayment(y, old));
}

/**
 * Brings back what `ids` name (bin numbers), or with none the latest deletion. A transaction that seems to have been
 * logged again since stays in the bin, with a button to bring it back anyway (`both`).
 */
export function undo(store: Store, chatKey: string, ids: number[], now = new Date(), both = false): { text: string; buttons?: Button[][] } {
  const bin = store.trashed(chatKey, now);
  if (!ids.length) {
    if (!bin.length) return { text: t('↩️ Nothing was deleted in the last 24 hours.', '↩️ ไม่มีอะไรถูกลบในช่วง 24 ชั่วโมงที่ผ่านมา') };
    ids = [bin[0].id];
  }
  const back: string[] = [];
  const gone: number[] = [];
  const again: string[] = [];
  const buttons: Button[][] = [];
  for (const id of ids) {
    const x = bin.find((b) => b.id === id);
    const copy = !both && x && loggedAgain(store, x);
    if (copy) {
      again.push(
        t(
          `Not brought back yet: ${x.label}. It looks like it has been logged again since, and would count twice: ${txnLine(copy)}. If they are two payments, send /undo ${id} both.`,
          `ยังไม่กู้คืน: ${x.label} ดูเหมือนมีการบันทึกอีกครั้งหลังจากลบ และจะถูกนับสองครั้ง: ${txnLine(copy)} ถ้าเป็นคนละรายการกัน ส่ง /undo ${id} both`,
        ),
      );
      buttons.push([{ label: t(`↩️ Two payments, bring back ${shorten(x.label, 24)}`, `↩️ คนละรายการ กู้คืน ${shorten(x.label, 24)}`), command: `/undo ${id} both` }]);
      continue;
    }
    const r = store.restore(chatKey, id, now);
    if (r) back.push(r.label);
    else gone.push(id);
  }
  const text = [
    back.length ? t(`↩️ Brought back: ${back.join(', ')}.`, `↩️ กู้คืนแล้ว: ${back.join(', ')}`) : '',
    gone.length
      ? t('Some of it was already brought back, or was deleted over 24 hours ago.', 'บางรายการกู้คืนไปแล้ว หรือถูกลบนานเกิน 24 ชั่วโมง')
      : '',
    ...again,
  ]
    .filter(Boolean)
    .join('\n');
  return { text, ...(buttons.length ? { buttons } : {}) };
}

export const undoText = (store: Store, chatKey: string, ids: number[], now = new Date()) => undo(store, chatKey, ids, now).text;

/** Brings back everything one reply deleted (the "bring back all" button), the latest first so places in lists fit. */
export function undoReply(store: Store, chatKey: string, group: number, now = new Date()) {
  const ids = store.trashed(chatKey, now).filter((x) => x.group === group).map((x) => x.id);
  return undo(store, chatKey, ids.length ? ids : [group], now);
}

/** /undo without a number: what can still be brought back, with a button for each. */
export function binView(store: Store, chatKey: string, now = new Date()): { text: string; buttons?: Button[][] } {
  const bin = store.trashed(chatKey, now).slice(0, 8);
  if (!bin.length) return { text: t('↩️ Nothing was deleted in the last 24 hours.', '↩️ ไม่มีอะไรถูกลบในช่วง 24 ชั่วโมงที่ผ่านมา') };
  return {
    text: [t('↩️ Deleted in the last 24 hours (tap to bring one back):', '↩️ ลบไปในช่วง 24 ชั่วโมงที่ผ่านมา (แตะเพื่อกู้คืน):'), ...bin.map((x) => `• ${x.label}`)].join('\n'),
    buttons: bin.map((x) => [{ label: `↩️ ${shorten(x.label, 36)}`, command: `/undo ${x.id}` }]),
  };
}

/** The Undo buttons for what this reply deleted. Many share one button, by group: Telegram cuts a button's command at 64 bytes. */
export function undoButtons(deleted: Trashed[]): Button[][] {
  if (!deleted.length) return [];
  if (deleted.length > 3) return [[{ label: t(`↩️ Undo (bring back all ${deleted.length})`, `↩️ เลิกทำ (กู้คืนทั้ง ${deleted.length} รายการ)`), command: `/undo g${deleted[0].group ?? deleted[0].id}` }]];
  return deleted.map((d) => [{ label: t(`↩️ Undo: ${shorten(d.label, 34)}`, `↩️ เลิกทำ: ${shorten(d.label, 34)}`), command: `/undo ${d.id}` }]);
}

/** "/undo g12" → 12. */
export const undoGroup = (arg: string) => Number(/^g(\d+)$/i.exec(arg.trim())?.[1] ?? 0);

/** "/undo 12 both": bring it back although it seems to be logged again. */
export const undoBoth = (arg: string) => /\sboth$/i.test(arg.trim());

/** "/undo 12,13" → [12, 13]. */
export const undoIds = (arg: string) => arg.split(/[\s,]+/).map((x) => Number(x.replace('#', ''))).filter((n) => Number.isInteger(n) && n > 0);

// --- calendar deletions wait for a tap ---

/** The event to delete, as Google has it (never as the AI describes it). */
export interface EventToDelete {
  id: string;
  title: string;
  /** The start as Google gives it, and written for people. */
  start: string;
  when: string;
}
interface PendingDelete extends EventToDelete {
  chatKey: string;
  at: number;
}
/** Text lines and buttons asking the user to confirm. */
export interface CalendarAsk {
  lines: string[];
  buttons: Button[][];
}
/** Calendar deletions waiting for the user's tap, by a short code (Telegram buttons carry at most 64 bytes). */
const pending = new Map<string, PendingDelete>();
export const PENDING_MS = 24 * 3_600_000;

/** Prepares deleting a calendar event; returns its code for the button. */
export function proposeCalendarDelete(chatKey: string, event: EventToDelete, now = Date.now()): string {
  for (const [code, p] of pending) if (now - p.at >= PENDING_MS) pending.delete(code);
  const code = randomBytes(4).toString('hex');
  pending.set(code, { ...event, chatKey, at: now });
  current.getStore()?.codes.push(code);
  return code;
}

/** The calendar deletions with these codes, as text lines and buttons. */
function calendarAsk(codes: string[]): CalendarAsk {
  const items = codes.flatMap((c) => (pending.has(c) ? [[c, pending.get(c)!] as const] : []));
  return {
    lines: items.map(([, p]) => t(`🗓️ Delete "${shorten(p.title)}" (${p.when}) from your calendar? Nothing is deleted until you tap the button.`, `🗓️ ลบ "${shorten(p.title)}" (${p.when}) ออกจากปฏิทินไหม? จะยังไม่ลบจนกว่าจะกดปุ่ม`)),
    buttons: items.map(([c, p]) => [
      { label: t(`🗑️ Delete "${shorten(p.title, 24)}"`, `🗑️ ลบ "${shorten(p.title, 24)}"`), command: `/calendar delete ${c}` },
      { label: t('✖️ Keep it', '✖️ เก็บไว้'), command: `/calendar keep ${c}` },
    ]),
  };
}

/** The buttons: /calendar delete <code> deletes it, /calendar keep <code> drops the request. */
export async function confirmCalendarDelete(google: Google, chatKey: string, code: string, keep: boolean, now = Date.now()): Promise<string> {
  const p = pending.get(code);
  if (!p || p.chatKey !== chatKey || now - p.at >= PENDING_MS) return t('That request has expired or was already handled. Ask me again if you still want it deleted.', 'คำขอนี้หมดอายุหรือดำเนินการไปแล้ว ถ้ายังต้องการลบ บอกฉันอีกครั้งได้เลย');
  pending.delete(code);
  const title = shorten(p.title);
  if (keep) return t(`👍 Kept "${title}".`, `👍 เก็บ "${title}" ไว้แล้ว`);
  const e = await google.event(p.id);
  if (!e) return t(`"${title}" is already gone from your calendar.`, `"${title}" ไม่อยู่ในปฏิทินแล้ว`);
  // Only what the user read is deleted: renamed or moved since, it needs a new yes.
  if (e.summary !== p.title || e.start !== p.start) return t(`Not deleted: "${title}" was changed in your calendar after I asked. Ask me again if you still want it deleted.`, `ยังไม่ลบ: "${title}" ถูกแก้ไขในปฏิทินหลังจากที่ฉันถาม ถ้ายังต้องการลบ บอกฉันอีกครั้งได้เลย`);
  await google.deleteEvent(p.id);
  return t(`🗑️ Deleted "${title}" from your calendar.`, `🗑️ ลบ "${title}" ออกจากปฏิทินแล้ว`);
}
