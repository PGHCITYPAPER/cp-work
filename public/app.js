// CP Project Board — client. Plain DOM, no framework. All state comes from /api/state and every
// change goes to the server first, then the board re-reads its state.
const $ = (s, el = document) => el.querySelector(s);
const main = $('#main');
const dlg = $('#dlg');
let S = null; // server state
let view = { name: 'projects', id: null };
const filters = { category: '', person: '', showDone: false };

// ---------- tiny DOM helper (text is always set as text, never parsed as HTML) ----------
function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'style') el.style.cssText = v; // CSSOM, which the page's CSP allows (style attributes it blocks)
    else if (k in el && typeof v !== 'string') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid === null || kid === undefined || kid === false) continue;
    el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return el;
}

// ---------- server ----------
async function api(method, path, body) {
  const opts = { method, headers: { 'x-cpw': '1' } };
  if (body instanceof FormData) opts.body = body;
  else if (body !== undefined) { opts.headers['content-type'] = 'application/json'; opts.body = JSON.stringify(body); }
  const r = await fetch(path, opts);
  if (r.status === 401) { location.href = '/auth/login?next=' + encodeURIComponent(location.pathname + location.hash); throw new Error('Signed out'); }
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || `Request failed (${r.status})`);
  return data;
}
async function refresh() {
  S = await api('GET', '/api/state');
  paint();
}
async function act(fn, okMsg) {
  try {
    const out = await fn();
    await refresh();
    if (okMsg) toast(okMsg);
    return out;
  } catch (e) {
    toast(e.message, true);
    throw e;
  }
}
let toastTimer;
function toast(msg, err = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = err ? 'err' : '';
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), err ? 6000 : 2500);
}

// ---------- people ----------
const personOf = (email) => S.people.find((p) => p.email === email);
function personName(email, { you = true } = {}) {
  if (!email) return 'Nobody';
  const p = personOf(email);
  const n = p?.name || email.split('@')[0];
  return you && email === S.me.email ? `${n} (you)` : n;
}
const initial = (email) => (personOf(email)?.name || email || '?').trim()[0] || '?';
const personEl = (email, opts) => h('span', { class: 'chip' }, h('span', { class: 'av' }, initial(email)), personName(email, opts));

