import type { CalendarEvent, Google } from './google';
import { t } from './i18n';
import type { Maps, TravelMode } from './maps';
import { TRAVEL_MODES } from './maps';
import type { Store } from './store';
import { localClock, localDay } from './time';

/**
 * "Time to leave" alerts: for calendar events with a place in the next few hours, the travel time with live traffic
 * (Google Maps Routes API) from where the user is, and a message about 10 minutes before they need to set off.
 * From: the location shared in the last 3 hours, else the saved starting address (/commute from ...).
 */

export interface CommuteSettings {
  /** Address or place name to start from when no recent location was shared. */
  from?: string;
  mode?: TravelMode;
  /** Minutes to spare on top of the travel time. */
  bufferMin?: number;
  off?: boolean;
}

export const DEFAULT_BUFFER_MIN = 10;
/** Alert this long before the time to leave. */
const HEADS_UP_MIN = 10;
const LOOK_AHEAD_MS = 4 * 3_600_000;
const RECENT_LOCATION_MS = 3 * 3_600_000;

/** Online meetings and calls have nowhere to travel to. */
export function isOnline(location: string): boolean {
  return /https?:\/\/|\bzoom\b|meet\.google|teams\.microsoft|\bteams\b|webex|\bonline\b|ออนไลน์|\bline call\b|discord/i.test(location);
}

export function cleanMode(v: unknown): TravelMode | undefined {
  const s = String(v ?? '').trim().toUpperCase().replace(/[\s-]+/g, '_');
  const alias: Record<string, TravelMode> = { CAR: 'DRIVE', DRIVING: 'DRIVE', TAXI: 'DRIVE', WALKING: 'WALK', BIKE: 'BICYCLE', CYCLING: 'BICYCLE', PUBLIC: 'TRANSIT', TRAIN: 'TRANSIT', BUS: 'TRANSIT', BTS: 'TRANSIT', MRT: 'TRANSIT', MOTORBIKE: 'TWO_WHEELER', MOTORCYCLE: 'TWO_WHEELER', SCOOTER: 'TWO_WHEELER' };
  if ((TRAVEL_MODES as readonly string[]).includes(s)) return s as TravelMode;
  return alias[s];
}

const MODE_WORDS: Record<TravelMode, [string, string]> = {
  DRIVE: ['by car', 'โดยรถยนต์'],
  WALK: ['on foot', 'เดินเท้า'],
  BICYCLE: ['by bike', 'โดยจักรยาน'],
  TRANSIT: ['by public transport', 'โดยขนส่งสาธารณะ'],
  TWO_WHEELER: ['by motorbike', 'โดยมอเตอร์ไซค์'],
};

const hhmm = (ms: number, tz: string) => {
  const c = localClock(new Date(ms), tz);
  return `${String(c.hour).padStart(2, '0')}:${String(c.minute).padStart(2, '0')}`;
};

export function leaveText(e: CalendarEvent, minutes: number, km: number, leaveAt: number, now: number, s: CommuteSettings, tz: string): string {
  const mode = s.mode ?? 'DRIVE';
  const [en, th] = MODE_WORDS[mode];
  const traffic = mode === 'DRIVE' || mode === 'TWO_WHEELER' ? t(' with current traffic', ' ตามสภาพจราจรตอนนี้') : '';
  const start = hhmm(Date.parse(e.start), tz);
  const where = e.location ? ` (${e.location})` : '';
  if (now >= leaveAt)
    return t(
      `⏰ Leave now for "${e.summary}" at ${start}${where}: it's ${minutes} min ${en}${traffic}, ${km} km.`,
      `⏰ ควรออกเดินทางตอนนี้เลยสำหรับ "${e.summary}" เวลา ${start}${where}: ใช้เวลา ${minutes} นาที${th}${traffic} ระยะ ${km} กม.`,
    );
  const spare = s.bufferMin ?? DEFAULT_BUFFER_MIN;
  return t(
    `🚗 Leave by ${hhmm(leaveAt, tz)} for "${e.summary}" at ${start}${where}: ${minutes} min ${en}${traffic}, ${km} km${spare ? `, plus ${spare} min to spare` : ''}.`,
    `🚗 ออกเดินทางภายใน ${hhmm(leaveAt, tz)} สำหรับ "${e.summary}" เวลา ${start}${where}: ${minutes} นาที${th}${traffic} ระยะ ${km} กม.${spare ? ` เผื่อเวลาไว้ ${spare} นาที` : ''}`,
  );
}

export class Commute {
  /** Travel times already asked for, per event, so Maps is asked again only every 10-30 minutes. */
  private routes = new Map<string, { at: number; minutes: number; km: number }>();

  constructor(
    private readonly store: Store,
    private readonly google: Google | null,
    private readonly maps: Maps | null,
    private readonly timeZone: string,
    private readonly log: (...a: unknown[]) => void = console.log,
  ) {}

  settings(): CommuteSettings {
    return this.store.settings().commute ?? {};
  }

  /** Where to start from now: a location shared in the last 3 hours, else the saved address. */
  origin(now: Date): string | { lat: number; lon: number } | null {
    const loc = this.store.settings().lastLocation;
    if (loc && now.getTime() - Date.parse(loc.at) <= RECENT_LOCATION_MS) return { lat: loc.lat, lon: loc.lon };
    return this.settings().from || null;
  }

