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

/**
 * Wrong totals in a reply: each total line against the list lines above it (or all list lines so far, or the subtotals
 * above it). A list line that says "total" is a subtotal (one amount) or a breakdown of several amounts ("3 items:
 * ฿2,000 + ฿500 and ฿1,250"), not an item. When something can't be read for sure, nothing is corrected: a wrong
 * correction is worse than none.
 */
export function checkTotals(text: string): TotalCheck[] {
  const wrong: TotalCheck[] = [];
  let block: number[] = [];
  let subs: number[] = [];
  let unsure = false;
  const all: number[] = [];
  const sum = (xs: number[]) => Math.round(xs.reduce((a, b) => a + b, 0) * 100) / 100;
  const near = (a: number, b: number) => Math.abs(a - b) <= 0.5;
  for (const line of text.split('\n')) {
    if (BULLET.test(line)) {
      const found = amounts(line);
      if (TOTAL.test(line) && found.length) {
        // "- Total to pay: ฿3,750" closes a group; "- 3 items in all (฿2,000 + ฿500 + ฿1,250)" only explains one.
        if (found.length === 1 && !RATE.test(line)) {
          subs.push(found[0].value);
          block = [];
          unsure = false;
        } else unsure = true;
        continue;
      }
      const v = lineAmount(line);
      if (v !== null) {
        block.push(v);
        all.push(v);
      }
      continue;
    }
    if (!TOTAL.test(line)) continue;
    const found = amounts(line);
    if (!found.length) continue;
    const reset = () => {
      block = [];
      subs = [];
      unsure = false;
    };
    if (RATE.test(line)) {
      reset();
      continue;
    }
    const claimed = Math.max(...found.map((a) => a.value));
    const candidates = [block, all, subs].filter((xs) => xs.length).map(sum);
    if (!unsure && !candidates.some((c) => near(c, claimed))) {
      if (block.length >= 3) wrong.push({ count: block.length, listed: sum(block), claimed });
      else if (!block.length && subs.length >= 2) wrong.push({ count: subs.length, listed: sum(subs), claimed });
    }
    reset();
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
