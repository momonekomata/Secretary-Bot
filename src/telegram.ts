import type { IncomingImage } from './agent';
import { friendlyError, speechFailed, type Channel, type IncomingMessage, type Secretary } from './channel';
import { chunkText } from './chunk';
import type { Button, CommandReply } from './commands';
import type { Config } from './config';
import { hasFfmpeg, toOggOpus } from './audio';
import { fileTooBig, MAX_FILE_BYTES, UserFacingError, voiceTooLong } from './documents';
import { lang, t, type Lang } from './i18n';
import { inflight } from './inflight';
import { MENU, menuFor } from './menu';
import type { AudioInput } from './voice';

interface TgUser {
  id: number;
  first_name?: string;
}
interface TgFile {
  file_id: string;
  file_size?: number;
  mime_type?: string;
  file_name?: string;
}
interface TgMessage {
  message_id: number;
  chat: { id: number; type: string };
  from?: TgUser;
  text?: string;
  caption?: string;
  photo?: TgFile[];
  /** Set on each photo of an album sent together. */
  media_group_id?: string;
  voice?: TgFile;
  audio?: TgFile;
  document?: TgFile;
  location?: { latitude: number; longitude: number };
  /** The message this one replies to. */
  reply_to_message?: TgMessage;
}
interface TgCallback {
  id: string;
  from: TgUser;
  data?: string;
  message?: TgMessage;
}
export interface TgUpdate {
  update_id: number;
  message?: TgMessage;
  callback_query?: TgCallback;
}

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
/** Inline audio sent to Gemini must stay well under its 20 MB request limit. */
const MAX_AUDIO_BYTES = 15 * 1024 * 1024;

export function inlineKeyboard(buttons?: Button[][]) {
  if (!buttons?.length) return undefined;
  return {
    inline_keyboard: buttons.map((row) =>
      row.map((b) => (b.webApp ? { text: b.label, web_app: { url: b.webApp } } : b.url ? { text: b.label, url: b.url } : { text: b.label, callback_data: b.command.slice(0, 64) })),
    ),
  };
}

/**
 * The message text, except that replying to a message with just /say (or 🔊) asks to read that message aloud:
 * it becomes "/say <the quoted text>".
 */
export function sayQuoted(msg: TgMessage): string {
  const text = (msg.text ?? msg.caption ?? '').trim();
  const quoted = (msg.reply_to_message?.text ?? msg.reply_to_message?.caption ?? '').trim();
  return quoted && /^(\/say(@\w+)?|🔊)$/i.test(text) ? `/say ${quoted}` : text;
}

/**
 * Who wrote an error page, from its signature ("<center>nginx/1.31.10</center>"), so the log tells a relay's own 502
 * (it couldn't reach Telegram) from Telegram's 502 passed through: " (page from nginx/1.31.10)", or "".
 */
export function pageSource(html: string): string {
  const m = /<center>\s*([^<]{1,40}?)\s*<\/center>\s*(?:<\/body>|$)/i.exec(html) ?? /<center>\s*(nginx[^<]{0,30}|cloudflare[^<]{0,30})<\/center>/i.exec(html);
  return m ? ` (page from ${m[1].trim()})` : '';
}

export class Telegram implements Channel {
  readonly prefix = 'telegram';
  private readonly api: string;
  private readonly fileApi: string;
  private stopped = false;
  /** Albums being collected: Telegram delivers each photo of an album as its own message. */
  private albums = new Map<string, { msgs: TgMessage[]; timer?: NodeJS.Timeout; done: Promise<void>; resolve: () => void }>();
  /** How long to wait for the rest of an album. */
  albumWaitMs = 1500;

  constructor(
    private readonly cfg: Config['telegram'],
    private readonly secretary: Secretary,
    private readonly log: (...a: unknown[]) => void = console.log,
  ) {
    const base = cfg.apiUrl || 'https://api.telegram.org';
    this.api = `${base}/bot${cfg.token}`;
    this.fileApi = `${base}/file/bot${cfg.token}`;
  }