  /** Why alerts can't run, or null when they can. */
  problem(now = new Date()): string | null {
    if (!this.maps) return t('Needs a Google Maps key (GOOGLE_MAPS_API_KEY, with the Routes API on).', 'ต้องมีคีย์ Google Maps (GOOGLE_MAPS_API_KEY และเปิด Routes API)');
    if (!this.google?.has('calendar')) return t('Needs Google Calendar connected.', 'ต้องเชื่อมต่อ Google Calendar');
    if (this.settings().off) return t('Turned off (/commute on to turn it back on).', 'ปิดอยู่ (/commute on เพื่อเปิด)');
    if (!this.origin(now))
      return t(
        'Tell me where you usually start from: /commute from <address>, or share your location in the chat.',
        'บอกจุดเริ่มต้นที่คุณมักออกเดินทาง: /commute from <ที่อยู่> หรือแชร์ตำแหน่งในแชท',
      );
    return null;
  }

  /** The alerts due now (to send to the first chat). Each event is alerted once. */
  async check(now: Date): Promise<string[]> {
    if (this.problem(now)) return [];
    const origin = this.origin(now)!;
    const s = this.settings();
    const events = await this.google!.events(now, new Date(now.getTime() + LOOK_AHEAD_MS), 15);
    const out: string[] = [];
    for (const e of events) {
      if (!e.location || isOnline(e.location) || e.start.length <= 10) continue; // no place, online, or all-day
      const start = Date.parse(e.start);
      if (!(start > now.getTime())) continue;
      const key = `commute:${e.id ?? e.summary}:${e.start}`;
      if (this.store.ranOn(key)) continue;
      const untilMin = (start - now.getTime()) / 60_000;
      let r = this.routes.get(key);
      if (!r || now.getTime() - r.at > (untilMin > 90 ? 30 : 10) * 60_000) {
        const got = await this.maps!.route(origin, e.location, s.mode ?? 'DRIVE').catch((err) => {
          this.log(`Commute: no route to "${e.location}": ${(err as Error).message}`);
          return null;
        });
        if (!got) continue;
        r = { at: now.getTime(), ...got };
        this.routes.set(key, r);
      }
      // Next door, or somewhere that isn't a day trip: nothing useful to say.
      if (r.minutes < 5 || r.minutes > 240) continue;
      const leaveAt = start - (r.minutes + (s.bufferMin ?? DEFAULT_BUFFER_MIN)) * 60_000;
      if (now.getTime() < leaveAt - HEADS_UP_MIN * 60_000) continue;
      this.store.markRan(key, localDay(now, this.timeZone));
      out.push(leaveText(e, r.minutes, r.km, leaveAt, now.getTime(), s, this.timeZone));
    }
    return out;
  }

  statusText(now = new Date()): string {
    const s = this.settings();
    const problem = this.problem(now);
    const origin = this.origin(now);
    const from = typeof origin === 'object' && origin ? t('the location you shared', 'ตำแหน่งที่คุณแชร์') : (origin ?? t('not set', 'ยังไม่ได้ตั้ง'));
    const [en, th] = MODE_WORDS[s.mode ?? 'DRIVE'];
    return [
      t(
        `🚗 Time-to-leave alerts for calendar events with a place: ${problem ? `off. ${problem}` : 'on.'}`,
        `🚗 แจ้งเตือนเวลาออกเดินทางสำหรับนัดในปฏิทินที่มีสถานที่: ${problem ? `ปิดอยู่ ${problem}` : 'เปิดอยู่'}`,
      ),
      t(`From: ${from}${s.from && typeof origin === 'object' ? ` (saved: ${s.from})` : ''}. Travel ${en}, ${s.bufferMin ?? DEFAULT_BUFFER_MIN} min to spare.`, `จาก: ${from}${s.from && typeof origin === 'object' ? ` (ที่บันทึกไว้: ${s.from})` : ''} เดินทาง${th} เผื่อเวลา ${s.bufferMin ?? DEFAULT_BUFFER_MIN} นาที`),
      t(
        'Change: /commute from <address> · /commute mode drive|transit|walk|bicycle|motorbike · /commute buffer 15 · /commute off|on',
        'เปลี่ยน: /commute from <ที่อยู่> · /commute mode drive|transit|walk|bicycle|motorbike · /commute buffer 15 · /commute off|on',
      ),
    ].join('\n');
  }
}

/** /commute and the commute_set tool: applies a change and says what it is now. */
export function updateCommute(store: Store, patch: { from?: string; mode?: unknown; buffer?: unknown; on?: boolean }): string | null {
  const cur: CommuteSettings = { ...(store.settings().commute ?? {}) };
  if (patch.from !== undefined) {
    const from = patch.from.trim().slice(0, 200);
    if (from) cur.from = from;
    else delete cur.from;
  }
  if (patch.mode !== undefined && patch.mode !== '') {
    const m = cleanMode(patch.mode);
    if (!m) return t('Travel modes: drive, transit, walk, bicycle, motorbike.', 'วิธีเดินทาง: drive, transit, walk, bicycle, motorbike');
    cur.mode = m;
  }
  if (patch.buffer !== undefined && patch.buffer !== '') {
    const b = Math.round(Number(patch.buffer));
    if (!(b >= 0 && b <= 120)) return t('Minutes to spare: 0 to 120.', 'เวลาเผื่อ: 0 ถึง 120 นาที');
    cur.bufferMin = b;
  }
  if (patch.on !== undefined) {
    if (patch.on) delete cur.off;
    else cur.off = true;
  }
  store.updateSettings({ commute: Object.keys(cur).length ? cur : undefined });
  return null;
}
