# Security Policy

LiftOff (`@tntgrowth/liftoff`) executes autonomous and human-approved AI workflows against production clouds, data warehouses, and SaaS APIs. We treat security boundaries as code invariants verified on every commit rather than optional prompt instructions.

## Supported Versions

LiftOff is currently in **Public Beta (`0.9.x-beta`)**. Security patches land on `main` and the latest `0.9.x-beta` release line.

| Version | Supported |
|---|---|
| `0.9.x-beta` (`main`) | Yes |
| `< 0.9.0-beta.1` | No (upgrade to `0.9.0-beta.1+`) |

## Reporting a Vulnerability

**Do not open a public GitHub issue for suspected security vulnerabilities.**

Report vulnerabilities privately through GitHub Security Advisories:

- **Private Advisory Portal:** <https://github.com/tntengineering/liftoff/security/advisories/new>

Include a minimal reproduction, affected command or HTTP route, and expected vs. actual security boundary behavior. We acknowledge reports within 48 hours and coordinate a fix and advisory credit before public disclosure.

## What security reports cover

`liftoff security-audit` checks a local workspace. `liftoff verify-live` uses a temporary server for its HTTP checks. A passing result from either command leaves VM controls and cloud permissions unverified.

Run `liftoff evidence` on each host to see the last controls LiftOff observed. A separate, signed review can document cloud permissions, key custody, rotation and revocation. The [deployment evidence guide](docs/CONTROL_EVIDENCE.md) explains what each record proves and when it needs updating.

## Runtime controls

1. **Per-Batch Cryptographic Prompt-Injection Quarantine (`src/security/defense-layers.ts`):** Wraps untrusted external signals in nonce-keyed `<untrusted_signal_<nonce>>` XML envelopes, defangs delimiter breakouts, and flags override or exfiltration payloads.
2. **Two-Tier OS Kernel Sandbox, Subprocess Secret Stripping & Universal Connector/DB Firewall (`src/security/os-sandbox.ts`, `src/cli-runner/executor.ts`, `src/security/connector-guard.ts`):** Defaults `AGENT_SANDBOX` to `read-only` (`--tools ""` / `-s read-only --ephemeral` / Gemini read-only tool allowlist), wraps Linux child CLIs in a zero-RAM `bubblewrap` (`bwrap`) mount/PID/`tmpfs` namespace (`AGENT_SANDBOX_DRIVER="auto"`, masking `/run` secrets, `~/.ssh`, `~/.aws`, `~/.config/gcloud`, and `.secrets.env` while unlinking ephemeral `/run/<slug>/agent.env` immediately after startup) with an opt-in CNCF **OpenShell** (`ai-openshell/openshell`) Landlock ABI v3 + `seccomp_unotify` + L7 egress proxy tier (`liftoff sandbox set openshell`, gated behind `>= 4 GB` RAM & Linux `>= 6.2` or remote `OPENSHELL_GATEWAY_URL`), strips LLM billing keys and control-plane/OAuth/telemetry credentials from child agent processes, enforces single-statement read-only SQL (`assertReadOnlySqlQuery` blocking DDL/DML, `FOR UPDATE` row locks, and `pg_sleep`/`SLEEP` DoS) with zero-`argv` `PGPASSWORD`/`MYSQL_PWD` credential isolation and server-side `statement_timeout` + `LIMIT 500` caps, blocks second-order `{{cursor}}` SQL injection, and wraps third-party `stdio` MCP servers (`liftoff db-guard wrap-mcp`) to block destructive `delete_*`/`drop_*`/`refund_*` calls and stage mutating or high-delta spend calls in `/actions` with `Idempotency-Key` replay locks.
3. **Outbound Domain Egress Allowlist (`AGENT_ALLOWED_EGRESS_HOSTS`):** Restricts outbound HTTP/HTTPS sockets to explicitly approved domains and wildcard subdomains when configured.
4. **DNS-Resolved SSRF & Cloud Metadata Firewall (`src/security/network-guard.ts`):** Resolves `A`/`AAAA` records on every request and redirect hop, blocking cloud metadata IPs (`169.254.169.254`, `metadata.google.internal`, `fd00:ec2::254`), RFC1918 private LANs, loopback daemons, and DNS-rebinding domains.
5. **Loopback-Only Open-Weight Inference (`127.0.0.1:11434`):** Binds VM-local Ollama services strictly to loopback interfaces.
6. **Fail-Closed `/mcp` & Constant-Time Bearer Auth (`src/server/serve.ts`, `src/mcp/server.ts`):** Remote Streamable HTTP `/mcp` fails closed (`401 Unauthorized`) unless authenticated by constant-time `UI_AUTH_TOKEN` comparison or verified IAP / Cloudflare Access JWT headers, and confines file paths to registered workspaces.
7. **Null-Origin `<iframe sandbox="allow-scripts">` Artifact Isolation & CSRF Protection:** Renders custom HTML/React Artifacts inside opaque null-origin sandboxes without `allow-same-origin` and rejects cross-site state-changing `POST`/`DELETE` requests.
8. **Root-Owned Runner Binaries & Emergency Lockdown (`liftoff lockdown`):** Keeps `/opt/<slug>` root-owned (`0755`) on Linux runner VMs and provides a 1-command kill switch (`liftoff lockdown`) that halts scheduled runs and outbound staged actions immediately.
9. **Zero-`.env` AES-256-GCM Vault, OS Keychain & RAM `tmpfs` (`src/security/vault.ts`):** Encrypts local secrets with AAD-bound AES-256-GCM (`agent/secrets.vault.enc`), stores keys in macOS Keychain / Linux Secret Service, and syncs secrets over `stdin` (`0` CLI-arg leaks) into RAM-only `tmpfs` or cloud KMS across GCP, AWS, Cloudflare, Azure, DigitalOcean, Linode, Hetzner, Fly.io, Render, Railway, and Docker.
10. **Single-Use HMAC `/reauth` Renewal Links:** Issues 15-minute single-use PKCE renewal links (`409 Conflict` on replay).
11. **Third-Party `SKILL.md` Scanner & `HOLD.md` Outbound Secret Gate (`src/onboarding/skills-manager.ts`, `src/storage/db.ts`):** Scans external `SKILL.md` bundles for prompt injection and credential exfiltration prior to install, and scans every SQLite table (`runs`, `items`, `annotations`, `eval_cases`, `staged_actions`, and Team Brain tables) before cloud upload.
12. **Tamper-Evident SHA-256 `security_audit_log`:** Chains security events with genesis-linked SHA-256 digests verified by `liftoff security-audit` and `liftoff verify-live`.
