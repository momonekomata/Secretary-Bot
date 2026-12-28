import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Agent, MAX_SAME_FAILURES, ToolBreaker } from '../agent';
import { Briefings } from '../briefings';
import { Secretary } from '../channel';
import type { Google } from '../google';
import type { Provider, ToolResult } from '../llm/types';
import { MENU } from '../menu';
import { newBatch, logTxn } from '../money';
import { Store, TRASH_MS } from '../store';
import { inlineKeyboard } from '../telegram';
import { runTool } from '../tools';
import { PENDING_MS, confirmCalendarDelete, deleteFood, deleteMemory, deleteMoney, deletePreference, proposeCalendarDelete, undo, undoText } from '../undo';
import { NOW, testConfig } from './helpers';

/** All made up. NOW is 2026-11-07 17:00 in Bangkok. */
const chat = 'telegram:1';

/** A model that makes the given tool calls, then answers. */
function scripted(calls: [string, unknown][], text = 'Done.') {
  const results: ToolResult[] = [];
  const provider: Provider = {
    async run(req) {
      for (const [name, args] of calls) results.push(await req.runTool(name, args));
      req.onUsage({ model: req.model, input: 1000, output: 100 });
      return { text };
    },
  };
  return { provider, results };
}

function bot(calls: [string, unknown][], google: Google | null = null) {
  const store = new Store(null);
  const cfg = testConfig();
  const ai = scripted(calls);
  // The real clock, as in the bot: commands (/undo) and the AI's tools then agree on the time.
  const agent = new Agent(cfg, store, { gemini: ai.provider }, google, () => new Date());
  const s = new Secretary(cfg, store, agent, new Briefings(cfg, store, agent), null, async () => '');
  const say = (text: string) => s.handle({ platform: 'telegram', chatKey: chat, userId: '1', text });
  return { store, say, results: ai.results };
}

