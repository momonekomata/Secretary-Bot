import { BudgetExceeded } from './agent';
import { archiveUsage, type Briefings } from './briefings';
import type { Channels } from './channel';
import type { CommandReply } from './commands';
import type { Config } from './config';
import { existsSync } from 'node:fs';
import { importHealthConnect } from './healthconnect';
import { reminderTimes, windowClosingText, windowOpenText } from './fasting';
import type { HealthData } from './healthdb';
import { lang, t } from './i18n';
import type { JapaneseDaily } from './japanese';
import { isDoneOn, nextTime, reminderMessage } from './reminders';
import type { Store } from './store';
import { localClock, parseHHMM } from './time';
import { resolveCity } from './tools';
import { airQuality, aqiCategory } from './weather';
import { fetchWaniKani } from './wanikani';
import { inflight } from './inflight';
import { weeklyInsights } from './patterns';
import type { Commute } from './commute';
import { backupDoneText, backupDue, backupProblem, runBackup } from './backup';
import type { Google } from './google';
import { DEFAULT_REVIEW_COUNT, MAX_REVIEW_TIMES, scheduledReview, type Reviews } from './review';

export function nudgeText(lessons: number, reviews: number, level: number): string | null {
  if (!lessons && !reviews) return null;
  if (lang() === 'th') {
    const th = [reviews ? `รีวิว ${reviews} ข้อ` : '', lessons ? `บทเรียน ${lessons} บท` : ''].filter(Boolean).join(' และ');
    return `🔥 ภารกิจประจำวัน: มี${th} รออยู่ใน WaniKani (เลเวล ${level}) がんばって！`;
  }
  const parts = [reviews ? `${reviews} review${reviews === 1 ? '' : 's'}` : '', lessons ? `${lessons} lesson${lessons === 1 ? '' : 's'}` : '']
    .filter(Boolean)
    .join(' and ');
  return `🔥 Daily quest: you have ${parts} waiting on WaniKani (level ${level}). がんばって！`;
}

export { reminderText } from './reminders';

/** The once-a-day air quality alert. */
export function aqiAlertText(city: string, usAqi: number, pm25: number): string {
  const cat = aqiCategory(usAqi);
  return t(
    `😷 Air quality alert for ${city}: US AQI ${usAqi} (${cat.label}), PM2.5 ${pm25.toFixed(1)} µg/m³.\n${cat.advice}`,
    `😷 แจ้งเตือนคุณภาพอากาศที่ ${city}: US AQI ${usAqi} (${cat.label}) PM2.5 ${pm25.toFixed(1)} µg/m³\n${cat.advice}`,
  );
}

/** A job that runs once a day at a local time, optionally only on one weekday. */
export interface DailyJob {
  key: string;
  /** "HH:MM", or "" to disable. */
  at: string;
  /** "sun".."sat", or undefined for every day. */
  weekday?: string;
  run(): Promise<void>;
}

/** Jobs fire at most this long after their time, so a restart at 23:00 doesn't send the 08:00 briefing. */
const GRACE_MINUTES = 90;

export function isDue(job: DailyJob, now: Date, timeZone: string, lastRanOn: string | undefined): boolean {
  const at = parseHHMM(job.at);
  if (at === null) return false;
  const clock = localClock(now, timeZone);
  if (job.weekday && job.weekday !== clock.weekday) return false;
  if (lastRanOn === clock.day) return false;
  const mins = clock.hour * 60 + clock.minute;
  return mins >= at && mins < at + GRACE_MINUTES;
}

export class Scheduler {
  private timer?: NodeJS.Timeout;
  private running = new Set<string>();
  private commuteAt = 0;
  readonly jobs: DailyJob[];

