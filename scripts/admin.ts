// Local admin for cp-work (runs on the Mac that hosts it; touches the database directly).
//   npm run admin -- token <email> [label]     create an API key for the Claude skill
//   npm run admin -- tokens <email>            list someone's keys
//   npm run admin -- revoke <email> <id>       revoke a key
//   npm run admin -- session <email>           print a session cookie value (local testing only)
//   npm run admin -- backup                    take a backup now
process.env.CPW_NO_SERVER = '1';
const { createApiToken, listApiTokens, revokeApiToken, createSession, ALLOWED_DOMAIN } = await import('../server/auth.ts');
const { signedIn } = await import('../server/board.ts');
const { runBackup } = await import('../server/backup.ts');

const [cmd, a, b] = process.argv.slice(2);
const mustEmail = (e?: string) => {
  const v = (e || '').toLowerCase();
  if (!v.endsWith('@' + ALLOWED_DOMAIN)) { console.error(`need an @${ALLOWED_DOMAIN} email`); process.exit(2); }
  return v;
};
switch (cmd) {
  case 'token': { const e = mustEmail(a); signedIn(e); const t = createApiToken(e, b || 'Claude'); console.log(t.token); break; }
  case 'tokens': console.table(listApiTokens(mustEmail(a))); break;
  case 'revoke': console.log(revokeApiToken(mustEmail(a), b || '') ? 'revoked' : 'no such key'); break;
  case 'session': { const e = mustEmail(a); signedIn(e); console.log(createSession(e, 'admin-cli')); break; }
  case 'backup': console.log(runBackup(true)); break;
  default: console.error('commands: token, tokens, revoke, session, backup'); process.exit(2);
}
