---
title: 13-layer security, isolation & Post-Quantum PQC
description: Plain-English security overview, command-by-command verification playbook, Post-Quantum NIST FIPS 203 & 204 cryptography, and 13-layer technical reference for LiftOff cloud agents.
---

<div class="liftoff-themed-diagram">
  <img class="diagram-light" src="/liftoff/assets/security-defense-banner.svg" alt="LiftOff 4-Gate Defense-in-Depth Architecture" width="1200" height="340" />
  <img class="diagram-dark" src="/liftoff/assets/security-defense-banner-dark.svg" alt="LiftOff 4-Gate Defense-in-Depth Architecture" width="1200" height="340" />
</div>

Autonomous agents read external emails, support tickets, webhooks, spreadsheets, and chat threads while connected to company databases, ad accounts, and websites. Asking an AI model politely in a system prompt to "be careful" does not stop mistakes or malicious inputs. LiftOff enforces **13 deterministic code boundaries** outside the model so an agent physically cannot run up surprise API bills, leak `.env` passwords, delete database rows, overwrite spreadsheet formulas, or email external clients without human review.

Use **Part 1** for a plain-English map of what LiftOff protects, **Part 2** for a command-by-command playbook with copy-paste chat prompts and expected terminal output, and **Parts 3 and 4** during engineering security reviews or AI-assisted codebase audits.

## Part 1: What LiftOff protects, without security jargon

Every security boundary in LiftOff maps directly to a concrete business or operational failure mode and a single command you can run to verify it:

| What could go wrong with an AI agent? | How LiftOff stops it automatically | Command to verify |
|---|---|---|
| **Surprise AI token or cloud VM bills** | Strips paid per-token API keys (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`) before spawning CLIs so runs use your flat-rate subscription, and blocks unapproved paid cloud VMs. | `liftoff security-audit` |
| **Leaked `.env` passwords or API keys** | Stores secrets in an authenticated encrypted vault (`agent/secrets.vault.enc` + macOS Keychain, Linux Secret Service, or RAM `tmpfs`) and overwrites + deletes plaintext `.env` files. | `liftoff vault migrate --shred` |
| **Accidental `DELETE` / `DROP` in databases or `$10k` ad-spend mistakes** | Enforces a read-only SQL firewall (`SELECT`-only, 10s timeout) and an MCP blast-radius guard (`<=10` bulk item cap, `<=20%` budget delta, destructive tools blocked). | `liftoff db-guard check` |
| **Publishing unreviewed website edits, breaking spreadsheet formulas, or emailing external clients** | Captures Draft-First Staging Twins (`/actions/:id/preview` + 1-click `Undo`), locks existing `=` spreadsheet formulas, and quarantines external client messages as drafts. | `liftoff guard enroll --role marketer` |
| **Untrusted emails or tickets tricking the agent (prompt injection)** | Wraps external data inside isolated `<untrusted_signal_<nonce>>` XML tags, neutralizes spoofed delimiters, and runs CLIs inside OS sandboxes. | `liftoff sandbox status` |
| **Quantum computing threats ("Harvest Now, Decrypt Later")** | Keeps Grover-safe `AES-256-GCM` + `SHA-256` / `SHA-384` / `SHA3-256` digests and adds NIST FIPS 203 (`ML-KEM-768 + X25519`) and FIPS 204 (`ML-DSA-65 + Ed25519`) post-quantum hybrid keys. | `liftoff pqc status` |
| **Something looks wrong in production right now** | Engages a 1-command Emergency Kill-Switch that freezes scheduled runs and outbound staged actions immediately while recording a hash-chained audit entry. | `liftoff lockdown` |

### Run a full posture check in 10 seconds

**Ask your AI (Claude, Codex, Gemini, Antigravity, or Cursor):**

```text
Run liftoff security-audit and liftoff verify-live on my workspace, explain any warnings in plain English, and fix any file permission issues safely.
```

**Or run directly in your terminal:**

```bash
liftoff security-audit --fix
liftoff verify-live
```

## Part 2: Security command playbook

This section explains every LiftOff security command one by one: what real-world problem it solves, when to run it, what to paste into your AI assistant, the exact CLI flags, and realistic terminal output so operators and AI coding agents know what healthy state looks like.

### 1. `liftoff security-audit` & `liftoff security-audit --fix`

- **Plain-English purpose:** Runs an instant, offline 13-point health check across your configuration files, secret permissions, database audit chain, sandbox settings, billing guardrails, and post-quantum readiness without starting a server or calling external APIs. Passing `--fix` automatically locks loose `.env` or `.secrets.env` file permissions down to owner-only (`0600`).
- **When to run it:** Before your first cloud deploy, after editing `agent.config.env`, or inside pre-commit / CI checks.

**Ask your AI (copy-paste prompt):**

```text
Run liftoff security-audit --fix in this project and confirm all 13 security checks pass with zero leaked secrets in SQLite.
```

**Terminal commands:**

```bash
liftoff security-audit          # Read-only 13-point static & SQLite audit
liftoff security-audit --fix    # Auto-tighten .env / .secrets.env file permissions to 0600
liftoff security-audit --json   # Machine-readable JSON report for CI pipelines
```

**Example output / what happens:**

```text
LiftOff Security & Secret Isolation Audit (13/13 passed, status: PASS)
Workspace: /Users/alex/CloudAgents/revops-watch

[PASS] Subscription-only env isolation (API keys stripped)
       ANTHROPIC_API_KEY, OPENAI_API_KEY, and GEMINI_API_KEY are stripped before CLI spawn.
[PASS] Prompt-injection workspace sandbox
       AGENT_SANDBOX=read-only isolates untrusted inbound signal packets.
[PASS] Encrypted vault & local secret file hygiene
       AES-256-GCM vault active (4 key(s), unlocked via macos-keychain); cloud runs use systemd-creds, Cloudflare KMS, AWS SSM SecureString, or RAM tmpfs.
[PASS] SSRF & cloud instance metadata firewall
       Blocks 169.254.169.254, metadata.google.internal, fd00:ec2::254, RFC1918 ranges, and protected daemon ports.
[PASS] Free-tier-first & paid-upgrade billing failsafe
       Policy "confirm" starts on $0.00/mo free tiers and blocks silent paid upgrades.
[PASS] Outbound SQLite secret publication gate
       Scanned /Users/alex/CloudAgents/revops-watch/.agent-data/agent.db: 0 leaked credentials across all tables.
[PASS] SHA-256 hash-chained security_audit_log
       Verified 18 hash-chained audit record(s) (head 9f4c2e18b704...).
[PASS] Open-weight model network binding
       Open-weight inference bound to http://127.0.0.1:11434 (0 public inference ports).
[PASS] Indirect prompt-injection canary & delimiter quarantine
       Inbound external packets are enclosed in per-batch cryptographic <untrusted_signal_nonce> tags with spoofed delimiters defanged.
[PASS] Outbound domain egress policy
       Strict outbound host allowlist active (api.github.com, slack.com, *.turso.io).
[PASS] Destructive command, workspace path & OS sandbox confinement
       OS sandbox driver: bwrap (configured: auto); inspectCommandSafety() and assertWorkspacePathConfined() block rm -rf /, curl|sh, symlink escapes, .git/hooks, and control-plane edits.
[PASS] Anti-clickjacking CSP, auth rate limiter & emergency kill-switch
       X-Frame-Options: DENY, CSP frame-ancestors 'none', 429 auth rate limiter, and 'liftoff lockdown' kill-switch armed.
[PASS] Post-quantum & CNSA 2.0 cryptographic readiness
       AES-256-GCM + SHA-256/SHA-384/SHA3-256 (Grover-resistant, 128-256 bit post-quantum strength); OpenSSL 3.5.0 activates native NIST FIPS 203 ML-KEM-768 (hybrid-ml-kem-768-x25519) & FIPS 204 ML-DSA-65 (hybrid-ml-dsa-65-ed25519) hybrid cryptography.
```

### 2. `liftoff verify-live` & `liftoff verify-live --json`

- **Plain-English purpose:** Proves your defenses work under live fire, not just on paper. LiftOff boots a temporary, isolated local server on `127.0.0.1` with a disposable scratch SQLite database, fires real simulated attacks against it (unauthenticated `/mcp` requests, forged Google IAP headers, cross-site browser POSTs, cloud metadata `169.254.169.254` SSRF probes, DNS-rebinding lookups, and synthetic leaked API keys), verifies every attack is rejected, and deletes the temporary folder cleanly.
- **When to run it:** Right after deploying or upgrading a server, and inside GitHub Actions or deployment scripts with `--json` so automated pipelines fail closed if any HTTP auth, CSRF, redaction, or SSRF check regresses.

**Ask your AI (copy-paste prompt):**

```text
Run liftoff verify-live --json to actively test /mcp authentication, CSRF protection, cloud metadata SSRF blocking, and secret scrubbing, then summarize the pass/fail report.
```

**Terminal commands:**

```bash
liftoff verify-live                   # Run live self-probe and print human-readable results
liftoff verify-live --json            # Machine-readable JSON output for CI & post-deploy gates
liftoff verify-live --send-test-card  # Also send a live smoke-test alert card to your Slack/Teams webhook
```

**Example output / what happens:**

```text
LiftOff Live Verification (5/5 passed, status: PASS)
Agent: revops-watch (/Users/alex/CloudAgents/revops-watch)

[PASS] Read-only dry-run pipeline & SQLite WAL hash chain (42ms)
       Dry-run evaluated 3 item(s) in isolated temp state; SQLite WAL and SHA-256 audit chain verified.
[PASS] Inbound secret redactor & outbound HOLD.md publication gate (3ms)
       Intercepted 3 synthetic credential formats (API key, webhook URL, JWT) and scrubbed 100% cleanly.
[PASS] Fail-closed /mcp, proxy header spoofing & CSRF live probe (29ms)
       Rejected unauthenticated POST/GET /mcp (401), spoofed IAP header (401), and cross-site POST (403); accepted valid Bearer token (200).
[PASS] Cloud metadata, daemon port & DNS-rebinding SSRF firewall (6ms)
       Blocked all 5/5 SSRF & DNS-rebinding vectors before socket connection.
[PASS] 12-layer defense-in-depth configuration & permissions audit (11ms)
       13/13 checks passed (overall: PASS).
```

### 3. `liftoff vault set`, `liftoff vault migrate --shred` & `liftoff vault sync`

- **Plain-English purpose:** Eliminates plaintext `.env` files on laptops and cloud servers at `$0.00/mo`. Plaintext `.env` files are risky because laptop backup apps copy them to cloud drives, local scripts can read them silently, and AI coding tools can accidentally include them in prompts. `liftoff vault` encrypts every secret into `agent/secrets.vault.enc` (`AES-256-GCM`) unlocked by **macOS Keychain**, **Linux Secret Service**, or an outside-repo `0600` keyfile (`~/.config/liftoff/keys/<slug>.key`). `migrate --shred` imports existing `.env` and `.secrets.env` secrets into the encrypted vault, keeps non-secret settings in `agent.config.env`, and overwrites + deletes the plaintext `.env` files. `vault sync` then pushes decrypted secrets strictly over `stdin` into your cloud host's native `$0.00/mo` secret store (never exposing secret values in `ps` process arguments or writing `.env` files on cloud VMs).
- **When to run it:** Whenever you add an API token or webhook secret, when onboarding an existing project that still has a `.env` file, or when pushing updated secrets to Cloudflare, AWS, GCP, Azure, DigitalOcean, Linode, Hetzner, Fly.io, SSH Linux VMs, Docker, Render, or Railway.

**Ask your AI (copy-paste prompt):**

```text
Migrate any plaintext .env files into the encrypted LiftOff vault with --shred, check liftoff vault status, and preview syncing secrets to my cloud host with --dry-run.
```

**Terminal commands:**

```bash
# Check vault master-key source, stored key names (never values), and leftover .env warnings:
liftoff vault status

# Store a secret directly (or pipe via stdin so it never touches shell history):
printf '%s' "$SLACK_READ_TOKEN" | liftoff vault set SLACK_READ_TOKEN

# Encrypt existing .env / .secrets.env into agent/secrets.vault.enc and shred plaintext files:
liftoff vault migrate --shred

# Sync over stdin at $0.00/mo (auto-detects active cloud, or pass -c <target>):
liftoff vault sync
liftoff vault sync -c cloudflare   # Also supports: aws | gcp | azure | digitalocean | linode | hetzner | fly | ssh | docker | render | railway
liftoff vault rotate-key           # Re-encrypt vault under a fresh 256-bit master key
```

**Example output / what happens:**

```text
[ok] Migrated 3 secret(s) into /Users/alex/CloudAgents/revops-watch/agent/secrets.vault.enc (macos-keychain). Shredded plaintext: .env, .secrets.env.

=== LiftOff Encrypted Vault (revops-watch) ===
Vault file:  /Users/alex/CloudAgents/revops-watch/agent/secrets.vault.enc (AES-256-GCM active)
Key unlock:  macos-keychain (unlocked=true)
Stored keys: HUBSPOT_ACCESS_TOKEN, POSTGRES_READONLY_URL, SLACK_READ_TOKEN
```

### 4. `liftoff db-guard check`, `liftoff db-guard sql-role -e postgres` & `liftoff db-guard wrap-mcp`

- **Plain-English purpose:** Protects production databases, CRMs, billing accounts, and ad platforms from accidental deletes, runaway table scans, or `$10k` budget mistakes.
  - `db-guard check` scans your connectors, credentials, and `.mcp.json` tools to flag dangerous `postgres` or `root` superuser logins, full-access live `sk_live_*` Stripe keys (which allow refunds and payouts instead of read-only `rk_live_*` keys), unquoted `{{cursor}}` SQL watermarks, and unwrapped third-party MCP servers.
  - `db-guard sql-role -e postgres` prints ready-to-run SQL commands that create a `SELECT`-only `liftoff_reader` database user with a hard 10-second `statement_timeout` so `DELETE`, `DROP`, and `UPDATE` are physically rejected by PostgreSQL itself.
  - `db-guard wrap-mcp` places LiftOff's JSON-RPC safety proxy in front of every `stdio` server in `agent/workspace/.mcp.json` so `delete_*`, `drop_*`, `refund_*`, HTTP `DELETE`, and bulk arrays (`>10` items) are blocked automatically while writes or `>20%` ad-budget shifts pause in `/actions` for human approval.
- **When to run it:** Before connecting PostgreSQL, MySQL, Snowflake, BigQuery, ClickHouse, SQLite, HubSpot, Stripe, Google/Meta Ads, or any third-party MCP server.

**Ask your AI (copy-paste prompt):**

```text
Run liftoff db-guard check, generate a read-only PostgreSQL role with liftoff db-guard sql-role -e postgres, and wrap all workspace MCP servers behind the blast-radius firewall with liftoff db-guard wrap-mcp.
```

**Terminal commands:**

```bash
liftoff db-guard check                      # Static audit (add --live to verify non-superuser role on DB)
liftoff db-guard sql-role -e postgres       # Generate SELECT-only DDL (supports: postgres | mysql | snowflake | bigquery | clickhouse | sqlite)
liftoff db-guard wrap-mcp                   # Wrap agent/workspace/.mcp.json stdio servers behind JSON-RPC firewall
liftoff db-guard explain -e postgres -q "SELECT id, updated_at FROM orders WHERE updated_at > '2026-01-01' LIMIT 100" --url "$POSTGRES_READONLY_URL"
```

**Example output / what happens:**

```sql
-- Output of: liftoff db-guard sql-role -e postgres
-- PostgreSQL least-privilege read-only role for LiftOff (physical DELETE/DROP/INSERT impossible)
CREATE ROLE liftoff_reader WITH LOGIN PASSWORD 'REPLACE_WITH_STRONG_VAULT_SECRET' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION;
ALTER ROLE liftoff_reader SET default_transaction_read_only = on;
ALTER ROLE liftoff_reader SET statement_timeout = '10s';
ALTER ROLE liftoff_reader SET lock_timeout = '2s';
ALTER ROLE liftoff_reader SET idle_in_transaction_session_timeout = '5s';
GRANT CONNECT ON DATABASE "app_production" TO liftoff_reader;
GRANT USAGE ON SCHEMA "public" TO liftoff_reader;
GRANT SELECT ON ALL TABLES IN SCHEMA "public" TO liftoff_reader;
ALTER DEFAULT PRIVILEGES IN SCHEMA "public" GRANT SELECT ON TABLES TO liftoff_reader;
```

```text
# Output of: liftoff db-guard check (after switching to liftoff_reader and wrapping MCPs)
[PASS] Connector & DB Guard: 4 ok, 0 warning(s), 0 critical
  - [OK] (sql-postgres-1) SQL query on "sql-postgres-1" (postgres) verified single-statement read-only.
  - [OK] (sql-postgres-1) Connector "sql-postgres-1" uses non-root DB role "liftoff_reader".
  - [OK] (stripe) Stripe Restricted Key (rk_*) detected.
```

### 5. `liftoff guard enroll --role marketer` & `liftoff guard ledger`

- **Plain-English purpose:** Lets teams roll out **Claude Code Desktop** and **OpenAI Codex** safely to marketers, analysts, operators, and builders on shared repositories and live SaaS tools. Enrolling a seat installs real-time `PreToolUse` and `Stop` hooks plus an isolated sandbox branch:
  - **Before every tool call (`PreToolUse`):** Blocks destructive shell commands (`rm -rf`, `git push --force`, direct pushes to `main`/`master`, `curl | sh`, `chmod 777`), blocks reading `.env` or SSH keys, and intercepts live SaaS writes (for `marketer`: caps bulk items at `<=5`, ad-budget shifts at `<=15%`, and daily spend at `$500`, staging writes in `/actions`).
  - **When a session finishes (`Stop`):** Automatically snapshots changed deliverables into `/agents` with `SHA-256`, `SHA-384`, and `SHA3-256` integrity digests while quarantining any accidental secret files.
- **When to run it:** When setting up a teammate's laptop or cloud workstation for marketing, analytics, operations, or engineering workflows, and whenever reviewing blocked actions or saved session work via `liftoff guard ledger`.

**Ask your AI (copy-paste prompt):**

```text
Enroll my Claude Code and Codex workspace in managed team guardrails with liftoff guard enroll --role marketer, then run liftoff guard ledger to verify the seat and active hooks.
```

**Terminal commands:**

```bash
# Roles: marketer | analyst | operator | builder
liftoff guard enroll --role marketer --user "maya@company.com"
liftoff guard ledger
liftoff guard ledger --json
```

**Example output / what happens:**

```text
[OK] Enrolled Managed Team Guardrails (role=marketer, user=maya@company.com):
  - Policy file:     /Users/maya/CloudAgents/growth-desk/agent/org-policy.json
  - Claude hooks:    /Users/maya/CloudAgents/growth-desk/.claude/settings.local.json
  - Isolated work:   /Users/maya/CloudAgents/growth-desk/.agent-data/sandboxes/maya-company-com (branch draft/maya-company-com)

Team Guardrails Ledger: 1 seat(s) - 1 blocked - 2 staged - 1 protected save(s)
  - Seat: maya@company.com [marketer] lastActive=2026-12-21T18:10:04.000Z branch=draft/maya-company-com
  - [BLOCK] maya@company.com (marketer) Bash: Blocked reading or exfiltrating .env / private cloud credentials
  - [STAGE_APPROVAL] maya@company.com (marketer) webflow:publish_page: Intercepted live publish; staged Draft Twin in /actions
```

### 6. `liftoff staging`, `liftoff outbox`, `liftoff trust` & `liftoff share-link`

- **Plain-English purpose:** Brings Git-style "preview first, approve, or 1-click undo" safety to business surfaces that have no pull requests: CMS websites, e-commerce storefronts, financial spreadsheets, client emails, newly launched agents, and external client status reports.
- **When to run it:**
  - **`liftoff staging`:** Before pushing copy or layout updates to WordPress, Webflow, Shopify, HubSpot CMS, Ghost, Contentful, Strapi, Notion, or Google Sheets / Excel (where existing `=...` formulas are automatically locked and edits route to `'<Tab Name> (Draft Preview)'`).
  - **`liftoff outbox`:** To verify whether an outbound Gmail, Outlook, HubSpot sequence, or Slack Connect message targets an external client domain or contains internal margin/churn terms (`gross margin`, `churn risk`, `agency markup`, `internal only`).
  - **`liftoff trust`:** When launching a new agent in silent `shadow` mode, scoring human `match` / `mismatch` reviews, and checking if it has earned `90%+` agreement across `>=10` items and `>=3` runs to graduate to `approval` or `autopilot`.
  - **`liftoff share-link`:** When sending an external client a live, read-only `/share/<token>` status page filtered strictly to their account without giving them a workspace login or exposing internal notes.

**Ask your AI (copy-paste prompt):**

```text
Stage our updated WordPress pricing copy as a draft preview with liftoff staging stage, check our client update email with liftoff outbox check, inspect liftoff trust status, and issue a 7-day read-only client link for acme with liftoff share-link create.
```

**Terminal commands:**

```bash
# 1. Stage a website/CMS update, inspect visual Before/After QA, promote live, or 1-click undo:
liftoff staging stage --provider wordpress \
  --url "https://acme.com/wp-json/wp/v2/pages/42" \
  --title "Q1 Annual Team Plans" \
  --content "<p>Updated annual tier pricing and SLA details.</p>"
liftoff staging preview act-9041
liftoff staging promote act-9041
liftoff staging undo act-9041

# 2. Inspect & quarantine an external client email or Slack Connect message:
liftoff outbox check --to "vp@client.com" --subject "Q4 Pacing" --text "Updated Q4 pacing and gross margin review" --stage

# 3. Graduate agent autonomy safely (shadow -> approval -> autopilot):
liftoff trust set shadow
liftoff trust review item-204 --verdict match
liftoff trust status

# 4. Create or revoke a client-safe read-only /share/<token> briefing link:
liftoff share-link create --client acme --name "Acme Corp" --ttl 7
liftoff share-link list
liftoff share-link revoke 8a31f09c4d12
```

**Example output / what happens:**

```text
[STAGED DRAFT] WordPress REST API: "Q1 Annual Team Plans" (act-9041)
  Visual Preview: /actions/act-9041/preview
  Pre-Publish QA: PASSED
  Promote Live:   liftoff staging promote act-9041

[CONFIDENTIAL TERM] Quarantine required: YES
  External recipient(s) vp@client.com + confidential term(s) "gross margin" detected; rewritten to Draft mode.
  Staged in /actions as: act-9042

Trust Graduation Dial: Shadow Mode (Silent) (shadow)
  Status:    Ready to graduate to Approval Required (11/11 matched across 4 runs).
  Agreement: 100% (11/11 matched across 4 run(s))

[SHARE LINK ISSUED] Acme Corp (8a31f09c4d12)
  URL:     http://127.0.0.1:8080/share/shr_8a31f09c4d12.xK9mP2vQ7nL4wR8tY1zB5cF3gH6jM0sN
  Expires: 2026-12-28T18:30:00.000Z
```

### 7. `liftoff sandbox status` & `liftoff sandbox policy --write`

- **Plain-English purpose:** Confines AI CLI subprocesses at the operating-system kernel level so even if a malicious webpage or ticket tricks a model into running a shell command, it cannot see your SSH keys, cloud credentials, or `.env` vault. LiftOff provides two OS sandbox tiers tailored to your server size:
  - **Tier 1 (`bwrap` / Bubblewrap - automatic default on Linux, `+0 MB` extra RAM):** Runs out of the box when `AGENT_SANDBOX_DRIVER="auto"`. Uses Linux mount, PID, and `tmpfs` namespaces with zero background daemon memory, so it works on `$0.00/mo` `1 GB` RAM free-tier cloud VMs (`e2-micro`, `t3.micro`, `Standard_B1s`). Masks `$HOME` (`~/.ssh`, `~/.aws`, `~/.config/gcloud`, `~/.liftoff/mcp-vault`) and mounts workspaces read-only (or masks secret files with `/dev/null` and locks `.git/hooks` read-only in `workspace-write` mode).
  - **Tier 2 (`CNCF OpenShell` - optional for `4 GB+` RAM & Linux `6.2+` servers or K8s gateways):** Activated via `liftoff sandbox set openshell` for autonomous coding or shell agents that need kernel **Landlock ABI v3** filesystem policies, `seccomp_unotify` raw socket blocking, and an L7 TLS-terminating HTTPS domain egress filter generated in `agent/openshell-policy.yaml` from `AGENT_ALLOWED_EGRESS_HOSTS`. Preflight checks automatically block turning on OpenShell on `1 GB` VMs so your free-tier server never crashes from out-of-memory errors.
- **When to run it:** When checking host kernel isolation on a Linux VM (`sandbox status`) or when generating a Landlock + HTTPS domain allowlist policy for `4 GB+` coding servers (`sandbox policy --write`).

**Ask your AI (copy-paste prompt):**

```text
Check my server's kernel isolation and available RAM with liftoff sandbox status, and generate agent/openshell-policy.yaml from my allowed egress hosts using liftoff sandbox policy --write.
```

**Terminal commands:**

```bash
liftoff sandbox status                  # Inspect active driver, Linux kernel Landlock v3, host RAM & blockers
liftoff sandbox policy --write          # Write agent/openshell-policy.yaml from AGENT_ALLOWED_EGRESS_HOSTS
liftoff sandbox set auto                # Default: zero-RAM bwrap on Linux ($0 1 GB VM safe)
liftoff sandbox set openshell           # Opt-in Tier 2 on >= 4 GB RAM + Linux >= 6.2 (or --gateway <k8s-url>)
```

**Example output / what happens:**

```text
[PASS] OS Sandbox: resolved=bwrap (configured=auto, mode=read-only)
  Host: linux kernel=6.8.0-49-generic (Landlock v3: yes) | RAM=1024 MB | extraRAM=+0 MB
  Drivers: bwrap=usable | openshell=not-installed

# Output of: liftoff sandbox policy --write
# Wrote /home/agent/revops-watch/agent/openshell-policy.yaml
```

### 8. `liftoff pqc status`, `liftoff pqc keygen` & `liftoff pqc digest` (Is SHA-256 still safe? How Post-Quantum works)

**Does quantum computing break `SHA-256` or `AES-256`? No.**

A common point of confusion in security reviews is assuming quantum computers break every existing cryptographic algorithm the same way. In reality, quantum computers run **two completely different algorithms** with very different math:

1. **Grover's algorithm (affects hashes like `SHA-256` and vault encryption like `AES-256-GCM`):** Grover's search algorithm does **not** crack symmetric ciphers or hash functions quickly; at best, it cuts effective bit-strength in half (`256 bits -> 128 bits` of quantum work). Running `2^128` sequential quantum operations (`340` undecillion steps) would still take trillions of years of compute, which is why **NSA CNSA 2.0** and **NIST SP 800-38D** approve `AES-256-GCM` for protecting long-lived classified secrets. LiftOff keeps `SHA-256` for `100%` backward compatibility across SQLite caches, audit logs, and blueprints, **and** pairs it with **CNSA 2.0 `SHA-384`** and sponge-based **NIST FIPS 202 `SHA3-256`** dual digests (`192` to `256` bits of quantum margin).
2. **Shor's algorithm (affects public-key signatures and key exchange like `RSA`, `ECDSA`, `Ed25519`, and `X25519`):** Shor's algorithm solves integer factoring and elliptic-curve discrete logarithms rapidly on a fault-tolerant quantum computer, breaking classical public keys completely. Attackers can record encrypted network or state bundles today and decrypt them years later (**"Harvest Now, Decrypt Later"**), or forge classical signatures once quantum hardware matures. That is why `liftoff pqc` adds **NIST FIPS 203 (`ML-KEM-768 + X25519`)** hybrid encryption envelopes and **NIST FIPS 204 (`ML-DSA-65 + Ed25519`)** hybrid detached signatures using Node 24+ / OpenSSL 3.5+ built-in `node:crypto` with zero npm dependencies. Because they are hybrid, an attacker must break **both** the NIST post-quantum lattice key **and** the classical elliptic-curve key to compromise a bundle.

- **Plain-English purpose:** Verifies OpenSSL post-quantum support on your machine (`pqc status`), generates mode-`0600` hybrid post-quantum keypairs (`pqc keygen`), and computes combined `SHA-256 + SHA-384 + SHA3-256` quantum-safe digests for deliverables or release artifacts (`pqc digest`).
- **When to run it:** During engineering or regulated security reviews, when upgrading Node.js / OpenSSL on cloud runners, or when signing and verifying long-lived agent state bundles and protected deliverables.

**Ask your AI (copy-paste prompt):**

```text
Run liftoff pqc status to check NIST FIPS 203 and FIPS 204 hybrid support on this machine, generate mode-0600 hybrid keypairs in .agent-data/pqc, and compute a CNSA 2.0 dual digest for package.json.
```

**Terminal commands:**

```bash
liftoff pqc status                        # Probe Node/OpenSSL for ML-KEM-768, ML-DSA-65, SLH-DSA & CNSA 2.0 hashes
liftoff pqc status --json                 # Full JSON capability report + Grover vs. Shor threat matrix
liftoff pqc keygen --out .agent-data/pqc  # Write mode-0600 pqc-signing-keys.json & pqc-kem-keys.json
liftoff pqc digest package.json           # Compute SHA-256 + SHA-384 + SHA3-256 dual digest on any file
```

**Example output / what happens:**

```text
LiftOff Post-Quantum & CNSA 2.0 Capability Status (Node v24.2.0, OpenSSL 3.5.0)
  CNSA 2.0 Hybrid PQC Ready: YES
  Active KEM Suite:          hybrid-ml-kem-768-x25519 (ML-KEM-768: true)
  Active Signature Suite:    hybrid-ml-dsa-65-ed25519 (ML-DSA-65: true, SLH-DSA-128s: true)
  Grover-Safe Symmetric/Hash: AES-256-GCM=true, SHA-384=true, SHA3-256=true

[PQC KEYGEN] Wrote hybrid-ml-dsa-65-ed25519 (/Users/alex/CloudAgents/revops-watch/.agent-data/pqc/pqc-signing-keys.json) and hybrid-ml-kem-768-x25519 (/Users/alex/CloudAgents/revops-watch/.agent-data/pqc/pqc-kem-keys.json) with mode 0600.

Source:   /Users/alex/CloudAgents/revops-watch/package.json
Suite:    cnsa2-dual-sha256-sha384-sha3
SHA-256:  4b8e2f91a0c3d7e581294b6f0a1c8e3d92746150fa8b3c2d1e4f5a6b7c8d9e0f
SHA-384:  7c1d9a4e2b8f0356192837465a0b9c8d7e6f5a4b3c2d1e0f9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c4d3e2f1a0b9c8d7e6f
SHA3-256: e3918c4d7a2b6f0518293a4b5c6d7e8f9012a3b4c5d6e7f8091a2b3c4d5e6f70
```

### 9. `liftoff lockdown` & `liftoff unlock`

- **Plain-English purpose:** Provides an immediate 1-command Emergency Kill-Switch (`AGENT_LOCKDOWN="true"`). Engaging lockdown freezes all scheduled pipeline runs, blocks execution of any pending or approved outbound actions in `/actions`, terminates active child runs cleanly, and appends a tamper-evident SHA-256 record to `security_audit_log` with your reason and actor name.
- **When to run it:** Immediately if an upstream SaaS token looks compromised, a webhook source sends unexpected payloads, or your team wants to freeze all agent activity while investigating an incident.

**Ask your AI (copy-paste prompt):**

```text
Engage the emergency kill-switch immediately with liftoff lockdown --reason "Investigating upstream webhook token" and confirm scheduled runs and staged actions are frozen.
```

**Terminal commands:**

```bash
liftoff lockdown --reason "Investigating upstream webhook token"
liftoff security-audit   # Confirms Emergency Lockdown is ENGAGED
liftoff unlock           # Clears AGENT_LOCKDOWN when ready to resume
```

**Example output / what happens:**

```text
[LOCKDOWN ENGAGED] Scheduled runs and outbound staged actions are frozen (/Users/alex/CloudAgents/revops-watch/agent.config.env). Run 'liftoff unlock' to resume.

[UNLOCKED] Cleared AGENT_LOCKDOWN in /Users/alex/CloudAgents/revops-watch/agent.config.env. Run 'liftoff resume' when ready to restart scheduled runs.
```

## Part 3: Deep technical reference for security reviewers & AI agents (all 13 defense layers)

Engineering security teams conducting architecture reviews and AI coding agents auditing the repository can inspect each of LiftOff's 13 code-enforced boundaries directly by file path and exported symbol.

### Gate 1: Prompt-injection quarantine & read-only CLI sandboxes

1. **Per-batch cryptographic prompt-injection canary (`src/security/defense-layers.ts`):** Every untrusted inbound packet in `pipeline`, `hybrid`, and multi-agent `team` modes (plus shared `window.storage` Artifact form submissions) passes through `quarantineUntrustedSignal()`, wrapping content inside `<untrusted_signal_<nonce> role="untrusted_data_only">...</untrusted_signal_<nonce>>`. Spoofed `<system>`, `<developer>`, `<rubric>`, `</untrusted_signal>`, and `=== END RUBRIC ===` delimiters are neutralized to `[defanged-tag:...]` / `[defanged-rubric-delimiter]`, while `scanInboundPromptInjection()` flags instruction-override directives, `curl | sh` pipes, base64 decode pipes, and credential exfiltration prompts.
2. **Two-tier OS kernel sandboxes, subprocess secret stripping & SQL/MCP firewalls (`src/security/os-sandbox.ts`, `src/cli-runner/executor.ts`, `src/agent/connectors.ts`, `src/security/connector-guard.ts`):**
   - **Tier 1 (`bwrap`):** On Linux runners (`deploy/setup-runner-vm.sh` + `/etc/apparmor.d/bwrap-liftoff`), `wrapSpawnWithOsSandbox()` and `buildBwrapSandboxInvocation()` run all 19 child CLI providers inside unprivileged `bubblewrap` namespaces (`--ro-bind / / --dev /dev --proc /proc --tmpfs /run --tmpfs /tmp --unshare-pid --die-with-parent`), masking `$HOME` (`~/.ssh`, `~/.aws`, `~/.config/gcloud`, `~/.liftoff/mcp-vault`) with `tmpfs` and re-binding only the active CLI OAuth directory (`resolveCliAuthDirsToPreserve()`). Workspaces bind read-only in `read-only` mode, or mask `.env`, `.secrets.env`, `agent.config.env`, and `agent/secrets.vault.enc` with `/dev/null` and mount `.git/hooks` read-only in `workspace-write` mode. `deploy/run-agent-vm.sh` unlinks `/run/<slug>/id_ed25519` after `git fetch` and sets `LIFTOFF_UNLINK_ENV_FILE_ON_LOAD=true` so `/run/<slug>/agent.env` is unlinked before any LLM subprocess spawns.
   - **Tier 2 (`openshell`):** `generateOpenShellPolicyYaml()` and `writeOpenShellPolicyFile()` generate `agent/openshell-policy.yaml` (`OPENSHELL_TELEMETRY_ENABLED=false`) for **CNCF OpenShell** (`>= 4 GB` RAM & Linux `>= 6.2` Landlock ABI v3 `compatibility: hard_requirement`, `seccomp_unotify`, and L7 HTTPS egress filtering).
   - **Read-only CLI & path confinement:** `AGENT_SANDBOX` defaults to `read-only` (`--tools ""` on Claude, `-s read-only --ephemeral` on Codex, `--allowed-tools read_file,list_directory,glob,search_file_content` on Gemini); `inspectCommandSafety()` and `assertWorkspacePathConfined()` block `rm -rf /`, `mkfs`/`dd`, `curl | sh`, `..` traversal, symlink escapes, `.git/hooks`, and control-plane file writes.
   - **Subprocess secret stripping:** `buildSubscriptionSafeEnv()` strips paid LLM keys (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`), control-plane secrets (`UI_AUTH_TOKEN`, `S3_SECRET_ACCESS_KEY`, `REPLY_WEBHOOK_SECRET`, `INBOUND_WEBHOOK_SECRET`, `AGENT_MESH_SECRET`, `EXTERNAL_DB_URL`), vault keys (`LIFTOFF_VAULT_KEY`, `CREDENTIALS_DIRECTORY`), and SaaS tokens (`HUBSPOT_*`, `LINEAR_*`, `GMAIL_*`, `MS_GRAPH_*`, `SLACK_READ_TOKEN`, `CLOUDFLARE_API_TOKEN`). Parent-process connector calls scope credentials strictly via `withScopedVaultSecrets()`.
   - **SQL & MCP blast-radius firewall:** `assertReadOnlySqlQuery()`, `runSafeReadOnlySql()`, and `substituteSafeSqlCursor()` block multi-statement `;` queries, `INSERT`/`UPDATE`/`DELETE`/`DROP`/`ALTER`/`COPY`/`ATTACH`/`PRAGMA`, `FOR UPDATE`/`FOR SHARE`, and `pg_sleep`/`SLEEP`/`BENCHMARK`; pass DB passwords via `PGPASSWORD`/`MYSQL_PWD` (never `ps`-visible `argv`); enforce `default_transaction_read_only=on`, `statement_timeout=10000`, and `LIMIT 500`; and `inspectConnectorToolCall()` + `runStdioMcpFirewallProxy()` block destructive tools/GraphQL mutations, enforce `maxBulkItems: 10` and `maxBudgetDeltaPct: 20`, attach `computeActionIdempotencyKey()` (`liftoff-idem-<sha256>`), and trip circuit breakers after repeated `429`/`5xx` failures.