  constructor(
    private readonly cfg: Config,
    private readonly store: Store,
    private readonly channels: Channels,
    private readonly briefings: Briefings | null,
    private readonly log: (...a: unknown[]) => void = console.log,
    private readonly japanese: JapaneseDaily | null = null,
    private readonly health: HealthData | null = null,
    private readonly reviews: Reviews | null = null,
    private readonly google: Google | null = null,
    private readonly commute: Commute | null = null,
  ) {
    this.jobs = this.buildJobs();
  }

  private async broadcast(make: (chatKey: string) => Promise<string | CommandReply | null>) {
    for (const chat of this.cfg.notifyChats) {
      try {
        const made = await make(chat);
        if (!made) continue;
        if (typeof made === 'string') await this.channels.send(chat, made);
        else await this.channels.sendReply(chat, made);
      } catch (e) {
        const msg = e instanceof BudgetExceeded ? e.message : t(`Scheduled message failed: ${(e as Error).message}`, `ส่งข้อความตามเวลาไม่สำเร็จ: ${(e as Error).message}`);
        this.log(`Job for ${chat} failed:`, (e as Error).message);
        await this.channels.send(chat, msg).catch(() => undefined);
      }
    }
  }

  private buildJobs(): DailyJob[] {
    const s = this.cfg.schedule;
    const store = this.store;
    const b = this.briefings;
    const jobs: DailyJob[] = [
      {
        key: 'cleanup',
        at: s.cleanup,
        run: async () => {
          const backup = archiveUsage(this.store, this.cfg.dataDir, this.cfg.billing.retentionDays, new Date());
          if (!backup) return;
          const days = this.cfg.billing.retentionDays;
          const caption = t(
            `🧹 Nightly cleanup: archived ${backup.rows} usage log rows older than ${days} days.`,
            `🧹 เก็บกวาดประจำคืน: เก็บบันทึกการใช้งานที่เก่ากว่า ${days} วันไว้ในไฟล์สำรองแล้ว ${backup.rows} แถว`,
          );
          for (const chat of this.cfg.notifyChats) await this.channels.sendFile(chat, backup.name, backup.data, caption).catch(() => undefined);
        },
      },
    ];
    if (b) {
      jobs.push(
        { key: 'weather', at: s.weather, run: () => this.broadcast(() => b.weatherReport()) },
        { key: 'briefing', at: s.briefing, run: () => this.broadcast((chat) => b.morning(chat)) },
        { key: 'weekend', at: s.weekend, weekday: s.weekendDay, run: () => this.broadcast(() => b.weekendPlanner()) },
        // The daily quiz on lessons due, at the time set with /quiz daily (read each tick, so a change applies at once).
        {
          key: 'quiz',
          get at() {
            return store.settings().quizTime ?? '';
          },
          run: () => this.broadcast((chat) => b.quiz(chat)),
        },
        // On the bot's own birthday (character sheet), a message in character, after the morning briefing.
        { key: 'birthday', at: s.briefing || '08:00', run: () => this.broadcast(() => b.birthday()) },
        // Email is read once (into the first chat); every chat gets its own budget warnings.
        { key: 'money', at: s.money, run: () => this.broadcast((chat) => b.moneyCheck(chat, chat === this.cfg.notifyChats[0])) },
        // Google Cloud credit running low (read from the bill's BigQuery export, when a credit amount is saved).
        {
          key: 'cloud-credit',
          at: s.money,
          run: async () => {
            const w = await b.creditWarning();
            if (w) await this.broadcast(async () => w);
          },
        },
      );
    }
    // WaniKani reviews that start by themselves (/review daily 12:00 20:00 5): one job per saved time, read each tick.
    const reviews = this.reviews;
    if (reviews) {
      for (let i = 0; i < MAX_REVIEW_TIMES; i++) {
        jobs.push({
          key: `review-${i}`,
          get at() {
            return store.settings().reviewTimes?.[i] ?? '';
          },
          run: () => this.broadcast((chat) => scheduledReview(reviews, chat, store.settings().reviewCount ?? DEFAULT_REVIEW_COUNT)),
        });
      }
    }
    // Intermittent fasting: when the eating window opens and 30 minutes before it closes (read each tick, like the
    // quiz, so a new plan applies at once; the time comes from the first chat with a plan).
    const fastPlan = () => this.cfg.notifyChats.map((c) => store.fasting(c).plan).find((p) => p?.reminders && p.windowStart);
    jobs.push(
      {
        key: 'fast-open',
        get at() {
          return reminderTimes(fastPlan()).open;
        },
        run: () => this.broadcast(async (chat) => windowOpenText(store.fasting(chat), store.food(chat), new Date(), this.cfg.timezone)),
      },
      {
        key: 'fast-closing',
        get at() {
          return reminderTimes(fastPlan()).closing;
        },
        run: () => this.broadcast(async (chat) => windowClosingText(store.fasting(chat), new Date(), this.cfg.timezone)),
      },
    );
    const health = this.health;
    if (health?.sync) {
      // Nightly: save the last few days from Health Sync into the long-term history.
      jobs.push({ key: 'healthdb', at: s.cleanup || '03:00', run: async () => void (await health.lastDays(3, new Date(), this.cfg.timezone)) });
    }
    if (health && existsSync(this.cfg.healthConnectDir)) {
      // Nightly, once the NAS folder is mounted: the newest Health Connect export in it fills in the health history.
      jobs.push({
        key: 'healthconnect',
        at: s.cleanup || '03:00',
        run: async () => {
          const r = importHealthConnect(this.cfg.healthConnectDir, health.db, this.cfg.timezone);
          this.log(`Health Connect: ${r.days} days read from ${r.file}`);
        },
      });
    }
    // Encrypted backup to Google Drive: checked daily, made when the last good one is old enough, so a NAS that
    // was off on the day catches up the next morning. Failures go to the first chat.
    const google = this.google;
    if (google && this.cfg.backup.password) {
      jobs.push({
        key: 'backup',
        at: this.cfg.backup.time,
        run: async () => {
          const problem = backupProblem(this.cfg.backup, google);
          if (problem) return this.log(`Backup skipped: ${problem}`);
          const previous = store.settings().backup;
          if (!backupDue(previous, new Date(), this.cfg.backup.everyDays)) return;
          const r = await runBackup({ google, dataDir: this.cfg.dataDir, cfg: this.cfg.backup, previous });
          store.updateSettings({ backup: r });
          this.log(r.ok ? `Backup: ${r.name}, ${r.files} files, ${r.bytes} bytes` : `Backup failed: ${r.error}`);
          const first = this.cfg.notifyChats[0];
          if (!r.ok && first) await this.channels.send(first, backupDoneText(r)).catch(() => undefined);
        },
      });
    }
    // Weekly: patterns across sleep, steps, spending and food that weren't mentioned in the last 4 weeks (none: no message).
    jobs.push({
      key: 'insights',
      at: s.insights,
      weekday: s.insightsDay,
      run: () => this.broadcast(async (chat) => weeklyInsights(store, this.health?.db ?? null, chat, new Date(), this.cfg.timezone)),
    });
    const jp = this.japanese;
    if (jp) jobs.push({ key: 'japanese', at: s.japanese, run: () => this.broadcast((chat) => jp.daily(chat)) });
    if (s.nudgeHour !== '' && this.cfg.wanikaniToken) {
      jobs.push({
        key: 'nudge',
        at: `${s.nudgeHour.padStart(2, '0')}:00`,
        run: async () => {
          const wk = await fetchWaniKani(this.cfg.wanikaniToken);
          const text = nudgeText(wk.lessonsAvailable, wk.reviewsAvailable, wk.level);
          if (text) await this.broadcast(async () => text);
        },
      });
    }
    return jobs;
  }

