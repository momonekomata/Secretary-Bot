import type { DocumentInput } from './documents';
import { accountStatuses, cleanAccountName, findAccount, setAccount } from './accounts';
import type { Config } from './config';
import { fastStage, stagesView, STAGES_NOTE, summarize as fastingSummary } from './fasting';
import type { Google } from './google';
import type { HealthDb } from './healthdb';
import { cleanPresets, DEFAULT_GOAL_ML, DEFAULT_PRESETS, MAX_ML } from './water';
import { bodyNumbers, totals as foodTotals } from './health';
import { lang, t } from './i18n';
import { dueLessons, quizPrompt } from './lessons';
import { cleanLoan, findLoan, loanStatus, setLoan } from './loans';
import { allSubscriptions, cleanSubscription, dismissSubscription, monthSummary, setSubscription } from './insights';
import { byMethod, cardBalances, cardInfos, cardEntries, cardOf, cleanCardInfo, cleanPayeeLimit, payeeSpent, setCardInfo, setPayeeLimit, CATEGORY_KEYS, findMethod, flowOf, labelOf, methodLabel, methodOf, PAY_METHOD_KEYS, periodOf, totals as moneyTotals } from './money';
import type { Pictures } from './pictures';
import { DEFAULT_NAG_MINUTES, DEFAULT_STOP_AT, isDoneOn, markDone } from './reminders';
import type { Store } from './store';
import { localClock, parseHHMM, REPEATS, zonedTime, type Repeat } from './time';
import { resolveCity } from './tools';
import { airQuality, describeCode, forecast } from './weather';
import { fetchWaniKani } from './wanikani';
import { HttpError, type Route, type WebUser } from './webapp';
import { replyId, sharedReplies, type Replies } from './webreplies';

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
  fetchWaniKani?: () => Promise<WaniKaniView | null>;
  fetchEvents?: (from: Date, to: Date) => Promise<{ summary: string; start: string; end: string }[] | null>;
  /** Long-term health history (watch data). */
  healthDb?: HealthDb | null;
  /** Reads receipts, card alerts, bills and salary from Gmail into the money log; returns a summary. */
  scanEmail?: (chatKey: string) => Promise<string>;
  /** A chat turn with the AI in the user's chat (the same history as Telegram); pictures it drew come back too. */
  chat?: (chatKey: string, text: string, forAi?: string, images?: { mediaType: string; data: string }[], documents?: DocumentInput[]) => Promise<ChatReply>;
  /** Replies the app can collect by id if its request was lost (shared with the photo route). */
  replies?: Replies;
}

export interface ChatReply {
  text: string;
  pictures: { mimeType: string; data: string }[];
  /** The reply's mood and its picture, when mood pictures are set. */
  mood?: { name: string; pictureId: string } | null;
}

export interface WaniKaniView {
  reviews: number;
  lessons: number;
  level: number;
  /** Items per SRS group: apprentice, guru, master, enlightened, burned. */
  groups?: number[];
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

/** The current stage of a fast and the next one, in the current language. */
function stageNow(hours: number) {
  const { stage, next, toNext } = fastStage(hours);
  const v = stagesView(hours);
  const cur = v.find((x) => x.current)!;
  const nx = next ? v.find((x) => x.hours === next.hours)! : null;
  return { icon: stage.icon, title: cur.title, detail: cur.detail, next: nx ? { icon: nx.icon, title: nx.title, inHours: Math.round((toNext ?? 0) * 10) / 10 } : null };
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
      ? cached(10 * 60_000, async (): Promise<WaniKaniView> => {
          const s = await fetchWaniKani(deps.cfg.wanikaniToken);
          const c = s.stageCounts;
          const sum = (a: number, b: number) => c.slice(a, b + 1).reduce((n, x) => n + (x ?? 0), 0);
          return { reviews: s.reviewsAvailable, lessons: s.lessonsAvailable, level: s.level, groups: [sum(1, 4), sum(5, 6), c[7] ?? 0, c[8] ?? 0, c[9] ?? 0] };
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
            stage: fs.state.kind === 'fasting' ? stageNow(fs.state.hours) : null,
          }
        : null,
      water: waterView(chatKey, day),
      quiz: { due: due.length, topics: due.slice(0, 3).map((l) => ({ id: l.id, topic: l.topic })), total: lessons.length },
      money: { today: Math.round(todaySpent), month: Math.round(month.spent), budget: budget.monthly ?? null, label: p.label, any: txns.length > 0 },
      weather: w,
      wanikani: wk && { reviews: wk.reviews, lessons: wk.lessons, level: wk.level },
      calendar: ev,
    };
  }

