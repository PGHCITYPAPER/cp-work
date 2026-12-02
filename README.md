# cp-work — CP Project Board

The City Paper project board at **https://work.pghcitypaper.com**, rebuilt from the Apps Script web app
("CP Project Board", data in the "CP Project Board Data" Sheet) as a local service on the Mac Studio.

- **Stack:** Node 22 + Hono + built-in `node:sqlite`, plain-JS front end (`public/`), no build step.
- **Sign-in:** Google OAuth (code + PKCE), same pattern and OAuth client as the CRM web app. Only accounts
  whose *signed* `hd` claim is `pghcitypaper.com` get in. Sessions last 30 days.
- **Data:** `~/Library/Application Support/CPWork/work.db` (WAL), uploads in `…/CPWork/files/`. Nothing lives
  only in memory. Deletes are soft (rows keep `deleted_at`); every change is in the `activity` table.
- **Backups:** daily `VACUUM INTO` snapshot to `…/CPWork/backups/work-YYYY-MM-DD.db` (30 kept) plus a mirror
  of uploaded files. `npm run backup` takes one now.
- **Email:** the Notifications page (daily list, weekly list, due reminders, on-assign). Sends only when
  `MAIL_ENABLED=1` in `.env` (through google-multi-mcp's `paper` Gmail account); otherwise each message is
  written to `…/CPWork/mail-preview/` and logged in `mail_log`.

## Contributing

Agents and people follow [CLAUDE.md](CLAUDE.md) (the InformUp engineering harness: PR gates, CI with tests and a
coverage ratchet, git hooks, [docs/README.md](docs/README.md) for which doc owns what). `npm test` runs the suite.

## Running

| What | How |
|---|---|
| Web (:3330) | LaunchAgent `com.pghcitypaper.cp-work-web` → `~/Library/Logs/cp-work/web.log` |
| Tunnel | LaunchAgent `com.pghcitypaper.cp-work-tunnel` (tunnel `cp-work`, `deploy/cloudflared-work.yml`) |
| Restart after code changes | `launchctl kickstart -k gui/$(id -u)/com.pghcitypaper.cp-work-web` |
| Health | `curl 127.0.0.1:3330/healthz`; tunnel `curl 127.0.0.1:20261/ready` |

`.env` (gitignored, mode 600): `GOOGLE_CLIENT_ID/SECRET` (the CRM's web client), `PUBLIC_URL`,
`ALLOWED_DOMAIN`, `PORT`, `MAIL_ENABLED`, `CPW_SHEET_ID` (the old board's Sheet, for imports — kept out
of the repo because the Sheet is readable by anyone with its id). The OAuth client must list
`https://work.pghcitypaper.com/auth/callback` as an authorized redirect URI.

## Importing from the old Sheet

```bash
npm run import:sheet              # dry run (needs the login Keychain unlocked for the Google token)
npm run import:sheet -- --apply   # replace projects + tasks with the Sheet's; upsert people + prefs
```

`--apply` refuses once anyone has changed projects/tasks in the new app since the last import (it would
lose those changes) unless `--force`. Ids from the Sheet (`pr…`, `tk…`) are kept.

## Claude skill + CLI

Teammates: hand [TEAM-SETUP.md](TEAM-SETUP.md) to your Claude Code to install the skill and set up the repo.

`bin/cpwork` (symlinked to `~/.local/bin/cpwork`) is a zero-dependency CLI over the JSON API, used by the
`cp-work` skill (`skill/cp-work/SKILL.md`, symlinked into `~/.claude/skills/`). It authenticates with a
per-person API key (`cpw_…`) created in the app under account menu → **Claude access**, stored in
`~/.config/cp-work/token`. On the Studio it talks to `127.0.0.1:3330`; elsewhere to the public host —
which needs a Cloudflare WAF skip rule for `Authorization: Bearer cpw_…` or the bot filter returns 403.

Admin: `npm run admin -- token|tokens|revoke|session|backup …` (see `scripts/admin.ts`).

## API (JSON; session cookie + `X-CPW: 1` header, or `Authorization: Bearer cpw_…`)

`GET /api/state` · `POST /api/me/name` · `POST /api/people` · `POST|PATCH|DELETE /api/projects[/:id]` ·
`POST /api/projects/:id/finish|reopen` · `POST|PATCH|DELETE /api/tasks[/:id]` · `POST /api/tasks/:id/done` ·
`PUT /api/prefs` · `POST /api/files` · `GET /api/activity[?ref=]` · `GET|POST|DELETE /api/tokens`
