// SQLite storage for the project board. One file, WAL mode, outside the repo so a checkout or
// reinstall can never wipe it. Every write goes through here; nothing is kept only in memory.
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, dirname } from 'node:path';
import { randomBytes } from 'node:crypto';

export const DATA_DIR = process.env.CPW_DATA_DIR || join(homedir(), 'Library', 'Application Support', 'CPWork');
export const DB_PATH = process.env.CPW_DB || join(DATA_DIR, 'work.db');
export const FILES_DIR = join(DATA_DIR, 'files');
export const BACKUP_DIR = join(DATA_DIR, 'backups');

mkdirSync(dirname(DB_PATH), { recursive: true });
mkdirSync(FILES_DIR, { recursive: true });
mkdirSync(BACKUP_DIR, { recursive: true });

export const db = new DatabaseSync(DB_PATH);
db.exec(`PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA synchronous = NORMAL;`);

const MIGRATIONS: string[] = [
  `CREATE TABLE people (
     email TEXT PRIMARY KEY,
     name TEXT,
     joined_at TEXT NOT NULL
   );
   CREATE TABLE categories (
     name TEXT PRIMARY KEY,
     color TEXT,
     sort INTEGER NOT NULL DEFAULT 0
   );
   CREATE TABLE projects (
     id TEXT PRIMARY KEY,
     name TEXT NOT NULL,
     description TEXT NOT NULL DEFAULT '',
     category TEXT NOT NULL DEFAULT '',
     owner_email TEXT NOT NULL,
     co_owner_email TEXT,
     due TEXT,
     status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','done')),
     created_by TEXT,
     created_at TEXT NOT NULL,
     completed_at TEXT,
     private INTEGER NOT NULL DEFAULT 0,
     links TEXT NOT NULL DEFAULT '[]',
     updated_at TEXT NOT NULL,
     deleted_at TEXT
   );
   CREATE TABLE tasks (
     id TEXT PRIMARY KEY,
     project_id TEXT NOT NULL REFERENCES projects(id),
     title TEXT NOT NULL,
     assignee_email TEXT,
     due TEXT,
     done INTEGER NOT NULL DEFAULT 0,
     done_at TEXT,
     done_by TEXT,
     created_by TEXT,
     created_at TEXT NOT NULL,
     parent_id TEXT,
     co_assignees TEXT NOT NULL DEFAULT '[]',
     also_in TEXT NOT NULL DEFAULT '[]',
     links TEXT NOT NULL DEFAULT '[]',
     notes TEXT NOT NULL DEFAULT '',
     updated_at TEXT NOT NULL,
     deleted_at TEXT
   );
   CREATE INDEX tasks_project ON tasks(project_id);
   CREATE INDEX tasks_assignee ON tasks(assignee_email);
   CREATE TABLE prefs (
     email TEXT PRIMARY KEY,
     daily INTEGER NOT NULL DEFAULT 0,
     weekly INTEGER NOT NULL DEFAULT 0,
     weekly_day TEXT NOT NULL DEFAULT 'Monday',
     due_reminder INTEGER NOT NULL DEFAULT 0,
     due_lead_days INTEGER NOT NULL DEFAULT 1,
     on_assign INTEGER NOT NULL DEFAULT 0,
     updated_at TEXT NOT NULL
   );
   CREATE TABLE files (
     id TEXT PRIMARY KEY,
     name TEXT NOT NULL,
     mime TEXT NOT NULL,
     size INTEGER NOT NULL,
     uploaded_by TEXT NOT NULL,
     created_at TEXT NOT NULL
   );
   CREATE TABLE sessions (
     token_hash TEXT PRIMARY KEY,
     email TEXT NOT NULL,
     created_at TEXT NOT NULL,
     expires_at TEXT NOT NULL,
     user_agent TEXT
   );
   CREATE TABLE api_tokens (
     id TEXT PRIMARY KEY,
     email TEXT NOT NULL,
     label TEXT NOT NULL,
     token_hash TEXT NOT NULL UNIQUE,
     created_at TEXT NOT NULL,
     last_used_at TEXT,
     revoked_at TEXT
   );
   CREATE TABLE activity (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     at TEXT NOT NULL,
     actor TEXT NOT NULL,
     via TEXT NOT NULL,
     action TEXT NOT NULL,
     kind TEXT NOT NULL,
     ref_id TEXT,
     detail TEXT
   );
   CREATE INDEX activity_ref ON activity(ref_id);
   CREATE TABLE mail_log (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     at TEXT NOT NULL,
     email TEXT NOT NULL,
     kind TEXT NOT NULL,
     day TEXT NOT NULL,
     subject TEXT NOT NULL,
     sent INTEGER NOT NULL
   );
   CREATE UNIQUE INDEX mail_once ON mail_log(email, kind, day);`,
];

db.exec(`CREATE TABLE IF NOT EXISTS schema_version (v INTEGER NOT NULL)`);
{
  const row = db.prepare('SELECT v FROM schema_version').get() as { v: number } | undefined;
  let v = row?.v ?? 0;
  if (!row) db.prepare('INSERT INTO schema_version (v) VALUES (0)').run();
  for (; v < MIGRATIONS.length; v++) {
    db.exec('BEGIN');
    try {
      db.exec(MIGRATIONS[v]);
      db.prepare('UPDATE schema_version SET v = ?').run(v + 1);
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }
}

export const nowIso = () => new Date().toISOString();
export const newId = (prefix: string) => prefix + randomBytes(5).toString('hex');

export function tx<T>(fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

export function logActivity(actor: string, via: string, action: string, kind: string, refId: string | null, detail?: unknown) {
  db.prepare('INSERT INTO activity (at, actor, via, action, kind, ref_id, detail) VALUES (?,?,?,?,?,?,?)')
    .run(nowIso(), actor, via, action, kind, refId, detail === undefined ? null : JSON.stringify(detail));
}

export const DEFAULT_CATEGORIES: [string, string][] = [
  ['Operations', '#9aa8bd'],
  ['People', '#8f9cf5'],
  ['Marketing', '#f08fb6'],
  ['Revenue', '#4fc38a'],
  ['Sales', '#e5b84b'],
  ['Software', '#a78bfa'],
  ['Editorial', '#5fb8e0'],
  ['Distribution & Circulation', '#d9925a'],
  ['Events', '#e07a8f'],
];
{
  const ins = db.prepare('INSERT OR IGNORE INTO categories (name, color, sort) VALUES (?,?,?)');
  DEFAULT_CATEGORIES.forEach(([n, c], i) => ins.run(n, c, i));
}
