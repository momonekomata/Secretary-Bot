import { BudgetExceeded, type Agent, type IncomingImage } from './agent';
import { importThaiFcdFile, importThaiFcdLink } from './thaifcd';
import { findBarcodes, findSlipQr } from './barcode';
import { slipQrNote } from './slipqr';
import type { Usage } from './models';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Briefings } from './briefings';
import { runCommand, SLOW_COMMANDS, type Button, type CommandReply } from './commands';
import type { Config } from './config';
import type { GenerateContent } from './llm/gemini';
import { withProposals } from './hermes';
import { takeCalendarDeletes, takeDeleted, undoButtons } from './undo';
import type { Store } from './store';
import { joinSpeech, splitLanguages, styleRejected, trimSilence, wav, voiceName, modelUnavailable, type SpeechLang, speakable, synthesize, toGeminiAudio, TTS_MODELS, type Speech } from './audio';
import { documentKind, FILE_ASK, fileToInput, pdfLocked, UserFacingError } from './documents';
import { hasQpdf, keepLocked, stillLocked, unlockPdf } from './pdfunlock';
import type { JapaneseDaily } from './japanese';
import type { Reviews } from './review';
import { lang, t } from './i18n';
import type { WebApp } from './webapp';
import { formatTime } from './time';
import { airQuality, forecast, formatWeather, reverseGeocode } from './weather';
import { transcribe, voicePrompt, type AudioInput } from './voice';

/** A chat platform the bot can push messages to (reminders, briefings, alerts). */
export interface Channel {
  /** Prefix of the chat keys this channel owns, e.g. "telegram". */
  readonly prefix: string;
  /** Sends `text` to the chat with id `chatId` (the part of the chat key after the prefix). */
  send(chatId: string, text: string, buttons?: Button[][]): Promise<void>;
  /** Sends a file, where the platform supports it. */
  sendFile?(chatId: string, name: string, data: Buffer, caption: string): Promise<void>;
  /** Sends without a sound or vibration, where the platform supports it. */
  sendSilently?(chatId: string, text: string): Promise<void>;
}

export class Channels {
  private byPrefix = new Map<string, Channel>();

  add(c: Channel) {
    this.byPrefix.set(c.prefix, c);
  }

  private resolve(chatKey: string): [Channel, string] {
    const i = chatKey.indexOf(':');
    const channel = this.byPrefix.get(chatKey.slice(0, i));
    if (!channel) throw new Error(`No channel for chat ${chatKey}`);
    return [channel, chatKey.slice(i + 1)];
  }

  async send(chatKey: string, text: string, buttons?: Button[][]) {
    const [channel, id] = this.resolve(chatKey);
    await channel.send(id, text, buttons);
  }

  /** Sends without a sound where the platform can (Telegram). Elsewhere nothing is sent: returns false. */
  async sendSilently(chatKey: string, text: string): Promise<boolean> {
    const [channel, id] = this.resolve(chatKey);
    if (!channel.sendSilently) return false;
    await channel.sendSilently(id, text);
    return true;
  }

  /** Sends a file where supported, otherwise just the caption. */
  async sendFile(chatKey: string, name: string, data: Buffer, caption: string) {
    const [channel, id] = this.resolve(chatKey);
    if (channel.sendFile) await channel.sendFile(id, name, data, caption);
    else await channel.send(id, `${caption}\n${t(`(Saved on the bot as backups/${name}.)`, `(บันทึกไว้ในบอทที่ backups/${name})`)}`);
  }
}

export interface IncomingMessage {
  platform: 'telegram' | 'line';
  chatKey: string;
  userId: string;
  userName?: string;
  text: string;
  images?: IncomingImage[];
  audio?: AudioInput;
  /** A document the user sent (PDF, Word, text...). */
  file?: { name: string; mime: string; data: Buffer };
  /** A shared location. */
  location?: { lat: number; lon: number };
}

