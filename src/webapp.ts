import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { dirname, extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Button } from './commands';
import { lang, t } from './i18n';
import type { Store, WebSession } from './store';

/**
 * The web app (a PWA, also opened as a Telegram Mini App) under /app/: pages from web/, and a JSON API under
 * /app/api/. Only the owner gets in:
 *  - in Telegram, the Mini App sends Telegram's signed initData with every call (checked with the bot token);
 *  - in a browser, /app in the chat gives a one-time link (10 minutes) that leaves a session cookie (90 days).
 * Calls that change something need the X-Runa header, which other sites can't send (no CORS), so a link
 * elsewhere can't make the browser act for the user.
 */

const WEB_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'web');
const COOKIE = 'runa_s';
const SESSION_DAYS = 90;
const LINK_MINUTES = 10;
/** Telegram initData older than this is refused (the Mini App gets fresh data each time it opens). */
const INIT_DATA_MAX_AGE_S = 24 * 3600;

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

export interface WebUser {
  userId: string;
  chatKey: string;
}

/** One API route: method, a path pattern (":id" parts become params), and the handler. */
export interface Route {
  method: 'GET' | 'POST' | 'DELETE' | 'PUT';
  path: string;
  run: (ctx: { user: WebUser; params: Record<string, string>; body: Record<string, unknown>; query: URLSearchParams }) => Promise<ApiResult> | ApiResult;
}

export type ApiResult = { status?: number; json?: unknown; file?: { data: Buffer; type: string } };

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

/** Checks Telegram Mini App initData (https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app). */
export function verifyInitData(initData: string, botToken: string, nowS = Date.now() / 1000): { userId: string } | null {
  if (!initData || !botToken) return null;
  const params = new URLSearchParams(initData);
  const hash = params.get('hash');
  if (!hash) return null;
  params.delete('hash');
  const check = [...params.entries()]
    .map(([k, v]) => `${k}=${v}`)
    .sort()
    .join('\n');
  const secret = createHmac('sha256', 'WebAppData').update(botToken).digest();
  const expected = createHmac('sha256', secret).update(check).digest();
  const given = Buffer.from(hash, 'hex');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  const authDate = Number(params.get('auth_date'));
  if (!(authDate > 0) || nowS - authDate > INIT_DATA_MAX_AGE_S) return null;
  try {
    const user = JSON.parse(params.get('user') ?? '{}') as { id?: number };
    return user.id ? { userId: String(user.id) } : null;
  } catch {
    return null;
  }
}

function cookie(req: IncomingMessage, name: string): string {
  const raw = req.headers.cookie ?? '';
  for (const part of raw.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return decodeURIComponent(v.join('='));
  }
  return '';
}

function readJson(req: IncomingMessage, limit = 200_000): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > limit) {
        reject(new HttpError(413, 'Too large'));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      if (!text) return resolve({});
      try {
        const v = JSON.parse(text) as unknown;
        resolve(v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
      } catch {
        reject(new HttpError(400, 'Bad JSON'));
      }
    });
    req.on('error', reject);
  });
}

export interface WebAppOptions {
  store: Store;
  /** PUBLIC_URL, e.g. https://runa.example.com (no trailing slash). Empty: links can't be made. */
  publicUrl: string;
  telegramToken: string;
  /** Telegram and LINE user ids allowed in (the bot's allow lists). */
  allowedUsers: string[];
  routes: Route[];
  now?: () => Date;
  /** Where the pages are (tests point elsewhere). */
  webDir?: string;
  log?: (...a: unknown[]) => void;
}

export class WebApp {
  private links = new Map<string, { user: WebUser; expires: number }>();
  private readonly now: () => Date;
  private readonly webDir: string;

  constructor(private readonly opts: WebAppOptions) {
    this.now = opts.now ?? (() => new Date());
    this.webDir = opts.webDir ?? WEB_DIR;
  }

  /** https://…/app/ , or '' without PUBLIC_URL. */
  get appUrl(): string {
    return this.opts.publicUrl ? `${this.opts.publicUrl}/app/` : '';
  }

  /** A one-time sign-in link for the user (valid 10 minutes), or '' without PUBLIC_URL. */
  loginLink(user: WebUser): string {
    if (!this.opts.publicUrl) return '';
    const token = randomBytes(24).toString('base64url');
    const now = this.now().getTime();
    for (const [k, v] of this.links) if (v.expires < now) this.links.delete(k);
    this.links.set(sha256(token), { user, expires: now + LINK_MINUTES * 60_000 });
    return `${this.opts.publicUrl}/app/login?t=${token}`;
  }

