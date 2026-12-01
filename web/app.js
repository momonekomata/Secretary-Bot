// Runa web app: sign-in, API calls, routing between screens, and small shared helpers.
import { getLang, setLang, T } from './i18n.js';

// --- Telegram Mini App: Telegram puts its launch data in the URL hash; load its script only then. ---
const inTelegram = /tgWebAppData=/.test(location.hash) || /tgWebAppData=/.test(sessionStorage.getItem('tgHash') ?? '');
if (/tgWebAppData=/.test(location.hash)) sessionStorage.setItem('tgHash', location.hash);
let tg = null;
async function loadTelegram() {
  if (!inTelegram) return null;
  await new Promise((resolve) => {
    const s = document.createElement('script');
    s.src = 'https://telegram.org/js/telegram-web-app.js';
    s.onload = resolve;
    s.onerror = resolve;
    document.head.append(s);
  });
  tg = window.Telegram?.WebApp ?? null;
  if (tg) {
    tg.ready();
    tg.expand();
    document.documentElement.dataset.theme = tg.colorScheme === 'dark' ? 'dark' : 'light';
    tg.onEvent?.('themeChanged', () => (document.documentElement.dataset.theme = tg.colorScheme === 'dark' ? 'dark' : 'light'));
  }
  return tg;
}

