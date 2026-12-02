// The slips, receipts and statements the user sends, kept on the NAS (data/receipts/) next to the transactions read
// from them, so the user (and the bot) can look at one again. Only files that something was logged from are kept, and
// a file goes when the last transaction read from it is deleted. The id is a hash of the file, so the same slip sent
// twice is kept once.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export interface KeptFile {
  mediaType: string;
  data: Buffer;
  name?: string;
}

interface Meta {
  chatKey: string;
  mediaType: string;
  name?: string;
  at: string;
}

const ID = /^[a-f0-9]{20}$/;

export class Receipts {
  private readonly mem = new Map<string, Meta & { data: Buffer }>();

  /** `dir` null keeps the files in memory (tests). */
  constructor(private readonly dir: string | null) {}

  /** Keeps a file for a chat; returns its id. Keeping the same file again changes nothing. */
  add(chatKey: string, f: KeptFile, now = new Date()): string {
    const id = createHash('sha256').update(chatKey).update(f.data).digest('hex').slice(0, 20);
    const meta: Meta = { chatKey, mediaType: f.mediaType, ...(f.name ? { name: f.name.slice(0, 120) } : {}), at: now.toISOString() };
    if (!this.dir) {
      if (!this.mem.has(id)) this.mem.set(id, { ...meta, data: f.data });
      return id;
    }
    if (existsSync(join(this.dir, `${id}.json`))) return id;
    mkdirSync(this.dir, { recursive: true });
    writeFileSync(join(this.dir, `${id}.bin`), f.data);
    writeFileSync(join(this.dir, `${id}.json`), JSON.stringify(meta));
    return id;
  }

  /** A kept file, only for the chat that sent it. */
  get(chatKey: string, id: string): KeptFile | null {
    if (!ID.test(id)) return null;
    if (!this.dir) {
      const m = this.mem.get(id);
      return m && m.chatKey === chatKey ? { mediaType: m.mediaType, data: m.data, name: m.name } : null;
    }
    try {
      const meta = JSON.parse(readFileSync(join(this.dir, `${id}.json`), 'utf8')) as Meta;
      if (meta.chatKey !== chatKey) return null;
      return { mediaType: meta.mediaType, data: readFileSync(join(this.dir, `${id}.bin`)), name: meta.name };
    } catch {
      return null;
    }
  }

  remove(id: string) {
    if (!ID.test(id)) return;
    if (!this.dir) {
      this.mem.delete(id);
      return;
    }
    rmSync(join(this.dir, `${id}.bin`), { force: true });
    rmSync(join(this.dir, `${id}.json`), { force: true });
  }
}