  /** The /app command's reply: open in Telegram (Mini App) or sign in from a browser. */
  appReply(user: WebUser, platform: 'telegram' | 'line'): { text: string; buttons?: Button[][] } {
    if (!this.opts.publicUrl) {
      return {
        text: t(
          '📱 The Runa app needs PUBLIC_URL (an https address for the NAS, e.g. https://runa.example.synology.me). See SETUP-GUIDE.md, "Web app".',
          '📱 แอป Runa ต้องตั้ง PUBLIC_URL ก่อน (ที่อยู่ https ของ NAS เช่น https://runa.example.synology.me) ดู SETUP-GUIDE.md หัวข้อ "Web app"',
        ),
      };
    }
    const link = this.loginLink(user);
    const buttons: Button[][] = [
      ...(platform === 'telegram' ? [[{ label: t('📱 Open Runa', '📱 เปิด Runa'), command: '/app', webApp: this.appUrl }]] : []),
      [{ label: t('🌐 Sign in on this device', '🌐 เข้าสู่ระบบบนอุปกรณ์นี้'), command: '/app', url: link }],
    ];
    return {
      text: t(
        `📱 Runa app: ${this.appUrl}\nIn Telegram, tap "Open Runa". To use it in a browser (and install it to the home screen), tap "Sign in on this device": the link works once, for ${LINK_MINUTES} minutes.`,
        `📱 แอป Runa: ${this.appUrl}\nใน Telegram แตะ "เปิด Runa" ถ้าจะใช้ในเบราว์เซอร์ (และติดตั้งลงหน้าจอหลัก) แตะ "เข้าสู่ระบบบนอุปกรณ์นี้" ลิงก์ใช้ได้ครั้งเดียว ภายใน ${LINK_MINUTES} นาที`,
      ),
      buttons,
    };
  }

  private allowed(userId: string) {
    return this.opts.allowedUsers.includes(userId);
  }

  private sessionCookie(id: string, maxAgeS: number) {
    const secure = this.opts.publicUrl.startsWith('https://') ? '; Secure' : '';
    return `${COOKIE}=${id}; Path=/app; HttpOnly; SameSite=Lax; Max-Age=${maxAgeS}${secure}`;
  }

  private newSession(user: WebUser, device: string): string {
    const id = randomBytes(32).toString('base64url');
    const at = this.now().toISOString();
    const cutoff = this.now().getTime() - SESSION_DAYS * 864e5;
    const kept = this.opts.store.webSessions().filter((s) => Date.parse(s.lastSeen) > cutoff);
    this.opts.store.setWebSessions([...kept, { hash: sha256(id), userId: user.userId, chatKey: user.chatKey, createdAt: at, lastSeen: at, device: device.slice(0, 120) }].slice(-20));
    return id;
  }

  /** The signed-in user: Telegram initData in the Authorization header, else the session cookie. */
  private who(req: IncomingMessage): WebUser | null {
    const auth = req.headers.authorization ?? '';
    if (auth.startsWith('tma ')) {
      const v = verifyInitData(auth.slice(4), this.opts.telegramToken, this.now().getTime() / 1000);
      return v && this.allowed(v.userId) ? { userId: v.userId, chatKey: `telegram:${v.userId}` } : null;
    }
    const id = cookie(req, COOKIE);
    if (!id) return null;
    const hash = sha256(id);
    const sessions = this.opts.store.webSessions();
    const s = sessions.find((x) => x.hash === hash);
    if (!s || !this.allowed(s.userId)) return null;
    const now = this.now();
    if (now.getTime() - Date.parse(s.lastSeen) > SESSION_DAYS * 864e5) return null;
    // Note activity at most hourly, to keep writes down.
    if (now.getTime() - Date.parse(s.lastSeen) > 3600_000) this.opts.store.setWebSessions(sessions.map((x) => (x === s ? { ...x, lastSeen: now.toISOString() } : x)));
    return { userId: s.userId, chatKey: s.chatKey };
  }

  /** Signed-in devices, for Settings. */
  sessions(user: WebUser): (Omit<WebSession, 'hash'> & { id: string })[] {
    return this.opts.store
      .webSessions()
      .filter((s) => s.userId === user.userId)
      .map(({ hash, ...rest }) => ({ ...rest, id: hash.slice(0, 12) }));
  }

  signOut(user: WebUser, id: string) {
    this.opts.store.setWebSessions(this.opts.store.webSessions().filter((s) => !(s.userId === user.userId && s.hash.startsWith(id))));
  }

  /** Handles /app and /app/… ; false for other paths. */
  async handle(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const path = url.pathname;
    if (path !== '/app' && !path.startsWith('/app/')) return false;
    try {
      if (path === '/app') return this.redirect(res, '/app/'), true;
      if (path === '/app/login') return this.login(req, res, url), true;
      if (path.startsWith('/app/api/')) return await this.api(req, res, url), true;
      this.file(req, res, path.slice('/app/'.length) || 'index.html');
    } catch (e) {
      const status = e instanceof HttpError ? e.status : 500;
      if (status === 500) this.opts.log?.('Web app error:', e);
      this.json(res, status, { error: e instanceof HttpError ? e.message : t('Something went wrong.', 'เกิดข้อผิดพลาด') });
    }
    return true;
  }

  private headers(extra: Record<string, string> = {}) {
    return {
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      // Telegram Web and Desktop open Mini Apps in a frame on telegram.org.
      'Content-Security-Policy':
        "default-src 'self'; script-src 'self' https://telegram.org; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; frame-src 'self' blob:; connect-src 'self'; frame-ancestors 'self' https://web.telegram.org https://*.telegram.org",
      ...extra,
    };
  }

