import { ME, OTHER, THIRD } from './setup.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { app } = await import('../server/index.ts');
const auth = await import('../server/auth.ts');

const call = (path: string, init: RequestInit & { headers?: Record<string, string> } = {}) =>
  app.request(path, init);
const json = (body: unknown) => ({ body: JSON.stringify(body), headers: { 'content-type': 'application/json' } });
const bearer = (token: string, extra: Record<string, string> = {}) => ({ authorization: `Bearer ${token}`, ...extra });
const cookie = (token: string, extra: Record<string, string> = {}) => ({ cookie: `${auth.SESSION_COOKIE}=${token}`, ...extra });

test('the API refuses requests with no session or key', async () => {
  const r = await call('/api/state');
  assert.equal(r.status, 401);
  assert.deepEqual(await r.json(), { error: 'Not signed in' });
});

test('a made-up or wrong-prefix key is refused', async () => {
  assert.equal((await call('/api/state', { headers: bearer('cpw_not-a-real-key') })).status, 401);
  assert.equal((await call('/api/state', { headers: bearer('crmk_other-app') })).status, 401);
});

test('an API key acts as its owner, and stops working once revoked', async () => {
  const { id, token } = auth.createApiToken(ME, 'test');
  const ok = await call('/api/state', { headers: bearer(token) });
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).me.email, ME);

  assert.ok(auth.revokeApiToken(ME, id));
  assert.equal((await call('/api/state', { headers: bearer(token) })).status, 401);
});

test('someone else cannot revoke your key', async () => {
  const { id, token } = auth.createApiToken(ME, 'test');
  assert.equal(auth.revokeApiToken(OTHER, id), false);
  assert.equal((await call('/api/state', { headers: bearer(token) })).status, 200);
});

test('cookie-authenticated writes need the X-CPW header (cross-site form guard)', async () => {
  const session = auth.createSession(ME, 'test');
  const body = json({ name: 'From a form' });
  const blocked = await call('/api/projects', { method: 'POST', ...body, headers: { ...body.headers, ...cookie(session) } });
  assert.equal(blocked.status, 403);
  const allowed = await call('/api/projects', { method: 'POST', ...body, headers: { ...body.headers, ...cookie(session, { 'x-cpw': '1' }) } });
  assert.equal(allowed.status, 200);
  // Reads don't need it.
  assert.equal((await call('/api/state', { headers: cookie(session) })).status, 200);
});

test('key-authenticated writes do not need X-CPW (the CLI/skill path)', async () => {
  const { token } = auth.createApiToken(ME, 'test');
  const body = json({ name: 'From the skill' });
  const r = await call('/api/projects', { method: 'POST', ...body, headers: { ...body.headers, ...bearer(token) } });
  assert.equal(r.status, 200);
  assert.equal((await r.json()).createdBy, ME);
});

test('new API keys can only be created from the web app, not with another key', async () => {
  const { token } = auth.createApiToken(ME, 'test');
  const body = json({ label: 'escalate' });
  const r = await call('/api/tokens', { method: 'POST', ...body, headers: { ...body.headers, ...bearer(token) } });
  assert.equal(r.status, 403);
});

test('a private project is invisible to an outsider through the API', async () => {
  const mine = auth.createApiToken(ME, 'test').token;
  const theirs = auth.createApiToken(THIRD, 'test').token;
  const body = json({ name: 'Confidential', private: true });
  const p = await (await call('/api/projects', { method: 'POST', ...body, headers: { ...body.headers, ...bearer(mine) } })).json();

  const state = await (await call('/api/state', { headers: bearer(theirs) })).json();
  assert.ok(!state.projects.some((x: { id: string }) => x.id === p.id));
  const patch = json({ name: 'pwned' });
  const r = await call(`/api/projects/${p.id}`, { method: 'PATCH', ...patch, headers: { ...patch.headers, ...bearer(theirs) } });
  assert.equal(r.status, 404);
});

test('board validation errors come back as JSON with their status', async () => {
  const { token } = auth.createApiToken(ME, 'test');
  const body = json({ name: 'Bad owner', ownerEmail: 'someone@gmail.com' });
  const r = await call('/api/projects', { method: 'POST', ...body, headers: { ...body.headers, ...bearer(token) } });
  assert.equal(r.status, 400);
  assert.match((await r.json()).error, /pghcitypaper\.com/);
});

test('an ended session no longer works', async () => {
  const session = auth.createSession(OTHER, 'test');
  assert.equal(auth.sessionEmail(session), OTHER);
  auth.endSession(session);
  assert.equal((await call('/api/state', { headers: cookie(session) })).status, 401);
});

test('uploaded files send signed-out visitors to sign-in, and return to the file after', async () => {
  const r = await call('/files/abc123');
  assert.equal(r.status, 302);
  assert.equal(r.headers.get('location'), '/auth/login?next=%2Ffiles%2Fabc123');
});

test('a signed-in user gets a plain 404 for a missing or malformed file id', async () => {
  const { token } = auth.createApiToken(ME, 'test');
  assert.equal((await call('/files/abc123', { headers: bearer(token) })).status, 404);
  assert.equal((await call('/files/..%2Fwork.db', { headers: bearer(token) })).status, 404);
});

test('safeNext only allows same-site paths after sign-in', () => {
  assert.equal(auth.safeNext('/#mine'), '/#mine');
  assert.equal(auth.safeNext('https://evil.example/'), '/');
  assert.equal(auth.safeNext('//evil.example/'), '/');
});
