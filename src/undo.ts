import { randomBytes } from 'node:crypto';
import type { Button } from './commands';
import type { Google } from './google';
import { t } from './i18n';
import type { Store, Trashed } from './store';

/**
 * Safety nets for what the AI deletes.
 * - Memories, food and water entries, transactions, preferences and lessons go to a bin for a day: the reply gets an
 *   ↩️ Undo button, and /undo (or the undo_delete tool) brings them back.
 * - A calendar event isn't deleted by the AI at all: it's prepared, and deleted only when the user taps the button.
 */

const shorten = (s: string, n = 40) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

// --- deleting into the bin (the tools use these) ---

/** Things deleted during the reply being written, per chat, for its Undo buttons. */
const outbox = new Map<string, Trashed[]>();
const note = (t: Trashed) => {
  outbox.set(t.chatKey, [...(outbox.get(t.chatKey) ?? []), t]);
  return t;
};

/** What was deleted during this reply (and clears it). */
export function takeDeleted(chatKey: string): Trashed[] {
  const out = outbox.get(chatKey) ?? [];
  outbox.delete(chatKey);
  return out;
}

export function deleteMemory(store: Store, chatKey: string, id: number, now = new Date()): Trashed | null {
  const m = store.memories(chatKey).find((x) => x.id === id);
  if (!m || !store.removeMemory(chatKey, id)) return null;
  return note(store.trashItem(chatKey, 'memory', t(`memory #${id} "${shorten(m.text, 30)}"`, `ความจำ #${id} "${shorten(m.text, 30)}"`), m, undefined, now));
}

export function deleteFood(store: Store, chatKey: string, id: number, now = new Date()): Trashed | null {
  const water = store.water(chatKey).filter((w) => w.foodId === id);
  const f = store.removeFood(chatKey, id);
  if (!f) return null;
  return note(store.trashItem(chatKey, 'food', `${shorten(f.name, 30)} (${f.kcal} kcal)`, f, water.length ? { water } : undefined, now));
}

export function deleteWater(store: Store, chatKey: string, id: number, now = new Date()): Trashed | null {
  const w = store.removeWater(chatKey, id);
  if (!w) return null;
  return note(store.trashItem(chatKey, 'water', t(`drink ${w.ml} ml`, `น้ำ ${w.ml} มล.`), w, undefined, now));
}

export function deleteMoney(store: Store, chatKey: string, id: number, now = new Date()): Trashed | null {
  const x = store.removeMoney(chatKey, id, true);
  if (!x) return null;
  return note(store.trashItem(chatKey, 'money', `#${x.id} ${shorten(x.payee || '?', 24)} ฿${x.amount.toLocaleString('en-US')}`, x, undefined, now));
}

export function deletePreference(store: Store, chatKey: string, index: number, now = new Date()): Trashed | null {
  const prefs = store.settings().preferences ?? [];
  if (!(index >= 0 && index < prefs.length)) return null;
  store.updateSettings({ preferences: prefs.filter((_, j) => j !== index) });
  return note(store.trashItem(chatKey, 'preference', t(`preference "${shorten(prefs[index], 30)}"`, `ความชอบ "${shorten(prefs[index], 30)}"`), prefs[index], { index }, now));
}

export function deleteLesson(store: Store, chatKey: string, id: number, now = new Date()): Trashed | null {
  const lessons = store.lessons(chatKey);
  const l = lessons.find((x) => x.id === id);
  if (!l) return null;
  store.setLessons(chatKey, lessons.filter((x) => x.id !== id));
  return note(store.trashItem(chatKey, 'lesson', t(`lesson #${id} ${shorten(l.topic, 30)}`, `บทเรียน #${id} ${shorten(l.topic, 30)}`), l, undefined, now));
}

// --- bringing back ---

