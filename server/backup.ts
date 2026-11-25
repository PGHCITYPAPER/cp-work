// Daily snapshot of the database (VACUUM INTO gives a consistent copy while the app runs) plus a
// mirror of uploaded files. Keeps 30 daily snapshots.
import { readdirSync, rmSync, existsSync, mkdirSync, copyFileSync } from 'node:fs';
import { join } from 'node:path';
import { db, BACKUP_DIR, FILES_DIR } from './db.ts';
import { todayInNY } from './board.ts';

const KEEP = 30;

export function runBackup(force = false): string | null {
  const day = todayInNY();
  const target = join(BACKUP_DIR, `work-${day}.db`);
  if (existsSync(target) && !force) return null;
  if (existsSync(target)) rmSync(target);
  db.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`);

  const filesMirror = join(BACKUP_DIR, 'files');
  mkdirSync(filesMirror, { recursive: true });
  for (const f of readdirSync(FILES_DIR)) {
    if (!existsSync(join(filesMirror, f))) copyFileSync(join(FILES_DIR, f), join(filesMirror, f));
  }

  const snaps = readdirSync(BACKUP_DIR).filter((f) => /^work-\d{4}-\d{2}-\d{2}\.db$/.test(f)).sort();
  for (const old of snaps.slice(0, Math.max(0, snaps.length - KEEP))) rmSync(join(BACKUP_DIR, old));
  return target;
}
