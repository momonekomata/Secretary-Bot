import { t } from './i18n';

/**
 * Water tracker: drinks logged in millilitres, a daily goal, and quick-add presets the user names and sizes
 * ("1 glass" = 250 ml, "1 bottle" = 600 ml…). Logged from chat ("I drank a bottle of water"), /water, or the app.
 */

export interface WaterEntry {
  id: number;
  /** ISO instant. */
  ts: string;
  /** Local day YYYY-MM-DD. */
  day: string;
  ml: number;
  /** The preset used, e.g. "bottle", or the drink's name when it came with a food diary entry. */
  label?: string;
  /** The food diary entry this water came with (a drink logged with its calories): removed together. */
  foodId?: number;
}

export interface WaterPreset {
  label: string;
  ml: number;
  /** An emoji for the button. */
  icon?: string;
}

export const DEFAULT_GOAL_ML = 2000;
export const DEFAULT_PRESETS: WaterPreset[] = [
  { label: 'glass', ml: 250, icon: '🥛' },
  { label: 'bottle', ml: 600, icon: '🧴' },
  { label: 'mug', ml: 350, icon: '☕' },
  { label: 'big bottle', ml: 1500, icon: '🍶' },
];
/** One drink is at most this much (typos like 6000 are refused). */
export const MAX_ML = 3000;

/**
 * The water a drink gives, in ml. Alcohol makes the body pass extra urine, roughly 10 ml per gram of alcohol (a common
 * rule of thumb), so an alcoholic drink counts its volume minus its alcohol and that loss, never below 0: a 5% beer of
 * 330 ml gives about 183 ml, a glass of 12% wine or a shot of spirits nothing.
 */
export function drinkWater(volumeMl: number, alcoholPct = 0): number {
  const ml = Math.max(0, volumeMl);
  const pct = Math.min(100, Math.max(0, alcoholPct));
  if (!pct) return Math.round(ml);
  const alcoholMl = (ml * pct) / 100;
  const extraUrine = alcoholMl * 0.789 * 10; // ethanol is 0.789 g/ml
  return Math.max(0, Math.round(ml - alcoholMl - extraUrine));
}

const WORD_NUM: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, half: 0.5, หนึ่ง: 1, สอง: 2, สาม: 3, ครึ่ง: 0.5 };

/**
 * Millilitres from "250", "250 ml", "0.5 l", "2 glasses", "a bottle", "half a big bottle", "2 แก้ว" (with presets
 * matched by label, plural or not); null when it isn't an amount.
 */
export function parseAmount(text: string, presets: WaterPreset[]): { ml: number; label?: string } | null {
  const s = text.trim().toLowerCase().replace(/,/g, '');
  let m = /^(\d+(?:\.\d+)?)\s*(ml|มล\.?|cc)?$/.exec(s);
  if (m) return { ml: Math.round(Number(m[1])) };
  m = /^(\d+(?:\.\d+)?)\s*(l|liters?|litres?|ลิตร)$/.exec(s);
  if (m) return { ml: Math.round(Number(m[1]) * 1000) };
  m = /^(\d+(?:\.\d+)?|a|an|one|two|three|four|half|หนึ่ง|สอง|สาม|ครึ่ง)?\s*(?:a\s+)?(.+?)$/.exec(s);
  if (!m) return null;
  const count = m[1] ? (WORD_NUM[m[1]] ?? Number(m[1])) : 1;
  const name = m[2].replace(/^of\s+/, '').trim();
  const preset = presets.find((p) => {
    const l = p.label.toLowerCase();
    return name === l || name === `${l}s` || name === `${l}es` || (l.endsWith('y') && name === `${l.slice(0, -1)}ies`);
  });
  return preset && count > 0 ? { ml: Math.round(preset.ml * count), label: preset.label } : null;
}

export const fmtMl = (ml: number) => (ml >= 1000 ? `${(ml / 1000).toLocaleString('en-US', { maximumFractionDigits: 2 })} L` : `${Math.round(ml)} ml`);

/** "💧 1.1 L of 2 L today (55%): 4 drinks" with how much is left, for /water and the AI. */
export function waterSummary(entries: WaterEntry[], goalMl: number): string {
  const total = entries.reduce((n, e) => n + e.ml, 0);
  const pct = goalMl ? Math.round((total / goalMl) * 100) : 0;
  const left = goalMl - total;
  return t(
    `💧 ${fmtMl(total)} of ${fmtMl(goalMl)} today (${pct}%), ${entries.length} drink(s). ${left > 0 ? `${fmtMl(left)} to go.` : 'Goal reached 🎉'}`,
    `💧 วันนี้ดื่มแล้ว ${fmtMl(total)} จาก ${fmtMl(goalMl)} (${pct}%) ${entries.length} ครั้ง ${left > 0 ? `อีก ${fmtMl(left)}` : 'ถึงเป้าแล้ว 🎉'}`,
  );
}

/** Checks an edited preset list: names, sizes, at most 8. */
export function cleanPresets(raw: unknown): WaterPreset[] | null {
  if (!Array.isArray(raw)) return null;
  const out: WaterPreset[] = [];
  for (const p of raw.slice(0, 8)) {
    const label = String((p as WaterPreset)?.label ?? '').trim().slice(0, 30);
    const ml = Math.round(Number((p as WaterPreset)?.ml));
    if (!label || !(ml > 0 && ml <= MAX_ML)) return null;
    const icon = String((p as WaterPreset)?.icon ?? '').trim().slice(0, 4) || undefined;
    out.push({ label, ml, ...(icon ? { icon } : {}) });
  }
  return out;
}