// ---------- dates ----------
const today = () => S.today;
function addDays(iso, n) { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
function fmtDate(iso) {
  const d = new Date(iso + 'T12:00:00Z');
  const opts = { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' };
  if (iso.slice(0, 4) !== today().slice(0, 4)) opts.year = 'numeric';
  return d.toLocaleDateString('en-US', opts);
}
function dueState(due) {
  if (!due) return null;
  const t = today();
  if (due < t) return 'overdue';
  if (due === t) return 'today';
  if (due <= addDays(t, 7)) return 'soon';
  return 'later';
}
function dueBadge(due, done = false) {
  if (!due) return null;
  const st = done ? 'later' : dueState(due);
  const label = st === 'overdue' ? `Overdue, was due ${fmtDate(due)}` : st === 'today' ? 'Due today' : `Due ${fmtDate(due)}`;
  return h('span', { class: `due ${st}` }, label);
}
const sortByDue = (a, b) => (a.due || '9999-99-99').localeCompare(b.due || '9999-99-99') || a.createdAt.localeCompare(b.createdAt);

// ---------- derived ----------
const projectById = (id) => S.projects.find((p) => p.id === id);
const isActive = (p) => p && p.status === 'active';
const homesOf = (t) => [t.projectId, ...t.alsoIn];
const projectTasks = (pid) => S.tasks.filter((t) => homesOf(t).includes(pid));
const involves = (t, email) => t.assigneeEmail === email || t.coAssignees.includes(email);
const openTasksActive = () => S.tasks.filter((t) => !t.done && isActive(projectById(t.projectId)));
const myOpenTasks = () => openTasksActive().filter((t) => involves(t, S.me.email));
const catColor = (name) => S.categories.find((c) => c.name === name)?.color || hashColor(name || '');
function hashColor(s) { let x = 0; for (const ch of s) x = (x * 31 + ch.charCodeAt(0)) | 0; return `hsl(${Math.abs(x) % 360} 55% 62%)`; }
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

function dueFlags(tasks) {
  const open = tasks.filter((t) => !t.done);
  const over = open.filter((t) => dueState(t.due) === 'overdue').length;
  const tod = open.filter((t) => dueState(t.due) === 'today').length;
  if (over) return h('div', { class: 'flag overdue' }, `${plural(over, 'task')} overdue`);
  if (tod) return h('div', { class: 'flag today' }, `${plural(tod, 'task')} due today`);
  return null;
}
function progress(tasks) {
  const done = tasks.filter((t) => t.done).length;
  const pct = tasks.length ? Math.round((done / tasks.length) * 100) : 0;
  return [h('div', { class: 'bar' }, h('span', { style: `width:${pct}%` })), h('div', { class: 'progress-label' }, `${done} of ${plural(tasks.length, 'task')} done`)];
}

// ---------- routing ----------
function go(hash) { if (location.hash !== hash) location.hash = hash; else route(); }
function route() {
  const [name, id] = location.hash.replace(/^#/, '').split('/');
  view = { name: ['projects', 'project', 'all', 'mine', 'notifications', 'claude'].includes(name) ? name : 'projects', id: id || null };
  if (S) paint();
}
window.addEventListener('hashchange', route);

function paint() {
  document.querySelectorAll('nav.tabs button').forEach((b) => b.classList.toggle('on', b.dataset.view === view.name || (view.name === 'project' && b.dataset.view === 'projects')));
  const mine = myOpenTasks().length;
  const mc = $('#mine-count');
  mc.textContent = mine; mc.hidden = !mine;
  $('#acct-av').textContent = initial(S.me.email);
  $('#acct-who').textContent = `${personName(S.me.email, { you: false })} · ${S.me.email}`;
  const y = window.scrollY;
  const nodes = [view.name === 'project' ? projectPage(view.id)
    : view.name === 'all' ? taskListPage('all')
    : view.name === 'mine' ? taskListPage('mine')
    : view.name === 'notifications' ? prefsPage()
    : view.name === 'claude' ? claudePage()
    : projectsPage()].flat(Infinity).filter((n) => n !== null && n !== undefined && n !== false);
  main.replaceChildren(...nodes);
  window.scrollTo(0, y);
  if (S.me.needsName && !dlg.open) nameForm(true);
}

// ---------- Projects ----------
function projectsPage() {
  const visible = S.projects.filter((p) => filters.showDone || isActive(p))
    .filter((p) => !filters.category || p.category === filters.category)
    .filter((p) => !filters.person || p.ownerEmail === filters.person || p.coOwnerEmail === filters.person || projectTasks(p.id).some((t) => !t.done && involves(t, filters.person)))
    .sort((a, b) => (a.status === b.status ? 0 : a.status === 'active' ? -1 : 1) || sortByDue(a, b));
  const active = S.projects.filter(isActive);
  const open = openTasksActive();
  const overdue = open.filter((t) => dueState(t.due) === 'overdue').length;
  const cats = [...new Set([...S.categories.map((c) => c.name), ...S.projects.map((p) => p.category)].filter(Boolean))];
  return [
    h('div', { class: 'summary' },
      h('div', { class: 'stats' }, h('b', {}, plural(active.length, 'active project')), ` · ${plural(open.length, 'open task')}`, overdue ? h('span', { class: 'bad' }, ` · ${overdue} overdue`) : null),
      h('select', { 'aria-label': 'Category', onchange: (e) => { filters.category = e.target.value; paint(); } },
        h('option', { value: '' }, 'All categories'), cats.map((c) => h('option', { value: c, selected: filters.category === c }, c))),
      h('select', { 'aria-label': 'Person', onchange: (e) => { filters.person = e.target.value; paint(); } },
        h('option', { value: '' }, 'Everyone'), S.people.map((p) => h('option', { value: p.email, selected: filters.person === p.email }, personName(p.email)))),
      h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: filters.showDone, onchange: (e) => { filters.showDone = e.target.checked; paint(); } }), 'Show done')),
    visible.length ? h('div', { class: 'grid' }, visible.map(projectCard))
      : h('div', { class: 'list' }, h('p', { class: 'empty' }, S.projects.length ? 'No projects match these filters.' : 'No projects yet. Start one with New project.')),
  ];
}

