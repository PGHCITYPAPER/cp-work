// The board's rules: who can see what, and every change. Used by the web app and by the
// token API (the Claude skill), so both are checked the same way.
import { db, tx, nowIso, newId, logActivity } from './db.ts';

export type Link = { type: 'link' | 'file'; url: string; label?: string; size?: number };
export type Project = {
  id: string; name: string; description: string; category: string;
  ownerEmail: string; coOwnerEmail: string | null; due: string | null;
  status: 'active' | 'done'; createdBy: string | null; createdAt: string; completedAt: string | null;
  private: boolean; links: Link[]; updatedAt: string;
};
export type Task = {
  id: string; projectId: string; title: string; assigneeEmail: string | null; due: string | null;
  done: boolean; doneAt: string | null; doneBy: string | null; createdBy: string | null; createdAt: string;
  parentId: string | null; coAssignees: string[]; alsoIn: string[]; links: Link[]; notes: string; updatedAt: string;
};
export type Person = { email: string; name: string | null; joinedAt: string };
export type Prefs = { daily: boolean; weekly: boolean; weeklyDay: string; dueReminder: boolean; dueLeadDays: number; onAssign: boolean };

export class BoardError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

const ALLOWED_DOMAIN = (process.env.ALLOWED_DOMAIN || 'pghcitypaper.com').toLowerCase();
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

const parseJson = <T>(s: unknown, fallback: T): T => {
  if (typeof s !== 'string' || !s) return fallback;
  try { return JSON.parse(s) as T; } catch { return fallback; }
};

function rowToProject(r: any): Project {
  return {
    id: r.id, name: r.name, description: r.description, category: r.category,
    ownerEmail: r.owner_email, coOwnerEmail: r.co_owner_email || null, due: r.due || null,
    status: r.status, createdBy: r.created_by, createdAt: r.created_at, completedAt: r.completed_at || null,
    private: !!r.private, links: parseJson<Link[]>(r.links, []), updatedAt: r.updated_at,
  };
}
function rowToTask(r: any): Task {
  return {
    id: r.id, projectId: r.project_id, title: r.title, assigneeEmail: r.assignee_email || null, due: r.due || null,
    done: !!r.done, doneAt: r.done_at || null, doneBy: r.done_by || null, createdBy: r.created_by, createdAt: r.created_at,
    parentId: r.parent_id || null, coAssignees: parseJson<string[]>(r.co_assignees, []), alsoIn: parseJson<string[]>(r.also_in, []),
    links: parseJson<Link[]>(r.links, []), notes: r.notes || '', updatedAt: r.updated_at,
  };
}

export const canSeeProject = (p: Project, me: string) => !p.private || p.ownerEmail === me || p.coOwnerEmail === me;

// ---------- validation helpers ----------
export function normEmail(v: unknown, field = 'email'): string {
  const e = String(v ?? '').trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+$/.test(e)) throw new BoardError(400, `${field} must be an email address`);
  if (!e.endsWith('@' + ALLOWED_DOMAIN)) throw new BoardError(400, `${field} must be an @${ALLOWED_DOMAIN} address`);
  return e;
}
const optEmail = (v: unknown, field: string) => (v === null || v === undefined || v === '' ? null : normEmail(v, field));
function optDate(v: unknown, field = 'due'): string | null {
  if (v === null || v === undefined || v === '') return null;
  const s = String(v).trim();
  if (!DATE_RE.test(s) || isNaN(Date.parse(s + 'T00:00:00Z'))) throw new BoardError(400, `${field} must be YYYY-MM-DD`);
  return s;
}
function text(v: unknown, field: string, max: number, required = false): string {
  const s = String(v ?? '').trim();
  if (required && !s) throw new BoardError(400, `${field} is required`);
  if (s.length > max) throw new BoardError(400, `${field} is too long (max ${max})`);
  return s;
}
function links(v: unknown): Link[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) throw new BoardError(400, 'links must be a list');
  return v.slice(0, 50).map((l: any) => {
    const url = String(l?.url ?? '').trim();
    const isFile = l?.type === 'file' && /^\/files\/[a-z0-9]+$/.test(url);
    if (!isFile && !/^https?:\/\//i.test(url)) throw new BoardError(400, `link must start with http(s):// — got "${url.slice(0, 60)}"`);
    const out: Link = { type: isFile ? 'file' : 'link', url };
    const label = String(l?.label ?? '').trim().slice(0, 200);
    if (label) out.label = label;
    if (isFile && Number.isFinite(l?.size)) out.size = Number(l.size);
    return out;
  });
}
function ensurePerson(email: string) {
  db.prepare('INSERT OR IGNORE INTO people (email, name, joined_at) VALUES (?, NULL, ?)').run(email, nowIso());
}
function ensureCategory(name: string) {
  if (name) db.prepare('INSERT OR IGNORE INTO categories (name, color, sort) VALUES (?, NULL, 100)').run(name);
}

