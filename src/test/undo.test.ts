import { describe, expect, it } from 'vitest';
import { Agent, MAX_SAME_FAILURES } from '../agent';
import { Briefings } from '../briefings';
import { Secretary } from '../channel';
import type { Google } from '../google';
import type { Provider, ToolResult } from '../llm/types';
import { MENU } from '../menu';
import { Store } from '../store';
import { runTool } from '../tools';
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

  it('is in the menu', () => {
    expect(MENU.some(([c]) => c === 'undo')).toBe(true);
  });
});

describe('deleting a calendar event waits for a tap', () => {
  const calendar = () => {
    const deleted: string[] = [];
    const google = { has: (f: string) => f === 'calendar', deleteEvent: async (id: string) => void deleted.push(id) } as unknown as Google;
    return { google, deleted };
  };

  it('prepares it with Delete / Keep buttons; only Delete deletes, once', async () => {
    const { google, deleted } = calendar();
    const { say, results } = bot([['calendar_delete_event', { event_id: 'primary::abc', title: 'Made-up dentist' }]], google);
    const r = (await say('cancel my dentist appointment'))!;
    expect(deleted).toEqual([]);
    expect(results[0].content).toMatch(/^Not deleted yet/);
    expect(r.text).toContain('Delete "Made-up dentist" from your calendar? Nothing is deleted until you tap the button.');
    const [del, keep] = r.buttons!.find((row) => row[0].command.startsWith('/calendar delete'))!;
    expect(keep.command).toMatch(/^\/calendar keep [0-9a-f]{8}$/);
    expect((await say(del.command))!.text).toBe('🗑️ Deleted "Made-up dentist" from your calendar.');
    expect(deleted).toEqual(['primary::abc']);
    expect((await say(del.command))!.text).toMatch(/expired or was already handled/);
    expect(deleted).toHaveLength(1);
  });

  it('Keep leaves the event alone', async () => {
    const { google, deleted } = calendar();
    const { say } = bot([['calendar_delete_event', { event_id: 'primary::xyz', title: 'Made-up lunch' }]], google);
    const r = (await say('delete lunch'))!;
    const keep = r.buttons!.flat().find((b) => b.command.startsWith('/calendar keep'))!;
    expect((await say(keep.command))!.text).toBe('👍 Kept "Made-up lunch".');
    expect(deleted).toEqual([]);
  });
});

describe('a tool that keeps failing', () => {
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
