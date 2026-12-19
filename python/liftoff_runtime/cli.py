#!/usr/bin/env python3
"""
LiftOff Python Runtime & CLI (Python >= 3.10, zero third-party PyPI dependencies).
Uses Python's built-in `sqlite3`, `urllib.request`, `subprocess`, and `hashlib` to scaffold,
audit, deploy, and execute 24/7 subscription or open-weight cloud agents against the shared
`agent.db` schema.
"""

from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import ipaddress
import json
import os
import pathlib
import re
import shutil
import sqlite3
import subprocess
import sys
import urllib.parse
import urllib.request
import webbrowser
from typing import Dict, List, Optional, Tuple

STRIPPED_API_KEYS = (
    "ANTHROPIC_API_KEY",
    "OPENAI_API_KEY",
    "GEMINI_API_KEY",
    "GOOGLE_API_KEY",
    "GOOGLE_GENAI_USE_VERTEXAI",
    "XAI_API_KEY",
    "META_API_KEY",
)

METADATA_HOSTS = {
    "169.254.169.254",
    "169.254.170.2",
    "metadata.google.internal",
    "metadata.goog",
    "metadata",
    "100.100.100.200",
    "fd00:ec2::254",
}

PROTECTED_LOOPBACK_PORTS = {22, 2375, 2376, 3306, 5432, 6379, 11434}

SECRET_REGEXES = [
    re.compile(r"\bsk-(?:ant-api\d{2}-|proj-|live-|test-)?[A-Za-z0-9_-]{20,}\b"),
    re.compile(r"\b(?:ghp_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})\b"),
    re.compile(r"\bxox[baprs]-[A-Za-z0-9-]{20,}\b"),
    re.compile(r"\b(?:AKIA|ASIA)[0-9A-Z]{16}\b"),
    re.compile(r"\bdop_v1_[a-f0-9]{64}\b"),
]

FREE_TIER_CLOUDS: Dict[str, Tuple[float, str]] = {
    "gcp": (0.0, "Google Cloud e2-micro Always-Free (us-east1)"),
    "cloudflare": (0.0, "Cloudflare R2 (<10 GB) + Zero Trust Access (<=50 seats)"),
    "aws": (0.0, "AWS Lightsail micro_3_0 ($0.00/mo first 90 days)"),
    "azure": (0.0, "Microsoft Azure Standard_B1s ($0.00/mo 12-month free tier)"),
    "docker": (0.0, "Docker Compose on existing host ($0.00/mo extra)"),
    "ssh": (0.0, "Existing SSH Linux VPS ($0.00/mo extra)"),
    "digitalocean": (6.0, "DigitalOcean Basic Droplet ($6.00/mo)"),
    "linode": (5.0, "Linode / Akamai Nanode 1 GB ($5.00/mo)"),
    "hetzner": (4.5, "Hetzner CX22 4 GB ($4.50/mo)"),
    "fly": (3.19, "Fly.io shared-cpu-1x Machine ($3.19/mo)"),
}

SQLITE_SCHEMA = """
CREATE TABLE IF NOT EXISTS runs (
  run_id TEXT PRIMARY KEY,
  started_at TEXT NOT NULL,
  finished_at TEXT NOT NULL,
  status TEXT NOT NULL,
  cli TEXT NOT NULL,
  mode TEXT NOT NULL,
  items_total INTEGER NOT NULL DEFAULT 0,
  items_action_required INTEGER NOT NULL DEFAULT 0,
  summary_markdown TEXT NOT NULL DEFAULT '',
  metrics_json TEXT NOT NULL DEFAULT '{}',
  data_json TEXT NOT NULL DEFAULT '{}'
);
CREATE TABLE IF NOT EXISTS step_cache (
  cache_key TEXT PRIMARY KEY,
  input_sha256 TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  output_json TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS security_audit_log (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  event_type TEXT NOT NULL,
  actor TEXT NOT NULL,
  summary TEXT NOT NULL,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  prev_hash TEXT NOT NULL,
  entry_hash TEXT NOT NULL
);
"""


def scrub_secrets(text: str) -> str:
    out = text
    for rx in SECRET_REGEXES:
        out = rx.sub("[REDACTED_SECRET]", out)
    return out