  /** Waits before each retry of a Bot API call that failed on the way (see request()). */
  retryMs = [2_000, 5_000, 15_000];
  /**
   * How long one Bot API call may take before it's given up (getUpdates gets its 50 s long poll on top). Without a
   * limit, a connection the relay or network leaves hanging would stop polling for good: no error, no more messages.
   */
  timeoutMs = 60_000;
  /** Telegram's long poll: getUpdates waits up to this long for a message before answering with none. */
  pollSeconds = 50;

  /** Calls not worth retrying: the poll loop retries getUpdates itself, and a late typing ping or tap answer is useless. */
  private static readonly NO_RETRY = new Set(['getUpdates', 'sendChatAction', 'answerCallbackQuery']);

  /**
   * POSTs one Bot API call and returns its result. A relay or proxy in between can answer with an HTML error page
   * (502 Bad Gateway when it can't reach Telegram) instead of Telegram's JSON. That, a network error, or Telegram's own
   * 429 or 5xx is retried a few times, so a reply isn't lost to a short outage. `body` is called once per attempt.
   */
  private async request<T>(method: string, body: () => BodyInit, headers?: Record<string, string>): Promise<T> {
    const delays = Telegram.NO_RETRY.has(method) ? [] : this.retryMs;
    const limit = this.timeoutMs + (method === 'getUpdates' ? this.pollSeconds * 1000 : 0);
    for (let attempt = 0; ; attempt++) {
      let error: Error;
      let retry = true;
      let wait = delays[attempt] ?? 0;
      try {
        const res = await fetch(`${this.api}/${method}`, { method: 'POST', headers, body: body(), signal: AbortSignal.timeout(limit) });
        const text = await res.text();
        let json: { ok: boolean; result: T; description?: string; parameters?: { retry_after?: number } } | null = null;
        try {
          json = JSON.parse(text);
        } catch {
          // Not Telegram's answer (e.g. the relay's error page): described by its HTTP status below.
        }
        if (json?.ok) return json.result;
        error = new Error(`Telegram ${method}: ${json ? (json.description ?? res.status) : `HTTP ${res.status} ${res.statusText}`.trim() + pageSource(text)}`);
        retry = !json || res.status === 429 || res.status >= 500;
        if (json?.parameters?.retry_after) wait = Math.max(wait, json.parameters.retry_after * 1000);
      } catch (e) {
        // A network error or the time limit: the call never got an answer.
        error = (e as Error)?.name === 'TimeoutError' ? new Error(`Telegram ${method}: no answer within ${Math.round(limit / 1000)} s`) : (e as Error);
      }
      if (!retry || attempt >= delays.length) throw error;
      this.log(`Telegram ${method} failed (${error.message}), retrying in ${Math.round(wait / 1000)} s`);
      await new Promise((r) => setTimeout(r, wait));
    }
  }

  private call<T>(method: string, body: unknown): Promise<T> {
    return this.request<T>(method, () => JSON.stringify(body), { 'Content-Type': 'application/json' });
  }

  async send(chatId: string, text: string, buttons?: Button[][], silent = false) {
    const parts = chunkText(text, 4000);
    for (const [i, part] of parts.entries()) {
      const markup = i === parts.length - 1 ? inlineKeyboard(buttons) : undefined;
      await this.call('sendMessage', { chat_id: chatId, text: part, ...(markup ? { reply_markup: markup } : {}), ...(silent ? { disable_notification: true } : {}) });
    }
  }

  /** A message that arrives without a sound or vibration (it still counts as unread). */
  async sendSilently(chatId: string, text: string) {
    await this.send(chatId, text, undefined, true);
  }

  async sendFile(chatId: string, name: string, data: Buffer, caption: string) {
    await this.request('sendDocument', () => {
      const form = new FormData();
      form.append('chat_id', chatId);
      form.append('caption', caption.slice(0, 1000));
      form.append('document', new Blob([data]), name);
      return form;
    });
  }

  /** Sends a picture, with buttons under it if given. */
  async sendPhoto(chatId: string, data: Buffer, mimeType: string, caption = '', buttons?: Button[][]) {
    const markup = inlineKeyboard(buttons);
    await this.request('sendPhoto', () => {
      const form = new FormData();
      form.append('chat_id', chatId);
      if (caption) form.append('caption', caption.slice(0, 1000));
      if (markup) form.append('reply_markup', JSON.stringify(markup));
      form.append('photo', new Blob([data], { type: mimeType }), mimeType.includes('jpeg') ? 'picture.jpg' : 'picture.png');
      return form;
    });
  }