function projectCard(p) {
  const tasks = projectTasks(p.id);
  const st = p.status === 'done' ? null : dueState(p.due);
  return h('div', { class: `card${p.status === 'done' ? ' done' : ''}`, tabindex: 0, onclick: () => go(`#project/${p.id}`), onkeydown: (e) => e.key === 'Enter' && go(`#project/${p.id}`) },
    h('div', { class: 'cardtop' },
      h('span', { class: 'cat' }, h('i', { style: `background:${catColor(p.category)}` }), p.category || 'Uncategorized'),
      p.status === 'done' ? h('span', { class: 'badge' }, 'Done')
        : p.due ? h('span', { class: `due ${st}` }, st === 'today' ? 'Due today' : st === 'overdue' ? `Overdue · ${fmtDate(p.due)}` : `Due ${fmtDate(p.due)}`) : null),
    h('h3', {}, p.name, p.private ? h('span', { class: 'private' }, '🔒') : null),
    p.description ? h('p', { class: 'desc' }, p.description) : null,
    h('div', { class: 'people' }, personEl(p.ownerEmail), p.coOwnerEmail ? personEl(p.coOwnerEmail) : null),
    p.status === 'done' ? null : dueFlags(tasks),
    progress(tasks));
}

function projectPage(id) {
  const p = projectById(id);
  if (!p) return [h('a', { class: 'back', onclick: () => go('#projects') }, '← All projects'), h('p', { class: 'empty' }, 'That project is gone or private.')];
  const tasks = projectTasks(p.id);
  const inHere = new Set(tasks.map((t) => t.id));
  // A subtask nests under its parent only while both are open; otherwise it stands alone with a "Subtask of" note.
  const nested = (t) => t.parentId && inHere.has(t.parentId) && !t.done && !S.tasks.find((x) => x.id === t.parentId)?.done;
  const openTop = tasks.filter((t) => !t.done && !nested(t)).sort(sortByDue);
  const done = tasks.filter((t) => t.done).sort((a, b) => (b.doneAt || '').localeCompare(a.doneAt || ''));
  const kids = (t) => tasks.filter((k) => k.parentId === t.id && nested(k)).sort(sortByDue);
  const openRows = openTop.flatMap((t) => [taskRow(t, { inProject: p.id }), ...kids(t).map((k) => taskRow(k, { inProject: p.id, isSub: true }))]);
  const open = openTop;
  const rowsFor = (list) => list.map((t) => taskRow(t, { inProject: p.id }));
  return [
    h('a', { class: 'back', onclick: () => go('#projects') }, '← All projects'),
    h('section', { class: 'panel' },
      h('div', { class: 'panelhead' },
        h('span', { class: 'cat' }, h('i', { style: `background:${catColor(p.category)}` }), p.category || 'Uncategorized', p.private ? h('span', { class: 'private' }, '🔒 Private') : null),
        h('div', { class: 'actions' },
          h('button', { class: 'btn', onclick: () => projectForm(p) }, 'Edit'),
          p.status === 'active'
            ? h('button', { class: 'btn primary', onclick: () => act(() => api('POST', `/api/projects/${p.id}/finish`), 'Project marked done') }, 'Mark project done')
            : h('button', { class: 'btn', onclick: () => act(() => api('POST', `/api/projects/${p.id}/reopen`), 'Project reopened') }, 'Reopen project'))),
      h('h1', {}, p.name),
      p.description ? h('p', { class: 'desc-full' }, p.description) : null,
      h('div', { class: 'meta' },
        h('div', {}, h('div', { class: 'k' }, 'Owner'), personEl(p.ownerEmail)),
        p.coOwnerEmail ? h('div', {}, h('div', { class: 'k' }, 'Co-owner'), personEl(p.coOwnerEmail)) : null,
        h('div', {}, h('div', { class: 'k' }, 'Due'), p.due ? fmtDate(p.due) : 'No date'),
        p.status === 'done' ? h('div', {}, h('div', { class: 'k' }, 'Status'), h('span', { class: 'badge' }, 'Done')) : null),
      p.links.length ? h('div', { class: 'links' }, p.links.map(linkEl)) : null,
      p.status === 'done' ? null : dueFlags(tasks),
      progress(tasks)),
    h('h2', { class: 'section' }, 'Tasks'),
    open.length ? h('div', { class: 'list' }, openRows) : h('div', { class: 'list' }, h('p', { class: 'empty' }, 'No open tasks.')),
    h('p', {}, h('button', { class: 'btn primary', onclick: () => taskForm(null, { projectId: p.id }) }, 'Add a task')),
    done.length ? h('details', { class: 'done-list' }, h('summary', {}, plural(done.length, 'done task')), h('div', { class: 'list' }, rowsFor(done))) : null,
  ];
}

