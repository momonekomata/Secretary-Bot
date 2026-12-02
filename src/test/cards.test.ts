import { describe, expect, it } from 'vitest';
import { Agent } from '../agent';
import { Briefings } from '../briefings';
import { runCommand } from '../commands';
import { byMethod, cardBalances, findMethod, methodOf, sameCard } from '../money';
import { Store } from '../store';
import { runTool } from '../tools';
import { match, type Route } from '../webapp';
import { apiRoutes } from '../webapi';
import { echoProvider, NOW, testConfig } from './helpers';

/** Made-up cards, shops and amounts only. NOW is 2026-11-07 17:00 in Bangkok. */
const chat = 'telegram:1';

function setup() {
  const store = new Store(null);
  const tool = (name: string, input: unknown) => runTool(name, input, { chatKey: chat, store, cfg: testConfig(), google: null, now: () => NOW });
  const log = (items: Record<string, unknown>[], source = 'chat') =>
    tool('money_log', { source, items: items.map((i) => ({ date: '', time: '', currency: 'THB', account: '', ref: '', note: '', discount: 0, paid_with: '', card: '', ...i })) });
  return { store, tool, log };
}

describe('how it was paid', () => {
  it('reads words and guesses from the account, and tells cards apart by their last digits or issuer', () => {
    expect(findMethod('บัตรเครดิต')).toBe('card');
    expect(findMethod('โอน')).toBe('bank');
    expect(findMethod('TrueMoney')).toBe('wallet');
    expect(findMethod('เงินสด')).toBe('cash');
    expect(findMethod('maybe')).toBeNull();
    const base = { category: 'food', source: 'chat' as const };
    expect(methodOf({ ...base, account: 'KTC Visa x1234' })).toBe('card');
    expect(methodOf({ ...base, account: 'ttb x123-4' })).toBe('bank');
    expect(methodOf({ ...base, source: 'slip' })).toBe('bank');
    expect(methodOf({ ...base, account: 'Starbucks Card' })).toBe('wallet');
    expect(methodOf({ ...base })).toBeNull();
    expect(methodOf({ ...base, account: 'KTC', method: 'cash' })).toBe('cash');
    expect(methodOf({ ...base, category: 'card_payment', account: 'KTC x1234' })).toBeNull();
    expect(sameCard('KTC x1234', 'KTC VISA PLATINUM ****1234')).toBe(true);
    expect(sameCard('KTC', 'KTC x1234')).toBe(true);
    expect(sameCard('KTC x1234', 'KTC x9999')).toBe(false);
    expect(sameCard('UOB x5678', 'KTC x1234')).toBe(false);
  });
});

