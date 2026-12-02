import { describe, expect, it } from 'vitest';
import { billReport, CloudBill, cleanTable, creditStatus, findBillingTable, queryBill, type BillRow, type BqRequest } from '../cloudbill';
import { geminiUsage } from '../llm/gemini';
import { VertexGemini } from '../llm/vertex';
import { usageStats } from '../briefings';
import { Store, type UsageRow } from '../store';
import { runCommand } from '../commands';
import { Agent } from '../agent';
import { Briefings } from '../briefings';
import { echoProvider, NOW, testConfig } from './helpers';

/** Made-up projects, tables and amounts only. NOW is 2026-11-07 17:00 in Bangkok. */
const TZ = 'Asia/Bangkok';
const TABLE = 'demo-proj.billing.gcp_billing_export_v1_000000_000000_000000';

const row = (day: string, service: string, cost: number, credits = 0, promo = credits, project = 'demo-proj'): BillRow => ({
  day,
  project,
  service,
  cost,
  credits,
  promo,
  currency: 'THB',
  exported: '2026-11-07T02:00:00Z',
});

/** A fake BigQuery: lists one dataset with the export table and answers the query (first incomplete, then in 2 pages). */
function fakeBq(rows: BillRow[]) {
  const calls: string[] = [];
  const asCells = (r: BillRow) => ({ f: [r.day, r.project, r.service, String(r.cost), String(r.credits), String(r.promo), r.currency, r.exported].map((v) => ({ v })) });
  const req: BqRequest = async (method, url, body) => {
    calls.push(`${method} ${url.replace('https://bigquery.googleapis.com/bigquery/v2', '')}`);
    if (url.endsWith('/datasets?maxResults=1000')) return { datasets: [{ datasetReference: { datasetId: 'other' } }, { datasetReference: { datasetId: 'billing' } }] };
    if (url.includes('/datasets/other/tables')) return { tables: [{ tableReference: { tableId: 'notes' } }] };
    if (url.includes('/datasets/billing/tables')) return { tables: [{ tableReference: { tableId: 'gcp_billing_export_resource_v1_000000_000000_000000' } }, { tableReference: { tableId: 'gcp_billing_export_v1_000000_000000_000000' } }] };
    if (method === 'POST') {
      expect(String((body as { query: string }).query)).toContain(`\`${TABLE}\``);
      return { jobComplete: false, jobReference: { jobId: 'job1', location: 'asia-southeast1' } };
    }
    if (url.includes('pageToken=p2')) return { jobComplete: true, jobReference: { jobId: 'job1' }, rows: rows.slice(1).map(asCells) };
    return { jobComplete: true, jobReference: { jobId: 'job1', location: 'asia-southeast1' }, rows: rows.slice(0, 1).map(asCells), pageToken: rows.length > 1 ? 'p2' : undefined };
  };
  return { req, calls };
}