const linkEl = (l) => h('a', { href: l.url, target: '_blank', rel: 'noopener noreferrer' }, (l.type === 'file' ? '📎 ' : '🔗 ') + (l.label || l.url.replace(/^https?:\/\//, '').slice(0, 50)));

function taskRow(t, { inProject = null, isSub = false, showProject = false } = {}) {
  const parent = t.parentId ? S.tasks.find((x) => x.id === t.parentId) : null;
  const proj = projectById(t.projectId);
  const subtitle = showProject ? [parent ? `Subtask of ${parent.title}` : null, proj?.name].filter(Boolean).join(' · ')
    : [parent && !isSub ? `Subtask of ${parent.title}` : null, inProject && t.projectId !== inProject ? `From ${proj?.name}` : null].filter(Boolean).join(' · ') || null;
  return h('div', { class: `row${isSub ? ' sub' : ''}${t.done ? ' isdone' : ''}` },
    h('input', { type: 'checkbox', checked: t.done, 'aria-label': t.done ? 'Mark not done' : 'Mark done',
      onchange: (e) => act(() => api('POST', `/api/tasks/${t.id}/done`, { done: e.target.checked }), e.target.checked ? 'Done ✓' : 'Reopened') }),
    h('div', { class: 'main' },
      h('div', { class: 'title' }, t.title),
      subtitle ? h('div', { class: 'subtitle' }, subtitle) : null,
      t.notes ? h('div', { class: 'notes' }, t.notes) : null,
      t.links.length ? h('div', { class: 'rlinks' }, t.links.map(linkEl)) : null),
    h('div', { class: 'side' },
      dueBadge(t.due, t.done),
      t.assigneeEmail ? personEl(t.assigneeEmail) : h('span', { class: 'plus' }, 'Unassigned'),
      t.coAssignees.length ? h('span', { class: 'plus' }, '+ ' + t.coAssignees.map((e) => personName(e, { you: false })).join(', ')) : null,
      inProject && !t.parentId && !t.done ? h('button', { class: 'linkbtn', onclick: () => taskForm(null, { projectId: inProject, parentId: t.id }) }, 'Add subtask') : null,
      h('button', { class: 'linkbtn', onclick: () => taskForm(t) }, 'Edit'),
      showProject ? h('button', { class: 'linkbtn', onclick: () => go(`#project/${t.projectId}`) }, 'Open') : null));
}

// ---------- All tasks / My tasks ----------
function taskListPage(kind) {
  const list = (kind === 'mine' ? myOpenTasks() : openTasksActive()).sort(sortByDue);
  const t = today(), week = addDays(t, 7);
  const groups = [
    ['overdue', 'Overdue', list.filter((x) => x.due && x.due < t)],
    ['today', 'Today', list.filter((x) => x.due === t)],
    ['soon', 'Next 7 days', list.filter((x) => x.due > t && x.due <= week)],
    ['later', 'Later', list.filter((x) => x.due > week)],
    ['none', 'No due date', list.filter((x) => !x.due)],
  ];
  return [
    h('h1', { class: 'page-h' }, kind === 'mine' ? 'My tasks' : 'All tasks by due date'),
    h('p', { class: 'lead' }, kind === 'mine'
      ? `${plural(list.length, 'open task')} where you're the owner or a co-owner, across every project.`
      : `${plural(list.length, 'open task')} across every active project you can see, soonest first.`),
    list.length ? null : h('div', { class: 'list' }, h('p', { class: 'empty' }, kind === 'mine' ? 'Nothing on your plate. 🎉' : 'No open tasks.')),
    groups.filter((g) => g[2].length).map(([k, label, items]) => [
      h('div', { class: `group-h ${k}` }, `${label} · ${items.length}`),
      h('div', { class: 'list' }, items.map((x) => taskRow(x, { showProject: true }))),
    ]),
  ];
}

// ---------- Notifications ----------
function prefsPage() {
  const p = { ...S.prefs };
  const days = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
  const pref = (key, title, text, extra) => h('div', { class: 'pref' },
    h('input', { type: 'checkbox', id: `pf-${key}`, checked: p[key], onchange: (e) => (p[key] = e.target.checked) }),
    h('label', { class: 'txt', for: `pf-${key}` }, h('b', {}, title), h('span', {}, text)),
    extra || null);
  return [
    h('h1', { class: 'page-h' }, 'Notifications'),
    h('p', { class: 'lead prefs' }, 'Choose which emails you want. These settings are yours alone and cover work you own or co-own. Everything is off until you turn it on.'),
    h('div', { class: 'panel prefs' },
      pref('daily', 'Daily task list', 'Weekday mornings around 8: your open tasks, overdue first. Skipped when you have none.'),
      pref('weekly', 'Weekly list', "One morning a week: what's overdue and what's due in the next seven days. Replaces the daily list that day.",
        h('select', { onchange: (e) => (p.weeklyDay = e.target.value) }, days.map((d) => h('option', { value: d, selected: p.weeklyDay === d }, d)))),
      pref('dueReminder', 'Reminder before something is due', 'A morning heads-up on your tasks and on projects you own or co-own.',
        h('select', { onchange: (e) => (p.dueLeadDays = Number(e.target.value)) }, [[0, 'Same day'], [1, '1 day before'], [2, '2 days before'], [3, '3 days before'], [7, '1 week before']].map(([v, l]) => h('option', { value: v, selected: p.dueLeadDays === v }, l)))),
      pref('onAssign', 'When a task is assigned to me', "Sent right away when someone else makes you a task's owner or co-owner.")),
    h('p', {}, h('button', { class: 'btn primary', onclick: () => act(() => api('PUT', '/api/prefs', p), 'Settings saved') }, 'Save my settings')),
    h('h2', { class: 'section' }, 'Your name'),
    h('p', { class: 'lead' }, `Teammates see you as ${personName(S.me.email, { you: false })}. Emails go to ${S.me.email}.`),
    h('p', {}, h('button', { class: 'btn', onclick: () => nameForm(false) }, 'Change name')),
  ];
}

// ---------- Claude access ----------
let freshToken = null;
function claudePage() {
  const box = h('div', { class: 'list tokens' }, h('p', { class: 'empty' }, 'Loading…'));
  api('GET', '/api/tokens').then((rows) => {
    box.replaceChildren(...(rows.length ? rows.map((r) => h('div', { class: 'row' },
      h('div', { class: 'main' }, h('div', { class: 'title' }, r.label), h('div', { class: 'subtitle' }, `Created ${new Date(r.createdAt).toLocaleDateString()} · ${r.lastUsedAt ? 'last used ' + new Date(r.lastUsedAt).toLocaleString() : 'never used'}`)),
      h('button', { class: 'btn small danger', onclick: () => confirmDlg('Revoke this key?', 'Anything using it stops working right away.', 'Revoke', () => act(() => api('DELETE', `/api/tokens/${r.id}`), 'Key revoked').then(paint)) }, 'Revoke')))
      : [h('p', { class: 'empty' }, 'No keys yet.')]));
  }).catch((e) => box.replaceChildren(h('p', { class: 'empty' }, e.message)));
  return [
    h('h1', { class: 'page-h' }, 'Claude access'),
    h('p', { class: 'lead prefs' }, 'A key lets Claude read and update the board as you (the "cp-work" skill). It can do what you can do here, nothing more. Keep it private, and revoke it if it leaks.'),
    freshToken ? h('div', { class: 'panel prefs' }, h('b', {}, 'Your new key (shown once):'), h('code', { class: 'secret' }, freshToken),
      h('p', { class: 'hint' }, 'Save it on your Mac with:'), h('code', { class: 'secret' }, `mkdir -p ~/.config/cp-work && printf %s '${freshToken}' > ~/.config/cp-work/token && chmod 600 ~/.config/cp-work/token`)) : null,
    box,
    h('p', {}, h('button', { class: 'btn primary', onclick: async () => {
      const label = prompt('Name this key (e.g. "Claude on my MacBook")', 'Claude');
      if (label === null) return;
      try { freshToken = (await api('POST', '/api/tokens', { label })).token; paint(); } catch (e) { toast(e.message, true); }
    } }, 'Create a key')),
  ];
}

// ---------- dialogs ----------
function openDialog(title, body, foot, onsubmit) {
  const form = h('form', { method: 'dialog', onsubmit: async (e) => { e.preventDefault(); try { await onsubmit(form); dlg.close(); } catch {} } },
    h('div', { class: 'dh' }, h('h2', {}, title), h('button', { type: 'button', class: 'x', 'aria-label': 'Close', onclick: () => dlg.close() }, '×')),
    body, h('div', { class: 'dfoot' }, foot));
  dlg.replaceChildren(form);
  dlg.showModal();
  setTimeout(() => form.querySelector('input[type=text], input[type=email], textarea')?.focus(), 30);
  return form;
}
const field = (label, input) => h('label', { class: 'field' }, h('span', {}, label), input);

function confirmDlg(title, text, verb, fn) {
  openDialog(title, h('p', {}, text), [h('button', { class: 'btn danger', type: 'submit' }, verb), h('button', { class: 'btn', type: 'button', onclick: () => dlg.close() }, 'Cancel')], fn);
}

function nameForm(first) {
  const input = h('input', { type: 'text', required: true, maxlength: 60, value: S.me.name || '', placeholder: 'First name is fine' });
  openDialog(first ? 'Welcome! What should teammates call you?' : 'Change your name',
    field('Your name', input),
    [h('button', { class: 'btn primary', type: 'submit' }, 'Save'), first ? null : h('button', { class: 'btn', type: 'button', onclick: () => dlg.close() }, 'Cancel')],
    () => act(() => api('POST', '/api/me/name', { name: input.value }), 'Name saved'));
}

// person picker — resolves to an email, '' for "nobody", or null if cancelled (returns via callback)
function pickPerson(title, { allowNone = false, exclude = [] } = {}) {
  return new Promise((resolve) => {
    const prev = [...dlg.childNodes];
    const restore = (v) => { dlg.replaceChildren(...prev); resolve(v); };
    const email = h('input', { type: 'email', placeholder: 'name@pghcitypaper.com' });
    const name = h('input', { type: 'text', placeholder: 'Their name (optional)' });
    const list = h('div', { class: 'people-list' },
      allowNone ? h('button', { type: 'button', onclick: () => restore('') }, h('span', { class: 'av' }, '–'), 'Nobody') : null,
      S.people.filter((p) => !exclude.includes(p.email)).map((p) => h('button', { type: 'button', onclick: () => restore(p.email) }, h('span', { class: 'av' }, initial(p.email)), personName(p.email), h('span', { class: 'em' }, p.email))));
    const form = h('form', { onsubmit: async (e) => {
      e.preventDefault();
      try { const p = await api('POST', '/api/people', { email: email.value, name: name.value }); S = await api('GET', '/api/state'); restore(p.email); } catch (err) { toast(err.message, true); }
    } },
      h('div', { class: 'dh' }, h('h2', {}, title), h('button', { type: 'button', class: 'x', onclick: () => restore(null) }, '×')),
      list,
      h('div', { class: 'field' }, h('span', {}, 'Someone new'), h('div', { class: 'two' }, email, name)),
      h('div', { class: 'dfoot' }, h('button', { class: 'btn', type: 'submit' }, 'Add person'), h('span', { class: 'spacer' }), h('button', { class: 'btn', type: 'button', onclick: () => restore(null) }, 'Back')));
    dlg.replaceChildren(form);
  });
}

function linksEditor(initial) {
  const items = [...initial];
  const box = h('div', { class: 'linkitems' });
  const draw = () => box.replaceChildren(...items.map((l, i) => h('div', {}, linkEl(l), h('button', { type: 'button', class: 'linkbtn', onclick: () => { items.splice(i, 1); draw(); } }, 'Remove'))));
  draw();
  const url = h('input', { type: 'url', placeholder: 'Paste a link' });
  const label = h('input', { type: 'text', placeholder: 'Label (optional)' });
  const file = h('input', { type: 'file', hidden: true, onchange: async () => {
    const f = file.files[0]; if (!f) return;
    const fd = new FormData(); fd.append('file', f);
    try { items.push(await api('POST', '/api/files', fd)); draw(); toast('File attached'); } catch (e) { toast(e.message, true); }
    file.value = '';
  } });
  const addLink = () => {
    let u = url.value.trim(); if (!u) return;
    if (!/^https?:\/\//i.test(u)) u = 'https://' + u;
    items.push({ type: 'link', url: u, label: label.value.trim() || undefined }); url.value = ''; label.value = ''; draw();
  };
  url.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); addLink(); } });
  const el = h('div', { class: 'field' }, h('span', {}, 'Links and files'), box,
    h('div', { class: 'linkedit' }, url, label, h('button', { type: 'button', class: 'btn', onclick: addLink }, 'Add link')),
    h('div', {}, h('button', { type: 'button', class: 'btn', onclick: () => file.click() }, 'Attach a file'), file));
  return { el, get: () => { if (url.value.trim()) addLink(); return items; } };
}

