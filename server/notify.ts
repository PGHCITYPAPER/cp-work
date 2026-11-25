// Email notifications, matching the old board's Notifications page: a weekday-morning task list,
// a weekly list, a heads-up before things are due, and a note when someone assigns you a task.
// Everything is opt-in per person. Mail only leaves this machine when MAIL_ENABLED=1; otherwise
// each message is recorded in mail_log (sent=0) and written to data/mail-preview/ for review.
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { db, nowIso, DATA_DIR } from './db.ts';
import { getPrefs, getState, getPerson, todayInNY, type Task, type Project } from './board.ts';
import { PUBLIC_URL } from './auth.ts';

const PREVIEW_DIR = join(DATA_DIR, 'mail-preview');
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));

function addDays(iso: string, n: number) {
  const d = new Date(iso + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
const fmt = (iso: string) => new Date(iso + 'T12:00:00Z').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
const weekdayName = (iso: string) => new Date(iso + 'T12:00:00Z').toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' });

function mine(email: string) {
  const s = getState(email);
  const active = new Map(s.projects.filter((p) => p.status === 'active').map((p) => [p.id, p]));
  const tasks = s.tasks.filter((t) => !t.done && active.has(t.projectId) && (t.assigneeEmail === email || t.coAssignees.includes(email)));
  const projects = [...active.values()].filter((p) => p.ownerEmail === email || p.coOwnerEmail === email);
  return { tasks, projects, active, today: s.today };
}

function taskLine(t: Task, active: Map<string, Project>, today: string) {
  const proj = active.get(t.projectId)?.name ?? '';
  const when = !t.due ? '' : t.due < today ? `overdue, was due ${fmt(t.due)}` : t.due === today ? 'due today' : `due ${fmt(t.due)}`;
  return { html: `<li><b>${esc(t.title)}</b> <span style="color:#667">${esc(proj)}${when ? ' · ' + esc(when) : ''}</span></li>`, text: `- ${t.title} (${proj}${when ? ', ' + when : ''})` };
}

function wrap(title: string, sections: { heading: string; items: { html: string; text: string }[] }[]) {
  const html = `<div style="font-family:Inter,Arial,sans-serif;font-size:14px;color:#17202e">
<h2 style="font-size:18px">${esc(title)}</h2>
${sections.filter((s) => s.items.length).map((s) => `<h3 style="font-size:13px;text-transform:uppercase;letter-spacing:.04em;color:#56637a">${esc(s.heading)}</h3><ul>${s.items.map((i) => i.html).join('')}</ul>`).join('\n')}
<p><a href="${PUBLIC_URL}/#mine">Open the project board</a> · <a href="${PUBLIC_URL}/#notifications">Change these emails</a></p></div>`;
  const text = `${title}\n\n${sections.filter((s) => s.items.length).map((s) => `${s.heading.toUpperCase()}\n${s.items.map((i) => i.text).join('\n')}`).join('\n\n')}\n\n${PUBLIC_URL}/#mine`;
  return { html, text };
}

export async function deliver(email: string, kind: string, day: string, subject: string, body: { html: string; text: string }) {
  const already = db.prepare('SELECT 1 FROM mail_log WHERE email=? AND kind=? AND day=?').get(email, kind, day);
  if (already && kind !== 'assign') return false;
  const enabled = process.env.MAIL_ENABLED === '1';
  let sent = 0;
  if (enabled) {
    await sendViaGmail(email, subject, body);
    sent = 1;
  } else {
    mkdirSync(PREVIEW_DIR, { recursive: true });
    writeFileSync(join(PREVIEW_DIR, `${day}-${kind}-${email.split('@')[0]}-${Date.now()}.html`), `<!-- To: ${email}\n Subject: ${subject} -->\n${body.html}`);
  }
  db.prepare('INSERT OR REPLACE INTO mail_log (at, email, kind, day, subject, sent) VALUES (?,?,?,?,?,?)')
    .run(nowIso(), email, kind === 'assign' ? `assign:${Date.now()}` : kind, day, subject, sent);
  return true;
}

/** Sends through the google-multi Gmail account (MAIL_ACCOUNT, default "paper"). */
function sendViaGmail(to: string, subject: string, body: { html: string; text: string }) {
  const script = join(import.meta.dirname, '..', 'scripts', 'send_mail.py');
  const gmm = process.env.GOOGLE_MULTI_DIR || join(process.env.HOME || '', 'Dev', 'google-multi-mcp');
  return new Promise<void>((resolve, reject) => {
    const p = spawn('uv', ['run', '--project', gmm, 'python', script], { stdio: ['pipe', 'inherit', 'inherit'] });
    p.on('error', reject);
    p.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`send_mail exited ${code}`))));
    p.stdin.end(JSON.stringify({ account: process.env.MAIL_ACCOUNT || 'paper', to, subject, html: body.html, text: body.text }));
  });
}

