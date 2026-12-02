// Opening password-protected PDFs (most Thai bank and card e-statements). The password is usually the owner's birth
// date, written differently by each bank: day-month-year or month-day-year, Christian or Buddhist year, 4 or 2 digits.
// The bot tries each way (plus passwords the owner saved) with qpdf on the NAS, never sending a password to the AI,
// and remembers which way opened each bank's files, so it tries that first next time.
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { t } from './i18n';
import type { Store } from './store';

export interface PdfSecrets {
  /** YYYY-MM-DD (Christian era). */
  birthDate?: string;
  passwords?: { label: string; value: string }[];
  /** Which way opened a sender's files: file-name key → candidate id. */
  formats?: Record<string, string>;
}

let qpdfChecked: boolean | null = null;

/** True when the qpdf program is installed (it is in the Docker image). */
export function hasQpdf(): boolean {
  if (qpdfChecked === null) qpdfChecked = spawnSync('qpdf', ['--version'], { stdio: 'ignore' }).status === 0;
  return qpdfChecked;
}

/** The PDF without its password, or null when the password is wrong. The password goes through a file, not argv. */
export function qpdfDecrypt(pdf: Buffer, password: string): Promise<Buffer | null> {
  const dir = mkdtempSync(join(tmpdir(), 'sb-pdf-'));
  writeFileSync(join(dir, 'in.pdf'), pdf);
  writeFileSync(join(dir, 'pw'), password, { mode: 0o600 });
  return new Promise<Buffer | null>((resolve, reject) => {
    const p = spawn('qpdf', [`--password-file=${join(dir, 'pw')}`, '--decrypt', join(dir, 'in.pdf'), join(dir, 'out.pdf')], { stdio: 'ignore' });
    p.on('error', reject);
    p.on('close', (code) => {
      try {
        // 0 = done, 3 = done with warnings; 2 = an error (a wrong password among them).
        resolve(code === 0 || code === 3 ? readFileSync(join(dir, 'out.pdf')) : null);
      } catch {
        resolve(null);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  });
}

export type Decrypt = (pdf: Buffer, password: string) => Promise<Buffer | null>;

interface Candidate {
  id: string;
  label: string;
  value: string;
}

/** Every password to try: the saved ones, then the birth date written each common way. */
export function candidates(s: PdfSecrets): Candidate[] {
  const out: Candidate[] = (s.passwords ?? []).map((p) => ({ id: `saved:${p.label}`, label: t(`your saved password "${p.label}"`, `รหัสผ่านที่บันทึกไว้ "${p.label}"`), value: p.value }));
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s.birthDate ?? '');
  if (m) {
    const [, y, mo, d] = m;
    const be = String(Number(y) + 543);
    const ways: [string, string, string, string][] = [
      ['dmy', `${d}${mo}${y}`, 'day-month-year', 'วัน-เดือน-ปี'],
      ['dmy-be', `${d}${mo}${be}`, 'day-month-year (Buddhist year)', 'วัน-เดือน-ปี พ.ศ.'],
      ['mdy', `${mo}${d}${y}`, 'month-day-year', 'เดือน-วัน-ปี'],
      ['mdy-be', `${mo}${d}${be}`, 'month-day-year (Buddhist year)', 'เดือน-วัน-ปี พ.ศ.'],
      ['ymd', `${y}${mo}${d}`, 'year-month-day', 'ปี-เดือน-วัน'],
      ['ymd-be', `${be}${mo}${d}`, 'year-month-day (Buddhist year)', 'ปี-เดือน-วัน พ.ศ.'],
      ['dmy2', `${d}${mo}${y.slice(2)}`, 'day-month-year, 2-digit year', 'วัน-เดือน-ปี ปี 2 หลัก'],
      ['dmy2-be', `${d}${mo}${be.slice(2)}`, 'day-month-year, 2-digit Buddhist year', 'วัน-เดือน-ปี พ.ศ. 2 หลัก'],
      ['mdy2', `${mo}${d}${y.slice(2)}`, 'month-day-year, 2-digit year', 'เดือน-วัน-ปี ปี 2 หลัก'],
      ['ddmm', `${d}${mo}`, 'day and month', 'วันและเดือน'],
    ];
    for (const [id, value, en, th] of ways) out.push({ id: `birth:${id}`, label: t(`your birth date, ${en}`, `วันเกิด แบบ${th}`), value });
  }
  return out;
}

/** Which bank a file is from, by its name: the letters before the first digit or separator ("KTC_eStatement_…" → "ktc"). */
export function senderKey(fileName: string): string {
  return (
    fileName
      .toLowerCase()
      .replace(/\.pdf$/, '')
      .match(/[a-z฀-๿]{2,}/)?.[0] ?? 'pdf'
  );
}

/** Tries each password, the one that opened this bank's files before first; remembers the one that works. */
export async function unlockPdf(store: Store, name: string, pdf: Buffer, decrypt: Decrypt = qpdfDecrypt): Promise<{ data: Buffer; label: string } | null> {
  const secrets = store.settings().pdfSecrets ?? {};
  const key = senderKey(name);
  const known = secrets.formats?.[key];
  const all = candidates(secrets).sort((a, b) => Number(b.id === known) - Number(a.id === known));
  for (const c of all) {
    const data = await decrypt(pdf, c.value);
    if (!data) continue;
    if (known !== c.id) store.updateSettings({ pdfSecrets: { ...secrets, formats: { ...secrets.formats, [key]: c.id } } });
    return { data, label: c.label };
  }
  return null;
}

/** The last locked PDF no password opened, per chat, so saving the right password can open it at once. */
const waiting = new Map<string, { name: string; data: Buffer; ask: string; at: number }>();
const WAIT_MS = 30 * 60_000;

export function keepLocked(chatKey: string, name: string, data: Buffer, ask: string, now = Date.now()) {
  waiting.set(chatKey, { name, data, ask, at: now });
}

export function takeLocked(chatKey: string, now = Date.now()): { name: string; data: Buffer; ask: string } | null {
  const w = waiting.get(chatKey);
  if (!w || now - w.at > WAIT_MS) return null;
  return w;
}

export function forgetLocked(chatKey: string) {
  waiting.delete(chatKey);
}

/** What the user is told when no saved password opens a PDF. */
export function stillLocked(name: string, where: 'chat' | 'app'): string {
  if (!hasQpdf()) {
    return t(
      `${name} is protected with a password, so I can't open it. Send me screenshots of its pages instead, or save a copy without the password (open it on your phone, then Print → Save as PDF) and send that.`,
      `ไฟล์ ${name} ล็อกด้วยรหัสผ่าน เลยเปิดไม่ได้ ส่งภาพหน้าจอของแต่ละหน้ามาแทนได้ หรือบันทึกสำเนาที่ไม่มีรหัสผ่าน (เปิดไฟล์ในมือถือ แล้วสั่งพิมพ์ → บันทึกเป็น PDF) แล้วส่งมา`,
    );
  }
  return where === 'chat'
    ? t(
        `🔒 ${name} is protected with a password and none I know opens it. Send /pdfpass birthday YYYY-MM-DD (most bank statements use your birth date; I try every way of writing it) or /pdfpass add <password> <bank>, and I'll open it right away. The password stays on your NAS and never goes to the AI.`,
        `🔒 ไฟล์ ${name} ล็อกด้วยรหัสผ่าน และไม่มีรหัสที่รู้จักเปิดได้ ส่ง /pdfpass birthday YYYY-MM-DD (ใบแจ้งยอดธนาคารส่วนใหญ่ใช้วันเกิด ฉันจะลองทุกรูปแบบ) หรือ /pdfpass add <รหัส> <ธนาคาร> แล้วฉันจะเปิดให้ทันที รหัสผ่านเก็บไว้ใน NAS เท่านั้น ไม่ส่งให้ AI`,
      )
    : t(
        `${name} is protected with a password and none I know opens it. Add your birth date or the password in Settings → PDF passwords, then send it again.`,
        `ไฟล์ ${name} ล็อกด้วยรหัสผ่าน และไม่มีรหัสที่รู้จักเปิดได้ ใส่วันเกิดหรือรหัสผ่านที่ ตั้งค่า → รหัสผ่าน PDF แล้วส่งใหม่อีกครั้ง`,
      );
}

/** A saved password shown without giving it away: its length and last character. */
export const maskPassword = (v: string) => `${'•'.repeat(Math.max(0, Math.min(8, v.length - 1)))}${v.slice(-1)}`;

/** Birth dates the user may type: YYYY-MM-DD, Christian or Buddhist year. */
export function parseBirthDate(s: string): string | null {
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s.trim());
  if (!m) return null;
  let y = Number(m[1]);
  if (y > 2400) y -= 543;
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const date = new Date(Date.UTC(y, mo - 1, d));
  if (y < 1900 || date.getUTCMonth() !== mo - 1 || date.getUTCDate() !== d || date.getTime() > Date.now()) return null;
  return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/** The learned bank → format list, for /pdfpass and the app. */
export function learnedFormats(s: PdfSecrets): { sender: string; label: string }[] {
  const labels = new Map(candidates(s).map((c) => [c.id, c.label]));
  return Object.entries(s.formats ?? {})
    .filter(([, id]) => labels.has(id))
    .map(([sender, id]) => ({ sender, label: labels.get(id)! }));
}
