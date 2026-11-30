import type { Config } from './config';
import { summarize as fastingSummary } from './fasting';
import type { Google } from './google';
import { bodyNumbers, totals as foodTotals } from './health';
import { lang } from './i18n';
import { dueLessons } from './lessons';
import { flowOf, periodOf, totals as moneyTotals } from './money';
import type { Pictures } from './pictures';
import { isDoneOn, markDone } from './reminders';
import type { Store } from './store';
import { localClock } from './time';
import { resolveCity } from './tools';
import { airQuality, describeCode, forecast } from './weather';
import { fetchWaniKani } from './wanikani';
import { HttpError, type Route, type WebUser } from './webapp';

/** What the API routes need from the rest of the bot. */
export interface ApiDeps {
  cfg: Pick<Config, 'timezone' | 'wanikaniToken' | 'weather'>;
  store: Store;
  botName: () => string;
  google?: Google | null;
  pictures?: Pictures | null;
  now?: () => Date;
  /** Outside lookups, replaceable in tests. */
  fetchWeather?: () => Promise<TodayWeather | null>;
  fetchWaniKani?: () => Promise<{ reviews: number; lessons: number; level: number } | null>;
  fetchEvents?: (from: Date, to: Date) => Promise<{ summary: string; start: string; end: string }[] | null>;
}

export interface TodayWeather {
  city: string;
  temp: number;
  desc: string;
  min: number;
  max: number;
  rain: number;
  aqi: number | null;
}

/** Caches a slow lookup for `ms`; a failure gives null (and is retried sooner). */
function cached<T>(ms: number, fn: () => Promise<T>): () => Promise<T | null> {
  let value: { at: number; v: T | null } | null = null;
  return async () => {
    const now = Date.now();
    if (value && now - value.at < (value.v === null ? 60_000 : ms)) return value.v;
    try {
      value = { at: now, v: await fn() };
    } catch {
      value = { at: now, v: null };
    }
    return value.v;
  };
}

/** Within `ms`, or null (a slow outside service never holds up the page). */
const within = <T>(p: Promise<T>, ms: number): Promise<T | null> => Promise.race([p, new Promise<null>((r) => setTimeout(() => r(null), ms))]);