export async function morningRun(now = new Date()) {
  const today = todayInNY(now);
  const isWeekday = !['Saturday', 'Sunday'].includes(weekdayName(today));
  const people = db.prepare('SELECT email FROM prefs WHERE daily=1 OR weekly=1 OR due_reminder=1').all() as { email: string }[];
  let count = 0;
  for (const { email } of people) {
    const prefs = getPrefs(email);
    const { tasks, projects, active } = mine(email);
    const name = getPerson(email)?.name || email.split('@')[0];
    const overdue = tasks.filter((t) => t.due && t.due < today);
    const weeklyToday = prefs.weekly && weekdayName(today) === prefs.weeklyDay;
    if (weeklyToday) {
      const week = addDays(today, 7);
      const soon = tasks.filter((t) => t.due && t.due >= today && t.due <= week);
      const soonProjects = projects.filter((p) => p.due && p.due <= week);
      if (overdue.length || soon.length || soonProjects.length) {
        const body = wrap(`${name}, your week on the project board`, [
          { heading: 'Overdue', items: overdue.map((t) => taskLine(t, active, today)) },
          { heading: 'Due in the next 7 days', items: soon.map((t) => taskLine(t, active, today)) },
          { heading: 'Your projects due soon', items: soonProjects.map((p) => ({ html: `<li><b>${esc(p.name)}</b> due ${esc(fmt(p.due!))}</li>`, text: `- ${p.name} due ${fmt(p.due!)}` })) },
        ]);
        if (await deliver(email, 'weekly', today, `Your week: ${overdue.length} overdue, ${soon.length} due soon`, body)) count++;
      }
    } else if (prefs.daily && isWeekday && tasks.length) {
      const sorted = [...overdue, ...tasks.filter((t) => !overdue.includes(t)).sort((a, b) => (a.due || '9999').localeCompare(b.due || '9999'))];
      const body = wrap(`${name}, your open tasks`, [{ heading: `${tasks.length} open${overdue.length ? `, ${overdue.length} overdue` : ''}`, items: sorted.map((t) => taskLine(t, active, today)) }]);
      if (await deliver(email, 'daily', today, `Your tasks today: ${tasks.length} open${overdue.length ? `, ${overdue.length} overdue` : ''}`, body)) count++;
    }
    if (prefs.dueReminder) {
      const target = addDays(today, prefs.dueLeadDays);
      const dueTasks = tasks.filter((t) => t.due === target);
      const dueProjects = projects.filter((p) => p.due === target);
      if (dueTasks.length || dueProjects.length) {
        const when = prefs.dueLeadDays === 0 ? 'today' : prefs.dueLeadDays === 1 ? 'tomorrow' : `on ${fmt(target)}`;
        const body = wrap(`Due ${when}`, [
          { heading: 'Tasks', items: dueTasks.map((t) => taskLine(t, active, today)) },
          { heading: 'Projects', items: dueProjects.map((p) => ({ html: `<li><b>${esc(p.name)}</b></li>`, text: `- ${p.name}` })) },
        ]);
        if (await deliver(email, 'reminder', today, `Heads-up: ${dueTasks.length + dueProjects.length} due ${when}`, body)) count++;
      }
    }
  }
  return count;
}

export async function notifyAssigned(actor: string, emails: string[], task: Task) {
  const today = todayInNY();
  for (const email of emails) {
    if (!getPrefs(email).onAssign) continue;
    const s = getState(email);
    const proj = s.projects.find((p) => p.id === task.projectId);
    if (!proj) continue;
    const who = getPerson(actor)?.name || actor;
    const body = wrap(`${who} gave you a task`, [{ heading: proj.name, items: [taskLine(task, new Map([[proj.id, proj]]), today)] }]);
    await deliver(email, 'assign', today, `New task from ${who}: ${task.title}`, body).catch((e) => console.error('assign mail failed', e));
  }
}
