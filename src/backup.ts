import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';
import { createWriteStream, existsSync, lstatSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGzip, gunzipSync } from 'node:zlib';
import type { Google } from './google';
import { t } from './i18n';

/**
 * Encrypted backups of the data folder to Google Drive.
 *
 * What goes in: everything in the data folder (store.json, healthdb.json, receipts, pictures, backups/...),
 * as a .tar.gz, encrypted with AES-256-GCM under a key made from BACKUP_PASSWORD (scrypt).
 * What stays out: the keys and sign-ins (.env, credentials.json, token.json, vertex-key.json),
 * the saved PDF passwords (settings.pdfSecrets in store.json), and debug/ and temporary files.
 * Restore with `npm run restore-backup -- <file>`.
 */

export const BACKUP_FOLDER = 'Runa backups';
const MAGIC = Buffer.from('RUNABAK1');
const SALT = 16;
const IV = 12;
const TAG = 16;
/** scrypt cost: about 0.1 s and 32 MB, so guessing passwords is slow. */
const SCRYPT = { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

/** Never leave the NAS: keys, sign-ins, and the bot's own scratch. */
const SECRET_FILES = new Set(['.env', 'credentials.json', 'token.json', 'vertex-key.json']);
const SKIP_DIRS = new Set(['debug']);

export interface BackupStatus {
  /** ISO time of the attempt. */
  at: string;
  ok: boolean;
  name?: string;
  bytes?: number;
  files?: number;
  link?: string;
  error?: string;
  /** ISO time of the last attempt that worked (kept across failures). */
  lastOk?: string;
}

export interface BackupConfig {
  password: string;
  /** "HH:MM" local time to check whether a backup is due; "" turns the schedule off. */
  time: string;
  /** A new backup when the last good one is at least this many days old. */
  everyDays: number;
  /** Backups kept in Drive; older ones are deleted. */
  keep: number;
}

export const MIN_PASSWORD = 10;

/** Why backups can't run yet, or null when they can. */
export function backupProblem(cfg: BackupConfig, google: Google | null): string | null {
  if (!cfg.password)
    return t(
      'Backups are off: set BACKUP_PASSWORD (a long password only you know) in the NAS settings, then restart.',
      'ยังไม่ได้เปิดการสำรองข้อมูล: ตั้ง BACKUP_PASSWORD (รหัสผ่านยาวๆ ที่มีแค่คุณรู้) ในการตั้งค่าบน NAS แล้วรีสตาร์ต',
    );
  if (cfg.password.length < MIN_PASSWORD)
    return t(
      `Backups are off: BACKUP_PASSWORD is too short (at least ${MIN_PASSWORD} characters).`,
      `ยังไม่ได้เปิดการสำรองข้อมูล: BACKUP_PASSWORD สั้นเกินไป (อย่างน้อย ${MIN_PASSWORD} ตัวอักษร)`,
    );
  if (!google) return t('Backups need Google: run `npm run google-auth`.', 'การสำรองข้อมูลต้องเชื่อมต่อ Google: รัน `npm run google-auth`');
  if (!google.has('backup'))
    return t(
      'Backups need one more Google permission (only for files I create): run `npm run google-auth` again and allow everything.',
      'การสำรองข้อมูลต้องการสิทธิ์ Google เพิ่มอีกหนึ่งอย่าง (เฉพาะไฟล์ที่ฉันสร้างเอง): รัน `npm run google-auth` อีกครั้งแล้วอนุญาตทั้งหมด',
    );
  return null;
}

// --- which files ---

export interface BackupFile {
  /** Path inside the archive, with forward slashes. */
  name: string;
  path: string;
}

export function backupFiles(dataDir: string): BackupFile[] {
  const out: BackupFile[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir).sort()) {
      const path = join(dir, entry);
      const st = lstatSync(path);
      const name = relative(dataDir, path).split(sep).join('/');
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) {
        if (!SKIP_DIRS.has(name)) walk(path);
        continue;
      }
      if (!st.isFile()) continue;
      if (SECRET_FILES.has(entry) || /\.(tmp|pem|p12)$/i.test(entry) || /-key\.json$/i.test(entry)) continue;
      out.push({ name, path });
    }
  };
  if (existsSync(dataDir)) walk(dataDir);
  return out;
}

/** store.json without the saved PDF passwords, which never leave the NAS. */
export function scrubStore(raw: Buffer): Buffer {
  try {
    const data = JSON.parse(raw.toString('utf8'));
    if (data?.settings?.pdfSecrets) delete data.settings.pdfSecrets;
    return Buffer.from(JSON.stringify(data, null, 1));
  } catch {
    // A store.json that doesn't parse can't be scrubbed, so it isn't backed up either.
    return Buffer.from('{}');
  }
}