  /** Sends an Ogg/Opus voice bubble. */
  async sendVoice(chatId: string, ogg: Buffer, durationMs: number, caption = '') {
    await this.request('sendVoice', () => {
      const form = new FormData();
      form.append('chat_id', chatId);
      if (caption) form.append('caption', caption.slice(0, 1000));
      form.append('duration', String(Math.max(1, Math.round(durationMs / 1000))));
      form.append('voice', new Blob([ogg], { type: 'audio/ogg' }), 'reply.ogg');
      return form;
    });
  }

  private async sendReply(chatId: string, reply: CommandReply) {
    if (reply.pictures?.length) {
      // A short text goes on the picture as its caption; a long one is sent first. Buttons go under the last picture.
      const short = reply.text.length <= 1000 && reply.pictures.length === 1;
      if (reply.text && !short) await this.send(chatId, reply.text);
      for (const [i, p] of reply.pictures.entries()) {
        const last = i === reply.pictures.length - 1;
        await this.sendPhoto(chatId, p.data, p.mimeType, short ? reply.text : '', last ? reply.buttons : undefined);
      }
    } else if (reply.file) await this.sendFile(chatId, reply.file.name, reply.file.data, reply.text);
    else if (reply.text) await this.send(chatId, reply.text, reply.samples ? undefined : reply.buttons);
    await this.sendSpeech(chatId, reply);
    if (reply.samples) await this.sendSamples(chatId, reply.samples);
  }

  /** Voice samples: made two at a time, sent in order with captions, then the footer with its buttons. */
  private async sendSamples(chatId: string, samples: NonNullable<CommandReply['samples']>) {
    let failed = 0;
    let firstError: unknown = null;
    // Two at a time: each sample is itself two requests (Japanese + Thai), and Gemini's speech limit is per minute.
    for (let i = 0; i < samples.items.length; i += 2) {
      const batch = samples.items.slice(i, i + 2);
      await this.call('sendChatAction', { chat_id: chatId, action: 'record_voice' }).catch(() => undefined);
      const made = await Promise.allSettled(
        batch.map(async (s) => {
          if (!hasFfmpeg()) throw new Error('ffmpeg is not installed');
          const speech = await this.secretary.speech(samples.line, { voice: s.voice, style: samples.style });
          if (!speech) throw new Error('no audio returned');
          return { ogg: await toOggOpus(speech), durationMs: speech.durationMs };
        }),
      );
      for (const [j, r] of made.entries()) {
        if (r.status === 'fulfilled') await this.sendVoice(chatId, r.value.ogg, r.value.durationMs, batch[j].caption).catch((e) => ((failed++), (firstError ??= e)));
        else {
          failed++;
          firstError ??= r.reason;
        }
      }
      if (failed === batch.length && i === 0) break; // nothing works (e.g. no credit): don't try the rest
    }
    const note = failed ? `\n\n${speechFailed(firstError)}${failed < samples.items.length ? ` (${failed}/${samples.items.length})` : ''}` : '';
    await this.send(chatId, samples.footer.text + note, samples.footer.buttons);
  }

  /** Sends the spoken part of a reply as a voice bubble; on failure says why (and gives the text). */
  private async sendSpeech(chatId: string, reply: CommandReply) {
    if (!reply.speak) return;
    try {
      if (!hasFfmpeg()) throw new Error('ffmpeg is not installed');
      await this.call('sendChatAction', { chat_id: chatId, action: 'record_voice' }).catch(() => undefined);
      const speech = await this.secretary.speech(reply.speak);
      if (!speech) throw new Error('no audio returned');
      await this.sendVoice(chatId, await toOggOpus(speech), speech.durationMs);
    } catch (e) {
      this.log('Spoken reply failed:', (e as Error).message);
      await this.send(chatId, reply.text ? speechFailed(e) : `${reply.speak}\n\n${speechFailed(e)}`).catch(() => undefined);
    }
  }

