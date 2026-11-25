// Google sign-in, the same way the CRM does it: authorization code + PKCE, then we verify the ID
// token ourselves (Google's JWKS, iss, aud, exp) and trust only the SIGNED `hd` claim — the `hd`
// request parameter is a UI hint anyone can strip. Sessions are random tokens stored hashed.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { db, nowIso, newId } from './db.ts';

const CLIENT_ID = process.env.GOOGLE_CLIENT_ID || '';
const CLIENT_SECRET = process.env.GOOGLE_CLIENT_SECRET || '';
export const ALLOWED_DOMAIN = (process.env.ALLOWED_DOMAIN || 'pghcitypaper.com').toLowerCase();
export const PUBLIC_URL = (process.env.PUBLIC_URL || 'https://work.pghcitypaper.com').replace(/\/$/, '');
export const REDIRECT_URI = `${PUBLIC_URL}/auth/callback`;
export const SESSION_COOKIE = PUBLIC_URL.startsWith('https://') ? '__Host-cpw_session' : 'cpw_session';
export const SESSION_DAYS = 30;

const jwks = createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs'));
const b64url = (b: Buffer) => b.toString('base64url');
export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

export function authConfigured() { return !!(CLIENT_ID && CLIENT_SECRET); }

/** Returns the Google URL plus the values the callback must see again (kept in a short-lived cookie). */
export function startLogin(next: string) {
  const verifier = b64url(randomBytes(32));
  const state = b64url(randomBytes(16));
  const u = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  u.searchParams.set('client_id', CLIENT_ID);
  u.searchParams.set('redirect_uri', REDIRECT_URI);
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('scope', 'openid email profile');
  u.searchParams.set('state', state);
  u.searchParams.set('code_challenge', b64url(createHash('sha256').update(verifier).digest()));
  u.searchParams.set('code_challenge_method', 'S256');
  u.searchParams.set('hd', ALLOWED_DOMAIN);
  u.searchParams.set('prompt', 'select_account');
  return { url: u.toString(), cookie: JSON.stringify({ state, verifier, next: safeNext(next) }) };
}

export function safeNext(raw: unknown): string {
  const s = typeof raw === 'string' ? raw : '/';
  return s.startsWith('/') && !s.startsWith('//') && !s.startsWith('/\\') ? s : '/';
}

export type Identity = { email: string; name: string | null };

export async function finishLogin(code: string, state: string, cookieRaw: string | undefined): Promise<{ who: Identity; next: string }> {
  let saved: { state: string; verifier: string; next: string };
  try { saved = JSON.parse(cookieRaw || ''); } catch { throw new Error('Sign-in expired. Please try again.'); }
  const a = Buffer.from(saved.state || ''), b = Buffer.from(state || '');
  if (!a.length || a.length !== b.length || !timingSafeEqual(a, b)) throw new Error('Sign-in state did not match. Please try again.');

  const resp = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code, client_id: CLIENT_ID, client_secret: CLIENT_SECRET, redirect_uri: REDIRECT_URI,
      grant_type: 'authorization_code', code_verifier: saved.verifier,
    }),
  });
  const json = (await resp.json()) as { id_token?: string; error?: string; error_description?: string };
  if (!resp.ok || !json.id_token) throw new Error(`Google sign-in failed: ${json.error_description || json.error || resp.status}`);

  const { payload } = await jwtVerify(json.id_token, jwks, {
    issuer: ['https://accounts.google.com', 'accounts.google.com'],
    audience: CLIENT_ID,
  });
  const p = payload as { email?: string; email_verified?: boolean | string; hd?: string; name?: string; given_name?: string };
  const email = String(p.email || '').toLowerCase();
  const verified = p.email_verified === true || p.email_verified === 'true';
  if (!email || !verified) throw new Error('Google did not confirm that email address.');
  if ((p.hd || '').toLowerCase() !== ALLOWED_DOMAIN || !email.endsWith('@' + ALLOWED_DOMAIN)) {
    throw new Error(`Only @${ALLOWED_DOMAIN} Google accounts can use the project board. You signed in as ${email}.`);
  }
  return { who: { email, name: p.given_name || p.name || null }, next: safeNext(saved.next) };
}

export function createSession(email: string, userAgent: string | undefined): string {
  const token = b64url(randomBytes(32));
  const now = new Date();
  const expires = new Date(now.getTime() + SESSION_DAYS * 864e5);
  db.prepare('INSERT INTO sessions (token_hash, email, created_at, expires_at, user_agent) VALUES (?,?,?,?,?)')
    .run(sha256(token), email, now.toISOString(), expires.toISOString(), (userAgent || '').slice(0, 300));
  return token;
}

export function sessionEmail(token: string | undefined): string | null {
  if (!token) return null;
  const r = db.prepare('SELECT email, expires_at FROM sessions WHERE token_hash = ?').get(sha256(token)) as any;
  if (!r || r.expires_at < nowIso()) return null;
  return r.email;
}

export function endSession(token: string | undefined) {
  if (token) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha256(token));
}

// ---------- API tokens (for the Claude skill / CLI) ----------
export const TOKEN_PREFIX = 'cpw_';

export function createApiToken(email: string, label: string) {
  const token = TOKEN_PREFIX + b64url(randomBytes(30));
  const id = newId('at');
  db.prepare('INSERT INTO api_tokens (id, email, label, token_hash, created_at) VALUES (?,?,?,?,?)')
    .run(id, email, label.slice(0, 80) || 'Claude', sha256(token), nowIso());
  return { id, token };
}

export function apiTokenEmail(token: string | undefined): string | null {
  if (!token || !token.startsWith(TOKEN_PREFIX)) return null;
  const r = db.prepare('SELECT id, email FROM api_tokens WHERE token_hash = ? AND revoked_at IS NULL').get(sha256(token)) as any;
  if (!r) return null;
  db.prepare('UPDATE api_tokens SET last_used_at = ? WHERE id = ?').run(nowIso(), r.id);
  return r.email;
}

export function listApiTokens(email: string) {
  return db.prepare('SELECT id, label, created_at AS createdAt, last_used_at AS lastUsedAt FROM api_tokens WHERE email = ? AND revoked_at IS NULL ORDER BY created_at DESC').all(email);
}

export function revokeApiToken(email: string, id: string) {
  const r = db.prepare('UPDATE api_tokens SET revoked_at = ? WHERE id = ? AND email = ? AND revoked_at IS NULL').run(nowIso(), id, email);
  return r.changes > 0;
}

export function pruneSessions() {
  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(nowIso());
}
