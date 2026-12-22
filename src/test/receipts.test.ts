import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { fileToInput, pdfLocked, UserFacingError } from '../documents';
import { Receipts } from '../receipts';
import { Store } from '../store';
import { runTool, type ToolContext } from '../tools';
import { apiRoutes } from '../webapi';
import { moreRoutes } from '../webapi-more';
import type { Route } from '../webapp';
import { NOW, testConfig } from './helpers';

/** Made-up shops, cards, slips and statements only. NOW is 2026-11-07 17:00 in Bangkok. */
const chat = 'telegram:1';
const slipA = { mediaType: 'image/jpeg' as const, data: Buffer.from('made-up slip A').toString('base64') };
const slipB = { mediaType: 'image/jpeg' as const, data: Buffer.from('made-up slip B').toString('base64') };
const pdf = (body: string) => Buffer.from(`%PDF-1.7\n${body}\n%%EOF`);

const item = (o: Record<string, unknown>) => ({
  date: '2026-11-05', time: '', amount: 100, currency: 'THB', category: 'shopping', payee: 'Shop', account: '', ref: '', note: '', discount: 0,
  paid_with: '', card: '', loan: '', interest: 0, from_file: 0, ...o,
});

function setup(dir: string | null = null) {
  const store = new Store(dir);
  const tool = (name: string, input: unknown, extra: Partial<ToolContext> = {}) =>
    runTool(name, input, { chatKey: chat, store, cfg: testConfig(), google: null, now: () => NOW, ...extra });
  return { store, tool };
}

let dirs: string[] = [];
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs = [];
});
const tempDir = () => {
  const d = mkdtempSync(join(tmpdir(), 'receipts-'));
  dirs.push(d);
  return d;
};