export function apiRoutes(deps: ApiDeps): Route[] {
  const now = deps.now ?? (() => new Date());
  const tz = deps.cfg.timezone;
  const { store } = deps;

  const weather =
    deps.fetchWeather ??
    cached(15 * 60_000, async (): Promise<TodayWeather> => {
      const city = await resolveCity(store, deps.cfg.weather.defaultCity, '');
      const [f, aq] = await Promise.all([forecast(city), airQuality(city).catch(() => null)]);
      const d = f.days[0];
      return { city: city.name, temp: Math.round(f.current.temp), desc: describeCode(f.current.code), min: Math.round(d?.min ?? 0), max: Math.round(d?.max ?? 0), rain: d?.rainChance ?? 0, aqi: aq?.usAqi ?? null };
    });
  const wanikani =
    deps.fetchWaniKani ??
    (deps.cfg.wanikaniToken
      ? cached(10 * 60_000, async () => {
          const s = await fetchWaniKani(deps.cfg.wanikaniToken);
          return { reviews: s.reviewsAvailable, lessons: s.lessonsAvailable, level: s.level };
        })
      : async () => null);
  const events =
    deps.fetchEvents ??
    (deps.google?.has('calendar')
      ? async (from: Date, to: Date) => (await deps.google!.events(from, to, 8)).map((e) => ({ summary: e.summary, start: e.start, end: e.end }))
      : async () => null);

  const reminderView = (r: ReturnType<Store['reminders']>[number], day: string) => ({
    id: r.id,
    text: r.text,
    dueAt: r.dueAt,
    repeat: r.repeat ?? null,
    untilDone: !!r.untilDone,
    doneToday: isDoneOn(r, day),
  });

  /** Everything on the Today screen. */
  async function today(user: WebUser) {
    const at = now();
    const day = localClock(at, tz).day;
    const { chatKey } = user;
    const start = new Date(at.getTime() - (localClock(at, tz).hour * 60 + localClock(at, tz).minute) * 60_000);
    const end = new Date(start.getTime() + 864e5);

    // Reminders: the until-done ones (each day's checklist) and anything else due before the day ends.
    const reminders = store
      .reminders(chatKey)
      .filter((r) => r.untilDone || Date.parse(r.dueAt) < end.getTime())
      .sort((a, b) => Number(isDoneOn(a, day)) - Number(isDoneOn(b, day)) || a.dueAt.localeCompare(b.dueAt))
      .map((r) => reminderView(r, day));

    const food = store.food(chatKey, day);
    const ft = foodTotals(food);
    const nums = bodyNumbers(store.body(chatKey), Number(day.slice(0, 4)));
    const target = 'target' in nums ? nums.target : null;

    const fs = fastingSummary(store.fasting(chatKey), store.food(chatKey), at, tz);

    const lessons = store.lessons(chatKey);
    const due = dueLessons(lessons, day);

    const txns = store.money(chatKey);
    const budget = store.budget(chatKey);
    const p = periodOf(at, tz, budget.startDay);
    const thb = (x: (typeof txns)[number]) => !x.currency && flowOf(x.category) === 'out';
    const todaySpent = moneyTotals(txns.filter((x) => x.day === day && thb(x))).spent;
    const month = moneyTotals(txns.filter((x) => x.day >= p.from && x.day < p.to));

    const [w, wk, ev] = await Promise.all([within(weather(), 4000), within(wanikani(), 4000), within(events(at, end).catch(() => null), 4000)]);

    return {
      lang: lang(),
      botName: deps.botName(),
      day,
      now: at.toISOString(),
      hour: localClock(at, tz).hour,
      avatar: !!deps.pictures?.hasReference,
      reminders,
      food: { kcal: Math.round(ft.kcal), protein: Math.round(ft.protein), carbs: Math.round(ft.carbs), fat: Math.round(ft.fat), items: food.length, target },
      fasting: fs.active
        ? {
            state: fs.state.kind,
            since: 'since' in fs.state ? new Date(fs.state.since).toISOString() : null,
            hours: fs.state.kind === 'fasting' ? Math.round(fs.state.hours * 10) / 10 : null,
            goal: fs.goal,
            streak: fs.streak,
            window: fs.plan?.windowStart ?? null,
          }
        : null,
      quiz: { due: due.length, topics: due.slice(0, 3).map((l) => ({ id: l.id, topic: l.topic })), total: lessons.length },
      money: { today: Math.round(todaySpent), month: Math.round(month.spent), budget: budget.monthly ?? null, label: p.label, any: txns.length > 0 },
      weather: w,
      wanikani: wk,
      calendar: ev,
    };
  }

  return [
    { method: 'GET', path: '/me', run: ({ user }) => ({ json: { botName: deps.botName(), lang: lang(), tz, chatKey: user.chatKey, avatar: !!deps.pictures?.hasReference } }) },
    { method: 'GET', path: '/today', run: async ({ user }) => ({ json: await today(user) }) },
    {
      method: 'POST',
      path: '/reminders/:id/done',
      run: ({ user, params }) => {
        const r = markDone(store, user.chatKey, Number(params.id), now(), tz);
        if (!r) throw new HttpError(404, 'No such reminder');
        return { json: { ok: true, reminder: reminderView(store.reminders(user.chatKey).find((x) => x.id === r.id) ?? r, localClock(now(), tz).day) } };
      },
    },
    {
      method: 'GET',
      path: '/avatar',
      run: () => {
        const p = deps.pictures?.image('reference');
        if (!p) throw new HttpError(404, 'No portrait yet');
        return { file: { data: p.data, type: p.mimeType } };
      },
    },
  ];
}
