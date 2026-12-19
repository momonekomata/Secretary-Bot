import { describe, expect, it } from 'vitest';
import { Agent } from '../agent';
import { Briefings } from '../briefings';
import { runCommand } from '../commands';
import { findSubscriptions, monthEndSummary, monthSummary, newSubscriptionNotes, subscriptionReminders, subscriptionsText } from '../insights';
import { budgetAlerts, cardBalances, cardDueReminders, cardEntries, cardInfos, report } from '../money';
import { loanDueReminders, loanStatus, loanStatuses } from '../loans';
import { Store } from '../store';
import { runTool } from '../tools';
import { Fx } from '../fx';
import { echoProvider, NOW, testConfig } from './helpers';

/** Made-up cards, shops and amounts only. NOW is 2026-11-07 17:00 in Bangkok. */
const chat = 'telegram:1';
const TZ = 'Asia/Bangkok';
const at = (day: string, hour = 12) => new Date(`${day}T${String(hour - 7).padStart(2, '0')}:00:00Z`);

function setup() {
  const store = new Store(null);
  const tool = (name: string, input: unknown, now = NOW) => runTool(name, input, { chatKey: chat, store, cfg: testConfig(), google: null, now: () => now });
  const log = (o: Record<string, unknown>) =>
    tool('money_log', {
      source: 'chat',
      items: [{ date: '2026-11-07', time: '12:00', amount: 100, currency: 'THB', category: 'food', payee: 'Shop', account: '', ref: '', note: '', discount: 0, paid_with: '', card: '', loan: '', interest: 0, from_file: 0, to_account: '', balance_after: -1, ...o }],
    });
  const cfg = testConfig();
  const agent = new Agent(cfg, store, { gemini: echoProvider('ok').provider }, null, () => NOW);
  const command = async (text: string, now = NOW) =>
    (await runCommand(text, { chatKey: chat, userId: '1', agent, store, cfg, briefings: new Briefings(cfg, store, agent, () => now), status: async () => '', now: () => now }))?.text ?? '';
  return { store, tool, log, command };
}

const row = (date: string, amount: number, payee: string, credit = false) => ({ date, amount, payee, credit });

