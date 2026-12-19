import { describe, expect, it } from 'vitest';
import { Agent } from '../agent';
import { Briefings } from '../briefings';
import { runCommand } from '../commands';
import { cleanLoan, currentDue, loanDueReminders, loanStatus, paymentFor, payoffPlan, revolvingOwed, sameLoan } from '../loans';
import { Store } from '../store';
import { runTool } from '../tools';
import type { Route } from '../webapp';
import { apiRoutes } from '../webapi';
import { echoProvider, NOW, testConfig } from './helpers';

/** Made-up loans and amounts only. NOW is 2026-11-07 17:00 in Bangkok. */
const chat = 'telegram:1';

function setup() {
  const store = new Store(null);
  const tool = (name: string, input: unknown, now = NOW) => runTool(name, input, { chatKey: chat, store, cfg: testConfig(), google: null, now: () => now });
  const pay = (amount: number, extra: Record<string, unknown> = {}) =>
    tool('money_log', {
      source: 'chat',
      items: [{ date: '2026-11-07', time: '18:00', amount, currency: 'THB', category: 'loan', payee: 'Bank', account: '', ref: '', note: '', discount: 0, paid_with: 'bank', card: '', loan: '', interest: 0, ...extra }],
    });
  const setLoan = (input: Record<string, unknown>) =>
    tool('loan_set', { name: '', lender: '', payment: 0, due_day: 0, balance: -1, end: '', remind_days_before: -1, remove: false, ...input }, new Date('2026-11-01T03:00:00Z'));
  return { store, tool, pay, setLoan };
}

describe('loan due dates', () => {
  it('pick this month\'s due date until 10 days after it, and match loan names at their start or end', () => {
    expect(currentDue({ dueDay: 15 }, '2026-11-07')).toBe('2026-11-15');
    expect(currentDue({ dueDay: 15 }, '2026-11-25')).toBe('2026-11-15');
    expect(currentDue({ dueDay: 15 }, '2026-11-26')).toBe('2026-12-15');
    expect(currentDue({ dueDay: 31 }, '2026-02-10')).toBe('2026-02-28');
    expect(currentDue({ dueDay: 5 }, '2026-12-20')).toBe('2027-01-05');
    expect(sameLoan('Car loan', 'car')).toBe(true);
    expect(sameLoan('Car loan', 'KBank car loan')).toBe(true);
    expect(sameLoan('ttb Flash', 'ttb Flash cash')).toBe(true);
    expect(sameLoan('Home loan', 'Car loan')).toBe(false);
    expect(sameLoan('Flash', 'KBank Flashy card')).toBe(false); // never a piece from the middle
    expect(sameLoan('Car loan', 'House')).toBe(false);
    expect(cleanLoan({ name: 'Car', payment: '12,500', dueDay: 15 }, undefined, NOW)).toEqual({ name: 'Car', payment: 12500, dueDay: 15 });
    expect(cleanLoan({ name: 'Car', payment: 12500, dueDay: 0 }, undefined, NOW)).toBeNull();
    expect(cleanLoan({ name: 'Car', payment: 12500, dueDay: 15, end: '2029-13' }, undefined, NOW)).toBeNull();
  });
});

