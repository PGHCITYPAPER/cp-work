# Reuse inventory

> **GENERATED — do not hand-edit.** Regenerate with
> `node scripts/generate-inventory.mjs`; CI fails when this file is stale.
> This is the repo's reuse surface (59 exported symbols). **Consult it —
> and grep — before writing a new helper, service, or class** (plan template's
> *Reuse audit* field; PR template's *Reuse* section). A symbol without a
> summary is missing its doc comment — add one where it's defined.

### `server/auth.ts`

| Symbol | Kind | Summary |
|---|---|---|
| `ALLOWED_DOMAIN` | const |  |
| `PUBLIC_URL` | const |  |
| `REDIRECT_URI` | const |  |
| `SESSION_COOKIE` | const |  |
| `SESSION_DAYS` | const |  |
| `sha256` | const |  |
| `authConfigured` | function |  |
| `startLogin` | function | Returns the Google URL plus the values the callback must see again (kept in a short-lived cookie). |
| `safeNext` | function |  |
| `Identity` | type |  |
| `finishLogin` | function |  |
| `createSession` | function |  |
| `sessionEmail` | function |  |
| `endSession` | function |  |
| `TOKEN_PREFIX` | const | API tokens (for the Claude skill / CLI) ---------- |
| `createApiToken` | function |  |
| `apiTokenEmail` | function |  |
| `listApiTokens` | function |  |
| `revokeApiToken` | function |  |
| `pruneSessions` | function |  |

### `server/backup.ts`

| Symbol | Kind | Summary |
|---|---|---|
| `runBackup` | function |  |

### `server/board.ts`

| Symbol | Kind | Summary |
|---|---|---|
| `Link` | type |  |
| `Project` | type |  |
| `Task` | type |  |
| `Person` | type |  |
| `Prefs` | type |  |
| `BoardError` | class |  |
| `canSeeProject` | const |  |
| `normEmail` | function | validation helpers ---------- |
| `getProject` | function | reads ---------- |
| `getTask` | function |  |
| `getPerson` | function |  |
| `getPrefs` | function |  |
| `getState` | function |  |
| `todayInNY` | function |  |
| `signedIn` | function | people ---------- |
| `saveName` | function |  |
| `addPerson` | function |  |
| `saveProject` | function | projects ---------- |
| `setProjectStatus` | function |  |
| `deleteProject` | function |  |
| `saveTask` | function | tasks ---------- |
| `setTaskDone` | function |  |
| `deleteTask` | function |  |
| `savePrefs` | function | prefs ---------- |
| `findProjects` | function | lookup helpers for the skill/CLI ---------- |

### `server/db.ts`

| Symbol | Kind | Summary |
|---|---|---|
| `DATA_DIR` | const |  |
| `DB_PATH` | const |  |
| `FILES_DIR` | const |  |
| `BACKUP_DIR` | const |  |
| `db` | const |  |
| `nowIso` | const |  |
| `newId` | const |  |
| `tx` | function |  |
| `logActivity` | function |  |
| `DEFAULT_CATEGORIES` | const |  |

### `server/notify.ts`

| Symbol | Kind | Summary |
|---|---|---|
| `deliver` | function |  |
| `morningRun` | function |  |
| `notifyAssigned` | function |  |
