import { describe, expect, it } from 'vitest';
import { sameAccount } from '../accounts';
import { Agent } from '../agent';
import { Briefings } from '../briefings';
import { runCommand } from '../commands';
import { Store } from '../store';
import { runTool } from '../tools';
import type { Route } from '../webapp';
import { apiRoutes } from '../webapi';
import { echoProvider, NOW, testConfig } from './helpers';

/** Made-up accounts and amounts only. NOW is 2026-11-07 17:00 in Bangkok. */
const chat = 'telegram:1';

function setup() {
  const store = new Store(null);
  const tool = (name: string, input: unknown, now = NOW) => runTool(name, input, { chatKey: chat, store, cfg: testConfig(), google: null, now: () => now });
  const log = (o: Record<string, unknown>) =>
    tool('money_log', {
      source: 'chat',
      items: [{ date: '2026-11-07', time: '18:00', amount: 100, currency: 'THB', category: 'food', payee: 'Shop', account: '', ref: '', note: '', discount: 0, paid_with: '', card: '', loan: '', interest: 0, from_file: 0, to_account: '', balance_after: -1, ...o }],
    });
  const set = (name: string, balance: number, remove = false) => tool('account_set', { name, balance, remove });
  const balances = () => Object.fromEntries((store.budget(chat).accounts ?? []).map((a) => [a.name, a]));
  return { store, tool, log, set, balances };
}

describe('matching accounts', () => {
  it('by the visible digits, else by the bank or wallet name', () => {
    expect(sameAccount('ttb x1234', 'XXX-X-X1234-X')).toBe(true);
    expect(sameAccount('ttb x1234', 'ttb x5678')).toBe(false);
    expect(sameAccount('KBank savings', 'Kbank')).toBe(true);
    expect(sameAccount('KBank savings', 'SCB')).toBe(false);
    expect(sameAccount('TrueMoney', 'TrueMoney Wallet')).toBe(true);
    expect(sameAccount('Cash', 'cash')).toBe(true);
    expect(sameAccount('Cash', 'ttb')).toBe(false);
  });
});

describe('account balances', () => {
  it('move with each transaction logged from or into an account after its balance was given', async () => {
    const { tool, log, set } = setup();
    expect((await set('ttb x1234', 50000)).content).toContain('Saved. 🏦 ttb x1234: ฿50,000 (as of 7 Nov)');
    await set('KBank x5678', 5000);
    await set('Cash', 1000);
    const r = await log({ amount: 300, account: 'ttb xxx-x-x1234-x', paid_with: 'bank' });
    expect(r.content).toContain('🏦 ttb x1234: ฿49,700 (฿50,000 on 7 Nov, then 1 logged transaction(s))');
    await log({ amount: 1000, account: 'KTC x9999', paid_with: 'card', card: 'KTC x9999', time: '18:10' }); // a card: no bank account moves
    await log({ amount: 30000, category: 'salary', payee: 'Employer', account: 'ttb x1234', time: '18:20' });
    await log({ amount: 10000, category: 'own', payee: 'Me', account: 'ttb x1234', to_account: 'KBank x5678', time: '18:30' });
    await log({ amount: 2000, category: 'card_payment', payee: 'KTC', account: 'ttb x1234', card: 'KTC x9999', time: '18:40' });
    await log({ amount: 60, paid_with: 'cash', time: '18:50' });
    await log({ amount: 500, account: 'ttb x1234', date: '2026-11-01' }); // before the balance was given
    const report = (await tool('money_report', { period: 'this', from: '', to: '', category: '', payee: '', card: '', list_transactions: false })).content;
    expect(report).toContain('🏦 In your accounts: ฿83,640 · ttb x1234 ฿67,700 · KBank x5678 ฿15,000 · Cash ฿940');
  });

  it('take the balance a slip shows, and tell how far the log was off when given again', async () => {
    const { log, set, balances } = setup();
    await set('ttb x1234', 50000);
    await log({ amount: 200, account: 'ttb x1234', balance_after: 48000, date: '2026-11-08', time: '10:00' });
    expect(balances()['ttb x1234']).toMatchObject({ balance: 48000, balanceAt: '2026-11-08T03:00:00.000Z' });
    await log({ amount: 100, account: 'ttb x1234', date: '2026-11-08', time: '12:00' });
    const r = (await set('ttb x1234', 47500)).content;
    expect(r).toContain("That's ฿400 less than I worked out from the log (฿47,900)");
    // A slip from an account that isn't tracked: Runa offers.
    expect((await log({ amount: 50, account: 'SCB x4321', balance_after: 9000, time: '19:00' })).content).toContain('offer to keep track of this account');
    expect((await set('ttb x1234', -1, true)).content).toContain('Stopped tracking ttb x1234');
    expect(balances()['ttb x1234']).toBeUndefined();
  });

  it('work from /budget and in the app', async () => {
    const { store, log } = setup();
    const cfg = testConfig();
    const agent = new Agent(cfg, store, { gemini: echoProvider('ok').provider }, null, () => NOW);
    const ctx = { chatKey: chat, userId: '1', agent, store, cfg, briefings: new Briefings(cfg, store, agent, () => NOW), status: async () => '', now: () => NOW };
    expect((await runCommand('/budget accounts', ctx))!.text).toContain('No accounts tracked yet');
    expect((await runCommand('/budget account ttb x1234 52,300', ctx))!.text).toContain('✅ 🏦 ttb x1234: ฿52,300 (as of 7 Nov)');
    expect((await runCommand('/budget account ttb x1234 lots', ctx))!.text).toContain('Usage: /budget account');
    await log({ amount: 300, account: 'ttb x1234' });
    expect((await runCommand('/budget accounts', ctx))!.text).toContain('• ttb x1234: ฿52,000 (฿52,300 on 7 Nov, then 1 logged transaction(s))');

    const evening = new Date('2026-11-07T12:00:00Z'); // 19:00, after the 18:00 payment
    const routes = apiRoutes({ cfg: { timezone: 'Asia/Bangkok', wanikaniToken: '', weather: { defaultCity: 'Bangkok', aqiAlert: null } }, store, botName: () => 'Runa', now: () => evening });
    const run = (method: Route['method'], path: string, body: Record<string, unknown> = {}) =>
      routes.find((r) => r.method === method && r.path === path)!.run({ user: { userId: '1', chatKey: chat }, params: {}, body, query: new URLSearchParams() });
    const money = async () => ((await run('GET', '/money')).json as { accounts: Record<string, unknown>[] }).accounts;
    expect(await money()).toEqual([{ name: 'ttb x1234', balance: 52000, told: 52300, toldAt: NOW.toISOString(), moves: 1 }]);
    await expect(async () => run('PUT', '/accounts', { name: 'Cash', balance: '' })).rejects.toThrow('Give the balance');
    expect((await run('PUT', '/accounts', { name: 'ttb x1234', balance: '51,000' })).json).toMatchObject({ note: expect.stringContaining('฿1,000 less') });
    await run('PUT', '/accounts', { name: 'Cash', balance: 800 });
    expect((await money()).map((a) => [a.name, a.balance])).toEqual([['ttb x1234', 51000], ['Cash', 800]]);
    await run('PUT', '/accounts', { name: 'cash', balance: null });
    expect((await money()).map((a) => a.name)).toEqual(['ttb x1234']);
  });
});