function fileData(f: BackupFile): Buffer {
  const data = readFileSync(f.path);
  return f.name === 'store.json' ? scrubStore(data) : data;
}

// --- tar (ustar, with GNU long names) ---

function octal(n: number, width: number): string {
  return n.toString(8).padStart(width - 1, '0') + '\0';
}

function tarHeader(name: string, size: number, mtime: number, type = '0'): Buffer {
  const h = Buffer.alloc(512);
  h.write(name.slice(0, 100), 0, 'utf8');
  h.write(octal(0o644, 8), 100);
  h.write(octal(0, 8), 108);
  h.write(octal(0, 8), 116);
  h.write(octal(size, 12), 124);
  h.write(octal(Math.floor(mtime / 1000), 12), 136);
  h.write('        ', 148); // checksum counts as spaces while summing
  h.write(type, 156);
  h.write('ustar\0', 257);
  h.write('00', 263);
  let sum = 0;
  for (const b of h) sum += b;
  h.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148);
  return h;
}

const pad = (n: number) => Buffer.alloc((512 - (n % 512)) % 512);

function* tarEntry(name: string, data: Buffer, mtime: number): Generator<Buffer> {
  const nameBytes = Buffer.from(name, 'utf8');
  if (nameBytes.length > 100) {
    // GNU long name: a pseudo-entry holding the full name, then the file under a cut name.
    const long = Buffer.concat([nameBytes, Buffer.from([0])]);
    yield tarHeader('././@LongLink', long.length, 0, 'L');
    yield long;
    yield pad(long.length);
  }
  yield tarHeader(nameBytes.subarray(0, 100).toString('utf8'), data.length, mtime);
  yield data;
  yield pad(data.length);
}

export function* tarStream(files: BackupFile[]): Generator<Buffer> {
  for (const f of files) {
    let data: Buffer;
    let mtime: number;
    try {
      data = fileData(f);
      mtime = statSync(f.path).mtimeMs;
    } catch {
      continue; // deleted while we were busy
    }
    yield* tarEntry(f.name, data, mtime);
  }
  yield Buffer.alloc(1024);
}

export function untar(buf: Buffer): { name: string; data: Buffer }[] {
  const out: { name: string; data: Buffer }[] = [];
  let off = 0;
  let longName: string | null = null;
  while (off + 512 <= buf.length) {
    const h = buf.subarray(off, off + 512);
    if (h.every((b) => b === 0)) break;
    const str = (a: number, b: number) => h.subarray(a, b).toString('utf8').replace(/\0.*$/s, '');
    const size = parseInt(str(124, 136).trim() || '0', 8);
    const type = str(156, 157) || '0';
    const data = buf.subarray(off + 512, off + 512 + size);
    off += 512 + size + ((512 - (size % 512)) % 512);
    if (type === 'L') {
      longName = data.toString('utf8').replace(/\0.*$/s, '');
      continue;
    }
    const name = longName ?? str(0, 100);
    longName = null;
    if (type === '0') out.push({ name, data: Buffer.from(data) });
  }
  return out;
}

// --- encryption: MAGIC | salt | iv | AES-256-GCM(gzip(tar)) | tag ---

const keyFor = (password: string, salt: Buffer) => scryptSync(password, salt, 32, SCRYPT);

/** Writes the encrypted archive of `files` to `out`; returns its size in bytes. */
export async function writeBackup(files: BackupFile[], password: string, out: string): Promise<number> {
  const salt = randomBytes(SALT);
  const iv = randomBytes(IV);
  const cipher = createCipheriv('aes-256-gcm', keyFor(password, salt), iv);
  writeFileSync(out, Buffer.concat([MAGIC, salt, iv]));
  await pipeline(Readable.from(tarStream(files)), createGzip({ level: 6 }), cipher, createWriteStream(out, { flags: 'a' }));
  writeFileSync(out, cipher.getAuthTag(), { flag: 'a' });
  return statSync(out).size;
}

export class WrongPassword extends Error {}

