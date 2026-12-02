// The real Google Cloud bill, for Gemini through Vertex AI. Google can copy the billing account's charges into
// BigQuery every day ("Billing export"); this reads them with the same service-account key Vertex AI uses, so the bot
// can say what it actually cost, how much of the free-trial or promotional credit went, and how much is left.
// Google adds charges hours to a day late, so today's cost stays the bot's own estimate (/stats).
import { t } from './i18n';
import { shortDay } from './loans';
import type { Store, UsageRow } from './store';
import { localClock } from './time';

export interface CloudBillSettings {
  /** The export table, "project.dataset.table"; found by itself in the Vertex AI project when not set. */
  table?: string;
  /** Promotional or free-trial credit granted (in the bill's currency), and from which day (YYYY-MM-DD). */
  creditTotal?: number;
  creditSince?: string;
}

/** One BigQuery REST call; injectable for tests. Throws an Error with the API's message on failure. */
export type BqRequest = (method: 'GET' | 'POST', url: string, body?: unknown) => Promise<any>;

const API = 'https://bigquery.googleapis.com/bigquery/v2';

/** BigQuery calls signed with the service-account key (the one in data/ that Vertex AI uses). */
export function bqRequester(keyFile: string): BqRequest {
  let client: Promise<{ request: (o: object) => Promise<{ data: unknown }> }> | null = null;
  return async (method, url, body) => {
    client ??= import('google-auth-library').then((m) => new m.GoogleAuth({ keyFile, scopes: ['https://www.googleapis.com/auth/cloud-platform'] }).getClient() as never);
    try {
      return (await (await client).request({ url, method, ...(body === undefined ? {} : { data: body }) })).data;
    } catch (e) {
      const err = e as { response?: { status?: number; data?: { error?: { message?: string } } }; message?: string };
      const msg = err.response?.data?.error?.message ?? err.message ?? String(e);
      throw Object.assign(new Error(msg), { status: err.response?.status });
    }
  };
}

const TABLE_RE = /^[a-z][a-z0-9-]{4,62}\.[A-Za-z0-9_]{1,1024}\.[A-Za-z0-9_$-]{1,1024}$/;