// ---------- reads ----------
export function getProject(id: string): Project | null {
  const r = db.prepare('SELECT * FROM projects WHERE id = ? AND deleted_at IS NULL').get(id);
  return r ? rowToProject(r) : null;
}
export function getTask(id: string): Task | null {
  const r = db.prepare('SELECT * FROM tasks WHERE id = ? AND deleted_at IS NULL').get(id);
  return r ? rowToTask(r) : null;
}
function visibleProject(id: string, me: string): Project {
  const p = getProject(id);
  if (!p || !canSeeProject(p, me)) throw new BoardError(404, 'No such project');
  return p;
}
function visibleTask(id: string, me: string): Task {
  const t = getTask(id);
  if (!t) throw new BoardError(404, 'No such task');
  visibleProject(t.projectId, me);
  return t;
}

export function getPerson(email: string): Person | null {
  const r = db.prepare('SELECT email, name, joined_at FROM people WHERE email = ?').get(email) as any;
  return r ? { email: r.email, name: r.name, joinedAt: r.joined_at } : null;
}

export function getPrefs(email: string): Prefs {
  const r = db.prepare('SELECT * FROM prefs WHERE email = ?').get(email) as any;
  return {
    daily: !!r?.daily, weekly: !!r?.weekly, weeklyDay: r?.weekly_day || 'Monday',
    dueReminder: !!r?.due_reminder, dueLeadDays: r?.due_lead_days ?? 1, onAssign: !!r?.on_assign,
  };
}

export function getState(me: string) {
  const projects = (db.prepare('SELECT * FROM projects WHERE deleted_at IS NULL ORDER BY created_at').all() as any[])
    .map(rowToProject).filter((p) => canSeeProject(p, me));
  const seen = new Set(projects.map((p) => p.id));
  const tasks = (db.prepare('SELECT * FROM tasks WHERE deleted_at IS NULL ORDER BY created_at').all() as any[])
    .map(rowToTask).filter((t) => seen.has(t.projectId))
    .map((t) => ({ ...t, alsoIn: t.alsoIn.filter((id) => seen.has(id)) }));
  const people = (db.prepare('SELECT email, name, joined_at FROM people ORDER BY COALESCE(name, email)').all() as any[])
    .map((r) => ({ email: r.email, name: r.name, joinedAt: r.joined_at }));
  const categories = db.prepare('SELECT name, color FROM categories ORDER BY sort, name').all();
  const meRow = getPerson(me);
  return {
    me: { email: me, name: meRow?.name ?? null, needsName: !meRow?.name },
    people, categories, projects, tasks, prefs: getPrefs(me),
    today: todayInNY(),
  };
}

export function todayInNY(d = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}

// ---------- people ----------
export function signedIn(email: string) { ensurePerson(email); }

export function saveName(me: string, name: unknown, via: string) {
  const n = text(name, 'name', 60, true);
  ensurePerson(me);
  db.prepare('UPDATE people SET name = ? WHERE email = ?').run(n, me);
  logActivity(me, via, 'rename', 'person', me, { name: n });
  return getPerson(me);
}

export function addPerson(me: string, email: unknown, name: unknown, via: string) {
  const e = normEmail(email);
  const n = text(name, 'name', 60) || null;
  const existing = getPerson(e);
  if (!existing) {
    db.prepare('INSERT INTO people (email, name, joined_at) VALUES (?,?,?)').run(e, n, nowIso());
    logActivity(me, via, 'add', 'person', e, { name: n });
  } else if (n && !existing.name) {
    db.prepare('UPDATE people SET name = ? WHERE email = ?').run(n, e);
  }
  return getPerson(e);
}