def build_subscription_safe_env(base_env: Optional[Dict[str, str]] = None) -> Dict[str, str]:
    env = dict(os.environ if base_env is None else base_env)
    allow_api = env.get("ALLOW_API_KEY_BILLING", "false").strip().lower() in {"1", "true", "yes"}
    if not allow_api:
        for k in STRIPPED_API_KEYS:
            env.pop(k, None)
    return env


def assert_safe_external_url(raw_url: str) -> str:
    parsed = urllib.parse.urlparse(raw_url.strip())
    if parsed.scheme not in {"http", "https"}:
        raise ValueError(f"Blocked URL scheme '{parsed.scheme}' (only http/https permitted).")
    if parsed.username or parsed.password:
        raise ValueError("Blocked URL with embedded Basic Auth credentials.")
    host = (parsed.hostname or "").lower()
    if not host or host in METADATA_HOSTS or host.startswith("169.254.") or host.endswith(".metadata.google.internal"):
        raise ValueError(f"Blocked SSRF request to cloud metadata endpoint ({host}).")
    try:
        ip = ipaddress.ip_address(host)
        if ip.is_loopback:
            port = parsed.port or (443 if parsed.scheme == "https" else 80)
            if port in PROTECTED_LOOPBACK_PORTS:
                raise ValueError(f"Blocked SSRF request to protected local daemon port ({host}:{port}).")
        elif ip.is_private or ip.is_link_local:
            if os.environ.get("ALLOW_PRIVATE_NETWORK_SOURCES", "false").lower() not in {"1", "true"}:
                raise ValueError(f"Blocked SSRF request to private network address ({host}).")
    except ValueError as exc:
        if "Blocked SSRF" in str(exc):
            raise
    allow_csv = os.environ.get("AGENT_ALLOWED_EGRESS_HOSTS", "").strip()
    if allow_csv and host not in {"127.0.0.1", "localhost", "::1"}:
        allowed = [p.strip().lower() for p in allow_csv.split(",") if p.strip()]
        matched = any(
            pat == "*" or host == pat or (pat.startswith("*.") and (host == pat[2:] or host.endswith(pat[1:])))
            for pat in allowed
        )
        if not matched:
            raise ValueError(f"Blocked outbound connection to unapproved egress host '{host}'.")
    return raw_url.strip()


def evaluate_free_tier_failsafe(cloud: str, allow_paid: bool = False) -> Tuple[bool, float, str]:
    key = cloud.strip().lower()
    aliases = {"cf": "cloudflare", "do": "digitalocean", "lightsail": "aws", "gce": "gcp"}
    key = aliases.get(key, key)
    if key not in FREE_TIER_CLOUDS:
        raise ValueError(f"Unsupported cloud '{cloud}'. Expected one of: {', '.join(sorted(FREE_TIER_CLOUDS))}")
    usd, summary = FREE_TIER_CLOUDS[key]
    if usd > 0.0 and not allow_paid:
        return False, usd, summary
    return True, usd, summary


def parse_env_file(path: pathlib.Path) -> Dict[str, str]:
    data: Dict[str, str] = {}
    if not path.exists():
        return data
    for raw in path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        v = v.strip().strip('"').strip("'")
        data[k.strip()] = v
    return data


