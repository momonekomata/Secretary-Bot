import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  backupDue,
  backupFiles,
  backupProblem,
  readBackup,
  runBackup,
  scrubStore,
  tarStream,
  untar,
  writeBackup,
  WrongPassword,
  type BackupConfig,
} from '../backup';
import { Google, GOOGLE_SCOPES, readClient } from '../google';
import { MENU } from '../menu';

const CFG: BackupConfig = { password: 'correct horse battery', time: '04:00', everyDays: 7, keep: 2 };

/** A data folder with the kinds of files the bot keeps (all made up). */
function dataDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'sb-data-'));
  writeFileSync(join(dir, 'store.json'), JSON.stringify({ settings: { botName: 'Test', pdfSecrets: { birthDate: '1990-01-01', passwords: ['hunter2'] } }, memories: {} }));
  writeFileSync(join(dir, 'healthdb.json'), JSON.stringify({ days: { '2026-01-01': { steps: 1234 } } }));
  writeFileSync(join(dir, '.env'), 'GEMINI_API_KEY=secret');
  writeFileSync(join(dir, 'token.json'), '{"refresh_token":"r"}');
  writeFileSync(join(dir, 'credentials.json'), '{}');
  writeFileSync(join(dir, 'vertex-key.json'), '{}');
  writeFileSync(join(dir, 'store.json.tmp'), 'half');
  mkdirSync(join(dir, 'receipts'));
  writeFileSync(join(dir, 'receipts', 'abc.bin'), Buffer.from([1, 2, 3, 0, 255]));
  mkdirSync(join(dir, 'debug'));
  writeFileSync(join(dir, 'debug', 'last-speech.wav'), 'x');
  const deep = join(dir, 'pictures', 'gallery', 'a-folder-with-a-rather-long-name-to-push-the-path', 'past-one-hundred-bytes');
  mkdirSync(deep, { recursive: true });
  writeFileSync(join(deep, 'picture-number-one.img'), Buffer.alloc(1500, 7));
  return dir;
}

describe('backup contents', () => {
  it('keeps keys, sign-ins, debug and temporary files out', () => {
    const names = backupFiles(dataDir()).map((f) => f.name);
    expect(names).toContain('store.json');
    expect(names).toContain('healthdb.json');
    expect(names).toContain('receipts/abc.bin');
    expect(names.some((n) => n.startsWith('pictures/gallery/'))).toBe(true);
    for (const n of ['.env', 'token.json', 'credentials.json', 'vertex-key.json', 'store.json.tmp', 'debug/last-speech.wav']) expect(names).not.toContain(n);
  });

  it('drops the saved PDF passwords from store.json', () => {
    const out = JSON.parse(scrubStore(Buffer.from(JSON.stringify({ settings: { pdfSecrets: { passwords: ['x'] }, botName: 'B' } }))).toString());
    expect(out.settings).toEqual({ botName: 'B' });
  });

  it('tar round-trips, long names included', () => {
    const dir = dataDir();
    const files = backupFiles(dir);
    const entries = untar(Buffer.concat([...tarStream(files)]));
    expect(entries.map((e) => e.name)).toEqual(files.map((f) => f.name));
    const long = entries.find((e) => e.name.endsWith('picture-number-one.img'))!;
    expect(long.name.length).toBeGreaterThan(100);
    expect(long.data).toEqual(Buffer.alloc(1500, 7));
    expect(entries.find((e) => e.name === 'receipts/abc.bin')!.data).toEqual(Buffer.from([1, 2, 3, 0, 255]));
  });
});

describe('backup encryption', () => {
  it('opens with the right password and refuses a wrong one', async () => {
    const dir = dataDir();
    const out = join(mkdtempSync(join(tmpdir(), 'sb-out-')), 'b.runabak');
    await writeBackup(backupFiles(dir), CFG.password, out);
    const file = readFileSync(out);
    expect(file.includes(Buffer.from('steps'))).toBe(false); // nothing readable without the password
    const files = readBackup(file, CFG.password);
    const store = JSON.parse(files.find((f) => f.name === 'store.json')!.data.toString());
    expect(store.settings.botName).toBe('Test');
    expect(store.settings.pdfSecrets).toBeUndefined();
    expect(() => readBackup(file, 'wrong password')).toThrow(WrongPassword);
    const tampered = Buffer.from(file);
    tampered[60] ^= 1;
    expect(() => readBackup(tampered, CFG.password)).toThrow(WrongPassword);
    expect(() => readBackup(Buffer.from('not a backup at all, not at all'), CFG.password)).toThrow(/not a Runa backup/);
  });
});

describe('backup schedule', () => {
  const now = new Date('2026-12-13T21:00:00Z');
  it('is due with no backup yet, or when the last good one is about a week old', () => {
    expect(backupDue(undefined, now, 7)).toBe(true);
    expect(backupDue({ at: '', ok: false }, now, 7)).toBe(true);
    expect(backupDue({ at: '', ok: true, lastOk: '2026-12-06T21:00:10Z' }, now, 7)).toBe(true);
    expect(backupDue({ at: '', ok: true, lastOk: '2026-12-10T21:00:00Z' }, now, 7)).toBe(false);
  });

  it('says what is missing before it can run', () => {
    expect(backupProblem({ ...CFG, password: '' }, null)).toMatch(/BACKUP_PASSWORD/);
    expect(backupProblem({ ...CFG, password: 'short' }, null)).toMatch(/too short/);
    expect(backupProblem(CFG, null)).toMatch(/google-auth/);
  });

  it('is in the menu, and the sign-in asks for the files-it-makes permission only', () => {
    expect(MENU.some(([c]) => c === 'backup')).toBe(true);
    expect(GOOGLE_SCOPES).toContain('https://www.googleapis.com/auth/drive.file');
    expect(GOOGLE_SCOPES).not.toContain('https://www.googleapis.com/auth/drive');
  });
});