/** A table name the user typed, cleaned ("project:dataset.table" and backticks allowed), or null. */
export function cleanTable(s: string): string | null {
  const v = s.trim().replace(/`/g, '').replace(':', '.');
  return TABLE_RE.test(v) ? v : null;
}

/** The standard billing export table (gcp_billing_export_v1_…) in one of the project's datasets, or null. */
export async function findBillingTable(req: BqRequest, project: string): Promise<string | null> {
  const ds = (await req('GET', `${API}/projects/${encodeURIComponent(project)}/datasets?maxResults=1000`)) as { datasets?: { datasetReference: { datasetId: string } }[] };
  for (const d of ds.datasets ?? []) {
    const id = d.datasetReference.datasetId;
    const tables = (await req('GET', `${API}/projects/${encodeURIComponent(project)}/datasets/${encodeURIComponent(id)}/tables?maxResults=1000`)) as { tables?: { tableReference: { tableId: string } }[] };
    const hit = (tables.tables ?? []).map((x) => x.tableReference.tableId).find((x) => x.startsWith('gcp_billing_export_v1_'));
    if (hit) return `${project}.${id}.${hit}`;
  }
  return null;
}

export interface BillRow {
  day: string;
  project: string;
  service: string;
  /** Before credits. */
  cost: number;
  /** All credits (negative): free tier, discounts and promotions. */
  credits: number;
  /** Promotional and free-trial credits only (negative). */
  promo: number;
  currency: string;
  /** When Google last added rows (ISO). */
  exported: string;
}

const SQL = (table: string) => `SELECT
  FORMAT_DATE('%F', DATE(usage_start_time, @tz)) AS day,
  IFNULL(project.id, '') AS project,
  service.description AS service,
  SUM(cost) AS cost,
  SUM(IFNULL((SELECT SUM(c.amount) FROM UNNEST(credits) c), 0)) AS credits,
  SUM(IFNULL((SELECT SUM(c.amount) FROM UNNEST(credits) c WHERE c.type = 'PROMOTION'), 0)) AS promo,
  ANY_VALUE(currency) AS currency,
  FORMAT_TIMESTAMP('%FT%TZ', MAX(export_time)) AS exported
FROM \`${table}\`
WHERE usage_start_time >= TIMESTAMP(@from, @tz)
GROUP BY day, project, service`;

type QueryResult = { jobComplete?: boolean; jobReference?: { jobId: string; location?: string }; rows?: { f: { v: string | null }[] }[]; pageToken?: string };

/** Daily charges per project and service since `from` (YYYY-MM-DD, local), run as a query job in `jobProject`. */
export async function queryBill(req: BqRequest, jobProject: string, table: string, from: string, timeZone: string): Promise<BillRow[]> {
  if (!TABLE_RE.test(table)) throw new Error(`Not a BigQuery table name: ${table}`);
  const base = `${API}/projects/${encodeURIComponent(jobProject)}/queries`;
  let r = (await req('POST', base, {
    query: SQL(table),
    useLegacySql: false,
    parameterMode: 'NAMED',
    queryParameters: [
      { name: 'tz', parameterType: { type: 'STRING' }, parameterValue: { value: timeZone } },
      { name: 'from', parameterType: { type: 'STRING' }, parameterValue: { value: from } },
    ],
    timeoutMs: 30_000,
  })) as QueryResult;
  const rows: QueryResult['rows'] = [];
  for (let i = 0; i < 20; i++) {
    if (r.jobComplete) rows.push(...(r.rows ?? []));
    if (r.jobComplete && !r.pageToken) break;
    const job = r.jobReference!;
    const q = new URLSearchParams({ timeoutMs: '30000', ...(job.location ? { location: job.location } : {}), ...(r.jobComplete && r.pageToken ? { pageToken: r.pageToken } : {}) });
    r = (await req('GET', `${base}/${encodeURIComponent(job.jobId)}?${q}`)) as QueryResult;
  }
  return rows.map(({ f }) => ({
    day: f[0].v ?? '',
    project: f[1].v ?? '',
    service: f[2].v ?? '?',
    cost: Number(f[3].v ?? 0),
    credits: Number(f[4].v ?? 0),
    promo: Number(f[5].v ?? 0),
    currency: f[6].v ?? '',
    exported: f[7].v ?? '',
  }));
}

/** "฿1,234.50", "$3.20", "12.00 EUR". */
export function money(n: number, currency: string): string {
  const v = Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const sign = n < 0 ? '−' : '';
  return currency === 'THB' ? `${sign}฿${v}` : currency === 'USD' ? `${sign}$${v}` : `${sign}${v} ${currency}`;
}

const round2 = (n: number) => Math.round(n * 100) / 100;
const add = (rows: BillRow[]) => ({ cost: round2(rows.reduce((n, r) => n + r.cost, 0)), credits: round2(rows.reduce((n, r) => n + r.credits, 0)) });

export interface CreditStatus {
  total: number;
  since: string;
  used: number;
  left: number;
  /** Share used, 0-100. */
  pct: number;
}

/** How much of the saved credit is used (promotional credits on every project since the day it was granted). */
export function creditStatus(rows: BillRow[], s: CloudBillSettings | undefined): CreditStatus | null {
  if (!s?.creditTotal || !s.creditSince) return null;
  const used = round2(-rows.filter((r) => r.day >= s.creditSince!).reduce((n, r) => n + r.promo, 0));
  return { total: s.creditTotal, since: s.creditSince, used, left: round2(Math.max(0, s.creditTotal - used)), pct: Math.min(100, Math.round((used / s.creditTotal) * 100)) };
}

const creditLine = (c: CreditStatus, cur: string) =>
  t(
    `🎁 Credit: ${money(c.used, cur)} used of ${money(c.total, cur)} since ${shortDay(c.since)} (${c.pct}%): ${money(c.left, cur)} left.`,
    `🎁 เครดิต: ใช้ไป ${money(c.used, cur)} จาก ${money(c.total, cur)} ตั้งแต่ ${shortDay(c.since)} (${c.pct}%) เหลือ ${money(c.left, cur)}`,
  );

const monthStart = (day: string, back: number) => {
  const [y, m] = day.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 - back, 1));
  return d.toISOString().slice(0, 10);
};

const stamp = (iso: string, timeZone: string) => {
  const c = localClock(new Date(iso), timeZone);
  return `${shortDay(c.day)} ${String(c.hour).padStart(2, '0')}:${String(c.minute).padStart(2, '0')}`;
};

