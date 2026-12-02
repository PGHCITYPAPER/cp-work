import { ME, OTHER, THIRD } from './setup.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const board = await import('../server/board.ts');
const { BoardError } = board;

const rejects = (fn: () => unknown, status: number, msg?: RegExp) =>
  assert.throws(fn, (e: unknown) => e instanceof BoardError && e.status === status && (!msg || msg.test(e.message)));

test('private projects and their tasks are visible only to the owner and co-owner', () => {
  const secret = board.saveProject(ME, { name: 'Payroll review', private: true, coOwnerEmail: OTHER }, 'web');
  const open = board.saveProject(ME, { name: 'Street team' }, 'web');
  board.saveTask(ME, { projectId: secret.id, title: 'Check rates' }, 'web');
  // A public task cross-listed on the private project must not leak the private id.
  board.saveTask(ME, { projectId: open.id, title: 'Flyers', alsoIn: [secret.id] }, 'web');

  for (const who of [ME, OTHER]) {
    const s = board.getState(who);
    assert.ok(s.projects.some((p) => p.id === secret.id), `${who} should see the private project`);
    assert.ok(s.tasks.some((t) => t.title === 'Check rates'));
  }
  const outsider = board.getState(THIRD);
  assert.ok(!outsider.projects.some((p) => p.id === secret.id));
  assert.ok(!outsider.tasks.some((t) => t.title === 'Check rates'));
  assert.deepEqual(outsider.tasks.find((t) => t.title === 'Flyers')?.alsoIn, []);
});

test('an outsider cannot read, edit or add to a private project (access denied reads as not found)', () => {
  const secret = board.saveProject(ME, { name: 'Board minutes', private: true }, 'web');
  const { task } = board.saveTask(ME, { projectId: secret.id, title: 'Draft agenda' }, 'web');
  rejects(() => board.saveTask(THIRD, { projectId: secret.id, title: 'sneak in' }, 'api'), 404);
  rejects(() => board.saveTask(THIRD, { title: 'renamed' }, 'api', task.id), 404);
  rejects(() => board.setTaskDone(THIRD, task.id, true, 'api'), 404);
  rejects(() => board.deleteTask(THIRD, task.id, 'api'), 404);
  rejects(() => board.saveProject(THIRD, { name: 'renamed' }, 'api', secret.id), 404);
  assert.equal(board.getTask(task.id)?.title, 'Draft agenda');
});

test('only the owner, co-owner or creator can delete a project', () => {
  const p = board.saveProject(ME, { name: 'Holiday guide', ownerEmail: OTHER }, 'web');
  rejects(() => board.deleteProject(THIRD, p.id, 'web'), 403, /owner, co-owner or creator/);
  board.deleteProject(ME, p.id, 'web'); // ME created it
  assert.equal(board.getProject(p.id), null);
});

test('deleting a project soft-deletes it and its tasks', () => {
  const p = board.saveProject(ME, { name: 'Pop-up' }, 'web');
  const { task } = board.saveTask(ME, { projectId: p.id, title: 'Book venue' }, 'web');
  board.deleteProject(ME, p.id, 'web');
  assert.equal(board.getTask(task.id), null);
});

test('subtasks nest one level: a subtask of a subtask attaches to the top task', () => {
  const p = board.saveProject(ME, { name: 'Website relaunch' }, 'web');
  const top = board.saveTask(ME, { projectId: p.id, title: 'Launch' }, 'web').task;
  const child = board.saveTask(ME, { projectId: p.id, title: 'QA', parentId: top.id }, 'web').task;
  const grandchild = board.saveTask(ME, { projectId: p.id, title: 'Mobile QA', parentId: child.id }, 'web').task;
  assert.equal(child.parentId, top.id);
  assert.equal(grandchild.parentId, top.id);
  rejects(() => board.saveTask(ME, { parentId: top.id }, 'web', top.id), 400, /own subtask/);
});

test('deleting a task also removes its subtasks', () => {
  const p = board.saveProject(ME, { name: 'Membership' }, 'web');
  const top = board.saveTask(ME, { projectId: p.id, title: 'Drive' }, 'web').task;
  const sub = board.saveTask(ME, { projectId: p.id, title: 'Emails', parentId: top.id }, 'web').task;
  board.deleteTask(ME, top.id, 'web');
  assert.equal(board.getTask(sub.id), null);
});

test('newlyAssigned lists only people newly added, never the person making the change', () => {
  const p = board.saveProject(ME, { name: 'Sales' }, 'web');
  const first = board.saveTask(ME, { projectId: p.id, title: 'Rate card', coAssignees: [OTHER] }, 'web');
  assert.deepEqual(first.newlyAssigned, [OTHER]); // ME is the default owner but is the actor
  const again = board.saveTask(ME, { coAssignees: [OTHER, THIRD] }, 'web', first.task.id);
  assert.deepEqual(again.newlyAssigned, [THIRD]);
});

