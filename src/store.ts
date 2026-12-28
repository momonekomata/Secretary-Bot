import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { Receipts } from './receipts';
import type { CloudBillSettings } from './cloudbill';
import type { PdfSecrets } from './pdfunlock';
import type { BackupStatus } from './backup';
import type { CommuteSettings } from './commute';
import { join } from 'node:path';
import type { Effort } from './config';
import type { ReviewSession } from './review';
import type { Character } from './character';
import type { Lesson } from './lessons';
import type { WaterEntry, WaterPreset } from './water';
import type { Repeat } from './time';
import type { FastingData, FastingPlan, FastMark } from './fasting';

/** One remembered turn. Only plain text is kept between turns (see agent.ts for why). */
export interface Turn {
  role: 'user' | 'assistant';
  text: string;
  /** For the app's chat only (the AI reads just the text): the reply's mood, and gallery pictures drawn with it. */
  mood?: string;
  pictures?: string[];
}

export interface Memory {
  id: number;
  text: string;
  createdAt: string;
}

export interface WebSession {
  /** sha256 of the session id in the cookie. */
  hash: string;
  userId: string;
  chatKey: string;
  createdAt: string;
  lastSeen: string;
  /** Browser, for the device list. */
  device: string;
}

export interface Reminder {
  id: number;
  chatKey: string;
  text: string;
  /** ISO 8601 instant. */
  dueAt: string;
  /** Repeating reminders are rescheduled after they fire. */
  repeat?: Repeat;
  /** Keeps following up every `everyMin` minutes until marked done or `stopAt` (local HH:MM) passes. */
  untilDone?: { everyMin: number; stopAt: string };
  /** For until-done reminders: the first time of the current day's run (the next day starts from its wall-clock time). */
  firstAt?: string;
  /** Local days (YYYY-MM-DD) the user marked it done. */
  doneDays?: string[];
  /** Set on reminders kept only for their done record, after they were cancelled or finished. */
  endedAt?: string;
}

export interface Todo {
  id: number;
  title: string;
  createdAt: string;
}

export interface FoodEntry {
  id: number;
  /** ISO instant the food was eaten. */
  ts: string;
  /** Local day YYYY-MM-DD. */
  day: string;
  meal: 'breakfast' | 'lunch' | 'dinner' | 'snack';
  name: string;
  portion: string;
  kcal: number;
  protein: number;
  carbs: number;
  fat: number;
}

/** Money in or out, from a slip, an email or the chat. Amounts are positive; the category says which way it went. */
export interface Txn {
  id: number;
  /** ISO instant. */
  ts: string;
  /** Local day YYYY-MM-DD. */
  day: string;
  amount: number;
  /** Set only when not THB. */
  currency?: string;
  /** A charge made in another currency and logged in baht: the original amount and the rate used (an estimate until a statement shows the real baht). */
  orig?: { amount: number; currency: string; rate: number };
  category: string;
  payee: string;
  account?: string;
  /** Slip or bank reference number, for spotting duplicates. */
  ref?: string;
  note?: string;
  /** Part paid by a co-pay scheme or discount (e.g. ไทยช่วยไทย 60/40). */
  discount?: number;
  source: 'slip' | 'email' | 'chat';
  emailId?: string;
  /** How it was paid. Unset: guessed from the account (see methodOf in money.ts). */
  method?: 'card' | 'bank' | 'cash' | 'wallet';
  /** The credit card: the one used for a purchase, or the one paid off by a card bill payment. */
  card?: string;
  /** For a loan instalment: which saved loan it paid, and the interest part of it when known. */
  loan?: string;
  interest?: number;
  /** The slip, receipt or statement it was read from, kept in data/receipts (see receipts.ts). */
  doc?: string;
  /** For a move between the user's own accounts (own, savings): the account it went into. */
  toAccount?: string;
}

