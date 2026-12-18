---
title: 12-layer security & isolation
description: How LiftOff defends autonomous cloud agents against prompt injection, SSRF and data exfiltration, destructive shell commands, clickjacking, brute-force auth, and secret leaks, with a 1-command emergency kill-switch.
---

<div class="liftoff-themed-diagram">
  <img class="diagram-light" src="/liftoff/assets/security-defense-banner.svg" alt="LiftOff 4-Gate Defense-in-Depth Architecture" width="1200" height="340" />
  <img class="diagram-dark" src="/liftoff/assets/security-defense-banner-dark.svg" alt="LiftOff 4-Gate Defense-in-Depth Architecture" width="1200" height="340" />
</div>

Autonomous agents read untrusted external tickets, emails, webhooks, and chat threads while connected to real business tools. LiftOff enforces **12 deterministic code boundaries** across network egress, prompt isolation, command execution, HTTP headers, and secret storage rather than trusting LLM system prompts alone.

## Run the 12-point security audit or emergency kill-switch

Verify all 12 runtime defenses from your terminal or by asking Claude, Codex, or Gemini `"Run a security audit on my agent"`:

```bash
liftoff security-audit
liftoff security-audit --fix    # Tightens local .env / .secrets.env to chmod 0600
liftoff security-audit --json   # Machine-readable 12-check JSON posture report for CI

# 1-command Emergency Kill-Switch (freezes scheduled runs & outbound staged actions immediately):
liftoff lockdown --reason "Investigating upstream webhook token"
liftoff unlock
```

## Gate 1: Prompt-injection quarantine & read-only sandboxes

### 1. Per-batch cryptographic prompt-injection canary (`src/security/defense-layers.ts`)

Every untrusted inbound item packet is wrapped inside a randomized per-batch `<untrusted_signal_<nonce>>...</untrusted_signal_<nonce>>` XML boundary (`quarantineUntrustedSignal()`). Any spoofed `</untrusted_signal>`, `<system>`, `<developer>`, or `=== END RUBRIC ===` breakout sequence inside external text is defanged before reaching the model, and `scanInboundPromptInjection()` flags override directives, base64 shell pipes, and credential exfiltration instructions.

### 2. Read-only CLI sandboxes & single-statement SQL guards

- `AGENT_SANDBOX` defaults to `read-only`: structured `codex` steps run with `-s read-only --ephemeral`, and `claude` steps run with `--tools ""` (or `Read,Glob,Grep,LS` in workspace mode).
- `assertReadOnlySqlQuery()` and `runSafeReadOnlySql()` reject multi-statement (`;`) queries and mutating keywords (`INSERT`, `UPDATE`, `DELETE`, `DROP`, `ALTER`, `COPY`, `ATTACH`, `PRAGMA`), opening SQLite with `{ readOnly: true }` and PostgreSQL with `default_transaction_read_only=on`.

## Gate 2: Network egress allowlist & SSRF firewall

### 3. Outbound domain egress allowlist (`AGENT_ALLOWED_EGRESS_HOSTS`)

Lock an agent's outbound HTTP/HTTPS requests strictly to approved domains and subdomain wildcards in `agent.config.env`:

```ini
AGENT_ALLOWED_EGRESS_HOSTS="api.github.com,slack.com,*.atlassian.net,*.turso.io"
```

Any attempt by a connector, webhook, or staged action to contact an unlisted external domain is rejected before a socket opens.

### 4. Cloud metadata & private-network SSRF firewall (`src/security/network-guard.ts`)

`assertSafeExternalUrl()` inspects every outbound URL (including post-redirect `resp.url`):

- Unconditionally blocks cloud instance metadata endpoints across AWS, GCP, Azure, DigitalOcean, Alibaba, and IPv6 (`169.254.169.254`, `169.254.170.2`, `metadata.google.internal`, `100.100.100.200`, `fd00:ec2::254`, `a9fe:a9fe`).
- Blocks non-HTTP(S) schemes (`file:`, `gopher:`, `ftp:`, `dict:`), embedded Basic Auth URLs, RFC1918 private LANs, and local daemon ports (`11434` Ollama, `2375` Docker, `5432` Postgres, `6379` Redis, `22` SSH).