/** A short message for the user when handling their message failed. */
export function friendlyError(e: unknown): string {
  if (e instanceof UserFacingError || e instanceof BudgetExceeded) return e.message;
  const status = (e as { status?: number }).status;
  if (status === 429) return t('The AI service is rate limiting me right now. Try again in a minute.', 'บริการ AI จำกัดการใช้งานอยู่ตอนนี้ ลองใหม่อีกครั้งในอีกสักนาทีนะ');
  if (status === 401 || status === 403)
    return t('My AI API key was rejected. Check GEMINI_API_KEY / ANTHROPIC_API_KEY on the bot.', 'คีย์ API ของ AI ถูกปฏิเสธ ลองตรวจ GEMINI_API_KEY / ANTHROPIC_API_KEY ในบอทดูนะ');
  if (status && status >= 500) return t('The AI service is having trouble right now. Try again shortly.', 'บริการ AI มีปัญหาอยู่ตอนนี้ ลองใหม่อีกสักครู่นะ');
  const msg = (e as Error)?.message ?? '';
  if (/needs (GEMINI|ANTHROPIC)_API_KEY|Google sign-in|too long for me/.test(msg)) return lang() === 'th' ? thaiPassthrough(msg) : msg;
  return t('Something went wrong on my side. Try again, or check the bot logs.', 'เกิดข้อผิดพลาดฝั่งบอท ลองใหม่อีกครั้ง หรือดู log ของบอท');
}

/** Thai for the known error messages friendlyError shows as-is (they are thrown in English elsewhere). */
function thaiPassthrough(msg: string): string {
  const model = /^The selected model (\S+) needs ((?:GEMINI|ANTHROPIC)_API_KEY)\./.exec(msg);
  if (model) return `โมเดล ${model[1]} ที่เลือกไว้ต้องใช้ ${model[2]} ตั้งค่าคีย์นี้ หรือเลือกโมเดลอื่นใน /settings`;
  if (/^Google sign-in has expired or was revoked/.test(msg)) return 'การเชื่อมต่อ Google หมดอายุหรือถูกยกเลิก รัน `npm run google-auth` ใหม่อีกครั้ง';
  return msg;
}

/**
 * What a Gemini "resource exhausted" (429) error is about. Google's message for every quota error says "check your
 * plan and billing details", so "billing" alone means nothing: only an explicit prepaid-credit message is "credit".
 * A per-day quota is "daily"; any other 429 is a per-minute "rate" limit (worth waiting out and retrying).
 */
export function quotaKind(message: string): 'credit' | 'daily' | 'rate' | null {
  if (/prepay|credits? (are |is )?(depleted|exhausted)|insufficient (funds|balance|credit)|out of credit/i.test(message)) return 'credit';
  if (!/\b429\b|RESOURCE_EXHAUSTED|too many requests|quota/i.test(message)) return null;
  if (/PerDay|per.?day|daily/i.test(message)) return 'daily';
  return 'rate';
}

/** One line telling the user why a voice reply couldn't be made. */
export function speechFailed(e: unknown): string {
  const raw = e instanceof BudgetExceeded ? e.message : String((e as Error)?.message ?? e);
  const reason = /ffmpeg/i.test(raw)
    ? t('ffmpeg is missing on the server.', 'เซิร์ฟเวอร์ไม่มี ffmpeg')
    : /no audio returned/i.test(raw)
      ? t('Gemini returned no audio.', 'Gemini ไม่ได้ส่งเสียงกลับมา')
      : /No Gemini speech model/i.test(raw)
        ? t('no Gemini speech model is available on your API key.', 'API key นี้ใช้โมเดลเสียงของ Gemini ไม่ได้เลย')
        : quotaKind(raw) === 'credit'
          ? t('the Gemini credit ran out (top up in Google AI Studio → Billing).', 'เครดิต Gemini หมด (เติมได้ที่ Google AI Studio → Billing)')
          : quotaKind(raw) === 'daily'
            ? t("today's Gemini speech quota is used up; it resets tomorrow.", 'โควตาเสียงของ Gemini วันนี้หมดแล้ว จะรีเซ็ตพรุ่งนี้')
            : quotaKind(raw) === 'rate'
              ? t('too many voice requests in a minute (a Gemini rate limit). Try again in a minute.', 'ขอเสียงถี่เกินไปในหนึ่งนาที (Gemini จำกัดอัตรา) ลองใหม่อีกครั้งในอีกสักครู่')
              : raw.slice(0, 200);
  return `🔇 ${t("I couldn't make the voice reply", 'สร้างเสียงตอบกลับไม่ได้')}: ${reason}`;
}