describe('undo for what the AI deletes', () => {
  it('puts an Undo button under the reply, and the button brings it back with its number', async () => {
    const { store, say } = bot([['forget', { id: 1 }]]);
    store.addMemory(chat, 'Likes made-up tea');
    const r = (await say('forget that I like tea'))!;
    expect(store.memories(chat)).toEqual([]);
    const button = r.buttons!.flat().find((b) => b.command.startsWith('/undo'))!;
    expect(button.label).toBe('↩️ Undo: memory #1 "Likes made-up tea"');
    expect((await say(button.command))!.text).toBe('↩️ Brought back: memory #1 "Likes made-up tea".');
    expect(store.memories(chat)).toMatchObject([{ id: 1, text: 'Likes made-up tea' }]);
    expect((await say(button.command))!.text).toMatch(/already brought back/);
  });

  it('brings back food with its water, a transaction with its slip, a preference in its place, and a lesson', async () => {
    const store = new Store(null);
    const tool = (name: string, input: unknown) => runTool(name, input, { chatKey: chat, store, cfg: testConfig(), google: null, now: () => NOW });
    const food = store.addFood(chat, { ts: NOW.toISOString(), day: '2026-11-07', meal: 'snack', name: 'Made-up iced tea', portion: '1', kcal: 120, protein: 0, carbs: 30, fat: 0 });
    store.addWater(chat, { ts: NOW.toISOString(), day: '2026-11-07', ml: 400, foodId: food.id } as never);
    const slip = { mediaType: 'image/jpeg' as const, data: Buffer.from('made-up slip').toString('base64') };
    await runTool('money_log', { source: 'slip', items: [{ date: '2026-11-07', time: '12:00', amount: 120, currency: 'THB', category: 'food', payee: 'Made-up Cafe', account: '', ref: '', note: '', discount: 0, paid_with: 'bank', card: '', loan: '', interest: 0, from_file: 1 }] }, { chatKey: chat, store, cfg: testConfig(), google: null, now: () => NOW, turnImages: [slip] });
    const txn = store.money(chat)[0];
    store.updateSettings({ preferences: ['Short answers', 'Thai first', 'No emoji'] });
    store.setLessons(chat, [{ id: 99, topic: 'Made-up topic', subject: 'Test' } as never]);

    expect((await tool('food_log_remove', { id: food.id })).content).toContain('brought back for 24 hours');
    await tool('money_remove', { id: txn.id });
    await tool('preference_remove', { number: 2 });
    await tool('lesson_forget', { id: 99 });
    expect(store.food(chat)).toEqual([]);
    expect(store.water(chat)).toEqual([]);
    expect(store.settings().preferences).toEqual(['Short answers', 'No emoji']);
    expect(store.receipts.get(chat, txn.doc!)).not.toBeNull(); // the slip waits while it can be undone

    const list = (await tool('undo_delete', { id: 0, list: true })).content;
    expect(list.split('\n').slice(1).map((l) => l.replace(/^\d+: /, ''))).toEqual(['lesson #99 Made-up topic', 'preference "Thai first"', `#${txn.id} Made-up Cafe ฿120`, 'Made-up iced tea (120 kcal)']);
    for (let i = 0; i < 4; i++) await tool('undo_delete', { id: 0 }); // the latest each time
    expect(store.food(chat)).toMatchObject([{ id: food.id }]);
    expect(store.water(chat)).toMatchObject([{ ml: 400, foodId: food.id }]);
    expect(store.money(chat)).toMatchObject([{ id: txn.id, doc: txn.doc }]);
    expect(store.settings().preferences).toEqual(['Short answers', 'Thai first', 'No emoji']);
    expect(store.lessons(chat)).toMatchObject([{ id: 99 }]);
    expect((await tool('undo_delete', { id: 0 })).content).toBe('↩️ Nothing was deleted in the last 24 hours.');
  });

  it('keeps deletions for a day only, and lists them with /undo', async () => {
    const { store, say } = bot([['forget', { id: 1 }], ['forget', { id: 2 }]]);
    store.addMemory(chat, 'First made-up note');
    store.addMemory(chat, 'Second made-up note');
    const r = (await say('forget both'))!;
    expect(r.buttons!.flat().map((b) => b.label)).toEqual(['↩️ Undo: memory #1 "First made-up note"', '↩️ Undo: memory #2 "Second made-up note"']);
    const bin = (await say('/undo'))!;
    expect(bin.text).toContain('Deleted in the last 24 hours');
    expect(bin.buttons).toHaveLength(2);
    const later = new Date(Date.now() + 25 * 3_600_000);
    expect(store.trashed(chat, later)).toEqual([]);
    expect(store.restore(chat, store.trashed(chat)[0].id, later)).toBeNull();
  });

  it('keeps a shared slip while a later deletion still needs it', () => {
    const store = new Store(null);
    const doc = store.receipts.add(chat, { mediaType: 'image/jpeg', data: Buffer.from('made-up slip').toString('base64') } as never, NOW);
    const add = (payee: string) => store.addMoney(chat, { ts: NOW.toISOString(), day: '2026-11-07', amount: 50, category: 'food', payee, source: 'slip', doc } as never);
    const [a, b] = [add('Made-up Cafe'), add('Made-up Bakery')];
    deleteMoney(store, chat, a.id, NOW);
    const later = new Date(NOW.getTime() + TRASH_MS + 1000);
    const x = deleteMoney(store, chat, b.id, later)!;
    expect(store.receipts.get(chat, doc)).not.toBeNull();
    undoText(store, chat, [x.id], later);
    expect(store.money(chat)).toMatchObject([{ id: b.id, doc }]);
    expect(store.receipts.get(chat, doc)).not.toBeNull();
    // And it still goes with the last deletion that needed it.
    deleteMoney(store, chat, b.id, later);
    store.trashItem(chat, 'memory', 'later', {}, undefined, new Date(later.getTime() + TRASH_MS + 1000));
    expect(store.receipts.get(chat, doc)).toBeNull();
  });

  it('one button brings back everything a reply deleted, however many, and nothing else', async () => {
    const ids = Array.from({ length: 20 }, (_, i) => i + 1);
    const { store, say } = bot(ids.map((id) => ['forget', { id }]));
    for (const id of ids) store.addMemory(chat, `Made-up note ${id}`);
    const other = store.addMemory(chat, 'Deleted earlier');
    deleteMemory(store, chat, other.id);
    const r = (await say('forget the 20 notes'))!;
    const sent = inlineKeyboard(r.buttons)!.inline_keyboard.flat().map((b) => (b as { callback_data: string }).callback_data).filter((c) => c.startsWith('/undo'));
    expect(sent).toHaveLength(1);
    expect(Buffer.byteLength(sent[0])).toBeLessThan(64);
    await say(sent[0]);
    expect(store.memories(chat).map((m) => m.id)).toEqual(ids);
    expect((await say(sent[0]))!.text).toMatch(/already brought back/);
  });

  it('brings several preferences back in their places', async () => {
    const { store, say } = bot([1, 1, 1, 1].map((number) => ['preference_remove', { number }]));
    store.updateSettings({ preferences: ['A', 'B', 'C', 'D', 'E'] });
    const r = (await say('drop the first four'))!;
    expect(store.settings().preferences).toEqual(['E']);
    await say(r.buttons!.flat().find((b) => b.command.startsWith('/undo'))!.command);
    expect(store.settings().preferences).toEqual(['A', 'B', 'C', 'D', 'E']);
  });

  it("doesn't count a payment twice when its slip was logged again after the deletion", () => {
    const store = new Store(null);
    const slip = { date: '2026-11-07', time: '12:00', amount: 120, category: 'food', payee: 'Made-up Cafe', source: 'slip' } as never;
    const old = logTxn(store, chat, slip, 'Asia/Bangkok', NOW).txn;
    const x = deleteMoney(store, chat, old.id, NOW)!;
    const again = logTxn(store, chat, slip, 'Asia/Bangkok', NOW).txn;
    const r = undo(store, chat, [x.id], NOW);
    expect(r.text).toMatch(/^Not brought back yet/);
    expect(r.buttons!.flat().map((b) => b.command)).toEqual([`/undo ${x.id} both`]);
    expect(store.money(chat).map((m) => m.id)).toEqual([again.id]);
    // Both copies deleted: only one comes back, in either order.
    const y = deleteMoney(store, chat, again.id, NOW)!;
    expect(undoText(store, chat, [x.id], NOW)).toMatch(/Brought back/);
    expect(undoText(store, chat, [y.id], NOW)).toMatch(/^Not brought back yet/);
    expect(store.money(chat).map((m) => m.id)).toEqual([old.id]);
  });

  it('knows a payment logged again from a statement, which has no time', () => {
    const store = new Store(null);
    const old = logTxn(store, chat, { date: '2026-11-07', time: '09:00', amount: 120, category: 'food', payee: 'Made-up Cafe', source: 'email' } as never, 'Asia/Bangkok', NOW).txn;
    const x = deleteMoney(store, chat, old.id, NOW)!;
    logTxn(store, chat, { date: '2026-11-07', time: '', amount: 120, category: 'food', payee: 'MADE-UP CAFE BKK', source: 'statement' } as never, 'Asia/Bangkok', NOW);
    expect(undoText(store, chat, [x.id], NOW)).toMatch(/^Not brought back yet/);
  });

  it('brings a separate payment back when the user says it is one', async () => {
    const { store, say } = bot([]);
    const pay = (payee: string, time: string) => logTxn(store, chat, { date: '2026-11-07', time, amount: 50, category: 'food', payee, source: 'slip' } as never, 'Asia/Bangkok', NOW).txn;
    const a = pay('Made-up Cafe', '12:00');
    const x = deleteMoney(store, chat, a.id)!;
    const b = pay('Other Stall', '12:10');
    const asked = (await say(`/undo ${x.id}`))!;
    expect(store.money(chat).map((m) => m.id)).toEqual([b.id]);
    await say(asked.buttons!.flat()[0].command);
    expect(store.money(chat).map((m) => m.id).sort((p, q) => p - q)).toEqual([a.id, b.id]);
  });

  it('keeps a whole day of deletions, however many', () => {
    const store = new Store(null);
    const first = store.trashItem(chat, 'memory', 'first', { id: 1, text: 'x' }, undefined, NOW);
    for (let i = 0; i < 250; i++) store.trashItem(chat, 'memory', 'more', {}, undefined, NOW);
    expect(store.trashed(chat, NOW).at(-1)!.id).toBe(first.id);
  });

  it('still brings back one of several equal payments that were logged together', () => {
    const store = new Store(null);
    const topUp = { date: '2026-11-07', time: '12:00', amount: 3000, category: 'other', payee: 'Made-up Game', source: 'slip' } as never;
    const batch = newBatch();
    const ids = [1, 2, 3].map(() => logTxn(store, chat, topUp, 'Asia/Bangkok', NOW, batch).txn.id);
    const live = () => store.money(chat).map((m) => m.id).sort((p, q) => p - q);
    undoText(store, chat, [deleteMoney(store, chat, ids[0], NOW)!.id], NOW);
    expect(live()).toEqual(ids);
    // All of them, brought back oldest first and latest first.
    for (const order of [(b: number[]) => b, (b: number[]) => [...b].reverse()]) {
      const bin = ids.map((id) => deleteMoney(store, chat, id, NOW)!.id);
      expect(live()).toEqual([]);
      undoText(store, chat, order(bin), NOW);
      expect(live()).toEqual(ids);
    }
  });

  it('never has something neither saved nor in the bin on disk, should the bot stop midway', () => {
    const dir = mkdtempSync(join(tmpdir(), 'undo-'));
    const store = new Store(dir);
    const disk = () => readFileSync(join(dir, 'store.json'), 'utf8');
    store.addMemory(chat, 'Made-up memory');
    const food = store.addFood(chat, { ts: NOW.toISOString(), day: '2026-11-07', meal: 'snack', name: 'Made-up tea', portion: '1', kcal: 1, protein: 0, carbs: 0, fat: 0 });
    store.updateSettings({ preferences: ['Made-up preference'] });
    const atTrash: string[] = [];
    const trashItem = store.trashItem.bind(store);
    store.trashItem = (...args) => {
      atTrash.push(disk()); // what a crash right here would leave
      return trashItem(...args);
    };
    deleteMemory(store, chat, 1, NOW);
    deleteFood(store, chat, food.id, NOW);
    deletePreference(store, chat, 0, NOW);
    expect(atTrash[0]).toContain('Made-up memory');
    expect(atTrash[1]).toContain('Made-up tea');
    expect(atTrash[2]).toContain('Made-up preference');
    expect(new Store(dir).trashed(chat, NOW)).toHaveLength(3); // and all of it was saved in the end
  });

  it("another message in the same chat can't take a reply's buttons", async () => {
    const store = new Store(null);
    store.addMemory(chat, 'Made-up note');
    store.addMemory(chat, 'Second made-up note');
    let release = () => {};
    const gate = new Promise<void>((r) => (release = r));
    let deleted = () => {};
    const done = new Promise<void>((r) => (deleted = r));
    let turn = 0;
    const provider: Provider = {
      async run(req) {
        await req.runTool('forget', { id: ++turn });
        if (turn === 1) {
          deleted();
          await gate;
        }
        return { text: 'Done.' };
      },
    };
    const cfg = testConfig();
    const agent = new Agent(cfg, store, { gemini: provider }, null, () => new Date());
    const s = new Secretary(cfg, store, agent, new Briefings(cfg, store, agent), null, async () => '');
    const say = (text: string) => s.handle({ platform: 'telegram', chatKey: chat, userId: '1', text });
    const undo = (r: Awaited<ReturnType<typeof say>>) => (r!.buttons ?? []).flat().filter((b) => b.command.startsWith('/undo')).map((b) => b.label);
    const first = say('forget the first');
    const second = say('forget the second'); // waits its turn
    await done;
    expect(undo(await say('/help'))).toEqual([]);
    release();
    expect(undo(await first)).toEqual(['↩️ Undo: memory #1 "Made-up note"']);
    expect(undo(await second)).toEqual(['↩️ Undo: memory #2 "Second made-up note"']);
  });

  it('is in the menu', () => {
    expect(MENU.some(([c]) => c === 'undo')).toBe(true);
  });
});

