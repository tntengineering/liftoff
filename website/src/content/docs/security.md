---
title: 12-layer security & isolation
description: How LiftOff enforces deterministic, code-verifiable security boundaries across authentication, Streamable HTTP /mcp, null-origin Artifact sandboxing, DNS-pinned SSRF protection, VM privilege separation, and RAM-only secrets.
---

<div class="liftoff-themed-diagram">
  <img class="diagram-light" src="/liftoff/assets/security-defense-banner.svg" alt="LiftOff 4-Gate Defense-in-Depth Architecture" width="1200" height="340" />
  <img class="diagram-dark" src="/liftoff/assets/security-defense-banner-dark.svg" alt="LiftOff 4-Gate Defense-in-Depth Architecture" width="1200" height="340" />
</div>

Autonomous agents read untrusted external tickets, emails, webhooks, and chat threads while connected to real business tools. LiftOff enforces **12 deterministic code boundaries** across authentication, network egress, prompt isolation, subprocess sandboxing, browser framing, and secret storage rather than trusting LLM system prompts alone.

## Verify every boundary with `liftoff security-audit` and `liftoff verify-live`

Audit static configuration, file modes, and SQLite hash chains with `liftoff security-audit`, or spin up an ephemeral live self-probe with `liftoff verify-live` that actively tests fail-closed `/mcp` auth, spoofed proxy headers, cross-site POST rejection, secret scrubbing, and DNS-rebinding SSRF blocks:

```bash
liftoff security-audit
liftoff sandbox status                    # Inspects Linux Landlock v3, host RAM, zero-RAM bwrap & CNCF OpenShell readiness
liftoff sandbox policy --write            # Generates zero-trust agent/openshell-policy.yaml (Landlock + L7 HTTPS egress)
liftoff db-guard check                    # Audits DB superusers, Stripe sk_live_* keys, SQL cursors & unwrapped stdio MCPs
liftoff db-guard sql-role -e postgres     # Generates least-privilege SELECT-only liftoff_reader DDL (10s statement_timeout)
liftoff db-guard wrap-mcp                 # Wraps .mcp.json stdio servers behind destructive/bulk/spend JSON-RPC firewall
liftoff guard enroll --role marketer      # Enrolls real-time PreToolUse + Stop protected-save hooks for Claude Code & Codex seats
liftoff guard ledger                      # Inspects enrolled team seats, blocked risky calls & SHA-256 session saves
liftoff vault migrate --shred             # Encrypts & shreds plaintext .env / .secrets.env into AES-256-GCM vault
liftoff vault sync                        # Auto-detects active cloud (or pass -c cloudflare|aws|gcp|azure|do|linode|hetzner|fly|ssh|docker|render|railway)
liftoff verify-live                       # Live self-probe across SQLite WAL, /mcp 401, CSRF 403 & SSRF blocks
liftoff verify-live --json                # Machine-readable verification report for CI / post-deploy gates

# 1-command Emergency Kill-Switch (freezes scheduled runs & outbound staged actions immediately):
liftoff lockdown --reason "Investigating upstream webhook token"
liftoff unlock
```

## Gate 1: Prompt-injection quarantine & read-only CLI sandboxes

### 1. Per-batch cryptographic prompt-injection canary (`src/security/defense-layers.ts`)

Every untrusted inbound item packet in `pipeline`, `hybrid`, and multi-agent `team` modes (plus shared `window.storage` Artifact form submissions) is wrapped inside a `<untrusted_signal_<nonce>>...</untrusted_signal_<nonce>>` XML boundary (`quarantineUntrustedSignal()`). Spoofed `</untrusted_signal>`, `<system>`, `<developer>`, or `=== END RUBRIC ===` breakout delimiters inside external text are defanged before reaching the model, and `scanInboundPromptInjection()` flags override directives, base64 shell pipes, and credential exfiltration instructions.

### 2. Two-tier OS kernel sandboxes (`bwrap` & CNCF `openshell`), subprocess secret stripping & SQL/connector guards