/** Platform-independent message handling: access control, commands, voice notes, chat. */
export class Secretary {
  constructor(
    private readonly cfg: Config,
    private readonly store: Store,
    readonly agent: Agent,
    private readonly briefings: Briefings,
    /** Gemini, for voice transcription; null when GEMINI_API_KEY is missing. */
    private readonly gemini: GenerateContent | null,
    private readonly status: () => Promise<string>,
    private readonly japanese?: JapaneseDaily,
    private readonly reviews?: Reviews,
  ) {}

  private allowList(platform: IncomingMessage['platform']) {
    return platform === 'telegram' ? this.cfg.telegram.allowedUsers : this.cfg.line.allowedUsers;
  }

  /** True when handling may take a while (AI or outside APIs), so the channel shows "typing…". */
  isSlow(m: IncomingMessage): boolean {
    if (!m.text.startsWith('/')) return true;
    return SLOW_COMMANDS.has(m.text.trim().split(/\s+/)[0].toLowerCase().replace(/@.*$/, ''));
  }

  /** Returns the reply to send, or null to stay silent. */
  async handle(m: IncomingMessage): Promise<CommandReply | null> {
    try {
      let reply = await this.route(m);
      // Pictures the AI drew during this reply go out with it.
      const drawn = this.agent.pictures?.take(m.chatKey) ?? [];
      const mood = this.agent.takeMood(m.chatKey);
      this.store.notePictures(m.chatKey, drawn.flatMap((p) => (p.id ? [p.id] : [])));
      if (drawn.length) {
        const base = reply ?? { text: '' };
        reply = { ...base, pictures: [...(base.pictures ?? []), ...drawn], buttons: base.buttons ?? [[{ label: t('⭐ Use as my look', '⭐ ใช้เป็นลุคของฉัน'), command: '/draw look' }]] };
      } else if (reply && mood) {
        // The picture for the reply's mood, when one is set (and the setting says to send it now).
        const pic = this.moodPicture(m.chatKey, mood);
        if (pic) reply = { ...reply, pictures: [...(reply.pictures ?? []), pic] };
      }
      // What the AI deleted can be undone for a day; a calendar event it wants to delete waits for a tap.
      const deleted = takeDeleted(m.chatKey);
      const cal = takeCalendarDeletes(m.chatKey);
      if (deleted.length || cal.lines.length) {
        const base = reply ?? { text: '' };
        reply = { ...base, text: [base.text, ...cal.lines].filter(Boolean).join('\n\n'), buttons: [...(base.buttons ?? []), ...cal.buttons, ...undoButtons(deleted)] };
      }
      // Tasks the AI prepared for Hermes wait for the user's tap.
      const proposed = this.agent.hermes?.take(m.chatKey) ?? [];
      return proposed.length ? withProposals(reply ?? { text: '' }, proposed) : reply;
    } catch (e) {
      // A spending cap is an answer, not an error.
      if (e instanceof BudgetExceeded) return { text: e.message };
      throw e;
    }
  }

  /** The mood each chat last got a picture for (so "when the mood changes" sends one only on a change). */
  private lastMood = new Map<string, string>();