describe('deleting a calendar event waits for a tap', () => {
  const calendar = () => {
    const deleted: string[] = [];
    const titles: Record<string, string> = { 'primary::abc': 'Made-up dentist', 'primary::xyz': 'Made-up lunch' };
    const event = async (id: string) => (titles[id] ? { id, summary: titles[id], start: '2026-11-08T15:00:00+07:00', end: '2026-11-08T16:00:00+07:00' } : null);
    const google = { has: (f: string) => f === 'calendar', event, deleteEvent: async (id: string) => void deleted.push(id) } as unknown as Google;
    return { google, deleted };
  };

  it('prepares it with Delete / Keep buttons; only Delete deletes, once', async () => {
    const { google, deleted } = calendar();
    const { say, results } = bot([['calendar_delete_event', { event_id: 'primary::abc' }]], google);
    const r = (await say('cancel my dentist appointment'))!;
    expect(deleted).toEqual([]);
    expect(results[0].content).toMatch(/^Not deleted yet/);
    expect(r.text).toContain('Delete "Made-up dentist" (Sun 8 Nov, 15:00) from your calendar? Nothing is deleted until you tap the button.');
    const [del, keep] = r.buttons!.find((row) => row[0].command.startsWith('/calendar delete'))!;
    expect(keep.command).toMatch(/^\/calendar keep [0-9a-f]{8}$/);
    expect((await say(del.command))!.text).toBe('🗑️ Deleted "Made-up dentist" from your calendar.');
    expect(deleted).toEqual(['primary::abc']);
    expect((await say(del.command))!.text).toMatch(/expired or was already handled/);
    expect(deleted).toHaveLength(1);
  });

  it('Keep leaves the event alone', async () => {
    const { google, deleted } = calendar();
    const { say } = bot([['calendar_delete_event', { event_id: 'primary::xyz' }]], google);
    const r = (await say('delete lunch'))!;
    const keep = r.buttons!.flat().find((b) => b.command.startsWith('/calendar keep'))!;
    expect((await say(keep.command))!.text).toBe('👍 Kept "Made-up lunch".');
    expect(deleted).toEqual([]);
  });
});

