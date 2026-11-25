"""Read the old Apps Script board's data Sheet (Projects / Tasks / People / Prefs) into JSON.

Uses google-multi-mcp's stored Google credentials (read-only Drive scope covers Sheets reads).
Run via scripts/import-sheet.sh; writes one JSON file per tab into the output directory.
Values come back unformatted, so dates and booleans arrive as the Sheet stored them.
"""
import json
import sys
from pathlib import Path

from googleapiclient.discovery import build

from google_multi_mcp.accounts import resolve_one
from google_multi_mcp.auth import AuthManager
from google_multi_mcp.cache import Cache
from google_multi_mcp.tokens import default_store

SHEET_ID = sys.argv[1]
OUT = Path(sys.argv[2])
ACCOUNT = sys.argv[3] if len(sys.argv) > 3 else "paper"
TABS = ["Projects", "Tasks", "People", "Prefs"]

auth = AuthManager(default_store(), Cache())
creds = auth.credentials(resolve_one(ACCOUNT))
sheets = build("sheets", "v4", credentials=creds, cache_discovery=False)
resp = sheets.spreadsheets().values().batchGet(
    spreadsheetId=SHEET_ID, ranges=TABS, valueRenderOption="UNFORMATTED_VALUE", dateTimeRenderOption="FORMATTED_STRING"
).execute()

OUT.mkdir(parents=True, exist_ok=True)
for tab, vr in zip(TABS, resp.get("valueRanges", [])):
    rows = vr.get("values", [])
    header = [str(h).strip() for h in rows[0]] if rows else []
    records = []
    for r in rows[1:]:
        if not any(str(c).strip() for c in r):
            continue
        records.append({h: (r[i] if i < len(r) else "") for i, h in enumerate(header) if h})
    (OUT / f"{tab}.json").write_text(json.dumps(records, indent=1, default=str))
    print(f"{tab}: {len(records)} rows")