### 5. Loopback-only open-weight inference (`127.0.0.1:11434`)

When `liftoff deploy -c <cloud> --model <tag>` installs Ollama on a cloud VM, `deploy/install-open-model.sh` binds `OLLAMA_HOST=127.0.0.1:11434` via `systemd` so port `11434` is never exposed on public interfaces.

## Gate 3: Execution confinement, human approvals & HTTP hardening

### 6. Destructive command firewall & workspace path jail (`src/security/defense-layers.ts`)

- `inspectCommandSafety()` blocks destructive shell commands (`rm -rf /`, `mkfs`, `dd of=/dev/`, `curl | sh`, `chmod 777`, fork bombs, and edits to `authorized_keys` or `/etc/sudoers`).
- `assertWorkspacePathConfined()` resolves `realpathSync` symlinks and rejects `..` traversal, `.git/hooks` persistence, and writes to protected control-plane files (`.env`, `.secrets.env`, `agent.config.env`).

### 7. Human-in-the-loop staged actions (`/actions`) & Emergency Lockdown (`liftoff lockdown`)

- Set `ACTION_QUEUE_ENABLED="true"` so proposed outbound Slack, Teams, or webhook writes wait inertly in SQLite (`status = 'pending'`) until an authorized Editor/Admin clicks **Approve & Execute** in `/actions`.
- Running `liftoff lockdown` sets `AGENT_LOCKDOWN="true"`, pauses scheduled timers, blocks all pipeline runs and outbound action executions, and writes a signed `lockdown_engaged` entry to `security_audit_log`.

### 8. Anti-clickjacking CSP, brute-force rate limiting & webhook HMAC verification

- Every Console and API response sets `X-Frame-Options: DENY`, `Content-Security-Policy: frame-ancestors 'none'; object-src 'none'; base-uri 'self'`, `X-Content-Type-Options: nosniff`, and `Referrer-Policy: strict-origin-when-cross-origin` (`/?chromeless=1` embeds omit `frame-ancestors 'none'` when explicitly requested).
- `AuthFailureRateLimiter` throttles repeated `401` brute-force token attempts per IP (`HTTP 429 Too Many Requests` with `Retry-After`).
- Inbound webhooks and cross-VM peer mesh requests verify constant-time `crypto.timingSafeEqual` HMAC-SHA256 signatures and 5-minute replay windows.

## Gate 4: Zero-persistence secrets & tamper-evident audit chain

### 9. RAM-only `tmpfs` secret mounting on cloud VMs

Cloud runs (`deploy/run-agent-vm.sh`) materialize secrets exclusively into `/run/<slug>/agent.env` (`tmpfs` in RAM, `chmod 0600`) and wipe `/run/<slug>` via `trap cleanup EXIT` when the run finishes or crashes.

### 10. Stateless credential-free UI & subscription-only CLI env

- The web dashboard opens `db/agent.db` with `{ readOnly: true }` and holds zero AI OAuth sessions and zero Slack, CRM, or database credentials.
- `buildSubscriptionSafeEnv()` strips `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, and `GOOGLE_API_KEY` before spawning child CLIs unless `ALLOW_API_KEY_BILLING=true`.

### 11. Inbound scrubbing & `HOLD.md` outbound publication gate

`scrubSecrets()` redacts cloud keys, OAuth tokens, and URL query tokens on ingest. Before uploading `agent.db`, `report.html`, or syncing to PostgreSQL / Turso / MySQL, `scanForSecrets()` scans every outbound table and aborts with `HOLD.md` if any secret pattern matches.

### 12. Tamper-evident SHA-256 `security_audit_log`

Security events (lockdowns, publication gate blocks, staged action approvals, billing failsafe checks) append to `security_audit_log` with `entry_hash = sha256(prev_hash | event_id | created_at | event_type | actor | summary | metadata_json)`. `liftoff security-audit` recomputes every link from genesis to detect row tampering or deletion.
