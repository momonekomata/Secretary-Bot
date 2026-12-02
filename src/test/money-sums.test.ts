import { describe, expect, it } from 'vitest';
import { Store } from '../store';
import { runTool } from '../tools';
import { NOW, testConfig } from './helpers';

/** Made-up shops, cards and amounts only. NOW is 2026-11-07 17:00 in Bangkok. */
const chat = 'telegram:1';

function setup() {
  const store = new Store(null);
  const tool = (name: string, input: unknown) => runTool(name, input, { chatKey: chat, store, cfg: testConfig(), google: null, now: () => NOW });
  const item = (date: string, amount: number, payee = 'GAME STORE PTE.LTD.') => ({
    date, time: '', amount, currency: 'THB', category: 'entertainment', payee, account: '', ref: '', note: '', discount: 0, paid_with: 'card', card: 'Test Bank x9999', loan: '', interest: 0,
  });
  const log = (items: ReturnType<typeof item>[]) => tool('money_log', { source: 'slip', items });
  const report = (input: Record<string, unknown>) =>
    tool('money_report', { period: 'this', from: '', to: '', category: '', payee: '', card: '', list_transactions: true, ...input });
  return { store, tool, item, log, report };
}

/** A made-up statement: ten ฿3,000 top-ups and some smaller ones over two days, rows without times. */
const statement = (item: ReturnType<typeof setup>['item']) => [
  ...Array.from({ length: 6 }, () => item('2026-11-02', 3000)),
  item('2026-11-02', 150),
  item('2026-11-02', 150),
  ...Array.from({ length: 4 }, () => item('2026-11-03', 3000)),
  item('2026-11-03', 1500),
  item('2026-11-03', 150),
];

describe('repeated purchases', () => {
  it('logs every identical row of one statement, and skips each once when the statement is sent again', async () => {
    const { store, item, log } = setup();
    const first = await log(statement(item));
    expect(first.content.match(/^Logged/gm)).toHaveLength(14);
    expect(store.money(chat)).toHaveLength(14);
    // The same statement again: nothing new.
    const again = await log(statement(item));
    expect(again.content.match(/^Already logged/gm)).toHaveLength(14);
    expect(store.money(chat)).toHaveLength(14);
    // A longer version of it (two more top-ups): only the two new ones are added.
    await log([...statement(item), item('2026-11-03', 3000), item('2026-11-03', 3000)]);
    expect(store.money(chat).filter((x) => x.amount === 3000)).toHaveLength(12);
  });

  it('still takes a slip and its email alert for the same payment', async () => {
    const { store, tool } = setup();
    const base = { date: '2026-11-05', amount: 420, currency: 'THB', category: 'food', payee: 'Noodle Shop', account: '', ref: '', note: '', discount: 0, paid_with: '', card: '', loan: '', interest: 0 };
    await tool('money_log', { source: 'slip', items: [{ ...base, time: '12:30' }] });
    const r = await tool('money_log', { source: 'chat', items: [{ ...base, time: '12:35' }] });
    expect(r.content).toMatch(/^Already logged/);
    expect(store.money(chat)).toHaveLength(1);
  });
});

describe('exact totals', () => {
  it('filters the report by payee or card and counts the total and each day', async () => {
    const { item, log, report } = setup();
    await log([...statement(item), item('2026-11-03', 99, 'Coffee Corner')]);
    const r = (await report({ payee: 'game store' })).content;
    expect(r).toContain('Matching: 14 transaction(s), total ฿31,950');
    expect(r).toContain('By day: 2 Nov ฿18,300 (8) · 3 Nov ฿13,650 (6)');
    expect(r.split('\n').filter((l) => l.startsWith('#'))).toHaveLength(14);
    expect(r).not.toContain('Coffee Corner');
    expect((await report({ card: 'x9999', list_transactions: false })).content).toContain('Matching: 15 transaction(s), total ฿32,049');
    expect((await report({ payee: 'nobody' })).content).toContain('nothing logged matches');
  });

  it('adds up numbers read from a picture', async () => {
    const { tool } = setup();
    const r = await tool('sum_numbers', { numbers: [3000, 3000, 150, 1500, 3000, '1,000.50'] });
    expect(r.content).toBe('6 number(s), total 11,650.5 = 3 × 3,000 + 1 × 1,500 + 1 × 1,000.5 + 1 × 150');
    expect((await tool('sum_numbers', { numbers: [] })).isError).toBe(true);
  });
});