export interface Budget {
  /** Monthly spending limit, THB. */
  monthly?: number;
  /** Per-category monthly limits, THB. */
  categories?: Record<string, number>;
  /** Day the budget month starts (e.g. 25 for payday). Default 1. */
  startDay?: number;
  /** Credit cards' statement and due days (days of the month), and how many days ahead to remind (default 3). */
  cards?: {
    name: string;
    statementDay: number;
    dueDay: number;
    remindDays?: number;
    /** The latest statement read from the bank: the day it closed, its total, when it's due, and the minimum to pay. */
    statement?: { closed: string; total: number; due: string; minimum?: number };
  }[];
  /**
   * Loans paid in monthly instalments: the instalment, its due day, and optionally the lender, the amount still owed
   * (as of balanceAt, an ISO instant: payments logged after it come off), the last month (YYYY-MM) and reminder days.
   */
  /**
   * Loans paid monthly. `rate` is the interest in % a year. `revolving` is a credit line paid at the user's own pace (a
   * cash card): `payment` is then what they pay a month, and interest builds up by the day on what's owed.
   */
  loans?: { name: string; payment: number; dueDay: number; lender?: string; balance?: number; balanceAt?: string; end?: string; remindDays?: number; rate?: number; revolving?: boolean }[];
  /** Bank accounts, e-wallets and cash: what was in each at a time; logged transactions since move it (see accounts.ts). */
  accounts?: { name: string; balance: number; balanceAt: string }[];
  /** Monthly limits on what's paid to some shops or services (e.g. game top-ups): any of `words` in the payee or note. */
  payees?: { name: string; words: string[]; limit: number }[];
  /** Subscriptions the user told about: what's charged, how often, and on which day (and month, for yearly ones). */
  subscriptions?: { name: string; amount: number; cadence: 'monthly' | 'yearly'; day: number; month?: number }[];
  /** Repeating charges found in the log that the user was already told about (payee:cadence). */
  subscriptionsSeen?: string[];
  /** Payees the user said aren't subscriptions (e.g. in-game purchases bought now and then at the same price). */
  notSubscriptions?: string[];
}

/** A food in the user's own database (by barcode, from a nutrition label, or corrected by the user). */
export interface PersonalFood {
  id: number;
  barcode?: string;
  /** Thai Food Composition Database code (e.g. "Z060002"). */
  fcdCode?: string;
  name: string;
  brand?: string;
  /** What the numbers are for, e.g. "1 pack (60 g)". */
  serving: string;
  kcal: number;
  protein: number;
  carbs: number;
  fat: number;
  /** Where the numbers come from: thaifcd = Thai Food Composition Database (INMU), usda = USDA FoodData Central. */
  source: 'openfoodfacts' | 'label' | 'user' | 'estimate' | 'thaifcd' | 'usda';
  updatedAt: string;
  timesLogged: number;
}

export interface BodyProfile {
  sex?: 'male' | 'female';
  /** Birth year, so the age stays right. */
  birthYear?: number;
  heightCm?: number;
  weightKg?: number;
  activity?: 'sedentary' | 'light' | 'moderate' | 'active' | 'very_active';
  goal?: 'lose' | 'maintain' | 'gain';
  /** Own daily calorie target, overriding the calculated one. */
  targetKcal?: number;
}

export interface City {
  name: string;
  country?: string;
  lat: number;
  lon: number;
}

/** Bot-wide settings changed from chat with /settings, /model, /setcity, /addtopic... */
export interface Settings {
  /** Birth date and passwords for locked PDFs (bank statements), and which way opened each bank's files. Never exported. */
  pdfSecrets?: PdfSecrets;
  /** Time-to-leave alerts for calendar events with a place (commute.ts). */
  commute?: CommuteSettings;
  /** The last location shared in chat, and when: a starting point for travel times for a few hours. */
  lastLocation?: { lat: number; lon: number; at: string };
  /** The last encrypted backup to Google Drive (backup.ts). */
  backup?: BackupStatus;
  /** Reading the Google Cloud bill from its BigQuery export (cloudbill.ts). */
  cloudBill?: CloudBillSettings;
  model?: string;
  effort?: Effort;
  translateTo?: string;
  newsTopics?: string[];
  city?: City;
  /** Name the bot calls itself (overrides BOT_NAME). */
  botName?: string;
  /** Ready-made personality key from personas.ts, or "custom". */
  personaKey?: string;
  /** Personality description (a preset's text, or the user's own). */
  persona?: string;
  /** Standing instructions from the user ("always reply in Thai", "use emoji"), kept across personalities. */
  preferences?: string[];
  /** The bot's character sheet (looks, birthday, likes…), kept across personalities. */
  character?: Character;
  /** A gallery picture of the character for each mood ("happy" → picture id), sent with replies in that mood. */
  moodPictures?: Record<string, string>;
  /** When to send the mood picture in Telegram/LINE: never, when the mood changes (default), or with every reply. */
  moodPhotos?: 'off' | 'change' | 'always';
  /** A silent copy of each app chat in Telegram (false: none). On by default. */
  appChatCopies?: boolean;
  /** Default art style for pictures of the character (/draw style). */
  pictureStyle?: string;
  /** Daily water goal (ml) and quick-add sizes. */
  waterGoalMl?: number;
  waterPresets?: WaterPreset[];
  /** Daily quiz time on lessons due ("HH:MM"), set with /quiz daily; unset = no daily quiz. */
  quizTime?: string;
  /** Times ("HH:MM", up to 4) a WaniKani review starts in chat by itself, and how many items each; unset = none. */
  reviewTimes?: string[];
  reviewCount?: number;
  /** Gemini prebuilt voice for spoken replies, and how to speak. */
  ttsVoice?: string;
  /** A different voice per language (overrides ttsVoice for that language), e.g. { th: 'Leda', ja: 'Autonoe' }. */
  ttsVoiceByLang?: { th?: string; ja?: string };
  speakingStyle?: string;
  /** JLPT level for kanji/word of the day when WaniKani isn't connected. */
  jlptLevel?: 'N5' | 'N4' | 'N3' | 'N2' | 'N1';
  /** Active roleplay scene, if any. */
  roleplay?: { scenario: string; startedAt: string };
  /** Speak replies: never, only when answering a voice note, or always. */
  voiceReplies?: 'off' | 'voice-notes' | 'always';
  /**
   * Daily AI spending limits (USD) set in chat with /limit, overriding the .env values.
   * A missing field uses .env; null means off.
   */
  limits?: Partial<Record<LimitScope, { warnUsd?: number | null; capUsd?: number | null }>>;
}

