import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DaySummary, Energy, HealthSync } from './healthsync';
import { localDay } from './time';

/**
 * Totals of a finished day confirmed by an export from the phone (Health Connect's, or Samsung Health's own). They
 * win over what Health Sync's files said, which are sometimes written before the day's last data is in.
 */
export interface Confirmed {
  steps?: number;
  energy?: Energy;
  /**
   * Set when the calories are Samsung Health's own (its "Download personal data" export): the watch's measurement.
   * A Health Connect export only has Google Fit's estimate, so it doesn't replace them.
   */
  energyFrom?: 'samsung';
}

/** One day of health data as stored in data/healthdb.json. */
export type DayRecord = Partial<Omit<DaySummary, 'day'>> & { source?: string; confirmed?: Confirmed };

/**
 * A day with its confirmed totals applied. Health Sync's calorie figure adds up every app's records as they stood at
 * its last upload (workouts several times over, the end of the day often missing), so the export's total wins.
 */
export function applyConfirmed<T extends { steps?: number | null; energy?: Energy | null }>(rec: T, confirmed: Confirmed | undefined): T {
  if (!confirmed) return rec;
  const out = { ...rec };
  if (confirmed.steps != null) out.steps = confirmed.steps;
  if (confirmed.energy) out.energy = confirmed.energy;
  return out;
}

interface Db {
  version: 1;
  days: Record<string, DayRecord>;
  imports: { file: string; at: string; days: number; from: string; to: string }[];
}

const hasData = (r: DayRecord) =>
  r.steps != null || !!r.heart || !!r.oxygen || !!r.weight || !!r.workouts?.length || !!r.sleep || !!r.energy || !!(r.extra && Object.keys(r.extra).length);

/**
 * Long-term health history: every day the bot has seen from Health Sync, plus everything imported from a
 * Samsung Health export. Kept separate from store.json because it can grow to years of days.
 */
export class HealthDb {
  private db: Db = { version: 1, days: {}, imports: [] };
  private file: string | null;

  constructor(dir: string | null) {
    this.file = dir ? join(dir, 'healthdb.json') : null;
    if (dir && this.file) {
      mkdirSync(dir, { recursive: true });
      try {
        this.db = { ...this.db, ...JSON.parse(readFileSync(this.file, 'utf8')) };
      } catch {
        // No history yet.
      }
    }
  }

  private save() {
    if (!this.file) return;
    writeFileSync(`${this.file}.tmp`, JSON.stringify(this.db));
    renameSync(`${this.file}.tmp`, this.file);
  }

  get(day: string): DayRecord | undefined {
    return this.db.days[day];
  }

  /**
   * Merges data for days. `overwrite` replaces fields that are already there (live Health Sync data);
   * otherwise only missing fields are filled (imports never overwrite what the bot saw itself).
   */
  merge(records: Record<string, DayRecord>, overwrite: boolean) {
    for (const [day, rec] of Object.entries(records)) {
      if (!hasData(rec)) continue;
      const old = this.db.days[day] ?? {};
      const clean = Object.fromEntries(Object.entries(rec).filter(([, v]) => v != null && !(Array.isArray(v) && !v.length)));
      const merged: DayRecord = overwrite ? { ...old, ...clean } : { ...clean, ...Object.fromEntries(Object.entries(old).filter(([, v]) => v != null)) };
      // Extras (HRV, stress, floors…) merge field by field, so a later import can add a reading the day was missing.
      if (old.extra && rec.extra) merged.extra = overwrite ? { ...old.extra, ...rec.extra } : { ...rec.extra, ...old.extra };
      this.db.days[day] = applyConfirmed(merged, merged.confirmed);
    }
    this.save();
  }

  /** Records confirmed totals for finished days and applies them. Returns how many days changed. */
  confirm(totals: Record<string, Confirmed>): number {
    let changed = 0;
    for (const [day, c] of Object.entries(totals)) {
      if (c.steps == null && !c.energy) continue;
      const old = this.db.days[day] ?? {};
      const keepEnergy = old.confirmed?.energyFrom === 'samsung' && c.energyFrom !== 'samsung';
      const confirmed: Confirmed = { ...old.confirmed, ...c, ...(keepEnergy ? { energy: old.confirmed!.energy, energyFrom: 'samsung' as const } : {}) };
      if (!confirmed.energyFrom) delete confirmed.energyFrom;
      const next = applyConfirmed({ ...old, confirmed }, confirmed);
      if (next.steps !== old.steps || JSON.stringify(next.energy) !== JSON.stringify(old.energy)) changed++;
      this.db.days[day] = next;
    }
    this.save();
    return changed;
  }

  noteImport(file: string, days: string[]) {
    const sorted = [...days].sort();
    this.db.imports.push({ file, at: new Date().toISOString(), days: days.length, from: sorted[0] ?? '', to: sorted.at(-1) ?? '' });
    this.save();
  }

