---
title: Security & secret isolation
description: How LiftOff isolates API tokens in RAM-only tmpfs, blocks SSRF and 169.254.169.254 cloud metadata requests, sandboxes untrusted prompts, scans outbound SQLite snapshots, and maintains a SHA-256 hash-chained audit log.
---

Autonomous agents read untrusted external tickets, emails, webhooks, and Slack threads while holding credentials to internal systems. LiftOff enforces runtime boundaries in code rather than relying on system prompts alone.

## Run an automated security check

Verify all 8 runtime controls from your terminal or by asking Claude, Codex, or Gemini `"Run a security audit on my agent"`:

```bash
liftoff security-audit
liftoff security-audit --fix    # Tightens local .env / .secrets.env to chmod 0600
liftoff security-audit --json   # Machine-readable posture output for CI
```

## Secret handling & credential boundaries

### 1. RAM-only `tmpfs` secret mounting on cloud VMs

During scheduled cloud runs (`deploy/run-agent-vm.sh`), secrets stored in Google Cloud Secret Manager (or `/etc/<slug>/secrets.env`) are materialized exclusively into `/run/<slug>/agent.env` (`tmpfs` backed by RAM, `chmod 0600`, owned by non-root user `agent`). An unconditional `trap cleanup EXIT` wipes `/run/<slug>` the moment the run exits, crashes, or times out. Plaintext connector secrets are never written to persistent boot disks, Git checkouts, or Docker image layers.

### 2. Stateless UI with zero LLM or connector credentials

The optional web dashboard (`src/server/`) reads `db/agent.db` from object storage in read-only mode (`new DatabaseSync(path, { readOnly: true })`) and writes human notes as append-only JSON objects. The UI container holds zero AI OAuth tokens and zero Slack, HubSpot, Jira, or database credentials.

### 3. Subscription-only child environment (`buildSubscriptionSafeEnv`)

Before spawning `claude`, `codex`, or `gemini`, `src/cli-runner/executor.ts` strips `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, `GOOGLE_API_KEY`, and `GOOGLE_GENAI_USE_VERTEXAI` unless `ALLOW_API_KEY_BILLING=true`. Even if an API key exists in a developer's shell, autonomous runs cannot bill per-token API keys by accident.

### 4. Inbound & outbound secret redaction + `HOLD.md` kill-switch

- **Inbound scrubbing (`src/agent/collector.ts` & `src/security/redact.ts`):** Every external signal has registered env secret values, URL query tokens (`?token=`, `?api_key=`, `?sig=`), Basic Auth URLs, PEM private keys, AWS `AKIA`/`ASIA` keys, Azure `AccountKey` strings, GCP `AIza`/`ya29.` tokens, Anthropic/OpenAI `sk-` keys, GitHub PATs, Slack `xox*` tokens, DigitalOcean `dop_v1_` tokens, HubSpot PATs, and Bearer headers redacted before reaching SQLite.
- **Outbound publication gate (`publishDatabaseToStorage`):** Before uploading `db/agent.db` or `report.html` to cloud storage, `db.scanForSecrets()` scans every table (`runs`, `items`, `annotations`, `step_cache`, `kv_state`, `memory_entries`, `learned_rules`, `staged_actions`, `security_audit_log`). If a single unredacted credential pattern appears anywhere, LiftOff aborts the upload, logs `publication_gate_blocked`, and writes `HOLD.md`.

## Network, prompt-injection & execution isolation

### 5. SSRF & cloud metadata firewall (`src/security/network-guard.ts`)

`assertSafeExternalUrl()` inspects every outbound URL across `http-json` connectors, outbound webhooks, staged actions, and Artifact URL replication (including post-redirect `resp.url`):

- Blocks cloud instance metadata services across AWS, GCP, Azure, DigitalOcean, Alibaba, and IPv6 (`169.254.169.254`, `169.254.170.2`, `metadata.google.internal`, `100.100.100.200`, `fd00:ec2::254`, and IPv4-mapped IPv6 `a9fe:a9fe`).
- Blocks non-HTTP(S) protocols (`file:`, `gopher:`, `ftp:`, `dict:`) and embedded Basic Auth credentials.
- Blocks RFC1918 private LAN ranges (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`) and local daemon control-plane ports (`11434` Ollama, `2375` Docker, `5432` Postgres, `6379` Redis, `22` SSH) unless `ALLOW_PRIVATE_NETWORK_SOURCES=true` is explicitly configured.

### 6. Read-only prompt-injection sandboxing & SQL guards

- `AGENT_SANDBOX` defaults to `read-only`: structured `codex` steps run with `-s read-only --ephemeral`, and `claude` steps run with `--tools ""` (or `Read,Glob,Grep,LS` in workspace mode).
- `assertReadOnlySqlQuery()` and `runSafeReadOnlySql()` reject multi-statement (`;`) queries and mutating/administrative SQL keywords (`INSERT`, `UPDATE`, `DELETE`, `DROP`, `ALTER`, `COPY`, `ATTACH`, `PRAGMA`), opening SQLite connections with `{ readOnly: true }` and Postgres sessions with `default_transaction_read_only=on`.

### 7. Loopback-only open-weight inference (`127.0.0.1:11434`)

When `liftoff deploy -c <cloud> --model <tag>` installs Ollama on a cloud VM, `deploy/install-open-model.sh` writes a `systemd` override binding `OLLAMA_HOST=127.0.0.1:11434` so port `11434` is never exposed on `0.0.0.0`.

### 8. Tamper-evident SHA-256 `security_audit_log` & human action queue

- **Cryptographic hash chain (`src/storage/db.ts`):** Security-sensitive events (publication gate blocks, staged action approvals/dismissals, billing failsafe blocks/approvals) append to `security_audit_log` with `entry_hash = sha256(prev_hash | event_id | created_at | event_type | actor | summary | metadata_json)`. `liftoff security-audit` recomputes every link from genesis to detect row tampering or deletion.
- **Human-in-the-loop staged actions (`ACTION_QUEUE_ENABLED=true`):** Outbound Slack, Teams, or webhook writes proposed by an agent stay inert in `staged_actions` (`status = 'pending'`) until an authorized operator clicks **Approve & Execute** in `/actions` or approves via `liftoff actions approve <id>`.
- **HMAC-SHA256 webhook verification (`src/security/webhook-verify.ts`):** Inbound webhooks and cross-VM peer mesh dispatches verify constant-time `crypto.timingSafeEqual` signatures and reject replay timestamps older than 5 minutes.
