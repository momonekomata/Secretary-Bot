import { describe, expect, it } from 'vitest';
import { Agent } from '../agent';
import { Store } from '../store';
import { checkTotals, correctTotals, correctTotalsWithAi, parseTotals } from '../totals';
import { echoProvider, NOW, testConfig } from './helpers';

/** Made-up shops and amounts only. */
const wrongList = [
  'Here are the 9 Game Store items this cycle!',
  '',
  ...Array.from({ length: 4 }, () => '• 03/11/69: ฿500.00'),
  '• 03/11/69: ฿500.00 (500-baht pack, 5 times = ฿2,500)',
  '• 03/11/69: ฿120.00',
  '• 04/11/69: 60 บาท',
  '• 04/11/69: ฿60.00',
  '• 04/11/69: ฿60.00 (60-baht pack, 3 times = ฿180)',
  '',
  'รวมทั้งหมด 9 รายการ เป็นเงินทั้งสิ้น **3,300.00 บาท** ถ้วนเลยค่ะ!',
].join('\n');

describe('totals in replies', () => {
  it('adds up the listed amounts and catches a wrong total', () => {
    expect(checkTotals(wrongList)).toEqual([{ count: 9, listed: 2800, claimed: 3300 }]);
    expect(correctTotals(wrongList)).toContain('🧮 Correction: the 9 amounts listed add up to ฿2,800, not ฿3,300.');
  });

  it('leaves right totals, counts "× n", and ignores short lists and lines without a total', () => {
    expect(correctTotals(wrongList.replace('3,300.00', '2,800.00'))).not.toContain('🧮');
    expect(checkTotals('• Pack ฿500 × 5\n• Pack ฿60 × 3\n• Snack ฿20\nTotal: ฿2,700')).toEqual([]);
    expect(checkTotals('• ฿100\n• ฿200\nTotal ฿500')).toEqual([]); // two lines: too short to judge
    expect(checkTotals('• ฿100\n• ฿200\n• ฿300\nThat was a lot of shopping!')).toEqual([]);
    // Subtotals per day, then a grand total of everything.
    const days = '• ฿100\n• ฿100\n• ฿100\nDay 1 total ฿300\n• ฿50\n• ฿50\n• ฿50\nDay 2 total ฿150\nTotal for both days: ฿450';
    expect(checkTotals(days)).toEqual([]);
  });

  it('leaves averages and per-month or per-year totals alone (they are not the sum of the lines)', () => {
    const subs = [
      'Monthly:',
      '• StreamFlix: ฿100 • every 5th',
      '• MusicBox: ฿200 • every 10th',
      'Yearly:',
      '• CloudBackup: ฿1,200 • every 1 Mar',
      '• GymPass: ฿2,400 • every 1 Jun',
      'In total that averages about ฿600 a month (฿7,200 a year).',
    ].join('\n');
    expect(checkTotals(subs)).toEqual([]);
    const thai = '• บริการ ก: ฿100\n• บริการ ข: ฿200\n• บริการ ค: ฿1,200\nเฉลี่ยรวมประมาณเดือนละ 400 บาท (หรือตกปีละประมาณ 4,800 บาทค่ะ)';
    expect(correctTotals(thai)).not.toContain('🧮');
    expect(checkTotals('• ฿100\n• ฿200\n• ฿300\nTotal per month: ฿900')).toEqual([]);
    // A plain total is still checked.
    expect(checkTotals('• ฿100\n• ฿200\n• ฿300\nTotal: ฿900')).toEqual([{ count: 3, listed: 600, claimed: 900 }]);
  });

  it('reads subtotals and breakdown lines under each card, and checks the grand total against the subtotals', () => {
    const cards = (grand: string) =>
      [
        '• **1. Card A (x1111)**',
        '  - 3 entries in all (Clinic ฿2,000 + instalments ฿500 and ฿1,250)',
        '  - Total to pay: **3,750.00 บาท**',
        '• **2. Card B (x2222)**',
        '  - 4 entries in all (fuel ฿900, ฿850, ฿850 + interest ฿12.50)',
        '  - ยอดรวมที่ต้องชำระ: **2,612.50 บาท**',
        '• **3. Card C (x3333)**',
        '  - บันทึกทั้งหมด 9 รายการ (คืนเงิน ฿80 + ดอกเบี้ย ฿20.10)',
        '  - ยอดรวมที่ต้องชำระ: **1,234.56 บาท**',
        '',
        `📌 **รวมยอดต้องชำระทั้งหมด: ${grand} บาท**`,
      ].join('\n');
    expect(checkTotals(cards('7,597.06'))).toEqual([]);
    expect(checkTotals(cards('8,000.00'))).toEqual([{ count: 3, listed: 7597.06, claimed: 8000 }]);
    // A dish called "รวมมิตร" among the items is not taken for a total that resets the list.
    expect(checkTotals('• ข้าวผัด ฿60\n• ต้มยำ ฿120\n• ผัดผักรวมมิตร ฿80\nรวม ฿260')).toEqual([]);
  });

  it('corrects the reply the user gets and the one kept in the history', async () => {
    const store = new Store(null);
    const agent = new Agent(testConfig(), store, { gemini: echoProvider(wrongList).provider }, null, () => NOW);
    const reply = await agent.reply({ chatKey: 'telegram:1', text: 'how much at the game store?' });
    expect(reply).toContain('฿2,800, not ฿3,300');
    expect(store.history('telegram:1').at(-1)!.text).toContain('฿2,800, not ฿3,300');
  });
});

describe('the AI reads which amounts a total adds up; the sums are exact', () => {
  // The pattern check alone gets this wrong: the second line is a breakdown, not an item.
  const reply = ['• Shop A ฿100', '• Shop B ฿200', '• Shop C ฿300 (paid ฿250 + ฿50 tip)', 'รวม ฿650'].join('\n');

  it('asks only when the pattern check suspects a total, and drops the correction when the parts add up', async () => {
    expect(checkTotals(reply)).toHaveLength(1);
    const asked: string[] = [];
    const ok = async (_i: string, data: string) => (asked.push(data), '```json\n{"totals":[{"total":650,"parts":[100,200,300,50],"what":"spent today"}]}\n```');
    expect(await correctTotalsWithAi(reply, ok)).toBe(reply);
    expect(asked).toEqual([reply]);
    // Nothing suspected: no AI call.
    expect(await correctTotalsWithAi('• ฿100\n• ฿200\n• ฿300\nTotal ฿600', ok)).toBe('• ฿100\n• ฿200\n• ฿300\nTotal ฿600');
    expect(asked).toHaveLength(1);
  });

  it('corrects with the exact sum of the parts the AI found', async () => {
    const wrong = async () => '{"totals":[{"total":650,"parts":[100,200,300],"what":"spent today"}]}';
    expect(await correctTotalsWithAi(reply, wrong)).toContain('🧮 Correction: the 3 amounts listed add up to ฿600, not ฿650.');
  });

  it('keeps the pattern check\'s finding when the AI fails, times out or answers something else', async () => {
    const fails = async () => Promise.reject(new Error('cap'));
    const slow = () => new Promise<string>(() => undefined);
    const chatty = async () => 'The total looks fine to me!';
    for (const ask of [fails, chatty]) expect(await correctTotalsWithAi(reply, ask)).toContain('🧮 Correction');
    expect(await correctTotalsWithAi(reply, slow, 20)).toContain('🧮 Correction');
    expect(parseTotals('{"totals":[{"total":"1,000","parts":["600","400"]},{"total":5,"parts":[5]}]}')).toEqual([{ total: 1000, parts: [600, 400] }]);
  });
});
