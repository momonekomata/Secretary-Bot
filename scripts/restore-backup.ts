// Opens an encrypted backup made by /backup: `npm run restore-backup -- <file.runabak> [folder]`.
// Download the file from Google Drive ("Runa backups"), then run this anywhere with Node (a laptop or the NAS).
// It asks for BACKUP_PASSWORD (or reads it from the environment) and writes the files into [folder]
// (./restored by default). Copy them into the bot's data folder while the bot is stopped.
// Keys and sign-ins (.env, credentials.json, token.json, vertex-key.json) and saved PDF passwords
// are never in a backup: keep or recreate those yourself.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve, sep } from 'node:path';
import { createInterface } from 'node:readline';
import { readBackup, WrongPassword } from '../src/backup';

const [file, outArg] = process.argv.slice(2);
if (!file || !existsSync(file)) {
  console.error('Usage: npm run restore-backup -- <runa-backup-....runabak> [output folder]');
  process.exit(1);
}
const out = resolve(outArg ?? 'restored');

async function password(): Promise<string> {
  if (process.env.BACKUP_PASSWORD) return process.env.BACKUP_PASSWORD;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await new Promise<string>((r) => rl.question('Backup password: ', r));
  rl.close();
  return answer;
}

try {
  const files = readBackup(readFileSync(file), await password());
  for (const f of files) {
    const path = resolve(out, f.name);
    if (!path.startsWith(out + sep)) continue; // never write outside the output folder
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, f.data);
  }
  console.log(`\n✅ ${files.length} files written to ${out}`);
  console.log(`Stop the bot, copy them into its data folder (keep your .env, credentials.json and token.json), then start it again.`);
  console.log(`Saved PDF passwords are not in backups: add them again with /pdfpass.\n`);
} catch (e) {
  console.error(`\n❌ ${e instanceof WrongPassword ? 'Wrong password, or the file is damaged.' : (e as Error).message}\n`);
  process.exit(1);
}
