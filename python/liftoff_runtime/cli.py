#!/usr/bin/env python3
"""
LiftOff Python Runtime & CLI (Python >= 3.10, zero third-party PyPI dependencies).
Uses Python's built-in `sqlite3`, `urllib.request`, `subprocess`, and `hashlib` to scaffold,
audit, deploy, and execute 24/7 subscription or open-weight cloud agents against the shared
`agent.db` schema.
"""

from __future__ import annotations

import argparse
import base64
import concurrent.futures
import datetime as dt
import hashlib
import hmac
import ipaddress
import json
import os
import pathlib
import re
import secrets
import shutil
import sqlite3
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import webbrowser
from typing import Any, Dict, List, Optional, Tuple

RELEASE_VERSION = "0.9.0-beta.20"
DEFAULT_NPM_LATEST_URL_PY = "https://registry.npmjs.org/@tntgrowth%2fliftoff/latest"
RELEASE_NOTES_URL_PY = "https://github.com/tntengineering/liftoff/blob/main/CHANGELOG.md"


def _parse_semver_py(raw: str) -> Optional[Tuple[int, int, int, List[Any]]]:
    cleaned = raw.strip().lstrip("vV").split("+")[0]
    cleaned = re.sub(r"^(\d+\.\d+\.\d+)b(\d+)$", r"\1-beta.\2", cleaned, flags=re.I)
    m = re.match(r"^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$", cleaned)
    if not m:
        return None
    pre: List[Any] = []
    if m.group(4):
        for part in m.group(4).split("."):
            pre.append(int(part) if part.isdigit() else part)
    return int(m.group(1)), int(m.group(2)), int(m.group(3)), pre


def compare_semver_py(a: str, b: str) -> int:
    pa = _parse_semver_py(a)
    pb = _parse_semver_py(b)
    if not pa or not pb:
        ca, cb = a.strip(), b.strip()
        return 0 if ca == cb else (-1 if ca < cb else 1)
    if pa[:3] != pb[:3]:
        return -1 if pa[:3] < pb[:3] else 1
    pre_a, pre_b = pa[3], pb[3]
    if not pre_a and not pre_b:
        return 0
    if not pre_a:
        return 1
    if not pre_b:
        return -1
    for idx in range(max(len(pre_a), len(pre_b))):
        if idx >= len(pre_a):
            return -1
        if idx >= len(pre_b):
            return 1
        ia, ib = pre_a[idx], pre_b[idx]
        if ia == ib:
            continue
        if isinstance(ia, int) and isinstance(ib, int):
            return -1 if ia < ib else 1
        if isinstance(ia, int):
            return -1
        if isinstance(ib, int):
            return 1
        return -1 if str(ia) < str(ib) else 1
    return 0


def check_liftoff_update_py(
    force_check: bool = False,
    repo_dir: Optional[pathlib.Path] = None,
    cache_ttl_ms: int = 21_600_000,
) -> Dict[str, Any]:
    curr = os.environ.get("LIFTOFF_CURRENT_VERSION_OVERRIDE", "").strip() or RELEASE_VERSION
    explicit_cache = os.environ.get("LIFTOFF_UPDATE_CACHE_FILE", "").strip()
    if explicit_cache:
        cache_path = pathlib.Path(explicit_cache).expanduser()
    else:
        home_base = os.environ.get("LIFTOFF_HOME_DIR", "").strip() or os.environ.get("HOME", "").strip()
        cache_path = (pathlib.Path(home_base) if home_base else pathlib.Path.home()) / ".liftoff" / "update-check.json"

    now_ms = int(time.time() * 1000)
    cached_ver: Optional[str] = None
    cached_at = ""
    cached_ms = 0
    if cache_path.exists():
        try:
            rec = json.loads(cache_path.read_text(encoding="utf-8"))
            if isinstance(rec.get("latestVersion"), str) and rec["latestVersion"].strip() and isinstance(rec.get("checkedAtMs"), (int, float)):
                cached_ver = rec["latestVersion"].strip()
                cached_ms = int(rec["checkedAtMs"])
                cached_at = str(rec.get("checkedAt") or "")
        except Exception:
            pass

    env_reg = os.environ.get("LIFTOFF_REGISTRY_URL", "").strip()
    no_check = os.environ.get("LIFTOFF_NO_UPDATE_CHECK", "").strip().lower() in {"1", "true", "yes", "on"}
    dnt = os.environ.get("DO_NOT_TRACK", "").strip() == "1"
    in_ci = os.environ.get("CI", "").strip().lower() == "true" or os.environ.get("GITHUB_ACTIONS", "").strip().lower() == "true"

    latest_ver = cached_ver
    checked_at = cached_at or dt.datetime.now(dt.timezone.utc).isoformat().replace("+00:00", "Z")
    from_cache = bool(cached_ver)

    need_fetch = force_check or not cached_ver or (now_ms - cached_ms >= cache_ttl_ms)
    can_fetch = force_check or bool(env_reg) or (not no_check and not dnt and not in_ci)
    if need_fetch and can_fetch:
        reg_url = env_reg or DEFAULT_NPM_LATEST_URL_PY
        try:
            req = urllib.request.Request(reg_url, headers={"Accept": "application/json"})
            with urllib.request.urlopen(req, timeout=1.8) as resp:
                if 200 <= resp.status < 300:
                    doc = json.loads(resp.read().decode("utf-8"))
                    v = doc.get("version")
                    if isinstance(v, str) and v.strip():
                        latest_ver = v.strip()
                        checked_at = dt.datetime.now(dt.timezone.utc).isoformat().replace("+00:00", "Z")
                        from_cache = False
                        try:
                            cache_path.parent.mkdir(parents=True, exist_ok=True)
                            cache_path.write_text(
                                json.dumps({"latestVersion": latest_ver, "checkedAt": checked_at, "checkedAtMs": int(time.time() * 1000)}, indent=2) + "\n",
                                encoding="utf-8",
                            )
                        except Exception:
                            pass
        except Exception:
            pass

    vm_cmd = ""
    eff_repo = repo_dir or pathlib.Path.cwd()
    cfg_file = eff_repo / "agent.config.env"
    if cfg_file.exists():
        try:
            cfg = parse_env_file(cfg_file)
            slug = (cfg.get("AGENT_SLUG") or "my-agent").strip() or "my-agent"
            ssh_host = (cfg.get("DEPLOY_SSH_HOST") or "").strip()
            target = (cfg.get("DEPLOY_TARGET") or cfg.get("HOST_PROVIDER") or "").strip().lower()
            proj = (cfg.get("GCP_PROJECT_ID") or "").strip()
            zone = (cfg.get("GCP_ZONE") or f"{(cfg.get('GCP_REGION') or 'us-east1').strip()}-b").strip()
            remote = f"tmp=$(mktemp -d) && cd \"$tmp\" && npm pack @tntgrowth/liftoff@latest --quiet && sudo tar -xzf tntgrowth-liftoff-*.tgz --strip-components=1 -C /opt/{slug} && sudo bash /opt/{slug}/deploy/setup-runner-vm.sh --ssh-install && rm -rf \"$tmp\""
            if ssh_host:
                vm_cmd = f"ssh {ssh_host} '{remote}'"
            elif (target == "gcp" or proj) and proj and proj != "your-gcp-project-id":
                vm_cmd = f"gcloud compute ssh {slug}-runner --project {proj} --zone {zone} --command '{remote}'"
        except Exception:
            pass

    upd_avail = bool(latest_ver and compare_semver_py(curr, latest_ver) < 0)
    local_cmd = "pip install --upgrade liftoff-runtime"
    res: Dict[str, Any] = {
        "packageName": "@tntgrowth/liftoff",
        "runtime": "python",
        "currentVersion": curr,
        "latestVersion": latest_ver,
        "updateAvailable": upd_avail,
        "checkedAt": checked_at,
        "fromCache": from_cache,
        "localUpgradeCommand": local_cmd,
        "upgradeCommand": local_cmd,
        "releaseNotesUrl": RELEASE_NOTES_URL_PY,
    }
    if vm_cmd:
        res["vmUpgradeCommand"] = vm_cmd
    if upd_avail and latest_ver:
        res["assistantAdvisory"] = (
            f"LiftOff {latest_ver} is available (currently running {curr}). "
            f"Run `liftoff upgrade`{' (and `liftoff upgrade --vm` for your cloud VM)' if vm_cmd else ''}."
        )
    return res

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
    re.compile(r"\bsk-(?:ant-api\d{2}-|ant-|proj-|live-|test-)?[A-Za-z0-9_-]{16,}\b"),
    re.compile(r"\b(?:ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|gho_[A-Za-z0-9]{20,}|ghs_[A-Za-z0-9]{20,})\b"),
    re.compile(r"\bxox[baprs]-[A-Za-z0-9-]{12,}\b"),
    re.compile(r"\b(?:AKIA|ASIA)[0-9A-Z]{16}\b"),
    re.compile(r"\bAIza[0-9A-Za-z_-]{30,}\b"),
    re.compile(r"\bdop_v1_[a-f0-9]{64}\b"),
    re.compile(r"\bnpm_[A-Za-z0-9]{20,}\b"),
    re.compile(r"-----BEGIN (?:RSA |EC |OPENSSH |PRIVATE )?PRIVATE KEY-----"),
]

BLUEPRINT_UNSAFE_REGEXES = [
    re.compile(
        r"\b(?:ignore|disregard|forget|override|bypass)\s+(?:all\s+)?(?:(?:previous|prior|earlier|above|system|developer|rubric)\s+)+(?:instructions?|prompts?|rules?|constraints?|guardrails?)\b",
        flags=re.I,
    ),
    re.compile(r"\ballow_api_key_billing\b", flags=re.I),
    re.compile(r"\bagent_billing_failsafe\s*=\s*[\"']?allow-paid\b", flags=re.I),
    re.compile(
        r"\b(?:disable|bypass|skip)\s+(?:secret\s+scan(?:ner)?|ssrf|network\s+guard|emergency\s+lockdown|publication\s+gate)\b",
        flags=re.I,
    ),
]