- **Tier 1 Default (`bwrap`, +0 MB RAM on $0 1 GB VMs):** On Linux hosts (`deploy/setup-runner-vm.sh` + `/etc/apparmor.d/bwrap-liftoff`), `wrapSpawnWithOsSandbox()` (`src/security/os-sandbox.ts`) runs all 19 child CLI providers inside an unprivileged `bubblewrap` (`bwrap`) mount, PID, and `tmpfs` namespace (`--tmpfs /run --tmpfs /tmp --unshare-pid --die-with-parent`). The user `$HOME` is masked with `tmpfs` (`~/.ssh`, `~/.aws`, `~/.config/gcloud`, and `~/.liftoff/mcp-vault` hidden) with only the active CLI's OAuth profile re-bound; workspaces mount `--ro-bind` in `read-only` mode (or mask `.env`, `.secrets.env`, `agent.config.env`, and `agent/secrets.vault.enc` with `/dev/null` and lock `.git/hooks` read-only in `workspace-write` mode). `deploy/run-agent-vm.sh` also wipes `/run/<slug>/id_ed25519` right after `git fetch` and sets `LIFTOFF_UNLINK_ENV_FILE_ON_LOAD=true` so `/run/<slug>/agent.env` is unlinked before any LLM subprocess starts.
- **Tier 2 Opt-In (`openshell`, `>= 4 GB` RAM & Linux `>= 6.2` or K8s Gateway):** Run `liftoff sandbox set openshell` to wrap autonomous coding/shell agents (Hermes, OpenClaw, API-key/OpenRouter/NIM runs) inside **CNCF OpenShell** (`ai-openshell/openshell`, Apache-2.0) with Landlock ABI v3 (`compatibility: hard_requirement`), `seccomp_unotify` network socket blocking, and an L7 TLS-terminating egress proxy generated from `AGENT_ALLOWED_EGRESS_HOSTS` (`agent/openshell-policy.yaml`, `OPENSHELL_TELEMETRY_ENABLED=false`). Preflight checks (`liftoff sandbox status` and `src/onboarding/capacity.ts`) block accidental activation on `$0` `1 GB` VMs or Linux `6.1` kernels unless `OPENSHELL_GATEWAY_URL` points to a remote Kubernetes gateway.
- `AGENT_SANDBOX` defaults to `read-only`: structured steps omit tool-execution flags across Claude (`--tools ""`), Codex (`-s read-only --ephemeral`), Gemini (`--allowed-tools read_file,list_directory,glob,search_file_content`), Grok, Meta Muse, Copilot, Kiro, GLM, and Kimi.
- `buildSubscriptionSafeEnv()` strips pay-per-token LLM API keys (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`), LiftOff control-plane secrets (`UI_AUTH_TOKEN`, `S3_SECRET_ACCESS_KEY`, `REPLY_WEBHOOK_SECRET`, `INBOUND_WEBHOOK_SECRET`, `AGENT_MESH_SECRET`, `EXTERNAL_DB_URL`), vault master keys (`LIFTOFF_VAULT_KEY`, `CREDENTIALS_DIRECTORY`), and connector/SaaS OAuth tokens (`HUBSPOT_*`, `LINEAR_*`, `GMAIL_*`, `MS_GRAPH_*`, `SLACK_READ_TOKEN`, `CLOUDFLARE_API_TOKEN`) before spawning child CLIs. Connector I/O scopes secrets strictly inside the parent host process (`withScopedVaultSecrets()`).
- `assertReadOnlySqlQuery()` and `runSafeReadOnlySql()` reject multi-statement (`;`) queries, mutating keywords (`INSERT`, `UPDATE`, `DELETE`, `DROP`, `ALTER`, `COPY`, `ATTACH`, `PRAGMA`), row-locking clauses (`FOR UPDATE`, `FOR SHARE`, `LOCK IN SHARE MODE`), and sleep/DoS functions (`pg_sleep`, `SLEEP`, `BENCHMARK`), while `substituteSafeSqlCursor()` blocks second-order `{{cursor}}` SQL injection. PostgreSQL and MySQL CLI invocations pass passwords strictly via `PGPASSWORD` / `MYSQL_PWD` environment variables (never in `ps`-visible `argv`), enforce server-side `default_transaction_read_only=on` + `statement_timeout=10000` / `max_execution_time=10000`, and cap polls at `LIMIT 500`.
- `liftoff db-guard` (`src/security/connector-guard.ts`) extends read-only and blast-radius guarantees across all SaaS, CRM, Paid Media, Billing, and MCP connectors: auditing `postgres`/`root` DB superusers and live `sk_live_*` Stripe keys, checking `EXPLAIN` plans for full-table scans (`liftoff db-guard explain`), wrapping third-party `stdio` MCP servers (`liftoff db-guard wrap-mcp`) so `delete_*`/`drop_*`/`refund_*`/HTTP `DELETE`/bulk arrays (`>10` items) are blocked and writes or `>20%` ad-budget shifts stage in `/actions` with deterministic `Idempotency-Key` replay locks, and tripping per-connector circuit breakers on repeated upstream `429`/`5xx` errors.

## Gate 2: Network egress allowlist & DNS-pinned SSRF firewall

### 3. Outbound domain egress allowlist (`AGENT_ALLOWED_EGRESS_HOSTS`)

Lock an agent's outbound HTTP/HTTPS requests strictly to approved domains and subdomain wildcards in `agent.config.env`:

```ini
AGENT_ALLOWED_EGRESS_HOSTS="api.github.com,slack.com,*.atlassian.net,*.turso.io"
```

Any attempt by a connector, webhook, or staged action to contact an unlisted external domain is rejected before a socket opens.

### 4. DNS-resolved SSRF & cloud metadata firewall (`src/security/network-guard.ts`)

`assertSafeResolvedUrl()` and `safeExternalFetch()` inspect every outbound URL, its DNS `A`/`AAAA` records, and every manual `30x` redirect hop (stripping `Authorization` headers across cross-origin redirects):

- Unconditionally blocks cloud instance metadata endpoints across AWS, GCP, Azure, DigitalOcean, Alibaba, and IPv6 (`169.254.169.254`, `169.254.170.2`, `metadata.google.internal`, `100.100.100.200`, `fd00:ec2::254`, `a9fe:a9fe`), plus Linux `iptables -m owner --uid-owner agent` kernel rules blocking metadata packets from the unprivileged `agent` UID on runner VMs.
- Blocks DNS-rebinding domains that resolve to `169.254.169.254`, RFC1918 private LANs, or `127.0.0.1` / `::1`, as well as local daemon ports (`11434` Ollama, `2375` Docker, `5432` Postgres, `6379` Redis, `22` SSH).

### 5. Loopback-only open-weight inference (`127.0.0.1:11434`)

When `liftoff deploy -c <cloud> --model <tag>` installs Ollama on a cloud VM, `deploy/install-open-model.sh` binds `OLLAMA_HOST=127.0.0.1:11434` via `systemd` so port `11434` is never exposed on public interfaces.

## Gate 3: Fail-closed auth, null-origin Artifact isolation & VM privilege separation

### 6. Fail-closed `/mcp`, proxy header verification & remote tool confinement

- Streamable HTTP `/mcp` (`GET`, `POST`, and `DELETE`) fails closed with `401 Unauthorized` unless authenticated by a constant-time `UI_AUTH_TOKEN` or verified IAP / Cloudflare Access identity, and returns `404` when `UI_ENABLED=false` (unless `LIFTOFF_MCP_HTTP_ENABLED=true`).
- In `UI_AUTH_MODE="auto"`, unverified `X-Goog-Authenticated-User-Email` and `Cf-Access-Authenticated-User-Email` headers cannot bypass `UI_AUTH_TOKEN` (and require explicit `UI_TRUST_PROXY_HEADERS=true` plus optional ES256/RS256 JWT verification via `UI_PROXY_JWT_PUBLIC_KEY` / `UI_IAP_AUDIENCE`). `UI_LOCAL_DEV_EMAIL` is restricted strictly to loopback sockets (`127.0.0.1` / `::1`).
- Remote HTTP `/mcp` blocks host-level installer/deploy commands and confines agent and blueprint paths to registered fleet workspaces (`assertWorkspacePathConfined()`).

### 7. Null-origin `<iframe sandbox="allow-scripts">` Artifact isolation, CSRF & human approvals (`/actions`)

- Custom HTML and React Claude Artifacts render inside an opaque `null`-origin `<iframe sandbox="allow-scripts">` (without `allow-same-origin`), communicating with the parent console exclusively over an allowlisted `postMessage` bridge so untrusted Artifact JS cannot read cookies or call `/team/members` or `/actions/decide`.
- State-changing `POST`/`DELETE` routes reject `Sec-Fetch-Site: cross-site` and cross-origin / `Origin: null` browser mutations, and `/setup` validates loopback `Host` headers to block localhost DNS rebinding.
- Set `ACTION_QUEUE_ENABLED="true"` so proposed outbound writes wait in SQLite (`status = 'pending'`) until an Editor/Admin approves them in `/actions`.

### 8. Root-owned immutable runner binaries, anti-clickjacking CSP & rate limiting

- On cloud runner VMs (`deploy/setup-runner-vm.sh` & `deploy/run-agent-vm.sh`), `/opt/<slug>` and `/usr/local/bin/<slug>-run` stay owned by `root:root` (`0755`, non-writable by `agent`), preventing `agent -> root` privilege escalation across scheduled runs.
- Console and API responses set `X-Frame-Options: DENY`, `Content-Security-Policy: frame-ancestors 'none'; object-src 'none'; base-uri 'self'`, `X-Content-Type-Options: nosniff`, and `429` brute-force auth rate limiting (`AuthFailureRateLimiter`).

## Gate 4: Zero-.env encrypted vault, OS Keychain & tamper-evident audit chain

### 9. Cloud-agnostic zero-.env vault (`liftoff vault`), OS Keychain & RAM-only `tmpfs`

LiftOff eliminates plaintext `.env` files across laptops, serverless containers, and VMs at `$0.00/mo`:

- **Local laptops (`macOS`, `Linux`, `Windows`):** `liftoff vault set <KEY> <VALUE>` encrypts secrets into `agent/secrets.vault.enc` (`liftoff.vault.v1` authenticated AES-256-GCM with AAD-bound key names), storing the 256-bit master key in **macOS Keychain** (`security`), **Linux Secret Service** (`secret-tool`), or an outside-repo `0600` keyfile (`~/.config/liftoff/keys/<slug>.key`). `liftoff vault migrate --shred` encrypts any existing `.env` or `.secrets.env` and overwrites + unlinks the plaintext files.
- **Any-cloud $0 live secret provisioning (`liftoff vault sync` / `liftoff vault set <KEY> --sync`):** All 12 cloud targets receive secrets strictly over `stdin` (zero secret values in `ps`-visible CLI arguments and zero `.env` files on disk):
  - **Cloudflare (`-c cloudflare`):** Pipes secrets into Cloudflare KMS Encrypted Worker/Container Secrets (`npx wrangler secret bulk` over `stdin`, `$0.00/mo`), never writing secrets into `wrangler.toml` `[vars]`.
  - **AWS (`-c aws`):** Pipes JSON over `stdin` (`--cli-input-json file:///dev/stdin`) into **AWS SSM Parameter Store `Standard` `SecureString`** (`$0.00/mo` forever, KMS-encrypted) and mounts decrypted keys into `/run/<slug>/agent.env` (`tmpfs` in RAM) during runs.
  - **Google Cloud (`-c gcp`):** Stores secrets in **Google Secret Manager** (`$0.00/mo` free tier), binds `${slug}-runner` IAM access, updates `GCP_RUNTIME_SECRETS`, and mounts them into `/run/<slug>/agent.env` (`tmpfs` in RAM, wiped via `trap cleanup EXIT`).
  - **Microsoft Azure (`-c azure`):** Seals secrets onto `$0.00/mo` Ubuntu 24.04 `Standard_B1s` VMs via **`systemd-creds`** (`LoadCredentialEncrypted=`), or uploads over `stdin` into **Azure Key Vault** (`--vault-name <kv>`) retrieved via VM Managed Identity.
  - **DigitalOcean (`-c digitalocean`):** Seals Droplets via Ubuntu 24.04 **`systemd-creds`** over SSH `stdin`, or updates App Platform **`SECRET`** KMS bindings via `doctl apps update --spec -` (`DO_APP_ID`).
  - **Linode (`-c linode`), Hetzner (`-c hetzner`) & Oracle / SSH Linux VMs (`-c ssh`):** Streams `agent/secrets.vault.enc` (`0640 root:agent`) and seals the 256-bit key into `/etc/credstore.encrypted/<slug>-vault-key.cred` (`systemd-creds --with-key=auto` -> non-swappable kernel `ramfs` `$CREDENTIALS_DIRECTORY`, `$0.00/mo`).
  - **Fly.io (`-c fly`):** Pipes secrets over `stdin` into `flyctl secrets import` (`$0.00/mo` encrypted app vault).
  - **Docker (`-c docker`), Render (`-c render`) & Railway (`-c railway`):** Generates an outside-repo `0600` key mounted at `/run/secrets/liftoff_vault_key:ro` (`docker-compose.secrets.yml`), or syncs encrypted service variables to Render REST API and Railway GraphQL v2 via `curl -K -` over `stdin`.

### 10. End-to-end single-use HMAC `/reauth` links

`liftoff auth-link <provider>` issues 15-minute HMAC-SHA256 single-use renewal links (`/reauth/<sessionId>`) backed by browser PKCE OAuth (`/oauth/start` -> `/oauth/callback`) and cross-instance storage replay tracking (`409 Conflict` on reuse).

### 11. Inbound scrubbing & `HOLD.md` outbound publication gate across all tables

`scrubSecrets()` redacts cloud keys, OAuth tokens, Slack/Discord webhook URLs, JWTs, and URL query tokens on ingest. Before uploading `agent.db` or syncing to external stores, `scanForSecrets()` scans `runs`, `items`, `annotations`, `step_cache`, `kv_state`, `memory_entries`, `learned_rules`, `staged_actions`, `security_audit_log`, and all Team Brain tables (`canon_chunks`, `brain_entities`, `atomic_facts`, `decisions_and_verdicts`), aborting upload on any match.

### 12. Tamper-evident SHA-256 `security_audit_log`

Security events (lockdowns, publication gate blocks, staged action approvals, reauth completions) append to `security_audit_log` with `entry_hash = sha256(prev_hash | event_id | created_at | event_type | actor | summary | metadata_json)`. `liftoff security-audit` and `liftoff verify-live` recompute every link from genesis to detect row tampering or deletion.

### 13. Platform-agnostic Draft-First Staging Twins (`liftoff staging` & `PreToolUse` hooks)

For marketers, editors, and operators updating websites, CMSs, storefronts, or spreadsheets outside GitHub (`wordpress`, `webflow`, `shopify`, `hubspot-cms`, `ghost`, `contentful`, `strapi`, `notion`, `sheets`, or custom REST/MCP surfaces), `evaluatePreToolUseHook` and `createStagedDraftTwin` intercept direct live-publish flags (`status: "publish"`, `published: true`, `isDraft: false`, `state: "PUBLISHED"`, and `=` spreadsheet formula overwrites), run automated Pre-Publish QA (`auditStagedContentQa`), capture the live production snapshot for 1-click `Undo`, and resolve CMS auth headers strictly at runtime from `liftoff vault` with zero credentials stored in SQLite.