  /** The picture for `mood` when one is set and the moodPhotos setting says to send it now. */
  private moodPicture(chatKey: string, mood: string) {
    const s = this.store.settings();
    const id = s.moodPictures?.[mood];
    const mode = s.moodPhotos ?? 'change';
    if (!id || mode === 'off') return null;
    if (mode === 'change' && this.lastMood.get(chatKey) === mood) return null;
    const pic = this.agent.pictures?.galleryImage(id) ?? null;
    if (pic) this.lastMood.set(chatKey, mood);
    return pic;
  }

  private notifier: ((chatKey: string, text: string) => Promise<void>) | null = null;
  private webapp: WebApp | null = null;

  /** The web app, for /app. */
  setWebApp(w: WebApp | null) {
    this.webapp = w;
  }

  /** Lets background jobs post to a chat (set once the channels exist). */
  setNotifier(fn: (chatKey: string, text: string) => Promise<void>) {
    this.notifier = fn;
  }

  private async route(m: IncomingMessage): Promise<CommandReply | null> {
    const notifier = this.notifier;
    const ctx = {
      notify: notifier ? (text: string) => notifier(m.chatKey, text) : undefined,
      chatKey: m.chatKey,
      userId: m.userId,
      agent: this.agent,
      store: this.store,
      cfg: this.cfg,
      briefings: this.briefings,
      status: this.status,
      japanese: this.japanese,
      reviews: this.reviews,
      webapp: this.webapp,
    };
    if (m.text.startsWith('/id')) return runCommand('/id', ctx);

    const allowed = this.allowList(m.platform);
    if (!allowed.length) {
      const name = m.platform === 'telegram' ? 'TELEGRAM_ALLOWED_USERS' : 'LINE_ALLOWED_USERS';
      const platform = m.platform === 'telegram' ? 'Telegram' : 'LINE';
      return {
        text: t(
          `This bot is not set up yet. Your ${platform} user id is ${m.userId}. Put it in ${name} (run \`npm run setup\`) and restart the bot.`,
          `บอทนี้ยังไม่ได้ตั้งค่า user id ${platform} ของคุณคือ ${m.userId} ใส่ไว้ใน ${name} (รัน \`npm run setup\`) แล้วรีสตาร์ตบอท`,
        ),
      };
    }
    if (!allowed.includes(m.userId)) return null; // a stranger: stay silent

    const command = await runCommand(m.text, ctx);
    if (command) return command;

    // During a WaniKani review, plain text messages are answers.
    if (this.reviews?.active(m.chatKey) && m.text && !m.audio && !m.file && !m.location && !m.images?.length) {
      return { text: await this.reviews.answer(m.chatKey, m.text) };
    }

    if (m.location) return { text: await this.location(m.location) };
    const mode = this.store.settings().voiceReplies ?? this.cfg.defaultVoiceReplies;
    if (m.audio) {
      const v = await this.voice(m);
      return { text: v.text, ...(v.reply && mode !== 'off' ? { speak: v.reply } : {}) };
    }
    if (!m.file && !m.images?.length && /^\s*\S*inmu\.mahidol\.ac\.th\/thaifcd\S*\s*$/i.test(m.text)) {
      const imported = await importThaiFcdLink(this.store, m.chatKey, m.text);
      if (imported) return { text: imported };
    }
    if (m.file && /\.(xls|html?)$/i.test(m.file.name)) {
      const imported = importThaiFcdFile(this.store, m.chatKey, m.file.data);
      if (imported) return { text: imported };
    }
    if (m.file) {
      // A locked PDF (a bank statement) is opened here with the saved birth date or passwords; the AI never sees them.
      let data = m.file.data;
      let opened = '';
      if (documentKind(m.file.name, m.file.mime) === 'pdf' && pdfLocked(data)) {
        const u = hasQpdf() ? await unlockPdf(this.store, m.file.name, data) : null;
        if (!u) {
          if (hasQpdf()) keepLocked(m.chatKey, m.file.name, data, m.text);
          return { text: stillLocked(m.file.name, 'chat') };
        }
        data = u.data;
        opened = t(`🔓 Opened with ${u.label}.\n\n`, `🔓 เปิดด้วย${u.label}\n\n`);
      }
      const f = fileToInput(m.file.name, m.file.mime, data);
      const notes = await this.photoNotes(m.chatKey, f.images ?? []);
      const ask = [m.text || FILE_ASK, notes].filter(Boolean).join('\n');
      return {
        text: opened + await this.agent.reply({
          chatKey: m.chatKey,
          text: ask,
          images: f.images,
          documents: f.documents,
          fileText: f.text,
          fileNames: [m.file.name],
          userName: m.userName,
        }),
      };
    }
    if (!m.text && !m.images?.length) return null;
    // Product barcodes in photos are read here (on the NAS, no AI) and passed on, so the AI can look the food up.
    const notes = await this.photoNotes(m.chatKey, m.images ?? []);
    const text = notes ? `${m.text}\n${notes}`.trim() : m.text;
    const reply = await this.agent.reply({ chatKey: m.chatKey, text, images: m.images, userName: m.userName });
    return { text: reply, ...(mode === 'always' ? { speak: reply } : {}) };
  }