  start(everyMs = 30_000) {
    this.timer = setInterval(() => void this.tick(), everyMs);
    void this.tick();
  }

  stop() {
    clearInterval(this.timer);
  }

  async tick(now = new Date()) {
    const tz = this.cfg.timezone;
    for (const r of this.store.takeDueReminders(now)) {
      const next = nextTime(r, now, tz);
      if (next) this.store.rescheduleReminder(r, next, !!r.untilDone && localClock(next, tz).day !== localClock(now, tz).day);
      if (r.untilDone && isDoneOn(r, localClock(now, tz).day)) continue; // already done today
      const m = reminderMessage(r);
      await this.channels.send(r.chatKey, m.text, m.buttons).catch((e) => this.log(`Reminder #${r.id} failed:`, (e as Error).message));
    }
    const day = localClock(now, this.cfg.timezone).day;
    for (const job of this.jobs) {
      if (this.running.has(job.key) || !isDue(job, now, this.cfg.timezone, this.store.ranOn(`job:${job.key}`))) continue;
      this.store.markRan(`job:${job.key}`, day); // mark first so a failure can't cause a retry storm
      this.running.add(job.key);
      inflight
        .track(`job ${job.key}`, job.run())
        .catch((e) => this.log(`Job ${job.key} failed:`, (e as Error).message))
        .finally(() => this.running.delete(job.key));
    }
    // Time-to-leave alerts: calendar events with a place, checked every 5 minutes.
    const first = this.cfg.notifyChats[0];
    if (this.commute && first && !this.running.has('commute') && now.getTime() - this.commuteAt >= 5 * 60_000) {
      this.commuteAt = now.getTime();
      this.running.add('commute');
      const commute = this.commute;
      void inflight
        .track(
          'commute',
          commute.check(now).then(async (alerts) => {
            for (const a of alerts) await this.channels.send(first, a);
          }),
        )
        .catch((e) => this.log('Commute check failed:', (e as Error).message))
        .finally(() => this.running.delete('commute'));
    }
    if (!this.running.has('weight')) {
      this.running.add('weight');
      await this.syncWeight(now)
        .catch((e) => this.log('Weight sync failed:', (e as Error).message))
        .finally(() => this.running.delete('weight'));
    }
    if (this.cfg.notifyChats.length && !this.running.has('aqi')) {
      this.running.add('aqi');
      await this.aqiAlert(now)
        .catch((e) => this.log('AQI check failed:', (e as Error).message))
        .finally(() => this.running.delete('aqi'));
    }
  }