describe('kept slips and statements', () => {
  it('keeps each file once, for its own chat only', () => {
    const dir = tempDir();
    const r = new Receipts(dir);
    const id = r.add(chat, { mediaType: 'image/jpeg', data: Buffer.from('x') });
    expect(r.add(chat, { mediaType: 'image/jpeg', data: Buffer.from('x') })).toBe(id);
    expect(r.get(chat, id)?.data.toString()).toBe('x');
    expect(r.get('telegram:2', id)).toBeNull();
    expect(r.get(chat, '../store.json')).toBeNull();
    r.remove(id);
    expect(r.get(chat, id)).toBeNull();
    expect(readdirSync(dir)).toEqual([]);
  });

  it('keeps the slip each item was read from, and lets it go with its last transaction', async () => {
    const dir = tempDir();
    const { store, tool } = setup(dir);
    const r = await tool(
      'money_log',
      { source: 'slip', items: [item({ payee: 'Noodle Shop', time: '12:00', from_file: 1 }), item({ payee: 'Book Shop', amount: 250, time: '13:00', from_file: 2 })] },
      { turnImages: [slipA, slipB] },
    );
    expect(r.content).toMatch(/Logged #\d+ 11-05 ฿100 .*Noodle Shop.* 📎/);
    const [a, b] = store.money(chat);
    expect(a.doc).toBeTruthy();
    expect(b.doc).toBeTruthy();
    expect(a.doc).not.toBe(b.doc);
    expect(readdirSync(join(dir, 'receipts'))).toHaveLength(4); // a file and its note each
    // One slip with no number given: it's the one.
    await tool('money_log', { source: 'slip', items: [item({ payee: 'Cafe', amount: 60, time: '15:00' })] }, { turnImages: [slipA] });
    expect(store.money(chat)[2].doc).toBe(a.doc);
    // Told in chat with a food photo: no slip is kept.
    await tool('money_log', { source: 'chat', items: [item({ payee: 'Lunch', amount: 80, time: '16:00' })] }, { turnImages: [slipB] });
    expect(store.money(chat)[3].doc).toBeUndefined();

    // The app shows it, and only for that transaction.
    const routes = apiRoutes({ cfg: { timezone: 'Asia/Bangkok', wanikaniToken: '', weather: { defaultCity: 'Bangkok', aqiAlert: null } }, store, botName: () => 'Runa', now: () => NOW });
    const run = (method: Route['method'], path: string, params: Record<string, string> = {}) =>
      routes.find((x) => x.method === method && x.path === path)!.run({ user: { userId: '1', chatKey: chat }, params, body: {}, query: new URLSearchParams() });
    const money = (await run('GET', '/money')).json as { txns: { id: number; doc: boolean }[] };
    expect(money.txns.filter((x) => x.doc).map((x) => x.id).sort()).toEqual([a.id, b.id, store.money(chat)[2].id].sort());
    const file = (await run('GET', '/money/:id/doc', { id: String(a.id) })).file!;
    expect(file).toEqual({ data: Buffer.from('made-up slip A'), type: 'image/jpeg' });
    await expect(async () => run('GET', '/money/:id/doc', { id: String(store.money(chat)[3].id) })).rejects.toThrow('No slip kept');

    // Slip A is still used by the cafe entry; deleting both lets it go.
    await tool('money_remove', { id: a.id });
    expect(store.receipts.get(chat, a.doc!)).not.toBeNull();
    const cafe = store.money(chat).find((x) => x.payee === 'Cafe')!;
    await tool('money_remove', { id: cafe.id });
    // Kept while the deletion can still be undone (a day), then let go.
    expect(store.receipts.get(chat, a.doc!)).not.toBeNull();
    store.trashItem(chat, 'memory', 'later', {}, undefined, new Date(Date.now() + 25 * 3_600_000));
    expect(store.receipts.get(chat, a.doc!)).toBeNull();
  });

  it('lets Runa look at a kept file again', async () => {
    const { store, tool } = setup();
    await tool('money_log', { source: 'slip', items: [item({ time: '10:00', from_file: 1 })] }, { turnDocuments: [{ name: 'statement.pdf', mediaType: 'application/pdf', data: pdf('rows').toString('base64') }] });
    const id = store.money(chat)[0].id;
    const asked: string[] = [];
    const r = await tool('money_doc_read', { id, question: 'List every row' }, { readKept: async (f, ask) => (asked.push(`${f.mediaType} ${f.name} ${ask}`), '05/11 Shop 100.00') });
    expect(asked).toEqual(['application/pdf statement.pdf List every row']);
    expect(r.content).toContain(`Logged from this file: #${id}.`);
    expect(r.content).toContain('05/11 Shop 100.00');
    await tool('money_log', { source: 'chat', items: [item({ payee: 'Other', amount: 5, time: '11:00' })] });
    expect((await tool('money_doc_read', { id: store.money(chat)[1].id, question: '' })).content).toContain('has no kept slip');
  });
});

describe('card statements', () => {
  it('match purchases already logged (a day either side, same shop or card) and fill in the card', async () => {
    const { store, tool } = setup();
    // Logged earlier from a card alert, without the card.
    await tool('money_log', { source: 'chat', items: [item({ payee: 'GAME STORE PTE.LTD.', amount: 3000, time: '21:40' })] });
    await tool('money_log', { source: 'chat', items: [item({ payee: 'Shoe Shop', amount: 900, date: '2026-11-03', time: '10:00', paid_with: 'card', card: 'Test Bank x9999' })] });
    const r = await tool('money_log', {
      source: 'slip',
      items: [
        item({ payee: 'Game Store', amount: 3000, date: '2026-11-06', paid_with: 'card', card: 'Test Bank x9999' }), // posted the next day
        item({ payee: 'GAME STORE', amount: 3000, date: '2026-11-05', paid_with: 'card', card: 'Test Bank x9999' }), // a second top-up
        item({ payee: 'SHOE SHOP CO LTD', amount: 900, date: '2026-11-03', paid_with: 'card', card: 'Test Bank x9999' }),
        item({ payee: 'Tea House', amount: 900, date: '2026-11-03', paid_with: 'card', card: 'Other Bank x1111' }), // another shop, another card
      ],
    });
    expect(r.content.match(/^Already logged/gm)).toHaveLength(2);
    expect(r.content.match(/^Logged/gm)).toHaveLength(2);
    expect(store.money(chat).filter((x) => x.amount === 3000)).toHaveLength(2);
    expect(store.money(chat).find((x) => x.payee === 'GAME STORE PTE.LTD.')).toMatchObject({ card: 'Test Bank x9999', method: 'card', day: '2026-11-05' });
  });
});

describe('PDFs', () => {
  it('turns away password-protected PDFs with a way round it, in chat and in the app', async () => {
    const locked = pdf('trailer << /Size 9 /Root 1 0 R /Encrypt 8 0 R >>');
    expect(pdfLocked(locked)).toBe(true);
    expect(pdfLocked(pdf('trailer << /Size 9 /Root 1 0 R >>'))).toBe(false);
    expect(() => fileToInput('statement.pdf', 'application/pdf', locked)).toThrow(UserFacingError);
    expect(() => fileToInput('statement.pdf', 'application/pdf', locked)).toThrow('protected with a password');
    expect(fileToInput('bill.pdf', 'application/pdf', pdf('ok')).documents).toHaveLength(1);

    const store = new Store(null);
    const chats: unknown[][] = [];
    const routes = moreRoutes({
      cfg: { timezone: 'Asia/Bangkok', defaultModel: 'x', defaultEffort: 'medium', schedule: {} as never, news: { defaultTopics: [] } as never, anthropicKey: '', geminiKey: '', botName: 'Runa' },
      store,
      botName: () => 'Runa',
      agent: { spentToday: () => 0, limits: () => ({}) as never },
      chat: async (...args) => (chats.push(args), { text: 'Logged!', pictures: [] }),
    });
    const send = (body: Record<string, unknown>) =>
      routes.find((r) => r.method === 'POST' && r.path === '/chat/photo')!.run({ user: { userId: '1', chatKey: chat }, params: {}, body, query: new URLSearchParams() });
    await expect(async () => send({ text: '', documents: [{ name: 'statement.pdf', data: locked.toString('base64') }] })).rejects.toThrow('protected with a password');
    await expect(async () => send({ text: '', documents: [{ name: 'x.pdf', data: Buffer.from('not a pdf').toString('base64') }] })).rejects.toThrow('Only PDF');
    await send({ text: 'my statement', documents: [{ name: 'Nov <b>.pdf', data: pdf('ok').toString('base64') }] });
    expect(chats[0][4]).toEqual([{ name: 'Nov b.pdf', mediaType: 'application/pdf', data: pdf('ok').toString('base64') }]);
  });
});