  /** Long polling: no public URL needed. Runs until stop(). */
  async poll() {
    await this.call('deleteWebhook', { drop_pending_updates: false });
    const me = await this.call<{ username: string }>('getMe', {});
    this.log(`Telegram: polling as @${me.username}`);
    await this.registerCommands().catch((e) => this.log('Telegram setMyCommands failed:', (e as Error).message));
    let offset = 0;
    while (!this.stopped) {
      try {
        const updates = await this.call<TgUpdate[]>('getUpdates', { offset, timeout: this.pollSeconds, allowed_updates: ['message', 'callback_query'] });
        // Stopping: leave these unconfirmed (no next getUpdates), so Telegram hands them to the bot after the restart.
        if (this.stopped) break;
        for (const u of updates) {
          offset = u.update_id + 1;
          void this.track(u);
        }
      } catch (e) {
        this.log('Telegram poll error:', (e as Error).message);
        await new Promise((r) => setTimeout(r, 5000));
      }
    }
  }

  stop() {
    this.stopped = true;
  }

  /** Handles an update as tracked work, so a stop waits for the reply (and says so if it can't). */
  track(u: TgUpdate): Promise<void> {
    const chatId = u.message?.chat.id ?? u.callback_query?.message?.chat.id;
    const abandon =
      chatId === undefined
        ? undefined
        : () =>
            this.send(
              String(chatId),
              t(
                "⚠️ I'm restarting for an update and couldn't finish answering that. Please send it again in a minute.",
                '⚠️ ฉันกำลังรีสตาร์ตเพื่ออัปเดต เลยตอบข้อความนั้นไม่ทัน รบกวนส่งใหม่อีกครั้งในอีกสักนาทีนะ',
              ),
            );
    return inflight.track('telegram', this.handleUpdate(u), abandon);
  }

  /** Language the "/" menu was last registered in. */
  private menuLang: Lang | null = null;

  /**
   * Fills Telegram's "/" command menu with every command, described in the user's language. It is set for private
   * chats too: a menu set there earlier (e.g. with BotFather) would otherwise hide the bot's default one.
   */
  /** The web app's address (…/app/), for the chat menu button. */
  appUrl = '';

  private async registerCommands() {
    const language = lang();
    const commands = menuFor(language);
    await this.call('setMyCommands', { commands });
    await this.call('setMyCommands', { commands, scope: { type: 'all_private_chats' } });
    this.menuLang = language;
    // The chat's menu button opens the web app (a Telegram Mini App) once there's an https address for it.
    if (this.appUrl.startsWith('https://')) {
      await this.call('setChatMenuButton', { menu_button: { type: 'web_app', text: 'Runa', web_app: { url: this.appUrl } } }).catch((e) => this.log('Telegram setChatMenuButton failed:', (e as Error).message));
    }
    this.log(`Telegram: "/" menu set (${commands.length} commands, ${language})`);
  }

  /** What Telegram shows in private chats' "/" menu (for /status). */
  async menuStatus(): Promise<string> {
    const shown = await this.call<{ command: string }[]>('getMyCommands', { scope: { type: 'all_private_chats' } });
    const missing = MENU.filter(([c]) => !shown.some((x) => x.command === c)).map(([c]) => `/${c}`);
    return missing.length
      ? t(`"/" menu: ${shown.length} of ${MENU.length} commands (missing ${missing.slice(0, 5).join(' ')}${missing.length > 5 ? '…' : ''})`, `เมนู "/": ${shown.length} จาก ${MENU.length} คำสั่ง (ไม่มี ${missing.slice(0, 5).join(' ')}${missing.length > 5 ? '…' : ''})`)
      : t(`"/" menu: all ${MENU.length} commands ✅ (reopen the chat if your app shows fewer)`, `เมนู "/": ครบ ${MENU.length} คำสั่ง ✅ (ถ้าแอปแสดงไม่ครบ ให้ปิดแล้วเปิดแชทใหม่)`);
  }

  /** Re-registers the menu after the language changed (e.g. a preference for Thai was added). */
  private syncMenu() {
    if (this.menuLang !== null && this.menuLang !== lang()) {
      void this.registerCommands().catch((e) => this.log('Telegram setMyCommands failed:', (e as Error).message));
    }
  }