  imports() {
    return this.db.imports;
  }

  /** Days with data between `from` and `to` (inclusive, YYYY-MM-DD), oldest first. */
  range(from: string, to: string): [string, DayRecord][] {
    return Object.entries(this.db.days)
      .filter(([d]) => d >= from && d <= to)
      .sort(([a], [b]) => a.localeCompare(b));
  }

  get size(): number {
    return Object.keys(this.db.days).length;
  }
}

export function toSummary(day: string, r: DayRecord | undefined): DaySummary {
  return {
    day,
    steps: r?.steps ?? null,
    heart: r?.heart ?? null,
    oxygen: r?.oxygen ?? null,
    weight: r?.weight ?? null,
    workouts: r?.workouts ?? [],
    sleep: r?.sleep ?? null,
    energy: r?.energy ?? null,
    ...(r?.extra ? { extra: r.extra } : {}),
  };
}

/** Live Health Sync data when there is some, else the stored history; recent days are saved as they are seen. */
export class HealthData {
  constructor(
    readonly db: HealthDb,
    readonly sync: HealthSync | null,
  ) {}

  async day(day: string): Promise<DaySummary> {
    if (this.sync) {
      const live = await this.sync.day(day);
      const { day: _d, ...rec } = live;
      if (hasData(rec)) {
        this.db.merge({ [day]: { ...rec, source: 'healthsync' } }, true);
        return applyConfirmed(live, this.db.get(day)?.confirmed);
      }
    }
    return toSummary(day, this.db.get(day));
  }

  /** The last `n` days including today, oldest first. */
  async lastDays(n: number, now: Date, timeZone: string): Promise<DaySummary[]> {
    const days = Array.from({ length: n }, (_, i) => localDay(new Date(now.getTime() - (n - 1 - i) * 864e5), timeZone));
    return Promise.all(days.map((d) => this.day(d)));
  }
}

export type Group = 'week' | 'month';

/** ISO-ish week key (Monday start) or month key for a day. */
export function groupKey(day: string, group: Group): string {
  if (group === 'month') return day.slice(0, 7);
  const d = new Date(`${day}T12:00:00Z`);
  const monday = new Date(d.getTime() - ((d.getUTCDay() + 6) % 7) * 864e5);
  return `week of ${monday.toISOString().slice(0, 10)}`;
}

/** Averages and totals per week or month, for long-term trends. */
export function history(rows: [string, DayRecord][], group: Group): string {
  if (!rows.length) return 'No health history for that period.';
  const buckets = new Map<string, DayRecord[]>();
  for (const [day, r] of rows) {
    const k = groupKey(day, group);
    buckets.set(k, [...(buckets.get(k) ?? []), r]);
  }
  const avg = (xs: number[]) => (xs.length ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length) : null);
  const lines = [...buckets].map(([k, rs]) => {
    const steps = avg(rs.map((r) => r.steps).filter((x): x is number => x != null && x > 0));
    const sleep = avg(rs.map((r) => r.sleep?.asleepMin).filter((x): x is number => !!x));
    const lowHr = avg(rs.map((r) => r.heart?.min).filter((x): x is number => !!x));
    const kcal = avg(rs.map((r) => r.energy?.total).filter((x): x is number => !!x && x > 800));
    const weights = rs.map((r) => r.weight?.kg).filter((x): x is number => !!x);
    const workouts = rs.flatMap((r) => r.workouts ?? []);
    const hrv = avg(rs.map((r) => r.extra?.hrv).filter((x): x is number => !!x));
    const stress = avg(rs.map((r) => r.extra?.stress).filter((x): x is number => !!x));
    const eaten = avg(rs.map((r) => r.extra?.food?.kcal).filter((x): x is number => !!x));
    const parts = [
      steps != null ? `avg ${steps.toLocaleString('en-US')} steps/day` : '',
      sleep != null ? `avg sleep ${Math.floor(sleep / 60)}h ${String(sleep % 60).padStart(2, '0')}m` : '',
      lowHr != null ? `avg lowest heart rate ${lowHr} bpm` : '',
      kcal != null ? `avg ${kcal} kcal burned/day` : '',
      weights.length ? `weight ${weights[0]}→${weights.at(-1)} kg` : '',
      workouts.length ? `${workouts.length} workouts, ${workouts.reduce((n, w) => n + w.minutes, 0)} min, ${workouts.reduce((n, w) => n + w.kcal, 0)} kcal` : '',
      hrv != null ? `avg HRV ${hrv} ms` : '',
      stress != null ? `avg stress ${stress}` : '',
      eaten != null ? `avg ${eaten} kcal eaten/day (logged days)` : '',
    ].filter(Boolean);
    return `${k} (${rs.length} days): ${parts.join('; ') || 'no data'}`;
  });
  return lines.join('\n');
}
