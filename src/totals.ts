// A check on totals the AI writes. Models add long lists of amounts badly, even with a sum tool at hand, so every
// reply that lists amounts and then states a total is added up here; a wrong total gets a correction under it (kept
// in the chat history too, so the wrong number isn't repeated later).
import { t } from './i18n';
import { baht } from './money';

// An amount of money: ฿1,234.50, 1,234.50 บาท, 1234 THB / baht.
const AMOUNT = /฿\s?(\d[\d,]*(?:\.\d+)?)|(\d[\d,]*(?:\.\d+)?)\s?(?:บาท|THB|baht)/gi;
const BULLET = /^\s*(?:[•\-*–]|\d{1,3}[.)])\s+/;
const TOTAL = /รวม|ทั้งหมด|ทั้งสิ้น|\btotal\b|\bsum\b|altogether|in all|合計/i;
/**
 * A total that isn't the plain sum of the list: an average, or an amount per month or per year (a list of monthly and
 * yearly subscriptions comes to "about ฿18,000 a month, ฿218,000 a year", which no sum of its lines gives).
 */
const RATE = /เฉลี่ย|เดือนละ|ปีละ|ต่อเดือน|ต่อปี|ราย(?:เดือน|ปี)|\baverage|\bavg\b|\bper\s+(?:month|year|annum)|\ba\s+(?:month|year)\b|\/\s?(?:mo|month|yr|year)\b|monthly|yearly|annual/i;

const amounts = (line: string) => [...line.matchAll(AMOUNT)].map((m) => ({ value: Number((m[1] ?? m[2]).replace(/,/g, '')), end: (m.index ?? 0) + m[0].length }));

/** The amount a list line stands for: its first amount, times a count written right after it ("฿3,000 × 10"). */
function lineAmount(line: string): number | null {
  const [first] = amounts(line);
  if (!first) return null;
  const times = /^\s*\**\s*[×xX*]\s*(\d{1,4})\b/.exec(line.slice(first.end));
  return first.value * (times ? Number(times[1]) : 1);
}

export interface TotalCheck {
  count: number;
  listed: number;
  claimed: number;
}

/** Wrong totals in a reply: each total line against the list lines above it (or all list lines so far). */
export function checkTotals(text: string): TotalCheck[] {
  const wrong: TotalCheck[] = [];
  let block: number[] = [];
  const all: number[] = [];
  const sum = (xs: number[]) => Math.round(xs.reduce((a, b) => a + b, 0) * 100) / 100;
  for (const line of text.split('\n')) {
    if (BULLET.test(line)) {
      const v = lineAmount(line);
      if (v !== null) {
        block.push(v);
        all.push(v);
      }
      continue;
    }
    if (!TOTAL.test(line)) continue;
    const found = amounts(line);
    if (found.length && RATE.test(line)) {
      block = [];
      continue;
    }
    if (!found.length || block.length < 3) {
      if (found.length) block = [];
      continue;
    }
    const claimed = Math.max(...found.map((a) => a.value));
    const listed = sum(block);
    if (Math.abs(listed - claimed) > 0.5 && Math.abs(sum(all) - claimed) > 0.5) wrong.push({ count: block.length, listed, claimed });
    block = [];
  }
  return wrong;
}

/** The reply with a correction under each wrong total, or unchanged. */
export function correctTotals(text: string): string {
  const wrong = checkTotals(text);
  if (!wrong.length) return text;
  const notes = wrong.map((w) =>
    t(
      `🧮 Correction: the ${w.count} amounts listed add up to ${baht(w.listed)}, not ${baht(w.claimed)}.`,
      `🧮 แก้ยอด: ${w.count} รายการที่ระบุรวมกันได้ ${baht(w.listed)} ไม่ใช่ ${baht(w.claimed)}`,
    ),
  );
  return `${text}\n\n${notes.join('\n')}`;
}