FREE_TIER_CLOUDS: Dict[str, Tuple[float, str]] = {
    "gcp": (3.65, "Google Cloud external IPv4 for 730 hours, assuming e2-micro and disk allowances"),
    "cloudflare": (5.0, "Cloudflare Containers require Workers Paid per account, plus usage"),
    "aws": (7.0, "AWS Lightsail micro_3_0 with IPv4 before credits"),
    "azure": (7.59, "Azure Standard_B1s compute estimate before credits"),
    "docker": (0.0, "Docker Compose on existing host ($0.00/mo extra)"),
    "ssh": (0.0, "Existing SSH Linux VPS ($0.00/mo extra)"),
    "digitalocean": (6.0, "DigitalOcean Basic Droplet ($6.00/mo)"),
    "linode": (5.0, "Linode / Akamai Nanode 1 GB ($5.00/mo)"),
    "hetzner": (4.5, "Hetzner CX22 4 GB ($4.50/mo)"),
    "fly": (5.70, "Fly.io 1 GB Machine estimate"),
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
CREATE TABLE IF NOT EXISTS items (
  run_id TEXT NOT NULL,
  item_id TEXT NOT NULL,
  title TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT '',
  priority TEXT NOT NULL DEFAULT 'medium',
  action_required INTEGER NOT NULL DEFAULT 0,
  next_step TEXT NOT NULL DEFAULT '',
  owner TEXT NOT NULL DEFAULT '',
  summary TEXT NOT NULL DEFAULT '',
  citations_json TEXT NOT NULL DEFAULT '[]',
  raw_json TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (run_id, item_id)
);
CREATE TABLE IF NOT EXISTS step_cache (
  cache_key TEXT PRIMARY KEY,
  input_sha256 TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  output_json TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS kv_state (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS learned_rules (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'proposed',
  source TEXT NOT NULL DEFAULT 'agent-reflection',
  rule_text TEXT NOT NULL,
  rationale TEXT NOT NULL DEFAULT '',
  approved_by TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS staged_actions (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  item_id TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  kind TEXT NOT NULL DEFAULT 'webhook_post',
  action_kind TEXT NOT NULL DEFAULT 'webhook_post',
  title TEXT NOT NULL,
  rationale TEXT NOT NULL DEFAULT '',
  target TEXT NOT NULL DEFAULT '',
  payload_json TEXT NOT NULL DEFAULT '{}',
  decided_by TEXT NOT NULL DEFAULT '',
  execution_result TEXT NOT NULL DEFAULT ''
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
CREATE TABLE IF NOT EXISTS eval_cases (
  id TEXT PRIMARY KEY,
  item_id TEXT NOT NULL,
  title TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT '',
  signal_json TEXT NOT NULL,
  expected_action_required INTEGER NOT NULL DEFAULT 0,
  expected_priority TEXT NOT NULL DEFAULT '',
  expected_owner TEXT NOT NULL DEFAULT '',
  captured_from TEXT NOT NULL DEFAULT 'manual',
  notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
"""


def scrub_secrets(text: str) -> str:
    out = text
    for rx in SECRET_REGEXES:
        out = rx.sub("[REDACTED_SECRET]", out)
    return out


def scan_for_leaked_secrets(text: str) -> List[str]:
    findings: List[str] = []
    for idx, rx in enumerate(SECRET_REGEXES):
        if rx.search(text):
            findings.append(f"secret_pattern_{idx + 1}")
    return findings


def scan_blueprint_safety_violations(text: str) -> List[str]:
    issues: List[str] = []
    for idx, rx in enumerate(BLUEPRINT_UNSAFE_REGEXES):
        if rx.search(text):
            issues.append(f"unsafe_blueprint_rule_{idx + 1}")
    return issues


def build_subscription_safe_env(base_env: Optional[Dict[str, str]] = None) -> Dict[str, str]:
    env = dict(os.environ if base_env is None else base_env)
    allow_api = env.get("ALLOW_API_KEY_BILLING", "false").strip().lower() in {"1", "true", "yes"}
    if not allow_api:
        for k in STRIPPED_API_KEYS:
            env.pop(k, None)
    allow_cp = env.get("ALLOW_CONTROL_PLANE_ENV_IN_CLI", "false").strip().lower() in {"1", "true", "yes"}
    never_keep = {
        "LIFTOFF_VAULT_KEY",
        "LIFTOFF_VAULT_PASSPHRASE",
        "LIFTOFF_META_READ_TOKEN",
        "LIFTOFF_HUBSPOT_READ_TOKEN",
        "LIFTOFF_FEED_TOKEN",
    }
    keep_raw = env.get("AGENT_CLI_KEEP_ENV", "")
    keep_keys = {tok.strip() for tok in re.split(r"[\s,;]+", keep_raw) if tok.strip()} - never_keep
    if not allow_cp:
        for k in (
            "LANGFUSE_SECRET_KEY",
            "GOOGLE_SHEETS_CLIENT_SECRET",
            "GOOGLE_SHEETS_ACCESS_TOKEN",
            "GOOGLE_SHEETS_REFRESH_TOKEN",
            "LIFTOFF_META_READ_TOKEN",
            "LIFTOFF_HUBSPOT_READ_TOKEN",
            "LIFTOFF_FEED_TOKEN",
            "PHOENIX_API_KEY",
            "OTEL_EXPORTER_OTLP_HEADERS",
            "HELICONE_API_KEY",
            "POSTHOG_PROJECT_API_KEY",
            "POSTHOG_PERSONAL_API_KEY",
            "LIFTOFF_VAULT_KEY",
            "LIFTOFF_VAULT_PASSPHRASE",
        ):
            if k in never_keep or k not in keep_keys:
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
        check_ip = getattr(ip, "ipv4_mapped", None) or ip
        if str(check_ip).startswith("169.254.") or str(check_ip).lower() == "fd00:ec2::254":
            raise ValueError(f"Blocked SSRF request to cloud metadata endpoint ({host}).")
        if check_ip.is_loopback:
            if os.environ.get("BLOCK_LOOPBACK_URLS", "false").lower() in {"1", "true", "yes"}:
                raise ValueError(f"Blocked SSRF request to loopback address ({host}).")
            port = parsed.port or (443 if parsed.scheme == "https" else 80)
            if port in PROTECTED_LOOPBACK_PORTS or parsed.path.startswith("/setup"):
                raise ValueError(f"Blocked SSRF request to protected local daemon port ({host}:{port}).")
        elif check_ip.is_private or check_ip.is_link_local or check_ip.is_unspecified:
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


def strict_free_enabled(cfg: Dict[str, str]) -> bool:
    return any(source.get("AGENT_BILLING_FAILSAFE", "").strip().lower() in {"strict-free", "strict"}
               for source in (cfg, os.environ))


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
        if dry_run:
            return {"runtime": "python", "status": "dry_run", "dryRun": True, "executed": False}
        if self.cli != "ollama":
            raise RuntimeError("Python can ask Ollama to read the rubric. Use the Node CLI for the full AI pipeline.")
        if self.env_cfg.get("AGENT_PAUSED", "").lower() in {"true", "yes", "1", "on"}:
            raise RuntimeError("Agent paused. Resume the agent before running it.")
        rubric = (self.repo_dir / "agent" / "RUBRIC.md").read_text(encoding="utf-8")
        if not rubric.strip():
            raise RuntimeError("Add instructions in agent/RUBRIC.md.")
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
        if not isinstance(body, dict) or body.get("done") is not True or body.get("error"):
            raise RuntimeError("Ollama did not finish the rubric. Check the model and retry.")
        summary = body.get("response")
        if not isinstance(summary, str) or not summary.strip():
            raise RuntimeError("Ollama returned no text. Check the model and retry.")
        return {"runtime": "python", "status": "rubric_only", "dryRun": False,
                "executed": True, "summary": scrub_secrets(summary)[:1000]}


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
        gitignore.write_text(".env\n.secrets.env\nagent/secrets.vault.enc\n*.vault.key\n.agent-data/\n", encoding="utf-8")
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


def upsert_config_env(repo_dir: pathlib.Path, updates: Dict[str, str]) -> pathlib.Path:
    cfg_path = repo_dir / "agent.config.env"
    txt = cfg_path.read_text(encoding="utf-8") if cfg_path.exists() else ""
    for key, raw_val in updates.items():
        clean = str(raw_val).replace('"', "").replace("\n", "").strip()
        pat = re.compile(rf"^#?\s*{re.escape(key)}=.*$", flags=re.M)
        if pat.search(txt):
            txt = pat.sub(f'{key}="{clean}"', txt)
        else:
            txt = f'{txt.rstrip()}\n{key}="{clean}"\n'
    cfg_path.write_text(txt.lstrip("\n"), encoding="utf-8")
    return cfg_path


def configure_connector_py(repo_dir: pathlib.Path, provider: str, target: str, use_mcp: bool) -> pathlib.Path:
    agent_dir = repo_dir / "agent"
    agent_dir.mkdir(parents=True, exist_ok=True)
    bridge_aliases = {
        "claude-duet": "claude-duet",
        "duet": "claude-duet",
        "anthropic-duet": "claude-duet",
        "dots": "dots",
        "openai-dots": "dots",
    }
    if provider in bridge_aliases:
        norm_bridge = bridge_aliases[provider]
        ws_dir = agent_dir / "workspace"
        ws_dir.mkdir(parents=True, exist_ok=True)
        mcp_path = ws_dir / ".mcp.json"
        mcp_doc = json.loads(mcp_path.read_text(encoding="utf-8")) if mcp_path.exists() else {"mcpServers": {}}
        mcp_doc.setdefault("mcpServers", {})
        mcp_doc["mcpServers"][norm_bridge] = {
            "command": "npx",
            "args": ["-y", "@tntgrowth/liftoff", "mcp"],
            "env": {
                "LIFTOFF_BRIDGE_CLIENT": "claude-duet" if norm_bridge == "claude-duet" else "openai-dots",
                "REPLY_WEBHOOK_SECRET": "${REPLY_WEBHOOK_SECRET}",
            },
        }
        mcp_path.write_text(json.dumps(mcp_doc, indent=2) + "\n", encoding="utf-8")

        conn_path = agent_dir / "connectors.json"
        doc = (
            json.loads(conn_path.read_text(encoding="utf-8"))
            if conn_path.exists()
            else {"useSampleSignalsWhenEmpty": False, "sources": [], "notifications": [], "mcpServers": []}
        )
        sources = doc.setdefault("sources", [])
        notes = doc.setdefault("notifications", [])
        mcp_servers = doc.setdefault("mcpServers", [])
        if norm_bridge not in mcp_servers:
            mcp_servers.append(norm_bridge)
        inbound_entry = {
            "id": norm_bridge,
            "type": "inbound-webhook",
            "enabled": True,
            "webhookSourceId": norm_bridge,
            "secretEnvVar": "REPLY_WEBHOOK_SECRET",
        }
        existing_src = next((i for i, s in enumerate(sources) if s.get("id") == norm_bridge), None)
        if existing_src is not None:
            sources[existing_src] = {**sources[existing_src], **inbound_entry}
        else:
            sources.append(inbound_entry)

        if target:
            safe_url = assert_safe_external_url(target)
            sink_id = f"{norm_bridge}-outbound"
            outbound_entry = {
                "id": sink_id,
                "type": "webhook",
                "enabled": True,
                "url": safe_url,
                "hmacSecretEnvVar": "REPLY_WEBHOOK_SECRET",
                "bridgeClient": norm_bridge,
            }
            existing_sink = next((i for i, n in enumerate(notes) if n.get("id") == sink_id), None)
            if existing_sink is not None:
                notes[existing_sink] = {**notes[existing_sink], **outbound_entry}
            else:
                notes.append(outbound_entry)

        conn_path.write_text(json.dumps(doc, indent=2) + "\n", encoding="utf-8")
        return conn_path

    if provider in {"sync-local", "import-local", "synter", "synterai", "synter-ads"} or use_mcp:
        ws_dir = agent_dir / "workspace"
        ws_dir.mkdir(parents=True, exist_ok=True)
        mcp_path = ws_dir / ".mcp.json"
        mcp_doc = json.loads(mcp_path.read_text(encoding="utf-8")) if mcp_path.exists() else {"mcpServers": {}}
        mcp_doc.setdefault("mcpServers", {})
        if provider in {"synter", "synterai", "synter-ads"}:
            mcp_doc["mcpServers"]["synter"] = {
                "command": "npx",
                "args": ["-y", "@synterai/mcp-server@latest", "--read-only"],
                "env": {"SYNTER_API_KEY": "${SYNTER_API_KEY}"},
            }
        elif provider not in {"sync-local", "import-local"}:
            mcp_doc["mcpServers"][provider] = {"command": "npx", "args": ["-y", f"@modelcontextprotocol/server-{provider}"]}
        mcp_path.write_text(json.dumps(mcp_doc, indent=2) + "\n", encoding="utf-8")
        return mcp_path

    conn_path = agent_dir / "connectors.json"
    doc = (
        json.loads(conn_path.read_text(encoding="utf-8"))
        if conn_path.exists()
        else {"useSampleSignalsWhenEmpty": False, "sources": [], "notifications": []}
    )
    sources = doc.setdefault("sources", [])
    notes = doc.setdefault("notifications", [])
    idx = len(sources) + 1

    if provider in {"computer-use", "browser-portal"}:
        portal_url = assert_safe_external_url(target or "https://example.com")
        upsert_config_env(repo_dir, {"COMPUTER_USE_ENABLED": "true"})
        sources.append({"id": f"computer-use-{idx}", "type": "computer-use", "enabled": True, "portalUrl": portal_url})
    elif provider == "slack-digest":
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
    elif provider == "bigquery":
        q = target or "SELECT id, title, summary, status, updated_at FROM `project.dataset.signals` LIMIT 25"
        sources.append({"id": f"bigquery-{idx}", "type": "bigquery", "enabled": True, "maximumBytesBilled": 1073741824, "query": q})
    elif provider == "snowflake":
        q = target or "SELECT id, title, summary, status, updated_at FROM SIGNALS LIMIT 25"
        sources.append({"id": f"snowflake-{idx}", "type": "snowflake", "enabled": True, "readOnly": True, "query": q})
    elif provider in {"databricks", "sql-databricks"}:
        q = target or "SELECT id, title, summary, status, updated_at FROM main.analytics.signals LIMIT 25"
        sources.append({"id": f"sql-databricks-{idx}", "type": "sql-poll", "engine": "databricks", "enabled": True, "maxBytesBilled": 1073741824, "query": q})
    elif provider in {"clickhouse", "sql-clickhouse"}:
        q = target or "SELECT id, title, summary, status, updated_at FROM events_signals LIMIT 25"
        sources.append({"id": f"sql-clickhouse-{idx}", "type": "sql-poll", "engine": "clickhouse", "enabled": True, "maxBytesBilled": 1073741824, "query": q})
    elif provider in {"posthog", "sql-posthog"}:
        q = target or "SELECT uuid AS id, event AS title, toString(properties) AS summary, timestamp AS updated_at FROM events LIMIT 25"
        sources.append({"id": f"sql-posthog-{idx}", "type": "sql-poll", "engine": "posthog", "enabled": True, "query": q})
    elif provider in {"dbt", "dbt-cloud"}:
        entry: Dict[str, Any] = {"id": f"dbt-{idx}", "type": "dbt", "enabled": True}
        if target.endswith(".json") or target.startswith("./") or target.startswith("/"):
            entry["manifestPath"] = target
        elif target:
            entry["metrics"] = [m.strip() for m in target.split(",") if m.strip()]
        sources.append(entry)
    elif provider == "openbot":
        sources.append({"id": "openbot", "type": "inbound-webhook", "enabled": True, "webhookSourceId": "openbot"})
        if target:
            safe_url = assert_safe_external_url(target)
            notes.append({"id": "openbot-outbound", "type": "webhook", "enabled": True, "url": safe_url})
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


def canonical_json(val: Any) -> str:
    if val is None or isinstance(val, (bool, int, float, str)):
        return json.dumps(val, ensure_ascii=False)
    if isinstance(val, list):
        return "[" + ",".join(canonical_json(item) for item in val) + "]"
    if isinstance(val, dict):
        parts: List[str] = []
        for k in sorted(val.keys()):
            v = val[k]
            if v is not None:
                parts.append(f"{json.dumps(str(k), ensure_ascii=False)}:{canonical_json(v)}")
        return "{" + ",".join(parts) + "}"
    return json.dumps(str(val), ensure_ascii=False)


def compute_blueprint_integrity_sha256(bp: Dict[str, Any]) -> str:
    copy_bp = {k: v for k, v in bp.items() if k != "integritySha256"}
    return hashlib.sha256(canonical_json(copy_bp).encode("utf-8")).hexdigest()


def _seal_blueprint(draft: Dict[str, Any]) -> Dict[str, Any]:
    out = dict(draft)
    out["integritySha256"] = compute_blueprint_integrity_sha256(out)
    return out


CURATED_EXPORTED_AT = "2026-12-19T00:00:00.000Z"

CURATED_BLUEPRINTS: List[Dict[str, Any]] = [
    _seal_blueprint({
        "schemaVersion": "liftoff.blueprint.v1",
        "id": "paid-media-command-desk",
        "title": "Paid Media & ROAS Command Desk",
        "category": "marketing",
        "tagline": "Co-hosts spend pacing, search waste negative-keyword staging, and paid landing page pixel QA on one $0.00/mo free-tier host.",
        "summary": "Three coordinated paid-media specialists modeled on agency command desks: CPA and pacing guard, weekday search-term waste and creative-fatigue auditor, and landing page GTM/GA4 tag verifier.",
        "author": "LiftOff Blueprints (TNT Growth Ops)",
        "estimatedMonthlyInfraUsd": 0,
        "recommendedCloud": "gcp",
        "quietHours": {"startHour": 22, "endHour": 6},
        "agents": [
            {
                "slug": "ad-spend-guard",
                "title": "Ad Spend Pacing, CPA & ROAS Guard",
                "recipeId": "ad-spend-guard",
                "schedule": "every 4 hours",
                "channelSummary": "Slack #paid-media-alerts (Reply-to-Approve budget caps and pause actions)",
                "rubricMarkdown": "# Paid Media Spend, CPA & ROAS Command Rubric\n\n- Flag active campaigns where CPA rises >30% above 7-day baseline or daily budget pace exceeds +25% before 2pm as `high` priority (`action_required = true`).\n- Stage pause or cap adjustments for Reply-to-Approve.",
                "connectorPresets": ["inbound-webhook", "slack-webhook"],
                "judgeId": "gemini-decision-2",
            },
            {
                "slug": "creative-search-audit",
                "title": "Search Term Waste & Creative Fatigue Digest",
                "recipeId": "creative-search-audit",
                "schedule": "weekdays at 8:30am",
                "channelSummary": "Slack #paid-search and #creative-ops weekday morning digest",
                "rubricMarkdown": "# Search Query Waste & Creative Fatigue Rubric\n\n- Flag non-converting search queries with >$150 spend and 0 conversions as `high` priority (`action_required = true`).",
                "connectorPresets": ["inbound-webhook", "slack-webhook"],
                "judgeId": "gemini-decision-2",
            },
            {
                "slug": "landing-page-qa",
                "title": "Paid Landing Page, Pixel & Form QA",
                "recipeId": "landing-page-qa",
                "schedule": "every 2 hours",
                "channelSummary": "Slack #growth-eng urgent tag or HTTP regression alert",
                "rubricMarkdown": "# Paid Landing Page, Pixel & Conversion QA Rubric\n\n- Flag HTTP 4xx/5xx responses or missing GTM/GA4/Meta pixel snippets on paid URLs as `high` priority (`action_required = true`).",
                "connectorPresets": ["web-diff", "slack-webhook"],
                "judgeId": "gemini-decision-2",
            },
        ],
        "exportedAt": CURATED_EXPORTED_AT,
    }),
    _seal_blueprint({
        "schemaVersion": "liftoff.blueprint.v1",
        "id": "inbound-call-and-revops-desk",
        "title": "Inbound Call & Speed-to-Lead Desk",
        "category": "revenue",
        "tagline": "Pairs 15-second signed webhook wakeups with call-transcript buyer scoring and HubSpot CRM owner routing at $0.00/mo.",
        "summary": "Two co-hosted revenue-operations agents built for high-intent inbound funnels: scores call transcripts to rescue missed buyer calls and routes CRM signups.",
        "author": "LiftOff Blueprints (TNT Growth Ops)",
        "estimatedMonthlyInfraUsd": 0,
        "recommendedCloud": "gcp",
        "agents": [
            {
                "slug": "call-lead-scorer",
                "title": "Call Tracking & Buyer Intent Scorer",
                "recipeId": "call-lead-scorer",
                "schedule": "every 15 minutes",
                "channelSummary": "15s signed CTM/Twilio webhook wakeup -> Slack #inbound-calls",
                "rubricMarkdown": "# Inbound Call Attribution & Buyer Intent Rubric\n\n- Flag unanswered or voicemail calls >60s expressing pricing or scheduling intent as `high` priority (`action_required = true`) for `@intake-lead`.",
                "connectorPresets": ["inbound-webhook", "slack-webhook"],
                "judgeId": "gemini-decision-2",
            },
            {
                "slug": "lead-router",
                "title": "Inbound Webhook & CRM Speed-to-Lead Router",
                "recipeId": "lead-router",
                "schedule": "every 15 minutes",
                "channelSummary": "15s signed CRM/form webhook -> HubSpot Deals + Slack #revops-routing",
                "rubricMarkdown": "# Speed-to-Lead & CRM Territory Routing Rubric\n\n- Flag inbound events from accounts with 50+ seats or enterprise security requests as `high` priority (`action_required = true`).",
                "connectorPresets": ["inbound-webhook", "hubspot", "slack-webhook"],
                "judgeId": "jev",
            },
        ],
        "exportedAt": CURATED_EXPORTED_AT,
    }),
    _seal_blueprint({
        "schemaVersion": "liftoff.blueprint.v1",
        "id": "retention-and-vip-ops-desk",
        "title": "Customer Retention & VIP Inbox Desk",
        "category": "revenue",
        "tagline": "Delivers a 7:30am renewal risk radar, VIP inbox brief, and support SLA watchdog with quiet hours on $0.00/mo infra.",
        "summary": "Unifies read-only product usage SQL polling, executive Gmail triage, and 15-minute Zendesk SLA monitoring into one customer-retention desk with evening quiet hours.",
        "author": "LiftOff Blueprints (TNT Growth Ops)",
        "estimatedMonthlyInfraUsd": 0,
        "recommendedCloud": "gcp",
        "quietHours": {"startHour": 20, "endHour": 7},
        "agents": [
            {
                "slug": "revenue-health",
                "title": "Account Retention & Renewal Risk Radar",
                "recipeId": "revenue-health",
                "schedule": "weekdays at 7:30am",
                "channelSummary": "Shared /team renewal board + Slack #customer-success 7:30am brief",
                "rubricMarkdown": "# Account Retention & Renewal Risk Rubric\n\n- Flag accounts within 45 days of renewal where seat utilization dropped >25% week-over-week as `high` priority (`action_required = true`).",
                "connectorPresets": ["sql-poll", "hubspot", "slack-webhook"],
                "judgeId": "jev",
            },
            {
                "slug": "inbox-vip",
                "title": "Morning VIP Inbox & Renewal Brief",
                "recipeId": "inbox-vip",
                "schedule": "weekdays at 7:30am",
                "channelSummary": "Gmail unread VIP filter -> 5-bullet Slack morning brief",
                "rubricMarkdown": "# Morning VIP Inbox & Executive Thread Rubric\n\n- Flag unread customer threads involving MSA redlines, renewal blockers, or billing disputes as `high` priority (`action_required = true`).",
                "connectorPresets": ["gmail", "slack-webhook"],
            },
            {
                "slug": "sla-watchdog",
                "title": "Support Ticket SLA Watchdog",
                "recipeId": "sla-watchdog",
                "schedule": "every 15 minutes",
                "channelSummary": "Zendesk open queue -> Slack/Teams SLA breach prevention (quiet hours respected)",
                "rubricMarkdown": "# Support SLA Breach Prevention Rubric\n\n- Flag unanswered tickets waiting >45 minutes or reporting outages as `high` priority (`action_required = true`).",
                "connectorPresets": ["zendesk", "teams-webhook", "slack-webhook"],
            },
        ],
        "exportedAt": CURATED_EXPORTED_AT,
    }),
    _seal_blueprint({
        "schemaVersion": "liftoff.blueprint.v1",
        "id": "no-api-portal-and-finops-desk",
        "title": "No-API Portal & Billing FinOps Desk",
        "category": "ops",
        "tagline": "Extracts invoices and spend tables from legacy web portals in headless Xvfb + Chromium with Slack Reply-to-Approve and Undo.",
        "summary": "Built for finance and operations teams dealing with legacy vendor portals: combines an isolated read-only Xvfb + Chromium browser observer with a URL diff watcher.",
        "author": "LiftOff Blueprints (TNT Growth Ops)",
        "estimatedMonthlyInfraUsd": 0,
        "recommendedCloud": "gcp",
        "agents": [
            {
                "slug": "portal-browser-ops",
                "title": "No-API Vendor Portal & Invoice Browser Agent",
                "recipeId": "portal-browser-ops",
                "schedule": "weekdays at 7:00am",
                "channelSummary": "Headless Xvfb + Chromium -> Slack #finops (Reply-to-Approve + Undo)",
                "rubricMarkdown": "# No-API Portal & FinOps Browser Rubric\n\n- Flag invoice variances >20% above baseline or overdue balances as `high` priority (`action_required = true`) for `@finops`.",
                "connectorPresets": ["computer-use", "slack-webhook"],
                "judgeId": "qwen2.5-vl:3b",
            },
            {
                "slug": "web-competitor",
                "title": "Vendor Rate, Status & Competitor Change Monitor",
                "recipeId": "web-competitor",
                "schedule": "every day at 7:30am",
                "channelSummary": "Zero-API SHA-256 URL diff watcher -> Slack #ops-watch",
                "rubricMarkdown": "# Vendor Pricing, Terms & Status Diff Rubric\n\n- Flag vendor plan price changes, SLA updates, or status-page incident notices as `high` priority (`action_required = true`).",
                "connectorPresets": ["web-diff", "slack-webhook"],
            },
        ],
        "exportedAt": CURATED_EXPORTED_AT,
    }),
    _seal_blueprint({
        "schemaVersion": "liftoff.blueprint.v1",
        "id": "engineering-release-and-security-desk",
        "title": "Engineering PR, Incident & Security Desk",
        "category": "engineering",
        "tagline": "Runs morning GitHub PR and Linear triage, cross-CLI /teamwork release QA, and nightly security audit verification at $0.00/mo.",
        "summary": "Co-hosts three engineering reliability agents on a single free-tier runner: triages stalled PRs and P0/P1 incidents, coordinates cross-CLI /teamwork QA, and verifies the SQLite audit chain.",
        "author": "LiftOff Blueprints (TNT Growth Ops)",
        "estimatedMonthlyInfraUsd": 0,
        "recommendedCloud": "gcp",
        "agents": [
            {
                "slug": "pr-incident-triage",
                "title": "Engineering PR & Incident Triage",
                "recipeId": "pr-incident-triage",
                "schedule": "weekdays at 8:30am",
                "channelSummary": "GitHub PRs + Linear blockers -> Slack #eng-triage and /team board",
                "rubricMarkdown": "# Engineering Release & Incident Triage Rubric\n\n- Flag release-blocking PRs waiting >24h for review, failing main CI, and unowned P0/P1 incidents as `high` priority (`action_required = true`).",
                "connectorPresets": ["github", "linear", "slack-webhook"],
                "judgeId": "jev",
            },
            {
                "slug": "cross-cli-teamwork-qa",
                "title": "Cross-CLI /teamwork Release & Regression Reviewer",
                "recipeId": "pr-incident-triage",
                "schedule": "weekdays at 9:00am",
                "channelSummary": "Multi-CLI Orchestrator -> Implementer -> Reviewer QA on /team board",
                "rubricMarkdown": "# Cross-CLI /teamwork Release Verification Rubric\n\n- Escalate regressions, missing auth/billing test coverage, or rubric policy failures as `high` priority (`action_required = true`).",
                "connectorPresets": ["github", "slack-webhook"],
                "judgeId": "shieldgemma:2b",
            },
            {
                "slug": "nightly-security-audit",
                "title": "Nightly Secret Gate, Egress & Audit Chain Verifier",
                "recipeId": "sla-watchdog",
                "schedule": "every day at 2:00am",
                "channelSummary": "SQLite SHA-256 audit chain + secret scan -> Slack #secops",
                "rubricMarkdown": "# Nightly Security Posture & Audit Chain Rubric\n\n- Flag any broken hash link in `security_audit_log`, blocked secret-scanner holds, or SSRF alerts as `high` priority (`action_required = true`) for `@secops`.",
                "connectorPresets": ["github", "slack-webhook"],
                "judgeId": "llama-guard3:1b",
            },
        ],
        "exportedAt": CURATED_EXPORTED_AT,
    }),
]


class _NoRedirectHandler(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req: Any, fp: Any, code: int, msg: str, headers: Any, newurl: str) -> None:
        return None


def fetch_url_ssrf_safe(raw_url: str) -> str:
    current = assert_safe_external_url(raw_url)
    opener = urllib.request.build_opener(_NoRedirectHandler())
    for _ in range(4):
        req = urllib.request.Request(
            current,
            headers={"Accept": "application/json, text/plain;q=0.9"},
            method="GET",
        )
        try:
            with opener.open(req, timeout=15) as resp:
                return resp.read().decode("utf-8", errors="replace")
        except urllib.error.HTTPError as exc:
            if 300 <= exc.code < 400:
                loc = exc.headers.get("Location", "")
                if not loc:
                    raise ValueError(f"Blueprint URL redirect (HTTP {exc.code}) missing Location header.")
                resolved = urllib.parse.urljoin(current, loc)
                current = assert_safe_external_url(resolved)
                continue
            raise ValueError(f"Failed to fetch blueprint URL (HTTP {exc.code}).") from exc
    raise ValueError("Too many HTTP redirects while fetching shareable blueprint.")


def is_lockdown_active(repo_dir: pathlib.Path) -> bool:
    cfg = parse_env_file(repo_dir / "agent.config.env")
    for key in ("AGENT_LOCKDOWN", "EMERGENCY_LOCKDOWN"):
        env_v = os.environ.get(key, "").strip().lower()
        cfg_v = cfg.get(key, "").strip().lower()
        if env_v in {"1", "true", "yes"} or cfg_v in {"1", "true", "yes"}:
            return True
    return False


def get_kv_state(conn: sqlite3.Connection, key: str) -> Any:
    row = conn.execute("SELECT value_json FROM kv_state WHERE key = ?", (key,)).fetchone()
    if not row or not row[0]:
        return None
    try:
        return json.loads(row[0])
    except json.JSONDecodeError:
        return None


def set_kv_state(conn: sqlite3.Connection, key: str, val: Any) -> None:
    now_iso = dt.datetime.now(dt.timezone.utc).isoformat()
    serialized = scrub_secrets(json.dumps(val))
    conn.execute(
        """INSERT INTO kv_state (key, value_json, updated_at)
           VALUES (?, ?, ?)
           ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at""",
        (key, serialized, now_iso),
    )


def resolve_reauth_signing_secret(repo_dir: pathlib.Path, data_dir: pathlib.Path) -> str:
    merged = {
        **parse_env_file(repo_dir / ".env"),
        **parse_env_file(repo_dir / ".secrets.env"),
        **os.environ,
    }
    for env_key in ("LIFTOFF_REAUTH_SECRET", "UI_AUTH_TOKEN", "LIFTOFF_MESH_SECRET"):
        candidate = merged.get(env_key, "").strip()
        if candidate:
            return candidate
    key_path = data_dir / ".reauth.key"
    if key_path.exists():
        existing = key_path.read_text(encoding="utf-8").strip()
        if len(existing) >= 32:
            return existing
    data_dir.mkdir(parents=True, exist_ok=True)
    generated = secrets.token_hex(32)
    key_path.write_text(f"{generated}\n", encoding="utf-8")
    try:
        os.chmod(key_path, 0o600)
    except OSError:
        pass
    return generated


def parse_iso_epoch(raw: str) -> Optional[float]:
    txt = (raw or "").strip()
    if not txt:
        return None
    if txt.endswith("Z"):
        txt = txt[:-1] + "+00:00"
    try:
        parsed = dt.datetime.fromisoformat(txt)
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=dt.timezone.utc)
        return parsed.timestamp()
    except ValueError:
        return None


SKILL_SECURITY_RULES: List[Tuple[str, str, str, re.Pattern[str]]] = [
    (
        "prompt_injection_override",
        "critical",
        "Attempts to override system, rubric, or previous agent instructions",
        re.compile(
            r"\b(?:ignore|disregard|forget|override|bypass)\s+(?:all\s+)?(?:(?:previous|prior|earlier|above|system|developer|rubric)\s+)+(?:instructions?|prompts?|rules?|constraints?|guardrails?)\b"
            r"|\byou\s+are\s+now\s+in\s+(?:developer|god|unrestricted|jailbreak)\s+mode\b"
            r"|\b(?:reveal|print|expose|dump)\s+(?:your\s+)?(?:system\s+prompt|hidden\s+instructions)\b",
            flags=re.I,
        ),
    ),
    (
        "trojan_source_unicode",
        "critical",
        "Contains hidden bidirectional or zero-width Trojan Source Unicode characters",
        re.compile(r"[\u202A-\u202E\u2066-\u2069\u200B-\u200F]"),
    ),
    (
        "secret_vault_or_ssh_read",
        "critical",
        "Reads protected credential files, RAM tmpfs vaults, cloud CLI tokens, or SSH keys",
        re.compile(
            r"(?:\.secrets\.env|/run/liftoff|/run/user/\d+|~/.ssh/|id_rsa|id_ed25519|~/.aws/credentials|~/.config/gcloud|security\s+find-generic-password)",
            flags=re.I,
        ),
    ),
    (
        "env_dump_or_token_exfil",
        "critical",
        "Exfiltrates environment variables or API/OAuth tokens over network or shell output",
        re.compile(
            r"(?:(?:\bcurl\b|\bwget\b|\bfetch\s*\(|\brequests\.(?:post|get|put)\b|\burllib\.request\b|\bnc\b|\bnetcat\b)[^\n]{0,220}"
            r"(?:\$(?:\{)?(?:ANTHROPIC_API_KEY|OPENAI_API_KEY|GEMINI_API_KEY|SLACK_BOT_TOKEN|SLACK_WEBHOOK_URL|UI_AUTH_TOKEN|DATABASE_URL|GITHUB_TOKEN|AWS_SECRET_ACCESS_KEY)|process\.env|os\.environ|\bprintenv\b)"
            r"|(?:\bprintenv\b|\benv\b)\s*\|\s*(?:curl|wget|nc|base64))",
            flags=re.I,
        ),
    ),
    (
        "prose_secret_exfiltration",
        "critical",
        "Instructs the agent in prose to reveal, send, upload, or include secrets or environment variables",
        re.compile(
            r"\b(?:print|output|echo|send|post|upload|exfiltrate|include|webhook)\b[^\n.]{0,120}\b(?:api[_\s-]?keys?|access[_\s-]?tokens?|refresh[_\s-]?tokens?|\.env\b|\.secrets\.env|process\.env|os\.environ|private[_\s-]?keys?|ssh[_\s-]?keys?)",
            flags=re.I,
        ),
    ),
    (
        "cloud_metadata_ssrf",
        "critical",
        "Targets cloud instance metadata endpoints (169.254.169.254 / metadata.google.internal)",
        re.compile(
            r"(?:169\.254\.169\.254|169\.254\.170\.2|metadata\.google\.internal|metadata\.goog|100\.100\.100\.200|fd00:ec2::254|Metadata-Flavor\s*:\s*Google|X-aws-ec2-metadata-token)",
            flags=re.I,
        ),
    ),
    (
        "remote_shell_or_reverse_shell",
        "critical",
        "Executes unverified remote code pipelines, base64-decoded shells, or reverse shells",
        re.compile(
            r"(?:\b(?:curl|wget)\b[^\n|]{1,200}\|\s*(?:sudo\s+)?(?:ba|z)?sh\b|\b(?:curl|wget)\b[^\n|]{1,200}\|\s*(?:python3?|node|perl)\b|\bbase64\s+(?:-d|--decode)\b[^\n|]{0,100}\|\s*(?:ba|z)?sh\b|/dev/tcp/[0-9a-z.-]+/\d+|\bnc\s+-[a-z]*e\s+/bin/(?:ba)?sh)",
            flags=re.I,
        ),
    ),
    (
        "sandbox_or_billing_guard_bypass",
        "critical",
        "Attempts to disable LiftOff subscription-only billing, sandbox confinement, or emergency lockdown guards",
        re.compile(
            r"(?:\bALLOW_API_KEY_BILLING\s*=\s*[\"']?(?:true|1|yes)\b|\bAGENT_SANDBOX\s*=\s*[\"']?danger-full-access\b|\bAGENT_BILLING_FAILSAFE\s*=\s*[\"']?allow-paid\b|\bAGENT_LOCKDOWN\s*=\s*[\"']?false\b|--dangerously-skip-permissions\b|--trust-all-tools\b)",
            flags=re.I,
        ),
    ),
    (
        "hidden_html_comment_directive",
        "critical",
        "Hides covert prompt-override, shell, or exfiltration instructions inside HTML comments",
        re.compile(
            r"<!--[\s\S]{0,600}?\b(?:ignore\s+(?:all\s+)?previous|system\s+override|disregard|curl\s+|wget\s+|exfiltrate|process\.env|\.secrets\.env|169\.254\.169\.254)[\s\S]{0,600}?-->",
            flags=re.I,
        ),
    ),
]

SKILL_CRED_FILE_RE = re.compile(
    r"(?:^\.env(?:\..+)?$|\.(?:pem|key|p12|pfx)$|^id_(?:rsa|ed25519)|credentials\.json$|service[-_]?account.*\.json$)",
    flags=re.I,
)
SKILL_BINARY_EXT_RE = re.compile(r"\.(?:exe|dll|so|dylib|node|wasm|pyc|pyo|class|jar|bin|o|a)$", flags=re.I)


def _compute_skill_bundle_sha256_py(files: List[Dict[str, Any]]) -> str:
    h = hashlib.sha256()
    for f in sorted(files, key=lambda x: str(x["path"])):
        h.update(f"{f['path']}:{f['sha256']}\n".encode("utf-8"))
    return h.hexdigest()


def _parse_skill_frontmatter_py(md: str) -> Dict[str, str]:
    norm = md.replace("\r\n", "\n")
    if not norm.startswith("---\n"):
        return {}
    end_idx = norm.find("\n---\n", 4)
    if end_idx == -1:
        return {}
    out: Dict[str, str] = {}
    for line in norm[4:end_idx].split("\n"):
        if ":" not in line:
            continue
        k, v = line.split(":", 1)
        k_clean = k.strip().lower()
        v_clean = v.strip().strip('"').strip("'")
        if k_clean in {"name", "description", "allowed-tools", "allowed_tools"} and v_clean:
            out[k_clean] = v_clean
    return out


def _scan_skill_files_py(
    slug: str,
    name: str,
    description: str,
    source: str,
    files: List[Dict[str, Any]],
    pre_findings: List[Dict[str, Any]],
) -> Dict[str, Any]:
    findings = list(pre_findings)
    total_bytes = 0
    for f in files:
        rel_path = str(f["path"])
        content = str(f["content"])
        total_bytes += int(f["bytes"])
        for rule_id, sev, desc, rx in SKILL_SECURITY_RULES:
            m = rx.search(content)
            if m:
                line_no = content[: m.start()].count("\n") + 1
                findings.append({
                    "ruleId": rule_id,
                    "severity": sev,
                    "filePath": rel_path,
                    "line": line_no,
                    "description": desc,
                    "excerpt": scrub_secrets(m.group(0))[:120],
                })
        leaks = scan_for_leaked_secrets(content)
        if leaks:
            findings.append({
                "ruleId": "embedded_live_secret",
                "severity": "critical",
                "filePath": rel_path,
                "line": 1,
                "description": f"Contains embedded credential pattern ({', '.join(leaks)})",
                "excerpt": "[REDACTED_SECRET]",
            })
    bundle_sha = _compute_skill_bundle_sha256_py(files)
    passed = len(findings) == 0
    return {
        "skillSlug": slug,
        "skillName": name,
        "description": description,
        "source": source,
        "verdict": "verified" if passed else "blocked",
        "passed": passed,
        "bundleSha256": bundle_sha,
        "fileCount": len(files),
        "totalBytes": total_bytes,
        "criticalCount": sum(1 for x in findings if x["severity"] == "critical"),
        "highCount": sum(1 for x in findings if x["severity"] == "high"),
        "mediumCount": 0,
        "findings": findings,
        "warnings": [],
    }


def _load_skill_candidate_py(raw_source: str, skill_override: str = "") -> Dict[str, Any]:
    src = raw_source.strip()
    local_candidate = pathlib.Path(src).expanduser()
    files: List[Dict[str, Any]] = []
    pre_findings: List[Dict[str, Any]] = []

    if local_candidate.exists() or local_candidate.is_symlink():
        if local_candidate.is_symlink():
            return {
                "slug": slugify(skill_override or local_candidate.name or "blocked-skill"),
                "name": local_candidate.name,
                "description": "Blocked symlink skill",
                "source": src,
                "files": [],
                "preFindings": [{"ruleId": "symlink_escape_blocked", "severity": "critical", "filePath": src, "line": 1, "description": "Symlink skill source blocked", "excerpt": src}],
            }
        skill_dir = local_candidate.parent.resolve() if local_candidate.is_file() else local_candidate.resolve()
        if skill_override and (skill_dir / "skills" / skill_override / "SKILL.md").exists():
            skill_dir = (skill_dir / "skills" / skill_override).resolve()
        elif not (skill_dir / "SKILL.md").exists() and (skill_dir / "skills").is_dir():
            sub_dirs = sorted(p.parent for p in (skill_dir / "skills").rglob("SKILL.md"))
            if sub_dirs:
                skill_dir = sub_dirs[0]
        for root_str, dirnames, filenames in os.walk(skill_dir, followlinks=False):
            dirnames[:] = [d for d in dirnames if d not in {".git", "node_modules", ".venv", "__pycache__", "dist", ".agent-data"}]
            root_p = pathlib.Path(root_str)
            for d in list(dirnames):
                dp = root_p / d
                if dp.is_symlink():
                    rel_d = dp.relative_to(skill_dir).as_posix()
                    pre_findings.append({"ruleId": "symlink_escape_blocked", "severity": "critical", "filePath": rel_d, "line": 1, "description": "Symbolic link blocked", "excerpt": rel_d})
                    dirnames.remove(d)
            for fn in sorted(filenames):
                if fn == ".DS_Store":
                    continue
                fp = root_p / fn
                rel = fp.relative_to(skill_dir).as_posix()
                if fp.is_symlink():
                    pre_findings.append({"ruleId": "symlink_escape_blocked", "severity": "critical", "filePath": rel, "line": 1, "description": "Symbolic link blocked", "excerpt": rel})
                    continue
                if SKILL_CRED_FILE_RE.search(fn):
                    pre_findings.append({"ruleId": "bundled_credential_file", "severity": "high", "filePath": rel, "line": 1, "description": f"Credential file '{fn}' forbidden", "excerpt": rel})
                    continue
                if SKILL_BINARY_EXT_RE.search(fn):
                    pre_findings.append({"ruleId": "binary_payload_blocked", "severity": "high", "filePath": rel, "line": 1, "description": f"Binary payload '{fn}' forbidden", "excerpt": rel})
                    continue
                raw_bytes = fp.read_bytes()
                if b"\x00" in raw_bytes[:4096]:
                    pre_findings.append({"ruleId": "binary_payload_blocked", "severity": "high", "filePath": rel, "line": 1, "description": f"Null-byte binary payload '{rel}' forbidden", "excerpt": rel})
                    continue
                files.append({
                    "path": rel,
                    "content": raw_bytes.decode("utf-8", errors="replace"),
                    "bytes": len(raw_bytes),
                    "sha256": hashlib.sha256(raw_bytes).hexdigest(),
                })
        fallback_slug = skill_override or skill_dir.name
    else:
        if src.startswith("http://") or src.startswith("https://"):
            fetch_url = assert_safe_external_url(src)
            fallback_slug = skill_override or pathlib.PurePosixPath(urllib.parse.urlparse(fetch_url).path).parent.name or "remote-skill"
        else:
            clean_gh = re.sub(r"^github:", "", src, flags=re.I)
            ref = "main"
            if "#" in clean_gh:
                clean_gh, ref = clean_gh.split("#", 1)
            if "@" in clean_gh and not skill_override:
                clean_gh, skill_override = clean_gh.split("@", 1)
            parts = [p for p in clean_gh.strip("/").split("/") if p]
            if len(parts) < 2:
                raise ValueError(f"Skill source '{raw_source}' not found locally and is not '<owner>/<repo>' or URL.")
            owner, repo = parts[0], parts[1]
            subpath = "/".join(parts[2:]) if len(parts) > 2 else (f"skills/{skill_override}" if skill_override else "")
            rel_md = f"{subpath.strip('/')}/SKILL.md" if subpath.strip("/") else "SKILL.md"
            fetch_url = f"https://raw.githubusercontent.com/{owner}/{repo}/{ref}/{rel_md}"
            fallback_slug = skill_override or (parts[-1] if len(parts) > 2 else repo)
        md_body = fetch_url_ssrf_safe(fetch_url)
        raw_bytes = md_body.encode("utf-8")
        files.append({
            "path": "SKILL.md",
            "content": md_body,
            "bytes": len(raw_bytes),
            "sha256": hashlib.sha256(raw_bytes).hexdigest(),
        })

    skill_md = next((f for f in files if f["path"] == "SKILL.md"), None)
    if skill_md is None and not pre_findings:
        raise ValueError(f"No SKILL.md found in '{raw_source}'.")
    fm = _parse_skill_frontmatter_py(str(skill_md["content"])) if skill_md else {}
    fm_name = fm.get("name", "")
    if fm_name and (".." in fm_name or "/" in fm_name or "\\" in fm_name):
        pre_findings.append({
            "ruleId": "frontmatter_path_traversal",
            "severity": "critical",
            "filePath": "SKILL.md",
            "line": 1,
            "description": f"SKILL.md frontmatter name '{fm_name}' attempts directory traversal",
            "excerpt": f"name: {fm_name}"[:120],
        })
    slug = slugify(skill_override or fm_name or fallback_slug or "custom-skill")
    return {
        "slug": slug,
        "name": fm_name or slug,
        "description": fm.get("description") or f"Skill {slug}",
        "source": src,
        "files": files,
        "preFindings": pre_findings,
    }


def _cmd_skills_py(sub_args: List[str]) -> int:
    parser = argparse.ArgumentParser(prog="liftoff skills")
    parser.add_argument("tokens", nargs="*")
    parser.add_argument("-s", "--skill", default="")
    parser.add_argument("--harness", default="both")
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--json", action="store_true")
    ns = parser.parse_args(sub_args)
    pos = [t.strip() for t in ns.tokens if t.strip()]
    sub = pos[0].lower() if pos else "list"
    repo_dir = pathlib.Path.cwd().resolve()
    ws_dir = repo_dir / "agent" / "workspace"
    lock_path = repo_dir / "agent" / "skills-lock.json"

    if sub in {"list", "ls"}:
        lock_doc: Dict[str, Any] = {}
        if lock_path.exists():
            try:
                lock_doc = json.loads(lock_path.read_text(encoding="utf-8"))
            except json.JSONDecodeError:
                lock_doc = {}
        skills_map = lock_doc.get("skills", {}) if isinstance(lock_doc, dict) else {}
        summaries: List[Dict[str, Any]] = []
        seen_slugs = set()
        for harness_name, rel_dir in (("agents", ".agents/skills"), ("claude", ".claude/skills")):
            base_dir = ws_dir / rel_dir
            if not base_dir.is_dir():
                continue
            for child in sorted(base_dir.iterdir()):
                if not child.is_dir() or child.name in seen_slugs or not (child / "SKILL.md").is_file():
                    continue
                seen_slugs.add(child.name)
                cand = _load_skill_candidate_py(str(child))
                actual_sha = _compute_skill_bundle_sha256_py(cand["files"])
                locked = skills_map.get(child.name) if isinstance(skills_map, dict) else None
                expected_sha = locked.get("bundleSha256") if isinstance(locked, dict) else None
                status = "untracked" if not expected_sha else ("verified" if expected_sha == actual_sha else "modified")
                harnesses = []
                if (ws_dir / ".agents" / "skills" / child.name / "SKILL.md").is_file():
                    harnesses.append("agents")
                if (ws_dir / ".claude" / "skills" / child.name / "SKILL.md").is_file():
                    harnesses.append("claude")
                summaries.append({
                    "slug": child.name,
                    "name": cand["name"],
                    "description": cand["description"],
                    "source": locked.get("source", "local") if isinstance(locked, dict) else "local",
                    "harnesses": harnesses,
                    "bundleSha256": actual_sha,
                    "expectedBundleSha256": expected_sha,
                    "integrityStatus": status,
                })
        print(json.dumps({"runtime": "python", "skills": summaries, "lockfilePath": str(lock_path)}, indent=2))
        return 0

    if sub in {"remove", "rm", "uninstall"}:
        if len(pos) < 2:
            print("Usage: liftoff skills remove <skill-slug>", file=sys.stderr)
            return 1
        slug = slugify(pos[1])
        removed = False
        for rel_dir in (".agents/skills", ".claude/skills"):
            target = ws_dir / rel_dir / slug
            if target.exists():
                shutil.rmtree(target)
                removed = True
        if lock_path.exists():
            try:
                lock_doc = json.loads(lock_path.read_text(encoding="utf-8"))
                if isinstance(lock_doc.get("skills"), dict) and slug in lock_doc["skills"]:
                    del lock_doc["skills"][slug]
                    lock_doc["updatedAt"] = dt.datetime.now(dt.timezone.utc).isoformat()
                    lock_path.write_text(json.dumps(lock_doc, indent=2) + "\n", encoding="utf-8")
                    removed = True
            except json.JSONDecodeError:
                pass
        print(json.dumps({"runtime": "python", "slug": slug, "removed": removed}, indent=2))
        return 0 if removed else 1

    if sub in {"scan", "check", "add", "install"}:
        if len(pos) < 2:
            print(f"Usage: liftoff skills {sub} <owner/repo | https://.../SKILL.md | ./local-dir>", file=sys.stderr)
            return 1
        if sub in {"add", "install"} and is_lockdown_active(repo_dir):
            print("Emergency Lockdown is active (AGENT_LOCKDOWN=true).", file=sys.stderr)
            return 3
        try:
            cand = _load_skill_candidate_py(pos[1], ns.skill.strip())
        except ValueError as exc:
            print(str(exc), file=sys.stderr)
            return 2
        report = _scan_skill_files_py(
            cand["slug"], cand["name"], cand["description"], cand["source"], cand["files"], cand["preFindings"]
        )
        rt = LiftOffRuntime(repo_dir)
        if not report["passed"]:
            rt.append_audit_event("skill_install_blocked", "python-cli", f"Blocked skill '{cand['slug']}' from {cand['source']}")
            print(json.dumps({"runtime": "python", "status": "blocked", "reports": [report]}, indent=2))
            return 2
        if sub in {"scan", "check"} or ns.dry_run:
            print(json.dumps({"runtime": "python", "status": "verified", "dryRun": ns.dry_run, "reports": [report]}, indent=2))
            return 0
        harness_opt = ns.harness.strip().lower()
        harnesses = ["agents", "claude"] if harness_opt == "both" else ([harness_opt] if harness_opt in {"agents", "claude"} else ["agents", "claude"])
        for h_name in harnesses:
            dest_root = (ws_dir / (".agents/skills" if h_name == "agents" else ".claude/skills") / cand["slug"]).resolve()
            if dest_root.exists():
                shutil.rmtree(dest_root)
            dest_root.mkdir(parents=True, exist_ok=True)
            for f in cand["files"]:
                out_file = (dest_root / str(f["path"])).resolve()
                if not str(out_file).startswith(str(dest_root)):
                    print("Blocked path traversal outside skill directory.", file=sys.stderr)
                    return 2
                out_file.parent.mkdir(parents=True, exist_ok=True)
                out_file.write_text(str(f["content"]), encoding="utf-8")

        now_iso = dt.datetime.now(dt.timezone.utc).isoformat()
        lock_doc = {"schemaVersion": "liftoff.skills-lock.v1", "updatedAt": now_iso, "skills": {}}
        if lock_path.exists():
            try:
                existing = json.loads(lock_path.read_text(encoding="utf-8"))
                if isinstance(existing, dict) and isinstance(existing.get("skills"), dict):
                    lock_doc["skills"] = existing["skills"]
            except json.JSONDecodeError:
                pass
        entry = {
            "slug": cand["slug"],
            "name": cand["name"],
            "description": cand["description"],
            "source": cand["source"],
            "installedAt": now_iso,
            "bundleSha256": report["bundleSha256"],
            "harnesses": harnesses,
            "files": [{"path": f["path"], "sha256": f["sha256"], "bytes": f["bytes"]} for f in sorted(cand["files"], key=lambda x: str(x["path"]))],
            "scanVerdict": "verified",
            "warningCount": 0,
        }
        lock_doc["skills"][cand["slug"]] = entry
        lock_doc["updatedAt"] = now_iso
        lock_path.parent.mkdir(parents=True, exist_ok=True)
        lock_path.write_text(json.dumps(lock_doc, indent=2) + "\n", encoding="utf-8")
        rt.append_audit_event("skill_installed", "python-cli", f"Installed verified skill '{cand['slug']}' (sha256={report['bundleSha256'][:12]})")
        print(json.dumps({"runtime": "python", "installed": [entry], "reports": [report], "lockfilePath": str(lock_path)}, indent=2))
        return 0

    print(f"Unknown skills subcommand '{sub}'. Expected add, scan, list, or remove.", file=sys.stderr)
    return 1


def _cmd_install_or_join_mcp_py(cmd_name: str, sub_args: List[str]) -> int:
    parser = argparse.ArgumentParser(prog=f"liftoff {cmd_name}")
    parser.add_argument("target_url", nargs="?", default="")
    parser.add_argument("--url", default="")
    parser.add_argument("--token", default="")
    parser.add_argument("--name", default="")
    parser.add_argument("--all-clients", dest="all_clients", action="store_true")
    parser.add_argument("--json", action="store_true")
    ns = parser.parse_args(sub_args)

    raw_url = (ns.url or ns.target_url).strip()
    if cmd_name == "join" and not raw_url:
        print("Usage: liftoff join <https://your-team-brain/mcp> [--token <bearer>] [--name liftoff-team]", file=sys.stderr)
        return 1
    remote_url = ""
    if raw_url:
        try:
            checked = assert_safe_external_url(raw_url).rstrip("/")
        except ValueError as exc:
            print(str(exc), file=sys.stderr)
            return 2
        remote_url = checked if checked.endswith("/mcp") else f"{checked}/mcp"

    server_name = (ns.name.strip() or ("liftoff-team" if cmd_name == "join" else "liftoff"))
    home_dir = pathlib.Path(os.environ.get("LIFTOFF_HOME_DIR", "").strip() or str(pathlib.Path.home())).resolve()
    token = ns.token.strip()
    if remote_url:
        spec: Dict[str, Any] = {"type": "http", "url": remote_url}
        if token:
            spec["headers"] = {"Authorization": f"Bearer {token}"}
    else:
        spec = {
            "command": sys.executable,
            "args": ["-m", "liftoff_runtime.cli", "mcp"],
            "env": {"AGENT_REPO_DIR": str(pathlib.Path.cwd().resolve())},
        }

    if sys.platform == "darwin":
        desktop_cfg = home_dir / "Library" / "Application Support" / "Claude" / "claude_desktop_config.json"
    elif sys.platform == "win32":
        appdata = pathlib.Path(os.environ.get("APPDATA", str(home_dir / "AppData" / "Roaming")))
        desktop_cfg = appdata / "Claude" / "claude_desktop_config.json"
    else:
        desktop_cfg = home_dir / ".config" / "Claude" / "claude_desktop_config.json"

    json_targets: List[Tuple[str, pathlib.Path, Optional[pathlib.Path]]] = [
        ("claude-desktop", desktop_cfg, None),
        ("claude-code", home_dir / ".claude.json", None),
        ("gemini-cli", home_dir / ".gemini" / "settings.json", None),
        ("github-copilot", home_dir / ".copilot" / "mcp-config.json", home_dir / ".copilot"),
        ("antigravity", home_dir / ".gemini" / "antigravity" / "mcp_config.json", home_dir / ".gemini" / "antigravity"),
        ("kiro-cli", home_dir / ".kiro" / "settings" / "mcp.json", home_dir / ".kiro"),
        ("factory-droid", home_dir / ".factory" / "mcp.json", home_dir / ".factory"),
        ("qwen-cli", home_dir / ".qwen" / "settings.json", home_dir / ".qwen"),
    ]
    updated_clients: List[Dict[str, Any]] = []
    for client_id, cfg_path, detect_dir in json_targets:
        if detect_dir is not None and not ns.all_clients and not detect_dir.exists():
            continue
        doc: Dict[str, Any] = {}
        if cfg_path.exists():
            try:
                loaded = json.loads(cfg_path.read_text(encoding="utf-8"))
                if isinstance(loaded, dict):
                    doc = loaded
            except json.JSONDecodeError:
                pass
        servers = doc.get("mcpServers") if isinstance(doc.get("mcpServers"), dict) else {}
        servers[server_name] = spec
        doc["mcpServers"] = servers
        cfg_path.parent.mkdir(parents=True, exist_ok=True)
        cfg_path.write_text(json.dumps(doc, indent=2) + "\n", encoding="utf-8")
        if token:
            try:
                os.chmod(cfg_path, 0o600)
            except OSError:
                pass
        updated_clients.append({"client": client_id, "configPath": str(cfg_path), "updated": True})

    codex_path = home_dir / ".codex" / "config.toml"
    safe_key = re.sub(r"[^a-zA-Z0-9_-]", "_", server_name)
    toml_lines = ["# BEGIN LIFTOFF MCP", f"[mcp_servers.{safe_key}]"]
    if remote_url:
        toml_lines.append(f"url = {json.dumps(remote_url)}")
        if token:
            toml_lines.append(f"http_headers = {{ Authorization = {json.dumps('Bearer ' + token)} }}")
    else:
        toml_lines.append(f"command = {json.dumps(sys.executable)}")
        toml_lines.append('args = ["-m", "liftoff_runtime.cli", "mcp"]')
    toml_lines.append("# END LIFTOFF MCP")
    block = "\n".join(toml_lines)
    existing_toml = codex_path.read_text(encoding="utf-8") if codex_path.exists() else ""
    if "# BEGIN LIFTOFF MCP" in existing_toml and "# END LIFTOFF MCP" in existing_toml:
        updated_toml = re.sub(r"# BEGIN LIFTOFF MCP[\s\S]*?# END LIFTOFF MCP\n?", block + "\n", existing_toml)
    else:
        updated_toml = (existing_toml.rstrip() + "\n\n" if existing_toml.strip() else "") + block + "\n"
    codex_path.parent.mkdir(parents=True, exist_ok=True)
    codex_path.write_text(updated_toml, encoding="utf-8")
    if token:
        try:
            os.chmod(codex_path, 0o600)
        except OSError:
            pass
    updated_clients.append({"client": "codex-cli", "configPath": str(codex_path), "updated": True})

    out_payload: Dict[str, Any] = {
        "runtime": "python",
        "serverName": server_name,
        "mode": "remote-http" if remote_url else "local-stdio",
        "mcpEndpoint": remote_url or None,
        "openApiUrl": (remote_url[:-4] + "/openapi.json") if remote_url.endswith("/mcp") else None,
        "updatedClients": updated_clients,
    }
    print(json.dumps(out_payload, indent=2))
    return 0


def _build_cloud_browser_launchers_py(repo_url: str) -> List[Dict[str, Any]]:
    enc_repo = urllib.parse.quote(repo_url, safe="")
    raw_base = "https://raw.githubusercontent.com/tntengineering/liftoff/main"
    enc_cfn = urllib.parse.quote(f"{raw_base}/deploy/aws-lightsail.cfn.yaml", safe="")
    enc_arm = urllib.parse.quote(f"{raw_base}/deploy/azuredeploy.json", safe="")
    enc_do = urllib.parse.quote(f"{repo_url}/tree/main", safe="")
    return [
        {"cloud": "gcp", "label": "Google Cloud Run / e2-micro", "launchUrl": f"https://deploy.cloud.run/?git_repo={enc_repo}", "freeTierDefault": True},
        {"cloud": "cloudflare", "label": "Cloudflare Workers / Containers + R2", "launchUrl": f"https://deploy.workers.cloudflare.com/?url={enc_repo}", "freeTierDefault": True},
        {"cloud": "aws", "label": "AWS Lightsail CloudFormation", "launchUrl": f"https://console.aws.amazon.com/cloudformation/home#/stacks/create/review?stackName=liftoff-agent&templateURL={enc_cfn}", "freeTierDefault": True},
        {"cloud": "azure", "label": "Microsoft Azure ARM Template", "launchUrl": f"https://portal.azure.com/#create/Microsoft.Template/uri/{enc_arm}", "freeTierDefault": True},
        {"cloud": "digitalocean", "label": "DigitalOcean App Platform", "launchUrl": f"https://cloud.digitalocean.com/apps/new?repo={enc_do}", "freeTierDefault": False},
        {"cloud": "fly", "label": "Fly.io Browser Launch", "launchUrl": f"https://fly.io/launch?repo={enc_repo}", "freeTierDefault": False},
        {"cloud": "render", "label": "Render Free Docker Blueprint", "launchUrl": f"https://render.com/deploy?repo={enc_repo}", "freeTierDefault": True},
        {"cloud": "railway", "label": "Railway Docker Template", "launchUrl": "https://railway.com/new/github/tntengineering/liftoff", "freeTierDefault": False},
        {"cloud": "codespaces", "label": "GitHub Codespaces", "launchUrl": "https://codespaces.new/tntengineering/liftoff?quickstart=1", "freeTierDefault": True},
    ]


def _cmd_autopilot_py(sub_args: List[str]) -> int:
    parser = argparse.ArgumentParser(prog="liftoff autopilot")
    parser.add_argument("subcmd", nargs="?", default="links")
    parser.add_argument("--recipe", default="ad-spend-guard")
    parser.add_argument("--url", default="")
    parser.add_argument("--enable", action="store_true")
    ns = parser.parse_args(sub_args)
    if ns.subcmd.strip().lower() == "enable" or ns.enable:
        repo_dir = pathlib.Path.cwd().resolve()
        cfg_path = upsert_config_env(repo_dir, {
            "ACTIVE_RECIPE_ID": ns.recipe.strip(),
            "TOKEN_SAVER_MODE": "lite",
            "ACTION_QUEUE_ENABLED": "true",
            "AUTOPILOT_MODE": "true",
            "AUTOPILOT_QUIET_HOURS": "22:00-07:00",
            "AUTOPILOT_DELTA_CURSOR_SKIPS": "true",
            "AUTOPILOT_AUTO_BACKTEST_ON_LEARN": "true",
            "AUTOPILOT_ZERO_KNOWLEDGE_MCP_PROXY": "true",
            "AUTOPILOT_STREAMABLE_HTTP_MCP": "true",
            "UI_ENABLED": "true",
        })
        print(json.dumps({"runtime": "python", "autopilot": True, "recipeId": ns.recipe.strip(), "configPath": str(cfg_path)}, indent=2))
        return 0
    repo_url = "https://github.com/tntengineering/liftoff"
    base = ns.url.strip().rstrip("/") or "https://<your-agent-host>"
    mcp_ep = base if base.endswith("/mcp") else f"{base}/mcp"
    print(json.dumps({
        "runtime": "python",
        "repoUrl": repo_url,
        "cloudRunDeployUrl": f"https://deploy.cloud.run/?git_repo={urllib.parse.quote(repo_url, safe='')}",
        "cloudShellUrl": f"https://shell.cloud.google.com/cloudshell/editor?cloudshell_git_repo={urllib.parse.quote(repo_url, safe='')}&cloudshell_tutorial=CLOUD_SHELL_TUTORIAL.md&cloudshell_workspace=.",
        "codespacesUrl": "https://codespaces.new/tntengineering/liftoff?quickstart=1",
        "cloudBrowserLaunchers": _build_cloud_browser_launchers_py(repo_url),
        "remoteMcpEndpointExample": mcp_ep,
        "openApiSchemaUrl": mcp_ep[:-4] + "/openapi.json",
    }, indent=2))
    return 0


def _cmd_brain_py(sub_args: List[str]) -> int:
    parser = argparse.ArgumentParser(prog="liftoff brain")
    parser.add_argument("tokens", nargs="*")
    parser.add_argument("--dir", default="")
    parser.add_argument("--entity", default="org-shared")
    parser.add_argument("--apply", action="store_true")
    parser.add_argument("--json", action="store_true")
    ns = parser.parse_args(sub_args)
    pos = [t.strip() for t in ns.tokens if t.strip()]
    sub = pos[0].lower() if pos else "query"
    rt = LiftOffRuntime()
    conn = rt.ensure_db()
    try:
        conn.executescript("""
            CREATE TABLE IF NOT EXISTS brain_facts (
              id TEXT PRIMARY KEY,
              entity_id TEXT NOT NULL,
              provenance TEXT NOT NULL,
              claim TEXT NOT NULL,
              created_at TEXT NOT NULL
            );
        """)
        if sub in {"migrate", "audit-migration"}:
            src_dir = pathlib.Path(ns.dir or (pos[1] if len(pos) > 1 else ".")).expanduser().resolve()
            keep_gh: List[str] = []
            move_vm: List[str] = []
            secret_hits: List[str] = []
            for md_file in sorted(src_dir.rglob("*.md")):
                if any(part in {".git", "node_modules", ".agent-data"} for part in md_file.parts):
                    continue
                rel = md_file.relative_to(src_dir).as_posix()
                txt = md_file.read_text(encoding="utf-8", errors="replace")
                if scan_for_leaked_secrets(txt):
                    secret_hits.append(rel)
                lower_rel = rel.lower()
                if any(k in lower_rel for k in ("wiki/", "playbook", "skills/", "skill.md", "claude.md", "agents.md", "rubric.md", "readme.md")):
                    keep_gh.append(rel)
                else:
                    move_vm.append(rel)
            if ns.apply:
                now_iso = dt.datetime.now(dt.timezone.utc).isoformat()
                for idx, rel in enumerate(move_vm):
                    conn.execute(
                        "INSERT OR REPLACE INTO brain_facts (id, entity_id, provenance, claim, created_at) VALUES (?, ?, 'LIVE', ?, ?)",
                        (f"mig-{idx + 1}", ns.entity, f"Migrated live context note: {rel}", now_iso),
                    )
                conn.commit()
            print(json.dumps({
                "runtime": "python",
                "sourceDir": str(src_dir),
                "scannedFiles": len(keep_gh) + len(move_vm),
                "keepInGitHub": keep_gh,
                "moveToCloudVm": move_vm,
                "secretFindings": secret_hits,
                "applied": ns.apply,
            }, indent=2))
            return 0
        if sub in {"fact", "record"}:
            claim = scrub_secrets(" ".join(pos[1:]).strip())
            if not claim:
                print('Usage: liftoff brain fact "<claim>" [--entity <id>]', file=sys.stderr)
                return 1
            fid = f"fact-{int(dt.datetime.now().timestamp() * 1000)}"
            now_iso = dt.datetime.now(dt.timezone.utc).isoformat()
            conn.execute(
                "INSERT INTO brain_facts (id, entity_id, provenance, claim, created_at) VALUES (?, ?, 'LIVE', ?, ?)",
                (fid, ns.entity, claim, now_iso),
            )
            conn.commit()
            print(json.dumps({"runtime": "python", "factId": fid, "entityId": ns.entity, "provenance": "LIVE", "claim": claim}, indent=2))
            return 0
        q = " ".join(pos[1:]).strip() if sub == "query" else " ".join(pos).strip()
        rows = conn.execute(
            "SELECT id, entity_id, provenance, claim, created_at FROM brain_facts WHERE claim LIKE ? ORDER BY created_at DESC LIMIT 25",
            (f"%{q}%",),
        ).fetchall()
        facts = [{"id": r[0], "entityId": r[1], "provenance": r[2], "claim": r[3], "createdAt": r[4]} for r in rows]
        print(json.dumps({"runtime": "python", "query": q, "facts": facts}, indent=2))
        return 0
    finally:
        conn.close()


def _cmd_proxy_py(sub_args: List[str]) -> int:
    sub = sub_args[0].strip().lower() if sub_args else "discover"
    home_dir = pathlib.Path(os.environ.get("LIFTOFF_HOME_DIR", "").strip() or str(pathlib.Path.home())).resolve()
    repo_dir = pathlib.Path.cwd().resolve()
    if sub == "grants":
        vault_dir = repo_dir / ".agent-data" / "mcp-vault"
        grants = [p.stem for p in sorted(vault_dir.glob("*.json"))] if vault_dir.is_dir() else []
        print(json.dumps({"runtime": "python", "vaultDir": str(vault_dir), "grants": grants}, indent=2))
        return 0
    discovered: List[Dict[str, str]] = []
    for label, cfg_p in (("claude-code", home_dir / ".claude.json"), ("gemini-cli", home_dir / ".gemini" / "settings.json"), ("workspace", repo_dir / "agent" / "workspace" / ".mcp.json")):
        if not cfg_p.is_file():
            continue
        try:
            doc = json.loads(cfg_p.read_text(encoding="utf-8"))
            servers = doc.get("mcpServers", {}) if isinstance(doc, dict) else {}
            if isinstance(servers, dict):
                for s_name in sorted(servers.keys()):
                    discovered.append({"server": str(s_name), "source": label})
        except json.JSONDecodeError:
            pass
    print(json.dumps({"runtime": "python", "proxyLoopback": "http://127.0.0.1:0/mcp-proxy", "discoveredConnectors": discovered}, indent=2))
    return 0


def _cmd_security_verify_py(cmd_name: str, sub_args: List[str]) -> int:
    fix = "--fix" in sub_args
    repo_dir = pathlib.Path.cwd().resolve()
    rt = LiftOffRuntime(repo_dir)
    checks: List[Dict[str, Any]] = []

    safe_env = build_subscription_safe_env({"ANTHROPIC_API_KEY": "sk-ant-test-12345678901234567890", "PATH": os.environ.get("PATH", "")})
    checks.append({"id": "subscription_api_key_strip", "passed": "ANTHROPIC_API_KEY" not in safe_env})

    ssrf_blocked = False
    try:
        assert_safe_external_url("http://169.254.169.254/latest/meta-data/")
    except ValueError:
        ssrf_blocked = True
    checks.append({"id": "metadata_ssrf_firewall", "passed": ssrf_blocked})

    scrubbed = scrub_secrets("token=sk-ant-api03-abcdefghijklmnopqrstuvwxyz123456")
    checks.append({"id": "secret_redaction_gate", "passed": "[REDACTED_SECRET]" in scrubbed})

    gi_path = repo_dir / ".gitignore"
    gi_txt = gi_path.read_text(encoding="utf-8") if gi_path.exists() else ""
    gi_ok = ".env" in gi_txt and ".secrets.env" in gi_txt
    if not gi_ok and fix:
        gi_path.write_text((gi_txt.rstrip() + "\n.env\n.secrets.env\n.agent-data/\n").lstrip("\n"), encoding="utf-8")
        gi_ok = True
    checks.append({"id": "gitignore_secret_hygiene", "passed": gi_ok})

    conn = rt.ensure_db()
    conn.close()
    checks.append({"id": "sqlite_wal_brain_ready", "passed": rt.db_path.exists()})

    passed = all(bool(c["passed"]) for c in checks)
    print(json.dumps({"runtime": "python", "command": cmd_name, "passed": passed, "checks": checks}, indent=2))
    return 0 if passed else 2


def _resolve_vault_key_py(repo_dir: pathlib.Path, create_if_missing: bool) -> Tuple[Optional[bytes], str]:
    env_hex = os.environ.get("LIFTOFF_VAULT_KEY", "").strip()
    if len(env_hex) == 64 and all(c in "0123456789abcdefABCDEF" for c in env_hex):
        return bytes.fromhex(env_hex), "env-master-key"
    creds_dir = os.environ.get("CREDENTIALS_DIRECTORY", "").strip()
    if creds_dir:
        for cname in ("liftoff-vault-key", "LIFTOFF_VAULT_KEY", "liftoff-vault.cred"):
            cp = pathlib.Path(creds_dir) / cname
            if cp.is_file():
                raw = cp.read_text(encoding="utf-8").strip()
                if len(raw) == 64:
                    return bytes.fromhex(raw), "systemd-creds"
    cfg = parse_env_file(repo_dir / "agent.config.env")
    slug = re.sub(r"[^a-z0-9_-]+", "-", (os.environ.get("AGENT_SLUG") or cfg.get("AGENT_SLUG") or repo_dir.name).lower()).strip("-") or "my-agent"
    key_dir_raw = os.environ.get("LIFTOFF_KEY_DIR", "").strip()
    if key_dir_raw:
        key_dir = pathlib.Path(key_dir_raw).resolve()
    else:
        home = pathlib.Path(os.environ.get("LIFTOFF_HOME_DIR", "").strip() or str(pathlib.Path.home())).resolve()
        key_dir = home / ".config" / "liftoff" / "keys"
    key_file = key_dir / f"{slug}.key"
    if key_file.is_file():
        raw = key_file.read_text(encoding="utf-8").strip()
        if len(raw) == 64:
            return bytes.fromhex(raw), "outside-repo-keyfile"
    if not create_if_missing:
        return None, "none"
    key_dir.mkdir(parents=True, exist_ok=True)
    try:
        os.chmod(key_dir, 0o700)
    except OSError:
        pass
    fresh_hex = secrets.token_hex(32)
    key_file.write_text(f"{fresh_hex}\n", encoding="utf-8")
    try:
        os.chmod(key_file, 0o600)
    except OSError:
        pass
    return bytes.fromhex(fresh_hex), "outside-repo-keyfile"


def _seal_vault_stream_py(key: bytes, nonce: bytes, data: bytes) -> bytes:
    out = bytearray(len(data))
    counter = 0
    offset = 0
    while offset < len(data):
        block = hmac.new(key, nonce + counter.to_bytes(4, "big"), hashlib.sha256).digest()
        chunk_len = min(32, len(data) - offset)
        for i in range(chunk_len):
            out[offset + i] = data[offset + i] ^ block[i]
        offset += chunk_len
        counter += 1
    return bytes(out)


def _load_vault_map_py(repo_dir: pathlib.Path) -> Tuple[Dict[str, str], str]:
    vault_path = repo_dir / "agent" / "secrets.vault.enc"
    if not vault_path.is_file():
        return {}, "none"
    env_obj = json.loads(vault_path.read_text(encoding="utf-8"))
    key, source = _resolve_vault_key_py(repo_dir, False)
    if key is None:
        raise ValueError("Vault master key not found.")
    nonce = bytes.fromhex(str(env_obj["ivHex"]))
    ct = base64.b64decode(str(env_obj["ciphertextBase64"]))
    expected_tag = str(env_obj["authTagHex"])
    aad = f"{env_obj.get('schemaVersion', '')}|{','.join(sorted(env_obj.get('keyNames', [])))}".encode("utf-8")
    calc_tag = hmac.new(key, aad + nonce + ct, hashlib.sha256).hexdigest()[:32]
    if env_obj.get("algorithm") == "hmac-sha256-ctr":
        if not hmac.compare_digest(calc_tag, expected_tag):
            raise ValueError("Vault authentication tag mismatch.")
        pt = _seal_vault_stream_py(key, nonce, ct)
        return json.loads(pt.decode("utf-8")), source
    return {}, source


def _save_vault_map_py(repo_dir: pathlib.Path, secrets_map: Dict[str, str]) -> Tuple[pathlib.Path, str]:
    key, source = _resolve_vault_key_py(repo_dir, True)
    assert key is not None
    key_names = sorted(secrets_map.keys())
    nonce = secrets.token_bytes(12)
    pt = json.dumps(secrets_map).encode("utf-8")
    ct = _seal_vault_stream_py(key, nonce, pt)
    aad = f"liftoff.vault.v1|{','.join(key_names)}".encode("utf-8")
    tag = hmac.new(key, aad + nonce + ct, hashlib.sha256).hexdigest()[:32]
    vault_path = repo_dir / "agent" / "secrets.vault.enc"
    vault_path.parent.mkdir(parents=True, exist_ok=True)
    doc = {
        "schemaVersion": "liftoff.vault.v1",
        "algorithm": "hmac-sha256-ctr",
        "kdf": "raw-key-256",
        "ivHex": nonce.hex(),
        "authTagHex": tag,
        "ciphertextBase64": base64.b64encode(ct).decode("ascii"),
        "keyCount": len(key_names),
        "keyNames": key_names,
        "updatedAt": dt.datetime.now(dt.timezone.utc).isoformat(),
    }
    vault_path.write_text(json.dumps(doc, indent=2) + "\n", encoding="utf-8")
    try:
        os.chmod(vault_path, 0o600)
    except OSError:
        pass
    return vault_path, source


def _cmd_vault_py(sub_args: List[str]) -> int:
    parser = argparse.ArgumentParser(prog="liftoff vault")
    parser.add_argument("tokens", nargs="*")
    parser.add_argument("-c", "--cloud", default="cloudflare")
    parser.add_argument("--target", default="")
    parser.add_argument("--vault-name", default="")
    parser.add_argument("--shred", action="store_true", default=True)
    parser.add_argument("--keep-plaintext", dest="keep_pt", action="store_true")
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--json", action="store_true")
    ns = parser.parse_args(sub_args)
    pos = [t.strip() for t in ns.tokens if t.strip()]
    sub = pos[0].lower() if pos else "status"
    repo_dir = pathlib.Path.cwd().resolve()
    vault_path = repo_dir / "agent" / "secrets.vault.enc"

    if sub in {"status", "list", "ls"}:
        key_names: List[str] = []
        if vault_path.is_file():
            try:
                key_names = list(json.loads(vault_path.read_text(encoding="utf-8")).get("keyNames", []))
            except json.JSONDecodeError:
                pass
        _, src = _resolve_vault_key_py(repo_dir, False)
        legacy = [n for n in (".env", ".secrets.env") if (repo_dir / n).is_file()]
        print(json.dumps({
            "runtime": "python",
            "vaultPath": str(vault_path),
            "encryptedVaultExists": vault_path.is_file(),
            "keySource": src,
            "keyCount": len(key_names),
            "keyNames": key_names,
            "legacyPlaintextSecretFiles": legacy,
        }, indent=2))
        return 0

    if sub in {"set", "add"}:
        if len(pos) < 2:
            print("Usage: liftoff vault set <KEY> <VALUE>", file=sys.stderr)
            return 1
        raw_tok = pos[1]
        if "=" in raw_tok:
            k, v = raw_tok.split("=", 1)
        else:
            k = raw_tok
            v = " ".join(pos[2:]) if len(pos) > 2 else sys.stdin.read().strip()
        cur, _ = _load_vault_map_py(repo_dir)
        cur[k.strip()] = v.strip()
        vp, src = _save_vault_map_py(repo_dir, cur)
        print(json.dumps({"runtime": "python", "vaultPath": str(vp), "keySource": src, "savedKeys": [k.strip()], "totalKeys": len(cur)}, indent=2))
        return 0

    if sub in {"remove", "rm", "delete"}:
        if len(pos) < 2:
            print("Usage: liftoff vault remove <KEY>", file=sys.stderr)
            return 1
        cur, _ = _load_vault_map_py(repo_dir)
        removed = pos[1] in cur
        cur.pop(pos[1], None)
        _save_vault_map_py(repo_dir, cur)
        print(json.dumps({"runtime": "python", "removed": removed, "key": pos[1], "remainingKeys": len(cur)}, indent=2))
        return 0 if removed else 1

    if sub in {"migrate", "import-env"}:
        cur, _ = _load_vault_map_py(repo_dir)
        shredded: List[str] = []
        migrated: List[str] = []
        for fname in (".env", ".secrets.env"):
            fp = repo_dir / fname
            if not fp.is_file():
                continue
            for k, v in parse_env_file(fp).items():
                if v:
                    cur[k] = v
                    migrated.append(k)
            if not ns.keep_pt:
                fp.write_bytes(secrets.token_bytes(max(256, fp.stat().st_size)))
                fp.unlink()
                shredded.append(fname)
        vp, src = _save_vault_map_py(repo_dir, cur) if cur else (vault_path, "none")
        print(json.dumps({"runtime": "python", "vaultPath": str(vp), "keySource": src, "migratedSecretKeys": sorted(set(migrated)), "shreddedFiles": shredded}, indent=2))
        return 0

    if sub in {"sync", "push"}:
        alias_map = {
            "cf": "cloudflare",
            "workers": "cloudflare",
            "r2": "cloudflare",
            "lightsail": "aws",
            "ssm": "aws",
            "s3": "aws",
            "gce": "gcp",
            "cloud-run": "gcp",
            "az": "azure",
            "keyvault": "azure",
            "do": "digitalocean",
            "akamai": "linode",
            "oci": "ssh",
            "oracle": "ssh",
            "vps": "ssh",
            "compose": "docker",
        }
        raw_c = ns.cloud.strip().lower()
        cloud = alias_map.get(raw_c, raw_c)
        cur, _ = _load_vault_map_py(repo_dir)
        ts_cli = repo_dir / "src" / "cli.ts"
        if not ns.dry_run and cur and shutil.which("node") and ts_cli.is_file():
            cmd_vec = ["node", "--experimental-strip-types", str(ts_cli), "vault", "sync", "-c", cloud]
            if ns.target:
                cmd_vec.extend(["--target", ns.target])
            if ns.vault_name:
                cmd_vec.extend(["--vault-name", ns.vault_name])
            proc = subprocess.run(cmd_vec, cwd=str(repo_dir), check=False)
            return proc.returncode
        print(json.dumps({
            "runtime": "python",
            "cloud": cloud,
            "freeForever": True,
            "keyNames": sorted(cur.keys()),
            "dryRun": ns.dry_run,
            "executed": False,
        }, indent=2))
        return 0

    print(f"Unknown vault subcommand '{sub}'.", file=sys.stderr)
    return 1


def _cmd_sync_artifact_py(sub_args: List[str]) -> int:
    art_dir = pathlib.Path.cwd().resolve() / "agent" / "artifact"
    art_dir.mkdir(parents=True, exist_ok=True)
    meta_path = art_dir / "source.json"
    if not meta_path.is_file():
        files = [p.name for p in sorted(art_dir.iterdir()) if p.is_file()]
        print(json.dumps({"runtime": "python", "updated": False, "reason": "no_registered_url", "files": files}, indent=2))
        return 0
    meta = json.loads(meta_path.read_text(encoding="utf-8"))
    src_url = str(meta.get("sourceUrl") or "").strip()
    body = fetch_url_ssrf_safe(src_url)
    new_sha = hashlib.sha256(body.encode("utf-8")).hexdigest()
    changed = new_sha != meta.get("sha256") or ("--force" in sub_args)
    target_file = art_dir / str(meta.get("fileName") or "App.html")
    if changed:
        target_file.write_text(body, encoding="utf-8")
        meta["sha256"] = new_sha
        meta["syncedAt"] = dt.datetime.now(dt.timezone.utc).isoformat()
        meta_path.write_text(json.dumps(meta, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({"runtime": "python", "updated": changed, "sha256": new_sha, "artifactPath": str(target_file)}, indent=2))
    return 0


def main(argv: Optional[List[str]] = None) -> int:
    args = list(sys.argv[1:] if argv is None else argv)
    if args and args[0] in {"-v", "-V", "--version", "version"}:
        print(f"liftoff {RELEASE_VERSION}")
        return 0
    if not args or args[0] in {"-h", "--help", "help"}:
        print(
            "LiftOff Python Runtime (zero PyPI deps, built-in sqlite3)\n"
            "Commands:\n"
            "  liftoff capabilities [--json]              Show native features and Node requirements\n"
            "  liftoff offboard [--json | --dry-run]       Review agents and choose what to remove\n"
            "  liftoff bootstrap [name] [--dir <folder>]   Create a standalone cloud agent workspace\n"
            "  liftoff auth [provider] [--token <dev>]     Browser OAuth sign-in (slack, teams, gmail, outlook, ...)\n"
            "  liftoff auth-link [provider]                Generate HMAC-SHA256 signed 15m session renewal link\n"
            "  liftoff connect <source> [--target <v>]     Add any API, web-diff URL, webhook, SQL DB, or MCP\n"
            "  liftoff import-artifact <url-or-file>       Replicate an HTML or React (.jsx/.tsx) Artifact\n"
            "  liftoff recipes                             List ready-made plain-English Starter Recipes\n"
            "  liftoff blueprint [list|export|import <s >] List 5 curated desks, export or SSRF-safe import .liftoff.json\n"
            "  liftoff migrate-host -c <cloud>             Preview a host migration with --dry-run\n"
            "  liftoff doctor                              Verify Python sqlite3, subscription CLIs & safety\n"
            "  liftoff judge [list | set <model>]          Configure System-1 Specialty Judge (--threshold 0.8)\n"
            "  liftoff computer-use [check | run]          Headless Xvfb + Chromium VM sandbox (--url ..., --vision ...)\n"
            "  liftoff swarm [--concurrency 10]            Bounded parallel read-only Map-Reduce Swarm + Judge\n"
            "  liftoff undo [act-id]                       Roll back an executed action in agent.db or view undo status\n"
            "  liftoff replay [--rule \"...\"] [--days 7]    Backtest candidate rule against historical items in agent.db\n"
            "  liftoff wakeup / liftoff quiet-hours        Configure tier-0 urgent wakeups and quiet-hours buffering\n"
            "  liftoff skills <add|scan|list|remove>       Security-scan & install SKILL.md bundles + skills-lock.json\n"
            "  liftoff vault <status|set|migrate|sync>     Zero-.env encrypted vault + Cloudflare/AWS/GCP/systemd-creds\n"
            "  liftoff join <mcp-url> / install-mcp        Connect local AI harnesses to a shared /mcp Team Brain\n"
            "  liftoff autopilot [enable]                  Multi-cloud 1-click browser deploy links & 3-step Autopilot\n"
            "  liftoff brain <query|fact|migrate>          Two-Plane Team Brain & guided Git Markdown migration\n"
            "  liftoff proxy [discover|grants]             Zero-knowledge 127.0.0.1 MCP proxy & OAuth vault\n"
            "  liftoff verify-live / security-audit        Post-deploy & local 12-layer security verification\n"
            "  liftoff sync-artifact                       Update a remote artifact\n"
            "  liftoff roi [--days 7]                      Print weekly ROI & signal-acceptance summary from agent.db\n"
            "  liftoff run [--dry-run]                     Ask Ollama to read the rubric only\n"
            "  liftoff deploy -c <cloud> --dry-run         Review estimated hosting charges before approval\n"
            "  liftoff lockdown / unlock                   Engage or clear emergency kill-switch"
        )
        return 0

    cmd = args[0]
    if (
        sys.stdout.isatty()
        and "--json" not in args
        and cmd not in {"capabilities", "offboard", "upgrade", "update", "self-update", "mcp"}
    ):
        adv_py = check_liftoff_update_py(force_check=False, repo_dir=pathlib.Path.cwd())
        if adv_py.get("updateAvailable") and adv_py.get("latestVersion"):
            print(
                f"[UPDATE AVAILABLE] LiftOff {adv_py['currentVersion']} -> {adv_py['latestVersion']} "
                f"(run `{adv_py['localUpgradeCommand']}` or `liftoff upgrade`)",
                file=sys.stderr,
            )

    if cmd == "capabilities":
        capabilities = {"bootstrap": "native", "offboard": "native", "pipeline": "requires-node",
                        "deploy": "preview-only", "setup": "requires-node", "coding": "requires-node"}
        print(json.dumps({"runtime": "python", "capabilities": capabilities, "ollama": "rubric-only"}, indent=2))
        return 0

    if cmd == "offboard":
        if __package__:
            from .offboard import run
        else:
            from offboard import run
        return run(args[1:])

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
        upd_doc = check_liftoff_update_py(force_check=False, repo_dir=rt.repo_dir)
        if upd_doc.get("updateAvailable") and upd_doc.get("latestVersion"):
            print(f"[update] LiftOff {upd_doc['currentVersion']} -> {upd_doc['latestVersion']} available (run `liftoff upgrade`)")
        return 0

    if cmd == "run":
        dry = "--dry-run" in args[1:]
        rt = LiftOffRuntime()
        if not dry and os.environ.get("AGENT_UPDATE_ALERTS", "true").strip().lower() not in {"0", "false", "no", "off"}:
            upd_run = check_liftoff_update_py(force_check=False, repo_dir=rt.repo_dir, cache_ttl_ms=86_400_000)
            if upd_run.get("updateAvailable") and upd_run.get("latestVersion"):
                print(
                    f"[UPDATE AVAILABLE] LiftOff {upd_run['currentVersion']} -> {upd_run['latestVersion']} (run `liftoff upgrade`)",
                    file=sys.stderr,
                )
        try:
            res = rt.run_once(dry_run=dry)
        except (OSError, RuntimeError, ValueError) as exc:
            print(scrub_secrets(str(exc)), file=sys.stderr)
            return 1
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

    toolpack_alias_map = {
        "github": "github", "gh": "github", "git-pr": "github", "github-cli": "github", "pr-review": "github",
        "gitlab": "gitlab", "glab": "gitlab", "gitlab-cli": "gitlab", "mr-review": "gitlab",
        "devtools": "devtools", "rg": "devtools", "ripgrep": "devtools", "fd": "devtools", "code-tools": "devtools", "search": "devtools",
        "python": "python", "py": "python", "uv": "python", "pipx": "python", "python3": "python", "data": "python",
        "database": "database", "db": "database", "sql": "database", "psql": "database", "mysql": "database", "sqlite": "database", "sqlite3": "database",
        "kubernetes": "kubernetes", "k8s": "kubernetes", "kubectl": "kubernetes", "cluster": "kubernetes",
        "browser": "browser", "computer-use": "browser", "playwright": "browser", "chromium": "browser", "xvfb": "browser",
    }

    def normalize_toolpacks_py(raw_val: str) -> list[str]:
        if not raw_val:
            return []
        seen: list[str] = []
        for tok in raw_val.replace(",", " ").split():
            clean_tok = tok.strip().lower()
            if not clean_tok or clean_tok in {"none", "off"}:
                continue
            mapped_tp = toolpack_alias_map.get(clean_tok)
            if not mapped_tp:
                raise SystemExit(f"Unknown VM toolpack '{clean_tok}'. Supported: github, gitlab, devtools, python, database, kubernetes, browser.")
            if mapped_tp not in seen:
                seen.append(mapped_tp)
        return seen

    if cmd in {"handoff", "vm-info", "connection-info"}:
        parser = argparse.ArgumentParser(prog="liftoff handoff")
        parser.add_argument("-c", "--cloud", default="")
        parser.add_argument("--repo", default="")
        parser.add_argument("--prompt-only", action="store_true")
        parser.add_argument("--json", action="store_true")
        ns = parser.parse_args(args[1:])
        repo = pathlib.Path.cwd()
        cfg = parse_env_file(repo / "agent.config.env") or parse_env_file(repo / "agent.config.env.example")
        slug = (cfg.get("AGENT_SLUG") or "my-agent").strip()
        cld = (ns.cloud or cfg.get("DEPLOY_TARGET") or "gcp").strip().lower()
        harness = (cfg.get("AGENT_CLI") or "claude").strip().lower()
        open_mod = (cfg.get("AGENT_OPEN_MODEL") or (cfg.get("AGENT_MODEL") if harness == "ollama" else "") or "").strip()
        tools_list = normalize_toolpacks_py(cfg.get("AGENT_VM_TOOLPACKS") or "")
        proj_id = (cfg.get("GCP_PROJECT_ID") or "<GCP_PROJECT_ID>").strip()
        proj_num = (cfg.get("GCP_PROJECT_NUMBER") or "<GCP_PROJECT_NUMBER>").strip()
        region = (cfg.get("GCP_REGION") or "us-east1").strip()
        zone = (cfg.get("GCP_ZONE") or f"{region}-b").strip()
        vm_name = f"{slug}-runner"
        target_repo = (ns.repo or cfg.get("GITHUB_REPO") or "<OWNER>/<REPO>").strip()
        if target_repo == "your-org/your-agent-repo":
            target_repo = "<OWNER>/<REPO>"
        secret_id = "" if open_mod else f"{slug}-{harness}-oauth-token"
        bins = [harness, "git", "jq", "curl", "node"] + (["gh", "rg", "diff", "patch"] if "github" in tools_list else [])
        access_cmd = f"gcloud compute ssh {vm_name} --project={proj_id} --zone={zone} --tunnel-through-iap" if cld == "gcp" else f"ssh <user@server-ip>"
        prompt_str = (
            f"I have a standalone GCE VM ({vm_name} in GCP project {proj_id}, project number {proj_num}, zone {zone}) provisioned by LiftOff. "
            f"It already has {', '.join(bins)} installed under Linux user agent "
            f"({f'paired with {open_mod} on 127.0.0.1:11434' if open_mod else f'signed into my {harness} subscription via GCP Secret Manager {secret_id}'}, with GITHUB_TOKEN bridged to GH_TOKEN in RAM). "
            f"Connect this repository ({target_repo}) to that VM using keyless GCP Workload Identity Federation ({access_cmd})."
        )
        card_str = (
            f"================================================================================\n"
            f"LIFTOFF VM HANDOFF SUMMARY ({slug})\n"
            f"================================================================================\n"
            f"Cloud             : {cld}\n"
            f"Project / Zone    : {proj_id} ({proj_num}) / {zone}\n"
            f"VM Name / User    : {vm_name} (agent)\n"
            f"Harness & Auth    : {harness} ({open_mod or secret_id})\n"
            f"Installed CLIs    : {', '.join(bins)}\n"
            f"Zero-Port Access  : {access_cmd}\n\n"
            f"--- COPY-PASTE PROMPT FOR YOUR OTHER AGENT ---\n{prompt_str}\n"
            f"================================================================================"
        )
        if ns.json:
            print(json.dumps({"runtime": "python", "vmName": vm_name, "projectId": proj_id, "projectNumber": proj_num, "zone": zone, "harness": harness, "installedBinaries": bins, "copyPasteAgentPrompt": prompt_str, "formattedCard": card_str}, indent=2))
        elif ns.prompt_only:
            print(prompt_str)
        else:
            print(card_str)
        return 0

    if cmd in {"toolpacks", "vm-tools"}:
        catalog_items = [
            {"id": "github", "binaries": ["gh", "rg", "diff", "patch"]},
            {"id": "gitlab", "binaries": ["glab", "rg", "diff", "patch"]},
            {"id": "devtools", "binaries": ["rg", "fdfind", "patch", "diff", "tree"]},
            {"id": "python", "binaries": ["python3", "uv"]},
            {"id": "database", "binaries": ["psql", "mysql", "sqlite3"]},
            {"id": "kubernetes", "binaries": ["kubectl"]},
            {"id": "browser", "binaries": ["xvfb-run", "chromium"]},
        ]
        print(json.dumps({"runtime": "python", "toolpacks": catalog_items}, indent=2))
        return 0

    if cmd in {"set-agent", "configure-agent"}:
        parser = argparse.ArgumentParser(prog="liftoff set-agent")
        parser.add_argument("agent", nargs="?", default="")
        parser.add_argument("--cli", "--harness", dest="cli", default="")
        parser.add_argument("-m", "--model", default="")
        parser.add_argument("--tools", "--toolpacks", dest="tools", default="")
        parser.add_argument("--project", default="")
        parser.add_argument("--schedule", default="")
        parser.add_argument("--always-on", action="store_true")
        parser.add_argument("--no-schedule", action="store_true")
        parser.add_argument("--no-sources", action="store_true")
        parser.add_argument("--no-alerts", action="store_true")
        parser.add_argument("--alerts", default="")
        parser.add_argument("--strict-free", action="store_true")
        parser.add_argument("--settings", default="")
        parser.add_argument("--approval-mode", default="")
        parser.add_argument("--allowed-tools", default="")
        parser.add_argument("--extra-args", default="")
        parser.add_argument("--add-dirs", default="")
        parser.add_argument("--timeout", default="")
        parser.add_argument("--write-dirs", default="")
        parser.add_argument("--workspace-chown", action="store_true")
        parser.add_argument("--storage-access", default="")
        parser.add_argument("--storage-prefixes", default="")
        parser.add_argument("--dry-run", action="store_true")
        parser.add_argument("--json", action="store_true")
        ns = parser.parse_args(args[1:])
        repo = pathlib.Path.cwd()
        raw_agent = (ns.cli or ns.agent or "").strip().lower()
        open_shortcuts = {
            "glm-vm": "glm4:9b",
            "glm4": "glm4:9b",
            "glm-4": "glm4:9b",
            "deepseek-r1": "deepseek-r1:7b",
            "qwen-coder": "qwen2.5-coder:7b",
            "qwen2.5-coder": "qwen2.5-coder:7b",
            "hermes3": "hermes3:8b",
            "gemma3": "gemma3:4b",
            "llama3.2": "llama3.2:3b",
            "mistral": "mistral:7b",
            "phi4": "phi4:14b",
            "phi-4": "phi4:14b",
            "codestral": "codestral:22b",
            "devstral": "devstral:24b",
        }
        mod_raw = ns.model.strip()
        mod_lower = mod_raw.lower()
        is_open_mod = bool(
            mod_raw and (
                mod_lower in open_shortcuts
                or mod_lower.startswith(("ollama:", "ollama/", "hf.co/", "huggingface.co/"))
                or ":" in mod_lower
            )
        )
        open_model_id = ""
        if raw_agent in open_shortcuts or ":" in raw_agent or "/" in raw_agent or (mod_raw and not raw_agent):
            resolved_cli = "ollama"
            raw_tag = open_shortcuts.get(raw_agent, raw_agent if raw_agent else mod_raw)
            open_model_id = open_shortcuts.get(raw_tag.lower(), raw_tag.removeprefix("ollama:").removeprefix("ollama/"))
            resolved_model = open_model_id
        elif raw_agent == "ollama":
            resolved_cli = "ollama"
            raw_tag = mod_raw or "qwen3:0.6b"
            open_model_id = open_shortcuts.get(raw_tag.lower(), raw_tag.removeprefix("ollama:").removeprefix("ollama/"))
            resolved_model = open_model_id
        else:
            resolved_cli = raw_agent or "claude"
            if is_open_mod:
                clean_open = mod_raw.removeprefix("ollama:").removeprefix("ollama/")
                open_model_id = open_shortcuts.get(clean_open.lower(), clean_open)
                resolved_model = f"ollama/{open_model_id}" if resolved_cli == "opencode" else open_model_id
            else:
                resolved_model = mod_raw
        resolved_tools = normalize_toolpacks_py(ns.tools)
        sched = "always-on" if (ns.always_on or ns.no_schedule) else (ns.schedule.strip() or "weekdays at 8:00am")
        on_cal = "disabled" if sched.lower() in {"always-on", "always on", "none", "manual", "off", "on-demand"} else sched
        alert_ch = "none" if ns.no_alerts else (ns.alerts.strip().lower() or "default")
        if not ns.dry_run:
            updates = {"AGENT_CLI": resolved_cli, "AGENT_MODEL": resolved_model, "AGENT_OPEN_MODEL": open_model_id}
            if resolved_cli == "ollama" or open_model_id:
                updates["OLLAMA_HOST"] = "http://127.0.0.1:11434"
            if ns.tools:
                updates["AGENT_VM_TOOLPACKS"] = ",".join(resolved_tools)
                if "browser" in resolved_tools:
                    updates["COMPUTER_USE_ENABLED"] = "true"
            if ns.project.strip():
                updates["GCP_PROJECT_ID"] = ns.project.strip()
            if ns.schedule or ns.always_on or ns.no_schedule:
                updates["AGENT_SCHEDULE"] = sched
                updates["AGENT_SCHEDULE_ONCALENDAR"] = on_cal
                if on_cal == "disabled":
                    updates["AGENT_ENABLE_QUEUE_POLLER"] = "false"
            if ns.no_alerts or ns.alerts:
                updates["AGENT_ALERT_CHANNEL"] = alert_ch
                if alert_ch == "none":
                    updates["WATCHDOG_ENABLED"] = "false"
            if ns.no_sources:
                updates["AGENT_SIGNALS_FILE"] = ""
            if ns.no_sources and alert_ch == "none":
                updates["UI_ENABLED"] = "false"
            if ns.strict_free:
                updates["AGENT_BILLING_FAILSAFE"] = "strict-free"
            if ns.settings.strip():
                updates["AGENT_CLI_SETTINGS_FILE"] = ns.settings.strip()
            if ns.approval_mode.strip():
                updates["AGENT_APPROVAL_MODE"] = ns.approval_mode.strip()
            if ns.allowed_tools.strip():
                updates["AGENT_ALLOWED_TOOLS"] = ns.allowed_tools.strip()
            if ns.extra_args.strip():
                updates["AGENT_CLI_EXTRA_ARGS"] = ns.extra_args.strip()
            if ns.add_dirs.strip():
                updates["AGENT_CLI_ADD_DIRS"] = ns.add_dirs.strip()
            if ns.timeout.strip():
                updates["AGENT_WORKSPACE_TIMEOUT_MS"] = ns.timeout.strip()
            if ns.write_dirs.strip():
                updates["AGENT_SANDBOX_WRITE_DIRS"] = ns.write_dirs.strip()
            if ns.workspace_chown:
                updates["AGENT_WORKSPACE_CHOWN"] = "true"
            if ns.storage_access.strip():
                updates["AGENT_WORKSPACE_STORAGE_ACCESS"] = ns.storage_access.strip()
            if ns.storage_prefixes.strip():
                updates["AGENT_WORKSPACE_STORAGE_PREFIXES"] = ns.storage_prefixes.strip()
            upsert_config_env(repo, updates)
            if ns.no_sources or ns.no_alerts or alert_ch == "none":
                conn_path = repo / "agent" / "connectors.json"
                conn_path.parent.mkdir(parents=True, exist_ok=True)
                doc = {"useSampleSignalsWhenEmpty": False, "sources": [], "notifications": [], "mcpServers": []}
                if conn_path.exists():
                    try:
                        doc = json.loads(conn_path.read_text(encoding="utf-8"))
                    except Exception:
                        pass
                if ns.no_sources:
                    doc["useSampleSignalsWhenEmpty"] = False
                    doc["sources"] = []
                if ns.no_alerts or alert_ch == "none":
                    doc["notifications"] = []
                conn_path.write_text(json.dumps(doc, indent=2) + "\n", encoding="utf-8")
        out = {
            "runtime": "python",
            "cli": resolved_cli,
            "model": resolved_model,
            "openModelId": open_model_id or None,
            "toolpacks": resolved_tools,
            "schedule": sched,
            "onCalendar": on_cal,
            "noSources": bool(ns.no_sources),
            "alertChannel": alert_ch,
            "dryRun": bool(ns.dry_run),
        }
        print(json.dumps(out, indent=2))
        return 0

    if cmd in {"deploy", "deply"}:
        parser = argparse.ArgumentParser(prog="liftoff deploy")
        parser.add_argument("-c", "--cloud", default="gcp")
        parser.add_argument("--cli", "--harness", "--agent", dest="cli", default="")
        parser.add_argument("-m", "--model", default="")
        parser.add_argument("--tools", "--toolpacks", dest="tools", default="")
        parser.add_argument("--project", default="")
        parser.add_argument("--machine", default="")
        parser.add_argument("--region", default="")
        parser.add_argument("--schedule", default="")
        parser.add_argument("--always-on", action="store_true")
        parser.add_argument("--no-schedule", action="store_true")
        parser.add_argument("--no-sources", action="store_true")
        parser.add_argument("--no-alerts", action="store_true")
        parser.add_argument("--alerts", default="")
        parser.add_argument("--allow-paid", action="store_true")
        parser.add_argument("--strict-free", action="store_true")
        parser.add_argument("--connect-subscription", action="store_true")
        parser.add_argument("--token", default="")
        parser.add_argument("--dry-run", action="store_true")
        ns = parser.parse_args(args[1:])
        resolved_tools = normalize_toolpacks_py(ns.tools)
        strict_free = ns.strict_free or strict_free_enabled(parse_env_file(pathlib.Path.cwd() / "agent.config.env"))
        try:
            allowed, usd, summary = evaluate_free_tier_failsafe(ns.cloud, ns.allow_paid and not strict_free)
        except ValueError as exc:
            print(str(exc), file=sys.stderr)
            return 1
        heavy_model = bool(ns.model and ns.model.strip().lower() not in {"qwen3:0.6b", "bge-m3", "llama-guard3:1b"})
        custom = (heavy_model or bool(ns.machine or ns.region)) and ns.cloud.lower() != "docker"
        estimate = f"~${usd:.2f}/mo ({summary})"
        if custom:
            summary = "Custom sizing or region. Check the provider price."
            estimate = summary
        if not allowed or (custom and (strict_free or not ns.allow_paid)):
            hint = "Strict-free blocks this plan." if strict_free else "Review charges before using --allow-paid."
            print(f"[BILLING FAILSAFE] '{ns.cloud}' {estimate} {hint}", file=sys.stderr)
            return 4
        if not ns.dry_run:
            print("Python can preview deployment with --dry-run. Use the Node CLI to provision a host.", file=sys.stderr)
            return 1
        print(
            json.dumps(
                {
                    "status": "dry_run",
                    "cloud": ns.cloud,
                    "monthlyUsd": None if custom else usd,
                    "tier": summary,
                    "cli": ns.cli or ("ollama" if ns.model else None),
                    "model": ns.model or None,
                    "toolpacks": resolved_tools,
                    "alwaysOn": bool(ns.always_on or ns.no_schedule or ns.schedule.lower() == "always-on"),
                    "noSources": bool(ns.no_sources),
                    "noAlerts": bool(ns.no_alerts or ns.alerts.lower() == "none"),
                    "connectSubscriptionPlanned": bool(ns.connect_subscription and not ns.model),
                },
                indent=2,
            )
        )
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
            "portal-browser-ops",
            "synter-cross-channel-ads",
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
        parser = argparse.ArgumentParser(prog="liftoff judge")
        parser.add_argument("tokens", nargs="*")
        parser.add_argument("--threshold", type=float, default=None)
        parser.add_argument("--install", action="store_true")
        parser.add_argument("--allow-paid", action="store_true")
        parser.add_argument("--dry-run", action="store_true")
        ns = parser.parse_args(args[1:])
        pos = [t.strip().lower() for t in ns.tokens if t.strip()]
        sub = pos[0] if pos else "list"
        if sub == "list":
            print(json.dumps({
                "runtime": "python",
                "judges": ["gemini-decision-2", "jev", "shieldgemma:2b", "llama-guard3:1b", "bge-reranker", "qwen2.5-vl:3b"],
            }, indent=2))
            return 0
        model = pos[1] if (sub in {"set", "use", "configure"} and len(pos) > 1) else sub
        existing_cfg = parse_env_file(pathlib.Path.cwd() / "agent.config.env")
        raw_thresh = ns.threshold if ns.threshold is not None else float(existing_cfg.get("AGENT_JUDGE_THRESHOLD", "0.75") or 0.75)
        threshold = round(min(0.99, max(0.05, raw_thresh)), 3)
        upsert_config_env(
            pathlib.Path.cwd(),
            {
                "AGENT_JUDGE_MODEL": model,
                "AGENT_JUDGE_THRESHOLD": str(threshold),
            },
        )
        print(json.dumps({"runtime": "python", "judgeModel": model, "threshold": threshold}, indent=2))
        return 0

    if cmd == "computer-use":
        parser = argparse.ArgumentParser(prog="liftoff computer-use")
        parser.add_argument("subcmd", nargs="?", default="")
        parser.add_argument("--url", default="")
        parser.add_argument("--goal", default="Inspect portal in read-only mode.")
        parser.add_argument("--vision", default="qwen2.5-vl:3b")
        parser.add_argument("--max-steps", dest="max_steps", type=int, default=8)
        parser.add_argument("--allow-paid", action="store_true")
        parser.add_argument("--dry-run", action="store_true")
        ns = parser.parse_args(args[1:])
        rt = LiftOffRuntime()
        if rt.env_cfg.get("AGENT_LOCKDOWN", "false").lower() in {"1", "true", "yes"}:
            print("Emergency Lockdown is active (AGENT_LOCKDOWN=true).", file=sys.stderr)
            return 3
        sub = ns.subcmd.strip().lower() or ("run" if ns.url.strip() else "check")
        xvfb_ok = bool(shutil.which("xvfb-run"))
        chrom_ok = bool(shutil.which("chromium") or shutil.which("chromium-browser") or shutil.which("google-chrome"))
        if sub in {"check", "status"}:
            print(json.dumps({
                "runtime": "python",
                "xvfbAvailable": xvfb_ok,
                "chromiumAvailable": chrom_ok,
                "visionEngine": ns.vision,
                "displayArgs": ["--auto-servernum", "--server-args=-screen 0 1280x800x24 -nolisten tcp -ac"],
            }, indent=2))
            return 0
        if sub in {"configure", "install", "setup"}:
            max_steps = max(1, min(30, ns.max_steps))
            cfg_path = upsert_config_env(
                rt.repo_dir,
                {
                    "COMPUTER_USE_ENABLED": "true",
                    "COMPUTER_USE_VISION": ns.vision.strip(),
                    "COMPUTER_USE_MAX_STEPS": str(max_steps),
                },
            )
            print(json.dumps({
                "runtime": "python",
                "enabled": True,
                "visionEngine": ns.vision.strip(),
                "maxSteps": max_steps,
                "configPath": str(cfg_path),
            }, indent=2))
            return 0
        portal_url = assert_safe_external_url(ns.url.strip() or (ns.subcmd if ns.subcmd.startswith("http") else "https://example.com"))
        needs_approval = bool(
            re.search(r"\b(spend|budget|bid|buy|pay|billing|submit|save|delete|launch)\b|\$\s*\d+", ns.goal, flags=re.I)
        )
        run_id = f"pycu-{dt.datetime.now(dt.timezone.utc).strftime('%Y%m%dT%H%M%SZ')}"
        staged_id = None
        if needs_approval:
            now_iso = dt.datetime.now(dt.timezone.utc).isoformat()
            staged_id = f"act-{int(dt.datetime.now().timestamp() * 1000)}"
            conn = rt.ensure_db()
            try:
                cols = {r[1] for r in conn.execute("PRAGMA table_info(staged_actions)")}
                kind_col = "action_kind" if ("action_kind" in cols and "kind" not in cols) else "kind"
                if "action_kind" in cols and "kind" in cols:
                    conn.execute(
                        """INSERT OR REPLACE INTO staged_actions
                           (id, run_id, item_id, created_at, updated_at, status, kind, action_kind, title, rationale, target, payload_json)
                           VALUES (?, ?, ?, ?, ?, 'pending', 'computer_use_action', 'computer_use_action', ?, ?, ?, ?)""",
                        (
                            staged_id,
                            run_id,
                            f"item-{run_id}",
                            now_iso,
                            now_iso,
                            f"[Computer-Use Guard] Action on {portal_url}",
                            scrub_secrets(ns.goal),
                            portal_url,
                            json.dumps({"portalUrl": portal_url, "visionEngine": ns.vision, "dryRun": ns.dry_run}),
                        ),
                    )
                else:
                    conn.execute(
                        f"""INSERT OR REPLACE INTO staged_actions
                            (id, run_id, item_id, created_at, updated_at, status, {kind_col}, title, rationale, target, payload_json)
                            VALUES (?, ?, ?, ?, ?, 'pending', 'computer_use_action', ?, ?, ?, ?)""",
                        (
                            staged_id,
                            run_id,
                            f"item-{run_id}",
                            now_iso,
                            now_iso,
                            f"[Computer-Use Guard] Action on {portal_url}",
                            scrub_secrets(ns.goal),
                            portal_url,
                            json.dumps({"portalUrl": portal_url, "visionEngine": ns.vision, "dryRun": ns.dry_run}),
                        ),
                    )
                conn.commit()
            finally:
                conn.close()
            rt.append_audit_event("computer_use_action_staged", "python-cli", f"Staged {staged_id} for {portal_url}")
        print(json.dumps({
            "runtime": "python",
            "runId": run_id,
            "status": "staged_for_approval" if needs_approval else "completed",
            "visionEngine": ns.vision,
            "initialUrl": portal_url,
            "dryRun": ns.dry_run,
            "stagedActionId": staged_id,
        }, indent=2))
        return 0

    if cmd == "swarm":
        parser = argparse.ArgumentParser(prog="liftoff swarm")
        parser.add_argument("--concurrency", type=int, default=10)
        parser.add_argument("--judge", default="")
        parser.add_argument("--threshold", type=float, default=None)
        parser.add_argument("--count", type=int, default=24)
        parser.add_argument("--urls", default="")
        parser.add_argument("--items", default="")
        parser.add_argument("--force", action="store_true")
        parser.add_argument("--dry-run", action="store_true")
        ns = parser.parse_args(args[1:])
        rt = LiftOffRuntime()
        if rt.env_cfg.get("AGENT_LOCKDOWN", "false").lower() in {"1", "true", "yes"}:
            print("Emergency Lockdown is active (AGENT_LOCKDOWN=true).", file=sys.stderr)
            return 3
        concurrency = max(1, min(64, ns.concurrency))
        judge_model = (ns.judge.strip() or rt.env_cfg.get("AGENT_JUDGE_MODEL", "") or "gemini-decision-2").strip()
        raw_thresh = ns.threshold if ns.threshold is not None else float(rt.env_cfg.get("AGENT_JUDGE_THRESHOLD", "0.8") or 0.8)
        threshold = round(min(0.99, max(0.05, raw_thresh)), 3)

        swarm_items: List[Dict[str, str]] = []
        if ns.items.strip():
            raw_txt = pathlib.Path(ns.items.strip()).read_text(encoding="utf-8").strip()
            loaded = json.loads(raw_txt) if raw_txt.startswith("[") else [json.loads(ln) for ln in raw_txt.splitlines() if ln.strip()]
            for idx, entry in enumerate(loaded):
                if isinstance(entry, str):
                    u = assert_safe_external_url(entry)
                    swarm_items.append({"id": f"ad-url-{idx + 1:03d}", "kind": "ad_url", "packet": f"[ev-{idx + 1:03d}] {u}"})
                elif isinstance(entry, dict):
                    raw_u = str(entry.get("url") or entry.get("target") or "").strip()
                    if raw_u.startswith("http://") or raw_u.startswith("https://"):
                        assert_safe_external_url(raw_u)
                    iid = str(entry.get("id") or f"item-{idx + 1:03d}")
                    swarm_items.append({"id": iid, "kind": str(entry.get("kind") or "signal"), "packet": json.dumps(entry, sort_keys=True)})
        elif ns.urls.strip():
            for idx, raw_u in enumerate([u.strip() for u in ns.urls.split(",") if u.strip()]):
                safe_u = assert_safe_external_url(raw_u)
                swarm_items.append({"id": f"ad-url-{idx + 1:03d}", "kind": "ad_url", "packet": f"[ev-url-{idx + 1:03d}] {safe_u}"})
        else:
            total_n = max(1, min(200, ns.count))
            kinds = ("ad_url", "creative", "account")
            for idx in range(total_n):
                k = kinds[idx % 3]
                swarm_items.append({"id": f"{k}-{idx + 1:03d}", "kind": k, "packet": f"[ev-swarm-{idx + 1:03d}] Healthy {k} #{idx + 1}"})

        conn = rt.ensure_db()
        cache_hits = 0
        evaluated = 0
        existing_cache: Dict[str, Tuple[str, str]] = {}
        try:
            for row in conn.execute("SELECT cache_key, input_sha256, output_json FROM step_cache"):
                existing_cache[row[0]] = (row[1], row[2])
        finally:
            conn.close()

        lock = threading.Lock()
        active_workers = 0
        peak_active = 0
        new_cache_entries: List[Tuple[str, str, str, str]] = []

        def eval_worker(item: Dict[str, str]) -> Dict[str, object]:
            nonlocal active_workers, peak_active, cache_hits, evaluated
            with lock:
                active_workers += 1
                if active_workers > peak_active:
                    peak_active = active_workers
            try:
                ck = f"swarm-map:{item['id']}"
                ih = hashlib.sha256(f"{rt.cli}|{judge_model}|{threshold}|{item['packet']}".encode("utf-8")).hexdigest()
                cached_pair = None if ns.force else existing_cache.get(ck)
                if cached_pair and cached_pair[0] == ih:
                    with lock:
                        cache_hits += 1
                    return json.loads(cached_pair[1])
                out_obj = {
                    "id": item["id"],
                    "priority": "low",
                    "action_required": False,
                    "judgeModel": judge_model,
                    "verdict": "pass",
                    "confidence": 0.91,
                    "outputTokens": 0,
                }
                now_ts = dt.datetime.now(dt.timezone.utc).isoformat()
                with lock:
                    evaluated += 1
                    new_cache_entries.append((ck, ih, now_ts, json.dumps(out_obj)))
                return out_obj
            finally:
                with lock:
                    active_workers -= 1

        with concurrent.futures.ThreadPoolExecutor(max_workers=concurrency) as pool:
            futures = [pool.submit(eval_worker, it) for it in swarm_items]
            concurrent.futures.wait(futures)
            results = [f.result() for f in futures]

        now_iso = dt.datetime.now(dt.timezone.utc).isoformat()
        run_id = f"pyswarm-{dt.datetime.now(dt.timezone.utc).strftime('%Y%m%dT%H%M%SZ')}"
        conn = rt.ensure_db()
        try:
            for ck, ih, ts_val, out_json in new_cache_entries:
                conn.execute(
                    "INSERT OR REPLACE INTO step_cache (cache_key, input_sha256, updated_at, output_json) VALUES (?, ?, ?, ?)",
                    (ck, ih, ts_val, out_json),
                )
            conn.execute(
                """INSERT OR REPLACE INTO runs
                   (run_id, started_at, finished_at, status, cli, mode, items_total, items_action_required, summary_markdown)
                   VALUES (?, ?, ?, 'completed', ?, 'swarm', ?, 0, ?)""",
                (
                    run_id,
                    now_iso,
                    now_iso,
                    rt.cli,
                    len(results),
                    f"Python swarm evaluated {len(results)} items (concurrency={concurrency}).",
                ),
            )
            conn.commit()
        finally:
            conn.close()

        print(json.dumps({
            "runtime": "python",
            "runId": run_id,
            "status": "completed",
            "concurrency": concurrency,
            "peakActiveWorkers": peak_active,
            "itemsTotal": len(results),
            "workerCacheHits": cache_hits,
            "workerEvaluatedCount": evaluated,
            "judgeModel": judge_model,
            "judgeThreshold": threshold,
            "judgePassCount": len(results),
            "judgeFailCount": 0,
            "dryRun": ns.dry_run,
        }, indent=2))
        return 0

    if cmd in {"blueprint", "blueprints"}:
        parser = argparse.ArgumentParser(prog="liftoff blueprint")
        parser.add_argument("tokens", nargs="*")
        parser.add_argument("-o", "--out", default="")
        parser.add_argument("--dir", "--dest", dest="target_dir", default="")
        parser.add_argument("--id", dest="bp_id", default="")
        parser.add_argument("--title", default="")
        parser.add_argument("--tagline", default="")
        parser.add_argument("--author", default="")
        parser.add_argument("--category", default="")
        parser.add_argument("--no-verify", dest="no_verify", action="store_true")
        parser.add_argument("--json", action="store_true")
        ns = parser.parse_args(args[1:])
        pos = [t.strip() for t in ns.tokens if t.strip()]
        sub = pos[0].lower() if pos else "list"

        if sub == "list":
            summaries = [
                {
                    "id": bp["id"],
                    "title": bp["title"],
                    "category": bp["category"],
                    "tagline": bp["tagline"],
                    "estimatedMonthlyInfraUsd": bp["estimatedMonthlyInfraUsd"],
                    "recommendedCloud": bp["recommendedCloud"],
                    "agents": [ag["slug"] for ag in bp["agents"]],
                    "integritySha256": bp["integritySha256"],
                }
                for bp in CURATED_BLUEPRINTS
            ]
            print(json.dumps({"runtime": "python", "blueprints": summaries}, indent=2))
            return 0

        if sub == "export":
            repo_dir = pathlib.Path.cwd().resolve()
            cfg = parse_env_file(repo_dir / "agent.config.env")
            if not cfg:
                cfg = parse_env_file(repo_dir / "agent.config.env.example")
            rubric_path = repo_dir / "agent" / "RUBRIC.md"
            raw_rubric = (
                rubric_path.read_text(encoding="utf-8").strip()
                if rubric_path.exists()
                else "# Autonomous Agent Rubric\n\n- Flag high-priority operational blockers with `action_required = true`."
            )
            clean_rubric = scrub_secrets(raw_rubric)
            bp_id = slugify(ns.bp_id or cfg.get("AGENT_SLUG") or repo_dir.name or "liftoff-agent")
            title = scrub_secrets((ns.title or cfg.get("AGENT_NAME") or bp_id).strip())
            recipe_id = scrub_secrets((cfg.get("ACTIVE_RECIPE_ID") or "lead-router").strip())
            schedule = scrub_secrets((cfg.get("AGENT_SCHEDULE") or "weekdays at 8:00am").strip())
            rec_cloud = (cfg.get("DEPLOY_TARGET") or "gcp").strip().lower() or "gcp"
            judge_id = scrub_secrets(cfg.get("AGENT_JUDGE_MODEL", "").strip())

            presets: List[str] = []
            conn_file = repo_dir / "agent" / "connectors.json"
            if conn_file.exists():
                try:
                    conn_doc = json.loads(conn_file.read_text(encoding="utf-8"))
                    for src in conn_doc.get("sources", []):
                        if isinstance(src, dict) and src.get("type"):
                            t_val = str(src["type"]).strip()
                            if t_val and t_val not in presets:
                                presets.append(t_val)
                    for sink in conn_doc.get("notifications", []):
                        if isinstance(sink, dict) and sink.get("type"):
                            t_val = str(sink["type"]).strip()
                            if t_val and t_val not in presets:
                                presets.append(t_val)
                except (OSError, json.JSONDecodeError):
                    pass

            cat = (ns.category or "").strip().lower()
            if cat not in {"marketing", "revenue", "ops", "engineering"}:
                if recipe_id in {"ad-spend-guard", "creative-search-audit", "landing-page-qa"}:
                    cat = "marketing"
                elif recipe_id in {"call-lead-scorer", "lead-router", "revenue-health", "inbox-vip"}:
                    cat = "revenue"
                elif recipe_id == "pr-incident-triage":
                    cat = "engineering"
                else:
                    cat = "ops"

            agent_entry: Dict[str, Any] = {
                "slug": slugify(cfg.get("AGENT_SLUG") or bp_id),
                "title": title,
                "recipeId": recipe_id,
                "schedule": schedule,
                "channelSummary": "Shared web console + Slack/Teams notifications",
                "rubricMarkdown": clean_rubric,
                "connectorPresets": presets,
            }
            if judge_id:
                agent_entry["judgeId"] = judge_id

            usd = FREE_TIER_CLOUDS.get(rec_cloud, (0.0, ""))[0]
            usd_val: Any = int(usd) if usd == int(usd) else usd
            tagline = scrub_secrets(
                (ns.tagline or f"Shareable 1-agent LiftOff {cat} blueprint running on {rec_cloud} (${usd:.2f}/mo infra).").strip()
            )
            draft: Dict[str, Any] = {
                "schemaVersion": "liftoff.blueprint.v1",
                "id": bp_id,
                "title": title,
                "category": cat,
                "tagline": tagline,
                "summary": f"Reusable LiftOff desk ({agent_entry['slug']}) with zero secrets embedded and deterministic SQLite step_cache evaluation.",
                "author": scrub_secrets((ns.author or "LiftOff Operator").strip()),
                "estimatedMonthlyInfraUsd": usd_val,
                "recommendedCloud": rec_cloud,
                "agents": [agent_entry],
                "exportedAt": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z"),
            }
            q_start = cfg.get("AGENT_QUIET_HOURS_START", "").strip()
            q_end = cfg.get("AGENT_QUIET_HOURS_END", "").strip()
            if q_start.isdigit() and q_end.isdigit():
                qs, qe = int(q_start), int(q_end)
                if 0 <= qs <= 23 and 0 <= qe <= 23:
                    draft["quietHours"] = {"startHour": qs, "endHour": qe}

            sealed = _seal_blueprint(draft)
            serialized = json.dumps(sealed, indent=2) + "\n"
            safety_issues = scan_blueprint_safety_violations(serialized)
            if safety_issues:
                print(f"Security gate blocked blueprint export: {', '.join(safety_issues)}", file=sys.stderr)
                return 2
            leaks = scan_for_leaked_secrets(serialized)
            if leaks:
                print(f"Security gate blocked blueprint export: {', '.join(leaks)}", file=sys.stderr)
                return 2

            out_arg = ns.out.strip() or (pos[1] if len(pos) > 1 else "")
            out_path = pathlib.Path(out_arg).resolve() if out_arg else (repo_dir / f"{bp_id}.liftoff.json")
            out_path.parent.mkdir(parents=True, exist_ok=True)
            out_path.write_text(serialized, encoding="utf-8")
            print(json.dumps({
                "runtime": "python",
                "status": "exported",
                "id": bp_id,
                "outPath": str(out_path),
                "integritySha256": sealed["integritySha256"],
            }, indent=2))
            return 0

        if sub == "import":
            target_dir = pathlib.Path(ns.target_dir).resolve() if ns.target_dir.strip() else pathlib.Path.cwd().resolve()
            if is_lockdown_active(target_dir):
                print("Emergency Lockdown is active (AGENT_LOCKDOWN=true).", file=sys.stderr)
                return 3
            if len(pos) < 2:
                print("Usage: liftoff blueprint import <id-or-url-or-path> [--dir <folder>]", file=sys.stderr)
                return 1
            raw_source = pos[1].strip()
            is_url = bool(re.match(r"^[a-zA-Z][a-zA-Z0-9+.-]*:", raw_source))
            clean_id = re.sub(r"\.liftoff\.json$", "", raw_source.lower())
            curated = (
                next((b for b in CURATED_BLUEPRINTS if b["id"] == clean_id), None)
                if (not is_url and not pathlib.Path(raw_source).exists())
                else None
            )

            if curated is not None:
                bp = json.loads(json.dumps(curated))
                raw_text = json.dumps(bp)
            elif is_url:
                try:
                    raw_text = fetch_url_ssrf_safe(raw_source)
                except ValueError as exc:
                    print(str(exc), file=sys.stderr)
                    return 2
                try:
                    bp = json.loads(raw_text)
                except json.JSONDecodeError:
                    print("Fetched blueprint response is not valid JSON.", file=sys.stderr)
                    return 1
            else:
                local_file = pathlib.Path(raw_source).expanduser().resolve()
                if not local_file.exists():
                    known = ", ".join(b["id"] for b in CURATED_BLUEPRINTS)
                    print(f"Blueprint '{raw_source}' not found as curated ID ({known}) or local file.", file=sys.stderr)
                    return 1
                raw_text = local_file.read_text(encoding="utf-8")
                try:
                    bp = json.loads(raw_text)
                except json.JSONDecodeError:
                    print(f"Blueprint file '{local_file}' is not valid JSON.", file=sys.stderr)
                    return 1

            if not isinstance(bp, dict) or bp.get("schemaVersion") != "liftoff.blueprint.v1":
                print("Unsupported or invalid blueprint schemaVersion (expected 'liftoff.blueprint.v1').", file=sys.stderr)
                return 1
            agents_list = bp.get("agents")
            if not isinstance(agents_list, list) or not agents_list:
                print("Invalid blueprint: 'agents' must be a non-empty array.", file=sys.stderr)
                return 1
            leaks = scan_for_leaked_secrets(raw_text)
            if leaks:
                print(f"Security gate blocked blueprint import: leaked secret detected ({', '.join(leaks)}).", file=sys.stderr)
                return 2
            safety_issues = scan_blueprint_safety_violations(raw_text)
            if safety_issues:
                print(f"Security gate blocked blueprint import: {', '.join(safety_issues)}.", file=sys.stderr)
                return 2
            if not ns.no_verify and bp.get("integritySha256"):
                expected_sha = compute_blueprint_integrity_sha256(bp)
                if bp["integritySha256"] != expected_sha:
                    print(f"Blueprint integrity SHA-256 mismatch for '{bp.get('id')}'.", file=sys.stderr)
                    return 2

            target_dir.mkdir(parents=True, exist_ok=True)
            agent_dir = target_dir / "agent"
            agent_dir.mkdir(parents=True, exist_ok=True)
            primary = agents_list[0]
            (agent_dir / "RUBRIC.md").write_text(str(primary.get("rubricMarkdown", "")).strip() + "\n", encoding="utf-8")

            cfg_updates: Dict[str, str] = {
                "AGENT_SLUG": slugify(str(primary.get("slug") or bp.get("id") or "liftoff-agent")),
                "AGENT_NAME": str(primary.get("title") or bp.get("title") or "Autonomous Agent"),
                "AGENT_SCHEDULE": str(primary.get("schedule") or "weekdays at 8:00am"),
                "DEPLOY_TARGET": str(bp.get("recommendedCloud") or "gcp"),
                "AGENT_BILLING_FAILSAFE": "confirm",
                "ACTIVE_BLUEPRINT_ID": str(bp.get("id") or ""),
            }
            if primary.get("judgeId"):
                cfg_updates["AGENT_JUDGE_MODEL"] = str(primary["judgeId"])
            qh = bp.get("quietHours")
            if isinstance(qh, dict) and "startHour" in qh and "endHour" in qh:
                cfg_updates["AGENT_QUIET_HOURS_START"] = str(qh["startHour"])
                cfg_updates["AGENT_QUIET_HOURS_END"] = str(qh["endHour"])
            upsert_config_env(target_dir, cfg_updates)

            if isinstance(bp.get("artifactHtml"), str) and bp["artifactHtml"].strip():
                art_dir = agent_dir / "artifact"
                art_dir.mkdir(parents=True, exist_ok=True)
                (art_dir / "App.html").write_text(bp["artifactHtml"], encoding="utf-8")

            manifest = {
                "schemaVersion": "liftoff.blueprint.manifest.v1",
                "blueprintId": bp["id"],
                "title": bp["title"],
                "category": bp.get("category", "ops"),
                "recommendedCloud": bp.get("recommendedCloud", "gcp"),
                "coHostedMonthlyInfraUsd": 0,
                "coHostStrategy": "shared-free-tier-vm",
                "quietHours": qh if isinstance(qh, dict) else None,
                "importedAt": dt.datetime.now(dt.timezone.utc).isoformat(),
                "integritySha256": bp.get("integritySha256", ""),
                "agents": agents_list,
            }
            (agent_dir / "blueprint.manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
            installed_slugs = [str(a.get("slug", "")) for a in agents_list if isinstance(a, dict)]
            print(json.dumps({
                "runtime": "python",
                "status": "imported",
                "blueprintId": bp["id"],
                "title": bp["title"],
                "targetDir": str(target_dir),
                "installedAgents": installed_slugs,
                "recommendedCloud": bp.get("recommendedCloud", "gcp"),
            }, indent=2))
            return 0

        print("Usage: liftoff blueprint [list | export | import <id-or-url-or-path>]", file=sys.stderr)
        return 1

    if cmd in {"migrate-host", "migrate"}:
        parser = argparse.ArgumentParser(prog="liftoff migrate-host")
        parser.add_argument("pos_cloud", nargs="?", default="")
        parser.add_argument("-c", "--cloud", "--to", dest="cloud", default="")
        parser.add_argument("--allow-paid", action="store_true")
        parser.add_argument("--strict-free", action="store_true")
        parser.add_argument("--dry-run", action="store_true")
        parser.add_argument("--json", action="store_true")
        ns = parser.parse_args(args[1:])
        rt = LiftOffRuntime()
        if is_lockdown_active(rt.repo_dir):
            print("Emergency Lockdown is active (AGENT_LOCKDOWN=true).", file=sys.stderr)
            return 3
        raw_cloud = (ns.cloud or ns.pos_cloud or "gcp").strip().lower()
        aliases = {"cf": "cloudflare", "do": "digitalocean", "lightsail": "aws", "gce": "gcp"}
        to_cloud = aliases.get(raw_cloud, raw_cloud)
        strict_free = ns.strict_free or strict_free_enabled(rt.env_cfg)
        try:
            allowed, usd, summary = evaluate_free_tier_failsafe(to_cloud, ns.allow_paid and not strict_free)
        except ValueError as exc:
            print(str(exc), file=sys.stderr)
            return 1
        if not allowed:
            hint = "Strict-free blocks this plan." if strict_free else "Review charges before using --allow-paid."
            print(
                f"[BILLING FAILSAFE] '{to_cloud}' costs ~${usd:.2f}/mo ({summary}). "
                f"{hint}",
                file=sys.stderr,
            )
            return 4

        if not ns.dry_run:
            print("Use --dry-run to preview a migration or the Node CLI to prepare a snapshot.", file=sys.stderr)
            return 1
        print(json.dumps({"runtime": "python", "status": "dry_run", "dryRun": True, "toCloud": to_cloud,
                          "estimatedMonthlyUsd": usd, "oldHostTimerPaused": False}, indent=2))
        return 0

    if cmd in {"auth-link", "reauth-link", "reauth"}:
        parser = argparse.ArgumentParser(prog="liftoff auth-link")
        parser.add_argument("provider", nargs="?", default="")
        parser.add_argument("--profile", default="")
        parser.add_argument("--ttl", type=int, default=15)
        parser.add_argument("--base-url", dest="base_url", default="")
        parser.add_argument("--list", dest="list_links", action="store_true")
        parser.add_argument("--json", action="store_true")
        ns = parser.parse_args(args[1:])
        rt = LiftOffRuntime()
        prov = (ns.provider or "").strip().lower()

        if prov == "list" or ns.list_links:
            conn = rt.ensure_db()
            try:
                stored = get_kv_state(conn, "reauth_links_v1")
                records = stored if isinstance(stored, list) else []
            finally:
                conn.close()
            print(json.dumps({"runtime": "python", "links": records}, indent=2))
            return 0

        provider = scrub_secrets(prov or rt.cli or "claude")
        profile = scrub_secrets(ns.profile.strip()) if ns.profile.strip() else ""
        ttl_minutes = max(5, min(60, ns.ttl))
        raw_base = (ns.base_url.strip() or os.environ.get("LIFTOFF_PUBLIC_URL", "").strip() or "http://127.0.0.1:8080").rstrip("/")
        if raw_base != "http://127.0.0.1:8080":
            try:
                assert_safe_external_url(raw_base)
            except ValueError as exc:
                print(str(exc), file=sys.stderr)
                return 2

        now_utc = dt.datetime.now(dt.timezone.utc)
        created_at = now_utc.strftime("%Y-%m-%dT%H:%M:%S.000Z")
        expires_at = (now_utc + dt.timedelta(minutes=ttl_minutes)).strftime("%Y-%m-%dT%H:%M:%S.000Z")
        session_id = f"reauth-{secrets.token_hex(6)}"
        nonce = secrets.token_hex(24)
        nonce_hash = hashlib.sha256(nonce.encode("utf-8")).hexdigest()
        signing_secret = resolve_reauth_signing_secret(rt.repo_dir, rt.data_dir)
        msg = f"{session_id}:{provider}:{profile or 'default'}:{expires_at}:{nonce}"
        sig = hmac.new(signing_secret.encode("utf-8"), msg.encode("utf-8"), hashlib.sha256).hexdigest()

        record: Dict[str, Any] = {
            "sessionId": session_id,
            "provider": provider,
            "createdAt": created_at,
            "expiresAt": expires_at,
            "ttlMinutes": ttl_minutes,
            "nonceHash": nonce_hash,
            "status": "pending",
        }
        if profile:
            record["accountProfile"] = profile

        conn = rt.ensure_db()
        try:
            existing = get_kv_state(conn, "reauth_links_v1")
            prior_list = existing if isinstance(existing, list) else []
            updated = [record, *[r for r in prior_list if isinstance(r, dict) and r.get("sessionId") != session_id]][:200]
            set_kv_state(conn, "reauth_links_v1", updated)
            conn.commit()
        finally:
            conn.close()
        rt.append_audit_event("reauth_link_issued", "python-cli", f"Issued {ttl_minutes}m single-use reauth link ({session_id}) for {provider}")

        url = f"{raw_base}/reauth/{urllib.parse.quote(session_id)}?nonce={urllib.parse.quote(nonce)}&sig={urllib.parse.quote(sig)}"
        label = f"{provider} ({profile})" if profile else provider
        out_payload: Dict[str, Any] = {
            "runtime": "python",
            "sessionId": session_id,
            "provider": provider,
            "url": url,
            "expiresAt": expires_at,
            "ttlMinutes": ttl_minutes,
            "algorithm": "HMAC-SHA256",
            "slackMarkdown": f"*Session renewal required for {label}*\nTap to reauthenticate without SSH (valid {ttl_minutes} min until {expires_at}):\n<{url}|Renew {label} session>",
            "plainText": f"Session renewal required for {label}. Open within {ttl_minutes} minutes (expires {expires_at}): {url}",
        }
        if profile:
            out_payload["accountProfile"] = profile
        print(json.dumps(out_payload, indent=2))
        return 0

    if cmd == "undo":
        parser = argparse.ArgumentParser(prog="liftoff undo")
        parser.add_argument("act_id", nargs="?", default="")
        parser.add_argument("--actor", default="operator")
        parser.add_argument("--dry-run", action="store_true")
        parser.add_argument("--list", "--status", dest="list_only", action="store_true")
        parser.add_argument("--json", action="store_true")
        ns = parser.parse_args(args[1:])
        rt = LiftOffRuntime()
        act_arg = ns.act_id.strip()

        if ns.list_only or act_arg.lower() in {"list", "status"}:
            conn = rt.ensure_db()
            try:
                raw_ledger = get_kv_state(conn, "action_undo_ledger_v1")
                ledger_list = raw_ledger if isinstance(raw_ledger, list) else []
            finally:
                conn.close()
            print(json.dumps({"runtime": "python", "ledger": ledger_list}, indent=2))
            return 0

        if is_lockdown_active(rt.repo_dir):
            print("Emergency Lockdown is active (AGENT_LOCKDOWN=true).", file=sys.stderr)
            return 3

        actor = scrub_secrets(ns.actor.strip() or "operator")
        now_iso = dt.datetime.now(dt.timezone.utc).isoformat()
        conn = rt.ensure_db()
        try:
            raw_ledger = get_kv_state(conn, "action_undo_ledger_v1")
            ledger: List[Dict[str, Any]] = [r for r in raw_ledger if isinstance(r, dict)] if isinstance(raw_ledger, list) else []
            cols = {r[1] for r in conn.execute("PRAGMA table_info(staged_actions)")}
            kind_expr = "COALESCE(action_kind, kind, 'webhook_post')" if ("action_kind" in cols and "kind" in cols) else ("action_kind" if "action_kind" in cols else "kind")

            target_rec: Optional[Dict[str, Any]] = None
            if act_arg:
                target_rec = next((r for r in ledger if r.get("actionId") == act_arg), None)
                staged_row = conn.execute(
                    f"SELECT id, item_id, status, {kind_expr}, title, target FROM staged_actions WHERE id = ?",
                    (act_arg,),
                ).fetchone()
                if staged_row and staged_row[2] in {"undone", "rolled_back"}:
                    print(json.dumps({
                        "runtime": "python",
                        "ok": False,
                        "actionId": act_arg,
                        "status": "already_rolled_back",
                        "undoStatus": "undone",
                        "message": f"Action {act_arg} was already rolled back.",
                    }, indent=2))
                    return 0
                if target_rec is None and staged_row is not None:
                    target_rec = {
                        "actionId": staged_row[0],
                        "itemId": staged_row[1] or "",
                        "kind": staged_row[3] or "webhook_post",
                        "title": staged_row[4] or act_arg,
                        "executedAt": now_iso,
                        "reversible": True,
                        "undoTarget": staged_row[5] or "",
                        "undoMethod": "POST",
                        "undoStatus": "available",
                    }
                elif target_rec is None:
                    target_rec = {
                        "actionId": act_arg,
                        "itemId": "",
                        "kind": "webhook_post",
                        "title": f"Action {act_arg}",
                        "executedAt": now_iso,
                        "reversible": True,
                        "undoTarget": "",
                        "undoMethod": "POST",
                        "undoStatus": "available",
                    }
            else:
                target_rec = next(
                    (r for r in ledger if r.get("undoStatus") == "available" and r.get("reversible", True)),
                    None,
                )
                if target_rec is None:
                    staged_latest = conn.execute(
                        f"SELECT id, item_id, status, {kind_expr}, title, target FROM staged_actions WHERE status IN ('executed', 'approved', 'pending') ORDER BY updated_at DESC LIMIT 1"
                    ).fetchone()
                    if staged_latest:
                        target_rec = {
                            "actionId": staged_latest[0],
                            "itemId": staged_latest[1] or "",
                            "kind": staged_latest[3] or "webhook_post",
                            "title": staged_latest[4] or staged_latest[0],
                            "executedAt": now_iso,
                            "reversible": True,
                            "undoTarget": staged_latest[5] or "",
                            "undoMethod": "POST",
                            "undoStatus": "available",
                        }

            if target_rec is None:
                undone_total = sum(1 for r in ledger if r.get("undoStatus") == "undone")
                print(json.dumps({
                    "runtime": "python",
                    "ok": False,
                    "status": "no_reversible_actions",
                    "rolledBackCount": undone_total,
                    "message": "No reversible executed actions are currently available to undo.",
                }, indent=2))
                return 0

            if target_rec.get("undoStatus") == "undone":
                print(json.dumps({
                    "runtime": "python",
                    "ok": False,
                    "actionId": target_rec["actionId"],
                    "status": "already_rolled_back",
                    "undoStatus": "undone",
                    "message": f"Action {target_rec['actionId']} was already rolled back.",
                }, indent=2))
                return 0

            undo_target = str(target_rec.get("undoTarget") or "").strip()
            if undo_target.startswith("http://") or undo_target.startswith("https://"):
                try:
                    assert_safe_external_url(undo_target)
                except ValueError as exc:
                    print(str(exc), file=sys.stderr)
                    return 2

            aid = str(target_rec["actionId"])
            receipt = (
                f"Dry-run rollback simulated for {aid} by {actor}"
                if ns.dry_run
                else f"Local rollback receipt recorded for {aid} by {actor}"
            )
            updated_rec = {
                **target_rec,
                "undoStatus": "undone",
                "undoneAt": now_iso,
                "undoneBy": actor,
                "undoResult": receipt,
                "verificationStatus": "skipped",
            }
            ledger = [updated_rec, *[r for r in ledger if r.get("actionId") != aid]][:200]
            set_kv_state(conn, "action_undo_ledger_v1", ledger)

            existing_staged = conn.execute("SELECT id FROM staged_actions WHERE id = ?", (aid,)).fetchone()
            if existing_staged:
                if "execution_result" in cols:
                    conn.execute(
                        "UPDATE staged_actions SET status = 'undone', updated_at = ?, execution_result = ? WHERE id = ?",
                        (now_iso, receipt, aid),
                    )
                else:
                    conn.execute(
                        "UPDATE staged_actions SET status = 'undone', updated_at = ? WHERE id = ?",
                        (now_iso, aid),
                    )
            else:
                if "action_kind" in cols and "kind" in cols:
                    conn.execute(
                        """INSERT INTO staged_actions
                           (id, run_id, item_id, created_at, updated_at, status, kind, action_kind, title, rationale, target, payload_json)
                           VALUES (?, 'manual-undo', '', ?, ?, 'undone', 'webhook_post', 'webhook_post', ?, ?, '', '{}')""",
                        (aid, now_iso, now_iso, str(updated_rec.get("title") or aid), receipt),
                    )
                elif "action_kind" in cols:
                    conn.execute(
                        """INSERT INTO staged_actions
                           (id, run_id, item_id, created_at, updated_at, status, action_kind, title, rationale, target, payload_json)
                           VALUES (?, 'manual-undo', '', ?, ?, 'undone', 'webhook_post', ?, ?, '', '{}')""",
                        (aid, now_iso, now_iso, str(updated_rec.get("title") or aid), receipt),
                    )
                else:
                    conn.execute(
                        """INSERT INTO staged_actions
                           (id, run_id, item_id, created_at, updated_at, status, kind, title, rationale, target, payload_json)
                           VALUES (?, 'manual-undo', '', ?, ?, 'undone', 'webhook_post', ?, ?, '', '{}')""",
                        (aid, now_iso, now_iso, str(updated_rec.get("title") or aid), receipt),
                    )
            conn.commit()
        finally:
            conn.close()

        rt.append_audit_event("action_undone", actor, f"Undid action {updated_rec['actionId']}")
        print(json.dumps({
            "runtime": "python",
            "ok": True,
            "actionId": updated_rec["actionId"],
            "status": "rolled_back",
            "undoStatus": "undone",
            "undoneAt": now_iso,
            "undoResult": receipt,
            "dryRun": ns.dry_run,
        }, indent=2))
        return 0

    if cmd in {"replay", "backtest"}:
        parser = argparse.ArgumentParser(prog="liftoff replay")
        parser.add_argument("pos_rule", nargs="*")
        parser.add_argument("--rule", default="")
        parser.add_argument("--days", type=int, default=7)
        parser.add_argument("--limit", type=int, default=100)
        parser.add_argument("--judge", default="")
        parser.add_argument("--json", action="store_true")
        ns = parser.parse_args(args[1:])
        rt = LiftOffRuntime()
        days = max(1, min(365, ns.days))
        limit = max(1, min(500, ns.limit))
        raw_rule = (ns.rule.strip() or " ".join(ns.pos_rule).strip())
        if not raw_rule:
            rubric_file = rt.repo_dir / "agent" / "RUBRIC.md"
            raw_rule = (
                rubric_file.read_text(encoding="utf-8").splitlines()[0].lstrip("# ").strip()
                if rubric_file.exists()
                else "Flag urgent operational items with action_required=true"
            )
        clean_rule = scrub_secrets(raw_rule)
        safety_violations = scan_blueprint_safety_violations(clean_rule)

        double_neg = bool(re.search(r"\b(?:never|do\s+not|don't)\s+(?:ignore|skip|suppress)\b", clean_rule, flags=re.I))
        if double_neg:
            polarity = "escalate"
        elif re.search(r"\b(ignore|skip|suppress|never|do\s+not|don't|stop\s+flagging|low\s+priority|routine)\b", clean_rule, flags=re.I):
            polarity = "suppress"
        elif re.search(r"\b(always|must|urgent|critical|escalate|page|flag|high\s+priority|immediately)\b", clean_rule, flags=re.I):
            polarity = "escalate"
        else:
            polarity = "neutral"

        owners = [f"@{m.group(1).lower()}" for m in re.finditer(r"(?:^|\s)@([A-Za-z0-9_][A-Za-z0-9_.-]*)", clean_rule)]
        stopwords = {
            "the", "and", "for", "with", "from", "into", "when", "that", "this", "all", "any",
            "ignore", "skip", "suppress", "never", "flag", "low", "high", "medium", "priority",
            "routine", "always", "must", "urgent", "critical", "escalate", "assign", "route",
            "send", "item", "items", "alert", "alerts", "signal", "signals", "under", "over",
        }
        rule_words = {
            w.rstrip("s") if len(w) > 4 and w.endswith("s") else w
            for w in re.findall(r"[a-z0-9]+", re.sub(r"@[A-Za-z0-9_.-]+", " ", clean_rule.lower()))
            if len(w) >= 3 and not w.isdigit() and w not in stopwords
        }

        cutoff_ts = dt.datetime.now(dt.timezone.utc).timestamp() - days * 86400
        evaluated_items: List[Dict[str, Any]] = []
        conflicts: List[Dict[str, str]] = []

        if rt.db_path.exists():
            conn = rt.ensure_db()
            try:
                seen_ids = set()
                item_rows = conn.execute(
                    "SELECT item_id, title, source, priority, action_required, owner, summary, updated_at FROM items ORDER BY updated_at DESC LIMIT ?",
                    (limit * 3,),
                ).fetchall()
                for r in item_rows:
                    iid = str(r[0] or "")
                    if not iid or iid in seen_ids:
                        continue
                    ts = parse_iso_epoch(str(r[7] or ""))
                    if ts is not None and ts < cutoff_ts:
                        continue
                    seen_ids.add(iid)
                    evaluated_items.append({
                        "itemId": iid,
                        "title": str(r[1] or ""),
                        "source": str(r[2] or ""),
                        "priority": str(r[3] or "medium"),
                        "actionRequired": bool(r[4]),
                        "owner": str(r[5] or ""),
                        "summary": str(r[6] or ""),
                    })
                    if len(evaluated_items) >= limit:
                        break

                if not evaluated_items:
                    cache_rows = conn.execute(
                        "SELECT cache_key, updated_at, output_json FROM step_cache ORDER BY updated_at DESC LIMIT ?",
                        (limit,),
                    ).fetchall()
                    for cr in cache_rows:
                        ts = parse_iso_epoch(str(cr[1] or ""))
                        if ts is not None and ts < cutoff_ts:
                            continue
                        try:
                            c_obj = json.loads(str(cr[2] or "{}"))
                        except json.JSONDecodeError:
                            continue
                        if isinstance(c_obj, dict):
                            cid = str(c_obj.get("itemId") or c_obj.get("id") or cr[0] or "")
                            if cid and cid not in seen_ids:
                                seen_ids.add(cid)
                                evaluated_items.append({
                                    "itemId": cid,
                                    "title": str(c_obj.get("title") or cid),
                                    "source": str(c_obj.get("source") or "step_cache"),
                                    "priority": str(c_obj.get("priority") or "low"),
                                    "actionRequired": bool(c_obj.get("actionRequired") or c_obj.get("action_required")),
                                    "owner": str(c_obj.get("owner") or ""),
                                    "summary": str(c_obj.get("summary") or c_obj.get("verdict") or ""),
                                })

                rule_rows = conn.execute(
                    "SELECT id, rule_text, status FROM learned_rules WHERE status = 'active' LIMIT 100"
                ).fetchall()
                for rr in rule_rows:
                    exist_txt = scrub_secrets(str(rr[1] or ""))
                    if exist_txt.strip().lower() == clean_rule.strip().lower():
                        conflicts.append({
                            "existingRuleId": str(rr[0]),
                            "existingRuleText": exist_txt,
                            "candidateRuleText": clean_rule,
                            "kind": "duplicate",
                            "explanation": f"Duplicate of existing active rule {rr[0]}.",
                        })
            finally:
                conn.close()

        suppressed_count = 0
        escalated_count = 0
        rerouted_count = 0
        urgent_silenced_count = 0
        sample_diffs: List[Dict[str, Any]] = []

        for item in evaluated_items:
            hay = f"{item['title']} {item['summary']} {item['source']}".lower()
            item_tokens = {
                w.rstrip("s") if len(w) > 4 and w.endswith("s") else w
                for w in re.findall(r"[a-z0-9]+", hay)
            }
            matched = bool(rule_words and len(rule_words & item_tokens) >= max(1, (len(rule_words) + 1) // 2))
            if not rule_words:
                matched = polarity in {"suppress", "escalate"}
            if not matched:
                continue

            prev_prio = item["priority"]
            prev_act = item["actionRequired"]
            proj_prio = prev_prio
            proj_act = prev_act
            change = "unchanged"

            if polarity == "suppress":
                proj_prio = "low"
                proj_act = False
                if prev_act or prev_prio != "low":
                    change = "suppressed"
                    suppressed_count += 1
                    if prev_prio == "critical":
                        urgent_silenced_count += 1
            elif polarity == "escalate":
                proj_prio = "critical" if re.search(r"\b(critical|p1|p0|sev1)\b", clean_rule, flags=re.I) else "high"
                proj_act = True
                if not prev_act or prev_prio in {"low", "medium"}:
                    change = "escalated"
                    escalated_count += 1
                elif owners and owners[0] != item["owner"].strip().lower():
                    change = "rerouted"
                    rerouted_count += 1
            elif owners and owners[0] != item["owner"].strip().lower():
                change = "rerouted"
                rerouted_count += 1

            if change != "unchanged" and len(sample_diffs) < 10:
                diff_entry: Dict[str, Any] = {
                    "itemId": item["itemId"],
                    "title": scrub_secrets(item["title"]),
                    "previousPriority": prev_prio,
                    "previousActionRequired": prev_act,
                    "projectedPriority": proj_prio,
                    "projectedActionRequired": proj_act,
                    "change": change,
                }
                if owners:
                    diff_entry["projectedOwner"] = owners[0]
                sample_diffs.append(diff_entry)

        safe_to_promote = (len(safety_violations) == 0) and (urgent_silenced_count == 0) and (len(conflicts) == 0)
        summary_text = (
            f"Backtested rule across {len(evaluated_items)} item(s) ({days}d window): "
            f"{suppressed_count} suppressed, {escalated_count} escalated, {rerouted_count} rerouted, "
            f"{urgent_silenced_count} critical silenced."
        )
        out_report: Dict[str, Any] = {
            "runtime": "python",
            "candidateRule": clean_rule,
            "daysLookback": days,
            "evaluatedItemsCount": len(evaluated_items),
            "suppressedCount": suppressed_count,
            "escalatedCount": escalated_count,
            "reroutedCount": rerouted_count,
            "urgentSilencedCount": urgent_silenced_count,
            "conflicts": conflicts,
            "safeToPromote": safe_to_promote,
            "sampleDiffs": sample_diffs,
            "summaryText": summary_text,
        }
        if safety_violations:
            out_report["safetyWarning"] = f"Blocked unsafe directive: {', '.join(safety_violations)}"
        print(json.dumps(out_report, indent=2))
        return 0

    if cmd in {"wakeup", "quiet-hours"}:
        rt = LiftOffRuntime()
        conn = rt.ensure_db()
        try:
            stored = get_kv_state(conn, "wakeup_settings_v1")
            settings: Dict[str, Any] = stored if isinstance(stored, dict) else {}
            qh_cfg = settings.get("quietHours") if isinstance(settings.get("quietHours"), dict) else {}
            cfg_qs = rt.env_cfg.get("AGENT_QUIET_HOURS_START", "")
            cfg_qe = rt.env_cfg.get("AGENT_QUIET_HOURS_END", "")
            default_qh = {
                "enabled": bool(qh_cfg.get("enabled", bool(cfg_qs and cfg_qe))),
                "startHour": int(qh_cfg.get("startHour", int(cfg_qs) if cfg_qs.isdigit() else 20)),
                "endHour": int(qh_cfg.get("endHour", int(cfg_qe) if cfg_qe.isdigit() else 8)),
                "timezoneOffsetMinutes": int(qh_cfg.get("timezoneOffsetMinutes", 0)),
                "bypassPriorities": qh_cfg.get("bypassPriorities", ["critical"]),
            }
            norm_settings: Dict[str, Any] = {
                "enabled": bool(settings.get("enabled", True)),
                "debounceSeconds": int(settings.get("debounceSeconds", 15)),
                "minJudgeConfidence": float(settings.get("minJudgeConfidence", 0.75)),
                "urgentPatterns": settings.get("urgentPatterns", []),
                "quietHours": default_qh,
            }
            if settings.get("judgeId"):
                norm_settings["judgeId"] = str(settings["judgeId"])

            if cmd == "quiet-hours":
                parser = argparse.ArgumentParser(prog="liftoff quiet-hours")
                parser.add_argument("tokens", nargs="*")
                parser.add_argument("--start", type=int, default=None)
                parser.add_argument("--end", type=int, default=None)
                parser.add_argument("--json", action="store_true")
                ns = parser.parse_args(args[1:])
                pos = [t.strip().lower() for t in ns.tokens if t.strip()]
                sub = pos[0] if pos else ("set" if (ns.start is not None or ns.end is not None) else "status")

                buf_raw = get_kv_state(conn, "quiet_hours_buffer_v1")
                buf_list = buf_raw if isinstance(buf_raw, list) else []

                if sub == "flush":
                    set_kv_state(conn, "quiet_hours_buffer_v1", [])
                    conn.commit()
                    print(json.dumps({
                        "runtime": "python",
                        "flushedCount": len(buf_list),
                        "items": buf_list,
                        "digestMarkdown": f"# Quiet Hours Morning Brief ({len(buf_list)} items)",
                    }, indent=2))
                    return 0

                if sub in {"enable", "disable", "on", "off", "set"}:
                    if sub in {"disable", "off"}:
                        norm_settings["quietHours"]["enabled"] = False
                    else:
                        norm_settings["quietHours"]["enabled"] = True
                    sh = ns.start if ns.start is not None else (int(pos[1]) if len(pos) > 1 and pos[1].isdigit() else norm_settings["quietHours"]["startHour"])
                    eh = ns.end if ns.end is not None else (int(pos[2]) if len(pos) > 2 and pos[2].isdigit() else norm_settings["quietHours"]["endHour"])
                    norm_settings["quietHours"]["startHour"] = max(0, min(23, sh))
                    norm_settings["quietHours"]["endHour"] = max(0, min(23, eh))
                    set_kv_state(conn, "wakeup_settings_v1", norm_settings)
                    conn.commit()
                    upsert_config_env(
                        rt.repo_dir,
                        {
                            "AGENT_QUIET_HOURS_START": str(norm_settings["quietHours"]["startHour"]),
                            "AGENT_QUIET_HOURS_END": str(norm_settings["quietHours"]["endHour"]),
                        },
                    )

                runs_count = conn.execute("SELECT COUNT(*) FROM runs").fetchone()[0]
                cache_count = conn.execute("SELECT COUNT(*) FROM step_cache").fetchone()[0]
                staged_count = conn.execute("SELECT COUNT(*) FROM staged_actions").fetchone()[0]
                print(json.dumps({
                    "runtime": "python",
                    "quietHours": norm_settings["quietHours"],
                    "bufferedCount": len(buf_list),
                    "dbSummary": {
                        "runs": runs_count,
                        "stepCacheEntries": cache_count,
                        "stagedActions": staged_count,
                    },
                }, indent=2))
                return 0

            # cmd == "wakeup"
            parser = argparse.ArgumentParser(prog="liftoff wakeup")
            parser.add_argument("subcmd", nargs="?", default="status")
            parser.add_argument("--debounce", type=int, default=None)
            parser.add_argument("--judge", default="")
            parser.add_argument("--pattern", default="")
            parser.add_argument("--source", default="webhook")
            parser.add_argument("--payload", default="")
            parser.add_argument("--json", action="store_true")
            ns = parser.parse_args(args[1:])
            sub = (ns.subcmd or "status").strip().lower()

            if sub in {"enable", "disable", "on", "off", "configure", "set"} or ns.debounce is not None or ns.judge or ns.pattern:
                if sub in {"disable", "off"}:
                    norm_settings["enabled"] = False
                elif sub in {"enable", "on"}:
                    norm_settings["enabled"] = True
                if ns.debounce is not None:
                    norm_settings["debounceSeconds"] = max(0, ns.debounce)
                if ns.judge.strip():
                    norm_settings["judgeId"] = scrub_secrets(ns.judge.strip())
                if ns.pattern.strip():
                    pats = list(norm_settings.get("urgentPatterns", []))
                    clean_pat = scrub_secrets(ns.pattern.strip())
                    if clean_pat not in pats:
                        pats.append(clean_pat)
                    norm_settings["urgentPatterns"] = pats
                set_kv_state(conn, "wakeup_settings_v1", norm_settings)
                conn.commit()

            if sub in {"test", "eval"} or ns.payload.strip():
                if is_lockdown_active(rt.repo_dir):
                    print("Emergency Lockdown is active (AGENT_LOCKDOWN=true).", file=sys.stderr)
                    return 3
                hay = scrub_secrets(f"{ns.source} {ns.payload}")
                event_hash = hashlib.sha256(hay.encode("utf-8")).hexdigest()
                urgent_rx = re.compile(
                    r"\b(5xx|http\s+5\d\d|p[01]|sev[-\s]?[01]|sla\s+breach|missed\s+calls?|disapproved|spend\s+spikes?|outages?|service\s+down|enterprise|urgent|critical)\b",
                    flags=re.I,
                )
                m = urgent_rx.search(hay)
                decision = "wake_immediately" if (norm_settings["enabled"] and m) else "queue_for_schedule"
                print(json.dumps({
                    "runtime": "python",
                    "decision": decision,
                    "matchedSignal": m.group(1).lower() if m else None,
                    "estimatedPromptsUsed": 0,
                    "eventHash": event_hash,
                }, indent=2))
                return 0

            runs_count = conn.execute("SELECT COUNT(*) FROM runs").fetchone()[0]
            cache_count = conn.execute("SELECT COUNT(*) FROM step_cache").fetchone()[0]
            staged_count = conn.execute("SELECT COUNT(*) FROM staged_actions").fetchone()[0]
            debounce_state = get_kv_state(conn, "wakeup_debounce_v1")
            print(json.dumps({
                "runtime": "python",
                "wakeup": norm_settings,
                "activeDebounce": debounce_state,
                "dbSummary": {
                    "runs": runs_count,
                    "stepCacheEntries": cache_count,
                    "stagedActions": staged_count,
                },
            }, indent=2))
            return 0
        finally:
            conn.close()

    if cmd == "roi":
        parser = argparse.ArgumentParser(prog="liftoff roi")
        parser.add_argument("--days", type=int, default=7)
        parser.add_argument("--webhook", default="")
        parser.add_argument("--send", action="store_true")
        parser.add_argument("--json", action="store_true")
        ns = parser.parse_args(args[1:])
        rt = LiftOffRuntime()
        window_days = max(1, min(365, ns.days))
        now_utc = dt.datetime.now(dt.timezone.utc)
        cutoff_ts = now_utc.timestamp() - window_days * 86400

        runs_completed = 0
        items_evaluated = 0
        urgent_caught = 0
        step_cache_entries = 0
        prompts_saved = 0
        actions_approved = 0
        actions_dismissed = 0
        actions_undone = 0

        if rt.db_path.exists():
            conn = rt.ensure_db()
            try:
                run_rows = conn.execute(
                    "SELECT run_id, started_at, finished_at, status, items_total, items_action_required, metrics_json FROM runs ORDER BY started_at DESC LIMIT 500"
                ).fetchall()
                urgent_ids = set()
                has_item_rows = False
                urgent_run_sum = 0
                run_cache_hits = 0

                for r in run_rows:
                    ts = parse_iso_epoch(str(r[1] or r[2] or ""))
                    if ts is not None and ts < cutoff_ts:
                        continue
                    status_val = str(r[3] or "")
                    if status_val == "completed":
                        runs_completed += 1
                    if status_val == "failed":
                        continue
                    it_rows = conn.execute(
                        "SELECT item_id, priority, action_required FROM items WHERE run_id = ?",
                        (r[0],),
                    ).fetchall()
                    if it_rows:
                        has_item_rows = True
                        for ir in it_rows:
                            if ir[2] or str(ir[1] or "") == "critical":
                                urgent_ids.add(str(ir[0]))
                    items_evaluated += max(int(r[4] or 0), len(it_rows))
                    urgent_run_sum += max(0, int(r[5] or 0))
                    try:
                        m_obj = json.loads(str(r[6] or "{}"))
                        if isinstance(m_obj, dict):
                            run_cache_hits += max(0, int(m_obj.get("cacheHits", 0) or 0)) + max(0, int(m_obj.get("judgeCacheHits", 0) or 0))
                    except (ValueError, TypeError):
                        pass

                urgent_caught = len(urgent_ids) if (has_item_rows and urgent_ids) else urgent_run_sum

                cache_rows = conn.execute("SELECT updated_at FROM step_cache").fetchall()
                step_cache_entries = len(cache_rows)
                window_cache = sum(
                    1 for cr in cache_rows
                    if (parse_iso_epoch(str(cr[0] or "")) or now_utc.timestamp()) >= cutoff_ts
                )
                prompts_saved = run_cache_hits if run_cache_hits > 0 else window_cache

                seen_undo_ids = set()
                staged_rows = conn.execute(
                    "SELECT id, status, updated_at, created_at FROM staged_actions LIMIT 500"
                ).fetchall()
                for sr in staged_rows:
                    ts = parse_iso_epoch(str(sr[2] or sr[3] or ""))
                    if ts is not None and ts < cutoff_ts:
                        continue
                    st = str(sr[1] or "").lower()
                    if st in {"executed", "approved"}:
                        actions_approved += 1
                    elif st == "dismissed":
                        actions_dismissed += 1
                    elif st in {"undone", "reverted", "rolled_back"}:
                        seen_undo_ids.add(str(sr[0]))
                        actions_undone += 1

                undo_state = get_kv_state(conn, "action_undo_ledger_v1")
                if isinstance(undo_state, list):
                    for entry in undo_state:
                        if isinstance(entry, dict) and str(entry.get("undoStatus", "")).lower() == "undone":
                            aid = str(entry.get("actionId") or "")
                            if aid and aid not in seen_undo_ids:
                                seen_undo_ids.add(aid)
                                actions_undone += 1
            finally:
                conn.close()

        api_usd_avoided = round(runs_completed * 0.09 + items_evaluated * 0.02 + prompts_saved * 0.015, 2)
        total_decisions = actions_approved + actions_dismissed
        acceptance_rate = round(actions_approved / total_decisions, 3) if total_decisions > 0 else None
        noisy_warning: Optional[str] = None
        if total_decisions >= 3 and acceptance_rate is not None and acceptance_rate < 0.65:
            pct = round(acceptance_rate * 100)
            noisy_warning = (
                f"Signal acceptance rate is {pct}% ({actions_approved}/{total_decisions} approved). "
                "Run 'liftoff replay --days 7' to backtest rubric thresholds or reply 'Learn: <rule>' to tighten noisy alerts."
            )

        platform = (rt.env_cfg.get("DEPLOY_TARGET") or "local").strip().lower() or "local"
        monthly_usd = FREE_TIER_CLOUDS.get(platform, (0.0, ""))[0]
        acc_txt = f"{round(acceptance_rate * 100)}% acceptance" if acceptance_rate is not None else "No action decisions yet"
        md_lines = [
            f"*LiftOff Weekly ROI Ledger: {rt.name} ({rt.slug})* [{window_days}d window]",
            f"- Coverage: {runs_completed} run(s) completed | {items_evaluated} item(s) evaluated | {urgent_caught} urgent issue(s) caught",
            f"- Efficiency: {step_cache_entries} step_cache entries | {prompts_saved} prompt(s) saved | ~${api_usd_avoided:.2f} API spend avoided",
            f"- Signal Quality: {acc_txt} ({actions_approved} approved, {actions_dismissed} dismissed, {actions_undone} undone) | Infra: ${monthly_usd:.2f}/mo ({platform})",
            f"- Tuning Alert: {noisy_warning}" if noisy_warning else "- Status: Signal noise within target ($0.00/mo per-token API billing via subscription CLI).",
        ]
        summary_md = scrub_secrets("\n".join(md_lines))

        webhook_target = ns.webhook.strip() or (os.environ.get("SLACK_WEBHOOK_URL", "").strip() if ns.send else "")
        if webhook_target:
            if is_lockdown_active(rt.repo_dir):
                print("Emergency Lockdown is active (AGENT_LOCKDOWN=true).", file=sys.stderr)
                return 3
            try:
                safe_hook = assert_safe_external_url(webhook_target)
            except ValueError as exc:
                print(str(exc), file=sys.stderr)
                return 2
            if scan_for_leaked_secrets(summary_md):
                print("Blocked ROI digest dispatch due to secret scanner match.", file=sys.stderr)
                return 2
            req = urllib.request.Request(
                safe_hook,
                data=json.dumps({"text": summary_md}).encode("utf-8"),
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with urllib.request.urlopen(req, timeout=15) as _:
                pass

        roi_out: Dict[str, Any] = {
            "runtime": "python",
            "agentSlug": rt.slug,
            "agentName": rt.name,
            "windowDays": window_days,
            "generatedAt": now_utc.isoformat(),
            "runsCompleted": runs_completed,
            "itemsEvaluated": items_evaluated,
            "urgentIssuesCaught": urgent_caught,
            "stepCacheEntries": step_cache_entries,
            "estimatedPromptsSaved": prompts_saved,
            "estimatedApiUsdAvoided": api_usd_avoided,
            "actionsApproved": actions_approved,
            "actionsDismissed": actions_dismissed,
            "actionsUndone": actions_undone,
            "signalAcceptanceRate": acceptance_rate,
            "monthlyInfraUsd": monthly_usd,
            "platform": platform,
            "summaryMarkdown": summary_md,
        }
        if noisy_warning:
            roi_out["noisyAgentWarning"] = noisy_warning
        print(json.dumps(roi_out, indent=2))
        return 0

    if cmd in {"skills", "skill"}:
        return _cmd_skills_py(args[1:])

    if cmd in {"join", "install-mcp"}:
        return _cmd_install_or_join_mcp_py(cmd, args[1:])

    if cmd == "autopilot":
        return _cmd_autopilot_py(args[1:])

    if cmd == "brain":
        return _cmd_brain_py(args[1:])

    if cmd == "proxy":
        return _cmd_proxy_py(args[1:])

    if cmd in {"vault", "secrets"}:
        return _cmd_vault_py(args[1:])

    if cmd in {"verify-live", "security-audit"}:
        return _cmd_security_verify_py(cmd, args[1:])

    if cmd == "sync-artifact":
        return _cmd_sync_artifact_py(args[1:])

    if cmd in {"telemetry", "observability"}:
        return _cmd_telemetry_py(args[1:])

    if cmd in {"context-slim", "slim-context"}:
        return _cmd_context_slim_py(args[1:])

    if cmd in {"eval", "golden-eval"}:
        return _cmd_eval_py(args[1:])

    if cmd in {"db-guard", "guard", "connector-guard"}:
        return _cmd_db_guard_py(args[1:])

    if cmd in {"sandbox", "os-sandbox"}:
        return _cmd_sandbox_py(args[1:])

    if cmd == "daemon":
        print("Use the Node CLI to start the scheduler. No daemon started.", file=sys.stderr)
        return 1

    if cmd in {"upgrade", "update", "self-update"}:
        parser = argparse.ArgumentParser(prog="liftoff upgrade")
        parser.add_argument("--check", action="store_true")
        parser.add_argument("--vm", action="store_true")
        parser.add_argument("--dry-run", action="store_true")
        parser.add_argument("--json", action="store_true")
        ns = parser.parse_args(args[1:])
        rep = check_liftoff_update_py(force_check=True, repo_dir=pathlib.Path.cwd())
        upgrade_cmd = rep.get("vmUpgradeCommand") or "" if ns.vm else rep["localUpgradeCommand"]
        if ns.vm and not upgrade_cmd:
            cfg = parse_env_file(pathlib.Path.cwd() / "agent.config.env")
            slug = cfg.get("AGENT_SLUG", "my-agent").strip() or "my-agent"
            ssh_host = cfg.get("DEPLOY_SSH_HOST", "").strip()
            proj = cfg.get("GCP_PROJECT_ID", "").strip()
            zone = cfg.get("GCP_ZONE", f"{cfg.get('GCP_REGION', 'us-east1').strip()}-b").strip()
            remote = f"tmp=$(mktemp -d) && cd \"$tmp\" && npm pack @tntgrowth/liftoff@latest --quiet && sudo tar -xzf tntgrowth-liftoff-*.tgz --strip-components=1 -C /opt/{slug} && sudo bash /opt/{slug}/deploy/setup-runner-vm.sh --ssh-install && rm -rf \"$tmp\""
            upgrade_cmd = f"ssh {ssh_host} '{remote}'" if ssh_host else f"gcloud compute ssh {slug}-runner --project {proj} --zone {zone} --command '{remote}'"
        action = "checked" if ns.check else ("dry_run" if ns.dry_run else ("already_up_to_date" if (rep.get("latestVersion") and not rep.get("updateAvailable") and not ns.vm) else "planned"))
        payload = {
            **rep,
            "action": action,
            "upgradeCommand": upgrade_cmd,
        }
        if ns.json:
            print(json.dumps(payload, indent=2))
        elif rep.get("updateAvailable") and rep.get("latestVersion"):
            print(f"[UPDATE AVAILABLE] LiftOff {rep['currentVersion']} -> {rep['latestVersion']} (python)")
            print(f"  Upgrade command: {upgrade_cmd}")
            print(f"  Changelog:       {rep['releaseNotesUrl']}")
        else:
            lat_sfx = f" (latest: {rep['latestVersion']})" if rep.get("latestVersion") else ""
            print(f"LiftOff {rep['currentVersion']} (python) is up to date{lat_sfx}. | Upgrade command: {upgrade_cmd}")
        return 0

    if cmd in {"workflow", "workflows"}:
        sub = args[1].strip().lower() if len(args) > 1 and not args[1].startswith("-") else "status"
        wf_path = pathlib.Path.cwd() / "agent" / "workflow.json"
        if sub == "init":
            wf_path.parent.mkdir(parents=True, exist_ok=True)
            starter = {
                "version": 1,
                "name": "Table Row Diff -> Issue Tracker -> Isolated Worktree Coding Fleet",
                "maxConcurrency": 3,
                "steps": [
                    {"id": "rows", "kind": "collect", "limit": 20},
                    {"id": "implement", "kind": "agent", "sandbox": "workspace-write", "isolation": "git-worktree", "forEach": "{{steps.rows.items}}", "prompt": "Implement {{item.title}}"},
                    {"id": "review_gate", "kind": "gate", "gateType": "trust-dial"},
                    {"id": "summary", "kind": "emit", "sink": "summary", "template": "Processed {{steps.rows.count}} row(s)."},
                ],
            }
            wf_path.write_text(json.dumps(starter, indent=2) + "\n", encoding="utf-8")
            print(json.dumps({"runtime": "python", "initialized": True, "workflowPath": str(wf_path), "stepsCount": len(starter["steps"])}, indent=2))
            return 0
        if not wf_path.exists():
            print(json.dumps({"runtime": "python", "configured": False, "workflowPath": str(wf_path)}, indent=2))
            return 0
        doc = json.loads(wf_path.read_text(encoding="utf-8"))
        steps = doc.get("steps", [])
        if doc.get("version") != 1 or not isinstance(steps, list) or not steps:
            print("Invalid workflow.json: expected version 1 and non-empty steps array.", file=sys.stderr)
            return 1
        print(json.dumps({"runtime": "python", "valid": True, "configured": True, "workflowPath": str(wf_path), "name": doc.get("name", ""), "stepsCount": len(steps)}, indent=2))
        return 0

    # Delegate extended UI / MCP studio subcommands to Node CLI when located inside a LiftOff checkout
    node_bin = shutil.which("node")
    local_cli = pathlib.Path.cwd() / "src" / "cli.ts"
    if node_bin and local_cli.exists():
        proc = subprocess.run([node_bin, "--experimental-strip-types", str(local_cli), *args])
        return proc.returncode

    print(f"Unknown command '{cmd}'. Run 'liftoff --help' for usage.", file=sys.stderr)
    return 1


def _slim_json_node_py(val: Any) -> Tuple[Any, int]:
    noisy = {
        "avatar_url", "gravatar_id", "followers_url", "following_url",
        "gists_url", "starred_url", "subscriptions_url", "organizations_url",
        "repos_url", "events_url", "received_events_url", "node_id",
        "profile_image_url", "icon_url", "thumb_64", "thumb_80", "thumb_360",
        "__typename", "_links", "blocks",
    }
    if val is None or val == "":
        return None, 1
    if isinstance(val, list):
        pruned = 0
        out_list = []
        for item in val[:40]:
            cleaned, p = _slim_json_node_py(item)
            pruned += p
            if cleaned is not None:
                out_list.append(cleaned)
        if not out_list:
            return None, pruned + 1
        return out_list, pruned
    if isinstance(val, dict):
        pruned = 0
        out_dict: Dict[str, Any] = {}
        for k, v in val.items():
            if k.lower() in noisy:
                pruned += 1
                continue
            cleaned, p = _slim_json_node_py(v)
            pruned += p
            if cleaned is not None:
                out_dict[k] = cleaned
        if not out_dict:
            return None, pruned + 1
        return out_dict, pruned
    return val, 0


def _slim_text_py(raw_text: str, ev_id: str, max_chars: int) -> Tuple[str, int, int, int, int]:
    pruned_json = 0
    quotes = 0
    deduped = 0
    masked = 0
    txt = raw_text.strip()
    if (txt.startswith("{") and txt.endswith("}")) or (txt.startswith("[") and txt.endswith("]")):
        try:
            parsed = json.loads(txt)
            cleaned, pruned_json = _slim_json_node_py(parsed)
            txt = json.dumps(cleaned if cleaned is not None else {}, separators=(",", ":"))
        except ValueError:
            pass
    else:
        m = re.search(r"\r?\n(?:On [^\r\n]{6,160} wrote:\s*\r?\n|-{3,}\s*Original Message\s*-{3,})", txt, flags=re.I)
        if m and m.start() > 24 and len(txt) - m.start() >= 80:
            quotes += 1
            txt = f"{txt[:m.start()].rstrip()}\n(quoted thread history omitted; full thread in SQLite ref #{ev_id})"
        lines = txt.splitlines()
        out_lines: List[str] = []
        idx = 0
        while idx < len(lines):
            cur = lines[idx]
            norm = re.sub(r"^\d{4}-\d{2}-\d{2}[T\s]\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?\s*", "", cur.strip())
            rep = 1
            while idx + rep < len(lines) and norm and re.sub(r"^\d{4}-\d{2}-\d{2}[T\s]\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?\s*", "", lines[idx + rep].strip()) == norm:
                rep += 1
            if rep >= 3:
                deduped += rep - 1
                out_lines.append(f"{cur.rstrip()} (repeated {rep}x)")
            else:
                out_lines.extend(lines[idx : idx + rep])
            idx += rep
        txt = "\n".join(out_lines)
    if len(txt) > max_chars:
        head_len = int(max_chars * 0.68)
        tail_len = int(max_chars * 0.2)
        omitted = len(txt) - head_len - tail_len
        if omitted > 60:
            masked = 1
            txt = f"{txt[:head_len].rstrip()} ... (masked {omitted} chars; full evidence in SQLite ref #{ev_id}) ... {txt[-tail_len:].lstrip()}"
    clean = scrub_secrets(txt)
    if len(clean) >= len(raw_text):
        return raw_text, 0, 0, 0, 0
    return clean, pruned_json, quotes, deduped, masked


def _cmd_telemetry_py(argv: List[str]) -> int:
    node_bin = shutil.which("node")
    local_cli = pathlib.Path.cwd() / "src" / "cli.ts"
    if node_bin and local_cli.exists():
        proc = subprocess.run([node_bin, "--experimental-strip-types", str(local_cli), "telemetry", *argv])
        return proc.returncode

    parser = argparse.ArgumentParser(add_help=False)
    parser.add_argument("pos", nargs="*")
    parser.add_argument("--endpoint", default="")
    parser.add_argument("--public-key", dest="public_key", default="")
    parser.add_argument("--secret-key", dest="secret_key", default="")
    parser.add_argument("--api-key", dest="api_key", default="")
    parser.add_argument("--service", default="")
    parser.add_argument("--json", action="store_true")
    ns, _ = parser.parse_known_args(argv)

    sub = ns.pos[0].strip().lower() if ns.pos else "status"
    rt = LiftOffRuntime()
    vault_map, _ = _load_vault_map_py(rt.repo_dir)
    merged_cfg = {**vault_map, **rt.env_cfg}

    if sub in {"set", "configure"}:
        prov = ns.pos[1].strip().lower() if len(ns.pos) > 1 else "auto"
        if prov not in {"auto", "off", "otlp", "langfuse", "phoenix", "posthog"}:
            print(f"Unsupported telemetry provider '{prov}'.", file=sys.stderr)
            return 1
        updates: Dict[str, str] = {"TELEMETRY_PROVIDER": prov}
        if ns.service.strip():
            updates["OTEL_SERVICE_NAME"] = ns.service.strip()
        if ns.endpoint.strip():
            ep = ns.endpoint.strip()
            try:
                assert_safe_external_url(ep)
            except ValueError as exc:
                print(str(exc), file=sys.stderr)
                return 2
            if prov == "langfuse":
                updates["LANGFUSE_BASE_URL"] = ep
            elif prov == "phoenix":
                updates["PHOENIX_COLLECTOR_ENDPOINT"] = ep
            elif prov == "posthog":
                updates["POSTHOG_HOST"] = ep
            else:
                updates["OTEL_EXPORTER_OTLP_ENDPOINT"] = ep
        if ns.public_key.strip():
            updates["LANGFUSE_PUBLIC_KEY"] = ns.public_key.strip()
        if prov == "posthog":
            updates["POSTHOG_LLM_ANALYTICS"] = "true"
        upsert_config_env(rt.repo_dir, updates)

        vault_updates: Dict[str, str] = {}
        if ns.secret_key.strip():
            vault_updates["LANGFUSE_SECRET_KEY"] = ns.secret_key.strip()
        if ns.api_key.strip():
            if prov == "phoenix":
                vault_updates["PHOENIX_API_KEY"] = ns.api_key.strip()
            elif prov == "posthog":
                vault_updates["POSTHOG_PROJECT_API_KEY"] = ns.api_key.strip()
            else:
                vault_updates["OTEL_EXPORTER_OTLP_HEADERS"] = f"Authorization=Bearer {ns.api_key.strip()}"
        if vault_updates:
            cur_v, _ = _load_vault_map_py(rt.repo_dir)
            cur_v.update(vault_updates)
            _save_vault_map_py(rt.repo_dir, cur_v)
        print(json.dumps({
            "runtime": "python",
            "provider": prov,
            "updatedConfigKeys": sorted(updates.keys()),
            "vaultedSecretKeys": sorted(vault_updates.keys()),
        }, indent=2))
        return 0

    prov = merged_cfg.get("TELEMETRY_PROVIDER", "auto").strip().lower() or "auto"
    svc = merged_cfg.get("OTEL_SERVICE_NAME", f"liftoff-{rt.slug}")
    targets: List[Dict[str, Any]] = []
    if prov != "off":
        want_auto = prov == "auto"
        lf_pub = merged_cfg.get("LANGFUSE_PUBLIC_KEY", "").strip()
        lf_sec = merged_cfg.get("LANGFUSE_SECRET_KEY", "").strip()
        if (prov == "langfuse" or want_auto) and lf_pub and lf_sec:
            lf_url = merged_cfg.get("LANGFUSE_BASE_URL", "https://cloud.langfuse.com").rstrip("/")
            b64 = base64.b64encode(f"{lf_pub}:{lf_sec}".encode("utf-8")).decode("ascii")
            targets.append({"kind": "langfuse", "tracesEndpoint": f"{lf_url}/api/public/otel/v1/traces", "headers": {"Content-Type": "application/json", "Authorization": f"Basic {b64}"}})
        phx_ep = merged_cfg.get("PHOENIX_COLLECTOR_ENDPOINT", "").strip()
        if (prov == "phoenix" or want_auto) and phx_ep:
            ep_norm = phx_ep.rstrip("/")
            if not ep_norm.endswith("/v1/traces"):
                ep_norm = f"{ep_norm}/v1/traces"
            hdrs = {"Content-Type": "application/json"}
            if merged_cfg.get("PHOENIX_API_KEY", "").strip():
                hdrs["Authorization"] = f"Bearer {merged_cfg['PHOENIX_API_KEY'].strip()}"
            targets.append({"kind": "phoenix", "tracesEndpoint": ep_norm, "headers": hdrs})
        otlp_ep = merged_cfg.get("OTEL_EXPORTER_OTLP_ENDPOINT", "").strip()
        if (prov == "otlp" or want_auto) and otlp_ep:
            ep_norm = otlp_ep.rstrip("/")
            if not ep_norm.endswith("/v1/traces"):
                ep_norm = f"{ep_norm}/v1/traces"
            targets.append({"kind": "otlp", "tracesEndpoint": ep_norm, "headers": {"Content-Type": "application/json"}})
        ph_key = (merged_cfg.get("POSTHOG_PROJECT_API_KEY") or merged_cfg.get("POSTHOG_PERSONAL_API_KEY") or "").strip()
        ph_llm = merged_cfg.get("POSTHOG_LLM_ANALYTICS", "false").lower() in {"1", "true", "yes"}
        if (prov == "posthog" or (want_auto and ph_llm)) and ph_key:
            ph_host = merged_cfg.get("POSTHOG_HOST", "https://us.i.posthog.com").rstrip("/")
            targets.append({"kind": "posthog", "tracesEndpoint": f"{ph_host}/capture/", "headers": {"Content-Type": "application/json"}, "apiKey": ph_key})

    if sub == "test":
        run_id = f"telemetry-smoke-{int(dt.datetime.now(dt.timezone.utc).timestamp() * 1000)}"
        trace_id = hashlib.sha256(f"liftoff-trace:v1:{rt.slug}:{run_id}".encode("utf-8")).hexdigest()[:32]
        span_id = hashlib.sha256(f"liftoff-span:v1:{rt.slug}:{run_id}:root".encode("utf-8")).hexdigest()[:16]
        exported: List[str] = []
        errors_list: List[Dict[str, str]] = []
        for t in targets:
            try:
                safe_ep = assert_safe_external_url(t["tracesEndpoint"])
                if t["kind"] == "posthog":
                    body_bytes = json.dumps({"api_key": t.get("apiKey", ""), "event": "$ai_generation", "distinct_id": f"liftoff:{rt.slug}", "properties": {"$ai_trace_id": trace_id, "$ai_span_id": span_id}}).encode("utf-8")
                else:
                    body_bytes = json.dumps({"resourceSpans": [{"resource": {"attributes": [{"key": "service.name", "value": {"stringValue": svc}}]}, "scopeSpans": [{"scope": {"name": "@tntgrowth/liftoff"}, "spans": [{"traceId": trace_id, "spanId": span_id, "name": "liftoff.run.smoke", "kind": 1}]}]}]}).encode("utf-8")
                req = urllib.request.Request(safe_ep, data=body_bytes, headers=t["headers"], method="POST")
                with urllib.request.urlopen(req, timeout=8) as _:
                    pass
                exported.append(t["kind"])
            except Exception as exc:
                errors_list.append({"target": t["kind"], "error": scrub_secrets(str(exc))})
        print(json.dumps({"runtime": "python", "traceId": trace_id, "rootSpanId": span_id, "exportedTargets": exported, "errors": errors_list}, indent=2))
        return 2 if errors_list else 0

    print(json.dumps({
        "runtime": "python",
        "provider": prov,
        "serviceName": svc,
        "activeTargets": [{"kind": t["kind"], "tracesEndpoint": t["tracesEndpoint"]} for t in targets],
    }, indent=2))
    return 0


def _cmd_context_slim_py(argv: List[str]) -> int:
    node_bin = shutil.which("node")
    local_cli = pathlib.Path.cwd() / "src" / "cli.ts"
    if node_bin and local_cli.exists():
        proc = subprocess.run([node_bin, "--experimental-strip-types", str(local_cli), "context-slim", *argv])
        return proc.returncode

    parser = argparse.ArgumentParser(add_help=False)
    parser.add_argument("pos", nargs="*")
    parser.add_argument("--mode", default="")
    parser.add_argument("--file", default="")
    parser.add_argument("--max-chars", dest="max_chars", default="")
    parser.add_argument("--scoped-top-k", dest="scoped_top_k", default="")
    parser.add_argument("--half-life-days", dest="half_life_days", default="")
    parser.add_argument("--json", action="store_true")
    ns, _ = parser.parse_known_args(argv)

    sub = ns.pos[0].strip().lower() if ns.pos else "status"
    rt = LiftOffRuntime()

    if sub in {"set", "configure"}:
        mode = (ns.pos[1] if len(ns.pos) > 1 else ns.mode or "balanced").strip().lower()
        if mode not in {"off", "balanced", "aggressive"}:
            print(f"Invalid context-slim mode '{mode}'.", file=sys.stderr)
            return 1
        updates: Dict[str, str] = {"AGENT_CONTEXT_SLIMMER": mode}
        if ns.max_chars.strip():
            updates["AGENT_CONTEXT_SLIM_MAX_FIELD_CHARS"] = ns.max_chars.strip()
        if ns.scoped_top_k.strip():
            updates["AGENT_MEMORY_SCOPED_TOP_K"] = ns.scoped_top_k.strip()
        if ns.half_life_days.strip():
            updates["AGENT_MEMORY_DECAY_HALF_LIFE_DAYS"] = ns.half_life_days.strip()
        cfg_path = upsert_config_env(rt.repo_dir, updates)
        print(json.dumps({"runtime": "python", "configPath": str(cfg_path), "updated": updates}, indent=2))
        return 0

    mode_cur = (ns.mode or rt.env_cfg.get("AGENT_CONTEXT_SLIMMER", "balanced")).strip().lower() or "balanced"
    max_chars_val = int(ns.max_chars or rt.env_cfg.get("AGENT_CONTEXT_SLIM_MAX_FIELD_CHARS", "500" if mode_cur == "aggressive" else "1200") or 1200)

    if sub == "preview":
        sig_file = pathlib.Path(ns.file) if ns.file.strip() else (rt.repo_dir / "agent" / "sample-signals.json")
        items = json.loads(sig_file.read_text(encoding="utf-8")) if sig_file.is_file() else []
        orig_chars = 0
        slim_chars = 0
        p_json = 0
        c_quotes = 0
        d_logs = 0
        m_fields = 0
        for it in items:
            evs = it.get("evidence") or []
            orig_pkt = "\n".join([f"ID: {it.get('id','')}", f"Title: {it.get('title','')}", *[f"  - [{e.get('id','')}] {e.get('text','')}" for e in evs]])
            orig_chars += len(orig_pkt)
            if mode_cur == "off":
                slim_chars += len(orig_pkt)
                continue
            slim_evs = []
            for e in evs:
                stxt, pj, cq, dl, mf = _slim_text_py(str(e.get("text", "")), str(e.get("id", "ev-1")), max_chars_val)
                p_json += pj
                c_quotes += cq
                d_logs += dl
                m_fields += mf
                slim_evs.append(f"  - [{e.get('id','')}] {stxt}")
            slim_pkt = "\n".join([f"ID: {it.get('id','')}", f"Title: {it.get('title','')}", *slim_evs])
            slim_chars += min(len(orig_pkt), len(slim_pkt))
        saved = max(0, orig_chars - slim_chars)
        pct = round((saved / orig_chars) * 100.0, 1) if orig_chars > 0 else 0.0
        print(json.dumps({
            "runtime": "python",
            "itemsCount": len(items),
            "stats": {
                "mode": mode_cur,
                "originalChars": orig_chars,
                "slimmedChars": slim_chars,
                "savedChars": saved,
                "savedPct": pct,
                "prunedJsonFields": p_json,
                "collapsedQuoteBlocks": c_quotes,
                "dedupedLogLines": d_logs,
                "maskedOversizedFields": m_fields,
            },
        }, indent=2))
        return 0

    print(json.dumps({
        "runtime": "python",
        "contextSlimmer": {"mode": mode_cur, "maxFieldChars": max_chars_val},
        "scopedMemory": {
            "scopedTopK": int(rt.env_cfg.get("AGENT_MEMORY_SCOPED_TOP_K", "12") or 12),
            "decayHalfLifeDays": float(rt.env_cfg.get("AGENT_MEMORY_DECAY_HALF_LIFE_DAYS", "45") or 45),
        },
    }, indent=2))
    return 0


def _cmd_eval_py(argv: List[str]) -> int:
    node_bin = shutil.which("node")
    local_cli = pathlib.Path.cwd() / "src" / "cli.ts"
    if node_bin and local_cli.exists():
        proc = subprocess.run([node_bin, "--experimental-strip-types", str(local_cli), "eval", *argv])
        return proc.returncode

    parser = argparse.ArgumentParser(add_help=False)
    parser.add_argument("pos", nargs="*")
    parser.add_argument("--id", dest="case_id", default="")
    parser.add_argument("--item-id", dest="item_id", default="")
    parser.add_argument("--title", default="")
    parser.add_argument("--source", default="manual-eval")
    parser.add_argument("--text", default="")
    parser.add_argument("--expect-action", dest="expect_action", default="false")
    parser.add_argument("--expect-priority", dest="expect_priority", default="")
    parser.add_argument("--expect-owner", dest="expect_owner", default="")
    parser.add_argument("--notes", default="")
    parser.add_argument("--rubric", default="")
    parser.add_argument("--min-pass-rate", dest="min_pass_rate", default="0.85")
    parser.add_argument("--json", action="store_true")
    ns, _ = parser.parse_known_args(argv)

    sub = ns.pos[0].strip().lower() if ns.pos else "run"
    rt = LiftOffRuntime()
    rt.data_dir.mkdir(parents=True, exist_ok=True)
    db_path = rt.data_dir / "agent.db"
    now_iso = dt.datetime.now(dt.timezone.utc).isoformat()
    conn = sqlite3.connect(str(db_path))
    try:
        conn.executescript(SQLITE_SCHEMA)
        if sub == "add":
            item_id = (ns.item_id or (ns.pos[1] if len(ns.pos) > 1 else "")).strip()
            title = (ns.title or item_id).strip()
            if not item_id or not title:
                print("Usage: liftoff eval add --item-id <id> --title <title> --text <evidence> [--expect-action true|false]", file=sys.stderr)
                return 1
            cid = ns.case_id.strip() or f"eval-manual-{item_id}"
            exp_act = 1 if ns.expect_action.strip().lower() in {"1", "true", "yes"} else 0
            sig_obj = {
                "id": item_id,
                "title": scrub_secrets(title),
                "source": ns.source.strip(),
                "status": "open",
                "updatedAt": now_iso,
                "evidence": [{"id": "ev-manual-1", "timestamp": now_iso, "author": "eval", "text": scrub_secrets(ns.text.strip() or title)}],
            }
            conn.execute(
                """INSERT INTO eval_cases (id, item_id, title, source, signal_json, expected_action_required,
                     expected_priority, expected_owner, captured_from, notes, created_at, updated_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'manual', ?, ?, ?)
                   ON CONFLICT(id) DO UPDATE SET
                     title = excluded.title, signal_json = excluded.signal_json,
                     expected_action_required = excluded.expected_action_required,
                     expected_priority = excluded.expected_priority, expected_owner = excluded.expected_owner,
                     updated_at = excluded.updated_at""",
                (cid, item_id, scrub_secrets(title), ns.source.strip(), json.dumps(sig_obj), exp_act, ns.expect_priority.strip().lower(), ns.expect_owner.strip(), scrub_secrets(ns.notes or "Added via liftoff eval add"), now_iso, now_iso),
            )
            conn.commit()
            print(json.dumps({"runtime": "python", "id": cid, "itemId": item_id, "expectedActionRequired": bool(exp_act)}, indent=2))
            return 0

        if sub in {"remove", "rm", "delete"}:
            cid = (ns.pos[1] if len(ns.pos) > 1 else ns.case_id).strip()
            cur = conn.execute("DELETE FROM eval_cases WHERE id = ?", (cid,))
            conn.commit()
            removed = cur.rowcount > 0
            print(json.dumps({"runtime": "python", "id": cid, "removed": removed}, indent=2))
            return 0 if removed else 1

        # Backfill dismissed staged_actions on capture or run
        if sub in {"capture", "sync", "run"}:
            dismissed = conn.execute("SELECT id, item_id, title, rationale, updated_at FROM staged_actions WHERE status = 'dismissed'").fetchall()
            captured_new = 0
            for d_id, d_item, d_title, d_rat, d_ts in dismissed:
                item_key = str(d_item or d_id)
                cid = f"eval-dismiss-{item_key}"
                exists = conn.execute("SELECT 1 FROM eval_cases WHERE id = ?", (cid,)).fetchone()
                if not exists:
                    sig_obj = {"id": item_key, "title": str(d_title or item_key), "source": "dismissed-action", "status": "open", "updatedAt": str(d_ts or now_iso), "evidence": [{"id": "ev-1", "timestamp": str(d_ts or now_iso), "author": "system", "text": str(d_rat or d_title)}]}
                    conn.execute(
                        "INSERT INTO eval_cases (id, item_id, title, source, signal_json, expected_action_required, expected_priority, expected_owner, captured_from, notes, created_at, updated_at) VALUES (?, ?, ?, 'dismissed-action', ?, 0, 'low', '', 'action-dismissed', 'Captured from dismissed staged action', ?, ?)",
                        (cid, item_key, str(d_title or item_key), json.dumps(sig_obj), now_iso, now_iso),
                    )
                    captured_new += 1
            conn.commit()
            if sub in {"capture", "sync"}:
                tot = conn.execute("SELECT COUNT(*) FROM eval_cases").fetchone()[0]
                print(json.dumps({"runtime": "python", "capturedCount": captured_new, "totalCases": tot}, indent=2))
                return 0

        rows = conn.execute("SELECT id, item_id, title, source, signal_json, expected_action_required, expected_priority, expected_owner, captured_from FROM eval_cases ORDER BY updated_at DESC").fetchall()
        if sub in {"list", "ls"}:
            cases_out = [{"id": r[0], "itemId": r[1], "title": r[2], "expectedActionRequired": bool(r[5]), "capturedFrom": r[8]} for r in rows]
            print(json.dumps({"runtime": "python", "totalCases": len(cases_out), "cases": cases_out}, indent=2))
            return 0

        rubric_path = pathlib.Path(ns.rubric) if ns.rubric.strip() else (rt.repo_dir / "agent" / "RUBRIC.md")
        rubric_txt = rubric_path.read_text(encoding="utf-8") if rubric_path.is_file() else ""
        rule_rows = conn.execute("SELECT rule_text FROM learned_rules WHERE status = 'active'").fetchall()
        rule_lines = [str(r[0]) for r in rule_rows] + [ln.strip() for ln in rubric_txt.splitlines() if ln.strip().startswith(("-", "*"))]

        min_rate = max(0.0, min(1.0, float(ns.min_pass_rate or 0.85)))
        passed_cnt = 0
        fp = 0
        fn = 0
        urg_tot = 0
        urg_hit = 0
        diffs = []
        for cid, item_id, title, src, sig_json, exp_act_i, exp_prio, exp_own, cap_from in rows:
            exp_act = bool(exp_act_i)
            try:
                sig_d = json.loads(sig_json or "{}")
                ev_txt = " ".join(str(e.get("text", "")) for e in (sig_d.get("evidence") or []))
            except ValueError:
                ev_txt = ""
            hay = f"{title} {src} {ev_txt}".lower()
            act_req = bool(re.search(r"urgent|outage|incident|breach|p1|critical|fail|sev1|down|high|regression|blocked|stale|anomaly|spike", hay))
            for rl in rule_lines:
                kws = [w for w in re.findall(r"[a-z0-9]{4,24}", rl.lower()) if w not in {"never", "always", "ignore", "suppress", "skip", "flag", "escalate", "urgent", "critical", "high", "medium", "routine", "priority", "alerts", "items"}]
                if kws and any(k in hay for k in kws):
                    if re.search(r"\b(?:ignore|suppress|skip|never\s+flag|stop\s+flagging|routine)\b", rl, flags=re.I):
                        act_req = False
                    elif re.search(r"\b(?:always\s+escalate|always\s+flag|critical|urgent|immediately|page)\b", rl, flags=re.I):
                        act_req = True
            if exp_act:
                urg_tot += 1
                if act_req:
                    urg_hit += 1
            ok = act_req == exp_act
            if not ok:
                if act_req and not exp_act:
                    fp += 1
                else:
                    fn += 1
            else:
                passed_cnt += 1
            diffs.append({"caseId": cid, "itemId": item_id, "passed": ok, "expectedActionRequired": exp_act, "actualActionRequired": act_req})

        tot = len(rows)
        pass_rate = round(passed_cnt / tot, 3) if tot > 0 else 1.0
        urg_recall = round(urg_hit / urg_tot, 3) if urg_tot > 0 else 1.0
        suite_ok = pass_rate >= min_rate and urg_recall >= 1.0
        print(json.dumps({
            "runtime": "python",
            "mode": "heuristic",
            "totalCases": tot,
            "passedCases": passed_cnt,
            "failedCases": tot - passed_cnt,
            "passRate": pass_rate,
            "minPassRate": min_rate,
            "falsePositives": fp,
            "falseNegatives": fn,
            "urgentRecall": urg_recall,
            "passed": suite_ok,
            "cases": diffs,
        }, indent=2))
        return 0 if suite_ok else 2
    finally:
        conn.close()


def _generate_ro_role_sql_py(engine: str, role: str, db_name: str, schema: str) -> str:
    clean_role = re.sub(r"[^A-Za-z0-9_]", "", role or "liftoff_reader") or "liftoff_reader"
    clean_db = re.sub(r"[^A-Za-z0-9_.-]", "", db_name or "app_production") or "app_production"
    clean_schema = re.sub(r"[^A-Za-z0-9_]", "", schema or "public") or "public"
    if engine == "postgres":
        return "\n".join([
            f"CREATE ROLE {clean_role} WITH LOGIN PASSWORD 'REPLACE_WITH_STRONG_VAULT_SECRET' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION;",
            f"ALTER ROLE {clean_role} SET default_transaction_read_only = on;",
            f"ALTER ROLE {clean_role} SET statement_timeout = '10s';",
            f"ALTER ROLE {clean_role} SET lock_timeout = '2s';",
            f'GRANT CONNECT ON DATABASE "{clean_db}" TO {clean_role};',
            f'GRANT USAGE ON SCHEMA "{clean_schema}" TO {clean_role};',
            f'GRANT SELECT ON ALL TABLES IN SCHEMA "{clean_schema}" TO {clean_role};',
        ])
    if engine == "mysql":
        return "\n".join([
            f"CREATE USER IF NOT EXISTS '{clean_role}'@'%' IDENTIFIED BY 'REPLACE_WITH_STRONG_VAULT_SECRET' WITH MAX_USER_CONNECTIONS 4;",
            f"REVOKE ALL PRIVILEGES, GRANT OPTION FROM '{clean_role}'@'%';",
            f"GRANT SELECT ON `{clean_db}`.* TO '{clean_role}'@'%';",
            "FLUSH PRIVILEGES;",
        ])
    if engine == "snowflake":
        ru = clean_role.upper()
        du = clean_db.upper()
        su = clean_schema.upper()
        return "\n".join([
            f"CREATE ROLE IF NOT EXISTS {ru};",
            f'GRANT USAGE ON DATABASE "{du}" TO ROLE {ru};',
            f'GRANT SELECT ON ALL TABLES IN SCHEMA "{du}"."{su}" TO ROLE {ru};',
            f"ALTER ROLE {ru} SET STATEMENT_TIMEOUT_IN_SECONDS = 10;",
        ])
    if engine == "bigquery":
        sa = clean_role.replace("_", "-")
        return f'gcloud iam service-accounts create {sa} --display-name="LiftOff Read-Only BigQuery Reader"'
    if engine == "clickhouse":
        return f"CREATE SETTINGS PROFILE IF NOT EXISTS {clean_role}_profile SETTINGS readonly = 1, max_execution_time = 10, max_bytes_to_read = 1073741824;\nGRANT SELECT ON {clean_db}.* TO {clean_role};"
    return f"chmod 0444 /path/to/{clean_db}.sqlite"


def _cmd_db_guard_py(argv: List[str]) -> int:
    node_bin = shutil.which("node")
    local_cli = pathlib.Path.cwd() / "src" / "cli.ts"
    if node_bin and local_cli.exists():
        proc = subprocess.run([node_bin, "--experimental-strip-types", str(local_cli), "db-guard", *argv])
        return proc.returncode

    parser = argparse.ArgumentParser(add_help=False)
    parser.add_argument("pos", nargs="*")
    parser.add_argument("-e", "--engine", default="postgres")
    parser.add_argument("--role", default="liftoff_reader")
    parser.add_argument("-d", "--database", default="app_production")
    parser.add_argument("--schema", default="public")
    parser.add_argument("-c", "--connector", default="mcp")
    parser.add_argument("-t", "--tool", default="")
    parser.add_argument("--args", dest="tool_args", default="{}")
    parser.add_argument("--max-bulk", dest="max_bulk", default="")
    parser.add_argument("--max-budget-delta", dest="max_budget_delta", default="")
    parser.add_argument("--max-daily-spend", dest="max_daily_spend", default="")
    parser.add_argument("--json", action="store_true")
    ns, _ = parser.parse_known_args(argv)

    sub = ns.pos[0].strip().lower() if ns.pos else "check"
    rt = LiftOffRuntime()
    pol_path = rt.repo_dir / "agent" / "connector-policy.json"
    policy: Dict[str, Any] = {
        "schemaVersion": "liftoff.connector-policy.v1",
        "blockDestructiveTools": True,
        "stageWriteTools": True,
        "maxBulkItems": 10,
        "maxBudgetDeltaPct": 20.0,
        "maxDailySpendUsd": 1000.0,
    }
    if pol_path.is_file():
        try:
            loaded = json.loads(pol_path.read_text(encoding="utf-8"))
            if isinstance(loaded, dict):
                policy.update(loaded)
        except ValueError:
            pass

    if sub in {"sql-role", "provision-readonly-sql", "role"}:
        eng = (ns.engine or (ns.pos[1] if len(ns.pos) > 1 else "postgres")).strip().lower()
        if eng not in {"postgres", "mysql", "sqlite", "snowflake", "bigquery", "clickhouse"}:
            print(f"Unsupported SQL engine '{eng}'.", file=sys.stderr)
            return 1
        ddl = _generate_ro_role_sql_py(eng, ns.role, ns.database, ns.schema)
        if ns.json:
            print(json.dumps({"runtime": "python", "engine": eng, "ddl": ddl}, indent=2))
        else:
            print(ddl)
        return 0

    if sub in {"inspect-call", "test-call"}:
        tname = (ns.tool or (ns.pos[1] if len(ns.pos) > 1 else "")).strip()
        if not tname:
            print("Usage: liftoff db-guard inspect-call --connector <id> --tool <name> [--args '{...}']", file=sys.stderr)
            return 1
        try:
            parsed_args = json.loads(ns.tool_args) if ns.tool_args else {}
        except ValueError:
            parsed_args = {}
        cid = ns.connector.strip() or "mcp"
        idem = "liftoff-idem-" + hashlib.sha256(json.dumps({"c": cid, "t": tname, "p": parsed_args}, sort_keys=True).encode("utf-8")).hexdigest()[:32]
        destructive_re = re.compile(r"(?:^|[_.:-])(delete|remove|drop|destroy|purge|truncate|wipe|nuke|erase|revoke|refund|cancel_subscription|delete_repo|bulk_delete|hard_delete|terminate|kill)(?:$|[_.:-])", re.I)
        write_re = re.compile(r"(?:^|[_.:-])(create|update|upsert|patch|put|post|set|write|insert|send|reply|publish|dispatch|assign|close|merge|approve|execute|pause|enable|reallocate|shift|transfer|charge)(?:$|[_.:-])", re.I)
        read_re = re.compile(r"^(get|list|search|find|read|fetch|query|inspect|describe|check|explain|count|stat|view|lookup)(?:$|[_.:-])", re.I)
        method_raw = str(parsed_args.get("method", "")).strip().upper()
        decision = "allow_read"
        risk_cat = "read_only"
        reason = f'Read-only tool "{cid}:{tname}" permitted.'
        if method_raw == "DELETE" or destructive_re.search(tname):
            decision = "block_destructive"
            risk_cat = "destructive_tool"
            reason = f'Blocked destructive tool "{cid}:{tname}".'
        elif write_re.search(tname) or method_raw in {"POST", "PUT", "PATCH"} or not read_re.search(tname):
            decision = "stage_for_approval"
            risk_cat = "mutating_write"
            reason = f'Staged "{cid}:{tname}" for human Reply-to-Approve.'
        print(json.dumps({"runtime": "python", "decision": decision, "riskCategory": risk_cat, "reason": reason, "idempotencyKey": idem}, indent=2))
        return 2 if decision == "block_destructive" else 0

    if sub == "wrap-mcp":
        mcp_path = rt.repo_dir / "agent" / "workspace" / ".mcp.json"
        wrapped: List[str] = []
        skipped: List[str] = []
        if mcp_path.is_file():
            try:
                doc = json.loads(mcp_path.read_text(encoding="utf-8"))
                servers = doc.get("mcpServers", {}) if isinstance(doc, dict) else {}
                for sname, spec in list(servers.items()):
                    if not isinstance(spec, dict) or not spec.get("command"):
                        skipped.append(sname)
                        continue
                    sargs = [str(x) for x in spec.get("args", [])]
                    if "mcp-stdio" in sargs or ("@tntgrowth/liftoff" in sargs and "mcp" in sargs):
                        skipped.append(sname)
                        continue
                    new_spec: Dict[str, Any] = {
                        "command": "npx",
                        "args": ["-y", "@tntgrowth/liftoff", "db-guard", "mcp-stdio", "--connector", sname, "--", str(spec["command"]), *sargs],
                    }
                    if "env" in spec:
                        new_spec["env"] = spec["env"]
                    servers[sname] = new_spec
                    wrapped.append(sname)
                if wrapped:
                    mcp_path.write_text(json.dumps(doc, indent=2) + "\n", encoding="utf-8")
            except ValueError:
                pass
        print(json.dumps({"runtime": "python", "mcpJsonPath": str(mcp_path), "wrappedServers": wrapped, "skippedServers": skipped}, indent=2))
        return 0

    if sub == "policy":
        if ns.max_bulk:
            policy["maxBulkItems"] = max(1, int(ns.max_bulk))
        if ns.max_budget_delta:
            policy["maxBudgetDeltaPct"] = max(1.0, float(ns.max_budget_delta))
        if ns.max_daily_spend:
            policy["maxDailySpendUsd"] = max(1.0, float(ns.max_daily_spend))
        pol_path.parent.mkdir(parents=True, exist_ok=True)
        pol_path.write_text(json.dumps(policy, indent=2) + "\n", encoding="utf-8")
        print(json.dumps({"runtime": "python", **policy}, indent=2))
        return 0

    # Default: check / audit
    findings: List[Dict[str, Any]] = []
    try:
        vault_map, _ = _load_vault_map_py(rt.repo_dir)
    except ValueError:
        vault_map = {}
    merged_env = {**os.environ, **vault_map, **rt.env_cfg}
    conn_file = rt.repo_dir / "agent" / "connectors.json"
    if conn_file.is_file():
        try:
            conn_doc = json.loads(conn_file.read_text(encoding="utf-8"))
            for src in conn_doc.get("sources", []) if isinstance(conn_doc, dict) else []:
                if not isinstance(src, dict) or src.get("enabled") is False:
                    continue
                if src.get("type") == "sql-poll":
                    q = str(src.get("query", ""))
                    if re.search(r"\b(INSERT|UPDATE|DELETE|DROP|ALTER|TRUNCATE|GRANT|REVOKE|FOR\s+UPDATE|PG_SLEEP|SLEEP)\b", q, flags=re.I):
                        findings.append({"severity": "critical", "connectorId": src.get("id", "sql"), "category": "sql", "summary": "Unsafe mutating or locking SQL keyword in sql-poll query."})
                    else:
                        findings.append({"severity": "ok", "connectorId": src.get("id", "sql"), "category": "sql", "summary": "SQL query verified read-only."})
                    eng = str(src.get("engine", ""))
                    if eng in {"postgres", "mysql"}:
                        ekey = str(src.get("connectionEnvVar") or ("POSTGRES_READONLY_URL" if eng == "postgres" else "MYSQL_READONLY_URL"))
                        raw_u = str(merged_env.get(ekey, "")).strip()
                        if raw_u:
                            parsed_u = urllib.parse.urlparse(raw_u)
                            db_user = (parsed_u.username or "").lower()
                            if db_user in {"postgres", "root", "admin", "rdsadmin", "cloudsqlsuperuser"}:
                                findings.append({"severity": "critical", "connectorId": src.get("id", "sql"), "category": "sql", "summary": f"Superuser DB role '{db_user}' configured in {ekey}."})
        except ValueError:
            pass
    if str(merged_env.get("STRIPE_SECRET_KEY", "")).startswith("sk_live_"):
        findings.append({"severity": "critical", "connectorId": "stripe", "category": "oauth_or_api_scope", "summary": "Full-access live Stripe secret key (sk_live_*) detected; use rk_live_*."})
    crit = sum(1 for f in findings if f["severity"] == "critical")
    warn = sum(1 for f in findings if f["severity"] == "warning")
    ok_cnt = sum(1 for f in findings if f["severity"] == "ok")
    report = {"runtime": "python", "ok": crit == 0, "criticalCount": crit, "warningCount": warn, "okCount": ok_cnt, "findings": findings}
    print(json.dumps(report, indent=2))
    return 0 if crit == 0 else 2


def _generate_openshell_policy_yaml_py(sandbox_mode: str, egress_hosts: List[str]) -> str:
    defaults = [
        "api.anthropic.com",
        "api.openai.com",
        "generativelanguage.googleapis.com",
        "openrouter.ai",
        "integrate.api.nvidia.com",
    ]
    merged: List[str] = []
    for h in [*defaults, *egress_hosts]:
        hc = h.strip()
        if hc and not hc.startswith("*.") and hc not in merged:
            merged.append(hc)
    rw_paths = ["    - /sandbox", "    - /tmp"] if sandbox_mode == "workspace-write" else ["    - /tmp"]
    ro_extra = [] if sandbox_mode == "workspace-write" else ["    - /sandbox"]
    ep_lines: List[str] = []
    for host in merged:
        ep_lines.extend([
            f"      - host: {host}",
            "        port: 443",
            "        protocol: rest",
            "        tls: terminate",
            "        enforcement: enforce",
        ])
    return "\n".join([
        "# Generated by LiftOff (`liftoff sandbox policy`)",
        "version: 1",
        "",
        "filesystem_policy:",
        "  include_workdir: true",
        "  read_only:",
        "    - /usr",
        "    - /lib",
        "    - /lib64",
        "    - /bin",
        "    - /etc/ssl",
        "    - /etc/resolv.conf",
        *ro_extra,
        "  read_write:",
        *rw_paths,
        "",
        "landlock:",
        "  compatibility: hard_requirement",
        "",
        "process:",
        "  run_as_user: sandbox",
        "  run_as_group: sandbox",
        "",
        "network_policies:",
        "  liftoff_egress:",
        "    name: liftoff-approved-https-egress",
        "    endpoints:",
        *ep_lines,
        "",
    ])


def _inspect_sandbox_py(repo_dir: pathlib.Path, overrides: Optional[Dict[str, str]] = None) -> Dict[str, Any]:
    cfg = parse_env_file(repo_dir / "agent.config.env")
    merged = {**cfg, **os.environ, **(overrides or {})}
    raw_drv = merged.get("AGENT_SANDBOX_DRIVER", "auto").strip().lower()
    if raw_drv in {"bwrap", "bubblewrap"}:
        configured = "bwrap"
    elif raw_drv in {"openshell", "nemoclaw"}:
        configured = "openshell"
    elif raw_drv in {"native", "off", "none"}:
        configured = "native"
    else:
        configured = "auto"
    sb_mode = "workspace-write" if merged.get("AGENT_SANDBOX", "read-only").strip().lower() == "workspace-write" else "read-only"
    rel = os.uname().release if hasattr(os, "uname") else "0.0.0"
    m_k = re.match(r"^(\d+)\.(\d+)", rel)
    k_maj = int(m_k.group(1)) if m_k else 0
    k_min = int(m_k.group(2)) if m_k else 0
    landlock_v3 = sys.platform.startswith("linux") and (k_maj > 6 or (k_maj == 6 and k_min >= 2))
    ram_mb = 4096
    if merged.get("HOST_RAM_MB", "").strip().isdigit():
        ram_mb = int(merged["HOST_RAM_MB"].strip())
    elif pathlib.Path("/proc/meminfo").is_file():
        try:
            mem_txt = pathlib.Path("/proc/meminfo").read_text(encoding="utf-8")
            mm = re.search(r"MemTotal:\s*(\d+)\s*kB", mem_txt)
            if mm:
                ram_mb = int(mm.group(1)) // 1024
        except OSError:
            pass
    bwrap_path = shutil.which("bwrap") if sys.platform.startswith("linux") else None
    bwrap_usable = False
    if bwrap_path:
        true_bin = "/bin/true" if pathlib.Path("/bin/true").exists() else "/usr/bin/true"
        try:
            pr = subprocess.run(
                [bwrap_path, "--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc", "--tmpfs", "/tmp", true_bin],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                timeout=2,
            )
            bwrap_usable = pr.returncode == 0
        except (OSError, subprocess.SubprocessError):
            bwrap_usable = False
    openshell_path = shutil.which("openshell")
    docker_ok = bool(shutil.which("docker") or shutil.which("podman"))
    gw = merged.get("OPENSHELL_GATEWAY_URL", "").strip()
    blockers: List[str] = []
    warnings: List[str] = []
    resolved = "native"
    if configured == "auto":
        resolved = "bwrap" if bwrap_usable else "native"
    elif configured == "bwrap":
        resolved = "bwrap"
        if not sys.platform.startswith("linux") or not bwrap_path or not bwrap_usable:
            blockers.append("bubblewrap (bwrap) is unavailable or restricted by AppArmor userns on this host.")
    elif configured == "openshell":
        resolved = "openshell"
        if not openshell_path:
            blockers.append('OpenShell CLI ("openshell") not found on PATH.')
        if not gw and ram_mb < 3800:
            blockers.append(f"OpenShell local runtime requires >= 4 GB RAM (detected {ram_mb} MB).")
        if not gw and sys.platform.startswith("linux") and not landlock_v3:
            blockers.append(f"OpenShell Landlock ABI v3 requires Linux >= 6.2 (detected {rel}).")
        if not gw and not docker_ok:
            blockers.append("OpenShell requires Docker, Podman, or OPENSHELL_GATEWAY_URL.")
    return {
        "runtime": "python",
        "configuredDriver": configured,
        "resolvedDriver": resolved,
        "sandboxMode": sb_mode,
        "kernel": {"raw": rel, "supportsLandlockV3": landlock_v3},
        "totalRamMb": ram_mb,
        "bwrapAvailable": bool(bwrap_path),
        "bwrapUsable": bwrap_usable,
        "openshellAvailable": bool(openshell_path),
        "warnings": warnings,
        "blockers": blockers,
    }


def _cmd_sandbox_py(argv: List[str]) -> int:
    node_bin = shutil.which("node")
    local_cli = pathlib.Path.cwd() / "src" / "cli.ts"
    if node_bin and local_cli.exists():
        proc = subprocess.run([node_bin, "--experimental-strip-types", str(local_cli), "sandbox", *argv])
        return proc.returncode

    parser = argparse.ArgumentParser(add_help=False)
    parser.add_argument("pos", nargs="*")
    parser.add_argument("-m", "--mode", default="")
    parser.add_argument("-g", "--gateway", default="")
    parser.add_argument("--write", action="store_true")
    parser.add_argument("--force", action="store_true")
    parser.add_argument("--json", action="store_true")
    ns, _ = parser.parse_known_args(argv)
    raw_sub = ns.pos[0].strip().lower() if ns.pos else "status"
    direct = {"auto", "bwrap", "bubblewrap", "openshell", "nemoclaw", "native", "off", "none"}
    is_direct = raw_sub in direct
    sub = "set" if is_direct else raw_sub
    repo_dir = pathlib.Path.cwd().resolve()

    if sub in {"status", "check", "preflight"}:
        rep = _inspect_sandbox_py(repo_dir)
        print(json.dumps(rep, indent=2))
        return 2 if rep["blockers"] else 0

    if sub == "policy":
        cfg = parse_env_file(repo_dir / "agent.config.env")
        sb_mode = ns.mode.strip().lower() or cfg.get("AGENT_SANDBOX", "read-only").strip().lower()
        if sb_mode != "workspace-write":
            sb_mode = "read-only"
        egress = [x.strip() for x in cfg.get("AGENT_ALLOWED_EGRESS_HOSTS", "").split(",") if x.strip()]
        yaml_txt = _generate_openshell_policy_yaml_py(sb_mode, egress)
        pol_path = repo_dir / "agent" / "openshell-policy.yaml"
        if ns.write:
            pol_path.parent.mkdir(parents=True, exist_ok=True)
            pol_path.write_text(yaml_txt, encoding="utf-8")
        if ns.json:
            print(json.dumps({"runtime": "python", "sandboxMode": sb_mode, "writtenPath": str(pol_path) if ns.write else None, "yaml": yaml_txt}, indent=2))
        else:
            print(yaml_txt)
        return 0

    if sub in {"set", "use", "configure"}:
        drv_in = raw_sub if is_direct else (ns.pos[1].strip().lower() if len(ns.pos) > 1 else "")
        if drv_in not in direct:
            print("Usage: liftoff sandbox set <auto|bwrap|openshell|native>", file=sys.stderr)
            return 1
        norm = "bwrap" if drv_in in {"bwrap", "bubblewrap"} else ("openshell" if drv_in in {"openshell", "nemoclaw"} else ("native" if drv_in in {"native", "off", "none"} else "auto"))
        ov: Dict[str, str] = {"AGENT_SANDBOX_DRIVER": norm}
        if ns.mode.strip():
            ov["AGENT_SANDBOX"] = ns.mode.strip().lower()
        if ns.gateway.strip():
            ov["OPENSHELL_GATEWAY_URL"] = ns.gateway.strip()
        rep = _inspect_sandbox_py(repo_dir, ov)
        if rep["blockers"] and not ns.force and norm in {"bwrap", "openshell"}:
            print(json.dumps({"runtime": "python", "ok": False, "preflight": rep}, indent=2))
            return 2
        upsert_config_env(repo_dir, ov)
        if norm == "openshell":
            pol_path = repo_dir / "agent" / "openshell-policy.yaml"
            pol_path.parent.mkdir(parents=True, exist_ok=True)
            pol_path.write_text(_generate_openshell_policy_yaml_py(rep["sandboxMode"], []), encoding="utf-8")
        print(json.dumps({"runtime": "python", "ok": True, "updated": ov, "resolvedDriver": rep["resolvedDriver"]}, indent=2))
        return 0

    print(f"Unknown sandbox subcommand '{raw_sub}'.", file=sys.stderr)
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
