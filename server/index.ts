// work.pghcitypaper.com — the City Paper project board.
// Hono on Node, SQLite on disk, Google sign-in limited to pghcitypaper.com.
import { readFileSync, writeFileSync, existsSync, createReadStream, statSync } from 'node:fs';
import { join } from 'node:path';
import { Readable } from 'node:stream';

// Load .env before anything reads process.env.
const envPath = join(import.meta.dirname, '..', '.env');
if (existsSync(envPath)) {
  for (const line of readFileSync(envPath, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

const { Hono } = await import('hono');
const { serve } = await import('@hono/node-server');
const { getCookie, setCookie, deleteCookie } = await import('hono/cookie');
const { db, FILES_DIR, newId, nowIso } = await import('./db.ts');
const auth = await import('./auth.ts');
const board = await import('./board.ts');
const { morningRun, notifyAssigned } = await import('./notify.ts');
const { runBackup } = await import('./backup.ts');

type Env = { Variables: { me: string; via: string } };
const app = new Hono<Env>();
const PUBLIC_DIR = join(import.meta.dirname, '..', 'public');
const secure = auth.PUBLIC_URL.startsWith('https://');
const MAX_UPLOAD = 25 * 1024 * 1024;

app.use('*', async (c, next) => {
  await next();
  c.header('X-Content-Type-Options', 'nosniff');
  c.header('Referrer-Policy', 'same-origin');
  c.header('X-Frame-Options', 'DENY');
  if (!c.res.headers.get('Content-Security-Policy')) {
    c.header('Content-Security-Policy', "default-src 'self'; style-src 'self' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  }
});

app.get('/healthz', (c) => {
  db.prepare('SELECT 1').get();
  return c.json({ ok: true });
});

// ---------- sign-in ----------
app.get('/auth/login', (c) => {
  if (!auth.authConfigured()) return c.text('Google sign-in is not configured (GOOGLE_CLIENT_ID/SECRET).', 500);
  const { url, cookie } = auth.startLogin(c.req.query('next') || '/');
  setCookie(c, 'cpw_oauth', cookie, { httpOnly: true, secure, sameSite: 'Lax', path: '/auth', maxAge: 600 });
  return c.redirect(url);
});

app.get('/auth/callback', async (c) => {
  const err = c.req.query('error');
  if (err) return c.html(page('Sign-in cancelled', `<p>Google said: ${esc(err)}</p><p><a class="btn" href="/auth/login">Try again</a></p>`), 400);
  try {
    const { who, next } = await auth.finishLogin(c.req.query('code') || '', c.req.query('state') || '', getCookie(c, 'cpw_oauth'));
    deleteCookie(c, 'cpw_oauth', { path: '/auth' });
    board.signedIn(who.email);
    const token = auth.createSession(who.email, c.req.header('user-agent'));
    setCookie(c, auth.SESSION_COOKIE, token, { httpOnly: true, secure, sameSite: 'Lax', path: '/', maxAge: auth.SESSION_DAYS * 86400 });
    return c.redirect(next);
  } catch (e) {
    return c.html(page('Could not sign you in', `<p>${esc((e as Error).message)}</p><p><a class="btn" href="/auth/login">Try again</a></p>`), 403);
  }
});

app.post('/auth/logout', (c) => {
  auth.endSession(getCookie(c, auth.SESSION_COOKIE));
  deleteCookie(c, auth.SESSION_COOKIE, { path: '/', secure });
  return c.json({ ok: true });
});

// ---------- who is calling ----------
function identify(c: any): { email: string; via: string } | null {
  const h = c.req.header('authorization') || '';
  if (h.startsWith('Bearer ')) {
    const email = auth.apiTokenEmail(h.slice(7).trim());
    return email ? { email, via: 'api' } : null;
  }
  const email = auth.sessionEmail(getCookie(c, auth.SESSION_COOKIE));
  return email ? { email, via: 'web' } : null;
}

app.use('/api/*', async (c, next) => {
  const who = identify(c);
  if (!who) return c.json({ error: 'Not signed in' }, 401);
  // Cookie-authenticated writes must carry a custom header, which a cross-site form can't send.
  if (who.via === 'web' && c.req.method !== 'GET' && c.req.header('x-cpw') !== '1') return c.json({ error: 'Missing X-CPW header' }, 403);
  c.set('me', who.email);
  c.set('via', who.via);
  await next();
});

app.onError((e, c) => {
  if (e instanceof board.BoardError) return c.json({ error: e.message }, e.status as 400);
  console.error(e);
  return c.json({ error: 'Something went wrong on the server.' }, 500);
});

const body = async (c: any) => { try { return await c.req.json(); } catch { return {}; } };

app.get('/api/state', (c) => c.json(board.getState(c.get('me'))));
app.post('/api/me/name', async (c) => c.json(board.saveName(c.get('me'), (await body(c)).name, c.get('via'))));
app.post('/api/people', async (c) => { const b = await body(c); return c.json(board.addPerson(c.get('me'), b.email, b.name, c.get('via'))); });

app.post('/api/projects', async (c) => c.json(board.saveProject(c.get('me'), await body(c), c.get('via'))));
app.patch('/api/projects/:id', async (c) => c.json(board.saveProject(c.get('me'), await body(c), c.get('via'), c.req.param('id'))));
app.post('/api/projects/:id/finish', (c) => c.json(board.setProjectStatus(c.get('me'), c.req.param('id'), true, c.get('via'))));
app.post('/api/projects/:id/reopen', (c) => c.json(board.setProjectStatus(c.get('me'), c.req.param('id'), false, c.get('via'))));
app.delete('/api/projects/:id', (c) => { board.deleteProject(c.get('me'), c.req.param('id'), c.get('via')); return c.json({ ok: true }); });

app.post('/api/tasks', async (c) => {
  const { task, newlyAssigned } = board.saveTask(c.get('me'), await body(c), c.get('via'));
  void notifyAssigned(c.get('me'), newlyAssigned, task);
  return c.json(task);
});
app.patch('/api/tasks/:id', async (c) => {
  const { task, newlyAssigned } = board.saveTask(c.get('me'), await body(c), c.get('via'), c.req.param('id'));
  void notifyAssigned(c.get('me'), newlyAssigned, task);
  return c.json(task);
});
app.post('/api/tasks/:id/done', async (c) => {
  const b = await body(c);
  return c.json(board.setTaskDone(c.get('me'), c.req.param('id'), b.done !== false, c.get('via')));
});
app.delete('/api/tasks/:id', (c) => { board.deleteTask(c.get('me'), c.req.param('id'), c.get('via')); return c.json({ ok: true }); });

app.put('/api/prefs', async (c) => c.json(board.savePrefs(c.get('me'), await body(c), c.get('via'))));

app.get('/api/activity', (c) => {
  const ref = c.req.query('ref');
  const rows = ref
    ? db.prepare('SELECT at, actor, via, action, kind, ref_id AS refId, detail FROM activity WHERE ref_id = ? ORDER BY id DESC LIMIT 100').all(ref)
    : db.prepare('SELECT at, actor, via, action, kind, ref_id AS refId, detail FROM activity ORDER BY id DESC LIMIT 100').all();
  // Only show activity for things this person can see.
  const s = board.getState(c.get('me'));
  const visible = new Set([...s.projects.map((p) => p.id), ...s.tasks.map((t) => t.id), c.get('me')]);
  return c.json((rows as any[]).filter((r) => r.kind === 'person' || visible.has(r.refId)));
});

app.get('/api/tokens', (c) => c.json(auth.listApiTokens(c.get('me'))));
app.post('/api/tokens', async (c) => {
  if (c.get('via') !== 'web') return c.json({ error: 'Create tokens from the web app' }, 403);
  const label = String((await body(c)).label || 'Claude').trim();
  return c.json(auth.createApiToken(c.get('me'), label));
});
app.delete('/api/tokens/:id', (c) => c.json({ ok: auth.revokeApiToken(c.get('me'), c.req.param('id')) }));

// ---------- files ----------
app.post('/api/files', async (c) => {
  const len = Number(c.req.header('content-length') || 0);
  if (len > MAX_UPLOAD + 1024 * 64) return c.json({ error: 'Files can be up to 25 MB' }, 413);
  const form = await c.req.parseBody();
  const f = form.file;
  if (!(f instanceof File)) return c.json({ error: 'No file' }, 400);
  if (f.size > MAX_UPLOAD) return c.json({ error: 'Files can be up to 25 MB' }, 413);
  const id = newId('f') + newId('');
  writeFileSync(join(FILES_DIR, id), Buffer.from(await f.arrayBuffer()));
  const name = (f.name || 'file').replace(/[\r\n"]/g, '').slice(0, 200);
  db.prepare('INSERT INTO files (id, name, mime, size, uploaded_by, created_at) VALUES (?,?,?,?,?,?)')
    .run(id, name, f.type || 'application/octet-stream', f.size, c.get('me'), nowIso());
  return c.json({ type: 'file', url: `/files/${id}`, label: name, size: f.size });
});

app.get('/files/:id', (c) => {
  const who = identify(c);
  if (!who) return c.redirect(`/auth/login?next=${encodeURIComponent(c.req.path)}`);
  const id = c.req.param('id');
  const meta = /^[a-z0-9]+$/.test(id) ? (db.prepare('SELECT * FROM files WHERE id = ?').get(id) as any) : null;
  const path = meta && join(FILES_DIR, id);
  if (!meta || !existsSync(path)) return c.text('Not found', 404);
  const inline = /^(image\/(png|jpeg|gif|webp)|application\/pdf)$/.test(meta.mime);
  return new Response(Readable.toWeb(createReadStream(path)) as any, {
    headers: {
      'Content-Type': meta.mime,
      'Content-Length': String(statSync(path).size),
      'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename="${meta.name}"`,
      'Content-Security-Policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox",
      'Cache-Control': 'private, max-age=86400',
    },
  });
});

// ---------- the app ----------
const STATIC: Record<string, string> = { '/app.js': 'application/javascript', '/app.css': 'text/css', '/favicon.svg': 'image/svg+xml' };
for (const [p, type] of Object.entries(STATIC)) {
  app.get(p, (c) => {
    const f = join(PUBLIC_DIR, p.slice(1));
    return c.body(readFileSync(f), 200, { 'Content-Type': type, 'Cache-Control': 'no-cache' });
  });
}
app.get('/', (c) => {
  if (!identify(c)) {
    return c.html(page('CP Project Board', `<p>The City Paper project board. Sign in with your @${auth.ALLOWED_DOMAIN} Google account.</p><p><a class="btn" href="/auth/login">Sign in with Google</a></p>`));
  }
  return c.body(readFileSync(join(PUBLIC_DIR, 'index.html')), 200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
});

function esc(s: string) { return s.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]!)); }
function page(title: string, inner: string) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>
<link rel="icon" href="/favicon.svg"><link rel="stylesheet" href="/app.css"></head>
<body><main class="gate"><h1>${esc(title)}</h1>${inner}</main></body></html>`;
}

// ---------- background jobs ----------
function nyParts(d = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', hourCycle: 'h23', minute: 'numeric' })
    .formatToParts(d).map((x) => [x.type, x.value]));
  return { hour: Number(p.hour), minute: Number(p.minute) };
}
async function tick() {
  try {
    const { hour } = nyParts();
    runBackup(); // once a day; no-op if today's backup exists
    auth.pruneSessions();
    if (hour >= 8 && hour < 12) await morningRun();
  } catch (e) {
    console.error('background job failed', e);
  }
}

if (process.env.CPW_NO_SERVER !== '1') {
  const port = Number(process.env.PORT || 3330);
  serve({ fetch: app.fetch, port, hostname: process.env.HOST || '127.0.0.1' }, () => console.log(`cp-work listening on http://127.0.0.1:${port} (public ${auth.PUBLIC_URL})`));
  setTimeout(tick, 5_000);
  setInterval(tick, 10 * 60_000);
}

export { app };