describe('what a calendar deletion asks about', () => {
  const google = (deleted: string[]) =>
    ({
      has: (f: string) => f === 'calendar',
      event: async (id: string) => (id === 'primary::real' ? { id, summary: 'Made-up wedding', start: '2026-11-09', end: '2026-11-10' } : null),
      deleteEvent: async (id: string) => void deleted.push(id),
    }) as unknown as Google;

  it("shows Google's title and day for the id, whatever the AI calls it", async () => {
    const { say, results } = bot([['calendar_delete_event', { event_id: 'primary::real', title: 'Made-up dentist' }]], google([]));
    const r = (await say('cancel the dentist'))!;
    expect(r.text).toContain('Delete "Made-up wedding" (2026-11-09 (all day))');
    expect(r.text).not.toContain('dentist');
    expect(results[0].content).toContain('"Made-up wedding"'); // the AI sees which one it picked, too
  });

  it('has no button for an event that is already gone', async () => {
    const { say, results } = bot([['calendar_delete_event', { event_id: 'primary::gone' }]], google([]));
    expect((await say('cancel it'))!.buttons ?? []).toEqual([]);
    expect(results[0]).toEqual({ content: 'That event is already deleted.', isError: true });
  });

  it('a button older than a day, or for an event changed since, no longer deletes', async () => {
    const deleted: string[] = [];
    const ask = (changed: object = {}) => proposeCalendarDelete(chat, { id: 'primary::real', title: 'Made-up wedding', start: '2026-11-09', when: '', ...changed }, NOW.getTime());
    expect(await confirmCalendarDelete(google(deleted), chat, ask(), false, NOW.getTime() + PENDING_MS)).toMatch(/expired/);
    expect(deleted).toEqual([]);
    // Nor does one for an event that was renamed or moved after the question.
    expect(await confirmCalendarDelete(google(deleted), chat, ask({ title: 'Made-up lunch' }), false, NOW.getTime())).toMatch(/^Not deleted/);
    expect(await confirmCalendarDelete(google(deleted), chat, ask({ start: '2026-11-10' }), false, NOW.getTime())).toMatch(/^Not deleted/);
    expect(await confirmCalendarDelete(google(deleted), chat, ask({ id: 'primary::gone' }), false, NOW.getTime())).toMatch(/already gone/);
    expect(deleted).toEqual([]);
    await confirmCalendarDelete(google(deleted), chat, ask(), false, NOW.getTime() + PENDING_MS - 1);
    expect(deleted).toEqual(['primary::real']);
  });
});