test('marking done records who and when; undoing clears both', () => {
  const p = board.saveProject(ME, { name: 'Payroll' }, 'web');
  const { task } = board.saveTask(ME, { projectId: p.id, title: 'Run payroll' }, 'web');
  const done = board.setTaskDone(OTHER, task.id, true, 'api');
  assert.equal(done.done, true);
  assert.equal(done.doneBy, OTHER);
  assert.ok(done.doneAt);
  const undone = board.setTaskDone(OTHER, task.id, false, 'api');
  assert.equal(undone.done, false);
  assert.equal(undone.doneBy, null);
});

test('validation: emails must be on the allowed domain', () => {
  assert.equal(board.normEmail('  Alex@PGHCityPaper.com '), 'alex@pghcitypaper.com');
  rejects(() => board.normEmail('someone@gmail.com'), 400, /@pghcitypaper\.com/);
  rejects(() => board.normEmail('not an email'), 400, /must be an email/);
  rejects(() => board.normEmail(''), 400);
  rejects(() => board.saveProject(ME, { name: 'X', ownerEmail: 'x@example.com' }, 'web'), 400);
});

test('validation: due dates must be real YYYY-MM-DD dates; empty clears', () => {
  const p = board.saveProject(ME, { name: 'Dates', due: '2026-12-31' }, 'web');
  assert.equal(p.due, '2026-12-31');
  rejects(() => board.saveProject(ME, { due: '12/31/2026' }, 'web', p.id), 400, /YYYY-MM-DD/);
  rejects(() => board.saveProject(ME, { due: '2026-13-45' }, 'web', p.id), 400);
  assert.equal(board.saveProject(ME, { due: '' }, 'web', p.id).due, null);
});

test('validation: links must be http(s) or an uploaded /files/<id>', () => {
  const p = board.saveProject(ME, { name: 'Links' }, 'web');
  const ok = board.saveTask(ME, { projectId: p.id, title: 'T', links: [
    { url: 'https://example.org/doc', label: 'Doc' },
    { type: 'file', url: '/files/abc123', size: 10 },
  ] }, 'web').task;
  assert.deepEqual(ok.links.map((l) => l.type), ['link', 'file']);
  rejects(() => board.saveTask(ME, { projectId: p.id, title: 'T', links: [{ url: 'javascript:alert(1)' }] }, 'web'), 400, /http/);
  rejects(() => board.saveTask(ME, { projectId: p.id, title: 'T', links: [{ type: 'file', url: '/files/../etc' }] }, 'web'), 400);
  rejects(() => board.saveTask(ME, { projectId: p.id, title: 'T', links: 'https://x' }, 'web'), 400, /list/);
});

test('validation: titles and names are required and length-limited', () => {
  const p = board.saveProject(ME, { name: 'Limits' }, 'web');
  rejects(() => board.saveTask(ME, { projectId: p.id, title: '   ' }, 'web'), 400, /required/);
  rejects(() => board.saveTask(ME, { projectId: p.id, title: 'x'.repeat(501) }, 'web'), 400, /too long/);
  rejects(() => board.saveProject(ME, {}, 'web'), 400, /required/);
});

test('co-owner equal to the owner is dropped', () => {
  const p = board.saveProject(ME, { name: 'Solo', coOwnerEmail: ME }, 'web');
  assert.equal(p.coOwnerEmail, null);
});

test('prefs clamp the reminder lead time and default an unknown weekday', () => {
  const prefs = board.savePrefs(ME, { weekly: true, weeklyDay: 'Funday', dueLeadDays: 99 }, 'web');
  assert.equal(prefs.weeklyDay, 'Monday');
  assert.equal(prefs.dueLeadDays, 14);
  assert.equal(board.savePrefs(ME, { dueLeadDays: -3 }, 'web').dueLeadDays, 0);
});

test('todayInNY uses Pittsburgh time, not UTC', () => {
  // 03:00 UTC on Jan 2 is still Jan 1 in New York.
  assert.equal(board.todayInNY(new Date('2027-01-02T03:00:00Z')), '2027-01-01');
});

test('findProjects matches by id or a case-insensitive part of the name, and hides private ones', () => {
  const p = board.saveProject(ME, { name: 'Brand Relaunch' }, 'web');
  board.saveProject(ME, { name: 'Brand secrets', private: true }, 'web');
  assert.ok(board.findProjects(OTHER, 'brand re').some((x) => x.id === p.id));
  assert.ok(board.findProjects(OTHER, p.id).some((x) => x.id === p.id));
  assert.ok(!board.findProjects(THIRD, 'brand').some((x) => x.name === 'Brand secrets'));
});