describe('Google Cloud bill from the BigQuery export', () => {
  it('finds the standard export table and reads every page of a slow query', async () => {
    const rows = [row('2026-11-01', 'Vertex AI', 40.5, -40.5), row('2026-11-02', 'Vertex AI', 12)];
    const { req, calls } = fakeBq(rows);
    expect(await findBillingTable(req, 'demo-proj')).toBe(TABLE);
    const got = await queryBill(req, 'demo-proj', TABLE, '2026-10-01', TZ);
    expect(got).toEqual(rows);
    expect(calls.filter((c) => c.startsWith('GET /projects/demo-proj/queries/job1'))).toHaveLength(2);
    await expect(queryBill(req, 'demo-proj', 'x; DROP TABLE y', '2026-10-01', TZ)).rejects.toThrow(/Not a BigQuery table/);
  });

  it('cleans table names the user types', () => {
    expect(cleanTable('`demo-proj:billing.gcp_billing_export_v1_0A_0B_0C`')).toBe('demo-proj.billing.gcp_billing_export_v1_0A_0B_0C');
    expect(cleanTable('billing.table')).toBeNull();
    expect(cleanTable('demo-proj.billing.t` OR 1=1')).toBeNull();
  });

  it('reports this month and last month, credits, other projects and her own estimate', () => {
    const rows = [
      row('2026-10-20', 'Vertex AI', 100, -100),
      row('2026-11-01', 'Vertex AI', 40.5, -40.5),
      row('2026-11-02', 'Vertex AI', 12, -2, 0),
      row('2026-11-02', 'Cloud Storage', 1.25),
      row('2026-11-03', 'Compute Engine', 30, 0, 0, 'other-proj'),
    ];
    const estimate: UsageRow[] = [
      { ts: '2026-11-02T05:00:00Z', kind: 'chat', model: 'gemini-3.5-flash', input: 1, output: 1, cacheRead: 0, cacheWrite: 0, webSearches: 0, cost: 1.5, via: 'vertex' },
      { ts: '2026-11-02T06:00:00Z', kind: 'chat', model: 'gemini-3.5-flash', input: 1, output: 1, cacheRead: 0, cacheWrite: 0, webSearches: 0, cost: 9, via: 'key' },
    ];
    const text = billReport(rows, { project: 'demo-proj', today: '2026-11-07', timeZone: TZ, estimate, settings: { creditTotal: 1000, creditSince: '2026-10-01' } });
    expect(text).toContain('This month: cost ฿53.75 · credits −฿42.50 · to pay ฿11.25');
    expect(text).toContain('• Vertex AI ฿52.50');
    expect(text).toContain('• Cloud Storage ฿1.25');
    expect(text).toContain('Last month: cost ฿100.00 · credits −฿100.00 · to pay ฿0.00');
    expect(text).toContain('Other projects on this billing account, this month: cost ฿30.00');
    expect(text).toContain("My own estimate for this month's 1 Vertex AI call(s): $1.50");
    // Promotional credits only (the −2 that isn't one is left out): 100 + 40.5 used.
    expect(text).toContain('🎁 Credit: ฿140.50 used of ฿1,000.00 since 1 Oct (14%): ฿859.50 left.');
    expect(text).toContain('last updated 7 Nov 09:00');
  });

  it('warns once at 80% and once at 95% of the credit', async () => {
    const store = new Store(null);
    let rows = [row('2026-11-01', 'Vertex AI', 850, -850)];
    const req: BqRequest = async (method, url) => {
      if (method === 'POST') return { jobComplete: true, jobReference: { jobId: 'j' }, rows: rows.map((r) => ({ f: [r.day, r.project, r.service, String(r.cost), String(r.credits), String(r.promo), r.currency, r.exported].map((v) => ({ v })) })) };
      throw new Error(`unexpected ${url}`);
    };
    const bill = new CloudBill(store, 'demo-proj', req);
    expect(await bill.creditWarning(NOW, TZ)).toBeNull(); // no credit saved
    bill.save({ table: TABLE, creditTotal: 1000, creditSince: '2026-10-01' });
    expect(await bill.creditWarning(NOW, TZ)).toContain('85% used: ฿150.00 left of ฿1,000.00');
    expect(await bill.creditWarning(NOW, TZ)).toBeNull();
    rows = [row('2026-11-01', 'Vertex AI', 960, -960)];
    expect(await bill.creditWarning(NOW, TZ)).toContain('96% used');
    expect(await bill.creditWarning(NOW, TZ)).toBeNull();
    expect(creditStatus(rows, { creditTotal: 500, creditSince: '2026-10-01' })).toMatchObject({ used: 960, left: 0, pct: 100 });
  });

  it('explains what to do when there is no export or no permission', async () => {
    const store = new Store(null);
    const empty: BqRequest = async (_m, url) => (url.includes('/datasets?') ? { datasets: [] } : {});
    expect(await new CloudBill(store, 'demo-proj', empty).report(NOW, TZ, [])).toContain('Billing export → BigQuery export');
    const denied: BqRequest = async () => {
      throw Object.assign(new Error('Access Denied: Project demo-proj'), { status: 403 });
    };
    expect(await new CloudBill(store, 'demo-proj', denied, 'bot@demo-proj.iam.gserviceaccount.com').report(NOW, TZ, [])).toContain('give bot@demo-proj.iam.gserviceaccount.com the roles "BigQuery Data Viewer" and "BigQuery Job User"');
  });

  it('/stats bill saves the credit and table, and says when Vertex AI is not set up', async () => {
    const store = new Store(null);
    const cfg = testConfig();
    const agent = new Agent(cfg, store, { gemini: echoProvider().provider }, null, () => NOW);
    const ctx = { chatKey: 'telegram:1', userId: '1', agent, store, cfg, briefings: new Briefings(cfg, store, agent, () => NOW), status: async () => '', now: () => NOW };
    expect((await runCommand('/stats bill', ctx))?.text).toContain("Gemini isn't going through Vertex AI");
    const { req } = fakeBq([row('2026-11-01', 'Vertex AI', 40.5, -40.5)]);
    agent.cloudBill = new CloudBill(store, 'demo-proj', req);
    expect((await runCommand('/stats bill credit 1,000', ctx))?.text).toContain('Tell me the credit and the day');
    expect((await runCommand('/stats bill credit 1,000 2026-10-01', ctx))?.text).toContain('Saved: 1,000 credit from 2026-10-01');
    const text = (await runCommand('/stats bill', ctx))?.text ?? '';
    expect(text).toContain('This month: cost ฿40.50');
    expect(text).toContain('฿959.50 left');
    expect(store.settings().cloudBill?.table).toBe(TABLE); // found once, then kept
    expect((await runCommand('/stats bill table nope', ctx))?.text).toContain('project.dataset.table');
    expect((await runCommand('/stats bill credit off', ctx))?.text).toContain('Forgot');
    expect(store.settings().cloudBill).toEqual({ table: TABLE });
  });
});

describe('Which way each Gemini call went', () => {
  it('marks calls through Vertex AI, and calls that fell back to the API key', async () => {
    const setup = { keyFile: 'k.json', project: 'p', location: 'global' };
    const res = { usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 } };
    const ok = new VertexGemini(setup, () => undefined, { models: { generateContent: async () => ({ ...res }) } } as never);
    const viaVertex = await ok.generate(null)({ model: 'gemini-3.5-flash', contents: 'hi' });
    expect(geminiUsage('gemini-3.5-flash', viaVertex).via).toBe('vertex');
    const down = new VertexGemini(setup, () => undefined, { models: { generateContent: async () => Promise.reject(new Error('quota')) } } as never);
    const fellBack = await down.generate(async () => ({ ...res }) as never)({ model: 'gemini-3.5-flash', contents: 'hi' });
    expect(geminiUsage('gemini-3.5-flash', fellBack).via).toBe('key');
  });

  it('records the route and splits the month in /stats', () => {
    const store = new Store(null);
    const agent = new Agent(testConfig(), store, { gemini: echoProvider().provider }, null, () => NOW);
    agent.recordUsage({ model: 'gemini-3.5-flash', input: 1000, output: 100, via: 'vertex' }, 'chat');
    agent.recordUsage({ model: 'gemini-3.5-flash', input: 1000, output: 100, via: 'key' }, 'chat');
    expect(store.usage().map((u) => u.via)).toEqual(['vertex', 'key']);
    expect(usageStats(store.usage(), TZ, NOW)).toMatch(/Gemini this month: Vertex AI \(Google Cloud bill\) \$[\d.]+ \(1 calls\) · Gemini API key \$[\d.]+ \(1 calls\)/);
  });
});