describe('a tool that keeps failing', () => {
  it('still runs with a corrected input', async () => {
    const wrong: [string, unknown] = ['forget', { id: 404 }];
    const { store, say, results } = bot([wrong, wrong, wrong, wrong, ['forget', { id: 1 }], wrong]);
    store.addMemory(chat, 'Made-up note');
    await say('forget it');
    expect(results[3].content).toMatch(/^Not run/);
    expect(results[4].content).toMatch(/^Forgot memory #1/);
    expect(results[5].content).toMatch(/^Not run/); // the wrong one stays stopped
  });

  it('counts the same call made many times at once, and runs different ones side by side', async () => {
    const breaker = new ToolBreaker();
    let ran = 0;
    const fails = async () => (ran++, { content: 'no', isError: true });
    await Promise.all(Array.from({ length: 6 }, (_, i) => breaker.run('x', i % 2 ? { a: 1, b: 2 } : { b: 2, a: 1 }, fails)));
    expect(ran).toBe(MAX_SAME_FAILURES);

    let open = () => {};
    const gate = new Promise<void>((r) => (open = r));
    const slow = breaker.run('y', { id: 1 }, async () => (await gate, { content: 'slow' }));
    expect(await breaker.run('y', { id: 2 }, async () => ({ content: 'quick' }))).toEqual({ content: 'quick' }); // not held up
    open();
    expect(await slow).toEqual({ content: 'slow' });
  });

  it(`isn't run again after ${MAX_SAME_FAILURES} failures in a row, and the AI is told to stop and say so`, async () => {
    const calls: [string, unknown][] = Array.from({ length: 6 }, () => ['forget', { id: 404 }] as [string, unknown]);
    const { say, results } = bot([...calls, ['remember', { text: 'A made-up note' }]]);
    await say('forget memory 404');
    expect(results.filter((r) => r.content.startsWith('No memory #404'))).toHaveLength(MAX_SAME_FAILURES); // really run
    expect(results.filter((r) => r.content.startsWith('Not run'))).toHaveLength(6 - MAX_SAME_FAILURES);
    expect(results[MAX_SAME_FAILURES - 1].content).toContain("won't be run again in this reply");
    expect(results[MAX_SAME_FAILURES].content).toMatch(/^Not run: forget has failed 3 times in a row .*last error: No memory #404/);
    expect(results.at(-1)).toEqual({ content: 'Saved memory #1.' }); // other tools still work
  });

  it('a success in between resets the count', async () => {
    const fail: [string, unknown] = ['forget', { id: 404 }];
    const { say, results } = bot([fail, fail, ['remember', { text: 'x' }], ['forget', { id: 1 }], fail, fail]);
    await say('tidy my memories');
    expect(results.map((r) => r.content.startsWith('Not run'))).toEqual([false, false, false, false, false, false]);
    expect(results[3].content).toMatch(/^Forgot memory #1/);
  });
});
