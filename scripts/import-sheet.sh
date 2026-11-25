#!/bin/zsh
# Import the old Apps Script board ("CP Project Board Data" Sheet) into cp-work's database.
#   npm run import:sheet              # dry run: shows what would change
#   npm run import:sheet -- --apply   # replace the board's projects/tasks with the Sheet's
# Needs the login Keychain unlocked (google-multi-mcp keeps its Google token there).
set -euo pipefail
cd "$(dirname "$0")/.."
# The Sheet id lives in .env (CPW_SHEET_ID=…), never in the repo: the Sheet is link-readable.
if [[ -z "${CPW_SHEET_ID:-}" && -f .env ]]; then
  CPW_SHEET_ID="$(sed -n 's/^CPW_SHEET_ID=//p' .env | tail -1 | tr -d '" ')"
fi
SHEET_ID="${CPW_SHEET_ID:?set CPW_SHEET_ID in .env to the old board's Google Sheet id}"
OUT="data/import/$(date +%Y%m%d-%H%M%S)"
GMM="${GOOGLE_MULTI_DIR:-$HOME/Dev/google-multi-mcp}"
uv run --project "$GMM" python scripts/fetch_sheet.py "$SHEET_ID" "$OUT" "${CPW_SHEET_ACCOUNT:-paper}"
npx tsx scripts/import.ts "$OUT" "$@"