  /** Registers `url` as the webhook (webhook mode). */
  async setWebhook(url: string) {
    await this.call('setWebhook', {
      url,
      allowed_updates: ['message', 'callback_query'],
      ...(this.cfg.webhookSecret ? { secret_token: this.cfg.webhookSecret } : {}),
    });
    this.log(`Telegram: webhook set to ${url}`);
    await this.registerCommands().catch(() => undefined);
  }

  /** Checks the secret header Telegram sends with every webhook call. */
  verifyWebhook(headerValue: string | undefined): boolean {
    return !this.cfg.webhookSecret || headerValue === this.cfg.webhookSecret;
  }

  async handleUpdate(u: TgUpdate) {
    if (u.callback_query) return this.handleCallback(u.callback_query);
    const msg = u.message;
    if (!msg?.from) return;
    if (msg.media_group_id && msg.photo) return this.collectAlbum(msg);
    return this.handleMessage(msg);
  }

  /** Waits for the rest of an album, then handles all its photos as one message (e.g. several payment slips). */
  private collectAlbum(msg: TgMessage): Promise<void> {
    const key = `${msg.chat.id}:${msg.media_group_id}`;
    let album = this.albums.get(key);
    if (!album) {
      let resolve = () => {};
      const done = new Promise<void>((r) => (resolve = r));
      album = { msgs: [], done, resolve };
      this.albums.set(key, album);
    }
    const a = album;
    a.msgs.push(msg);
    clearTimeout(a.timer);
    a.timer = setTimeout(() => {
      this.albums.delete(key);
      const first = a.msgs.find((m) => m.caption) ?? a.msgs[0];
      void this.handleMessage(first, a.msgs.filter((m) => m !== first).map((m) => m.photo!)).finally(a.resolve);
    }, this.albumWaitMs);
    return a.done;
  }