  const replies = deps.replies ?? sharedReplies;
  const chat = async (user: WebUser, text: string, forAi?: string): Promise<ChatReply> => {
    if (!deps.chat) throw new HttpError(503, 'Chat is not available');
    return deps.chat(user.chatKey, text, forAi);
  };

  // --- Learn: lessons, quizzes, kanji/word history, WaniKani ---
  function learnRoutes(): Route[] {
    return [
      {
        method: 'GET',
        path: '/learn',
        run: async ({ user }) => {
          const day = localClock(now(), tz).day;
          const lessons = store.lessons(user.chatKey);
          const h = store.japaneseHistory();
          return {
            json: {
              day,
              lessons: [...lessons].reverse().map((l) => ({
                id: l.id,
                topic: l.topic,
                subject: l.subject,
                asked: l.asked,
                summary: l.summary,
                points: l.points,
                examples: l.examples,
                taught: l.taught,
                due: l.due,
                isDue: l.due <= day,
                stage: l.stage,
                quizzes: l.quizzes.slice(-10),
                right: l.quizzes.filter((q) => q.correct).length,
              })),
              kanji: h.kanji.slice(-30).reverse(),
              words: h.words.slice(-30).reverse(),
              wanikani: await within(wanikani(), 5000),
              quizTime: store.settings().quizTime ?? null,
              chat: !!deps.chat,
            },
          };
        },
      },
      {
        method: 'DELETE',
        path: '/lessons/:id',
        run: ({ user, params }) => {
          const lessons = store.lessons(user.chatKey);
          if (!lessons.some((l) => l.id === Number(params.id))) throw new HttpError(404, 'No such lesson');
          store.setLessons(user.chatKey, lessons.filter((l) => l.id !== Number(params.id)));
          return { json: { ok: true } };
        },
      },
      {
        method: 'POST',
        path: '/quiz',
        run: async ({ user, body }) => {
          const lessons = store.lessons(user.chatKey);
          const id = Number(body.lessonId);
          const pick = id ? lessons.filter((l) => l.id === id) : dueLessons(lessons, localClock(now(), tz).day);
          const prompt = id ? quizPrompt(pick, pick) : quizPrompt(pick, lessons);
          if (!prompt) throw new HttpError(404, 'No lesson to quiz on');
          return { json: await chat(user, id ? `/quiz #${id}` : '/quiz', prompt) };
        },
      },
      {
        method: 'POST',
        path: '/chat',
        run: async ({ user, body }) => {
          const text = String(body.text ?? '').trim().slice(0, 4000);
          if (!text) throw new HttpError(400, 'Empty message');
          return { json: await replies.keep(user.chatKey, replyId(body.id), () => chat(user, text)) };
        },
      },
      {
        // The reply to a message whose request was lost on the way back (see webreplies.ts).
        method: 'GET',
        path: '/chat/reply/:id',
        run: ({ user, params }) => ({ json: replies.get(user.chatKey, params.id) }),
      },
      {
        method: 'PUT',
        path: '/quiz-time',
        run: ({ body }) => {
          const raw = body.time === null || body.time === '' ? null : String(body.time);
          if (raw !== null && parseHHMM(raw) === null) throw new HttpError(400, 'Use HH:MM');
          store.updateSettings({ quizTime: raw === null ? undefined : raw.padStart(5, '0') });
          return { json: { quizTime: store.settings().quizTime ?? null } };
        },
      },
    ];
  }