/** Fake Drive: one folder, resumable uploads in pieces, listing and deleting. */
function fakeDrive(existing: { id: string; name: string; createdTime: string }[]) {
  const dir = mkdtempSync(join(tmpdir(), 'sb-g-'));
  writeFileSync(join(dir, 'credentials.json'), JSON.stringify({ installed: { client_id: 'id', client_secret: 's' } }));
  writeFileSync(join(dir, 'token.json'), JSON.stringify({ access_token: 'at', refresh_token: 'r', expiry_date: Date.now() + 3_600_000, scope: GOOGLE_SCOPES.join(' ') }));
  const calls: string[] = [];
  const uploaded: Buffer[] = [];
  let received = 0;
  let failedOnce = false;
  const fetchFn = (async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    calls.push(`${method} ${url.split('?')[0]}`);
    if (url.startsWith('https://www.googleapis.com/drive/v3/files?') && method === 'GET' && url.includes('mimeType')) return Response.json({ files: [] });
    if (url.startsWith('https://www.googleapis.com/drive/v3/files?') && method === 'POST') return Response.json({ id: 'folder1', webViewLink: 'https://drive/folder1' });
    if (url.startsWith('https://www.googleapis.com/upload/')) {
      expect(JSON.parse(String(init?.body)).parents).toEqual(['folder1']);
      return new Response(null, { status: 200, headers: { location: 'https://upload/session1' } });
    }
    if (url === 'https://upload/session1') {
      if (!failedOnce) {
        failedOnce = true; // a 503 once: the same piece is sent again
        return new Response('busy', { status: 503 });
      }
      const range = new Headers(init?.headers).get('content-range')!;
      const [, from, to, total] = /bytes (\d+)-(\d+)\/(\d+)/.exec(range)!.map(Number);
      expect(from).toBe(received);
      uploaded.push(Buffer.from(init?.body as Uint8Array));
      received = to + 1;
      if (received < total) return new Response(null, { status: 308, headers: { range: `bytes=0-${to}` } });
      return Response.json({ id: 'new', webViewLink: 'https://drive/new', size: String(total) });
    }
    if (url.includes('/drive/v3/files?') && method === 'GET') return Response.json({ files: [{ id: 'new', name: 'x.runabak', createdTime: '2026-12-13' }, ...existing] });
    if (method === 'DELETE') return new Response(null, { status: 204 });
    throw new Error(`unexpected ${method} ${url}`);
  }) as typeof fetch;
  const google = new Google(readClient(join(dir, 'credentials.json')), join(dir, 'token.json'), fetchFn);
  return { google, calls, uploaded };
}

describe('backup upload', () => {
  it('uploads in pieces, survives a busy reply, and keeps only the newest backups', async () => {
    const drive = fakeDrive([
      { id: 'old1', name: 'runa-backup-a.runabak', createdTime: '2026-12-06' },
      { id: 'old2', name: 'runa-backup-b.runabak', createdTime: '2026-11-29' },
      { id: 'old3', name: 'runa-backup-c.runabak', createdTime: '2026-11-22' },
    ]);
    // Small pieces so the test file needs several of them.
    const upload = drive.google.uploadFile.bind(drive.google);
    drive.google.uploadFile = (path, name, folder) => upload(path, name, folder, 64);
    const r = await runBackup({ google: drive.google, dataDir: dataDir(), cfg: CFG, now: new Date('2026-12-13T21:00:00Z') });
    expect(r.error).toBeUndefined();
    expect(r.ok).toBe(true);
    expect(r.name).toBe('runa-backup-2026-12-13-21-00.runabak');
    expect(r.lastOk).toBe('2026-12-13T21:00:00.000Z');
    expect(drive.uploaded.length).toBeGreaterThan(2);
    // keep = 2: the new one and old1 stay; old2 and old3 go.
    expect(drive.calls.filter((c) => c.startsWith('DELETE'))).toEqual([
      'DELETE https://www.googleapis.com/drive/v3/files/old2',
      'DELETE https://www.googleapis.com/drive/v3/files/old3',
    ]);
    // What arrived opens with the password.
    const files = readBackup(Buffer.concat(drive.uploaded), CFG.password);
    expect(files.map((f) => f.name)).toContain('healthdb.json');
  });

  it('reports a failure without throwing, and remembers the last good one', async () => {
    const google = { backupFolder: async () => Promise.reject(new Error('Google API 500: boom')) } as unknown as Google;
    const r = await runBackup({ google, dataDir: dataDir(), cfg: CFG, previous: { at: 'x', ok: true, lastOk: '2026-12-01T00:00:00Z' } });
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/boom/);
    expect(r.lastOk).toBe('2026-12-01T00:00:00Z');
  });
});