/** "all" is the total across providers. */
export type LimitScope = 'all' | 'gemini' | 'claude';

export interface UsageRow {
  ts: string;
  /** What the call was for: chat, briefing, voice, ... */
  kind: string;
  model: string;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  webSearches: number;
  cost: number;
  /** Gemini only: through Vertex AI or the Gemini API key (rows from before this was recorded have none). */
  via?: 'vertex' | 'key';
}

/** A Hermes task that was running when the store was last saved, so a restart can keep waiting for it. */
export interface HermesRun {
  id: number;
  chatKey: string;
  task: string;
  runId: string;
  deep?: boolean;
  /** When it was sent (ms). */
  started: number;
}

/** Kinds of things the AI can delete that can be brought back for a day (undo.ts). */
export type TrashKind = 'memory' | 'food' | 'money' | 'water' | 'preference' | 'lesson';

/** Something deleted, kept for a day so it can be brought back. */
export interface Trashed {
  id: number;
  chatKey: string;
  kind: TrashKind;
  /** ISO time it was deleted. */
  at: string;
  /** What it was, for the Undo button and /undo ("Lunch ฿120"). */
  label: string;
  item: unknown;
  /**
   * Water logged with a food entry; a preference's place in the list; for a transaction, the look-alikes that were
   * logged beside it (so are separate payments, not copies of it).
   */
  extra?: { water?: WaterEntry[]; index?: number; alongside?: number[] };
  /** The bin number of the first thing deleted in the same reply, so one button can bring them all back. */
  group?: number;
}

/** How long something deleted can still be brought back. */
export const TRASH_MS = 24 * 3_600_000;

interface Data {
  nextId: number;
  /** Deleted things that can still be brought back (for TRASH_MS). */
  trash?: Trashed[];
  /** Hermes tasks still running. */
  hermesRuns: HermesRun[];
  /** Water drunk, per chat. */
  water: Record<string, WaterEntry[]>;
  /** Signed-in web app devices (only a hash of each session id is kept). */
  webSessions: WebSession[];
  history: Record<string, Turn[]>;
  /** Memories, todos: per person, keyed by chat. */
  memories: Record<string, Memory[]>;
  /** Lessons taught, per chat (what was taught, and the quiz schedule). */
  lessons: Record<string, Lesson[]>;
  todos: Record<string, Todo[]>;
  reminders: Reminder[];
  /** Cancelled or finished reminders that have a done record, so the record isn't lost. */
  endedReminders: Reminder[];
  settings: Settings;
  usage: UsageRow[];
  /** Kanji and words already sent as "of the day", newest last. */
  japanese: { kanji: string[]; words: string[] };
  food: Record<string, FoodEntry[]>;
  body: Record<string, BodyProfile>;
  weights: Record<string, { day: string; kg: number }[]>;
  /** WaniKani review in progress, per chat. */
  reviews: Record<string, ReviewSession>;
  /** Last local day (YYYY-MM-DD) each scheduled job or one-a-day alert ran. */
  ranOn: Record<string, string>;
  money: Record<string, Txn[]>;
  /** The user's own food database, per chat. */
  foodDb: Record<string, PersonalFood[]>;
  budgets: Record<string, Budget>;
  /** Gmail message ids already read for transactions. */
  moneySeen: string[];
  /** Intermittent fasting plan and marks, per chat. */
  fasting: Record<string, FastingData>;
}

