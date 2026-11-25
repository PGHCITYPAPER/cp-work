"""Send one message through google-multi-mcp's Gmail credentials.

Reads {"account", "to", "subject", "html", "text"} as JSON on stdin. Run inside the
google-multi-mcp project environment: `uv run --project ~/Dev/google-multi-mcp python send_mail.py`.
Only used when cp-work runs with MAIL_ENABLED=1.
"""
import base64
import json
import sys
from email.message import EmailMessage

from google_multi_mcp.accounts import resolve_one
from google_multi_mcp.auth import AuthManager
from google_multi_mcp.cache import Cache
from google_multi_mcp.tokens import default_store

msg_in = json.load(sys.stdin)
to = msg_in["to"]
if not to.endswith("@pghcitypaper.com"):
    sys.exit(f"refusing to mail outside pghcitypaper.com: {to}")

account = resolve_one(msg_in.get("account", "paper"))
auth = AuthManager(default_store(), Cache())
svc = auth.service(account, "gmail")

m = EmailMessage()
m["To"] = to
m["From"] = f"CP Project Board <{account.email}>"
m["Subject"] = msg_in["subject"]
m.set_content(msg_in["text"])
m.add_alternative(msg_in["html"], subtype="html")
raw = base64.urlsafe_b64encode(m.as_bytes()).decode()
svc.users().messages().send(userId="me", body={"raw": raw}).execute()
print(f"sent to {to}")