/** Opens a backup: the files inside, or WrongPassword when the password (or the file) is wrong. */
export function readBackup(file: Buffer, password: string): { name: string; data: Buffer }[] {
  if (file.length < MAGIC.length + SALT + IV + TAG || !file.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error('This is not a Runa backup file.');
  let off = MAGIC.length;
  const salt = file.subarray(off, (off += SALT));
  const iv = file.subarray(off, (off += IV));
  const body = file.subarray(off, file.length - TAG);
  const decipher = createDecipheriv('aes-256-gcm', keyFor(password, salt), iv);
  decipher.setAuthTag(file.subarray(file.length - TAG));
  let gz: Buffer;
  try {
    gz = Buffer.concat([decipher.update(body), decipher.final()]);
  } catch {
    throw new WrongPassword('Wrong password, or the file is damaged.');
  }
  return untar(gunzipSync(gz));
}

// --- running one ---

export const backupName = (now: Date) => `runa-backup-${now.toISOString().slice(0, 16).replace(/[:T]/g, '-')}.runabak`;

/** True when the last good backup is at least `everyDays` old (or there is none). */
export function backupDue(status: BackupStatus | undefined, now: Date, everyDays: number): boolean {
  const last = status?.lastOk ? Date.parse(status.lastOk) : NaN;
  if (Number.isNaN(last)) return true;
  // A little slack, so a weekly backup at 04:00 isn't pushed to the next day by a few seconds.
  return now.getTime() - last >= everyDays * 86_400_000 - 3 * 3_600_000;
}

let running = false;

/** Makes one backup and uploads it, then trims old ones. Never throws: the result says what happened. */
export async function runBackup(opts: { google: Google; dataDir: string; cfg: BackupConfig; previous?: BackupStatus; now?: Date }): Promise<BackupStatus> {
  const now = opts.now ?? new Date();
  const base: BackupStatus = { at: now.toISOString(), ok: false, ...(opts.previous?.lastOk ? { lastOk: opts.previous.lastOk } : {}) };
  if (running) return { ...base, error: t('A backup is already running.', 'กำลังสำรองข้อมูลอยู่แล้ว') };
  running = true;
  const work = mkdtempSync(join(tmpdir(), 'sb-backup-'));
  try {
    const files = backupFiles(opts.dataDir);
    const name = backupName(now);
    const out = join(work, name);
    await writeBackup(files, opts.cfg.password, out);
    const folder = await opts.google.backupFolder(BACKUP_FOLDER);
    const up = await opts.google.uploadFile(out, name, folder.id);
    // Keep the newest `keep` backups. Only our own files are visible here (drive.file).
    const old = (await opts.google.folderFiles(folder.id)).filter((f) => f.name.endsWith('.runabak')).slice(Math.max(1, opts.cfg.keep));
    for (const f of old) await opts.google.deleteFile(f.id).catch(() => undefined);
    return { at: now.toISOString(), ok: true, name, bytes: up.size, files: files.length, link: folder.link, lastOk: now.toISOString() };
  } catch (e) {
    return { ...base, error: (e as Error).message.slice(0, 300) };
  } finally {
    running = false;
    rmSync(work, { recursive: true, force: true });
  }
}

const mb = (bytes = 0) => (bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);

export function backupStatusText(status: BackupStatus | undefined, cfg: BackupConfig, problem: string | null, timeZone: string): string {
  const when = (iso: string) => new Date(iso).toLocaleString('en-GB', { timeZone, dateStyle: 'medium', timeStyle: 'short' });
  const lines: string[] = [];
  if (problem) lines.push(`☁️ ${problem}`);
  else
    lines.push(
      t(
        `☁️ Encrypted backup to Google Drive ("${BACKUP_FOLDER}") every ${cfg.everyDays} days${cfg.time ? ` around ${cfg.time}` : ''}, keeping the last ${cfg.keep}.`,
        `☁️ สำรองข้อมูลแบบเข้ารหัสไปที่ Google Drive ("${BACKUP_FOLDER}") ทุก ${cfg.everyDays} วัน${cfg.time ? ` ราว ${cfg.time}` : ''} เก็บ ${cfg.keep} ชุดล่าสุด`,
      ),
    );
  if (status?.ok) lines.push(t(`Last backup: ${when(status.at)}, ${status.files} files, ${mb(status.bytes)}.`, `สำรองล่าสุด: ${when(status.at)} ${status.files} ไฟล์ ${mb(status.bytes)}`));
  else if (status) {
    lines.push(t(`Last try ${when(status.at)} failed: ${status.error}`, `ครั้งล่าสุด ${when(status.at)} ไม่สำเร็จ: ${status.error}`));
    if (status.lastOk) lines.push(t(`Last good backup: ${when(status.lastOk)}.`, `สำรองสำเร็จครั้งล่าสุด: ${when(status.lastOk)}`));
  }
  return lines.join('\n');
}

export function backupDoneText(r: BackupStatus): string {
  if (r.ok)
    return t(
      `☁️ Backup saved to Google Drive: ${r.name} (${r.files} files, ${mb(r.bytes)}, encrypted).${r.link ? `\n${r.link}` : ''}`,
      `☁️ สำรองข้อมูลไปที่ Google Drive แล้ว: ${r.name} (${r.files} ไฟล์ ${mb(r.bytes)} เข้ารหัสแล้ว)${r.link ? `\n${r.link}` : ''}`,
    );
  return t(`⚠️ Backup to Google Drive failed: ${r.error}`, `⚠️ สำรองข้อมูลไปที่ Google Drive ไม่สำเร็จ: ${r.error}`);
}
