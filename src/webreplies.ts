// Chat replies the app can collect later. A reply can take a minute (photos, tools), and a phone may drop the
// request meanwhile (the app goes to the background, the network changes). The bot still finishes the turn, so
// the app sends an id with each message and, if the request is lost, asks for the reply by that id.
import { t } from './i18n';
import { HttpError } from './webapp';

interface Kept {
  chatKey: string;
  done: boolean;
  value?: unknown;
  error?: HttpError;
  at: number;
}

const KEEP_MS = 15 * 60_000;
const MAX = 30;

/** A client id: letters, digits and dashes (a UUID). Anything else is ignored. */
export const replyId = (v: unknown): string | null => (typeof v === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(v) ? v : null);

export class Replies {
  private readonly kept = new Map<string, Kept>();

  constructor(private readonly now: () => number = Date.now) {}

  /** Runs the turn, keeping its result under `id` (when given) for a while. */
  async keep<T>(chatKey: string, id: string | null, run: () => Promise<T>): Promise<T> {
    if (!id) return run();
    const at = this.now();
    for (const [k, v] of this.kept) if (v.done && at - v.at > KEEP_MS) this.kept.delete(k);
    while (this.kept.size >= MAX) this.kept.delete(this.kept.keys().next().value!);
    const entry: Kept = { chatKey, done: false, at };
    this.kept.set(id, entry);
    try {
      entry.value = await run();
      return entry.value as T;
    } catch (e) {
      entry.error = e instanceof HttpError ? e : new HttpError(500, e instanceof Error ? e.message : 'Error');
      throw e;
    } finally {
      entry.done = true;
      entry.at = this.now();
    }
  }

  /** The reply kept under `id`: { pending: true } while it's being written. Unknown ids (or another chat's): 404. */
  get(chatKey: string, id: string): unknown {
    const e = this.kept.get(id);
    if (!e || e.chatKey !== chatKey) throw new HttpError(404, 'No such message');
    if (!e.done) return { pending: true };
    if (e.error) throw e.error;
    return e.value;
  }
}

/** The bot's one store of replies (the chat and photo routes live in two route files). */
export const sharedReplies = new Replies();

/**
 * The silent copy of an app chat for Telegram, so the Telegram chat has the whole conversation. Telegram can't show
 * the user's own message as theirs, so the bot posts both sides. Photos and drawn pictures are noted, not resent.
 */
export function appChatCopy(o: { text: string; photos: number; files?: string[]; reply: string; pictures: number; botName: string }): string {
  const you = [o.photos ? `📷×${o.photos}` : '', ...(o.files ?? []).map((n) => `📄 ${n}`), o.text.trim()].filter(Boolean).join(' ');
  const drawn = o.pictures ? t(` (🖼️ ${o.pictures} in the app)`, ` (🖼️ ${o.pictures} รูปในแอป)`) : '';
  return [t('📱 From the app', '📱 จากแอป'), `${t('You', 'คุณ')}: ${you}`, '', `${o.botName}: ${o.reply.trim()}${drawn}`].join('\n');
}