describe('credit cards', () => {
  it('counts a purchase once: when it happens, not again when the bill is paid; checks the bill against the purchases', async () => {
    const { store, log, tool } = setup();
    await log([
      { date: '2026-10-20', amount: 1000, category: 'shopping', payee: 'Shop A', paid_with: 'card', card: 'KTC x1234' },
      { date: '2026-10-25', amount: 500, category: 'food', payee: 'Cafe B', account: 'KTC Visa x1234' },
    ]);
    // The October bill: 1,500 on the card, paid from the bank. Not spending.
    let r = await log([{ date: '2026-11-02', amount: 1500, category: 'card_payment', payee: 'KTC', account: 'ttb x123-4', card: 'KTC x1234' }]);
    expect(r.content).toContain('Purchases logged on KTC x1234 before this payment: ฿1,500 (2). This payment: ฿1,500. It matches.');
    await log([
      { date: '2026-11-03', amount: 300, category: 'food', payee: 'Noodle shop', paid_with: 'card', card: 'KTC VISA ****1234' },
      { date: '2026-11-04', amount: 2000, category: 'travel', payee: 'Airline', paid_with: 'card', card: 'UOB x5678' },
      { date: '2026-11-05', amount: 120, category: 'food', payee: 'Market', paid_with: 'cash' },
      { date: '2026-11-06', amount: 85, category: 'transport', payee: 'BTS', account: 'ttb x123-4' },
    ]);
    const balances = cardBalances(store.money(chat));
    expect(balances).toEqual([
      { name: 'UOB x5678', spent: 2000, count: 1, since: '2026-11-04', lastPayment: null },
      { name: 'KTC VISA ****1234', spent: 300, count: 1, since: '2026-11-03', lastPayment: { day: '2026-11-02', amount: 1500 } },
    ]);
    const nov = store.money(chat).filter((x) => x.day >= '2026-11-01');
    expect(byMethod(nov).map((m) => [m.method, m.spent, m.cards.length])).toEqual([
      ['card', 2300, 2],
      ['cash', 120, 0],
      ['bank', 85, 0],
    ]);
    // The November report: the 1,500 bill isn't spending; spending shows by how it was paid, and what's on each card.
    r = await tool('money_report', { period: 'this', from: '', to: '', category: '', list_transactions: false });
    expect(r.content).toContain('Spent ฿2,505');
    expect(r.content).toContain('Paid with: 💳 Credit card ฿2,300 (UOB x5678 ฿2,000, KTC VISA ****1234 ฿300) · 💵 Cash ฿120 · 🏦 Bank / QR ฿85');
    expect(r.content).toContain('💳 KTC VISA ****1234: ฿300 on the card since 2026-11-03 (1); last bill paid ฿1,500 on 2026-11-02');
    expect(r.content).toContain('Not counted as spending: 💳 Credit card bill ฿1,500');
    // A bill that doesn't match says why it might not.
    r = await log([{ date: '2026-11-07', amount: 2600, category: 'card_payment', payee: 'UOB', card: 'UOB 5678' }]);
    expect(r.content).toContain('This payment: ฿2,600. The bill is ฿600 more: maybe purchases that weren\'t logged, interest or fees.');
  });

  it('asks how something was paid when it cannot tell, and fixes it with money_edit', async () => {
    const { store, log, tool } = setup();
    const r = await log([{ amount: 350, category: 'fun', payee: 'Cinema' }]);
    const id = store.money(chat)[0].id;
    expect(r.content).toContain(`How #${id} was paid is unknown: ask the user`);
    expect((await log([{ amount: 90, category: 'food', payee: 'Cafe', paid_with: 'cash' }])).content).not.toContain('was paid is unknown');
    expect((await tool('money_edit', { id, category: '', payee: '', note: '', amount: 0, paid_with: 'ข้าวมันไก่', card: '' })).isError).toBe(true);
    await tool('money_edit', { id, category: '', payee: '', note: '', amount: 0, paid_with: '', card: 'KTC x1234' });
    expect(store.money(chat)[0]).toMatchObject({ method: 'card', card: 'KTC x1234' });
    await tool('money_edit', { id, category: '', payee: '', note: '', amount: 0, paid_with: 'cash', card: '' });
    expect(store.money(chat)[0]).toMatchObject({ method: 'cash' });
    expect(store.money(chat)[0].card).toBeUndefined();
  });

  it('works from /budget: set how it was paid, and see what is on the cards', async () => {
    const { store, log } = setup();
    const cfg = testConfig();
    const agent = new Agent(cfg, store, { gemini: echoProvider('ok').provider }, null, () => NOW);
    const ctx = { chatKey: chat, userId: '1', agent, store, cfg, briefings: new Briefings(cfg, store, agent, () => NOW), status: async () => '', now: () => NOW };
    await log([{ amount: 640, category: 'groceries', payee: 'Supermarket' }]);
    const id = store.money(chat)[0].id;
    expect((await runCommand('/budget cards', ctx))!.text).toContain('No credit card purchases');
    expect((await runCommand(`/budget paid ${id} card KTC x1234`, ctx))!.text).toContain('💳 KTC x1234');
    expect((await runCommand('/budget cards', ctx))!.text).toContain('• KTC x1234: ฿640 since 2026-11-07 (1)');
    expect((await runCommand(`/budget paid ${id} somehow`, ctx))!.text).toContain('Usage: /budget paid');
    await runCommand(`/budget paid ${id} cash`, ctx);
    expect(store.money(chat)[0]).toMatchObject({ method: 'cash' });
  });

  it('shows in the app, filters by how it was paid, and can be changed there', async () => {
    const { store, log } = setup();
    await log([
      { amount: 1000, category: 'shopping', payee: 'Shop A', paid_with: 'card', card: 'KTC x1234' },
      { amount: 200, category: 'food', payee: 'Cafe B' },
    ]);
    const routes = apiRoutes({ cfg: { timezone: 'Asia/Bangkok', wanikaniToken: '', weather: { defaultCity: 'Bangkok', aqiAlert: null } }, store, botName: () => 'Runa', now: () => NOW });
    const call = async (method: Route['method'], path: string, body: Record<string, unknown> = {}) => {
      const [p, q = ''] = path.split('?');
      for (const r of routes) {
        const params = r.method === method ? match(r.path, p) : null;
        if (params) {
          try {
            return { status: 200, json: (await r.run({ user: { userId: '1', chatKey: chat }, params, body, query: new URLSearchParams(q) })).json as any };
          } catch (e) {
            return { status: (e as { status: number }).status, json: null };
          }
        }
      }
      throw new Error('no route');
    };
    let d = (await call('GET', '/money')).json;
    expect(d.methods.map((m: { key: string; spent: number }) => [m.key, m.spent])).toEqual([['card', 1000], ['unset', 200]]);
    expect(d.cards).toEqual([expect.objectContaining({ name: 'KTC x1234', spent: 1000, lastPayment: null })]);
    expect((await call('GET', '/money?method=unset')).json.txns.map((x: { payee: string }) => x.payee)).toEqual(['Cafe B']);
    const cafe = d.txns.find((x: { payee: string }) => x.payee === 'Cafe B');
    expect(cafe).toMatchObject({ method: null, card: null });
    expect((await call('PUT', `/money/${cafe.id}`, { method: 'teleport' })).status).toBe(400);
    await call('PUT', `/money/${cafe.id}`, { method: 'card', card: 'UOB x5678' });
    d = (await call('GET', '/money')).json;
    expect(d.txns.find((x: { id: number }) => x.id === cafe.id)).toMatchObject({ method: 'card', card: 'UOB x5678' });
    expect(d.cards.map((c: { name: string }) => c.name)).toEqual(['KTC x1234', 'UOB x5678']);
    await call('PUT', `/money/${cafe.id}`, { category: 'groceries' }); // the category alone still works
    expect(store.money(chat).find((x) => x.id === cafe.id)).toMatchObject({ category: 'groceries', method: 'card' });
  });
});