  private async handleMessage(msg: TgMessage & { from?: TgUser }, morePhotos: TgFile[][] = []) {
    if (!msg.from) return;
    const chatId = String(msg.chat.id);
    const incoming: IncomingMessage = {
      platform: 'telegram',
      chatKey: `telegram:${chatId}`,
      userId: String(msg.from.id),
      userName: msg.from.first_name,
      text: sayQuoted(msg),
    };
    const voice = msg.voice ?? msg.audio;
    if (msg.location) incoming.location = { lat: msg.location.latitude, lon: msg.location.longitude };
    if (!incoming.text && !msg.photo && !voice && !msg.document && !msg.location) return;

    let typing: NodeJS.Timeout | undefined;
    try {
      if (this.secretary.isSlow(incoming) && this.cfg.allowedUsers.includes(incoming.userId)) typing = this.keepTyping(chatId);
      if (this.cfg.allowedUsers.includes(incoming.userId)) {
        if (msg.photo) {
          // An album: the photos that came through are answered; one that still won't download is named, not fatal.
          const photos = [msg.photo, ...morePhotos].slice(0, 10);
          const got = await Promise.allSettled(photos.map((p) => this.downloadPhoto(p)));
          const failed = got.map((r, i) => (r.status === 'rejected' ? i + 1 : 0)).filter(Boolean);
          incoming.images = got.flatMap((r) => (r.status === 'fulfilled' ? r.value : []));
          if (failed.length) {
            const reason = (got.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason as Error;
            this.log(`Telegram: ${failed.length} of ${photos.length} photo(s) couldn't be downloaded:`, reason?.message);
            if (!incoming.images.length) throw reason;
            incoming.text = `${incoming.text}\n[Photo(s) ${failed.join(', ')} of the ${photos.length} sent couldn't be downloaded from Telegram: tell the user which ones and ask them to send those again.]`.trim();
          }
        }
        if (voice) incoming.audio = await this.downloadAudio(voice);
        if (msg.document) incoming.file = await this.downloadDocument(msg.document);
      }
      const reply = await this.secretary.handle(incoming);
      this.syncMenu();
      if (reply) await this.sendReply(chatId, reply);
    } catch (e) {
      this.log('Telegram handler error:', e);
      await this.send(chatId, friendlyError(e)).catch(() => undefined);
    } finally {
      clearInterval(typing);
    }
  }

  /** A tap on an inline button: run its command and update the message in place. */
  private async handleCallback(q: TgCallback) {
    await this.call('answerCallbackQuery', { callback_query_id: q.id }).catch(() => undefined);
    const msg = q.message;
    if (!msg || !q.data) return;
    const chatId = String(msg.chat.id);
    try {
      const reply = await this.secretary.handle({ platform: 'telegram', chatKey: `telegram:${chatId}`, userId: String(q.from.id), text: q.data });
      this.syncMenu();
      if (!reply) return;
      // Voice samples (e.g. the "Hear female voice samples" button) come as new messages, like typing /voices,
      // and leave the menu that was tapped as it was.
      if (reply.samples) return await this.sendReply(chatId, reply);
      const markup = inlineKeyboard(reply.buttons);
      await this.call('editMessageText', {
        chat_id: chatId,
        message_id: msg.message_id,
        text: reply.text.slice(0, 4000),
        ...(markup ? { reply_markup: markup } : {}),
      })
        .then(() => this.sendSpeech(chatId, reply))
        .catch(() => this.sendReply(chatId, reply));
    } catch (e) {
      this.log('Telegram callback error:', e);
      await this.send(chatId, friendlyError(e)).catch(() => undefined);
    }
  }

  private keepTyping(chatId: string) {
    const ping = () => this.call('sendChatAction', { chat_id: chatId, action: 'typing' }).catch(() => undefined);
    void ping();
    return setInterval(ping, 4500);
  }

  /**
   * Downloads a file. Like the Bot API calls, a relay error page (502, 504), a network error or Telegram's 429 or 5xx is
   * retried a few times: one photo of an album failing once shouldn't lose the whole message.
   */
  private async download(fileId: string): Promise<Buffer> {
    const file = await this.call<{ file_path: string }>('getFile', { file_id: fileId });
    for (let attempt = 0; ; attempt++) {
      let error: Error;
      let retry = true;
      try {
        const res = await fetch(`${this.fileApi}/${file.file_path}`, { signal: AbortSignal.timeout(this.timeoutMs) });
        if (res.ok) return Buffer.from(await res.arrayBuffer());
        error = new Error(`Telegram file download ${res.status}${res.status >= 500 ? pageSource(await res.text().catch(() => '')) : ''}`);
        retry = res.status === 429 || res.status >= 500;
      } catch (e) {
        error = e as Error; // network error or time-out
      }
      if (!retry) throw error;
      if (attempt >= this.retryMs.length) throw error;
      this.log(`Telegram file download failed (${error.message}), retrying in ${Math.round(this.retryMs[attempt] / 1000)} s`);
      await new Promise((r) => setTimeout(r, this.retryMs[attempt]));
    }
  }

  private async downloadPhoto(sizes: TgFile[]): Promise<IncomingImage[]> {
    // Sizes are smallest-first; take the largest that fits the per-image limit.
    const best = [...sizes].reverse().find((s) => (s.file_size ?? 0) <= MAX_IMAGE_BYTES);
    if (!best) return [];
    return [{ mediaType: 'image/jpeg', data: (await this.download(best.file_id)).toString('base64') }];
  }

  private async downloadDocument(f: TgFile): Promise<IncomingMessage['file']> {
    const name = f.file_name ?? 'file';
    // Bots can only download files up to 20 MB from Telegram.
    if ((f.file_size ?? 0) > MAX_FILE_BYTES) throw new UserFacingError(fileTooBig(name));
    return { name, mime: f.mime_type ?? 'application/octet-stream', data: await this.download(f.file_id) };
  }

  private async downloadAudio(f: TgFile): Promise<AudioInput | undefined> {
    if ((f.file_size ?? 0) > MAX_AUDIO_BYTES) throw new UserFacingError(voiceTooLong());
    // Telegram voice notes are Ogg/Opus, which Gemini reads directly.
    return { mimeType: f.mime_type ?? 'audio/ogg', data: (await this.download(f.file_id)).toString('base64') };
  }
}