// --- API ---
export class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/** Calls /app/api{path}. Changes send X-Runa (other sites can't); Telegram sends its signed launch data. */
export async function api(path, { method = 'GET', body } = {}) {
  const headers = {};
  if (tg?.initData) headers.Authorization = `tma ${tg.initData}`;
  if (method !== 'GET') headers['X-Runa'] = '1';
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  let res;
  try {
    res = await fetch(`/app/api${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), credentials: 'same-origin' });
  } catch {
    throw new ApiError(0, T('offline'));
  }
  if (res.status === 401) {
    showSignIn();
    throw new ApiError(401, 'signin');
  }
  const type = res.headers.get('Content-Type') ?? '';
  const data = type.includes('json') ? await res.json() : await res.blob();
  if (!res.ok) throw new ApiError(res.status, data?.error ?? T('error'));
  return data;
}

// --- helpers for views ---
const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
/** Escapes text for HTML. Every value from the API goes through this. */
export const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ESC[c]);

export const num = (n, opts) => Number(n ?? 0).toLocaleString(getLang() === 'th' ? 'th-TH' : 'en-US', opts);
export const baht = (n) => `฿${num(Math.round(n))}`;

let tz = undefined;
export const setTimeZone = (z) => (tz = z);
const locale = () => (getLang() === 'th' ? 'th-TH' : 'en-GB');
export const fmtTime = (iso) => new Date(iso).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit', timeZone: tz });
export const fmtDate = (iso, opts = { weekday: 'long', day: 'numeric', month: 'long' }) => new Date(iso).toLocaleDateString(locale(), { ...opts, timeZone: tz });

/**
 * A meter: value against a limit; near (≥ 90 %) and over switch to a status colour (the caller adds icon + label).
 * For goals you want to reach (water, a fast) pass { goal: true }: filling up is good, so no warning colours.
 */
export function meter(value, max, label, { goal = false } = {}) {
  const ratio = max > 0 ? value / max : 0;
  const cls = goal ? '' : ratio > 1 ? 'over' : ratio >= 0.9 ? 'near' : '';
  return `<div class="meter ${cls}" role="meter" aria-valuemin="0" aria-valuemax="${max}" aria-valuenow="${value}" aria-label="${esc(label)}"><i style="width:${Math.min(100, Math.max(0, ratio * 100)).toFixed(1)}%"></i></div>`;
}

/**
 * Loads an image from the API into <img> elements with data-src (through api(), so Telegram's sign-in header goes
 * with it: a plain <img src> request would carry only the cookie).
 */
const imageCache = new Map();
export async function loadImages(root) {
  for (const img of root.querySelectorAll('img[data-src]')) {
    const path = img.dataset.src;
    img.removeAttribute('data-src');
    // The same picture (e.g. her face beside every reply) is fetched once.
    if (!imageCache.has(path)) imageCache.set(path, api(path).then((blob) => URL.createObjectURL(blob)));
    imageCache
      .get(path)
      .then((url) => (img.src = url))
      .catch(() => {
        imageCache.delete(path);
        img.remove();
      });
  }
}

/** Whether Runa has a profile picture (shown in the header and beside her replies). */
export const hasAvatar = () => !!me?.avatar;

export function toast(text) {
  const el = document.createElement('div');
  el.className = 'toast';
  el.setAttribute('role', 'status');
  el.textContent = text;
  document.body.append(el);
  setTimeout(() => el.remove(), 2200);
}

export function haptic(kind = 'success') {
  tg?.HapticFeedback?.notificationOccurred?.(kind);
}

// --- installing the app (Chrome / Android): keep the browser's prompt for the Install button in Settings ---
let installPrompt = null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  installPrompt = e;
});
export const canInstall = () => !!installPrompt;
export async function install() {
  if (!installPrompt) return false;
  installPrompt.prompt();
  const choice = await installPrompt.userChoice;
  installPrompt = null;
  return choice.outcome === 'accepted';
}
export const isTelegram = () => !!tg;

// --- routing ---
const TABS = [
  ['', '🏠', 'today'],
  ['plan', '🗓️', 'plan'],
  ['learn', '📚', 'learn'],
  ['health', '🍽️', 'health'],
  ['money', '💰', 'money'],
];
/** Screens and the module that draws each. */
const VIEWS = { '': 'today', plan: 'plan', learn: 'learn', health: 'health', money: 'money', chat: 'chat', runa: 'runa', settings: 'settings' };

const main = document.getElementById('main');
let me = null;

function routeName() {
  const rest = location.pathname.replace(/^\/app\/?/, '').split('/')[0];
  return rest in VIEWS ? rest : '';
}

function drawTabs(active) {
  document.getElementById('tabs').innerHTML = TABS.map(
    ([path, icon, key]) => `<a href="/app/${path}" data-link ${active === path ? 'aria-current="page"' : ''}><span aria-hidden="true">${icon}</span>${esc(T(key))}</a>`,
  ).join('');
}

/** What a screen does when you come back to the app instead of being redrawn (the chat: fetch new messages). */
let onReturn = null;
export const setOnReturn = (fn) => (onReturn = fn);

let renderToken = 0;
export async function render() {
  const name = routeName();
  const token = ++renderToken;
  onReturn = null;
  document.body.dataset.view = name || 'today';
  drawTabs(name);
  const mod = await import(`/app/views/${VIEWS[name]}.js`);
  if (token !== renderToken) return;
  try {
    await mod.render(main, { name, me, params: location.pathname.split('/').slice(3) });
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) return;
    main.innerHTML = `<div class="card"><p>${esc(e.message || T('error'))}</p></div>`;
  }
}

export function go(path) {
  history.pushState(null, '', path);
  void render();
  main.focus({ preventScroll: true });
  window.scrollTo(0, 0);
}

document.addEventListener('click', (e) => {
  const a = e.target.closest('a[data-link]');
  if (!a || e.metaKey || e.ctrlKey) return;
  e.preventDefault();
  go(a.getAttribute('href'));
});
window.addEventListener('popstate', () => void render());
document.getElementById('refresh').addEventListener('click', () => void render());
// Coming back to the app refreshes the screen's numbers. The chat isn't redrawn (it would lose what you were
// typing): it only adds what was said meanwhile, e.g. in Telegram.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible' || !me) return;
  if (onReturn) void onReturn();
  else if (routeName() !== 'chat') void render();
});

function showSignIn() {
  document.getElementById('tabs').innerHTML = '';
  document.getElementById('chat-fab').hidden = true;
  main.innerHTML = `<div class="signin"><div class="avatar" aria-hidden="true">🐾</div><h1>${esc(T('signinTitle'))}</h1><p class="sub">${esc(T('signinText'))}</p></div>`;
}

function drawHeader() {
  document.getElementById('bot-name').textContent = me.botName;
  document.title = me.botName;
  const av = document.getElementById('avatar');
  if (me.avatar) {
    av.innerHTML = '<img alt="" data-src="/avatar" />';
    void loadImages(av);
  }
  document.getElementById('refresh').setAttribute('aria-label', T('refresh'));
}

async function start() {
  await loadTelegram();
  if ('serviceWorker' in navigator && !inTelegram) navigator.serviceWorker.register('/app/sw.js', { scope: '/app/' }).catch(() => undefined);
  try {
    me = await api('/me');
  } catch (e) {
    if (e.status !== 401) main.innerHTML = `<div class="card"><p>${esc(e.message)}</p></div>`;
    return;
  }
  setLang(me.lang);
  setTimeZone(me.tz);
  drawHeader();
  // A deep link from Telegram ("startapp=learn") opens that screen.
  const start = tg?.initDataUnsafe?.start_param;
  if (start && start in VIEWS) history.replaceState(null, '', `/app/${start}`);
  await render();
}

void start();