function projectForm(p) {
  const st = { owner: p?.ownerEmail || S.me.email, co: p?.coOwnerEmail || '' };
  const name = h('input', { type: 'text', required: true, maxlength: 200, value: p?.name || '' });
  const desc = h('textarea', { maxlength: 5000 }, p?.description || '');
  const cats = [...new Set([...S.categories.map((c) => c.name), ...S.projects.map((x) => x.category)].filter(Boolean))];
  const cat = h('select', { required: true }, h('option', { value: '' }, 'Choose a category'), cats.map((c) => h('option', { value: c, selected: p?.category === c }, c)));
  const due = h('input', { type: 'date', value: p?.due || '' });
  const priv = h('input', { type: 'checkbox', checked: !!p?.private });
  const ownerBtn = h('button', { type: 'button', class: 'pickbtn' });
  const coBtn = h('button', { type: 'button', class: 'pickbtn' });
  const drawPeople = () => {
    ownerBtn.replaceChildren(personEl(st.owner));
    coBtn.className = 'pickbtn' + (st.co ? '' : ' empty');
    coBtn.replaceChildren(st.co ? personEl(st.co) : 'Add a co-owner (optional)');
  };
  ownerBtn.onclick = async () => { const v = await pickPerson('Project owner'); if (v) st.owner = v; drawPeople(); };
  coBtn.onclick = async () => { const v = await pickPerson('Co-owner', { allowNone: true, exclude: [st.owner] }); if (v !== null) st.co = v; drawPeople(); };
  drawPeople();
  const links = linksEditor(p?.links || []);
  openDialog(p ? 'Edit project' : 'New project',
    [field('Project name', name), field('Description', desc),
      h('div', { class: 'two' }, field('Category', cat), field('Due date', due)),
      h('div', { class: 'two' }, h('div', { class: 'field' }, h('span', {}, 'Owner'), ownerBtn), h('div', { class: 'field' }, h('span', {}, 'Co-owner'), coBtn)),
      h('label', { class: 'check' }, priv, h('span', {}, h('b', {}, 'Private'), ' Only the owner and co-owner can see this project and its tasks.')),
      links.el],
    [h('button', { class: 'btn primary', type: 'submit' }, p ? 'Save changes' : 'Create project'),
      h('button', { class: 'btn', type: 'button', onclick: () => dlg.close() }, 'Cancel'),
      h('span', { class: 'spacer' }),
      p ? h('button', { class: 'btn danger', type: 'button', onclick: () => confirmDlg('Delete this project?', `"${p.name}" and its tasks will be removed from the board.`, 'Delete project', () => act(() => api('DELETE', `/api/projects/${p.id}`), 'Project deleted').then(() => go('#projects'))) }, 'Delete') : null],
    async () => {
      const payload = { name: name.value, description: desc.value, category: cat.value, due: due.value || null, ownerEmail: st.owner, coOwnerEmail: st.co || null, private: priv.checked, links: links.get() };
      const saved = await act(() => (p ? api('PATCH', `/api/projects/${p.id}`, payload) : api('POST', '/api/projects', payload)), p ? 'Project saved' : 'Project created');
      if (!p) go(`#project/${saved.id}`);
    });
}