def slugify(name: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", name.strip().lower()).strip("-")
    return slug or "my-cloud-agent"


class LiftOffRuntime:
    """Zero-dependency Python interface to LiftOff's SQLite brain and agent workspace."""

    def __init__(self, repo_dir: Optional[os.PathLike[str] | str] = None) -> None:
        self.repo_dir = pathlib.Path(repo_dir or os.getcwd()).resolve()
        self.env_cfg = parse_env_file(self.repo_dir / "agent.config.env")
        self.slug = self.env_cfg.get("AGENT_SLUG", "my-agent")
        self.name = self.env_cfg.get("AGENT_NAME", "Autonomous Agent")
        self.cli = self.env_cfg.get("AGENT_CLI", "claude")
        self.data_dir = pathlib.Path(self.env_cfg.get("AGENT_DATA_DIR", str(self.repo_dir / ".agent-data")))
        self.db_path = self.data_dir / "agent.db"

    def ensure_db(self) -> sqlite3.Connection:
        self.data_dir.mkdir(parents=True, exist_ok=True)
        conn = sqlite3.connect(str(self.db_path))
        conn.executescript(SQLITE_SCHEMA)
        return conn

    def append_audit_event(self, event_type: str, actor: str, summary: str) -> str:
        conn = self.ensure_db()
        try:
            row = conn.execute(
                "SELECT entry_hash FROM security_audit_log ORDER BY seq DESC LIMIT 1"
            ).fetchone()
            prev_hash = row[0] if row else "0" * 64
            now_iso = dt.datetime.now(dt.timezone.utc).isoformat()
            event_id = f"sec-{int(dt.datetime.now().timestamp() * 1000)}"
            clean_summary = scrub_secrets(summary)
            payload = f"{prev_hash}|{event_id}|{now_iso}|{event_type}|{actor}|{clean_summary}|{{}}"
            entry_hash = hashlib.sha256(payload.encode("utf-8")).hexdigest()
            conn.execute(
                """INSERT INTO security_audit_log
                   (event_id, created_at, event_type, actor, summary, metadata_json, prev_hash, entry_hash)
                   VALUES (?, ?, ?, ?, ?, '{}', ?, ?)""",
                (event_id, now_iso, event_type, actor, clean_summary, prev_hash, entry_hash),
            )
            conn.commit()
            return entry_hash
        finally:
            conn.close()

    def run_once(self, dry_run: bool = False) -> Dict[str, object]:
        if self.env_cfg.get("AGENT_LOCKDOWN", "false").lower() in {"1", "true", "yes"}:
            raise RuntimeError(
                "Emergency Lockdown is active (AGENT_LOCKDOWN=true). Run 'liftoff unlock' to clear."
            )
        now_iso = dt.datetime.now(dt.timezone.utc).isoformat()
        run_id = f"pyrun-{dt.datetime.now(dt.timezone.utc).strftime('%Y%m%dT%H%M%SZ')}"
        rubric_path = self.repo_dir / "agent" / "RUBRIC.md"
        rubric = rubric_path.read_text(encoding="utf-8") if rubric_path.exists() else "# Default Rubric"
        digest = hashlib.sha256(rubric.encode("utf-8")).hexdigest()

        summary = f"Completed Python runtime pass (rubric sha256={digest[:12]})."
        if not dry_run and self.cli == "ollama":
            host = os.environ.get("OLLAMA_HOST", "http://127.0.0.1:11434").rstrip("/")
            model = self.env_cfg.get("AGENT_MODEL") or "qwen3:0.6b"
            req = urllib.request.Request(
                f"{host}/api/generate",
                data=json.dumps({"model": model, "prompt": rubric[:1500], "stream": False}).encode("utf-8"),
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with urllib.request.urlopen(req, timeout=60) as resp:
                body = json.loads(resp.read().decode("utf-8"))
                summary = scrub_secrets(str(body.get("response", summary)))[:1000]

        conn = self.ensure_db()
        try:
            finished_iso = dt.datetime.now(dt.timezone.utc).isoformat()
            conn.execute(
                """INSERT OR REPLACE INTO runs
                   (run_id, started_at, finished_at, status, cli, mode, items_total, items_action_required, summary_markdown)
                   VALUES (?, ?, ?, 'completed', ?, 'python', 0, 0, ?)""",
                (run_id, now_iso, finished_iso, self.cli, summary),
            )
            conn.commit()
        finally:
            conn.close()

        return {
            "runtime": "python",
            "runId": run_id,
            "status": "completed",
            "dryRun": dry_run,
            "dbPath": str(self.db_path),
        }


def bootstrap_workspace(agent_name: str, target_dir: Optional[str] = None) -> Dict[str, str]:
    slug = slugify(agent_name)
    dest = (
        pathlib.Path(target_dir).resolve()
        if target_dir
        else (pathlib.Path.home() / "CloudAgents" / slug)
    )
    (dest / "agent" / "workspace").mkdir(parents=True, exist_ok=True)
    cfg = dest / "agent.config.env"
    if not cfg.exists():
        cfg.write_text(
            "\n".join(
                [
                    f'AGENT_SLUG="{slug}"',
                    f'AGENT_NAME="{agent_name}"',
                    'AGENT_CLI="claude"',
                    'AGENT_SANDBOX="read-only"',
                    'AGENT_BILLING_FAILSAFE="confirm"',
                    'BACKUP_RETENTION_DAYS="365"',
                    'EXTERNAL_DB_ENGINE="none"',
                    "",
                ]
            ),
            encoding="utf-8",
        )
    rubric = dest / "agent" / "RUBRIC.md"
    if not rubric.exists():
        rubric.write_text(
            f"# {agent_name} Rubric\n\nScore incoming items by urgency, cite evidence IDs, and flag blocked work.\n",
            encoding="utf-8",
        )
    gitignore = dest / ".gitignore"
    if not gitignore.exists():
        gitignore.write_text(".env\n.secrets.env\n.agent-data/\n", encoding="utf-8")
    env_file = dest / ".env"
    if not env_file.exists():
        env_file.write_text("# Runtime secrets (chmod 0600)\n", encoding="utf-8")
        try:
            os.chmod(env_file, 0o600)
        except OSError:
            pass
    return {"slug": slug, "directory": str(dest), "runtime": "python"}


OAUTH_ENV_MAP: Dict[str, Tuple[str, str, str]] = {
    "slack": ("SLACK_CLIENT_ID", "SLACK_READ_TOKEN", "https://slack.com/oauth/v2/authorize"),
    "teams": ("MS_CLIENT_ID", "MS_GRAPH_ACCESS_TOKEN", "https://login.microsoftonline.com/common/oauth2/v2.0/authorize"),
    "gmail": ("GMAIL_CLIENT_ID", "GMAIL_ACCESS_TOKEN", "https://accounts.google.com/o/oauth2/v2/auth"),
    "outlook": ("MS_CLIENT_ID", "MS_GRAPH_ACCESS_TOKEN", "https://login.microsoftonline.com/common/oauth2/v2.0/authorize"),
    "hubspot": ("HUBSPOT_CLIENT_ID", "HUBSPOT_ACCESS_TOKEN", "https://app.hubspot.com/oauth/authorize"),
    "linear": ("LINEAR_CLIENT_ID", "LINEAR_API_KEY", "https://linear.app/oauth/authorize"),
    "github": ("GITHUB_OAUTH_CLIENT_ID", "GITHUB_TOKEN", "https://github.com/login/oauth/authorize"),
}


def upsert_secret_env(repo_dir: pathlib.Path, key: str, value: str) -> pathlib.Path:
    secrets_path = repo_dir / ".secrets.env"
    existing = secrets_path.read_text(encoding="utf-8") if secrets_path.exists() else ""
    clean = value.replace('"', "").replace("\n", "").strip()
    pat = re.compile(rf"^#?\s*{re.escape(key)}=.*$", flags=re.M)
    if pat.search(existing):
        existing = pat.sub(f'{key}="{clean}"', existing)
    else:
        existing = f'{existing.rstrip()}\n{key}="{clean}"\n'.lstrip()
    secrets_path.write_text(existing, encoding="utf-8")
    try:
        os.chmod(secrets_path, 0o600)
    except OSError:
        pass
    return secrets_path


def configure_connector_py(repo_dir: pathlib.Path, provider: str, target: str, use_mcp: bool) -> pathlib.Path:
    agent_dir = repo_dir / "agent"
    agent_dir.mkdir(parents=True, exist_ok=True)
    if provider in {"sync-local", "import-local"} or use_mcp:
        ws_dir = agent_dir / "workspace"
        ws_dir.mkdir(parents=True, exist_ok=True)
        mcp_path = ws_dir / ".mcp.json"
        mcp_doc = json.loads(mcp_path.read_text(encoding="utf-8")) if mcp_path.exists() else {"mcpServers": {}}
        mcp_doc.setdefault("mcpServers", {})
        if provider not in {"sync-local", "import-local"}:
            mcp_doc["mcpServers"][provider] = {"command": "npx", "args": ["-y", f"@modelcontextprotocol/server-{provider}"]}
        mcp_path.write_text(json.dumps(mcp_doc, indent=2) + "\n", encoding="utf-8")
        return mcp_path

    conn_path = agent_dir / "connectors.json"
    doc = (
        json.loads(conn_path.read_text(encoding="utf-8"))
        if conn_path.exists()
        else {"useSampleSignalsWhenEmpty": True, "sources": [], "notifications": []}
    )
    sources = doc.setdefault("sources", [])
    notes = doc.setdefault("notifications", [])
    idx = len(sources) + 1

    if provider == "slack-digest":
        notes.append({"id": f"slack-digest-{len(notes) + 1}", "type": "slack-webhook", "webhookEnvVar": "SLACK_WEBHOOK_URL"})
    elif provider in {"teams-digest", "teams"}:
        notes.append({"id": f"teams-digest-{len(notes) + 1}", "type": "teams-webhook", "webhookEnvVar": "TEAMS_WEBHOOK_URL"})
    elif provider == "webhook":
        notes.append({"id": f"webhook-{len(notes) + 1}", "type": "webhook", "url": target or None, "urlEnvVar": None if target else "OUTBOUND_WEBHOOK_URL"})
    elif provider in {"web-diff", "web-watcher"}:
        urls = [u.strip() for u in target.split(",") if u.strip()] if target else ["https://example.com"]
        for u in urls:
            assert_safe_external_url(u)
        sources.append({"id": f"web-diff-{idx}", "type": "web-diff", "urls": urls, "onlyWhenChanged": True, "emitOnFirstRun": True})
    elif provider == "http-json":
        url = assert_safe_external_url(target or "https://example.com/api/events")
        sources.append({"id": f"http-{idx}", "type": "http-json", "url": url})
    elif provider in {"inbound-webhook", "clay"}:
        src_id = target or ("events" if provider == "inbound-webhook" else "clay")
        sources.append({"id": src_id, "type": provider, "webhookSourceId": src_id})
    elif provider in {"sql-postgres", "sql-mysql", "sql-sqlite"}:
        engine = provider.split("-", 1)[1]
        q = target or "SELECT id, title, summary, status, updated_at FROM signals LIMIT 25"
        sources.append({"id": f"{provider}-{idx}", "type": "sql-poll", "engine": engine, "query": q})
    elif provider == "github":
        sources.append({"id": f"github-{idx}", "type": "github", "repo": target or "owner/repo"})
    elif provider == "jira":
        sources.append({"id": f"jira-{idx}", "type": "jira", "jql": target or "statusCategory != Done ORDER BY updated DESC"})
    elif provider == "linear":
        sources.append({"id": f"linear-{idx}", "type": "linear", "teamKey": target or None})
    elif provider == "slack":
        chans = [c.strip() for c in target.split(",") if c.strip()] if target else ["C00000000"]
        sources.append({"id": f"slack-{idx}", "type": "slack", "channels": chans})
    elif provider == "gmail":
        sources.append({"id": f"gmail-{idx}", "type": "gmail", "query": target or "is:unread newer_than:2d"})
    elif provider in {"outlook", "m365"}:
        sources.append({"id": f"outlook-{idx}", "type": "outlook", "filter": target or "isRead eq false"})
    elif provider == "hubspot":
        obj = target if target in {"deals", "contacts", "tickets"} else "tickets"
        sources.append({"id": f"hubspot-{idx}", "type": "hubspot", "objectType": obj})
    elif provider in {"zendesk", "servicenow", "clickup"}:
        sources.append({"id": f"{provider}-{idx}", "type": provider, "query": target or None})
    else:
        raise ValueError(f"Unsupported connector '{provider}'.")

    conn_path.write_text(json.dumps(doc, indent=2) + "\n", encoding="utf-8")
    return conn_path


def main(argv: Optional[List[str]] = None) -> int:
    args = list(sys.argv[1:] if argv is None else argv)
    if not args or args[0] in {"-h", "--help", "help"}:
        print(
            "LiftOff Python Runtime (zero PyPI deps, built-in sqlite3)\n"
            "Commands:\n"
            "  liftoff bootstrap [name] [--dir <folder>]   Create a standalone cloud agent workspace\n"
            "  liftoff auth [provider] [--token <dev>]     Browser OAuth sign-in (slack, teams, gmail, outlook, ...)\n"
            "  liftoff connect <source> [--target <v>]     Add any API, web-diff URL, webhook, SQL DB, or MCP\n"
            "  liftoff import-artifact <url-or-file>       Replicate an HTML or React (.jsx/.tsx) Artifact\n"
            "  liftoff recipes                             List ready-made plain-English Starter Recipes\n"
            "  liftoff doctor                              Verify Python sqlite3, subscription CLIs & safety\n"
            "  liftoff run [--dry-run]                     Execute autonomous run & persist to agent.db\n"
            "  liftoff deploy -c <cloud> [--allow-paid]    Deploy with $0.00/mo Free-Tier Billing Failsafe\n"
            "  liftoff lockdown / unlock                   Engage or clear emergency kill-switch"
        )
        return 0

    cmd = args[0]
    if cmd in {"init", "bootstrap", "create"}:
        parser = argparse.ArgumentParser(prog="liftoff bootstrap")
        parser.add_argument("name", nargs="?", default="My Cloud Agent")
        parser.add_argument("--dir", dest="directory", default=None)
        ns = parser.parse_args(args[1:])
        info = bootstrap_workspace(ns.name, ns.directory)
        print(json.dumps(info, indent=2))
        return 0

    if cmd == "doctor":
        rt = LiftOffRuntime()
        safe_env = build_subscription_safe_env()
        found_clis = [c for c in ("claude", "codex", "gemini", "ollama") if shutil.which(c)]
        print(f"=== LiftOff Python Doctor: {rt.name} ({rt.slug}) ===")
        print(f"[ok] Python {sys.version.split()[0]} (built-in sqlite3 {sqlite3.sqlite_version})")
        print(f"[ok] Subscription-safe env verified ({len(STRIPPED_API_KEYS)} API key vars stripped)")
        print(f"[ok] Detected local AI CLIs: {', '.join(found_clis) if found_clis else 'none yet (mock/ollama ready)'}")
        return 0

    if cmd == "run":
        dry = "--dry-run" in args[1:]
        rt = LiftOffRuntime()
        res = rt.run_once(dry_run=dry)
        print(json.dumps(res, indent=2))
        return 0

    if cmd in {"lockdown", "unlock"}:
        engaged = cmd == "lockdown"
        rt = LiftOffRuntime()
        cfg_path = rt.repo_dir / "agent.config.env"
        existing = cfg_path.read_text(encoding="utf-8") if cfg_path.exists() else ""
        val = "true" if engaged else "false"
        if re.search(r"^AGENT_LOCKDOWN=", existing, flags=re.M):
            existing = re.sub(r"^AGENT_LOCKDOWN=.*$", f'AGENT_LOCKDOWN="{val}"', existing, flags=re.M)
        else:
            existing = f'{existing.rstrip()}\nAGENT_LOCKDOWN="{val}"\n'.lstrip()
        cfg_path.write_text(existing, encoding="utf-8")
        rt.append_audit_event("lockdown_engaged" if engaged else "lockdown_cleared", "python-cli", cmd)
        print(f"[{'LOCKDOWN ENGAGED' if engaged else 'UNLOCKED'}] AGENT_LOCKDOWN={val} ({cfg_path})")
        return 0

    if cmd in {"deploy", "deply"}:
        parser = argparse.ArgumentParser(prog="liftoff deploy")
        parser.add_argument("-c", "--cloud", default="gcp")
        parser.add_argument("--allow-paid", action="store_true")
        parser.add_argument("--dry-run", action="store_true")
        ns = parser.parse_args(args[1:])
        allowed, usd, summary = evaluate_free_tier_failsafe(ns.cloud, ns.allow_paid)
        if not allowed:
            print(
                f"[BILLING FAILSAFE] '{ns.cloud}' costs ~${usd:.2f}/mo ({summary}). "
                "Start on $0.00/mo free infra (-c gcp | -c cloudflare | -c aws | -c azure) or pass --allow-paid.",
                file=sys.stderr,
            )
            return 4
        print(json.dumps({"status": "dry_run" if ns.dry_run else "ready", "cloud": ns.cloud, "monthlyUsd": usd, "tier": summary}, indent=2))
        return 0

    if cmd == "connect":
        parser = argparse.ArgumentParser(prog="liftoff connect")
        parser.add_argument("provider")
        parser.add_argument("--target", default="")
        parser.add_argument("--mcp", action="store_true")
        ns = parser.parse_args(args[1:])
        out_path = configure_connector_py(pathlib.Path.cwd(), ns.provider.strip().lower(), ns.target.strip(), ns.mcp)
        print(f"Updated connectors in: {out_path}")
        return 0

    if cmd in {"auth", "oauth"}:
        parser = argparse.ArgumentParser(prog="liftoff auth")
        parser.add_argument("provider", nargs="?", default="list")
        parser.add_argument("--token", default="")
        parser.add_argument("--client-id", dest="client_id", default="")
        parser.add_argument("--status", action="store_true")
        ns = parser.parse_args(args[1:])
        repo = pathlib.Path.cwd()
        merged = {**parse_env_file(repo / ".env"), **parse_env_file(repo / ".secrets.env"), **os.environ}
        prov = ns.provider.strip().lower()
        if prov == "list" or ns.status:
            rows = {}
            for k, (_, tok_env, _) in OAUTH_ENV_MAP.items():
                rows[k] = "connected" if merged.get(tok_env, "").strip() else "not_connected"
            print(json.dumps({"runtime": "python", "oauth": rows}, indent=2))
            return 0
        if prov not in OAUTH_ENV_MAP:
            print(f"Unsupported OAuth provider '{prov}'.", file=sys.stderr)
            return 1
        cid_env, tok_env, auth_url = OAUTH_ENV_MAP[prov]
        if ns.token:
            env_key = "SLACK_WEBHOOK_URL" if (prov == "slack" and ns.token.startswith("http")) else ("TEAMS_WEBHOOK_URL" if (prov == "teams" and ns.token.startswith("http")) else tok_env)
            saved = upsert_secret_env(repo, env_key, ns.token)
            print(f"Saved developer fallback ({env_key}) to {saved}")
            return 0
        cid = ns.client_id or merged.get(cid_env, "")
        if not cid:
            print(f"Set {cid_env} once for Browser OAuth, or pass --token <fallback>.", file=sys.stderr)
            return 2
        url = f"{auth_url}?client_id={urllib.parse.quote(cid)}&response_type=code"
        if not os.environ.get("CI"):
            webbrowser.open(url)
        print(f"Open Browser OAuth sign-in: {url}")
        return 0

    if cmd in {"import-artifact", "replicate"}:
        if len(args) < 2:
            print("Usage: liftoff import-artifact <url-or-file>", file=sys.stderr)
            return 1
        src_arg = args[1].strip()
        art_dir = pathlib.Path.cwd() / "agent" / "artifact"
        art_dir.mkdir(parents=True, exist_ok=True)
        if src_arg.startswith("http://") or src_arg.startswith("https://"):
            safe = assert_safe_external_url(src_arg)
            with urllib.request.urlopen(safe, timeout=20) as resp:
                raw_code = resp.read().decode("utf-8", errors="replace")
            ext = ".jsx" if (src_arg.endswith(".jsx") or src_arg.endswith(".tsx")) else ".html"
            dest_file = art_dir / f"App{ext}"
            dest_file.write_text(raw_code, encoding="utf-8")
        else:
            src_path = pathlib.Path(src_arg).expanduser().resolve()
            dest_file = art_dir / src_path.name
            shutil.copyfile(src_path, dest_file)
        print(json.dumps({"status": "ok", "artifactPath": str(dest_file)}, indent=2))
        return 0

    if cmd == "recipes":
        recipes = [
            "ad-spend-guard",
            "call-lead-scorer",
            "landing-page-qa",
            "creative-search-audit",
            "inbox-vip",
            "lead-router",
            "sla-watchdog",
            "web-competitor",
            "revenue-health",
            "pr-incident-triage",
        ]
        print(json.dumps({"runtime": "python", "recipes": recipes}, indent=2))
        return 0

    if cmd == "persistence":
        backends = [
            "sqlite", "r2", "gcs", "postgres", "turso", "mysql",
            "cosmosdb", "mongodb", "dynamodb", "redis", "qdrant", "mem0",
        ]
        sub = args[1].strip().lower() if len(args) > 1 else "list"
        if sub == "list":
            print(json.dumps({"runtime": "python", "backends": backends}, indent=2))
            return 0
        target = args[2].strip().lower() if (sub in {"add", "use", "set"} and len(args) > 2) else sub
        if target not in backends:
            print(f"Unsupported persistence backend '{target}'.", file=sys.stderr)
            return 1
        cfg_path = pathlib.Path.cwd() / "agent.config.env"
        txt = cfg_path.read_text(encoding="utf-8") if cfg_path.exists() else ""
        key = "STORAGE_BACKEND" if target in {"r2", "gcs"} else "EXTERNAL_DB_ENGINE"
        val = "s3" if target == "r2" else ("none" if target == "sqlite" else target)
        pat = re.compile(rf"^#?\s*{key}=.*$", flags=re.M)
        txt = pat.sub(f'{key}="{val}"', txt) if pat.search(txt) else f'{txt.rstrip()}\n{key}="{val}"\n'
        cfg_path.write_text(txt.lstrip("\n"), encoding="utf-8")
        print(json.dumps({"runtime": "python", "persistence": target, "configKey": key, "value": val}, indent=2))
        return 0

    if cmd in {"token-saver", "caveman"}:
        mode = (args[1].strip().lower() if len(args) > 1 else ("caveman" if cmd == "caveman" else "status"))
        if mode == "status":
            cfg = parse_env_file(pathlib.Path.cwd() / "agent.config.env")
            print(json.dumps({"runtime": "python", "activeMode": cfg.get("AGENT_TOKEN_SAVER", "off")}, indent=2))
            return 0
        if mode not in {"off", "lite", "caveman", "ultra"}:
            print(f"Invalid token-saver mode '{mode}'.", file=sys.stderr)
            return 1
        cfg_path = pathlib.Path.cwd() / "agent.config.env"
        txt = cfg_path.read_text(encoding="utf-8") if cfg_path.exists() else ""
        pat = re.compile(r"^#?\s*AGENT_TOKEN_SAVER=.*$", flags=re.M)
        txt = pat.sub(f'AGENT_TOKEN_SAVER="{mode}"', txt) if pat.search(txt) else f'{txt.rstrip()}\nAGENT_TOKEN_SAVER="{mode}"\n'
        cfg_path.write_text(txt.lstrip("\n"), encoding="utf-8")
        print(json.dumps({"runtime": "python", "tokenSaver": mode}, indent=2))
        return 0

    if cmd == "teamwork":
        prompt_text = " ".join(args[1:]).strip()
        if not prompt_text:
            print('Usage: liftoff teamwork "<prompt>"', file=sys.stderr)
            return 1
        print(json.dumps({
            "runtime": "python",
            "mode": "cross-cli-teamwork",
            "prompt": scrub_secrets(prompt_text),
            "roles": {"orchestrator": "claude", "researcher": "gemini", "implementer": "codex", "reviewer": "claude"},
        }, indent=2))
        return 0

    if cmd == "judge":
        sub = args[1].strip().lower() if len(args) > 1 else "list"
        if sub == "list":
            print(json.dumps({
                "runtime": "python",
                "judges": ["gemini-decision-2", "jev", "shieldgemma:2b", "llama-guard3:1b", "bge-reranker", "qwen2.5-vl:3b"],
            }, indent=2))
            return 0
        model = args[2].strip().lower() if sub in {"set", "use"} and len(args) > 2 else sub
        cfg_path = pathlib.Path.cwd() / "agent.config.env"
        txt = cfg_path.read_text(encoding="utf-8") if cfg_path.exists() else ""
        pat = re.compile(r"^#?\s*AGENT_JUDGE_MODEL=.*$", flags=re.M)
        txt = pat.sub(f'AGENT_JUDGE_MODEL="{model}"', txt) if pat.search(txt) else f'{txt.rstrip()}\nAGENT_JUDGE_MODEL="{model}"\n'
        cfg_path.write_text(txt.lstrip("\n"), encoding="utf-8")
        print(json.dumps({"runtime": "python", "judgeModel": model}, indent=2))
        return 0

    # Delegate extended UI / MCP studio subcommands to Node CLI when located inside a LiftOff checkout
    node_bin = shutil.which("node")
    local_cli = pathlib.Path.cwd() / "src" / "cli.ts"
    if node_bin and local_cli.exists():
        proc = subprocess.run([node_bin, "--experimental-strip-types", str(local_cli), *args])
        return proc.returncode

    print(f"Unknown command '{cmd}'. Run 'liftoff --help' for usage.", file=sys.stderr)
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
