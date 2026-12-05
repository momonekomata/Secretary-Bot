import type { Google } from './google';
import { t } from './i18n';

/**
 * Reads Samsung Health data that the Health Sync app uploads to Google Drive: folders named
 * "Health Sync Steps", "Health Sync Heart rate", ... with one CSV per day, e.g.
 * "Steps 2026.11.08 Samsung Health.csv" (minute rows), "Weight 2026.11.08 Samsung Health.csv" (scale readings),
 * and one CSV per workout in "Health Sync Activities", e.g. "RUNNING 2026.03.21 11.03 Samsung Health.csv".
 */

export type Row = Record<string, string>;

/** Splits one CSV line; handles quotes and trailing spaces. */
export function splitCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quoted) {
      if (c === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (c === '"') quoted = false;
      else cur += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') {
      out.push(cur.trim());
      cur = '';
    } else cur += c;
  }
  out.push(cur.trim());
  return out;
}

/** Parses CSV with a header row; handles quotes and Health Sync's trailing spaces. */
export function parseCsv(text: string): Row[] {
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  if (!lines.length) return [];
  const header = splitCsvLine(lines[0]);
  return lines.slice(1).map((l) => {
    const cells = splitCsvLine(l);
    return Object.fromEntries(header.map((h, i) => [h, cells[i] ?? '']));
  });
}

const FOLDERS = {
  steps: 'Steps',
  heart: 'Heart rate',
  weight: 'Weight',
  activities: 'Activities',
  oxygen: 'Oxygen saturation',
  sleep: 'Sleep',
  energy: 'Energy burned',
} as const;
type Kind = keyof typeof FOLDERS;

export interface Workout {
  type: string;
  start: string;
  minutes: number;
  km: number;
  kcal: number;
  steps: number;
  avgHr: number;
  maxHr: number;
}

export interface WeighIn {
  day: string;
  time: string;
  kg: number;
  bodyFatPct?: number;
  skeletalMuscleKg?: number;
  waterKg?: number;
  bmr?: number;
}

export interface SleepSummary {
  /** Light + deep + REM. */
  asleepMin: number;
  awakeMin: number;
  lightMin: number;
  deepMin: number;
  remMin: number;
  /** Local "HH:MM" of falling asleep and waking. */
  bedtime: string;
  wake: string;
  /** Samsung sleep score, when known (from the Samsung Health export). */
  score?: number;
}

export interface Energy {
  active: number;
  resting: number;
  total: number;
}

/** Extra measurements, mostly from the Samsung Health export. */
export interface Extras {
  /** Heart-rate variability (ms). */
  hrv?: number;
  /** Breaths per minute. */
  respiratory?: number;
  floors?: number;
  /** Samsung stress score (0-100). */
  stress?: number;
  waterMl?: number;
  bloodPressure?: { systolic: number; diastolic: number };
  /** Resting heart rate (bpm). */
  restingHr?: number;
  /** VO₂ max (mL/kg/min). */
  vo2max?: number;
  heightCm?: number;
  /** Food logged in Samsung Health. */
  food?: { kcal: number; items: { name: string; kcal: number; meal: string }[] };
}

export interface DaySummary {
  /** YYYY-MM-DD */
  day: string;
  steps: number | null;
  heart: { avg: number; min: number; max: number } | null;
  oxygen: { avg: number; min: number } | null;
  weight: WeighIn | null;
  workouts: Workout[];
  /** The night before this day (sleep that ended on it). */
  sleep: SleepSummary | null;
  energy: Energy | null;
  extra?: Extras;
}