  /**
   * Read on the NAS (no AI) from the photos and passed on to the AI: product barcodes, so it can look the food up,
   * and bank slip QR codes, whose transaction ref finds a slip that was already logged from any copy of it.
   */
  private async photoNotes(chatKey: string, images: { data: string }[]): Promise<string> {
    if (!images.length) return '';
    const found = await Promise.all(
      images.map(async (i, n) => {
        const buf = Buffer.from(i.data, 'base64');
        const [codes, qr] = await Promise.all([findBarcodes(buf), findSlipQr(buf)]);
        return { photo: n + 1, codes, qr };
      }),
    );
    const codes = [...new Set(found.flatMap((f) => f.codes))];
    const slips = found.flatMap((f) => (f.qr ? [{ photo: f.photo, qr: f.qr }] : []));
    return [codes.length ? `[Barcode in the photo: ${codes.join(', ')}]` : '', slips.length ? slipQrNote(slips, this.store.money(chatKey)) : ''].filter(Boolean).join('\n');
  }

  /** A shared location becomes the weather / nearby-places city. */
  private async location(loc: { lat: number; lon: number }): Promise<string> {
    const city = await reverseGeocode(loc.lat, loc.lon);
    this.store.updateSettings({ city, lastLocation: { lat: loc.lat, lon: loc.lon, at: new Date().toISOString() } });
    let weather = '';
    try {
      const [f, aq] = await Promise.all([forecast(city), airQuality(city).catch(() => null)]);
      weather = `\n\n${formatWeather(city, f, aq, 1)}`;
    } catch {
      // Weather is a bonus here; the location is saved either way.
    }
    const place = `${city.name}${city.country ? `, ${city.country}` : ''}`;
    const at = formatTime(new Date(), this.cfg.timezone);
    return t(
      `📍 Got it: ${place}. I'll use this for weather, briefings and nearby places (updated ${at}).${weather}`,
      `📍 รับทราบ: ${place} จะใช้ตำแหน่งนี้สำหรับอากาศ สรุปข่าวประจำวัน และสถานที่ใกล้เคียง (อัปเดต ${at})${weather}`,
    );
  }