describe('loans', () => {
  it('count instalments as spending, lower what is owed by the principal, and count the payments left', async () => {
    const { store, tool, pay, setLoan } = setup();
    expect((await setLoan({ name: 'Car loan', lender: 'Test Bank', payment: 12500, due_day: 15, balance: 380000 })).content).toContain(
      'Saved. 🏛️ Car loan: ฿12,500 due 15 Nov: due in 14 day(s) · ฿380,000 left (about 31 payment(s), not counting interest)',
    );
    const r = await pay(12500, { loan: 'car', interest: 2000 });
    expect(r.content).toMatch(/Logged #\d+ 11-07 ฿12,500 🏛️ Bank → car \(interest ฿2,000\) 🏦/);
    expect(r.content).toContain('Car loan: ฿12,500 due 15 Nov: paid ฿12,500 ✅ · ฿369,500 left (about 30 payment(s), not counting interest). Of this payment, ฿2,000 was interest.');
    expect(r.content).toContain('Spent ฿12,500'); // an instalment is spending
    const loan = store.budget(chat).loans![0];
    expect(loanStatus(store.money(chat), loan, '2026-11-07', store.budget(chat))).toMatchObject({ due: '2026-11-15', paid: 12500, owed: 369500, interestPaid: 2000, done: false });
    // With the last month: payments left counted to it.
    await setLoan({ name: 'car loan', end: '2027-01' });
    expect(store.budget(chat).loans![0]).toMatchObject({ name: 'Car loan', payment: 12500, balance: 380000, end: '2027-01' }); // the rest kept
    expect(loanStatus(store.money(chat), store.budget(chat).loans![0], '2026-11-07', store.budget(chat))).toMatchObject({ left: 2, leftEstimated: false });
    // A payment that doesn't say which loan: asked.
    expect((await pay(500)).content).toContain('Which loan #');
    // Without saved loans, Runa offers to save one.
    const other = setup();
    expect((await other.pay(9000, { loan: 'Phone' })).content).toContain('"Phone" isn\'t a saved loan');
    expect((await other.pay(9100)).content).toContain('offer to save this loan with loan_set');
    expect((await setLoan({ name: 'Car loan', remove: true })).content).toContain('Forgot the Car loan loan');
    expect(store.budget(chat).loans).toBeUndefined();
    expect((await tool('loan_set', { name: 'Boat', lender: '', payment: 0, due_day: 0, balance: -1, end: '', remind_days_before: -1, remove: false })).isError).toBe(true);
  });

  it('remind before each due date until a payment is logged, then warn when overdue', async () => {
    const { store, pay, setLoan } = setup();
    await setLoan({ name: 'Car loan', payment: 12500, due_day: 10 });
    await setLoan({ name: 'House', payment: 18000, due_day: 1, remind_days_before: 5 });
    expect(loanDueReminders(store, chat, NOW, 'Asia/Bangkok')).toEqual([
      '🏛️ The Car loan instalment of ฿12,500 is due in 3 day(s), on 10 Nov. Send me the slip or tell me when you\'ve paid it.',
      '⚠️ The House instalment of ฿18,000 was due on 1 Nov: no payment logged yet. Send me the slip or tell me when you\'ve paid it.',
    ]);
    await pay(12500, { loan: 'Car loan' });
    await pay(18000, { loan: 'house' });
    expect(loanDueReminders(store, chat, NOW, 'Asia/Bangkok')).toEqual([]);
    // Next month starts over: the car loan due on 10 Dec, the house overdue since 1 Dec.
    expect(loanDueReminders(store, chat, new Date('2026-12-07T10:00:00Z'), 'Asia/Bangkok').map((r) => r.split(' ')[0])).toEqual(['🏛️', '⚠️']);
    expect(loanDueReminders(store, chat, new Date('2026-11-27T10:00:00Z'), 'Asia/Bangkok')).toEqual([
      '🏛️ The House instalment of ฿18,000 is due in 4 day(s), on 1 Dec. Send me the slip or tell me when you\'ve paid it.',
    ]);
  });

  it('work from /budget, in the evening check, and in the app', async () => {
    const { store, pay } = setup();
    const cfg = testConfig();
    const agent = new Agent(cfg, store, { gemini: echoProvider('ok').provider }, null, () => NOW);
    const briefings = new Briefings(cfg, store, agent, () => NOW);
    const ctx = { chatKey: chat, userId: '1', agent, store, cfg, briefings, status: async () => '', now: () => new Date('2026-11-01T03:00:00Z') };
    expect((await runCommand('/budget loans', ctx))!.text).toContain('No loans saved');
    expect((await runCommand('/budget loan Car loan 12,500 due 9 owed 50000 until 2027-02 remind 2', ctx))!.text).toContain('✅ 🏛️ Car loan: ฿12,500 due 9 Nov');
    expect(store.budget(chat).loans![0]).toMatchObject({ name: 'Car loan', payment: 12500, dueDay: 9, balance: 50000, end: '2027-02', remindDays: 2 });
    expect((await runCommand('/budget loan Car loan lots', ctx))!.text).toContain('Usage: /budget loan');
    expect(await briefings.moneyCheck(chat, false)).toContain('🏛️ The Car loan instalment of ฿12,500 is due in 2 day(s), on 9 Nov.');
    await pay(12500, { loan: 'Car loan' });
    expect(await briefings.moneyCheck(chat, false)).toBeNull();
    expect((await runCommand('/budget loans', ctx))!.text).toContain('• Car loan: ฿12,500 due 9 Nov: paid ฿12,500 ✅ · ฿37,500 left (3 payment(s) to go)');

    const routes = apiRoutes({ cfg: { timezone: 'Asia/Bangkok', wanikaniToken: '', weather: { defaultCity: 'Bangkok', aqiAlert: null } }, store, botName: () => 'Runa', now: () => NOW });
    const run = (method: Route['method'], path: string, body: Record<string, unknown> = {}, params: Record<string, string> = {}) =>
      routes.find((r) => r.method === method && r.path === path)!.run({ user: { userId: '1', chatKey: chat }, params, body, query: new URLSearchParams() });
    let d = (await run('GET', '/money')).json as { loans: Record<string, unknown>[]; loanNames: string[]; txns: { id: number; loan: string | null }[] };
    expect(d.loans).toEqual([{ name: 'Car loan', lender: null, payment: 12500, dueDay: 9, end: '2027-02', remindDays: 2, rate: null, revolving: false, due: '2026-11-09', paid: 12500, owed: 37500, left: 3, leftEstimated: false, done: false, plan: null }]);
    await expect(async () => run('PUT', '/loans', { name: 'Phone', payment: 900 })).rejects.toThrow('due day 1-31');
    await run('PUT', '/loans', { name: 'Phone', payment: 900, dueDay: 20, end: '' });
    d = (await run('GET', '/money')).json as typeof d;
    expect(d.loanNames).toEqual(['Car loan', 'Phone']);
    await run('PUT', '/money/:id', { loan: 'Phone' }, { id: String(d.txns[0].id) });
    expect(store.money(chat)[0].loan).toBe('Phone');
    await run('PUT', '/loans', { name: 'phone', payment: null });
    expect(store.budget(chat).loans!.map((l) => l.name)).toEqual(['Car loan']);
  });
});

describe('a revolving credit line (cash card) with its interest rate', () => {
  it('projects when it is paid off, and says when a payment does not cover the interest', () => {
    // 50,000 at 25% a year, 3,000 a month: n = -ln(1 - r*B/P) / ln(1 + r) = 20.7, so 21 payments.
    const p = payoffPlan(50_000, 25, 3_000, '2026-11-05', 5);
    expect(p.months).toBe(21);
    expect(p.lastDue).toBe('2028-07-05');
    expect(p.interest).toBeGreaterThan(11_500);
    expect(p.interest).toBeLessThan(12_500);
    expect(p.monthInterest).toBeCloseTo(1041.67, 2);
    expect(payoffPlan(50_000, 25, 1_000, '2026-11-05', 5).months).toBeNull();
    // 12 payments of paymentFor pay it off in 12.
    expect(payoffPlan(50_000, 25, paymentFor(50_000, 25, 12), '2026-11-05', 5).months).toBe(12);
  });

  it('builds up interest by the day, each payment paying the interest first', () => {
    // 36.5% a year is 0.1% a day. 10 days on 10,000 = 100 interest; 2,000 pays it and 1,900 of principal; 10 days on 8,100 = 81.
    const pays = [{ id: 1, ts: '2026-10-11T05:00:00Z', day: '2026-10-11', amount: 2000, category: 'loan', payee: 'Bank', loan: 'Cash card' }] as never;
    expect(revolvingOwed(10_000, '2026-10-01T00:00:00Z', 36.5, pays, '2026-10-21')).toEqual({ owed: 8181, interestPaid: 100 });
  });

  it('is saved with loan_set and answered with loan_plan', async () => {
    const { store, tool, setLoan, pay } = setup();
    const saved = (await setLoan({ name: 'Cash card', lender: 'Example Bank', payment: 3000, due_day: 5, balance: 50000, rate: 25, revolving: 'yes' })).content;
    expect(saved).toContain('at 25% a year');
    expect(saved).toMatch(/at ฿3,000 a month: paid off around \w{3} 2028 \(\d+ payment\(s\), about ฿[\d,]+ interest\)/);
    expect(store.budget(chat).loans?.[0]).toMatchObject({ name: 'Cash card', rate: 25, revolving: true, balance: 50000 });
    await pay(3000, { loan: 'Cash card' });
    const plan = (await tool('loan_plan', { name: 'cash card', payment: 5000 })).content;
    expect(plan).toContain('owed now (with the interest built up since the last payment), at 25% a year');
    expect(plan).toMatch(/Paying ฿5,000 a month instead: .*paid off around/);
    expect(plan).toMatch(/payment\(s\) sooner and ฿[\d,]+ less interest/);
    expect(plan).toContain('To pay it off in 12 months: about ฿');
    expect((await tool('loan_plan', { name: 'cash card', payment: 900 })).content).toContain("doesn't cover the interest");
    expect((await tool('loan_plan', { name: 'nope', payment: 0 })).content).toContain('No saved loan');
  });
});