/** The bill as text: this month and last month for the project, by service, the last days, credits, and her estimate. */
export function billReport(rows: BillRow[], o: { project: string; today: string; timeZone: string; settings?: CloudBillSettings; estimate: UsageRow[] }): string {
  const cur = rows.find((r) => r.currency)?.currency ?? 'USD';
  const thisMonth = monthStart(o.today, 0);
  const lastMonth = monthStart(o.today, 1);
  const mine = rows.filter((r) => r.project === o.project);
  const now = mine.filter((r) => r.day >= thisMonth);
  const before = mine.filter((r) => r.day >= lastMonth && r.day < thisMonth);
  const exported = rows.map((r) => r.exported).sort().pop();
  const lines = [
    t(`🧾 Google Cloud bill, project ${o.project}`, `🧾 บิล Google Cloud โปรเจกต์ ${o.project}`),
    exported
      ? t(`From the billing export, last updated ${stamp(exported, o.timeZone)}. Google adds charges hours to a day late.`, `จากข้อมูลส่งออกของบิล อัปเดตล่าสุด ${stamp(exported, o.timeZone)} Google เพิ่มยอดช้าไปหลายชั่วโมงถึงหนึ่งวัน`)
      : t('Nothing in the billing export yet: Google starts filling it a few hours to a day after it is turned on.', 'ยังไม่มีข้อมูลในการส่งออกบิล Google จะเริ่มเติมข้อมูลหลังเปิดใช้ไม่กี่ชั่วโมงถึงหนึ่งวัน'),
  ];
  const sum = (label: string, rs: BillRow[]) => {
    const s = add(rs);
    return t(`${label}: cost ${money(s.cost, cur)} · credits ${money(s.credits, cur)} · to pay ${money(round2(s.cost + s.credits), cur)}`, `${label}: ค่าใช้จ่าย ${money(s.cost, cur)} · เครดิต ${money(s.credits, cur)} · ต้องจ่าย ${money(round2(s.cost + s.credits), cur)}`);
  };
  if (rows.length) {
    lines.push('', sum(t('This month', 'เดือนนี้'), now));
    const services = new Map<string, number>();
    for (const r of now) services.set(r.service, (services.get(r.service) ?? 0) + r.cost);
    for (const [s, c] of [...services].sort((a, b) => b[1] - a[1])) if (round2(c) !== 0) lines.push(`• ${s} ${money(round2(c), cur)}`);
    const days = new Map<string, number>();
    for (const r of mine) days.set(r.day, (days.get(r.day) ?? 0) + r.cost);
    const last = [...days].sort((a, b) => a[0].localeCompare(b[0])).slice(-7);
    if (last.length) lines.push(`${t('By day', 'รายวัน')}: ${last.map(([d, c]) => `${shortDay(d)} ${money(round2(c), cur)}`).join(' · ')}`);
    if (before.length) lines.push(sum(t('Last month', 'เดือนที่แล้ว'), before));
    const others = rows.filter((r) => r.project !== o.project && r.day >= thisMonth);
    if (others.length) lines.push(sum(t('Other projects on this billing account, this month', 'โปรเจกต์อื่นในบัญชีเรียกเก็บเงินนี้ เดือนนี้'), others));
  }
  const vertex = o.estimate.filter((u) => u.via === 'vertex' && u.ts.slice(0, 7) >= thisMonth.slice(0, 7));
  if (vertex.length)
    lines.push(
      t(
        `My own estimate for this month's ${vertex.length} Vertex AI call(s): $${vertex.reduce((n, u) => n + u.cost, 0).toFixed(2)} (list prices, counted as they happen).`,
        `ค่าที่ฉันประมาณเองสำหรับการเรียก Vertex AI ${vertex.length} ครั้งเดือนนี้: $${vertex.reduce((n, u) => n + u.cost, 0).toFixed(2)} (ราคาตามประกาศ นับทันทีที่ใช้)`,
      ),
    );
  const c = creditStatus(rows, o.settings);
  if (c) lines.push(creditLine(c, cur));
  else if (rows.some((r) => r.promo < 0))
    lines.push(
      t(
        `Promotional or trial credit used this month: ${money(-round2(now.reduce((n, r) => n + r.promo, 0)), cur)}. Tell me how much credit you got to see what's left: /stats bill credit <amount> <YYYY-MM-DD>.`,
        `เครดิตโปรโมชันหรือทดลองใช้ที่ใช้ไปเดือนนี้: ${money(-round2(now.reduce((n, r) => n + r.promo, 0)), cur)} บอกจำนวนเครดิตที่ได้รับเพื่อดูยอดคงเหลือ: /stats bill credit <จำนวน> <YYYY-MM-DD>`,
      ),
    );
  return lines.join('\n');
}

/** What the user is told when the bill can't be read, with how to fix it. */
export function billError(e: unknown, keyEmail = 'the service account in data/vertex-key.json'): string {
  const err = e as { status?: number; message?: string };
  const msg = String(err.message ?? e).slice(0, 200);
  if (err.status === 403 || /permission|denied|access/i.test(msg))
    return t(
      `🧾 I can't read the Google Cloud bill: no permission (${msg}). In the Google Cloud console → IAM, give ${keyEmail} the roles "BigQuery Data Viewer" and "BigQuery Job User", and make sure the BigQuery API is on.`,
      `🧾 อ่านบิล Google Cloud ไม่ได้: ไม่มีสิทธิ์ (${msg}) ไปที่ Google Cloud console → IAM ให้สิทธิ์ ${keyEmail} เป็น "BigQuery Data Viewer" และ "BigQuery Job User" และเปิด BigQuery API ไว้`,
    );
  return t(`🧾 I couldn't read the Google Cloud bill: ${msg}`, `🧾 อ่านบิล Google Cloud ไม่ได้: ${msg}`);
}