  /** Spoken version of `text` (Gemini text-to-speech), or null when unavailable. */
  async speech(text: string, opts: { voice?: string; style?: string } = {}): Promise<Speech | null> {
    if (!this.gemini) return null;
    const spoken = speakable(text);
    if (!spoken) return null;
    this.agent.checkBudget('gemini');
    const s = this.store.settings();
    const style = opts.style ?? s.speakingStyle ?? '';
    const base = voiceName(opts.voice ?? '') ?? voiceName(s.ttsVoice ?? '') ?? voiceName(this.cfg.ttsVoice) ?? 'Kore';
    // A per-language voice (/ttsvoice th Leda, /ttsvoice ja Autonoe) wins, except when a sample asks for one voice.
    const voiceFor = (lang: SpeechLang | null) => (!opts.voice && lang ? voiceName(s.ttsVoiceByLang?.[lang] ?? '') : null) ?? base;
    const runs = splitLanguages(spoken);
    const langs = new Set(runs.map((r) => r.lang).filter(Boolean));
    // One language (or too many switches to be worth it): one clip, as before.
    if (langs.size < 2 || runs.length > 24) {
      const voice = voiceFor(langs.size === 1 ? runs[0].lang : null);
      const speech = await this.speakOne(spoken, voice, style);
      this.saveDebug(speech, voice, [spoken]);
      return speech;
    }
    // Thai with Japanese words: each run gets its own clip, so Japanese is pronounced as Japanese, then they're joined.
    const styleFor = (lang: SpeechLang | null) =>
      lang === 'ja' ? [style, 'natural native Japanese pronunciation'].filter(Boolean).join('; ') : lang === 'th' ? [style, 'natural Thai pronunciation'].filter(Boolean).join('; ') : style;
    const clips: (Speech | null)[] = [];
    for (let i = 0; i < runs.length; i += 3) {
      clips.push(...(await Promise.all(runs.slice(i, i + 3).map((r) => this.speakOne(r.text, voiceFor(r.lang), styleFor(r.lang))))));
    }
    const ok = clips.filter((c): c is Speech => !!c && c.pcm.length > 0);
    if (!ok.length) return null;
    if (ok.some((c) => c.rate !== ok[0].rate)) {
      const speech = await this.speakOne(spoken, base, style); // can't join different formats: one clip instead
      this.saveDebug(speech, base, [spoken]);
      return speech;
    }
    const joined = joinSpeech(ok.map((c) => ({ ...c, pcm: trimSilence(c.pcm, c.rate) })));
    this.saveDebug(joined, [...new Set(runs.map((r) => voiceFor(r.lang)))].join('+'), runs.map((r) => `[${r.lang ?? '-'}] ${voiceFor(r.lang)}: ${r.text}`));
    return joined;
  }

  /** One clip: tries the speech models in turn, and leaves the style out if the API rejects it. */
  private async speakOne(text: string, voice: string, style: string): Promise<Speech | null> {
    const gemini = this.gemini!;
    const styleNow = this.styleOff ? '' : style;
    const models = [...new Set([this.ttsModel, this.cfg.ttsModel, ...TTS_MODELS].filter((m): m is string => !!m))];
    let last: unknown = null;
    for (const model of models) {
      try {
        const record = (u: Usage) => this.agent.recordUsage(u, 'speech');
        let speech: Speech | null;
        try {
          speech = await this.paced(() => synthesize(gemini, model, voice, text, record, styleNow));
        } catch (e) {
          // If the API doesn't take the separate style field, speak without a style rather than reading it aloud.
          if (!styleNow || !styleRejected(e)) throw e;
          this.styleOff = true;
          speech = await this.paced(() => synthesize(gemini, model, voice, text, record));
        }
        this.ttsModel = model;
        return speech;
      } catch (e) {
        if (!modelUnavailable(e)) throw e;
        last = e;
      }
    }
    throw new Error(`No Gemini speech model is available on this API key (tried ${models.join(', ')}): ${(last as Error)?.message ?? ''}`);
  }

  /** The last clip, to check audio problems: data/debug/last-speech.wav (as Gemini sent it when it is one clip). */
  private saveDebug(speech: Speech | null, voice: string, parts: string[]) {
    if (!speech || !this.cfg.dataDir) return;
    try {
      mkdirSync(join(this.cfg.dataDir, 'debug'), { recursive: true });
      const raw = speech.raw;
      writeFileSync(join(this.cfg.dataDir, 'debug', 'last-speech.wav'), raw ? (raw.subarray(0, 4).toString('latin1') === 'RIFF' ? raw : wav({ ...speech, pcm: raw })) : wav(speech));
      writeFileSync(
        join(this.cfg.dataDir, 'debug', 'last-speech.txt'),
        `${this.ttsModel} ${voice} ${speech.mimeType ?? 'joined'} ${raw?.length ?? speech.pcm.length} bytes, kept ${speech.pcm.length}\n${parts.length > 1 ? `${parts.join('\n')}\n` : ''}`,
      );
    } catch {
      // Diagnosis only.
    }
  }