// ---------- projects ----------
export function saveProject(me: string, input: any, via: string, id?: string): Project {
  return tx(() => {
    const prev = id ? visibleProject(id, me) : null;
    const name = text(input.name ?? prev?.name, 'name', 200, true);
    const category = text(input.category ?? prev?.category ?? '', 'category', 60);
    const ownerEmail = input.ownerEmail !== undefined ? normEmail(input.ownerEmail, 'owner') : prev?.ownerEmail ?? me;
    const coOwnerEmail = input.coOwnerEmail !== undefined ? optEmail(input.coOwnerEmail, 'co-owner') : prev?.coOwnerEmail ?? null;
    const row = {
      name, category, ownerEmail,
      description: text(input.description ?? prev?.description ?? '', 'description', 5000),
      coOwnerEmail: coOwnerEmail === ownerEmail ? null : coOwnerEmail,
      due: input.due !== undefined ? optDate(input.due) : prev?.due ?? null,
      private: input.private !== undefined ? !!input.private : prev?.private ?? false,
      links: input.links !== undefined ? links(input.links) : prev?.links ?? [],
    };
    ensurePerson(row.ownerEmail);
    if (row.coOwnerEmail) ensurePerson(row.coOwnerEmail);
    ensureCategory(row.category);
    const now = nowIso();
    if (prev) {
      db.prepare(`UPDATE projects SET name=?, description=?, category=?, owner_email=?, co_owner_email=?, due=?, private=?, links=?, updated_at=? WHERE id=?`)
        .run(row.name, row.description, row.category, row.ownerEmail, row.coOwnerEmail, row.due, row.private ? 1 : 0, JSON.stringify(row.links), now, prev.id);
      logActivity(me, via, 'update', 'project', prev.id, diff(prev, row));
      return getProject(prev.id)!;
    }
    const pid = newId('pr');
    db.prepare(`INSERT INTO projects (id, name, description, category, owner_email, co_owner_email, due, status, created_by, created_at, private, links, updated_at)
                VALUES (?,?,?,?,?,?,?,'active',?,?,?,?,?)`)
      .run(pid, row.name, row.description, row.category, row.ownerEmail, row.coOwnerEmail, row.due, me, now, row.private ? 1 : 0, JSON.stringify(row.links), now);
    logActivity(me, via, 'create', 'project', pid, { name: row.name });
    return getProject(pid)!;
  });
}

export function setProjectStatus(me: string, id: string, done: boolean, via: string): Project {
  const p = visibleProject(id, me);
  const now = nowIso();
  db.prepare('UPDATE projects SET status=?, completed_at=?, updated_at=? WHERE id=?')
    .run(done ? 'done' : 'active', done ? now : null, now, p.id);
  logActivity(me, via, done ? 'finish' : 'reopen', 'project', p.id);
  return getProject(p.id)!;
}

export function deleteProject(me: string, id: string, via: string) {
  const p = visibleProject(id, me);
  if (![p.ownerEmail, p.coOwnerEmail, p.createdBy].includes(me)) {
    throw new BoardError(403, 'Only the project owner, co-owner or creator can delete it');
  }
  tx(() => {
    const now = nowIso();
    db.prepare('UPDATE projects SET deleted_at=?, updated_at=? WHERE id=?').run(now, now, p.id);
    db.prepare('UPDATE tasks SET deleted_at=?, updated_at=? WHERE project_id=? AND deleted_at IS NULL').run(now, now, p.id);
    logActivity(me, via, 'delete', 'project', p.id, { name: p.name });
  });
}

