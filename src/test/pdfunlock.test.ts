import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Agent } from '../agent';
import { Briefings } from '../briefings';
import { runCommand } from '../commands';
import { pdfLocked } from '../documents';
import { candidates, hasQpdf, keepLocked, maskPassword, parseBirthDate, qpdfDecrypt, senderKey, unlockPdf } from '../pdfunlock';
import { Store } from '../store';
import type { Route } from '../webapp';
import { moreRoutes } from '../webapi-more';
import { echoProvider, NOW, testConfig } from './helpers';

/** A made-up birth date and passwords only. */
const BIRTH = '1990-05-17';

describe('passwords to try', () => {
  it('write the birth date every way banks do, after the saved passwords', () => {
    const c = candidates({ birthDate: BIRTH, passwords: [{ label: 'Test Bank', value: 'abc123' }] });
    expect(c[0]).toMatchObject({ id: 'saved:Test Bank', value: 'abc123' });
    expect(c.map((x) => x.value)).toEqual(['abc123', '17051990', '17052533', '05171990', '05172533', '19900517', '25330517', '170590', '170533', '051790', '1705']);
    expect(c.find((x) => x.value === '05171990')!.label).toBe('your birth date, month-day-year');
    expect(parseBirthDate('2533-05-17')).toBe(BIRTH); // a Buddhist year
    expect(parseBirthDate('1990-02-30')).toBeNull();
    expect(parseBirthDate('17/05/1990')).toBeNull(); // which order? not guessed
    expect(senderKey('KTC_eStatement_202611.pdf')).toBe('ktc');
    expect(senderKey('2026-11 statement.pdf')).toBe('statement');
    expect(maskPassword('abc123')).toBe('•••••3');
  });

  it('remember which way opened each bank\'s files and try it first next time', async () => {
    const store = new Store(null);
    store.updateSettings({ pdfSecrets: { birthDate: BIRTH } });
    const tried: string[] = [];
    // A made-up bank that writes month-day-year.
    const decrypt = async (_pdf: Buffer, pw: string) => (tried.push(pw), pw === '05171990' ? Buffer.from('%PDF-open') : null);
    const r = await unlockPdf(store, 'TESTBANK_stmt_2611.pdf', Buffer.from('%PDF-locked'), decrypt);
    expect(r!.label).toBe('your birth date, month-day-year');
    expect(tried.length).toBe(3);
    expect(store.settings().pdfSecrets!.formats).toEqual({ testbank: 'birth:mdy' });
    tried.length = 0;
    await unlockPdf(store, 'TESTBANK_stmt_2612.pdf', Buffer.from('%PDF-locked'), decrypt);
    expect(tried).toEqual(['05171990']);
    expect(await unlockPdf(store, 'OTHER.pdf', Buffer.from('%PDF-locked'), async () => null)).toBeNull();
  });
});

describe.skipIf(!hasQpdf())('locked PDFs (needs qpdf, as in the Docker image)', () => {
  const lockedPdf = (password: string) => {
    const dir = mkdtempSync(join(tmpdir(), 'pdf-test-'));
    try {
      const out = join(dir, 'locked.pdf');
      expect(spawnSync('qpdf', ['--empty', '--encrypt', password, 'owner-made-up', '256', '--', out]).status).toBe(0);
      return readFileSync(out);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  it('opens one with the right password only', async () => {
    const pdf = lockedPdf('17051990');
    expect(pdfLocked(pdf)).toBe(true);
    expect(await qpdfDecrypt(pdf, 'wrong')).toBeNull();
    const open = await qpdfDecrypt(pdf, '17051990');
    expect(open!.subarray(0, 5).toString()).toBe('%PDF-');
    expect(pdfLocked(open!)).toBe(false);
  });

  it('opens the waiting statement as soon as /pdfpass saves the birth date', async () => {
    const store = new Store(null);
    const cfg = testConfig();
    const agent = new Agent(cfg, store, { gemini: echoProvider('Logged 3 purchases.').provider }, null, () => NOW);
    const ctx = { chatKey: 'telegram:1', userId: '1', agent, store, cfg, briefings: new Briefings(cfg, store, agent, () => NOW), status: async () => '', now: () => NOW };
    keepLocked('telegram:1', 'KTC_stmt.pdf', lockedPdf('17051990'), 'log this statement');
    expect((await runCommand('/pdfpass birthday 17-05-1990', ctx))!.text).toContain('YYYY-MM-DD');
    const r = (await runCommand('/pdfpass birthday 2533-05-17', ctx))!.text;
    expect(r).toContain('✅ Birth date saved');
    expect(r).toContain('🔓 Opened KTC_stmt.pdf with your birth date, day-month-year.');
    expect(r).toContain('Logged 3 purchases.');
    expect(store.settings().pdfSecrets).toEqual({ birthDate: BIRTH, formats: { ktc: 'birth:dmy' } });
    await runCommand('/pdfpass add made-up-pw Test Bank', ctx);
    const list = (await runCommand('/pdfpass', ctx))!.text;
    expect(list).toContain('• Birth date: saved');
    expect(list).toContain('• Test Bank: ••••••••w');
    expect(list).not.toContain('made-up-pw');
    expect(list).toContain('• ktc… → your birth date, day-month-year');
    await runCommand('/pdfpass remove test bank', ctx);
    expect(store.settings().pdfSecrets!.passwords).toEqual([]);
  });

  it('opens locked PDFs sent in the app, and keeps the passwords out of what the app is shown', async () => {
    const store = new Store(null);
    const chats: unknown[][] = [];
    const routes = moreRoutes({
      cfg: { timezone: 'Asia/Bangkok', defaultModel: 'x', defaultEffort: 'medium', schedule: {} as never, news: { defaultTopics: [] } as never, anthropicKey: '', geminiKey: '', botName: 'Runa' },
      store,
      botName: () => 'Runa',
      agent: { spentToday: () => 0, limits: () => ({}) as never },
      chat: async (...args) => (chats.push(args), { text: 'ok', pictures: [] }),
    });
    const run = (method: Route['method'], path: string, body: Record<string, unknown> = {}) =>
      routes.find((r) => r.method === method && r.path === path)!.run({ user: { userId: '1', chatKey: 'telegram:1' }, params: {}, body, query: new URLSearchParams() });
    const pdf = lockedPdf('made-up-pw').toString('base64');
    await expect(async () => run('POST', '/chat/photo', { text: '', documents: [{ name: 'card.pdf', data: pdf }] })).rejects.toThrow('Settings → PDF passwords');
    await expect(async () => run('PUT', '/pdf-secrets', { birthDate: '2099-01-01' })).rejects.toThrow('YYYY-MM-DD');
    const view = (await run('PUT', '/pdf-secrets', { birthDate: BIRTH, add: { label: 'Card', value: 'made-up-pw' } })).json;
    expect(view).toEqual({ available: true, birthDate: true, passwords: [{ label: 'Card', hint: '••••••••w' }], learned: [] });
    await run('POST', '/chat/photo', { text: '', documents: [{ name: 'card.pdf', data: pdf }] });
    const sent = (chats[0][4] as { data: string }[])[0];
    expect(pdfLocked(Buffer.from(sent.data, 'base64'))).toBe(false);
    const settings = JSON.stringify((await run('GET', '/settings')).json);
    expect(settings).toContain('"learned":[{"sender":"card","label":"your saved password \\"Card\\""}]');
    expect(settings).not.toMatch(/made-up-pw|1990-05-17/);
  });
});