const num = (v: string | undefined) => {
  const n = Number(String(v ?? '').replace(/"/g, ''));
  return Number.isFinite(n) ? n : NaN;
};

/** "2026-11-08" → "2026.11.08", the date format in Health Sync file names. */
const hsDate = (day: string) => day.replace(/-/g, '.');

export function weighIn(row: Row): WeighIn | null {
  const kg = num(row.Weight);
  if (!(kg > 0)) return null;
  const opt = (k: string) => (num(row[k]) > 0 ? num(row[k]) : undefined);
  const [date, time] = (row.Date ?? '').split(' ');
  return {
    day: date.replace(/\./g, '-'),
    time: time ?? row.Time ?? '',
    kg: Math.round(kg * 10) / 10,
    bodyFatPct: opt('Body fat percentage'),
    skeletalMuscleKg: opt('Skeletal muscle mass'),
    waterKg: opt('Total body water'),
    bmr: opt('Base metabolic rate'),
  };
}

/** Naive local timestamp ("2026.11.08 02:18:00") as milliseconds, for arithmetic only. */
function localMs(s: string): number {
  const m = /(\d{4})\.(\d{2})\.(\d{2}) (\d{2}):(\d{2}):(\d{2})/.exec(s);
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : NaN;
}

const hhmm = (ms: number) => new Date(ms).toISOString().slice(11, 16);

/**
 * Sleep for the night before `day`: stage segments that end between 18:00 the day before and 18:00 on the day.
 * Health Connect files repeat segments (a second copy starting a second earlier); overlapping segments are dropped.
 */
export function sleepNight(rows: Row[], day: string): SleepSummary | null {
  const end = Date.parse(`${day}T18:00:00Z`);
  const start = end - 864e5;
  const segs = rows
    .map((r) => {
      const s = localMs(r.Date ?? '');
      const dur = num(r['Duration in seconds']) * 1000;
      return { s, e: s + dur, stage: String(r['Sleep stage'] ?? '').toLowerCase() };
    })
    .filter((x) => x.e > x.s && x.e > start && x.e <= end)
    .sort((a, b) => a.s - b.s);
  let lastEnd = -Infinity;
  const kept = segs.filter((x) => {
    if (x.s < lastEnd - 2000) return false;
    lastEnd = Math.max(lastEnd, x.e);
    return true;
  });
  if (!kept.length) return null;
  const mins = (stage: string) => Math.round(kept.filter((x) => x.stage === stage).reduce((n, x) => n + (x.e - x.s), 0) / 60_000);
  const lightMin = mins('light') + mins('sleeping') + mins('asleep');
  const deepMin = mins('deep');
  const remMin = mins('rem');
  return {
    asleepMin: lightMin + deepMin + remMin,
    awakeMin: mins('awake') + mins('out_of_bed'),
    lightMin,
    deepMin,
    remMin,
    bedtime: hhmm(kept[0].s),
    wake: hhmm(Math.max(...kept.map((x) => x.e))),
  };
}

/**
 * Steps in one daily file. "Samsung Health" files count each step once and are summed as they are. Health Sync's
 * "Health Connect" files hold every app's records, so the same steps come in twice, in one of two layouts seen so far:
 * - each record written twice, with the same time and count: every identical row is counted once;
 * - otherwise, the watch (via Samsung Health) on whole minutes and the phone at other seconds: when both kinds are
 *   there in earnest, only the whole-minute rows are counted. The watch has one row a minute, so when two rows share
 *   a whole minute the smaller is a phone row that landed on :00 by chance, and only the larger is counted.
 * A phone writing alone puts about one row in sixty on a whole minute by chance, so the whole-minute rule only
 * applies when those rows are a real share of the file (by rows and by steps), not a stray few.
 * Samsung Health may also write the day so far as one running total at 00:00:00; next to other rows, that total and
 * the other rows count the same steps, so the larger of the two is taken.
 * Checked against Samsung Health's own files: usually within a few percent.
 */
export function countSteps(rows: Row[], healthConnect: boolean): number {
  const steps = (rs: Row[]) => rs.map((r) => num(r.Steps)).filter((n) => n > 0).reduce((a, b) => a + b, 0);
  if (!healthConnect) return steps(rows);
  const seen = new Set<string>();
  const unique = rows.filter((r) => {
    const key = `${String(r.Date ?? '').trim()}|${String(r.Steps ?? '').trim()}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  // Many identical rows: the file has each record twice.
  if (rows.length - unique.length >= rows.length * 0.2) return steps(unique);
  const time = (r: Row) => String(r.Date ?? '').trim();
  const dayTotal = unique.filter((r) => /\s00:00:00$/.test(time(r)));
  const rest = unique.filter((r) => !/\s00:00:00$/.test(time(r)));
  if (dayTotal.length === 1 && rest.length) return Math.max(steps(dayTotal), countIntraday(rest, steps));
  return countIntraday(unique, steps);
}

function countIntraday(rows: Row[], steps: (rs: Row[]) => number): number {
  const isWhole = (r: Row) => /:00$/.test(String(r.Date ?? '').trim());
  const whole = rows.filter(isWhole);
  const other = rows.filter((r) => !isWhole(r));
  if (!whole.length || !other.length) return steps(rows);
  // A watch and a phone counting the same walks: many whole-minute rows, adding up to a similar number of steps.
  const watchAndPhone = whole.length >= rows.length * 0.2 && steps(whole) >= steps(other) * 0.5;
  if (!watchAndPhone) return steps(rows);
  // One watch row a minute: a second row on the same whole minute is the phone's, landed there by chance.
  const perMinute = new Map<string, number>();
  for (const r of whole) {
    const key = String(r.Date ?? '').trim();
    perMinute.set(key, Math.max(perMinute.get(key) ?? 0, steps([r])));
  }
  return [...perMinute.values()].reduce((a, b) => a + b, 0);
}

export function energy(row: Row | undefined): Energy | null {
  if (!row) return null;
  const active = Math.round(num(row['Active calories']) || 0);
  const resting = Math.round(num(row['Resting calories']) || 0);
  const total = Math.round(num(row['Total calories']) || 0) || active + resting;
  return active || resting || total ? { active, resting, total } : null;
}

export function workout(row: Row): Workout {
  const minutes = Math.round((num(row['Active time']) || num(row['Elapsed time']) || 0) / 60);
  return {
    type: (row['Activity name'] || row['Activity type'] || 'Workout').replace(/_/g, ' ').toLowerCase(),
    start: row.Date ?? '',
    minutes,
    km: Math.round((num(row['Distance (miles)']) || 0) * 1.609344 * 100) / 100,
    kcal: Math.round(num(row['Calories (kcal)']) || 0),
    steps: Math.round(num(row.Steps) || 0),
    avgHr: Math.round(num(row['Average heart rate']) || 0),
    maxHr: Math.round(num(row['Max heart rate']) || 0),
  };
}

export class HealthSync {
  private folders: { at: number; ids: Partial<Record<Kind, string>> } | null = null;

  constructor(private readonly google: Google) {}

  /** Finds the Health Sync folders (cached for an hour). */
  private async folderIds(): Promise<Partial<Record<Kind, string>>> {
    if (this.folders && Date.now() - this.folders.at < 3_600_000) return this.folders.ids;
    const found = await this.google.listFiles("name contains 'Health Sync' and mimeType = 'application/vnd.google-apps.folder' and trashed = false", 'name', 50);
    const ids: Partial<Record<Kind, string>> = {};
    for (const [kind, label] of Object.entries(FOLDERS) as [Kind, string][]) {
      const f = found.find((x) => x.name.trim().toLowerCase() === `health sync ${label}`.toLowerCase());
      if (f) ids[kind] = f.id;
    }
    this.folders = { at: Date.now(), ids };
    return ids;
  }

  /** True when at least one Health Sync folder exists in Drive. */
  async available(): Promise<boolean> {
    return Object.keys(await this.folderIds()).length > 0;
  }

  /**
   * Rows of the daily file for `kind` on `day` (YYYY-MM-DD), or null if there is none. Daily files are named
   * "<Type> 2026.11.08[ 00:00:00] Samsung Health.csv" or "… Health Connect.csv" (Samsung Health is preferred);
   * weekly ("45-2026") and range ("2026.10.09-2026.11.08") files are skipped.
   */
  private async daily(kind: Kind, day: string): Promise<Row[] | null> {
    return (await this.dailyFile(kind, day))?.rows ?? null;
  }

  /** A day's files in a folder ("Sleep 2026.12.05 …"), newest first; not the 30-day "… 2026.11.05-2026.12.05 …" ones. */
  private async dayFiles(kind: Kind, day: string): Promise<{ id: string; name: string }[]> {
    const folder = (await this.folderIds())[kind];
    if (!folder) return [];
    const prefix = `${FOLDERS[kind]} ${hsDate(day)}`;
    return (await this.google.listFiles(`'${folder}' in parents and name contains '${prefix}' and trashed = false`, 'modifiedTime desc', 20)).filter(
      (f) => f.name.startsWith(prefix) && f.name.endsWith('.csv') && !f.name.startsWith(`${prefix}-`),
    );
  }

  /** Like daily(), and whether the file came from Health Connect (all apps mixed) rather than Samsung Health. */
  private async dailyFile(kind: Kind, day: string): Promise<{ rows: Row[]; healthConnect: boolean } | null> {
    const files = await this.dayFiles(kind, day);
    const file = files.find((f) => f.name.includes('Samsung Health')) ?? files[0];
    if (!file) return null;
    return { rows: parseCsv(await this.google.downloadText(file.id)), healthConnect: !file.name.includes('Samsung Health') };
  }

  /**
   * Sleep started on a day. Samsung Health writes one file per sleep session, named by when it started ("Sleep
   * <day> 01.00 …", "… 03.30 …", "… 06.00 …" after waking in the night), so all of them are read; reading one gave
   * only the last part of the night. Without Samsung Health files, the day's Health Connect file (never both: they
   * hold the same sleep).
   */
  private async sleepRows(day: string): Promise<Row[] | null> {
    const files = await this.dayFiles('sleep', day);
    const samsung = files.filter((f) => f.name.includes('Samsung Health'));
    const read = samsung.length ? samsung : files.slice(0, 1);
    if (!read.length) return null;
    return (await Promise.all(read.map(async (f) => parseCsv(await this.google.downloadText(f.id))))).flat();
  }

  private async workouts(day: string): Promise<Workout[]> {
    const folder = (await this.folderIds()).activities;
    if (!folder) return [];
    const files = await this.google.listFiles(`'${folder}' in parents and name contains '${hsDate(day)}' and trashed = false`, 'name', 20);
    const csvs = files.filter((f) => f.name.endsWith('Samsung Health.csv'));
    const rows = await Promise.all(csvs.map(async (f) => parseCsv(await this.google.downloadText(f.id))));
    return rows.flat().map(workout);
  }

  async day(day: string): Promise<DaySummary> {
    const dayBefore = new Date(Date.parse(`${day}T12:00:00Z`) - 864e5).toISOString().slice(0, 10);
    const [steps, heart, oxygen, weight, workouts, sleepToday, sleepBefore, energyRows] = await Promise.all([
      this.dailyFile('steps', day),
      this.daily('heart', day),
      this.daily('oxygen', day),
      this.daily('weight', day),
      this.workouts(day),
      this.sleepRows(day),
      this.sleepRows(dayBefore),
      this.daily('energy', day),
    ]);
    const values = (rows: Row[] | null, col: string) => (rows ?? []).map((r) => num(r[col])).filter((n) => n > 0);
    const hr = values(heart, 'Heart rate').filter((n) => n >= 30 && n <= 230);
    const o2 = values(oxygen, 'Oxygen saturation');
    const avg = (xs: number[]) => Math.round(xs.reduce((a, b) => a + b, 0) / xs.length);
    const weighIns = (weight ?? []).map(weighIn).filter((w): w is WeighIn => !!w);
    return {
      day,
      steps: steps ? countSteps(steps.rows, steps.healthConnect) : null,
      heart: hr.length ? { avg: avg(hr), min: Math.min(...hr), max: Math.max(...hr) } : null,
      oxygen: o2.length ? { avg: avg(o2), min: Math.min(...o2) } : null,
      weight: weighIns.at(-1) ?? null,
      workouts,
      sleep: sleepToday || sleepBefore ? sleepNight([...(sleepBefore ?? []), ...(sleepToday ?? [])], day) : null,
      energy: energy(energyRows?.at(-1)),
    };
  }

  /** The most recent scale reading in the Weight folder. */
  async latestWeighIn(): Promise<WeighIn | null> {
    const folder = (await this.folderIds()).weight;
    if (!folder) return null;
    const files = await this.google.listFiles(`'${folder}' in parents and name contains '.csv' and trashed = false`, 'modifiedTime desc', 5);
    // Daily files ("Weight 2026.11.08 …") rather than weekly/monthly summaries.
    const dailyFile = files.find((f) => /\d{4}\.\d{2}\.\d{2}/.test(f.name)) ?? files[0];
    if (!dailyFile) return null;
    const rows = parseCsv(await this.google.downloadText(dailyFile.id)).map(weighIn).filter((w): w is WeighIn => !!w);
    return rows.at(-1) ?? null;
  }
}

const dur = (min: number) => t(`${Math.floor(min / 60)}h ${String(min % 60).padStart(2, '0')}m`, `${Math.floor(min / 60)} ชม. ${String(min % 60).padStart(2, '0')} นาที`);

export function formatDay(s: DaySummary): string {
  const parts: string[] = [];
  if (s.sleep) {
    const z = s.sleep;
    parts.push(
      t(
        `slept ${dur(z.asleepMin)} (${z.bedtime}–${z.wake}${z.deepMin || z.remMin ? `; deep ${dur(z.deepMin)}, REM ${dur(z.remMin)}, light ${dur(z.lightMin)}` : ''}; awake ${z.awakeMin} min${z.score ? `; score ${z.score}` : ''})`,
        `นอนหลับ ${dur(z.asleepMin)} (${z.bedtime}–${z.wake}${z.deepMin || z.remMin ? `; หลับลึก ${dur(z.deepMin)}, REM ${dur(z.remMin)}, หลับตื้น ${dur(z.lightMin)}` : ''}; ตื่นระหว่างคืน ${z.awakeMin} นาที${z.score ? `; คะแนนการนอน ${z.score}` : ''})`,
      ),
    );
  }
  if (s.steps !== null) parts.push(t(`${s.steps.toLocaleString('en-US')} steps`, `เดิน ${s.steps.toLocaleString('en-US')} ก้าว`));
  if (s.heart) parts.push(t(`heart rate avg ${s.heart.avg} (lowest ${s.heart.min}, highest ${s.heart.max}) bpm`, `อัตราการเต้นของหัวใจเฉลี่ย ${s.heart.avg} (ต่ำสุด ${s.heart.min}, สูงสุด ${s.heart.max}) bpm`));
  if (s.oxygen) parts.push(t(`SpO2 avg ${s.oxygen.avg}% (lowest ${s.oxygen.min}%)`, `SpO2 เฉลี่ย ${s.oxygen.avg}% (ต่ำสุด ${s.oxygen.min}%)`));
  if (s.weight) {
    const w = s.weight;
    parts.push(
      t(
        `weighed ${w.kg} kg${w.bodyFatPct ? `, body fat ${w.bodyFatPct.toFixed(1)}%` : ''}${w.skeletalMuscleKg ? `, skeletal muscle ${w.skeletalMuscleKg.toFixed(1)} kg` : ''}${w.bmr ? `, scale BMR ${w.bmr} kcal` : ''}`,
        `น้ำหนัก ${w.kg} kg${w.bodyFatPct ? `, ไขมัน ${w.bodyFatPct.toFixed(1)}%` : ''}${w.skeletalMuscleKg ? `, กล้ามเนื้อ ${w.skeletalMuscleKg.toFixed(1)} kg` : ''}${w.bmr ? `, BMR จากเครื่องชั่ง ${w.bmr} kcal` : ''}`,
      ),
    );
  }
  for (const w of s.workouts) {
    parts.push(
      t(
        `workout: ${w.type} ${w.minutes} min${w.km ? `, ${w.km} km` : ''}${w.kcal ? `, ${w.kcal} kcal` : ''}${w.avgHr ? `, avg HR ${w.avgHr}` : ''}`,
        `ออกกำลังกาย: ${w.type} ${w.minutes} นาที${w.km ? `, ${w.km} km` : ''}${w.kcal ? `, ${w.kcal} kcal` : ''}${w.avgHr ? `, หัวใจเฉลี่ย ${w.avgHr} bpm` : ''}`,
      ),
    );
  }
  if (s.energy)
    parts.push(
      t(
        `burned ${s.energy.total} kcal (${s.energy.active} active${s.energy.resting ? `, ${s.energy.resting} resting` : ''})`,
        `เผาผลาญ ${s.energy.total} kcal (ตอนเคลื่อนไหว ${s.energy.active}${s.energy.resting ? `, ตอนพัก ${s.energy.resting}` : ''})`,
      ),
    );
  const x = s.extra;
  if (x) {
    if (x.restingHr) parts.push(t(`resting HR ${x.restingHr} bpm`, `ชีพจรขณะพัก ${x.restingHr} bpm`));
    if (x.hrv) parts.push(`HRV ${x.hrv} ms`);
    if (x.respiratory) parts.push(t(`breathing ${x.respiratory}/min`, `หายใจ ${x.respiratory} ครั้ง/นาที`));
    if (x.stress) parts.push(t(`stress ${x.stress}`, `ความเครียด ${x.stress}`));
    if (x.floors) parts.push(t(`${x.floors} floors`, `ขึ้นบันได ${x.floors} ชั้น`));
    if (x.waterMl) parts.push(t(`water ${x.waterMl} ml`, `ดื่มน้ำ ${x.waterMl} ml`));
    if (x.vo2max) parts.push(`VO₂ max ${x.vo2max}`);
    if (x.bloodPressure) parts.push(t(`blood pressure ${x.bloodPressure.systolic}/${x.bloodPressure.diastolic}`, `ความดัน ${x.bloodPressure.systolic}/${x.bloodPressure.diastolic}`));
    if (x.food?.kcal) {
      const items = `${x.food.items.slice(0, 6).map((i) => i.name).join(', ')}${x.food.items.length > 6 ? ', …' : ''}`;
      parts.push(t(`ate ${x.food.kcal} kcal (Samsung Health food log: ${items})`, `กินไป ${x.food.kcal} kcal (บันทึกอาหารใน Samsung Health: ${items})`));
    }
  }
  return `${s.day}: ${parts.length ? parts.join('; ') : t('no watch data', 'ไม่มีข้อมูลจากนาฬิกา')}`;
}