function taskForm(t, { projectId, parentId } = {}) {
  const pid = t?.projectId || projectId;
  const st = { owner: t ? t.assigneeEmail || '' : S.me.email, co: [...(t?.coAssignees || [])] };
  const title = h('input', { type: 'text', required: true, maxlength: 500, value: t?.title || '' });
  const due = h('input', { type: 'date', value: t?.due || '' });
  const notes = h('textarea', { maxlength: 5000, placeholder: 'Optional', style: 'min-height:60px' }, t?.notes || '');
  const ownerBtn = h('button', { type: 'button', class: 'pickbtn', style: 'min-height:42px' });
  const coBox = h('div', { class: 'cochips' });
  const draw = () => {
    ownerBtn.replaceChildren(st.owner ? personEl(st.owner) : 'Nobody');
    coBox.replaceChildren(...st.co.map((e, i) => h('span', { class: 'chip' }, personEl(e), h('button', { type: 'button', 'aria-label': 'Remove', onclick: () => { st.co.splice(i, 1); draw(); } }, '×'))),
      h('button', { type: 'button', class: 'btn', onclick: async () => { const v = await pickPerson('Add a co-owner', { exclude: [st.owner, ...st.co] }); if (v) st.co.push(v); draw(); } }, 'Add co-owner'));
  };
  ownerBtn.onclick = async () => { const v = await pickPerson('Task owner', { allowNone: true }); if (v !== null) { st.owner = v; st.co = st.co.filter((e) => e !== v); } draw(); };
  draw();
  const others = S.projects.filter((p) => p.id !== pid && (isActive(p) || t?.alsoIn.includes(p.id))).sort((a, b) => a.name.localeCompare(b.name));
  const also = new Set(t?.alsoIn || []);
  const checklist = h('div', { class: 'checklist' }, others.length ? others.map((p) => h('label', { class: 'check' },
    h('input', { type: 'checkbox', checked: also.has(p.id), onchange: (e) => (e.target.checked ? also.add(p.id) : also.delete(p.id)) }), p.name)) : h('span', { class: 'hint' }, 'No other projects.'));
  const links = linksEditor(t?.links || []);
  const parent = (t?.parentId || parentId) ? S.tasks.find((x) => x.id === (t?.parentId || parentId)) : null;
  openDialog(t ? 'Edit task' : parent ? 'Add a subtask' : 'Add a task',
    [parent ? h('p', { class: 'hint', style: 'margin:0' }, `Subtask of “${parent.title}”`) : null,
      field('Task', title),
      h('div', { class: 'two' }, h('div', { class: 'field' }, h('span', {}, 'Owner'), ownerBtn), field('Due date', due)),
      h('div', { class: 'field' }, h('span', {}, 'Co-owners'), coBox),
      h('div', { class: 'field' }, h('span', {}, 'Also show on these projects'), checklist, h('span', { class: 'hint' }, "It's one task. Changes and completion show on every project it's on.")),
      field('Notes', notes),
      links.el],
    [h('button', { class: 'btn primary', type: 'submit' }, t ? 'Save changes' : 'Add task'),
      h('button', { class: 'btn', type: 'button', onclick: () => dlg.close() }, 'Cancel'),
      h('span', { class: 'spacer' }),
      t ? h('button', { class: 'btn danger', type: 'button', onclick: () => confirmDlg('Delete this task?', `"${t.title}"${S.tasks.some((k) => k.parentId === t.id) ? ' and its subtasks' : ''} will be removed.`, 'Delete task', () => act(() => api('DELETE', `/api/tasks/${t.id}`), 'Task deleted')) }, 'Delete task') : null],
    async () => {
      const payload = { projectId: pid, title: title.value, due: due.value || null, assigneeEmail: st.owner || null, coAssignees: st.co, alsoIn: [...also], links: links.get(), notes: notes.value };
      if (!t && parentId) payload.parentId = parentId;
      await act(() => (t ? api('PATCH', `/api/tasks/${t.id}`, payload) : api('POST', '/api/tasks', payload)), t ? 'Task saved' : 'Task added');
    });
}

// ---------- header wiring ----------
document.querySelectorAll('nav.tabs button').forEach((b) => b.addEventListener('click', () => go('#' + b.dataset.view)));
$('#brand').addEventListener('click', () => go('#projects'));
$('#new-project').addEventListener('click', () => projectForm(null));
$('#acct-btn').addEventListener('click', (e) => { e.stopPropagation(); $('#acct-menu').hidden = !$('#acct-menu').hidden; });
document.addEventListener('click', () => ($('#acct-menu').hidden = true));
$('#acct-menu').addEventListener('click', async (e) => {
  const a = e.target.closest('button')?.dataset.act;
  if (a === 'name') nameForm(false);
  if (a === 'claude') go('#claude');
  if (a === 'logout') { await fetch('/auth/logout', { method: 'POST', headers: { 'x-cpw': '1' } }); location.href = '/'; }
});

// Keep the board fresh while it's open: re-read every minute and on returning to the tab.
setInterval(() => { if (document.visibilityState === 'visible' && !dlg.open) refresh().catch(() => {}); }, 60_000);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && !dlg.open) refresh().catch(() => {}); });

route();
refresh().catch((e) => { main.replaceChildren(h('p', { class: 'empty' }, `Could not load the board: ${e.message}`)); });