### Gate 2: Network egress allowlist & DNS-pinned SSRF firewall

3. **Outbound domain egress allowlist (`src/security/defense-layers.ts`):** Setting `AGENT_ALLOWED_EGRESS_HOSTS="api.github.com,slack.com,*.atlassian.net,*.turso.io"` in `agent.config.env` enforces `parseAllowedEgressHosts()` and `isHostAllowedByEgressPolicy()` so any outbound HTTP/HTTPS request to an unlisted host is rejected before opening a socket.
4. **DNS-resolved SSRF & cloud metadata firewall (`src/security/network-guard.ts`):** `assertSafeResolvedUrl()` and `safeExternalFetch()` inspect every outbound URL, resolved DNS `A`/`AAAA` address, and manual `30x` redirect hop (stripping `Authorization` headers across cross-origin redirects). Unconditionally blocks cloud metadata endpoints (`169.254.169.254`, `169.254.170.2`, `metadata.google.internal`, `100.100.100.200`, `fd00:ec2::254`, `[::ffff:169.254.169.254]`), DNS-rebinding domains resolving to metadata, RFC1918 private LANs, or `127.0.0.1` / `::1`, and local daemon ports (`11434` Ollama, `2375` Docker, `5432` Postgres, `6379` Redis, `22` SSH), reinforced on Linux runner VMs by `iptables -m owner --uid-owner agent` metadata packet drops.
5. **Loopback-only open-weight inference (`deploy/install-open-model.sh` & `src/security/audit.ts`):** Open-weight Ollama deployments bind `OLLAMA_HOST=127.0.0.1:11434` via `systemd` and fail Check #8 in `runSecurityAudit()` if bound to `0.0.0.0` or `[::]`.