// ---------- tasks ----------
export function saveTask(me: string, input: any, via: string, id?: string): { task: Task; newlyAssigned: string[] } {
  return tx(() => {
    const prev = id ? visibleTask(id, me) : null;
    const projectId = String(input.projectId ?? prev?.projectId ?? '');
    const project = visibleProject(projectId, me);
    let parentId: string | null = input.parentId !== undefined ? (input.parentId || null) : prev?.parentId ?? null;
    if (parentId) {
      const parent = visibleTask(parentId, me);
      if (parent.id === prev?.id) throw new BoardError(400, 'A task cannot be its own subtask');
      if (parent.parentId) parentId = parent.parentId; // one level of nesting, like the original board
    }
    const assignee = input.assigneeEmail !== undefined ? optEmail(input.assigneeEmail, 'owner') : prev?.assigneeEmail ?? me;
    const co = input.coAssignees !== undefined
      ? [...new Set((Array.isArray(input.coAssignees) ? input.coAssignees : []).map((e: unknown) => normEmail(e, 'co-owner')))].filter((e) => e !== assignee) as string[]
      : prev?.coAssignees ?? [];
    const alsoIn = input.alsoIn !== undefined
      ? [...new Set((Array.isArray(input.alsoIn) ? input.alsoIn : []).map(String))].filter((p) => p !== project.id) as string[]
      : prev?.alsoIn ?? [];
    for (const pid of alsoIn) visibleProject(pid, me);
    const row = {
      title: text(input.title ?? prev?.title, 'title', 500, true),
      due: input.due !== undefined ? optDate(input.due) : prev?.due ?? null,
      notes: text(input.notes ?? prev?.notes ?? '', 'notes', 5000),
      links: input.links !== undefined ? links(input.links) : prev?.links ?? [],
    };
    if (assignee) ensurePerson(assignee);
    co.forEach(ensurePerson);
    const now = nowIso();
    const before = new Set([prev?.assigneeEmail, ...(prev?.coAssignees ?? [])].filter(Boolean));
    const newlyAssigned = [assignee, ...co].filter((e): e is string => !!e && !before.has(e) && e !== me);
    if (prev) {
      db.prepare(`UPDATE tasks SET project_id=?, title=?, assignee_email=?, due=?, parent_id=?, co_assignees=?, also_in=?, links=?, notes=?, updated_at=? WHERE id=?`)
        .run(project.id, row.title, assignee, row.due, parentId, JSON.stringify(co), JSON.stringify(alsoIn), JSON.stringify(row.links), row.notes, now, prev.id);
      logActivity(me, via, 'update', 'task', prev.id, diff(prev, { ...row, assigneeEmail: assignee, coAssignees: co, alsoIn, projectId: project.id }));
      return { task: getTask(prev.id)!, newlyAssigned };
    }
    const tid = newId('tk');
    db.prepare(`INSERT INTO tasks (id, project_id, title, assignee_email, due, done, created_by, created_at, parent_id, co_assignees, also_in, links, notes, updated_at)
                VALUES (?,?,?,?,?,0,?,?,?,?,?,?,?,?)`)
      .run(tid, project.id, row.title, assignee, row.due, me, now, parentId, JSON.stringify(co), JSON.stringify(alsoIn), JSON.stringify(row.links), row.notes, now);
    logActivity(me, via, 'create', 'task', tid, { title: row.title, projectId: project.id });
    return { task: getTask(tid)!, newlyAssigned };
  });
}

export function setTaskDone(me: string, id: string, done: boolean, via: string): Task {
  const t = visibleTask(id, me);
  const now = nowIso();
  db.prepare('UPDATE tasks SET done=?, done_at=?, done_by=?, updated_at=? WHERE id=?')
    .run(done ? 1 : 0, done ? now : null, done ? me : null, now, t.id);
  logActivity(me, via, done ? 'done' : 'undone', 'task', t.id, { title: t.title });
  return getTask(t.id)!;
}

export function deleteTask(me: string, id: string, via: string) {
  const t = visibleTask(id, me);
  tx(() => {
    const now = nowIso();
    db.prepare('UPDATE tasks SET deleted_at=?, updated_at=? WHERE (id=? OR parent_id=?) AND deleted_at IS NULL').run(now, now, t.id, t.id);
    logActivity(me, via, 'delete', 'task', t.id, { title: t.title });
  });
}

// ---------- prefs ----------
export function savePrefs(me: string, input: any, via: string): Prefs {
  const weeklyDay = WEEKDAYS.includes(input.weeklyDay) ? input.weeklyDay : 'Monday';
  const lead = Math.max(0, Math.min(14, parseInt(input.dueLeadDays ?? 1, 10) || 0));
  db.prepare(`INSERT INTO prefs (email, daily, weekly, weekly_day, due_reminder, due_lead_days, on_assign, updated_at)
              VALUES (?,?,?,?,?,?,?,?)
              ON CONFLICT(email) DO UPDATE SET daily=excluded.daily, weekly=excluded.weekly, weekly_day=excluded.weekly_day,
                due_reminder=excluded.due_reminder, due_lead_days=excluded.due_lead_days, on_assign=excluded.on_assign, updated_at=excluded.updated_at`)
    .run(me, input.daily ? 1 : 0, input.weekly ? 1 : 0, weeklyDay, input.dueReminder ? 1 : 0, lead, input.onAssign ? 1 : 0, nowIso());
  logActivity(me, via, 'update', 'prefs', me);
  return getPrefs(me);
}

// ---------- lookup helpers for the skill/CLI ----------
export function findProjects(me: string, q: string): Project[] {
  const needle = q.trim().toLowerCase();
  return getState(me).projects.filter((p) => p.id === q || p.name.toLowerCase().includes(needle));
}

function diff(prev: Record<string, any>, next: Record<string, any>) {
  const out: Record<string, [unknown, unknown]> = {};
  for (const k of Object.keys(next)) {
    if (JSON.stringify(prev[k]) !== JSON.stringify(next[k])) out[k] = [prev[k], next[k]];
  }
  return out;
}