const empty = (): Data => ({
  nextId: 1,
  hermesRuns: [],
  webSessions: [],
  water: {},
  history: {},
  memories: {},
  lessons: {},
  todos: {},
  reminders: [],
  endedReminders: [],
  settings: {},
  usage: [],
  japanese: { kanji: [], words: [] },
  food: {},
  body: {},
  weights: {},
  reviews: {},
  ranOn: {},
  money: {},
  foodDb: {},
  budgets: {},
  moneySeen: [],
  fasting: {},
});

/**
 * Tiny JSON-file store. Fine for a personal bot with a handful of chats;
 * writes are atomic (write temp file, then rename).
 */
export class Store {
  private data: Data;
  private file: string | null;
  /** Slips and statements the user sent, kept beside the transactions read from them. */
  readonly receipts: Receipts;

  constructor(dir: string | null) {
    this.file = dir ? join(dir, 'store.json') : null;
    this.receipts = new Receipts(dir ? join(dir, 'receipts') : null);
    this.data = empty();
    if (dir && this.file) {
      mkdirSync(dir, { recursive: true });
      try {
        const raw = JSON.parse(readFileSync(this.file, 'utf8'));
        // Older files kept the daily nudge in `nudgedOn`.
        if (raw.nudgedOn && !raw.ranOn) raw.ranOn = Object.fromEntries(Object.entries(raw.nudgedOn).map(([k, v]) => [`nudge:${k}`, v]));
        delete raw.nudgedOn;
        this.data = { ...empty(), ...raw };
      } catch {
        // First run, or unreadable file: start fresh.
      }
    }
  }

  private batching = false;
  private unsaved = false;

  /**
   * Runs `fn` and writes the file once at the end, so stopping midway can't leave half of a change on disk (something
   * removed but not yet in the bin). `fn` must not await.
   */
  atomically<T>(fn: () => T): T {
    if (this.batching) return fn();
    this.batching = true;
    try {
      return fn();
    } finally {
      this.batching = false;
      if (this.unsaved) {
        this.unsaved = false;
        this.save();
      }
    }
  }