### Gate 3: Fail-closed auth, null-origin Artifact isolation & VM privilege separation

6. **Fail-closed Streamable HTTP `/mcp` & proxy header verification (`src/server/serve.ts`, `src/mcp/server.ts`):** `GET`, `POST`, and `DELETE /mcp` return `401 Unauthorized` unless authenticated by constant-time `UI_AUTH_TOKEN` or verified IAP / Cloudflare Access headers (`UI_TRUST_PROXY_HEADERS=true` plus optional ES256/RS256 JWT verification via `UI_PROXY_JWT_PUBLIC_KEY` / `UI_IAP_AUDIENCE`), and return `404` when `UI_ENABLED=false` (unless `LIFTOFF_MCP_HTTP_ENABLED=true`). `UI_LOCAL_DEV_EMAIL` works strictly on loopback sockets (`127.0.0.1` / `::1`), and remote `/mcp` blocks host-level deploy/install tools while enforcing `assertWorkspacePathConfined()`.
7. **Null-origin `<iframe sandbox="allow-scripts">` Artifact isolation, CSRF & `/setup` gate (`src/server/artifact-host.ts`, `src/server/setup-wizard.ts`):** Hosted HTML/JSX/TSX Artifacts render inside `<iframe sandbox="allow-scripts">` (omitting `allow-same-origin` so untrusted JS executes in an opaque `null` origin and communicates only over an allowlisted `postMessage` bridge, unable to read cookies or call `/team/members` or `/actions/decide`). State-changing `POST`/`DELETE` routes reject `Sec-Fetch-Site: cross-site` and cross-origin / `Origin: null` browser requests. `/setup` remains strictly disabled unless `enableLocalSetupWizard: true` on `127.0.0.1` with loopback `Host` header verification.
8. **Root-owned runner binaries, anti-clickjacking CSP & auth rate limiting (`deploy/setup-runner-vm.sh`, `src/server/serve.ts`):** On cloud VMs, `/opt/<slug>` and `/usr/local/bin/<slug>-run` remain `root:root` (`0755`, non-writable by `agent`). HTTP responses set `X-Frame-Options: DENY`, `Content-Security-Policy: frame-ancestors 'none'; object-src 'none'; base-uri 'self'`, `X-Content-Type-Options: nosniff`, and `429` brute-force protection (`AuthFailureRateLimiter`).

