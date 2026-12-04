import { spawn } from 'node:child_process';
import { createReadStream, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { createInterface } from 'node:readline';
import type { Google } from './google';
import type { Confirmed, DayRecord, HealthDb } from './healthdb';
import { splitCsvLine, type Workout } from './healthsync';
import { t } from './i18n';
import { localDay } from './time';

/**
 * Imports a Samsung Health "Download personal data" export (a folder of CSVs such as
 * com.samsung.shealth.tracker.pedometer_day_summary.<time>.csv, usually zipped or RAR'd and uploaded to Drive)
 * into the health history database. Files are read line by line, so even years of data fit in little memory.
 */

/** Data type of an export file: "tracker.pedometer_day_summary", "weight", "sleep", ... */
export function exportType(file: string): string | null {
  const m = /^com\.samsung\.(?:shealth|health)\.(.+?)\.\d{6,}\.csv$/.exec(basename(file));
  return m ? m[1] : null;
}

/** The "com.samsung.shealth.tracker.pedometer_day_summary,6313005,32" line before the header. */
export function isBanner(line: string): boolean {
  const cells = splitCsvLine(line.replace(/^\uFEFF/, '')).filter((c, i, all) => c !== '' || i < all.length - 1);
  return /^com\.samsung\./.test(cells[0] ?? '') && cells.length <= 5 && /^\d+$/.test(cells[1] ?? '');
}

/** Column name without its "com.samsung.health.weight." prefix. */
const shortName = (c: string) => c.replace(/^\uFEFF/, '').split('.').pop()!.trim();

/** "UTC+0700" → minutes. */
function offsetMinutes(s: string | undefined): number | null {
  const m = /UTC([+-])(\d{2}):?(\d{2})/.exec(s ?? '');
  return m ? (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) : null;
}

/** A Samsung timestamp ("2024-04-17 05:13:22.291", UTC) or epoch ms, as epoch ms. */
function toMs(v: string | undefined): number {
  if (!v) return NaN;
  if (/^\d{12,}$/.test(v)) return Number(v);
  return Date.parse(`${v.trim().replace(' ', 'T')}${/[zZ]|[+-]\d\d:?\d\d$/.test(v) ? '' : 'Z'}`);
}

type R = Record<string, string>;

const EXERCISE_TYPES: Record<string, string> = {
  '1001': 'walking',
  '1002': 'running',
  '11007': 'cycling',
  '13001': 'hiking',
  '14001': 'swimming',
  '15005': 'treadmill',
  '15006': 'elliptical',
  '10007': 'weight training',
  '0': 'custom workout',
};

const STAGES: Record<string, 'awake' | 'light' | 'deep' | 'rem'> = { '40001': 'awake', '40002': 'light', '40003': 'deep', '40004': 'rem' };

export interface ImportReport {
  file: string;
  /** Per data type; columns and a sample time value are kept to explain a type that gave no days. */
  types: Record<string, { rows: number; days: number; columns?: string[]; sample?: string }>;
  skipped: string[];
  days: number;
  from: string;
  to: string;
  /** Most recent height in the export, for the body profile. */
  latestHeightCm?: number;
  /** Days whose steps or calories were changed to Samsung Health's own figures. */
  corrected?: number;
}

/**
 * Samsung Health's own steps and calories for the finished days of an export (every day before `exportDay`, the day
 * the export was made, which is still running). These are the numbers the Samsung Health app shows, so they replace
 * whatever the history has for those days.
 */
export function samsungTotals(records: Record<string, DayRecord>, exportDay: string): Record<string, Confirmed> {
  const totals: Record<string, Confirmed> = {};
  for (const [day, rec] of Object.entries(records)) {
    if (day >= exportDay) continue;
    const c: Confirmed = {};
    if (rec.steps != null && rec.steps > 0) c.steps = rec.steps;
    if (rec.energy && rec.energy.total > 0 && rec.energy.resting > 0) Object.assign(c, { energy: rec.energy, energyFrom: 'samsung' });
    if (c.steps != null || c.energy) totals[day] = c;
  }
  return totals;
}

/** Per-day accumulator while reading. */
type Acc = DayRecord & {
  _hr?: { sum: number; n: number };
  _o2?: { sum: number; n: number };
  _stages?: Record<string, number>;
  /** Running averages for extras (hrv, respiratory, stress). */
  _avg?: Record<string, { sum: number; n: number }>;
};

class Days {
  map = new Map<string, Acc>();
  get(day: string) {
    let d = this.map.get(day);
    if (!d) this.map.set(day, (d = {}));
    return d;
  }
}

export class SamsungImporter {
  constructor(
    private readonly timeZone: string,
    private readonly log: (...a: unknown[]) => void = () => undefined,
  ) {}

  /** Local day of a row: time offset column when present, else the bot's time zone. */
  private day(ms: number, row: R): string {
    const off = offsetMinutes(row.time_offset);
    if (!Number.isFinite(ms)) return '';
    return off === null ? localDay(new Date(ms), this.timeZone) : new Date(ms + off * 60_000).toISOString().slice(0, 10);
  }

  private hhmm(ms: number, row: R): string {
    const off = offsetMinutes(row.time_offset) ?? 0;
    return new Date(ms + off * 60_000).toISOString().slice(11, 16);
  }

  /**
   * Reads one export CSV. The first line is usually a banner such as "com.samsung.health.weight,6313008,3"
   * (sometimes with a trailing comma, or after a byte-order mark), then the header.
   */
  async readFile(path: string, onRow: (row: R) => void): Promise<{ rows: number; columns: string[]; sample: string }> {
    const rl = createInterface({ input: createReadStream(path, 'utf8'), crlfDelay: Infinity });
    let header: string[] | null = null;
    let n = 0;
    let sample = '';
    for await (const raw of rl) {
      const line = raw.replace(/^\uFEFF/, '');
      if (!line.trim()) continue;
      if (!header) {
        if (isBanner(line)) continue;
        header = splitCsvLine(line).map(shortName);
        continue;
      }
      const cells = splitCsvLine(line);
      const row: R = {};
      header.forEach((h, i) => {
        if (h && cells[i] !== undefined && cells[i] !== '') row[h] = cells[i];
      });
      if (!sample) sample = row.start_time ?? row.day_time ?? row.create_time ?? row.end_time ?? '';
      onRow(row);
      n++;
    }
    return { rows: n, columns: header ?? [], sample };
  }

  /** Reads every recognised CSV under `dir` into per-day records. */
  async importDir(
    dir: string,
    onFile?: (index: number, count: number, type: string) => void,
  ): Promise<{ records: Record<string, DayRecord>; report: Omit<ImportReport, 'file'> }> {
    const days = new Days();
    const types: ImportReport['types'] = {};
    const skipped: string[] = [];
    const files: string[] = [];
    this.jsons = new Map();
    const walk = (d: string) => {
      for (const name of readdirSync(d)) {
        const p = join(d, name);
        if (statSync(p).isDirectory()) walk(p);
        else if (name.endsWith('.csv')) files.push(p);
        else if (name.endsWith('.json')) this.jsons.set(name, p);
      }
    };
    walk(dir);

    const usable = files.filter((f) => {
      const t = exportType(f);
      return t && this.handler(t, new Days());
    }).length;
    let index = 0;
    for (const file of files) {
      const type = exportType(file);
      const handler = type ? this.handler(type, days) : null;
      if (!type || !handler) {
        skipped.push(basename(file));
        continue;
      }
      onFile?.(++index, usable, type);
      const seen = new Set<string>();
      const { rows, columns, sample } = await this.readFile(file, (row) => {
        const d = handler(row);
        if (d) seen.add(d);
      });
      types[type] = { rows: (types[type]?.rows ?? 0) + rows, days: (types[type]?.days ?? 0) + seen.size, columns, sample };
      this.log(`Imported ${rows} rows from ${basename(file)}`);
    }

    // Finish averages and sleep stages.
    const records: Record<string, DayRecord> = {};
    for (const [day, d] of days.map) {
      const { _hr, _o2, _stages, _avg, ...rec } = d;
      for (const [k, v] of Object.entries(_avg ?? {})) {
        if (v.n) rec.extra = { ...(rec.extra ?? {}), [k]: Math.round((v.sum / v.n) * 10) / 10 };
      }
      if (_hr?.n) rec.heart = { ...(rec.heart ?? { min: 0, max: 0 }), avg: Math.round(_hr.sum / _hr.n) };
      if (_o2?.n) rec.oxygen = { avg: Math.round(_o2.sum / _o2.n), min: rec.oxygen?.min ?? 0 };
      if (_stages && rec.sleep) {
        rec.sleep.lightMin = Math.round(_stages.light ?? 0);
        rec.sleep.deepMin = Math.round(_stages.deep ?? 0);
        rec.sleep.remMin = Math.round(_stages.rem ?? 0);
        rec.sleep.awakeMin = Math.round(_stages.awake ?? rec.sleep.awakeMin);
        const staged = rec.sleep.lightMin + rec.sleep.deepMin + rec.sleep.remMin;
        if (staged > 0) rec.sleep.asleepMin = staged;
      }
      rec.source = 'samsung-export';
      if (day >= '2000-01-01') records[day] = rec; // a row with an empty time lands on 1970
    }
    const sorted = Object.keys(records).sort();
    const latestHeightCm = [...sorted].reverse().map((d) => records[d].extra?.heightCm).find((h) => !!h);
    return {
      records,
      report: { types, skipped, days: sorted.length, from: sorted[0] ?? '', to: sorted.at(-1) ?? '', ...(latestHeightCm ? { latestHeightCm } : {}) },
    };
  }

  /** JSON side files of the export (by file name): some types keep their readings there, not in the CSV. */
  private jsons = new Map<string, string>();

  /**
   * HRV readings: Samsung keeps them in a "binning_data" JSON file next to the CSV (or inline in "custom").
   * Returns the average RMSSD (or SDNN) in ms, or null.
   */
  private hrvFromRow(row: R): number | null {
    for (const cell of [row.binning_data, row.custom]) {
      if (!cell) continue;
      let data: unknown;
      try {
        if (/^\s*[[{]/.test(cell)) data = JSON.parse(cell);
        else {
          const path = this.jsons.get(basename(cell)) ?? this.jsons.get(`${basename(cell)}.json`);
          if (!path) continue;
          data = JSON.parse(readFileSync(path, 'utf8'));
        }
      } catch {
        continue;
      }
      for (const key of ['rmssd', 'hrv', 'heart_rate_variability', 'sdnn']) {
        const values = collectNumbers(data, key).filter((v) => v > 0 && v < 400);
        if (values.length) return values.reduce((a, b) => a + b, 0) / values.length;
      }
    }
    return null;
  }

  /** Returns a row handler for a data type (returning the day it touched), or null when the type isn't used. */
  private handler(type: string, days: Days): ((row: R) => string | null) | null {
    // ".raw" files repeat readings that the main file of the type already has.
    if (type.endsWith('.raw')) return null;
    const n = (v: string | undefined) => (v === undefined ? NaN : Number(v));
    const dayOf = (row: R, ...cols: string[]) => {
      for (const c of cols) {
        const ms = toMs(row[c]);
        if (Number.isFinite(ms)) return c === 'day_time' ? new Date(ms).toISOString().slice(0, 10) : this.day(ms, row);
      }
      return '';
    };

    if (/step_daily_trend|pedometer_day_summary/.test(type)) {
      return (row) => {
        const day = dayOf(row, 'day_time', 'create_time');
        const steps = n(row.step_count ?? row.count);
        if (!day || !(steps >= 0)) return null;
        const d = days.get(day);
        d.steps = Math.max(d.steps ?? 0, Math.round(steps)); // several sources per day: keep the combined (largest)
        return day;
      };
    }
    if (/calories_burned\.details/.test(type)) {
      return (row) => {
        const day = dayOf(row, 'day_time', 'create_time');
        const active = n(row.active_calorie);
        const resting = n(row.rest_calorie);
        if (!day || !(active >= 0)) return null;
        const d = days.get(day);
        const total = Math.round((active || 0) + (resting || 0) + (n(row.tef_calorie) || 0));
        if (!d.energy || total > d.energy.total) d.energy = { active: Math.round(active || 0), resting: Math.round(resting || 0), total };
        return day;
      };
    }
    if (type === 'weight' || type.endsWith('.weight')) {
      return (row) => {
        const ms = toMs(row.start_time ?? row.create_time);
        const day = this.day(ms, row);
        const kg = n(row.weight);
        if (!day || !(kg > 0)) return null;
        const opt = (v: string | undefined) => (n(v) > 0 ? Math.round(n(v) * 10) / 10 : undefined);
        days.get(day).weight = {
          day,
          time: this.hhmm(ms, row),
          kg: Math.round(kg * 10) / 10,
          bodyFatPct: opt(row.body_fat),
          skeletalMuscleKg: opt(row.skeletal_muscle_mass),
          waterKg: opt(row.total_body_water),
          bmr: opt(row.basal_metabolic_rate),
        };
        return day;
      };
    }
    if (/(^|\.)heart_rate$/.test(type)) {
      return (row) => {
        const day = dayOf(row, 'start_time', 'create_time');
        const hr = n(row.heart_rate);
        if (!day || !(hr >= 30 && hr <= 230)) return null;
        const d = days.get(day);
        d._hr = { sum: (d._hr?.sum ?? 0) + hr, n: (d._hr?.n ?? 0) + 1 };
        const lo = n(row.min) >= 30 ? n(row.min) : hr;
        const hi = n(row.max) >= 30 ? n(row.max) : hr;
        d.heart = { avg: 0, min: Math.min(d.heart?.min || Infinity, lo), max: Math.max(d.heart?.max ?? 0, hi) };
        return day;
      };
    }
    if (/oxygen_saturation|spo2/.test(type)) {
      return (row) => {
        const day = dayOf(row, 'start_time', 'create_time');
        const v = n(row.spo2 ?? row.oxygen_saturation);
        if (!day || !(v > 50 && v <= 100)) return null;
        const d = days.get(day);
        d._o2 = { sum: (d._o2?.sum ?? 0) + v, n: (d._o2?.n ?? 0) + 1 };
        d.oxygen = { avg: 0, min: Math.min(d.oxygen?.min || Infinity, v) };
        return day;
      };
    }
    // Extras: the first column that exists wins (exports differ between app versions).
    const pick = (row: R, cols: string[]) => {
      for (const c of cols) if (row[c] !== undefined && Number.isFinite(n(row[c]))) return n(row[c]);
      return NaN;
    };
    const average = (key: 'hrv' | 'respiratory' | 'stress', cols: string[], ok: (v: number) => boolean) => (row: R) => {
      const day = dayOf(row, 'start_time', 'create_time');
      const v = pick(row, cols);
      if (!day || !ok(v)) return null;
      const d = days.get(day);
      d._avg = { ...(d._avg ?? {}), [key]: { sum: (d._avg?.[key]?.sum ?? 0) + v, n: (d._avg?.[key]?.n ?? 0) + 1 } };
      return day;
    };
    if (/(^|\.)hrv$/.test(type)) {
      const direct = average('hrv', ['rmssd', 'hrv', 'sdnn', 'heart_rate_variability', 'value'], (v) => v > 0 && v < 400);
      return (row) => {
        const day = direct(row);
        if (day) return day;
        const v = this.hrvFromRow(row);
        return v === null ? null : direct({ ...row, rmssd: String(v) });
      };
    }
    if (/respiratory_rate$/.test(type)) return average('respiratory', ['respiratory_rate', 'average', 'rate', 'value'], (v) => v > 3 && v < 60);
    if (/(^|\.)stress$/.test(type)) return average('stress', ['score', 'stress', 'value'], (v) => v >= 0 && v <= 100);
    if (/floors_climbed$/.test(type)) {
      return (row) => {
        const day = dayOf(row, 'start_time', 'create_time');
        const v = pick(row, ['floor', 'floors', 'count']);
        if (!day || !(v > 0)) return null;
        const d = days.get(day);
        d.extra = { ...(d.extra ?? {}), floors: Math.round((d.extra?.floors ?? 0) + v) };
        return day;
      };
    }
    if (/water_intake$/.test(type)) {
      return (row) => {
        const day = dayOf(row, 'start_time', 'create_time');
        const v = pick(row, ['amount', 'water', 'volume']);
        if (!day || !(v > 0)) return null;
        const d = days.get(day);
        d.extra = { ...(d.extra ?? {}), waterMl: Math.round((d.extra?.waterMl ?? 0) + v) };
        return day;
      };
    }
    if (/blood_pressure$/.test(type)) {
      return (row) => {
        const day = dayOf(row, 'start_time', 'create_time');
        const sys = pick(row, ['systolic']);
        const dia = pick(row, ['diastolic']);
        if (!day || !(sys > 50 && dia > 30)) return null;
        const d = days.get(day);
        d.extra = { ...(d.extra ?? {}), bloodPressure: { systolic: Math.round(sys), diastolic: Math.round(dia) } };
        return day;
      };
    }
    if (/(^|\.)height$/.test(type)) {
      return (row) => {
        const day = dayOf(row, 'start_time', 'create_time');
        const v = pick(row, ['height']);
        if (!day || !(v > 50 && v < 260)) return null;
        const d = days.get(day);
        d.extra = { ...(d.extra ?? {}), heightCm: Math.round(v * 10) / 10 };
        return day;
      };
    }
    if (/food_intake$/.test(type)) {
      const MEALS: Record<string, string> = {
        '100001': 'breakfast',
        '100002': 'lunch',
        '100003': 'dinner',
        '100004': 'snack',
        '100005': 'snack',
        '100006': 'snack',
      };
      return (row) => {
        const day = dayOf(row, 'start_time', 'create_time');
        const kcal = pick(row, ['calorie', 'kcal', 'calories']);
        if (!day || !(kcal >= 0)) return null;
        const d = days.get(day);
        const items = [...(d.extra?.food?.items ?? []), { name: (row.name ?? row.food_name ?? 'food').slice(0, 80), kcal: Math.round(kcal), meal: MEALS[row.meal_type ?? ''] ?? 'meal' }];
        d.extra = { ...(d.extra ?? {}), food: { kcal: items.reduce((s, i) => s + i.kcal, 0), items } };
        return day;
      };
    }
    if (type === 'sleep') {
      return (row) => {
        const s = toMs(row.start_time);
        const e = toMs(row.end_time);
        if (!(e > s)) return null;
        const day = this.day(e, row); // the night belongs to the morning you woke up
        const d = days.get(day);
        const min = Math.round((e - s) / 60_000);
        const prev = d.sleep;
        d.sleep = {
          asleepMin: (prev?.asleepMin ?? 0) + min,
          awakeMin: prev?.awakeMin ?? 0,
          lightMin: 0,
          deepMin: 0,
          remMin: 0,
          bedtime: prev?.bedtime ?? this.hhmm(s, row),
          wake: this.hhmm(e, row),
          score: n(row.sleep_score) > 0 ? Math.round(n(row.sleep_score)) : prev?.score,
        };
        return day;
      };
    }
    if (type === 'sleep_stage') {
      return (row) => {
        const s = toMs(row.start_time);
        const e = toMs(row.end_time);
        const stage = STAGES[row.stage ?? ''];
        if (!(e > s) || !stage) return null;
        const day = this.day(e, row);
        const d = days.get(day);
        d._stages = { ...(d._stages ?? {}), [stage]: (d._stages?.[stage] ?? 0) + (e - s) / 60_000 };
        return day;
      };
    }
    if (type === 'exercise') {
      return (row) => {
        const ms = toMs(row.start_time);
        const day = this.day(ms, row);
        if (!day) return null;
        const w: Workout = {
          type: EXERCISE_TYPES[row.exercise_type ?? ''] ?? (row.exercise_custom_type || `exercise ${row.exercise_type ?? ''}`.trim()),
          start: `${day} ${this.hhmm(ms, row)}`,
          minutes: Math.round((n(row.duration) || 0) / 60_000),
          km: Math.round((n(row.distance) || 0) / 10) / 100,
          kcal: Math.round(n(row.calorie) || 0),
          steps: Math.round(n(row.count) || 0),
          avgHr: Math.round(n(row.mean_heart_rate) || 0),
          maxHr: Math.round(n(row.max_heart_rate) || 0),
        };
        if (w.minutes <= 0) return null;
        const d = days.get(day);
        d.workouts = [...(d.workouts ?? []), w];
        return day;
      };
    }
    return null;
  }
}

export interface ExtractOptions {
  /** Stop when no file has come out for this long (default 10 minutes). */
  idleMs?: number;
  /** Stop after this long in total (default 60 minutes). */
  timeoutMs?: number;
  /** Called with the number of CSV files unpacked so far. */
  onFile?: (count: number) => void;
}

/**
 * Unpacks only the CSV files of a .zip or .rar (a Samsung Health export also holds tens of thousands of small
 * JSON files and images the importer doesn't read; writing them all to a NAS disk can take very long).
 * Uses unar, falling back to bsdtar; both are in the Docker image.
 */
export function extract(archive: string, outDir: string, opts: ExtractOptions = {}): Promise<void> {
  const idleMs = opts.idleMs ?? 10 * 60_000;
  const timeoutMs = opts.timeoutMs ?? 60 * 60_000;
  const run = (cmd: string, args: string[]) =>
    new Promise<void>((resolve, reject) => {
      const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
      let err = '';
      let count = 0;
      let stopped: string | null = null;
      const stop = (why: string) => {
        stopped = why;
        p.kill('SIGKILL');
      };
      const total = setTimeout(
        () => stop(t(`Unpacking took longer than ${Math.round(timeoutMs / 60_000)} minutes and was stopped.`, `แตกไฟล์นานเกิน ${Math.round(timeoutMs / 60_000)} นาที เลยหยุดไว้ก่อน`)),
        timeoutMs,
      );
      const stalled = () => stop(t(`Unpacking stalled (no file for ${Math.round(idleMs / 60_000)} minutes) and was stopped.`, `แตกไฟล์ค้าง (ไม่มีไฟล์ใหม่เลย ${Math.round(idleMs / 60_000)} นาที) เลยหยุดไว้ก่อน`));
      let idle = setTimeout(stalled, idleMs);
      // Both tools print one line per unpacked file (unar on stdout, bsdtar -v on stderr).
      const onOutput = (d: Buffer) => {
        const files = String(d).split('\n').filter((l) => /\.(csv|json)\b/i.test(l)).length;
        if (!files) return;
        count += files;
        clearTimeout(idle);
        idle = setTimeout(stalled, idleMs);
        opts.onFile?.(count);
      };
      p.stdout.on('data', onOutput);
      p.stderr.on('data', (d: Buffer) => {
        err += d;
        onOutput(d);
      });
      const done = () => {
        clearTimeout(total);
        clearTimeout(idle);
      };
      p.on('error', (e) => {
        done();
        reject(e);
      });
      p.on('close', (code) => {
        done();
        if (stopped) reject(new TimeoutError(stopped));
        else if (code === 0) resolve();
        else reject(new Error(`${cmd} failed: ${err.slice(-200)}`));
      });
    });
  // -nr: don't unpack archives inside the archive; '*.csv' matches CSVs in any folder.
  // HRV readings live in small JSON files (jsons/com.samsung.health.hrv/…), so those come too.
  return run('unar', ['-f', '-nr', '-o', outDir, archive, '*.csv', HRV_JSON]).catch((e) => {
    if (e instanceof TimeoutError) throw e;
    return run('bsdtar', ['-xvf', archive, '-C', outDir, '--include', '*.csv', '--include', HRV_JSON]);
  });
}

const HRV_JSON = '*health.hrv*.json';

class TimeoutError extends Error {}

/** All numbers stored under `key` anywhere inside parsed JSON. */
function collectNumbers(data: unknown, key: string, out: number[] = []): number[] {
  if (Array.isArray(data)) for (const x of data) collectNumbers(x, key, out);
  else if (data && typeof data === 'object') {
    for (const [k, v] of Object.entries(data)) {
      if (k.toLowerCase() === key && Number.isFinite(Number(v)) && v !== null && v !== '') out.push(Number(v));
      else if (typeof v === 'object') collectNumbers(v, key, out);
    }
  }
  return out;
}

export interface ImportOptions {
  log?: (...a: unknown[]) => void;
  /** Progress messages for the user (already throttled for the noisy steps). */
  progress?: (message: string) => void;
  /** Minimum gap between repeated progress messages of the same step. */
  progressEveryMs?: number;
}

/** Finds the newest Samsung Health export archive in Drive, imports it, and reports what was found. */
export async function importFromDrive(google: Google, db: HealthDb, timeZone: string, opts: ImportOptions = {}): Promise<ImportReport> {
  const log = opts.log ?? console.log;
  const every = opts.progressEveryMs ?? 60_000;
  let lastProgress = 0;
  /** Logs the English text; the user gets it in their language. */
  const step = (en: string, th: string, throttled = false) => {
    log(en);
    if (throttled && Date.now() - lastProgress < every) return;
    lastProgress = Date.now();
    opts.progress?.(t(en, th));
  };
  const mb = (b: number) => Math.round(b / 1e6);
  const files = await google.listFiles(
    "(name contains 'samsung_health' or name contains 'samsunghealth' or name contains 'Samsung Health') and (name contains '.rar' or name contains '.zip') and trashed = false",
    'modifiedTime desc',
    5,
  );
  const file = files[0];
  if (!file)
    throw new Error(
      t('No Samsung Health export (.zip or .rar with "samsung_health" in its name) found in Google Drive.', 'ไม่พบไฟล์ส่งออกของ Samsung Health (.zip หรือ .rar ที่มีคำว่า "samsung_health" ในชื่อ) ใน Google Drive'),
    );
  const work = mkdtempSync(join(tmpdir(), 'sb-shealth-'));
  try {
    step(`📦 Found ${file.name}. Downloading from Google Drive…`, `📦 เจอไฟล์ ${file.name} แล้ว กำลังดาวน์โหลดจาก Google Drive…`);
    const archive = join(work, file.name.endsWith('.zip') ? 'export.zip' : 'export.rar');
    const bytes = await google.downloadToFile(file.id, archive, {
      onProgress: (b, total) => step(`⬇️ Downloaded ${mb(b)}${total ? ` of ${mb(total)}` : ''} MB…`, `⬇️ ดาวน์โหลดแล้ว ${mb(b)}${total ? ` จาก ${mb(total)}` : ''} MB…`, true),
    });
    step(`📂 Downloaded ${mb(bytes)} MB. Unpacking…`, `📂 ดาวน์โหลดเสร็จแล้ว ${mb(bytes)} MB กำลังแตกไฟล์…`);
    const out = join(work, 'out');
    await extract(archive, out, { onFile: (n) => step(`📂 Unpacking… ${n} data file${n === 1 ? '' : 's'} so far`, `📂 กำลังแตกไฟล์… ได้ไฟล์ข้อมูลแล้ว ${n} ไฟล์`, true) });
    rmSync(archive, { force: true });
    step('📖 Unpacked. Reading your health data…', '📖 แตกไฟล์เสร็จแล้ว กำลังอ่านข้อมูลสุขภาพ…');
    const label = (type: string) => type.replace(/^tracker\./, '').replace(/[._]/g, ' ');
    const { records, report } = await new SamsungImporter(timeZone, log).importDir(out, (i, n, type) =>
      step(`📖 Reading ${i} of ${n}: ${label(type)}…`, `📖 กำลังอ่านไฟล์ที่ ${i} จาก ${n}: ${label(type)}…`, true),
    );
    db.merge(records, false);
    const made = new Date(file.modifiedTime || Date.now());
    const corrected = db.confirm(samsungTotals(records, localDay(Number.isFinite(made.getTime()) ? made : new Date(), timeZone)));
    db.noteImport(file.name, Object.keys(records));
    return { file: file.name, ...report, corrected };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

export function formatReport(r: ImportReport, dbDays: number): string {
  const types = Object.entries(r.types)
    .sort(([, a], [, b]) => b.days - a.days)
    .map(([type, v]) => {
      const line = t(`• ${type}: ${v.rows.toLocaleString('en-US')} rows, ${v.days} days`, `• ${type}: ${v.rows.toLocaleString('en-US')} แถว, ${v.days} วัน`);
      // Explain a type that was read but gave no days, so the importer can be adjusted to this export.
      if (v.days || !v.rows || !v.columns) return line;
      const columns = `${v.columns.slice(0, 10).join(', ')}${v.columns.length > 10 ? ', …' : ''}`;
      return t(
        `${line}\n   columns: ${columns}${v.sample ? `\n   first time value: ${v.sample}` : ''}`,
        `${line}\n   คอลัมน์: ${columns}${v.sample ? `\n   ค่าเวลาแรก: ${v.sample}` : ''}`,
      );
    });
  const skipped = `${r.skipped.slice(0, 12).join(', ')}${r.skipped.length > 12 ? ', …' : ''}`;
  return [
    t(`📦 Imported ${r.file}`, `📦 นำเข้า ${r.file} แล้ว`),
    r.days
      ? t(`${r.days} days of data, ${r.from} to ${r.to}. The history now covers ${dbDays} days.`, `ข้อมูล ${r.days} วัน ตั้งแต่ ${r.from} ถึง ${r.to} ตอนนี้ประวัติครอบคลุม ${dbDays} วัน`)
      : t('No usable data found.', 'ไม่พบข้อมูลที่ใช้ได้'),
    r.corrected
      ? t(`Steps or calories corrected to Samsung Health's own figures on ${r.corrected} days.`, `แก้ไขก้าวเดินหรือแคลอรี่ให้ตรงกับ Samsung Health แล้ว ${r.corrected} วัน`)
      : '',
    ...types,
    r.skipped.length ? t(`Not used (${r.skipped.length} files): ${skipped}`, `ไม่ได้ใช้ (${r.skipped.length} ไฟล์): ${skipped}`) : '',
  ]
    .filter(Boolean)
    .join('\n');
}

/** The one import that may run at a time, in the background. */
export class ImportJob {
  running: { startedAt: number; stage: string; done: Promise<void> } | null = null;

  /**
   * Starts `run` in the background. Progress and the final report go to `notify`.
   * Returns false when an import is already running.
   */
  start(run: (progress: (m: string) => void) => Promise<string>, notify: (text: string) => Promise<void>, timeoutMs = 45 * 60_000): boolean {
    if (this.running) return false;
    const state = { startedAt: Date.now(), stage: '', done: Promise.resolve() };
    this.running = state;
    const progress = (m: string) => {
      state.stage = m;
      void notify(m).catch(() => undefined);
    };
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(t(`The import took longer than ${Math.round(timeoutMs / 60_000)} minutes and was stopped.`, `การนำเข้าใช้เวลานานเกิน ${Math.round(timeoutMs / 60_000)} นาที เลยหยุดไว้ก่อน`))),
        timeoutMs,
      );
    });
    state.done = Promise.race([run(progress), timeout])
      .then((report) => notify(report))
      .catch((e) => {
        const msg = (e as Error).message;
        return notify(t(`❌ The health import failed: ${msg}\nYou can try again with /healthimport.`, `❌ นำเข้าข้อมูลสุขภาพไม่สำเร็จ: ${msg}\nลองใหม่ได้ด้วย /healthimport`));
      })
      .catch(() => undefined)
      .finally(() => {
        clearTimeout(timer);
        this.running = null;
      });
    return true;
  }

  status(): string {
    if (!this.running) return t('No health import is running.', 'ไม่มีการนำเข้าข้อมูลสุขภาพที่กำลังทำอยู่');
    const min = Math.max(0, Math.round((Date.now() - this.running.startedAt) / 60_000));
    const stage = this.running.stage || t('starting', 'กำลังเริ่ม');
    return t(`📦 A health import is running (started ${min} min ago). Last step: ${stage}`, `📦 กำลังนำเข้าข้อมูลสุขภาพ (เริ่มเมื่อ ${min} นาทีที่แล้ว) ขั้นตอนล่าสุด: ${stage}`);
  }
}

export const healthImport = new ImportJob();
