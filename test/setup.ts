// Shared test setup: every test file runs in its own process (node --test), so
// this points the app at a fresh throwaway data folder BEFORE any server module
// is imported (db.ts opens the database at import time). Never point tests at
// the live board's data.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.CPW_DATA_DIR = mkdtempSync(join(tmpdir(), 'cpw-test-'));
delete process.env.CPW_DB;
process.env.CPW_NO_SERVER = '1'; // import the app without listening on a port
process.env.MAIL_ENABLED = '0'; // a real .env must never make tests send email
process.env.PUBLIC_URL = 'http://127.0.0.1:3399'; // plain http → cookie name cpw_session
process.env.ALLOWED_DOMAIN = 'pghcitypaper.com';

export const ME = 'alex@pghcitypaper.com';
export const OTHER = 'sam@pghcitypaper.com';
export const THIRD = 'jordan@pghcitypaper.com';