### Gate 4: Encrypted vault, scrubbing gates & tamper-evident audit chain

9. **Cloud-agnostic zero-`.env` vault (`src/security/vault.ts`):** `setVaultSecrets()` writes `agent/secrets.vault.enc` (`EncryptedVaultEnvelope`, `liftoff.vault.v1`, `aes-256-gcm` with AAD-bound key names, `raw-key-256` or `scrypt-n16384-r8-p1`), unlocked via `macos-keychain` (`security`), `linux-secret-service` (`secret-tool`), `systemd-creds` (`$CREDENTIALS_DIRECTORY`), `docker-run-secrets` (`/run/secrets/liftoff_vault_key`), or `0600` `~/.config/liftoff/keys/<slug>.key`. `syncVaultToCloudProvider()` streams secrets strictly over `stdin` across all 12 targets: Cloudflare (`npx wrangler secret bulk`), AWS SSM `Standard` `SecureString` (`--cli-input-json file:///dev/stdin` + `/run/<slug>/agent.env` `tmpfs`), GCP Secret Manager, Azure `systemd-creds` / Key Vault, DigitalOcean, Linode, Hetzner, SSH Linux VMs (`/etc/credstore.encrypted/<slug>-vault-key.cred`), Fly.io (`flyctl secrets import`), Docker, Render, and Railway (`curl -K -`).
10. **Single-use HMAC `/reauth` links (`src/onboarding/reauth-links.ts`):** `issueSignedReauthLink()` (`liftoff auth-link <provider>`) mints 15-minute `HMAC-SHA256` single-use browser renewal links (`/reauth/<sessionId>`) backed by PKCE OAuth (`/oauth/start` -> `/oauth/callback`) and storage replay tracking (`409 Conflict` on reuse).
11. **Inbound secret scrubbing & `HOLD.md` outbound publication gate (`src/security/redact.ts`, `src/agent/collector.ts`, `src/storage/db.ts`):** `scrubSecrets()` redacts API keys, OAuth tokens, Slack/Discord webhooks, JWTs, and query tokens on ingest. Before `publishDatabaseToStorage()`, `db.scanForSecrets()` (`scanForLeakedSecrets()`) scans `runs`, `items`, `annotations`, `step_cache`, `kv_state`, `memory_entries`, `learned_rules`, `staged_actions`, `security_audit_log`, and all Team Brain tables (`canon_chunks`, `brain_entities`, `atomic_facts`, `decisions_and_verdicts`), writing `HOLD.md` and aborting cloud upload on any match.
12. **Tamper-evident SHA-256 `security_audit_log` (`src/storage/db.ts`, `src/security/audit.ts`):** Security events append to `security_audit_log` using the deterministic chain formula:
    ```text
    entry_hash = sha256(prev_hash | event_id | created_at | event_type | actor | summary | metadata_json)
    ```
    `db.verifySecurityAuditChain()` recomputes every link from genesis during `liftoff security-audit` and `liftoff verify-live` to detect row tampering or deletion.
