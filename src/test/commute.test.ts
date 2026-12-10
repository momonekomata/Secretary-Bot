import { describe, expect, it } from 'vitest';
import { cleanMode, Commute, isOnline, updateCommute } from '../commute';
import type { CalendarEvent, Google } from '../google';
import { useLanguage } from '../i18n';
import type { Maps } from '../maps';
import { MENU } from '../menu';
import { Store } from '../store';
import { toolSpecs } from '../tools';

/** Made-up events and places. Bangkok is UTC+7: 15:00 local = 08:00Z. */
const TZ = 'Asia/Bangkok';
const at = (hhmm: string) => new Date(`2026-11-09T${hhmm}:00+07:00`);
const ev = (o: Partial<CalendarEvent>): CalendarEvent => ({ id: 'primary::e1', summary: 'Dentist', start: '2026-11-09T15:00:00+07:00', end: '2026-11-09T16:00:00+07:00', location: 'Made-up Dental Clinic, Sukhumvit', ...o });

function setup(events: CalendarEvent[], minutes = 30) {
  useLanguage(() => 'en');
  const store = new Store(null);
  const asked: { origin: unknown; destination: string; mode: string }[] = [];
  const google = { has: (f: string) => f === 'calendar', events: async () => events } as unknown as Google;
  const maps = { route: async (origin: unknown, destination: string, mode: string) => (asked.push({ origin, destination, mode }), { minutes, km: 12.3 }) } as unknown as Maps;
  return { store, asked, commute: new Commute(store, google, maps, TZ, () => undefined) };
}

describe('time-to-leave alerts', () => {
  it('tells when to leave, once, about 10 minutes before', async () => {
    const { store, asked, commute } = setup([ev({})]);
    expect(commute.problem(at('12:00'))).toMatch(/where you usually start from/);
    updateCommute(store, { from: 'Made-up Condo, Bangkok' });
    expect(await commute.check(at('12:00'))).toEqual([]); // leave by 14:20: too early to say
    expect(asked).toHaveLength(1);
    expect(await commute.check(at('12:10'))).toEqual([]);
    expect(asked).toHaveLength(1); // asked again only after 30 minutes while it's far off
    const [alert] = await commute.check(at('14:11'));
    expect(alert).toBe('🚗 Leave by 14:20 for "Dentist" at 15:00 (Made-up Dental Clinic, Sukhumvit): 30 min by car with current traffic, 12.3 km, plus 10 min to spare.');
    expect(await commute.check(at('14:16'))).toEqual([]); // not twice
    expect(asked[0]).toEqual({ origin: 'Made-up Condo, Bangkok', destination: 'Made-up Dental Clinic, Sukhumvit', mode: 'DRIVE' });
  });

  it('says leave now when it is already late, and uses a location shared in the last 3 hours', async () => {
    const { store, asked, commute } = setup([ev({})], 50);
    updateCommute(store, { from: 'Made-up Condo', mode: 'transit', buffer: 0 });
    store.updateSettings({ lastLocation: { lat: 13.7, lon: 100.5, at: at('13:00').toISOString() } });
    const [alert] = await commute.check(at('14:30'));
    expect(alert).toMatch(/^⏰ Leave now for "Dentist" at 15:00 .*: it's 50 min by public transport, 12.3 km\.$/);
    expect(asked[0].origin).toEqual({ lat: 13.7, lon: 100.5 });
    expect(asked[0].mode).toBe('TRANSIT');
  });

  it('skips online meetings, all-day events, events without a place, and places next door', async () => {
    const events = [
      ev({ id: 'a', location: 'https://meet.example.com/abc' }),
      ev({ id: 'b', location: 'Zoom' }),
      ev({ id: 'c', start: '2026-11-09', location: 'Made-up Office' }),
      ev({ id: 'd', location: undefined }),
    ];
    const { store, asked, commute } = setup(events);
    updateCommute(store, { from: 'Made-up Condo' });
    expect(await commute.check(at('14:30'))).toEqual([]);
    expect(asked).toHaveLength(0);
    const near = setup([ev({})], 3);
    updateCommute(near.store, { from: 'Made-up Condo' });
    expect(await near.commute.check(at('14:50'))).toEqual([]);
  });

  it('is off without Maps, without the calendar, or when turned off', () => {
    const store = new Store(null);
    expect(new Commute(store, null, null, TZ).problem()).toMatch(/GOOGLE_MAPS_API_KEY/);
    const { store: s2, commute } = setup([]);
    updateCommute(s2, { from: 'x', on: false });
    expect(commute.problem()).toMatch(/Turned off/);
    updateCommute(s2, { on: true });
    expect(commute.problem()).toBeNull();
  });
});

describe('commute settings', () => {
  it('understands travel modes and checks values', () => {
    expect(cleanMode('bus')).toBe('TRANSIT');
    expect(cleanMode('motorbike')).toBe('TWO_WHEELER');
    expect(cleanMode('Drive')).toBe('DRIVE');
    expect(cleanMode('teleport')).toBeUndefined();
    const store = new Store(null);
    expect(updateCommute(store, { mode: 'teleport' })).toMatch(/Travel modes/);
    expect(updateCommute(store, { buffer: 500 })).toMatch(/0 to 120/);
    expect(updateCommute(store, { from: 'Made-up Office', mode: 'walk', buffer: 5 })).toBeNull();
    expect(store.settings().commute).toEqual({ from: 'Made-up Office', mode: 'WALK', bufferMin: 5 });
  });

  it('spots online meetings', () => {
    expect(isOnline('Google Meet: meet.google.com/abc')).toBe(true);
    expect(isOnline('Microsoft Teams Meeting')).toBe(true);
    expect(isOnline('ประชุมออนไลน์')).toBe(true);
    expect(isOnline('Central World, Bangkok')).toBe(false);
  });

  it('is in the menu, and the tool comes with Maps and the calendar', () => {
    expect(MENU.some(([c]) => c === 'commute')).toBe(true);
    const google = { has: (f: string) => f === 'calendar' } as unknown as Google;
    expect(toolSpecs({ wanikani: false, google, maps: true }).map((t) => t.name)).toContain('commute_set');
    expect(toolSpecs({ wanikani: false, google, maps: false }).map((t) => t.name)).not.toContain('commute_set');
  });
});