  // --- Plan: reminders (with their done records), to-dos, Google Tasks, the week's calendar ---
  const record14 = (doneDays: string[] | undefined) => {
    const out: { day: string; done: boolean }[] = [];
    for (let i = 13; i >= 0; i--) {
      const d = localClock(new Date(now().getTime() - i * 864e5), tz).day;
      out.push({ day: d, done: !!doneDays?.includes(d) });
    }
    return out;
  };
  function planRoutes(): Route[] {
    const gtasks = deps.google?.has('tasks') ? deps.google : null;
    return [
      {
        method: 'GET',
        path: '/plan',
        run: async ({ user }) => {
          const at = now();
          const day = localClock(at, tz).day;
          const week = new Date(at.getTime() + 7 * 864e5);
          const [tasks, ev] = await Promise.all([gtasks ? within(gtasks.tasks().catch(() => null), 5000) : null, within(events(at, week).catch(() => null), 5000)]);
          return {
            json: {
              day,
              reminders: store
                .reminders(user.chatKey)
                .sort((a, b) => a.dueAt.localeCompare(b.dueAt))
                .map((r) => ({ ...reminderView(r, day), everyMin: r.untilDone?.everyMin ?? null, stopAt: r.untilDone?.stopAt ?? null, record: r.untilDone || r.doneDays?.length ? record14(r.doneDays) : null })),
              ended: store
                .endedReminders(user.chatKey)
                .filter((r) => r.doneDays?.length)
                .map((r) => ({ id: r.id, text: r.text, endedAt: r.endedAt ?? null, record: record14(r.doneDays) })),
              todos: store.todos(user.chatKey).map((x) => ({ id: x.id, title: x.title })),
              tasks: tasks === null ? null : tasks.map((x) => ({ id: x.id, title: x.title, due: x.due ?? null })),
              events: ev,
            },
          };
        },
      },
      {
        method: 'POST',
        path: '/reminders',
        run: ({ user, body }) => {
          const text = String(body.text ?? '').trim().slice(0, 1000);
          const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(String(body.at ?? ''));
          if (!text || !m) throw new HttpError(400, 'Need text and a time');
          const at = zonedTime(Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4]), Number(m[5]), tz);
          if (at.getTime() <= now().getTime()) throw new HttpError(400, 'That time has passed');
          const repeat = ((REPEATS as readonly string[]).includes(String(body.repeat)) ? String(body.repeat) : 'none') as Repeat;
          const every = Math.min(360, Math.max(15, Math.round(Number(body.everyMin) || DEFAULT_NAG_MINUTES)));
          const stop = parseHHMM(String(body.stopAt ?? '')) !== null ? String(body.stopAt).padStart(5, '0') : DEFAULT_STOP_AT;
          const r = store.addReminder(user.chatKey, text, at, repeat, body.untilDone === true ? { everyMin: every, stopAt: stop } : undefined);
          return { status: 201, json: reminderView(r, localClock(now(), tz).day) };
        },
      },
      {
        method: 'DELETE',
        path: '/reminders/:id',
        run: ({ user, params }) => {
          if (!store.removeReminder(user.chatKey, Number(params.id))) throw new HttpError(404, 'No such reminder');
          return { json: { ok: true } };
        },
      },
      {
        method: 'POST',
        path: '/todos',
        run: ({ user, body }) => {
          const title = String(body.title ?? '').trim().slice(0, 300);
          if (!title) throw new HttpError(400, 'Empty to-do');
          const x = store.addTodo(user.chatKey, title);
          return { status: 201, json: { id: x.id, title: x.title } };
        },
      },
      {
        method: 'POST',
        path: '/todos/:id/done',
        run: ({ user, params }) => {
          if (!store.completeTodo(user.chatKey, Number(params.id))) throw new HttpError(404, 'No such to-do');
          return { json: { ok: true } };
        },
      },
      {
        method: 'POST',
        path: '/tasks',
        run: async ({ body }) => {
          if (!gtasks) throw new HttpError(503, 'Google Tasks is not connected');
          const title = String(body.title ?? '').trim().slice(0, 300);
          if (!title) throw new HttpError(400, 'Empty task');
          const x = await gtasks.addTask(title);
          return { status: 201, json: { id: x.id, title: x.title, due: x.due ?? null } };
        },
      },
      {
        method: 'POST',
        path: '/tasks/:id/done',
        run: async ({ params }) => {
          if (!gtasks) throw new HttpError(503, 'Google Tasks is not connected');
          await gtasks.completeTask(params.id);
          return { json: { ok: true } };
        },
      },
    ];
  }

  // --- Water: today's drinks against the goal, quick-add sizes, the last 14 days ---
  function waterView(chatKey: string, day: string) {
    const s = store.settings();
    const drinks = store.water(chatKey, day);
    return {
      ml: drinks.reduce((n, w) => n + w.ml, 0),
      goal: s.waterGoalMl ?? DEFAULT_GOAL_ML,
      presets: s.waterPresets ?? DEFAULT_PRESETS,
    };
  }
  function waterRoutes(): Route[] {
    return [
      {
        method: 'GET',
        path: '/water',
        run: ({ user, query }) => {
          const day = dayParam(query);
          const all = store.water(user.chatKey);
          const days: { day: string; ml: number }[] = [];
          for (let i = 13; i >= 0; i--) {
            const d = localClock(new Date(Date.parse(`${day}T12:00:00Z`) - i * 864e5), 'UTC').day;
            days.push({ day: d, ml: all.filter((w) => w.day === d).reduce((n, w) => n + w.ml, 0) });
          }
          return { json: { day, ...waterView(user.chatKey, day), drinks: store.water(user.chatKey, day).map((w) => ({ id: w.id, ts: w.ts, ml: w.ml, label: w.label ?? null })), days } };
        },
      },
      {
        method: 'POST',
        path: '/water',
        run: ({ user, body }) => {
          const ml = Math.round(Number(body.ml));
          if (!(ml > 0 && ml <= MAX_ML)) throw new HttpError(400, `Between 1 and ${MAX_ML} ml`);
          const at = now();
          const label = typeof body.label === 'string' && body.label.trim() ? body.label.trim().slice(0, 30) : undefined;
          const w = store.addWater(user.chatKey, { ts: at.toISOString(), day: localClock(at, tz).day, ml, ...(label ? { label } : {}) });
          return { status: 201, json: { id: w.id, ...waterView(user.chatKey, w.day) } };
        },
      },
      {
        method: 'DELETE',
        path: '/water/:id',
        run: ({ user, params }) => {
          if (!store.removeWater(user.chatKey, Number(params.id))) throw new HttpError(404, 'No such drink');
          return { json: { ok: true } };
        },
      },
      {
        method: 'PUT',
        path: '/water/settings',
        run: ({ body }) => {
          if (body.goalMl !== undefined) {
            const g = Math.round(Number(body.goalMl));
            if (!(g >= 500 && g <= 6000)) throw new HttpError(400, 'Goal between 500 and 6000 ml');
            store.updateSettings({ waterGoalMl: g });
          }
          if (body.presets !== undefined) {
            const p = cleanPresets(body.presets);
            if (!p) throw new HttpError(400, 'Each size needs a name and 1–3000 ml');
            store.updateSettings({ waterPresets: p.length ? p : undefined });
          }
          return { json: waterView('', localClock(now(), tz).day) };
        },
      },
    ];
  }

  // --- Health: food diary, food database, body, weight, fasting, watch data ---
  const dayParam = (q: URLSearchParams) => {
    const d = q.get('day') ?? '';
    return /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : localClock(now(), tz).day;
  };
  function healthRoutes(): Route[] {
    return [
      {
        method: 'GET',
        path: '/health',
        run: ({ user, query }) => {
          const at = now();
          const today = localClock(at, tz).day;
          const day = dayParam(query);
          const { chatKey } = user;
          const entries = store.food(chatKey, day);
          const ft = foodTotals(entries);
          const body = store.body(chatKey);
          const nums = bodyNumbers(body, Number(day.slice(0, 4)));
          const fs = fastingSummary(store.fasting(chatKey), store.food(chatKey), at, tz);
          const since = localClock(new Date(at.getTime() - 180 * 864e5), tz).day;
          const from14 = localClock(new Date(at.getTime() - 13 * 864e5), tz).day;
          const watch = deps.healthDb?.range(from14, today) ?? [];
          return {
            json: {
              day,
              today,
              food: {
                entries: entries.map((e) => ({ id: e.id, meal: e.meal, name: e.name, portion: e.portion, kcal: Math.round(e.kcal), protein: e.protein, carbs: e.carbs, fat: e.fat, ts: e.ts })),
                kcal: Math.round(ft.kcal),
                protein: Math.round(ft.protein),
                carbs: Math.round(ft.carbs),
                fat: Math.round(ft.fat),
              },
              body: 'target' in nums ? { ...nums, weightKg: body.weightKg ?? null, heightCm: body.heightCm ?? null } : { missing: nums.missing },
              weights: store.weights(chatKey).filter((w) => w.day >= since),
              fasting: {
                active: fs.active,
                state: fs.state.kind,
                since: 'since' in fs.state ? new Date(fs.state.since).toISOString() : null,
                hours: fs.state.kind === 'fasting' ? Math.round(fs.state.hours * 10) / 10 : null,
                goal: fs.goal,
                streak: fs.streak,
                window: fs.plan?.windowStart ?? null,
                stages: stagesView(fs.state.kind === 'fasting' ? fs.state.hours : null),
                stagesNote: t(...STAGES_NOTE),
                recent: fs.recent.map((f) => ({ start: new Date(f.start).toISOString(), end: new Date(f.end).toISOString(), hours: Math.round(f.hours * 10) / 10 })),
              },
              watch: watch.map(([d, r]) => ({
                day: d,
                steps: r.steps ?? null,
                sleep: r.sleep ? { deep: r.sleep.deepMin, rem: r.sleep.remMin, light: r.sleep.lightMin, awake: r.sleep.awakeMin, bedtime: r.sleep.bedtime, wake: r.sleep.wake } : null,
                heartAvg: r.heart?.avg ?? null,
                restingHr: r.extra?.restingHr ?? null,
              })),
              foodDbCount: store.foodDb(chatKey).length,
            },
          };
        },
      },
      {
        method: 'DELETE',
        path: '/food/:id',
        run: ({ user, params }) => {
          if (!store.removeFood(user.chatKey, Number(params.id))) throw new HttpError(404, 'No such entry');
          return { json: { ok: true } };
        },
      },
      {
        method: 'GET',
        path: '/fooddb',
        run: ({ user, query }) => {
          const q = (query.get('q') ?? '').trim().toLowerCase();
          const items = store
            .foodDb(user.chatKey)
            .filter((f) => !q || [f.name, f.brand ?? '', f.barcode ?? '', f.fcdCode ?? ''].some((x) => x.toLowerCase().includes(q)))
            .sort((a, b) => b.timesLogged - a.timesLogged || b.updatedAt.localeCompare(a.updatedAt))
            .slice(0, 100);
          return { json: { items } };
        },
      },
      {
        method: 'DELETE',
        path: '/fooddb/:id',
        run: ({ user, params }) => {
          if (!store.removeFoodDbItem(user.chatKey, Number(params.id))) throw new HttpError(404, 'No such food');
          return { json: { ok: true } };
        },
      },
    ];
  }

  // --- Money: a budget month by category and day, the transactions, email scan ---
  function moneyRoutes(): Route[] {
    return [
      {
        method: 'GET',
        path: '/money',
        run: ({ user, query }) => {
          const at = now();
          const back = Math.max(0, Math.min(24, Number(query.get('back')) || 0));
          const budget = store.budget(user.chatKey);
          const p = periodOf(at, tz, budget.startDay, back);
          const all = store.money(user.chatKey);
          const inPeriod = all.filter((x) => x.day >= p.from && x.day < p.to);
          const t = moneyTotals(inPeriod);
          const keys = new Set([...Object.keys(t.byCategory), ...Object.keys(budget.categories ?? {})]);
          const categories = [...keys]
            .map((k) => ({ key: k, label: labelOf(k), spent: Math.round(t.byCategory[k] ?? 0), budget: budget.categories?.[k] ?? null }))
            .filter((c) => c.spent > 0 || c.budget)
            .sort((a, b) => b.spent - a.spent);
          const today = localClock(at, tz).day;
          const daily: { day: string; spent: number }[] = [];
          for (let d = p.from; d < p.to && d <= today; d = new Date(Date.parse(`${d}T12:00:00Z`) + 864e5).toISOString().slice(0, 10)) {
            daily.push({ day: d, spent: Math.round(moneyTotals(inPeriod.filter((x) => x.day === d)).spent) });
          }
          const cat = query.get('category') ?? '';
          const paid = query.get('method') ?? '';
          return {
            json: {
              back,
              today,
              label: p.label,
              from: p.from,
              to: p.to,
              spent: Math.round(t.spent),
              income: Math.round(t.income),
              foreign: t.foreign,
              budget: budget.monthly ?? null,
              categories,
              // How it was paid, and (this month only) what's on each credit card since its last bill payment.
              methods: byMethod(inPeriod).map((m) => ({ key: m.method ?? 'unset', label: methodLabel(m.method), spent: Math.round(m.spent), cards: m.cards.map((c) => ({ name: c.name, spent: Math.round(c.spent) })) })),
              loans: back === 0 ? (budget.loans ?? []).map((l) => { const s = loanStatus(all, l, today, budget); return { name: l.name, lender: l.lender ?? null, payment: l.payment, dueDay: l.dueDay, end: l.end ?? null, remindDays: l.remindDays ?? 3, rate: l.rate ?? null, revolving: !!l.revolving, due: s.due, paid: s.paid, owed: s.owed, left: s.left, leftEstimated: s.leftEstimated, done: s.done, plan: s.plan ?? null }; }) : [],
              loanNames: (budget.loans ?? []).map((l) => l.name),
              accounts: back === 0 ? accountStatuses(store, user.chatKey).map((s) => ({ name: s.account.name, balance: s.balance, told: s.told, toldAt: s.toldAt, moves: s.moves })) : [],
              payees: (budget.payees ?? []).map((x) => ({ name: x.name, words: x.words, limit: x.limit, spent: Math.round(payeeSpent(inPeriod, x)) })),
              subscriptions: back === 0 ? allSubscriptions(store, user.chatKey, today) : [],
              cards: back === 0 ? cardBalances(all, cardInfos(budget), localClock(at, tz).day).map((c) => ({ ...c, spent: Math.round(c.spent), entries: cardEntries(all, c) })) : [],
              daily,
              txns: inPeriod
                .filter((x) => !cat || x.category === cat)
                .filter((x) => !paid || (flowOf(x.category) === 'out' && !x.currency && (methodOf(x) ?? 'unset') === paid))
                .sort((a, b) => b.ts.localeCompare(a.ts))
                .map((x) => ({ id: x.id, day: x.day, ts: x.ts, amount: x.amount, currency: x.currency ?? null, category: x.category, label: labelOf(x.category), flow: flowOf(x.category), payee: x.payee, note: x.note ?? null, source: x.source, method: methodOf(x), card: x.category === 'card_payment' ? x.card ?? null : cardOf(x), loan: x.loan ?? null, interest: x.interest ?? null, doc: !!x.doc })),
              allCategories: CATEGORY_KEYS.map((k) => ({ key: k, label: labelOf(k) })),
              allMethods: PAY_METHOD_KEYS.map((k) => ({ key: k, label: methodLabel(k) })),
              unsetLabel: methodLabel(null),
              scan: !!deps.scanEmail,
            },
          };
        },
      },
      {
        method: 'PUT',
        path: '/money/:id',
        run: ({ user, params, body }) => {
          // Change the category, or how it was paid (and which card).
          const patch: Record<string, unknown> = {};
          if (body.category !== undefined) {
            const category = String(body.category);
            if (!CATEGORY_KEYS.includes(category)) throw new HttpError(400, 'Unknown category');
            patch.category = category;
          }
          if (body.method !== undefined) {
            const method = findMethod(String(body.method ?? ''));
            if (!method) throw new HttpError(400, 'Use card, bank, wallet or cash');
            patch.method = method;
            if (method !== 'card') patch.card = undefined;
          }
          if (typeof body.card === 'string') patch.card = body.card.trim().slice(0, 60) || undefined;
          if (typeof body.loan === 'string') patch.loan = body.loan.trim().slice(0, 60) || undefined;
          if (!Object.keys(patch).length) throw new HttpError(400, 'Nothing to change');
          if (!store.updateMoney(user.chatKey, Number(params.id), patch)) throw new HttpError(404, 'No such transaction');
          return { json: { ok: true } };
        },
      },
      {
        // The slip, receipt or statement a transaction was read from.
        method: 'GET',
        path: '/money/:id/doc',
        run: ({ user, params }) => {
          const txn = store.money(user.chatKey).find((x) => x.id === Number(params.id));
          const file = txn?.doc ? store.receipts.get(user.chatKey, txn.doc) : null;
          if (!file) throw new HttpError(404, 'No slip kept for this one');
          return { file: { data: file.data, type: file.mediaType } };
        },
      },
      {
        method: 'DELETE',
        path: '/money/:id',
        run: ({ user, params }) => {
          if (!store.removeMoney(user.chatKey, Number(params.id))) throw new HttpError(404, 'No such transaction');
          return { json: { ok: true } };
        },
      },
      {
        // What's in an account now (balance null stops tracking it).
        method: 'PUT',
        path: '/accounts',
        run: ({ user, body }) => {
          const name = cleanAccountName(body.name);
          if (!name) throw new HttpError(400, t('Which account?', 'บัญชีไหน?'));
          if (body.balance === null) {
            const old = findAccount(store.budget(user.chatKey).accounts, name);
            if (old) setAccount(store, user.chatKey, old.name, null, now());
            return { json: { ok: true } };
          }
          const balance = Number(String(body.balance ?? '').replace(/[,฿\s]/g, ''));
          if (String(body.balance ?? '').trim() === '' || !Number.isFinite(balance) || Math.abs(balance) > 10_000_000_000) throw new HttpError(400, t('Give the balance in THB', 'ใส่ยอดเงินเป็นบาท'));
          const note = setAccount(store, user.chatKey, name, balance, now());
          return { json: { ok: true, note } };
        },
      },
      {
        // A monthly limit at some shops; limit null removes the one with that name.
        method: 'PUT',
        path: '/payee-limits',
        run: ({ user, body }) => {
          const name = String(body.name ?? '').trim().slice(0, 60);
          if (!name) throw new HttpError(400, t('Which shop?', 'ร้านไหน?'));
          if (body.limit === null) {
            setPayeeLimit(store, user.chatKey, name, null);
            return { json: { ok: true } };
          }
          const limit = cleanPayeeLimit(String(body.words ?? '') || name, body.limit, name);
          if (!limit) throw new HttpError(400, t('Give the shop names and a monthly limit in THB', 'ใส่ชื่อร้านและวงเงินต่อเดือนเป็นบาท'));
          setPayeeLimit(store, user.chatKey, limit.name, limit);
          return { json: { ok: true } };
        },
      },
      {
        // A subscription the user pays; remove: true forgets the one with that name.
        method: 'PUT',
        path: '/subscriptions',
        run: ({ user, body }) => {
          const name = String(body.name ?? '').trim();
          if (!name) throw new HttpError(400, t('Which subscription?', 'ค่าสมาชิกอะไร?'));
          if (body.remove === true) {
            // A saved one is forgotten; one found in the log is no longer counted as a subscription.
            dismissSubscription(store, user.chatKey, name, localClock(new Date(), tz).day);
            return { json: { ok: true } };
          }
          const sub = cleanSubscription(name, body.amount, body.cadence, body.date);
          if (!sub) throw new HttpError(400, t('Give the name, the amount and a charge date', 'ใส่ชื่อ จำนวนเงิน และวันที่เรียกเก็บ'));
          setSubscription(store, user.chatKey, sub.name, sub);
          return { json: { ok: true } };
        },
      },
      {
        method: 'GET',
        path: '/money/summary',
        run: ({ user, query }) => {
          const back = Math.max(1, Math.min(24, Number(query.get('back')) || 1));
          return { json: { text: monthSummary(store, user.chatKey, now(), tz, back) ?? t('Nothing logged that month.', 'เดือนนั้นไม่มีรายการที่บันทึกไว้') } };
        },
      },
      {
        // Save or update a loan; payment null forgets it (its payments stay in the log).
        method: 'PUT',
        path: '/loans',
        run: ({ user, body }) => {
          const name = String(body.name ?? '').trim();
          if (!name) throw new HttpError(400, 'Which loan?');
          const old = findLoan(store.budget(user.chatKey).loans, name);
          if (body.payment === null) {
            if (old) setLoan(store, user.chatKey, old.name, null);
            return { json: { ok: true } };
          }
          const loan = cleanLoan({ name: old?.name ?? name, lender: body.lender, payment: body.payment, dueDay: body.dueDay, balance: body.balance, end: body.end, remindDays: body.remindDays, rate: body.rate, revolving: body.revolving }, old, now());
          if (!loan) throw new HttpError(400, 'Instalment in THB, due day 1-31, last month as YYYY-MM, reminders 0-14 days ahead, interest 0-100% a year');
          setLoan(store, user.chatKey, loan.name, loan);
          return { json: { ok: true, loan } };
        },
      },
      {
        // A card's statement and due days (null statementDay forgets them).
        method: 'PUT',
        path: '/cards',
        run: ({ user, body }) => {
          const name = String(body.name ?? '').trim();
          if (!name) throw new HttpError(400, 'Which card?');
          if (body.statementDay === null) {
            setCardInfo(store, user.chatKey, name, null);
            return { json: { ok: true } };
          }
          const info = cleanCardInfo(name, body.statementDay, body.dueDay, body.remindDays);
          if (!info) throw new HttpError(400, 'Days of the month 1-31, reminders 0-14 days ahead');
          setCardInfo(store, user.chatKey, name, info);
          return { json: { ok: true, card: info } };
        },
      },
      {
        method: 'POST',
        path: '/money/scan',
        run: async ({ user }) => {
          if (!deps.scanEmail) throw new HttpError(503, 'Gmail is not connected');
          return { json: { summary: await deps.scanEmail(user.chatKey) } };
        },
      },
    ];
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
    ...learnRoutes(),
    ...planRoutes(),
    ...healthRoutes(),
    ...waterRoutes(),
    ...moneyRoutes(),
  ];
}