/** Brings back what `ids` name (bin numbers), or with none the latest deletion. */
export function undoText(store: Store, chatKey: string, ids: number[], now = new Date()): string {
  const bin = store.trashed(chatKey, now);
  if (!ids.length) {
    if (!bin.length) return t('↩️ Nothing was deleted in the last 24 hours.', '↩️ ไม่มีอะไรถูกลบในช่วง 24 ชั่วโมงที่ผ่านมา');
    ids = [bin[0].id];
  }
  const back: string[] = [];
  const gone: number[] = [];
  for (const id of ids) {
    const r = store.restore(chatKey, id, now);
    if (r) back.push(r.label);
    else gone.push(id);
  }
  return [
    back.length ? t(`↩️ Brought back: ${back.join(', ')}.`, `↩️ กู้คืนแล้ว: ${back.join(', ')}`) : '',
    gone.length
      ? t('Some of it was already brought back, or was deleted over 24 hours ago.', 'บางรายการกู้คืนไปแล้ว หรือถูกลบนานเกิน 24 ชั่วโมง')
      : '',
  ]
    .filter(Boolean)
    .join('\n');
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

/** The Undo buttons for what this reply deleted. */
export function undoButtons(deleted: Trashed[]): Button[][] {
  if (!deleted.length) return [];
  if (deleted.length > 3) return [[{ label: t(`↩️ Undo (bring back all ${deleted.length})`, `↩️ เลิกทำ (กู้คืนทั้ง ${deleted.length} รายการ)`), command: `/undo ${deleted.map((d) => d.id).join(',')}` }]];
  return deleted.map((d) => [{ label: t(`↩️ Undo: ${shorten(d.label, 34)}`, `↩️ เลิกทำ: ${shorten(d.label, 34)}`), command: `/undo ${d.id}` }]);
}

/** "/undo 12,13" → [12, 13]. */
export const undoIds = (arg: string) => arg.split(/[\s,]+/).map((x) => Number(x.replace('#', ''))).filter((n) => Number.isInteger(n) && n > 0);

// --- calendar deletions wait for a tap ---

interface PendingDelete {
  chatKey: string;
  eventId: string;
  title: string;
  at: number;
}
/** Calendar deletions waiting for the user's tap, by a short code (Telegram buttons carry at most 64 bytes). */
const pending = new Map<string, PendingDelete>();
const PENDING_MS = 24 * 3_600_000;
const proposedNow = new Map<string, string[]>();

/** Prepares deleting a calendar event; returns its code for the button. */
export function proposeCalendarDelete(chatKey: string, eventId: string, title: string, now = Date.now()): string {
  for (const [code, p] of pending) if (now - p.at > PENDING_MS) pending.delete(code);
  const code = randomBytes(4).toString('hex');
  pending.set(code, { chatKey, eventId, title: shorten(title || t('this event', 'นัดนี้'), 40), at: now });
  proposedNow.set(chatKey, [...(proposedNow.get(chatKey) ?? []), code]);
  return code;
}

/** The calendar deletions prepared during this reply (and clears them), as text lines and buttons. */
export function takeCalendarDeletes(chatKey: string): { lines: string[]; buttons: Button[][] } {
  const codes = proposedNow.get(chatKey) ?? [];
  proposedNow.delete(chatKey);
  const items = codes.flatMap((c) => (pending.has(c) ? [[c, pending.get(c)!] as const] : []));
  return {
    lines: items.map(([, p]) => t(`🗓️ Delete "${p.title}" from your calendar? Nothing is deleted until you tap the button.`, `🗓️ ลบ "${p.title}" ออกจากปฏิทินไหม? จะยังไม่ลบจนกว่าจะกดปุ่ม`)),
    buttons: items.map(([c, p]) => [
      { label: t(`🗑️ Delete "${shorten(p.title, 24)}"`, `🗑️ ลบ "${shorten(p.title, 24)}"`), command: `/calendar delete ${c}` },
      { label: t('✖️ Keep it', '✖️ เก็บไว้'), command: `/calendar keep ${c}` },
    ]),
  };
}

/** The buttons: /calendar delete <code> deletes it, /calendar keep <code> drops the request. */
export async function confirmCalendarDelete(google: Google, chatKey: string, code: string, keep: boolean): Promise<string> {
  const p = pending.get(code);
  if (!p || p.chatKey !== chatKey) return t('That request has expired or was already handled. Ask me again if you still want it deleted.', 'คำขอนี้หมดอายุหรือดำเนินการไปแล้ว ถ้ายังต้องการลบ บอกฉันอีกครั้งได้เลย');
  pending.delete(code);
  if (keep) return t(`👍 Kept "${p.title}".`, `👍 เก็บ "${p.title}" ไว้แล้ว`);
  await google.deleteEvent(p.eventId);
  return t(`🗑️ Deleted "${p.title}" from your calendar.`, `🗑️ ลบ "${p.title}" ออกจากปฏิทินแล้ว`);
}