describe('checking a statement against the log', () => {
  it('finds card rows never logged and logged ones not on it, and keeps what the bank asks for', async () => {
    const { store, tool, log } = setup();
    const card = { paid_with: 'card', card: 'Visa x1111', time: '' };
    await log({ ...card, date: '2026-10-10', amount: 1000, category: 'fun', payee: 'GAME STORE' });
    await log({ ...card, date: '2026-10-12', amount: 500, payee: 'Cafe' });
    await log({ ...card, date: '2026-10-14', amount: 200, category: 'education', payee: 'Book shop' });
    const rows = [row('2026-10-11', 1000, 'GAME STORE'), row('2026-10-12', 500, 'CAFE'), row('2026-10-12', 500, 'CAFE'), row('2026-10-20', 300, 'TAXI'), row('2026-10-21', 100, 'CAFE REFUND', true)];
    const r = (await tool('statement_check', { kind: 'card', name: 'Visa x1111', from: '2026-09-26', to: '2026-10-25', rows, total: 2200, due_date: '2026-11-10', minimum: 220, closing_balance: -1 })).content;
    expect(r).toContain('5 row(s), net ฿2,200');
    expect(r).toContain('NOT LOGGED (3, net ฿700)');
    expect(r).toContain('- 2026-10-12 ฿500 CAFE');
    expect(r).toContain('- 2026-10-20 ฿300 TAXI');
    expect(r).toContain('- 2026-10-21 +฿100 CAFE REFUND');
    expect(r).toMatch(/LOGGED BUT NOT ON THE STATEMENT \(1\): #\d+ 2026-10-14 ฿200 Book shop/);
    expect(r).toContain('Its statement day (25) and due day (10) are set from it');
    expect(r).not.toContain('to pay, ฿'); // the total agrees with the rows
    expect(store.budget(chat).cards).toEqual([{ name: 'Visa x1111', statementDay: 25, dueDay: 10, statement: { closed: '2026-10-25', total: 2200, due: '2026-11-10', minimum: 220 } }]);

    // The reminder asks for what the bank asks for, and counts part payments.
    expect(cardDueReminders(store, chat, NOW, TZ)[0]).toContain('The statement to 25 Oct asks for ฿2,200 (minimum ฿220).');
    await log({ date: '2026-11-07', amount: 1000, category: 'card_payment', payee: 'Visa bill', card: 'Visa x1111', account: 'ttb x1234' });
    expect(cardDueReminders(store, chat, NOW, TZ)[0]).toContain('฿1,000 paid so far, ฿1,200 left');
    expect(report(store, chat, NOW, TZ)).toContain('฿2,200 on the bank\'s statement (logged ฿1,700, 3), due 10 Nov: paid ฿1,000, ฿1,200 still to pay');
    const paid = (await log({ date: '2026-11-07', time: '13:00', amount: 1200, category: 'card_payment', payee: 'Visa bill', card: 'Visa x1111', account: 'ttb x1234' })).content;
    expect(paid).toContain("The bank's statement asked for ฿2,200: It pays the statement in full.");
    expect(cardDueReminders(store, chat, NOW, TZ)).toEqual([]);

    // A total that doesn't match its rows is pointed out.
    const off = (await tool('statement_check', { kind: 'card', name: 'Visa x1111', from: '2026-09-26', to: '2026-10-25', rows, total: 5000, due_date: '2026-11-10', minimum: 0, closing_balance: -1 })).content;
    expect(off).toContain('The statement says ฿5,000 to pay, ฿2,800 more than its rows add up to');
  });

  it('sets a tracked bank account from the closing balance', async () => {
    const { store, tool, log } = setup();
    await tool('account_set', { name: 'ttb x1234', balance: 10000, remove: false }, at('2026-10-01', 9));
    await log({ date: '2026-10-05', amount: 500, account: 'ttb x1234', paid_with: 'bank' });
    const rows = [row('2026-10-05', 500, 'SHOP'), row('2026-10-10', 2000, 'SALARY', true)];
    const r = (await tool('statement_check', { kind: 'account', name: 'TTB x1234', from: '2026-10-01', to: '2026-10-31', rows, total: -1, due_date: '', minimum: 0, closing_balance: 11500 })).content;
    expect(r).toContain('2 row(s), net −฿1,500; logged 1 matching entr(y/ies), net ฿500.');
    expect(r).toContain('NOT LOGGED (1, net −฿2,000):\n- 2026-10-10 +฿2,000 SALARY');
    expect(r).toContain("ttb x1234 set to the statement's closing balance ฿11,500 as of 2026-10-31. That's ฿2,000 more than I worked out from the log (฿9,500)");
    expect(store.budget(chat).accounts?.[0]).toMatchObject({ balance: 11500, balanceAt: '2026-10-31T16:59:59.000Z' });
    // An account that isn't tracked: only an offer.
    expect((await tool('statement_check', { kind: 'account', name: 'SCB x9999', from: '2026-10-01', to: '2026-10-31', rows, total: -1, due_date: '', minimum: 0, closing_balance: 100 })).content).toContain("SCB x9999 isn't tracked yet");
  });
});

describe('limits at some shops', () => {
  it('count any of the names, warn once at 80%, and show in reports and the app', async () => {
    const { store, log, command } = setup();
    expect(await command('/budget payee GameCo, GAMEPAY 3000')).toContain('Limit set: ฿3,000 a month at GameCo, GAMEPAY. This month so far: ฿0.');
    await log({ date: '2026-11-03', amount: 1500, category: 'fun', payee: 'GAMEPAY CO.,LTD.' });
    await log({ date: '2026-10-04', amount: 9000, category: 'fun', payee: 'GameCo' }); // last month
    // The warning comes with the reply to the purchase that crossed 80%, and only once.
    expect((await log({ date: '2026-11-04', amount: 1000, category: 'fun', payee: 'GameCo' })).content).toContain("⚠️ You've used 83% of your GameCo limit: ฿2,500 of ฿3,000.");
    expect(budgetAlerts(store, chat, NOW, TZ)).toEqual([]);
    expect(report(store, chat, NOW, TZ)).toContain('🎯 GameCo (GameCo, GAMEPAY) ฿2,500 / ฿3,000 (83%)');
    expect(await command('/budget payees')).toContain('🎯 GameCo (GameCo, GAMEPAY) ฿2,500 / ฿3,000 (83%)');
    expect((await log({ date: '2026-11-05', amount: 600, category: 'fun', payee: 'GameCo' })).content).toContain("🚨 You've gone over your GameCo limit: ฿3,100 of ฿3,000.");
    expect(await command('/budget payee gameco off')).toContain('Removed the GameCo limit.');
    expect(store.budget(chat).payees).toBeUndefined();
  });

  it('can be set by the AI', async () => {
    const { store, tool } = setup();
    expect((await tool('payee_limit_set', { name: 'Game top-ups', words: ['GameCo', 'GAMEPAY'], amount: 2000 })).content).toContain('Saved: Game top-ups (GameCo, GAMEPAY) limited to 2000 THB a month.');
    expect(store.budget(chat).payees).toEqual([{ name: 'Game top-ups', words: ['GameCo', 'GAMEPAY'], limit: 2000 }]);
    expect((await tool('payee_limit_set', { name: 'Game top-ups', words: [], amount: 0 })).content).toContain('Removed');
  });
});

describe('repeating charges', () => {
  it('finds monthly and yearly ones, and leaves out shops visited often', async () => {
    const { store, log, command } = setup();
    for (const d of ['2026-08-03', '2026-09-03', '2026-10-03', '2026-11-03']) await log({ date: d, amount: 419, category: 'subscriptions', payee: 'StreamFlix' });
    for (const d of ['2025-06-10', '2026-06-10']) await log({ date: d, amount: 1200, category: 'subscriptions', payee: 'Cloud Storage Co' });
    for (const d of ['2026-06-05', '2026-07-05', '2026-08-05']) await log({ date: d, amount: 900, category: 'health', payee: 'Old Gym' });
    for (const d of ['2026-09-01', '2026-09-08', '2026-09-15', '2026-10-01', '2026-10-08', '2026-11-01']) await log({ date: d, amount: 350, category: 'groceries', payee: 'Fresh Mart' });
    await log({ date: '2026-10-20', amount: 80, payee: 'StreamFlix' }); // a one-off at the same payee
    const subs = findSubscriptions(store.money(chat), '2026-11-07');
    expect(subs.map((s) => [s.payee, s.cadence, s.count, s.next, s.stopped])).toEqual([
      ['StreamFlix', 'monthly', 4, '2026-12-03', false],
      ['Cloud Storage Co', 'yearly', 2, '2027-06-10', false],
      ['Old Gym', 'monthly', 3, '2026-09-05', true],
    ]);
    const text = subscriptionsText(store, chat, NOW, TZ);
    expect(text).toContain('• StreamFlix ฿419 monthly (4×), last 3 Nov, next about 3 Dec');
    expect(text).toContain('• Cloud Storage Co ฿1,200 yearly (2×), last 10 Jun, next about 10 Jun');
    expect(text).toContain('About ฿519 a month together (฿6,228 a year).');
    expect(text).toContain('Seem to have stopped: Old Gym (last 5 Aug).');
    expect(text).not.toContain('Fresh Mart');
    expect(await command('/subscriptions')).toBe(text);
  });
});

describe('purchases that only look like subscriptions', () => {
  it('leaves out in-game buys: different items, game words, or charges off the monthly cycle', async () => {
    const { store, log } = setup();
    // Two packs at one price about a month apart, but the notes say different things were bought.
    await log({ date: '2026-10-13', amount: 350, category: 'fun', payee: 'Made-up Games Ltd', note: 'Season Cruise Pass' });
    await log({ date: '2026-11-09', amount: 350, category: 'fun', payee: 'Made-up Games Ltd', note: 'Surprise Lucky Bag' });
    // Gems: named as such.
    await log({ date: '2026-09-02', amount: 179, category: 'fun', payee: 'Another Game Co', note: '300 gems' });
    await log({ date: '2026-10-02', amount: 179, category: 'fun', payee: 'Another Game Co', note: '300 gems' });
    // Same price, monthly on average, but bought on no cycle (10 days, then 50).
    for (const d of ['2026-08-01', '2026-08-11', '2026-09-30', '2026-10-29']) await log({ date: d, amount: 99, category: 'fun', payee: 'Third Game Studio' });
    // A real one with month names in its notes still counts.
    await log({ date: '2026-09-05', amount: 159, category: 'subscriptions', payee: 'MusicCo', note: 'MusicCo September' });
    await log({ date: '2026-10-05', amount: 159, category: 'subscriptions', payee: 'MusicCo', note: 'MusicCo October' });
    expect(findSubscriptions(store.money(chat), '2026-11-10').map((s) => s.payee)).toEqual(['MusicCo']);
  });

  it('"not a subscription" drops a found one for good, and saving it again brings it back', async () => {
    const { store, log, command, tool } = setup();
    for (const d of ['2026-09-12', '2026-10-12']) await log({ date: d, amount: 250, category: 'fun', payee: 'Made-up Arcade' });
    expect(subscriptionsText(store, chat, NOW, TZ)).toContain('Made-up Arcade');
    expect(await command('/subscriptions remove made-up arcade')).toBe("🔁 Got it: Made-up Arcade isn't a subscription. I won't list it or remind you about it again.");
    expect(subscriptionsText(store, chat, NOW, TZ)).not.toContain('Made-up Arcade');
    await log({ date: '2026-11-12', amount: 250, category: 'fun', payee: 'Made-up Arcade' });
    expect(subscriptionReminders(store, chat, at('2026-12-11', 21), TZ)).toEqual([]);
    // Through the AI's tool, for a saved one the user says isn't one either.
    await tool('subscription_set', { name: 'Made-up Club', amount: 500, cadence: 'monthly', next_date: '2026-11-20' });
    expect((await tool('subscription_set', { name: 'Made-up Club', not_subscription: true })).content).toMatch(/no longer counted as a subscription.*removed too/);

    expect(store.budget(chat).notSubscriptions).toEqual(['Made-up Arcade', 'Made-up Club']);
    expect((await tool('subscription_set', { name: 'Nothing Like This', remove: true })).isError).toBe(true);
    // Saving it as a subscription after all undoes the "not one".
    await tool('subscription_set', { name: 'Made-up Arcade', amount: 250, cadence: 'monthly', next_date: '2026-12-12' });
    expect(store.budget(chat).notSubscriptions).toEqual(['Made-up Club']);
  });
});

describe('bills after the due date, and a credit line kept as both a card and a loan', () => {
  // NOW is 2026-11-07; these bills were due on 2026-11-05.
  const bill = { total: 9000, due_date: '2026-11-05', statement_date: '2026-10-20' };

  it('keeps similar loans separate and credits only the exact account in either ledger', async () => {
    const { store, log, tool } = setup();
    for (const name of ['KBank Gold', 'KBank Platinum', 'KBank']) {
      await tool('loan_set', { name, payment: 2000, due_day: 5, balance: 9000, revolving: 'yes' });
    }
    expect(store.budget(chat).loans?.map((l) => l.name)).toEqual(['KBank Gold', 'KBank Platinum', 'KBank']);
    await tool('card_bill_set', { card: 'KBank Gold x1111', ...bill });
    await tool('card_bill_set', { card: 'KBank Platinum x2222', ...bill });
    await log({ amount: 100, category: 'loan', loan: 'KBank' });
    const ambiguous = await log({ amount: 200, category: 'card_payment', card: 'KBank' });
    expect(ambiguous.content).toContain('Several saved cards match "KBank"');
    await log({ amount: 300, category: 'card_payment', card: 'KBank Gold x1111' });
    await log({ amount: 400, category: 'loan', loan: 'KBANK-PLATINUM' });
    expect(loanStatuses(store, chat, '2026-11-07').map((s) => s.paid)).toEqual([300, 400, 100]);
    const cards = cardBalances(store.money(chat), cardInfos(store.budget(chat)), '2026-11-07');
    expect(cards.map((c) => [c.name, c.bill?.paid]).sort()).toEqual([['KBank Gold x1111', 300], ['KBank Platinum x2222', 400]]);
  });

  it('does not link a generic line to either of two equally named numbered cards', async () => {
    const { store, log } = setup();
    store.updateBudget(chat, {
      loans: [{ name: 'Flash', payment: 2000, dueDay: 5, revolving: true }],
      cards: ['Flash x1111', 'Flash x2222'].map((name) => ({ name, statementDay: 20, dueDay: 5 })),
    });
    expect(cardInfos(store.budget(chat)).every((c) => !c.line)).toBe(true);
    await log({ amount: 500, category: 'card_payment', card: 'Flash x1111' });
    expect(loanStatuses(store, chat, '2026-11-07')[0].paid).toBe(0);
    expect(loanDueReminders(store, chat, NOW, TZ)).toHaveLength(1);
  });

  it('keeps the loan reminder until the linked card actually produces a reminder', async () => {
    const { store, log } = setup();
    const card = { name: 'Flash x1111', statementDay: 20, dueDay: 10, remindDays: 1 };
    store.updateBudget(chat, {
      loans: [{ name: 'Flash', payment: 2000, dueDay: 10, revolving: true }],
      cards: [card],
    });
    const reminders = (now: Date) => [...cardDueReminders(store, chat, now, TZ), ...loanDueReminders(store, chat, now, TZ)];
    const tomorrowDue = at('2026-11-09');
    expect(reminders(tomorrowDue)).toEqual([expect.stringContaining('Flash instalment')]);
    await log({ date: '2026-10-15', amount: 1000, card: card.name, paid_with: 'card' });
    expect(reminders(NOW)).toEqual([expect.stringContaining('Flash instalment')]);
    expect(reminders(tomorrowDue)).toEqual([expect.stringContaining('Flash x1111 bill')]);
  });

  it('subtracts payments from logged purchases less refunds until the estimated bill is covered', async () => {
    const { store, log, command } = setup();
    const card = 'Flash x1111';
    store.updateBudget(chat, { cards: [{ name: card, statementDay: 20, dueDay: 5 }] });
    await log({ date: '2026-10-15', amount: 10100, card, paid_with: 'card' });
    await log({ date: '2026-10-16', amount: 100, category: 'refund', card, paid_with: 'card' });
    await log({ amount: 100, category: 'card_payment', card });
    expect(cardDueReminders(store, chat, NOW, TZ)).toEqual([expect.stringContaining('฿100 paid so far, estimated ฿9,900 left')]);
    expect(await command('/budget cards')).toContain('paid ฿100, estimated ฿9,900 left');
    await log({ amount: 9900, category: 'card_payment', card });
    expect(cardDueReminders(store, chat, NOW, TZ)).toEqual([]);
    expect(await command('/budget cards')).toContain('paid ฿10,000 ✅');
  });

  it('still knows a card by the usual variations of its name, and a loan by its usual names', async () => {
    const { sameCard } = await import('../money');
    expect(sameCard('Example Platinum x8480', 'Example Platinum credit card')).toBe(true);
    expect(sameCard('Example Flash x2308', 'EXAMPLE FLASH card')).toBe(true);
    expect(sameCard('Example Visa', 'Example')).toBe(true);
    expect(sameCard('บัตรเครดิต Example Choice', 'Example Choice')).toBe(true);
    expect(sameCard('Example Gold x1111', 'Example Platinum')).toBe(false);
    expect(sameCard('Example x1111', 'Example x2222')).toBe(false);
    const { store, log } = setup();
    store.updateBudget(chat, { cards: [{ name: 'Example Platinum x8480', statementDay: 20, dueDay: 5 }], loans: [{ name: 'Car loan', payment: 2000, dueDay: 5 }] });
    await log({ date: '2026-10-15', amount: 700, card: 'Example Platinum credit card', paid_with: 'card' });
    await log({ date: '2026-11-03', amount: 2000, category: 'loan', loan: 'Example car loan' });
    expect(cardBalances(store.money(chat), cardInfos(store.budget(chat)), '2026-11-07')[0].bill?.amount).toBe(700);
    expect(loanStatuses(store, chat, '2026-11-07')[0].paid).toBe(2000);
  });

  it('a revolving line named after the bank alone is not linked to that bank\'s card', async () => {
    const { store } = setup();
    store.updateBudget(chat, { loans: [{ name: 'Example', payment: 2000, dueDay: 5, revolving: true }], cards: [{ name: 'Example Platinum x8480', statementDay: 20, dueDay: 5 }] });
    expect(cardInfos(store.budget(chat))[0].line).toBeUndefined();
  });

  it('satang left over is rounding, not a bill still to pay', async () => {
    const { tool, log, store } = setup();
    await tool('card_bill_set', { card: 'Example Gold x1111', ...bill, minimum: 900 });
    await log({ date: '2026-11-04', amount: 8999.6, category: 'card_payment', payee: 'Example Bank', card: 'Example Gold x1111', paid_with: 'bank' });
    expect(cardBalances(store.money(chat), cardInfos(store.budget(chat)), '2026-11-07')[0].bill?.remaining).toBe(0);
    expect(cardDueReminders(store, chat, NOW, TZ)).toEqual([]);
  });

  it('a partly paid bill says so, not "no payment logged"; with the minimum paid, no overdue warning', async () => {
    const { tool, log, store } = setup();
    await tool('card_bill_set', { card: 'Example Gold x1111', ...bill, minimum: 9000 });
    await tool('card_bill_set', { card: 'Example Cash x2222', ...bill, minimum: 900 });
    await log({ date: '2026-11-01', amount: 5000, category: 'card_payment', payee: 'Example Bank', card: 'Example Gold x1111', paid_with: 'bank' });
    await log({ date: '2026-11-01', amount: 1000, category: 'card_payment', payee: 'Example Bank', card: 'Example Cash x2222', paid_with: 'bank' });
    const r = cardDueReminders(store, chat, NOW, TZ);
    expect(r).toHaveLength(1);
    expect(r[0]).toContain('The Example Gold x1111 bill was due on 5 Nov and is only partly paid.');
    expect(r[0]).toContain('฿5,000 paid so far, ฿4,000 left');
    expect(r[0]).not.toContain('no payment logged');
  });

  it('one payment, logged to either, counts for both, and only the card reminds', async () => {
    const { tool, log, store } = setup();
    await tool('card_bill_set', { card: 'Example Flash x3333', ...bill, minimum: 900 });
    await tool('loan_set', { name: 'Example Flash', lender: '', payment: 2000, due_day: 5, balance: 9000, end: '', remind_days_before: -1, remove: false, revolving: 'yes', rate: 25 });
    expect(cardInfos(store.budget(chat)).find((c) => c.name === 'Example Flash x3333')?.line).toBe('Example Flash');
    // Nothing paid: the card's bill warns, the loan stays quiet (no second warning for the same payment).
    expect(cardDueReminders(store, chat, NOW, TZ)).toHaveLength(1);
    expect(loanDueReminders(store, chat, NOW, TZ)).toEqual([]);
    // Paid as the loan: the card bill sees it.
    await log({ date: '2026-11-04', amount: 2000, category: 'loan', loan: 'Example Flash', payee: 'Example Bank', paid_with: 'bank' });
    const card = cardBalances(store.money(chat), cardInfos(store.budget(chat)), '2026-11-07').find((c) => c.name === 'Example Flash x3333')!;
    expect(card.bill?.paid).toBe(2000);
    expect(cardDueReminders(store, chat, NOW, TZ)).toEqual([]); // the minimum is paid
    // Paid as the card bill: the loan sees it.
    await log({ date: '2026-11-05', amount: 500, category: 'card_payment', card: 'Example Flash x3333', payee: 'Example Bank', paid_with: 'bank' });
    expect(loanStatus(store.money(chat), store.budget(chat).loans![0], '2026-11-07', store.budget(chat)).paid).toBe(2500);
  });

  it('a charge with no payee is never taken for a subscription', async () => {
    const { store, log } = setup();
    for (const d of ['2026-09-11', '2026-10-11']) await log({ date: d, amount: 149, category: 'other', payee: '?' });
    expect(findSubscriptions(store.money(chat), '2026-11-07')).toEqual([]);
  });
});

describe('subscriptions the user tells about', () => {
  it('are saved from chat or a command, listed with their charges, and reminded the evening before', async () => {
    const { store, tool, log, command } = setup();
    expect(await command('/subscriptions add StreamFlix 419')).toContain('Tell me about a subscription');
    expect(await command('/subscriptions add StreamFlix 419 8')).toContain('📌 Saved: StreamFlix ฿419, next 2026-11-08.');
    expect((await tool('subscription_set', { name: 'Cloud Storage Co', amount: 1200, cadence: 'yearly', next_date: '2027-06-10', remove: false })).content).toContain('Saved: Cloud Storage Co 1200 THB yearly, next charge 2027-06-10.');
    expect((await tool('subscription_set', { name: 'Music App', amount: 0, cadence: 'monthly', next_date: '2026-11-20', remove: false })).isError).toBe(true);
    await log({ date: '2026-10-08', amount: 419, category: 'subscriptions', payee: 'STREAMFLIX.COM' });
    const text = await command('/subscriptions');
    expect(text).toContain('• 📌 StreamFlix ฿419 monthly on day 8, next 8 Nov (last charge logged 8 Oct)');
    expect(text).toContain('• 📌 Cloud Storage Co ฿1,200 yearly on 10 Jun, next 10 Jun (no charge logged yet)');
    expect(text).toContain('About ฿519 a month together');

    // The evening before (7 Nov, 21:00): once.
    const evening = at('2026-11-07', 21);
    expect(subscriptionReminders(store, chat, evening, TZ)).toEqual(["🔁 Charged tomorrow: StreamFlix ฿419. Make sure there's enough on the card or account."]);
    expect(subscriptionReminders(store, chat, evening, TZ)).toEqual([]);
    // Not when the charge is already logged.
    await log({ date: '2026-12-07', amount: 419, category: 'subscriptions', payee: 'StreamFlix' });
    expect(subscriptionReminders(store, chat, at('2026-12-07', 21), TZ)).toEqual([]);
    expect(await command('/subscriptions remove streamflix')).toContain('Forgot StreamFlix.');
    expect(store.budget(chat).subscriptions?.map((x) => x.name)).toEqual(['Cloud Storage Co']);
  });

  it('can be added as a pasted list, one per line', async () => {
    const { store, command } = setup();
    const r = await command('/subscriptions add\n• Video Service (via App Store) 419 2026-12-05\nCloud Storage Co 1200 2027-06-10 yearly\nBroken line\n- Music App 99 20');
    expect(r).toContain('📌 Saved 3 subscriptions.');
    expect(r).toContain('• Video Service (via App Store) ฿419, next 2026-12-05');
    expect(r).toContain("Couldn't read 1 line(s): Broken line.");
    expect(store.budget(chat).subscriptions).toEqual([
      { name: 'Video Service (via App Store)', amount: 419, cadence: 'monthly', day: 5 },
      { name: 'Cloud Storage Co', amount: 1200, cadence: 'yearly', day: 10, month: 6 },
      { name: 'Music App', amount: 99, cadence: 'monthly', day: 20 },
    ]);
  });

  it('remind about ones found in the log, and tell when a new one is spotted', async () => {
    const { store, log } = setup();
    for (const d of ['2026-09-03', '2026-10-03']) await log({ date: d, amount: 419, category: 'subscriptions', payee: 'StreamFlix' });
    expect(newSubscriptionNotes(store, chat, NOW, TZ)).toEqual([]); // the first time: what's there is taken as known
    for (const d of ['2026-09-20', '2026-10-20']) await log({ date: d, amount: 99, category: 'subscriptions', payee: 'Music App' });
    expect(newSubscriptionNotes(store, chat, NOW, TZ)).toEqual([
      "🔁 New repeating charge spotted: Music App ฿99 a month (2 charges, last 20 Oct). I'll remind you the evening before the next one, about 20 Nov. /subscriptions lists them all.",
    ]);
    expect(newSubscriptionNotes(store, chat, NOW, TZ)).toEqual([]);
    expect(subscriptionReminders(store, chat, at('2026-11-02', 21), TZ)).toEqual(["🔁 Charged tomorrow: StreamFlix ฿419 (likely, from past charges). Make sure there's enough on the card or account."]);
    const cfg = testConfig();
    const agent = new Agent(cfg, store, { gemini: echoProvider('ok').provider }, null, () => at('2026-11-19', 21));
    expect(await new Briefings(cfg, store, agent, () => at('2026-11-19', 21)).moneyCheck(chat, false)).toContain('🔁 Charged tomorrow: Music App ฿99 (likely, from past charges).');
  });
});

describe('month summary', () => {
  it('compares the finished month with the one before, and is sent once when the new month starts', async () => {
    const { store, log } = setup();
    await log({ date: '2026-09-10', amount: 1000, payee: 'Noodles' });
    await log({ date: '2026-10-10', amount: 3000, payee: 'Restaurant' });
    await log({ date: '2026-10-11', amount: 500, category: 'shopping', payee: 'Shoes' });
    await log({ date: '2026-10-25', amount: 20000, category: 'salary', payee: 'Employer' });
    const text = monthSummary(store, chat, NOW, TZ, 1)!;
    expect(text).toContain('how the month went');
    expect(text).toContain('Spent ฿3,500 · ↑ 250% vs ฿1,000 the month before');
    expect(text).toContain('Income ฿20,000 · net +฿16,500');
    expect(text).toContain('• 🍜 Food & drinks ฿3,000 (↑ 200%)');
    expect(text).toContain('• 🛍️ Shopping ฿500 (new)');
    expect(text).toContain('Up the most: 🍜 Food & drinks +฿2,000.');
    expect(text).toContain('Biggest: ฿3,000 Restaurant (10 Oct) · ฿500 Shoes (11 Oct)');
    expect(monthSummary(store, chat, NOW, TZ, 3)).toBeNull();
    // Sent at the money check in the first days of the new month, once.
    expect(monthEndSummary(store, chat, NOW, TZ)).toBeNull(); // 7 Nov: too late
    const early = at('2026-11-02', 20);
    expect(monthEndSummary(store, chat, early, TZ)).toBe(text);
    expect(monthEndSummary(store, chat, early, TZ)).toBeNull();
  });
});

describe('card_status: a card\'s bills in one call', () => {
  it('shows the last two statements with payments and what is left, the next statement, and the latest payments', async () => {
    const { tool, log } = setup();
    const card = { paid_with: 'card', card: 'Store Card x9999', time: '' };
    const pay = (date: string, amount: number) => log({ date, amount, category: 'card_payment', payee: 'Card bill', paid_with: 'bank', card: 'Store Card x9999', time: '' });
    await tool('card_dates_set', { card: 'Store Card x9999', statement_day: 5, due_day: 25, remind_days_before: 0 });
    await log({ ...card, date: '2026-09-20', amount: 1000, payee: 'Shop A' });
    await pay('2026-10-20', 1000);
    await log({ ...card, date: '2026-10-10', amount: 2000, payee: 'Shop B' });
    await log({ ...card, date: '2026-10-30', amount: 500, payee: 'Shop C' });
    await pay('2026-11-06', 1500);
    await log({ ...card, date: '2026-11-06', amount: 300, payee: 'Shop D' });
    await log({ paid_with: 'card', card: 'Other x2222', time: '', date: '2026-11-01', amount: 80, payee: 'Shop E' });

    const text = (await tool('card_status', { card: 'store card' })).content;
    expect(text).toContain('Store Card x9999:');
    expect(text).toContain('Latest statement 2026-10-06 to 2026-11-05, due 2026-11-25: purchases logged ฿2,500 (2); payments logged ฿1,500: estimated ฿1,000 still to pay.');
    expect(text).toContain('Statement before 2026-09-06 to 2026-10-05, due 2026-10-25: purchases logged ฿1,000 (1); payments logged ฿1,000: paid in full.');
    expect(text).toContain('Next statement so far: ฿300 (1 purchase(s) since 2026-11-05).');
    expect(text).toMatch(/Latest payments: #\d+ 2026-11-06 ฿1,500; #\d+ 2026-10-20 ฿1,000\./);
    expect(text).not.toContain('Other x2222');

    const all = (await tool('card_status', { card: '' })).content;
    expect(all).toContain('Other x2222:\n  Statement and due days not saved');
    expect((await tool('card_status', { card: 'nope' })).content).toContain('No card matching "nope"');
  });
});

describe('charges in another currency', () => {
  const rates = (thb: number | null, calls: string[] = []) => {
    return new Fx(async (url) => {
      calls.push(url);
      if (thb === null) return new Response('down', { status: 503 });
      return url.includes('frankfurter') ? Response.json({ amount: 1, base: 'USD', date: '2026-11-07', rates: { THB: thb } }) : Response.json({ result: 'success', rates: { THB: thb } });
    }, () => '2026-11-07');
  };

  it('logs a card charge in dollars in baht, so it counts on the card, and keeps the dollars beside it', async () => {
    const { store } = setup();
    const fx = rates(34.055);
    const tool = (name: string, input: unknown) => runTool(name, input, { chatKey: chat, store, cfg: testConfig(), google: null, now: () => NOW, fx });
    const item = (o: Record<string, unknown>) => ({ date: '2026-11-07', time: '10:40', amount: 4.5, currency: 'USD', category: 'subscriptions', payee: 'Fan site', account: '', ref: '', note: '', discount: 0, paid_with: 'card', card: 'Bank Card x4321', loan: '', interest: 0, from_file: 0, to_account: '', balance_after: -1, ...o });
    const res = (await tool('money_log', { source: 'chat', items: [item({})] })).content;
    expect(res).toContain('฿153.25 (4.5 USD)');
    expect(res).toContain("today's reference rate 34.055 THB/USD");
    const [t] = store.money(chat);
    expect(t).toMatchObject({ amount: 153.25, orig: { amount: 4.5, currency: 'USD', rate: 34.055 } });
    expect(t.currency).toBeUndefined();
    expect((await tool('card_status', { card: 'x4321' })).content).toContain('Purchases logged since');
    expect((await tool('card_status', { card: 'x4321' })).content).toContain('฿153.25 (1)');

    // Cash abroad stays in its own currency.
    await tool('money_log', { source: 'chat', items: [item({ paid_with: 'cash', card: '', amount: 5, payee: 'Street food' })] });
    expect(store.money(chat)[1]).toMatchObject({ amount: 5, currency: 'USD' });

    // The statement shows the real baht: it matches the estimate and replaces it.
    const check = (
      await tool('statement_check', { kind: 'card', name: 'Bank Card x4321', from: '2026-10-08', to: '2026-11-07', rows: [{ date: '2026-11-07', amount: 157.8, payee: 'FAN SITE', credit: false }], total: 157.8, due_date: '2026-11-25', minimum: 0, closing_balance: -1 })
    ).content;
    expect(check).toContain('Every row on the statement is logged.');
    expect(check).toContain('฿153.25 estimated, now ฿157.80 as on the statement');
    expect(store.money(chat)[0]).toMatchObject({ amount: 157.8, orig: { amount: 4.5, currency: 'USD', rate: 35.0667 } });
  });

  it('keeps the currency when no rate can be fetched, and converts it later with money_edit', async () => {
    const { store } = setup();
    const calls: string[] = [];
    let fx = rates(null, calls);
    const tool = (name: string, input: unknown) => runTool(name, input, { chatKey: chat, store, cfg: testConfig(), google: null, now: () => NOW, fx });
    const res = (await tool('money_log', { source: 'chat', items: [{ date: '2026-11-07', time: '10:40', amount: 4.5, currency: 'usd', category: 'subscriptions', payee: 'Fan site', account: '', ref: '', note: '', discount: 0, paid_with: 'card', card: 'Bank Card x4321', loan: '', interest: 0, from_file: 0, to_account: '', balance_after: -1 }] })).content;
    expect(calls).toHaveLength(2); // both sources tried
    expect(res).toContain('No exchange rate for USD could be fetched');
    const id = store.money(chat)[0].id;
    expect(store.money(chat)[0]).toMatchObject({ amount: 4.5, currency: 'USD' });
    // The user says what the bank charged.
    expect((await tool('money_edit', { id, category: '', payee: '', note: '', amount: 0, paid_with: '', card: '', loan: '', interest: 0, account: '', to_account: '', amount_thb: 155 })).content).toContain('฿155 (4.5 USD)');
    expect(store.money(chat)[0].currency).toBeUndefined();
    // Or at today's rate.
    fx = rates(34);
    await tool('money_edit', { id, category: '', payee: '', note: '', amount: 0, paid_with: '', card: '', loan: '', interest: 0, account: '', to_account: '', amount_thb: -1 });
    expect(store.money(chat)[0]).toMatchObject({ amount: 153, orig: { amount: 4.5, currency: 'USD', rate: 34 } });
  });

  it('caches a rate for the day and falls back to the second source', async () => {
    const calls: string[] = [];
    const fx = new Fx(async (url) => (calls.push(url), url.includes('frankfurter') ? new Response('x', { status: 500 }) : Response.json({ result: 'success', rates: { THB: 25.1 } })), () => '2026-11-07');
    expect(await fx.rate('eur')).toBe(25.1);
    expect(await fx.rate('EUR')).toBe(25.1);
    expect(calls).toHaveLength(2);
    expect(await fx.rate('THB')).toBe(1);
    expect(await fx.rate('dollars')).toBeNull();
  });
});

describe('the entries behind a card\'s totals (the app lists them under the card)', () => {
  it('groups them by statement, newest first, with refunds negative and payments apart', async () => {
    const { store, tool, log } = setup();
    const card = { paid_with: 'card', card: 'Store Card x9999', time: '' };
    await tool('card_dates_set', { card: 'Store Card x9999', statement_day: 5, due_day: 25, remind_days_before: 0 });
    await log({ ...card, date: '2026-10-10', amount: 2000, payee: 'Shop B' });
    await log({ ...card, date: '2026-10-30', amount: 500, payee: 'Shop C', note: 'gift' });
    await log({ ...card, date: '2026-10-31', amount: 100, category: 'refund', payee: 'Shop C refund' });
    await log({ date: '2026-11-06', amount: 1500, category: 'card_payment', payee: 'Card bill', paid_with: 'bank', card: 'Store Card x9999', time: '' });
    await log({ ...card, date: '2026-11-06', amount: 300, payee: 'Shop D' });
    await log({ paid_with: 'card', card: 'Other x2222', time: '', date: '2026-11-01', amount: 80, payee: 'Shop E' });
    const cards = cardBalances(store.money(chat), store.budget(chat).cards, '2026-11-07');
    const groups = cardEntries(store.money(chat), cards.find((c) => c.name === 'Store Card x9999')!);
    expect(groups.map((g) => g.key)).toEqual(['statement', 'next', 'payments']);
    expect(groups[0].items.map((x) => [x.day, x.payee, x.amount])).toEqual([
      ['2026-10-31', 'Shop C refund', -100],
      ['2026-10-30', 'Shop C', 500],
      ['2026-10-10', 'Shop B', 2000],
    ]);
    expect(groups[0].items[1].note).toBe('gift');
    expect(groups[1].items.map((x) => x.payee)).toEqual(['Shop D']);
    expect(groups[2].items.map((x) => [x.payee, x.amount])).toEqual([['Card bill', 1500]]);
    const other = cardEntries(store.money(chat), cards.find((c) => c.name === 'Other x2222')!);
    expect(other).toEqual([{ key: 'since', items: [expect.objectContaining({ payee: 'Shop E', amount: 80 })] }]);
  });
});

describe('card_bill_set: a bill saved from its total alone', () => {
  it('puts a new card on the list with its bill and dates, and uses a known card\'s statement day', async () => {
    const { store, tool } = setup();
    // A bill without its statement date still saves, with today as the statement date, and says so.
    const noDate = (await tool('card_bill_set', { card: 'Wallet Later x6666', total: 800, due_date: '2026-11-25', statement_date: '', minimum: 0 })).content;
    expect(noDate).toContain("didn't show its statement (cut-off) date, so 2026-11-06 was used");
    expect(noDate).toContain("the bank's statement says ฿800");
    const res = (await tool('card_bill_set', { card: 'PayLater x5555', total: 2450.5, due_date: '2026-11-25', statement_date: '2026-11-01', minimum: 245 })).content;
    expect(res).toContain('Its statement day (1) and due day (25) are set from it');
    expect(res).toContain("the bank's statement says ฿2,450.50 (minimum ฿245)");
    expect(res).toContain('no payment logged yet');
    const card = cardBalances(store.money(chat), store.budget(chat).cards, '2026-11-07').find((c) => c.name === 'PayLater x5555')!;
    expect(card.bill).toMatchObject({ closed: '2026-11-01', due: '2026-11-25', stated: { total: 2450.5, minimum: 245 } });

    // A card with its days saved: the statement date can be left out.
    await tool('card_dates_set', { card: 'Store Card x9999', statement_day: 5, due_day: 25, remind_days_before: 0 });
    expect((await tool('card_bill_set', { card: 'store card x9999', total: 1000, due_date: '2026-11-25', statement_date: '', minimum: 0 })).content).toContain('Saved: Store Card x9999 statement to 2026-11-05, ฿1,000 due 2026-11-25');
    expect((await tool('card_bill_set', { card: 'Store Card x9999', total: 1000, due_date: '2026-11-01', statement_date: '2026-11-05', minimum: 0 })).content).toContain('before the due date');
  });
});