  /** At most this many speech requests at once, bot-wide (Gemini's speech model has a low per-minute limit). */
  speechConcurrency = 2;
  private speechActive = 0;
  private speechQueue: (() => void)[] = [];
  /** After a 429, no speech request starts before this time. */
  private speechCooldownUntil = 0;
  /** Waits (replaceable in tests). */
  wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
  now = () => Date.now();

  /**
   * Runs one speech request: no more than `speechConcurrency` at once, and on "too many requests" (429) it waits —
   * as long as Google suggests, else 5, 10, then 20 s — and tries again (up to 3 times). A daily quota or empty
   * credit isn't retried.
   */
  private async paced<T>(request: () => Promise<T>): Promise<T> {
    if (this.speechActive >= this.speechConcurrency) await new Promise<void>((r) => this.speechQueue.push(r));
    this.speechActive++;
    try {
      for (let attempt = 0; ; attempt++) {
        const until = this.speechCooldownUntil - this.now();
        if (until > 0) await this.wait(until);
        try {
          return await request();
        } catch (e) {
          const msg = String((e as Error)?.message ?? e);
          const rateLimited = quotaKind(msg) === 'rate';
          if (!rateLimited || attempt >= 3) throw e;
          const suggested = /retry(?:Delay)?["\s:=]+"?(\d+(?:\.\d+)?)s/i.exec(msg)?.[1];
          const delay = Math.min(60_000, suggested ? Number(suggested) * 1000 + 500 : 5000 * 2 ** attempt);
          this.speechCooldownUntil = Math.max(this.speechCooldownUntil, this.now() + delay);
        }
      }
    } finally {
      this.speechActive--;
      this.speechQueue.shift()?.();
    }
  }

  /** Set when the API rejected the speaking-style field: styles are then left out. */
  private styleOff = false;

  /** The speech model that last worked (shown in /status). */
  ttsModel: string | null = null;

  private async voice(m: IncomingMessage): Promise<{ text: string; reply?: string }> {
    if (!this.gemini) return { text: t('🎙️ Voice notes need a Gemini API key (GEMINI_API_KEY), even when chatting with Claude.', '🎙️ ข้อความเสียงต้องใช้คีย์ API ของ Gemini (GEMINI_API_KEY) แม้จะคุยกับ Claude อยู่ก็ตาม') };
    this.agent.checkBudget('gemini');
    const translateTo = this.briefings.translateTo();
    const audio = await toGeminiAudio(m.audio!);
    const tr = await transcribe(this.gemini, this.cfg.voiceModel, audio, translateTo, (u) => this.agent.recordUsage(u, 'voice'));
    if (!tr.transcript.trim()) return { text: t("🎙️ I couldn't hear anything in that voice note.", '🎙️ ไม่ได้ยินเสียงอะไรในข้อความเสียงนี้เลย') };
    const prompt = voicePrompt(tr, translateTo) + (m.text ? `\nThe user added: ${m.text}` : '');
    const reply = await this.agent.reply({ chatKey: m.chatKey, text: prompt, userName: m.userName, kind: 'voice' });
    const text = [
      t(`🎙️ Voice note (${tr.language})`, `🎙️ ข้อความเสียง (${tr.language})`),
      `📝 ${tr.transcript}`,
      tr.translation ? `🌐 ${translateTo}: ${tr.translation}` : '',
      '',
      reply,
    ]
      .filter((l, i) => l !== '' || i === 3)
      .join('\n');
    return { text, reply };
  }
}