export const NO_TABLE = () =>
  t(
    '🧾 I found no billing export in BigQuery. Turn it on once: Google Cloud console → Billing → Billing export → BigQuery export → "Standard usage cost", in a dataset of the Vertex AI project. Google fills it within a day. If the dataset is in another project, tell me the table: /stats bill table <project.dataset.table>.',
    '🧾 ไม่พบการส่งออกบิลใน BigQuery เปิดครั้งเดียว: Google Cloud console → Billing → Billing export → BigQuery export → "Standard usage cost" ในชุดข้อมูลของโปรเจกต์ Vertex AI Google จะเติมข้อมูลภายในหนึ่งวัน ถ้าชุดข้อมูลอยู่ในโปรเจกต์อื่น บอกชื่อตารางได้: /stats bill table <project.dataset.table>',
  );

export const NO_VERTEX = () =>
  t(
    '🧾 Gemini isn\'t going through Vertex AI, so there is no Google Cloud bill to read: the Gemini API key is billed in Google AI Studio. Set up Vertex AI (SETUP-GUIDE Part 6) to put Gemini on the Google Cloud bill.',
    '🧾 Gemini ไม่ได้ใช้ผ่าน Vertex AI เลยไม่มีบิล Google Cloud ให้อ่าน คีย์ Gemini API เรียกเก็บใน Google AI Studio ตั้งค่า Vertex AI (SETUP-GUIDE ส่วนที่ 6) เพื่อให้ Gemini ไปอยู่ในบิล Google Cloud',
  );

/** Reads the bill for the Vertex AI project, finding the export table the first time. */
export class CloudBill {
  constructor(
    private readonly store: Store,
    readonly project: string,
    private readonly req: BqRequest,
    private readonly keyEmail?: string,
  ) {}

  get settings(): CloudBillSettings {
    return this.store.settings().cloudBill ?? {};
  }

  save(patch: Partial<CloudBillSettings>) {
    const next = { ...this.settings, ...patch };
    for (const k of Object.keys(next) as (keyof CloudBillSettings)[]) if (next[k] === undefined) delete next[k];
    this.store.updateSettings({ cloudBill: Object.keys(next).length ? next : undefined });
  }

  /** The rows since the start of last month (or the credit's first day, if earlier). Null when no export was found. */
  async rows(now: Date, timeZone: string): Promise<BillRow[] | null> {
    let table = this.settings.table;
    if (!table) {
      table = (await findBillingTable(this.req, this.project)) ?? undefined;
      if (!table) return null;
      this.save({ table });
    }
    const today = localClock(now, timeZone).day;
    const from = [monthStart(today, 1), this.settings.creditSince ?? '9999'].sort()[0];
    return queryBill(this.req, this.project, table, from, timeZone);
  }

  async report(now: Date, timeZone: string, estimate: UsageRow[]): Promise<string> {
    try {
      const rows = await this.rows(now, timeZone);
      if (!rows) return NO_TABLE();
      return billReport(rows, { project: this.project, today: localClock(now, timeZone).day, timeZone, settings: this.settings, estimate });
    } catch (e) {
      return billError(e, this.keyEmail);
    }
  }

  /** A warning once 80% and again once 95% of the saved credit is used (each once per credit). Null otherwise. */
  async creditWarning(now: Date, timeZone: string): Promise<string | null> {
    const s = this.settings;
    if (!s.creditTotal || !s.creditSince) return null;
    const rows = await this.rows(now, timeZone);
    const c = rows && creditStatus(rows, s);
    if (!c) return null;
    const level = c.pct >= 95 ? 95 : c.pct >= 80 ? 80 : 0;
    if (!level) return null;
    const key = `cloudbill:credit:${level}`;
    const mark = `${s.creditSince}:${s.creditTotal}`;
    if (this.store.ranOn(key) === mark) return null;
    this.store.markRan(key, mark);
    if (level === 95) this.store.markRan('cloudbill:credit:80', mark);
    const cur = rows!.find((r) => r.currency)?.currency ?? 'USD';
    return t(
      `⚠️ Your Google Cloud credit is ${c.pct}% used: ${money(c.left, cur)} left of ${money(c.total, cur)}. When it runs out, Vertex AI calls go on your card. (/stats bill for details)`,
      `⚠️ เครดิต Google Cloud ใช้ไปแล้ว ${c.pct}%: เหลือ ${money(c.left, cur)} จาก ${money(c.total, cur)} เมื่อหมด การเรียก Vertex AI จะเรียกเก็บจากบัตร (/stats bill ดูรายละเอียด)`,
    );
  }
}
