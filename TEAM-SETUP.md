# Set up cp-work for Claude (City Paper team)

**Give this file to Claude Code** (paste it in, or point Claude at it) and ask:
*"Set me up with cp-work using these steps."*

When you're done you'll be able to:
- ask Claude about the project board at https://work.pghcitypaper.com ("what's overdue for me?",
  "add a task to Sales for Friday", "mark the rate card task done"), and
- open a Claude Code session in the repo to change the board's code.

---

## Instructions for Claude

Work through these steps in order on the user's Mac. Check each one before going on, and stop and
tell the user if one fails. Don't skip the checks.

### 1. Check prerequisites

```bash
node -v      # needs v22.13 or newer (the CLI and the app use built-in node:sqlite and fetch)
git --version
```

If Node is missing or older, ask the user how they'd like to install it (nvm, Homebrew, or
nodejs.org). Don't install anything without asking.

### 2. Clone the repo

```bash
mkdir -p ~/Dev && cd ~/Dev
git clone https://github.com/PGHCITYPAPER/cp-work.git
cd cp-work && npm install
```

If `~/Dev/cp-work` already exists, `git pull` there instead of cloning again.

### 3. Install the `cpwork` command and the skill

```bash
mkdir -p ~/.local/bin ~/.claude/skills
ln -sfn ~/Dev/cp-work/bin/cpwork ~/.local/bin/cpwork
ln -sfn ~/Dev/cp-work/skill/cp-work ~/.claude/skills/cp-work
```

Symlinks keep both up to date after each `git pull`. If `~/.local/bin` isn't on the user's PATH
(`echo $PATH`), add `export PATH="$HOME/.local/bin:$PATH"` to `~/.zshrc`, but ask first.

### 4. Get the user's API key (the user does this, not Claude)

The key lets Claude act on the board as the user. **Never ask the user to paste the key into chat.**
Tell them:

1. Open https://work.pghcitypaper.com and sign in with your @pghcitypaper.com Google account.
2. Open the account menu (top right) → **Claude access** → **Create a key**.
3. Copy the command shown under "Save it on your Mac with:" and run it in Terminal.
   It writes the key to `~/.config/cp-work/token`, readable only by you.

The key is shown once. If it's lost, revoke it on the same page and create a new one.

### 5. Check it works

```bash
cpwork whoami
cpwork tasks --mine --due week
```

`whoami` should print the user's @pghcitypaper.com email.

- `No API key` means step 4 isn't done, or the file isn't at `~/.config/cp-work/token`.
- `401` means the key is wrong or revoked, so create a new one.
- `403` with a Cloudflare page means Cloudflare's bot filter blocked the request. Tell the user to
  ask Chris. The site needs a Cloudflare rule that lets `cpw_` keys through.

### 6. Use the skill

Start a **new** Claude Code session so it picks up the `cp-work` skill. Then the user can just ask,
for example "what's on my plate this week?" The skill's rules are in `skill/cp-work/SKILL.md`. In short:
Claude reads before it writes, confirms the assignee when the user didn't name one, and asks before
deleting anything or finishing a project.

---

## Changing the code (Claude Code session in the repo)

Open Claude Code in `~/Dev/cp-work`. `README.md` explains how the app is built, and `server/` and
`public/` hold the code. There is no build step.

### Run it locally, on its own database

Never point a local copy at the live board's data. Use a scratch data folder inside the repo
(`data/` is gitignored):

```bash
cd ~/Dev/cp-work
export CPW_DATA_DIR="$PWD/data/dev" PORT=3331 PUBLIC_URL=http://127.0.0.1:3331
npm run dev                                   # http://127.0.0.1:3331, restarts on save
```

Google sign-in doesn't work on a local copy (only the live site is registered with Google). Use
these instead, run with the same `CPW_DATA_DIR`:

```bash
# A key for the CLI against the local copy:
npm run admin -- token you@pghcitypaper.com
CPWORK_URL=http://127.0.0.1:3331 CPWORK_TOKEN=<that key> cpwork projects

# A browser session: print a cookie value…
npm run admin -- session you@pghcitypaper.com
# …then on http://127.0.0.1:3331 open the browser console and run:
#   document.cookie = "cpw_session=<that value>; path=/"; location.reload()
```

The local copy starts empty. Add projects and tasks through the UI or `cpwork`. Email stays off
unless `MAIL_ENABLED=1`. Without it, digests are written to `data/dev/mail-preview/`.

Before opening a PR, run `npm run typecheck`.

### Rules for this repo (it's public)

**[CLAUDE.md](CLAUDE.md) is the contract for any Claude working in this repo.** Claude Code reads it
automatically. It covers the ground rules (never touch the live data, never commit secrets or real board
content, deploys aren't yours), the Definition of Done, and the Mistakes log. The repo follows the InformUp
engineering harness:

- **Branch + PR, never push to `main`.** Fill in every section of the PR template. CI runs the PR gates
  (≤500 lines / ≤5 files, template sections, `-- reason:` on any suppression, a Reuse note for new exports),
  a Conventional-Commit title check, typecheck, and the tests with a coverage ratchet.
- **Tests come with every behavior change**, including an access-denied case for any permission rule you
  touch: `npm test`.
- **Git hooks** (`.githooks/`) typecheck and refresh `docs/inventory.md` on commit. The checked-in
  `.claude/settings.json` turns them on when a Claude Code session starts; otherwise run
  `./install-pre-commit-hooks.sh` once.
- Deploys happen on the Mac Studio that hosts the board. Chris (or his Claude) pulls `main` and restarts the
  service. Merging a PR doesn't deploy it by itself, so ask Chris when it should go live.
