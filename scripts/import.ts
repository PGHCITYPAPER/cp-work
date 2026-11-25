// Load the old board's Sheet export (JSON per tab, from fetch_sheet.py) into the database.
//   tsx scripts/import.ts <dir>            dry run
//   tsx scripts/import.ts <dir> --apply    replace projects + tasks, upsert people + prefs
// Refuses --apply once anyone has changed the board through the new app, unless --force,
// because the replace would throw those changes away.
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { db, tx, nowIso, logActivity } from '../server/db.ts';

const [dir, ...flags] = process.argv.slice(2);
if (!dir || !existsSync(dir)) { console.error('usage: import.ts <dir-with-Projects.json…> [--apply] [--force]'); process.exit(2); }
const apply = flags.includes('--apply');
const force = flags.includes('--force');
const load = (n: string): any[] => (existsSync(join(dir, `${n}.json`)) ? JSON.parse(readFileSync(join(dir, `${n}.json`), 'utf8')) : []);

const warnings: string[] = [];
const str = (v: unknown) => (v === null || v === undefined ? '' : String(v).trim());
const email = (v: unknown) => str(v).toLowerCase() || null;
const bool = (v: unknown) => v === true || /^(true|yes|1|x)$/i.test(str(v));
function date(v: unknown, where: string): string | null {
  const s = str(v);
  if (!s) return null;
  if (typeof v === 'number') return new Date(Date.UTC(1899, 11, 30) + v * 864e5).toISOString().slice(0, 10);
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (m) return `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`;
  const d = new Date(s);
  if (!isNaN(+d)) return d.toISOString().slice(0, 10);
  warnings.push(`${where}: could not read date "${s}"`);
  return null;
}
function stamp(v: unknown): string | null {
  const s = str(v);
  if (!s) return null;
  const d = new Date(s);
  return isNaN(+d) ? s : d.toISOString();
}
function list(v: unknown): string[] {
  if (Array.isArray(v)) return v.map(str).filter(Boolean);
  const s = str(v);
  if (!s) return [];
  if (s.startsWith('[')) { try { return (JSON.parse(s) as unknown[]).map(str).filter(Boolean); } catch {} }
  return s.split(/[,;\s]+/).map((x) => x.trim()).filter(Boolean);
}
function links(v: unknown, where: string) {
  let arr: any[] = [];
  if (Array.isArray(v)) arr = v;
  else if (str(v)) { try { arr = JSON.parse(str(v)); } catch { warnings.push(`${where}: links not JSON: ${str(v).slice(0, 80)}`); } }
  return arr.map((l) => (typeof l === 'string' ? { url: l } : l)).filter((l) => /^https?:\/\//i.test(str(l?.url ?? l?.href)))
    .map((l) => {
      const out: any = { type: 'link', url: str(l.url ?? l.href) };
      const label = str(l.label ?? l.title ?? l.name);
      if (label) out.label = label;
      return out;
    });
}

const people = load('People'), prefs = load('Prefs'), projects = load('Projects'), tasks = load('Tasks');
const projIds = new Set(projects.map((p) => str(p.id)));
const taskIds = new Set(tasks.map((t) => str(t.id)));
const P = projects.filter((p) => str(p.id) && str(p.name)).map((p) => ({
  id: str(p.id), name: str(p.name), description: str(p.description), category: str(p.category),
  owner: email(p.ownerEmail) || email(p.createdBy) || '', co: email(p.coOwnerEmail),
  due: date(p.due, `project ${p.id} due`), status: str(p.status) === 'done' ? 'done' : 'active',
  createdBy: email(p.createdBy), createdAt: stamp(p.createdAt) || nowIso(), completedAt: stamp(p.completedAt),
  private: bool(p.private), links: links(p.links, `project ${p.id}`),
}));
const T = tasks.filter((t) => str(t.id) && str(t.title)).map((t) => {
  const projectId = str(t.projectId);
  if (!projIds.has(projectId)) warnings.push(`task ${t.id} "${str(t.title).slice(0, 40)}" points at missing project ${projectId}`);
  const parentId = str(t.parentId) || null;
  if (parentId && !taskIds.has(parentId)) warnings.push(`task ${t.id} has missing parent ${parentId}`);
  return {
    id: str(t.id), projectId, title: str(t.title), assignee: email(t.assigneeEmail),
    due: date(t.due, `task ${t.id} due`), done: bool(t.done), doneAt: stamp(t.doneAt), doneBy: email(t.doneBy),
    createdBy: email(t.createdBy), createdAt: stamp(t.createdAt) || nowIso(), parentId,
    co: list(t.coAssignees).map((e) => e.toLowerCase()), alsoIn: list(t.alsoIn).filter((id) => projIds.has(id) && id !== projectId),
    links: links(t.links, `task ${t.id}`),
  };
}).filter((t) => projIds.has(t.projectId));

const allEmails = new Set<string>();
people.forEach((p) => email(p.email) && allEmails.add(email(p.email)!));
P.forEach((p) => { p.owner && allEmails.add(p.owner); p.co && allEmails.add(p.co); });
T.forEach((t) => { t.assignee && allEmails.add(t.assignee); t.co.forEach((e) => allEmails.add(e)); });
for (const e of allEmails) if (!e.endsWith('@pghcitypaper.com')) warnings.push(`non-pghcitypaper.com address in data: ${e}`);

console.log(`Sheet: ${P.length} projects (${P.filter((p) => p.status === 'active').length} active), ${T.length} tasks (${T.filter((t) => !t.done).length} open), ${people.length} people, ${prefs.length} prefs rows`);
const keys = (rows: any[]) => [...new Set(rows.flatMap((r) => Object.keys(r)))].join(', ');
console.log(`Columns — Projects: ${keys(projects)}\n          Tasks: ${keys(tasks)}`);
if (warnings.length) console.log(`\n${warnings.length} warning(s):\n  ` + warnings.join('\n  '));

const lastImport = (db.prepare(`SELECT COALESCE(MAX(id), 0) AS id FROM activity WHERE via = 'import'`).get() as { id: number }).id;
const appEdits = (db.prepare(`SELECT COUNT(*) AS n FROM activity WHERE id > ? AND via IN ('web','api') AND kind IN ('project','task')`).get(lastImport) as { n: number }).n;
if (!apply) {
  console.log(`\nDry run. Database now has ${(db.prepare('SELECT COUNT(*) n FROM projects WHERE deleted_at IS NULL').get() as any).n} projects; ${appEdits} change(s) made through the new app.\nRe-run with --apply to load the Sheet.`);
  process.exit(0);
}
if (appEdits > 0 && !force) {
  console.error(`\nRefusing: ${appEdits} project/task change(s) were made in the new app since the last import and a replace would lose them. Use --force if that is intended.`);
  process.exit(1);
}

tx(() => {
  const now = nowIso();
  for (const p of people) {
    const e = email(p.email); if (!e) continue;
    db.prepare(`INSERT INTO people (email, name, joined_at) VALUES (?,?,?) ON CONFLICT(email) DO UPDATE SET name = COALESCE(excluded.name, people.name)`)
      .run(e, str(p.name) || null, stamp(p.joinedAt) || now);
  }
  for (const e of allEmails) db.prepare('INSERT OR IGNORE INTO people (email, name, joined_at) VALUES (?, NULL, ?)').run(e, now);
  for (const r of prefs) {
    const e = email(r.email); if (!e) continue;
    db.prepare(`INSERT OR REPLACE INTO prefs (email, daily, weekly, weekly_day, due_reminder, due_lead_days, on_assign, updated_at) VALUES (?,?,?,?,?,?,?,?)`)
      .run(e, bool(r.daily) ? 1 : 0, bool(r.weekly) ? 1 : 0, str(r.weeklyDay) || 'Monday', bool(r.dueReminder) ? 1 : 0, parseInt(str(r.dueLeadDays) || '1', 10) || 0, bool(r.onAssign) ? 1 : 0, stamp(r.updatedAt) || now);
  }
  db.exec('DELETE FROM tasks; DELETE FROM projects;');
  for (const p of P) {
    if (p.category) db.prepare('INSERT OR IGNORE INTO categories (name, color, sort) VALUES (?, NULL, 100)').run(p.category);
    db.prepare(`INSERT INTO projects (id, name, description, category, owner_email, co_owner_email, due, status, created_by, created_at, completed_at, private, links, updated_at)
                VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(p.id, p.name, p.description, p.category, p.owner, p.co, p.due, p.status, p.createdBy, p.createdAt, p.completedAt, p.private ? 1 : 0, JSON.stringify(p.links), now);
  }
  for (const t of T) {
    db.prepare(`INSERT INTO tasks (id, project_id, title, assignee_email, due, done, done_at, done_by, created_by, created_at, parent_id, co_assignees, also_in, links, updated_at)
                VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(t.id, t.projectId, t.title, t.assignee, t.due, t.done ? 1 : 0, t.doneAt, t.doneBy, t.createdBy, t.createdAt, t.parentId, JSON.stringify(t.co), JSON.stringify(t.alsoIn), JSON.stringify(t.links), now);
  }
  logActivity('import', 'import', 'import', 'board', null, { dir, projects: P.length, tasks: T.length });
});
console.log(`\nImported ${P.length} projects and ${T.length} tasks.`);