  private lastWeightSync = 0;

  /** Hourly: copies new smart-scale weigh-ins from Health Sync into the weight history (for BMI and targets). */
  async syncWeight(now: Date) {
    const sync = this.health?.sync;
    if (!sync || !this.cfg.notifyChats.length || now.getTime() - this.lastWeightSync < 3_600_000) return;
    this.lastWeightSync = now.getTime();
    const w = await sync.latestWeighIn();
    if (!w) return;
    for (const chat of this.cfg.notifyChats) {
      if (!this.store.weights(chat).some((x) => x.day === w.day && x.kg === w.kg)) this.store.logWeight(chat, w.day, w.kg);
    }
  }

  private lastAqiCheck = 0;

  /** Checks air quality hourly and alerts once a day when US AQI passes AQI_ALERT_THRESHOLD. */
  private async aqiAlert(now: Date) {
    const threshold = this.cfg.weather.aqiAlert;
    if (threshold === null || now.getTime() - this.lastAqiCheck < 3_600_000) return;
    const day = localClock(now, this.cfg.timezone).day;
    if (this.store.ranOn('aqi-alert') === day) return;
    this.lastAqiCheck = now.getTime();
    const city = await resolveCity(this.store, this.cfg.weather.defaultCity);
    const aq = await airQuality(city);
    if (aq.usAqi <= threshold) return;
    this.store.markRan('aqi-alert', day);
    const text = aqiAlertText(city.name, aq.usAqi, aq.pm25);
    for (const chat of this.cfg.notifyChats) await this.channels.send(chat, text).catch(() => undefined);
  }
}