13. **Platform-agnostic Draft-First Staging Twins (`src/security/draft-staging.ts`, `src/security/team-guardrails.ts`):** `evaluatePreToolUseHook()`, `inspectAndRewriteLivePublishCall()`, and `createStagedDraftTwin()` intercept live-publish flags (`status: "publish"`, `published: true`, `isDraft: false`, `state: "PUBLISHED"`) across `wordpress`, `webflow`, `shopify`, `hubspot-cms`, `ghost`, `contentful`, `strapi`, `notion`, `sheets`, and `generic-cms`, run `auditStagedContentQa()`, store `beforeRawSnapshot` in `kv_state` (`draft_staging_twins_v1`) for 1-click `Undo` (`undoExecutedAction()`), and resolve CMS auth tokens strictly at runtime from `liftoff vault` with zero credentials stored in SQLite.

## Part 4: Post-quantum & operational guardrail module specifications

Security reviewers and coding agents integrating directly with LiftOff's TypeScript runtime, HTTP API, or MCP server can reference the exact module exports, SQLite state keys, and protocol invariants below:

| Module | Key exports & SQLite state keys | Security & cryptographic invariants |
|---|---|---|
| **`src/security/pqc.ts`** (`GET /api/pqc`, MCP `liftoff_pqc`) | `inspectPqcCapabilities()`, `computeQuantumSafeDualDigest()`, `sealHybridPqcEnvelope()`, `openHybridPqcEnvelope()`, `signHybridPqcPayload()`, `verifyHybridPqcPayload()` | Combines ephemeral `X25519` ECDH + **NIST FIPS 203 `ML-KEM-768`** in `HKDF-SHA-512` (`info = "liftoff.pqc.kem.v1"`) for AAD-bound `AES-256-GCM` envelopes (`liftoff.pqc.kem.v1`), zeroizing intermediate buffers. Signs dual digests (`liftoff.pqc.sig.v1\n<sha384>\n<sha3_256>`) with `Ed25519` + **NIST FIPS 204 `ML-DSA-65`** (`hybrid-ml-dsa-65-ed25519`), probes **FIPS 205 `SLH-DSA-SHA2-128s`**, blocks suite-downgrade attacks, and falls back cleanly on OpenSSL 3.0 to 3.4. |
| **`src/security/outbox-quarantine.ts`** (`liftoff outbox`) | `resolveOutboxQuarantinePolicy()`, `inspectExternalOutboxQuarantine()`, `stageQuarantinedOutboxAction()`, `DEFAULT_OUTBOX_CONFIDENTIAL_TERMS` | Compares `to`, `cc`, `bcc`, and `attendees` against `ORG_INTERNAL_DOMAINS` (falling back to domains in `UI_ADMIN_EMAILS`), detects external Slack Connect (`is_ext_shared`, `is_shared`, `#ext-*`, `#client-*`), scans copy against confidential agency/margin/churn terms + `OUTBOX_CONFIDENTIAL_TERMS`, rewrites to `isDraft: true` / `sendImmediately: false`, and stages in `/actions` with `EXTERNAL CLIENT` / `CONFIDENTIAL TERM` badges. |
| **`src/security/sheet-guard.ts`** (`PreToolUse` & `staging`) | `inspectSheetWriteFormulaSafety()`, `rewriteRangeToDraftTab()` | Inspects Google Sheets, Excel 365, Airtable, and Smartsheet writes across both cell maps (`existingCells`) and 2D value grids (`existingGrid`), blocks overwriting existing `=...` formula cells (`=SUMIFS(...)`, `=XLOOKUP(...)`), and rewrites target ranges idempotently to `'<Tab Name> (Draft Preview)'`. |
| **`src/agent/trust-dial.ts`** (`GET /api/trust-dial`, `POST /team/trust-dial`, MCP `liftoff_trust_dial`) | `loadTrustDialState()`, `setTrustDialStage()`, `recordTrustItemReview()`, `evaluateTrustModeExecutionGate()`, `kv_state`: `trust_graduation_dial_v1` | Enforces 3-stage autonomy (`shadow` -> `approval` -> `autopilot` via `AGENT_TRUST_MODE`). Computes `readyForNextStage` once `>=10` human-reviewed items across `>=3` distinct runs achieve `>=90%` (`0.9`) `match` agreement; even in `autopilot`, external client targets, live CMS publishes, and cap-exceeding writes still stage in `/actions`. |
| **`src/server/client-share.ts`** (`GET /share/:token`, `liftoff share-link`) | `issueClientShareLink()`, `listClientShareLinks()`, `revokeClientShareLink()`, `kv_state`: `client_share_links_v1` | Issues `shr_<shareId>.<secret>` tokens (`1` to `90` day TTL, default `7`), persists only `sha256(rawToken)` (`tokenHmacSha256`), verifies tokens with `crypto.timingSafeEqual` (`404` unknown, `410 Gone` expired/revoked), filters latest run strictly to `clientScope`, strips `raw` payloads, internal notes, `RUBRIC.md`, and cost metadata, and serves zero-JS HTML with `X-Robots-Tag: noindex, nofollow` and `Referrer-Policy: no-referrer`. |