  private redirect(res: ServerResponse, to: string, extra: Record<string, string> = {}) {
    res.writeHead(302, this.headers({ Location: to, ...extra })).end();
  }

  private json(res: ServerResponse, status: number, body: unknown) {
    res.writeHead(status, this.headers({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })).end(JSON.stringify(body));
  }

  private login(req: IncomingMessage, res: ServerResponse, url: URL) {
    const token = url.searchParams.get('t') ?? '';
    const key = sha256(token);
    const link = this.links.get(key);
    this.links.delete(key); // once only
    if (!link || link.expires < this.now().getTime() || !this.allowed(link.user.userId)) {
      res
        .writeHead(403, this.headers({ 'Content-Type': 'text/html; charset=utf-8' }))
        .end(
          `<!doctype html><meta name="viewport" content="width=device-width"><title>Runa</title><body style="font-family:sans-serif;padding:2em">` +
            t('This sign-in link has expired or was already used. Send /app to Runa for a new one.', 'ลิงก์เข้าสู่ระบบนี้หมดอายุหรือถูกใช้ไปแล้ว ส่ง /app ถึง Runa เพื่อรับลิงก์ใหม่') +
            '</body>',
        );
      return;
    }
    const id = this.newSession(link.user, String(req.headers['user-agent'] ?? ''));
    this.redirect(res, '/app/', { 'Set-Cookie': this.sessionCookie(id, SESSION_DAYS * 86400) });
  }

  private async api(req: IncomingMessage, res: ServerResponse, url: URL) {
    const method = (req.method ?? 'GET').toUpperCase();
    const sub = url.pathname.slice('/app/api'.length);
    if (sub === '/logout' && method === 'POST') {
      const id = cookie(req, COOKIE);
      if (id) this.opts.store.setWebSessions(this.opts.store.webSessions().filter((s) => s.hash !== sha256(id)));
      res.writeHead(200, this.headers({ 'Set-Cookie': this.sessionCookie('', 0), 'Content-Type': 'application/json' })).end('{"ok":true}');
      return;
    }
    const user = this.who(req);
    if (!user) throw new HttpError(401, t('Please sign in: send /app to Runa.', 'กรุณาเข้าสู่ระบบ: ส่ง /app ถึง Runa'));
    if (method !== 'GET' && req.headers['x-runa'] !== '1') throw new HttpError(403, 'Missing X-Runa header');
    for (const route of this.opts.routes) {
      if (route.method !== method) continue;
      const params = match(route.path, sub);
      if (!params) continue;
      // Photos sent in chat need a larger body (checked after sign-in, so only the owner can send one).
      const body = method === 'GET' || method === 'DELETE' ? {} : await readJson(req, sub === '/chat/photo' || sub === '/pictures/upload' ? 15_000_000 : 200_000);
      const out = await route.run({ user, params, body, query: url.searchParams });
      if (out.file) {
        res.writeHead(out.status ?? 200, this.headers({ 'Content-Type': out.file.type, 'Cache-Control': 'private, max-age=300' })).end(out.file.data);
      } else this.json(res, out.status ?? 200, out.json ?? { ok: true });
      return;
    }
    throw new HttpError(404, 'Not found');
  }

  /**
   * Serves a page or asset. Every file is revalidated on each load (no-cache + ETag): an unchanged file costs a 304,
   * and a new version of the app shows up the next time it opens, instead of a day later.
   */
  private file(req: IncomingMessage, res: ServerResponse, rel: string) {
    const full = normalize(join(this.webDir, rel));
    const inside = full.startsWith(normalize(this.webDir) + sep);
    // Unknown paths inside the app open the app (it routes itself); missing files with an extension are 404.
    const target = inside && existsSync(full) && statSync(full).isFile() ? full : !extname(rel) ? join(this.webDir, 'index.html') : null;
    if (!target) {
      res.writeHead(404, this.headers()).end();
      return;
    }
    const ext = extname(target);
    const data = readFileSync(target);
    const etag = `"${createHash('sha1').update(data).digest('base64url')}"`;
    const head = this.headers({
      'Content-Type': TYPES[ext] ?? 'application/octet-stream',
      'Cache-Control': 'no-cache',
      ETag: etag,
      ...(target.endsWith('sw.js') ? { 'Service-Worker-Allowed': '/app/' } : {}),
    });
    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304, head).end();
      return;
    }
    res.writeHead(200, head).end(data);
  }
}

/** Matches "/reminders/:id/done" against "/reminders/12/done" → { id: "12" }. */
export function match(pattern: string, path: string): Record<string, string> | null {
  const a = pattern.split('/').filter(Boolean);
  const b = path.split('/').filter(Boolean);
  if (a.length !== b.length) return null;
  const params: Record<string, string> = {};
  for (const [i, part] of a.entries()) {
    if (part.startsWith(':')) params[part.slice(1)] = decodeURIComponent(b[i]);
    else if (part !== b[i]) return null;
  }
  return params;
}

/** The app's language, for its own labels. */
export const appLang = () => lang();