  private save() {
    if (this.batching) {
      this.unsaved = true;
      return;
    }
    if (!this.file) return;
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.data, null, 1));
    renameSync(tmp, this.file);
  }

  // --- Hermes tasks still running ---

  // --- water ---

  water(chatKey: string, day?: string): WaterEntry[] {
    const all = this.data.water[chatKey] ?? [];
    return day ? all.filter((w) => w.day === day) : all;
  }

  addWater(chatKey: string, entry: Omit<WaterEntry, 'id'>): WaterEntry {
    const w = { ...entry, id: this.data.nextId++ };
    // Keep about a year of drinks.
    this.data.water[chatKey] = [...this.water(chatKey), w].slice(-5000);
    this.save();
    return w;
  }

  removeWater(chatKey: string, id: number): WaterEntry | null {
    const w = this.water(chatKey).find((x) => x.id === id) ?? null;
    if (w) {
      this.data.water[chatKey] = this.water(chatKey).filter((x) => x.id !== id);
      this.save();
    }
    return w;
  }

  // --- web app sessions ---

  webSessions(): WebSession[] {
    return this.data.webSessions;
  }

  setWebSessions(sessions: WebSession[]) {
    this.data.webSessions = sessions;
    this.save();
  }

  hermesRuns(): HermesRun[] {
    return this.data.hermesRuns;
  }

  setHermesRuns(runs: HermesRun[]) {
    this.data.hermesRuns = runs;
    this.save();
  }

  // --- conversation ---

  history(chatKey: string): Turn[] {
    return this.data.history[chatKey] ?? [];
  }

  /**
   * Appends a finished exchange. Past `limit` turns, the oldest are cut in one go down to 60% of it (40 → 24), not
   * two at a time: between cuts the history only grows at the end, so the AI provider's prompt cache can reuse it on
   * the next message. The window always starts with a user turn.
   */
  appendExchange(chatKey: string, user: string, assistant: string, limit: number, extra: { mood?: string } = {}) {
    let turns: Turn[] = [...this.history(chatKey), { role: 'user' as const, text: user }, { role: 'assistant' as const, text: assistant, ...(extra.mood ? { mood: extra.mood } : {}) }];
    if (turns.length > limit) turns = turns.slice(turns.length - Math.max(2, Math.floor(limit * 0.6)));
    while (turns.length && turns[0].role !== 'user') turns.shift();
    this.data.history[chatKey] = turns;
    this.save();
  }

  /** Notes gallery pictures drawn with the latest reply, so the app's chat can show them again later. */
  notePictures(chatKey: string, ids: string[]) {
    const turns = this.history(chatKey);
    const last = turns.at(-1);
    if (!ids.length || last?.role !== 'assistant') return;
    this.data.history[chatKey] = [...turns.slice(0, -1), { ...last, pictures: [...(last.pictures ?? []), ...ids] }];
    this.save();
  }

  clearHistory(chatKey: string) {
    delete this.data.history[chatKey];
    this.save();
  }

  // --- lessons ---

  lessons(chatKey: string): Lesson[] {
    return this.data.lessons[chatKey] ?? [];
  }

  setLessons(chatKey: string, lessons: Lesson[]) {
    this.data.lessons[chatKey] = lessons;
    this.save();
  }

  /** A fresh id (shared counter with memories, reminders and to-dos). */
  newId(): number {
    const id = this.data.nextId++;
    this.save();
    return id;
  }

  // --- memories ---

  memories(chatKey: string): Memory[] {
    return this.data.memories[chatKey] ?? [];
  }

  addMemory(chatKey: string, text: string): Memory {
    const m = { id: this.data.nextId++, text, createdAt: new Date().toISOString() };
    this.data.memories[chatKey] = [...this.memories(chatKey), m];
    this.save();
    return m;
  }

  removeMemory(chatKey: string, id: number): boolean {
    const before = this.memories(chatKey);
    const after = before.filter((m) => m.id !== id);
    this.data.memories[chatKey] = after;
    this.save();
    return after.length !== before.length;
  }

  // --- todos ---

  todos(chatKey: string): Todo[] {
    return this.data.todos[chatKey] ?? [];
  }

  addTodo(chatKey: string, title: string): Todo {
    const t = { id: this.data.nextId++, title, createdAt: new Date().toISOString() };
    this.data.todos[chatKey] = [...this.todos(chatKey), t];
    this.save();
    return t;
  }

  /** Removes a todo by id. */
  completeTodo(chatKey: string, id: number): Todo | null {
    const t = this.todos(chatKey).find((x) => x.id === id) ?? null;
    if (t) {
      this.data.todos[chatKey] = this.todos(chatKey).filter((x) => x.id !== id);
      this.save();
    }
    return t;
  }

  clearTodos(chatKey: string): number {
    const n = this.todos(chatKey).length;
    delete this.data.todos[chatKey];
    this.save();
    return n;
  }

  // --- reminders ---

  reminders(chatKey?: string): Reminder[] {
    return chatKey ? this.data.reminders.filter((r) => r.chatKey === chatKey) : this.data.reminders;
  }

  addReminder(chatKey: string, text: string, dueAt: Date, repeat: Repeat = 'none', untilDone?: Reminder['untilDone'], doneDays?: string[]): Reminder {
    const r: Reminder = {
      id: this.data.nextId++,
      chatKey,
      text,
      dueAt: dueAt.toISOString(),
      ...(repeat !== 'none' ? { repeat } : {}),
      ...(untilDone ? { untilDone, firstAt: dueAt.toISOString() } : {}),
      ...(doneDays?.length ? { doneDays: [...new Set(doneDays)].sort() } : {}),
    };
    this.data.reminders.push(r);
    this.save();
    return r;
  }

  /** Puts a fired repeating reminder back with its next time (same id, so it can still be cancelled). */
  rescheduleReminder(r: Reminder, next: Date, firstOfDay = false) {
    this.data.reminders.push({ ...r, dueAt: next.toISOString(), ...(firstOfDay ? { firstAt: next.toISOString() } : {}) });
    this.save();
  }

  /** Replaces a pending reminder (same id and chat) with `r`. */
  updateReminder(r: Reminder) {
    this.data.reminders = this.data.reminders.map((x) => (x.id === r.id && x.chatKey === r.chatKey ? r : x));
    this.save();
  }

  /** Removes a pending reminder; one with a done record is kept in endedReminders so the record stays. */
  removeReminder(chatKey: string, id: number): boolean {
    const r = this.takeReminder(chatKey, id);
    if (r?.doneDays?.length) {
      this.data.endedReminders = [...this.data.endedReminders.filter((x) => !(x.id === id && x.chatKey === chatKey)), { ...r, endedAt: new Date().toISOString() }].slice(-100);
      this.save();
    }
    return !!r;
  }

  /** Removes and returns a pending reminder (without keeping its record: the caller carries it over). */
  takeReminder(chatKey: string, id: number): Reminder | null {
    const r = this.data.reminders.find((x) => x.id === id && x.chatKey === chatKey) ?? null;
    if (r) {
      this.data.reminders = this.data.reminders.filter((x) => x !== r);
      this.save();
    }
    return r;
  }

  /** Cancelled or finished reminders kept for their done record. */
  endedReminders(chatKey: string): Reminder[] {
    return this.data.endedReminders.filter((r) => r.chatKey === chatKey);
  }

  /** Takes an ended reminder's record out of the archive (when a new reminder replaces it). */
  takeEndedReminder(chatKey: string, id: number): Reminder | null {
    const r = this.data.endedReminders.find((x) => x.id === id && x.chatKey === chatKey) ?? null;
    if (r) {
      this.data.endedReminders = this.data.endedReminders.filter((x) => x !== r);
      this.save();
    }
    return r;
  }

  /** Removes and returns reminders due at or before `now`. */
  takeDueReminders(now: Date): Reminder[] {
    const due = this.data.reminders.filter((r) => Date.parse(r.dueAt) <= now.getTime());
    if (due.length) {
      this.data.reminders = this.data.reminders.filter((r) => !due.includes(r));
      this.save();
    }
    return due;
  }

  // --- settings ---

  settings(): Settings {
    return this.data.settings;
  }

  updateSettings(patch: Partial<Settings>) {
    this.data.settings = { ...this.data.settings, ...patch };
    this.save();
  }

  // --- usage log ---

  addUsage(row: UsageRow) {
    this.data.usage.push(row);
    this.save();
  }

  usage(): UsageRow[] {
    return this.data.usage;
  }

  /** Removes and returns usage rows older than `cutoff`. */
  takeUsageBefore(cutoff: Date): UsageRow[] {
    const old = this.data.usage.filter((u) => Date.parse(u.ts) < cutoff.getTime());
    if (old.length) {
      this.data.usage = this.data.usage.filter((u) => Date.parse(u.ts) >= cutoff.getTime());
      this.save();
    }
    return old;
  }

  // --- Japanese of the day ---

  japaneseHistory(): { kanji: string[]; words: string[] } {
    return this.data.japanese;
  }

  addJapanese(kind: 'kanji' | 'words', item: string) {
    const list = this.data.japanese[kind].filter((x) => x !== item);
    this.data.japanese[kind] = [...list, item].slice(-500);
    this.save();
  }

  // --- food and body ---

  food(chatKey: string, day?: string): FoodEntry[] {
    const all = this.data.food[chatKey] ?? [];
    return day ? all.filter((f) => f.day === day) : all;
  }

  addFood(chatKey: string, entry: Omit<FoodEntry, 'id'>): FoodEntry {
    const f = { ...entry, id: this.data.nextId++ };
    // Keep about a year of entries.
    this.data.food[chatKey] = [...(this.data.food[chatKey] ?? []), f].slice(-3000);
    this.save();
    return f;
  }

  /** Removes a food diary entry, and the water logged with it (a drink). */
  removeFood(chatKey: string, id: number): FoodEntry | null {
    const f = this.food(chatKey).find((x) => x.id === id) ?? null;
    if (f) {
      this.data.food[chatKey] = this.food(chatKey).filter((x) => x.id !== id);
      if (this.water(chatKey).some((w) => w.foodId === id)) this.data.water[chatKey] = this.water(chatKey).filter((w) => w.foodId !== id);
      this.save();
    }
    return f;
  }

  // --- intermittent fasting ---

  fasting(chatKey: string): FastingData {
    return this.data.fasting[chatKey] ?? { marks: [] };
  }

  /** Sets the plan, or removes it with undefined (the marks stay). */
  setFastingPlan(chatKey: string, plan: FastingPlan | undefined) {
    const f = this.fasting(chatKey);
    this.data.fasting[chatKey] = plan ? { ...f, plan } : { marks: f.marks };
    this.save();
  }

  addFastMark(chatKey: string, mark: FastMark) {
    const f = this.fasting(chatKey);
    const marks = [...f.marks, mark].sort((a, b) => a.ts.localeCompare(b.ts)).slice(-500);
    this.data.fasting[chatKey] = { ...f, marks };
    this.save();
  }

  /** Removes the newest mark (by time). */
  removeLastFastMark(chatKey: string): FastMark | null {
    const f = this.fasting(chatKey);
    const last = f.marks.at(-1) ?? null;
    if (last) {
      this.data.fasting[chatKey] = { ...f, marks: f.marks.slice(0, -1) };
      this.save();
    }
    return last;
  }

  body(chatKey: string): BodyProfile {
    return this.data.body[chatKey] ?? {};
  }

  updateBody(chatKey: string, patch: Partial<BodyProfile>) {
    this.data.body[chatKey] = { ...this.body(chatKey), ...patch };
    this.save();
  }

  weights(chatKey: string): { day: string; kg: number }[] {
    return this.data.weights[chatKey] ?? [];
  }

  logWeight(chatKey: string, day: string, kg: number) {
    const list = this.weights(chatKey).filter((w) => w.day !== day);
    this.data.weights[chatKey] = [...list, { day, kg }].sort((a, b) => a.day.localeCompare(b.day)).slice(-1000);
    this.updateBody(chatKey, { weightKg: kg });
  }

  // --- WaniKani review in chat ---

  review(chatKey: string): ReviewSession | undefined {
    return this.data.reviews[chatKey];
  }

  setReview(chatKey: string, s: ReviewSession | null) {
    if (s) this.data.reviews[chatKey] = s;
    else delete this.data.reviews[chatKey];
    this.save();
  }

  // --- personal food database ---

  foodDb(chatKey: string): PersonalFood[] {
    return this.data.foodDb[chatKey] ?? [];
  }

  /**
   * Adds a food, or updates the one with the same barcode (or, without a barcode, the same name and brand).
   * Keeps its id and how often it was logged.
   */
  saveFood(chatKey: string, f: Omit<PersonalFood, 'id' | 'updatedAt' | 'timesLogged'>): PersonalFood {
    const list = this.foodDb(chatKey);
    const key = (x: { name: string; brand?: string }) => `${x.name}|${x.brand ?? ''}`.trim().toLowerCase();
    const old = list.find((x) =>
      f.barcode ? x.barcode === f.barcode : f.fcdCode ? x.fcdCode === f.fcdCode : !x.barcode && !x.fcdCode && key(x) === key(f),
    );
    const clean = Object.fromEntries(Object.entries(f).filter(([, v]) => v !== undefined && v !== '')) as typeof f;
    const item: PersonalFood = { id: old?.id ?? this.data.nextId++, timesLogged: old?.timesLogged ?? 0, ...clean, updatedAt: new Date().toISOString() };
    this.data.foodDb[chatKey] = [...list.filter((x) => x !== old), item];
    this.save();
    return item;
  }

  removeFoodDbItem(chatKey: string, id: number): PersonalFood | null {
    const f = this.foodDb(chatKey).find((x) => x.id === id) ?? null;
    if (f) {
      this.data.foodDb[chatKey] = this.foodDb(chatKey).filter((x) => x.id !== id);
      this.save();
    }
    return f;
  }

  /** Counts one more meal logged with this food (most-logged foods come first in /fooddb). */
  noteFoodLogged(chatKey: string, id: number) {
    const f = this.foodDb(chatKey).find((x) => x.id === id);
    if (!f) return;
    f.timesLogged++;
    this.save();
  }

  // --- money ---

  money(chatKey: string): Txn[] {
    return this.data.money[chatKey] ?? [];
  }

  addMoney(chatKey: string, t: Omit<Txn, 'id'>): Txn {
    const txn = { id: this.data.nextId++, ...t };
    // Keep a few years of transactions.
    this.data.money[chatKey] = [...this.money(chatKey), txn].sort((a, b) => a.ts.localeCompare(b.ts)).slice(-10000);
    this.save();
    return txn;
  }

  updateMoney(chatKey: string, id: number, patch: Partial<Omit<Txn, 'id'>>): Txn | null {
    const t = this.money(chatKey).find((x) => x.id === id);
    if (!t) return null;
    Object.assign(t, patch);
    this.save();
    return t;
  }

  /** `keepFile`: the slip stays for now (the deletion can be undone; it goes when the undo expires). */
  removeMoney(chatKey: string, id: number, keepFile = false): Txn | null {
    const t = this.money(chatKey).find((x) => x.id === id) ?? null;
    if (t) {
      this.data.money[chatKey] = this.money(chatKey).filter((x) => x.id !== id);
      this.save();
      // The slip goes with the last transaction read from it.
      if (!keepFile) this.dropUnusedDoc(chatKey, t.doc);
    }
    return t;
  }

  private dropUnusedDoc(chatKey: string, doc: string | undefined) {
    if (!doc || this.money(chatKey).some((x) => x.doc === doc)) return;
    if ((this.data.trash ?? []).some((x) => x.kind === 'money' && (x.item as Txn).doc === doc)) return;
    this.receipts.remove(doc);
  }

  // --- deleted things that can be brought back ---

  /** Keeps something just deleted for a day, so it can be brought back. `group`: see Trashed. */
  trashItem(chatKey: string, kind: TrashKind, label: string, item: unknown, extra?: Trashed['extra'], now = new Date(), group?: number): Trashed {
    const id = this.data.nextId++;
    const t: Trashed = { id, chatKey, kind, at: now.toISOString(), label: label.slice(0, 80), item, ...(extra ? { extra } : {}), group: group ?? id };
    this.data.trash = [...(this.data.trash ?? []), t];
    // After adding: a slip shared with an older, expired deletion is still needed by this one.
    this.pruneTrash(now);
    this.save();
    return t;
  }

  /** What this chat deleted in the last day, newest first. */
  trashed(chatKey: string, now = new Date()): Trashed[] {
    return (this.data.trash ?? []).filter((x) => x.chatKey === chatKey && now.getTime() - Date.parse(x.at) < TRASH_MS).reverse();
  }

  /** Puts a deleted thing back where it was. Null when it's gone (expired, or brought back already). */
  restore(chatKey: string, id: number, now = new Date()): Trashed | null {
    const t = this.trashed(chatKey, now).find((x) => x.id === id);
    if (!t) return null;
    const byId = <T extends { id: number }>(list: T[], item: T) => [...list.filter((x) => x.id !== item.id), item].sort((a, b) => a.id - b.id);
    switch (t.kind) {
      case 'memory':
        this.data.memories[chatKey] = byId(this.memories(chatKey), t.item as Memory);
        break;
      case 'lesson':
        this.data.lessons[chatKey] = byId(this.lessons(chatKey), t.item as Lesson);
        break;
      case 'food':
        this.data.food[chatKey] = byId(this.food(chatKey), t.item as FoodEntry);
        for (const w of t.extra?.water ?? []) this.data.water[chatKey] = byId(this.water(chatKey), w);
        break;
      case 'water':
        this.data.water[chatKey] = byId(this.water(chatKey), t.item as WaterEntry);
        break;
      case 'money':
        this.data.money[chatKey] = byId(this.money(chatKey), t.item as Txn);
        break;
      case 'preference': {
        const prefs = [...(this.data.settings.preferences ?? [])];
        prefs.splice(Math.min(t.extra?.index ?? prefs.length, prefs.length), 0, t.item as string);
        this.data.settings = { ...this.data.settings, preferences: prefs };
        break;
      }
    }
    this.data.trash = (this.data.trash ?? []).filter((x) => x !== t);
    this.save();
    return t;
  }

  /** Forgets deleted things older than a day (and a slip no transaction uses any more). */
  private pruneTrash(now: Date) {
    const all = this.data.trash ?? [];
    const old = all.filter((x) => now.getTime() - Date.parse(x.at) >= TRASH_MS);
    if (!old.length) return;
    this.data.trash = all.filter((x) => !old.includes(x));
    for (const x of old) if (x.kind === 'money') this.dropUnusedDoc(x.chatKey, (x.item as Txn).doc);
  }

  budget(chatKey: string): Budget {
    return this.data.budgets[chatKey] ?? {};
  }

  updateBudget(chatKey: string, patch: Partial<Budget>) {
    const next = { ...this.budget(chatKey), ...patch };
    for (const k of Object.keys(next) as (keyof Budget)[]) if (next[k] === undefined) delete next[k];
    this.data.budgets[chatKey] = next;
    this.save();
  }

  moneySeen(): string[] {
    return this.data.moneySeen;
  }

  markMoneySeen(ids: string[]) {
    this.data.moneySeen = [...new Set([...this.data.moneySeen, ...ids])].slice(-5000);
    this.save();
  }

  // --- once-a-day bookkeeping ---

  ranOn(key: string): string | undefined {
    return this.data.ranOn[key];
  }

  markRan(key: string, day: string) {
    this.data.ranOn[key] = day;
    this.save();
  }
}
