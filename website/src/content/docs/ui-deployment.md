---
title: Portable UI & HTTP API reference
description: Deploy the zero-secret team UI across Cloud Run, Cloudflare, AWS, Azure, VPS, or headless mode, and integrate every browser, preview, share-link, PQC, and JSON API route.
---

Typical AI agent dashboards keep LLM tokens, database write credentials, and SaaS API keys inside the web server process, meaning a single exposed web route risks a full credential leak. LiftOff's web UI (`src/server/serve.ts`) holds **zero LLM credentials and zero external SaaS API keys**: it reads pre-scrubbed `db/agent.db` snapshots from object storage and writes human decisions (`annotations/*.json`, `actions/decisions/*.json`, `status/trigger.json`) as append-only objects.

Use this page when choosing where to host the multiplayer team UI (or running headless with `--no-ui`), configuring Google IAP / Cloudflare Access / Bearer token authentication, sharing client-safe links (`GET /share/:token`), or building custom Next.js and Astro frontends against LiftOff's JSON API.

## Provisioning hosts (UI or headless)

Deploy the runner and web UI together on `$0.00/mo` scale-to-zero cloud tiers, co-host on a Linux VPS, or pass `--no-ui` (`UI_ENABLED=false`) when your team prefers working purely through Slack, Microsoft Teams, and MCP:

| Host | Unified CLI command | Storage & auth |
|---|---|---|
| **Headless (no UI)** | `liftoff deploy -c gcp --no-ui` | Runner + Slack/Teams/webhook alerts only |
| **Google Cloud** | `liftoff deploy -c gcp` | `$0.00/mo` free `e2-micro` + GCS + Cloud Run IAP |
| **Cloudflare** | `liftoff deploy -c cloudflare` | `$0.00/mo` zero-egress R2 + Containers + Cloudflare Access |
| **AWS Lightsail** | `liftoff deploy -c aws` | `$0.00/mo` 90-day free `micro_3_0` Ubuntu 24.04 + S3/SSM |
| **Microsoft Azure** | `liftoff deploy -c azure` | `$0.00/mo` 12-mo free `Standard_B1s` Ubuntu 24.04 + NSG |
| **DigitalOcean** | `liftoff deploy -c digitalocean --allow-paid` | `$6.00/mo` Ubuntu 24.04 Droplet + Spaces S3 or local SQLite |
| **Linode (Akamai)** | `liftoff deploy -c linode --allow-paid` | `$5.00/mo` Nanode 1 GB Ubuntu 24.04 + Object Storage S3 |
| **Hetzner Cloud** | `liftoff deploy -c hetzner --allow-paid` | `~$4.50/mo` CX22 4 GB Ubuntu 24.04 + local/S3 SQLite |
| **Fly.io** | `liftoff deploy -c fly --allow-paid` | `~$3.19/mo` Fly Machines + Tigris S3 + Token or Access auth |
| **Any SSH Linux VPS** | `liftoff deploy -c ssh --target root@YOUR_SERVER_IP` | Existing Ubuntu/Debian server (`systemd`) |
| **Docker Compose** | `liftoff deploy -c docker` | Coolify, Portainer, Railway, Render, or home lab |

**Plain-English Chat Prompt (Claude, Codex, Gemini, Antigravity, or Cursor):**

```text
Deploy my agent's stateless UI and R2 state bucket to Cloudflare on the $0.00/mo free tier behind Cloudflare Access, and issue a 7-day read-only share link scoped to client "acme".
```

**CLI commands, flags, and sample output:**

```bash
# Deploy runner + Zero-Trust UI to Cloudflare ($0.00/mo R2 + Access) or start locally:
liftoff deploy -c cloudflare
liftoff serve --port 8080

# Create or revoke a time-bounded, client-safe scoped share link (/share/:token):
liftoff share-link create --client acme --name "Acme Weekly Brief" --ttl 7
liftoff share-link list
```

```text
[OK] Issued Client-Safe Scoped Share Link (id=shr-9f21a, client="acme", expires in 7 days):
  URL: https://my-agent.workers.dev/share/lfs1_9f21a...
  Scope: Strips internal operator notes, cost ledgers, and non-"acme" items.
```

## Zero-SDK S3 / R2 storage configuration

When decoupling a stateless UI container (Cloud Run, Fly.io, Render, Railway) from a background VM runner without Google Cloud Storage, point `STORAGE_BACKEND=s3` at Cloudflare R2, AWS S3, DigitalOcean Spaces, or Tigris. `src/storage/s3.ts` signs SigV4 requests using built-in `node:crypto` (`0` AWS SDK packages):

```ini
STORAGE_BACKEND=s3
S3_ENDPOINT=https://<account-id>.r2.cloudflarestorage.com
S3_REGION=auto
S3_BUCKET=my-agent-state
```

Store `S3_ACCESS_KEY_ID` and `S3_SECRET_ACCESS_KEY` in `liftoff vault` (`liftoff vault set S3_SECRET_ACCESS_KEY --sync`) rather than plaintext `.env` files.

## Authentication modes (`UI_AUTH_MODE`)

Every browser and `/api/*` route (except unauthenticated container probes `/livez`, `/healthz`, `/readyz`, HMAC-verified webhooks, and token-scoped `/share/:token` or `/reauth/:token` links) enforces authentication plus brute-force rate limiting (`429`) and `X-Frame-Options: DENY` / `CSP frame-ancestors 'none'` anti-clickjacking headers:

- **`iap`:** Verifies Google Cloud Identity-Aware Proxy headers (`X-Goog-Authenticated-User-Email`) and maps teammates to `Editor` or read-only `Viewer` roles in `/team`.
- **`cloudflare-access`:** Verifies `Cf-Access-Authenticated-User-Email` behind Cloudflare Zero Trust (`<= 50` seats free).
- **`token`:** Protects browser routes via HTTP Basic Auth and JSON API routes via `Authorization: Bearer <UI_AUTH_TOKEN>` using constant-time comparison.

**Plain-English Chat Prompt:**

```text
Configure token authentication for our self-hosted Docker UI, store UI_AUTH_TOKEN in the encrypted vault, and verify /readyz and /api/status.
```

**CLI commands:**

```bash
liftoff vault set UI_AUTH_TOKEN --sync
curl -fsS http://127.0.0.1:8080/readyz
curl -fsS -H "Authorization: Bearer $UI_AUTH_TOKEN" http://127.0.0.1:8080/api/status
```

## Complete HTTP UI & JSON API route table

Both human operators and AI coding agents building custom dashboards (Next.js, Astro, Retool, or internal portals) can rely on the complete route contract served by `src/server/serve.ts`:

### Health probes & public token-scoped portals

| Method & route | Auth | Purpose |
|---|---|---|
| `GET /livez` | Public probe | Lightweight process liveness check (`200 OK`) for container orchestrators. |
| `GET /healthz` | Public probe | Health check reporting server uptime, slug, and storage adapter kind. |
| `GET /readyz` | Public probe | Readiness probe verifying storage/SQLite reachability and lockdown status before routing traffic. |
| `GET /share/:token` | Signed share token | Client-safe, time-bounded read-only briefing scoped to one client tag, stripped of internal notes and other clients' rows. |
| `GET /reauth/:token` & `POST /api/reauth/:id/complete` | Single-use 15m HMAC | Tap-to-reauthenticate browser portal for renewing expired Claude/Codex/Gemini or OAuth sessions from Slack/Teams without SSH. |
| `GET /setup` & `POST /setup/*` | Loopback `127.0.0.1` only | Optional local Setup Studio (`npm run setup`). Strictly returns `404` on cloud deployments (`enableLocalSetupWizard: false`). |

### Browser UI consoles

| Method & route | Role | Purpose |
|---|---|---|
| `GET /` | Viewer / Editor | Renders hosted custom Artifact (`window.__LIFTOFF_DATA__`) or native Overview console (`?chromeless=1`, `?native=1`, `?refresh=1`). |
| `GET /items` & `GET /items/:id` | Viewer / Editor | Filterable evaluated signals explorer (`?q=`, `?priority=`, `?action_only=1`, `?mine=1`, `?format=csv`) and per-item citation/history view. |
| `GET /actions` | Viewer / Editor | Human-approval queue displaying Plain-English Impact Receipts, `EXTERNAL CLIENT` / `CONFIDENTIAL TERM` badges, and rollback controls. |
| `GET /actions/:id/preview` | Viewer / Editor | Zero-JS side-by-side **Before vs. After** visual draft preview and Pre-Publish QA findings for CMS, storefront, and spreadsheet Staging Twins. |
| `GET /team` | Viewer / Editor | Multiplayer workspace: `Editor`/`Viewer` member invites, versioned Shared Playbook, 3-Stage Trust Graduation Dial, and Scoped Share Links. |
| `GET /agents` | Viewer / Editor | Fleet health, live `/cost` breakdown, multi-account failover chain, cross-cloud peers, and Org Seat & Protected Deliverable Ledger. |
| `GET /memory` | Viewer / Editor | Compacted cross-run SQLite memory summary and proposed or active learned rules. |

### JSON read APIs (`Authorization: Bearer <UI_AUTH_TOKEN>`, IAP, or Access)

| Method & route | Purpose |
|---|---|
| `GET /api/status` | Runner health, storage generation/ETag, pause/lockdown flags, and latest run summary. |
| `GET /api/runs` & `GET /api/runs/:runId` | Historical run records and evaluated items for a specific `runId`. |
| `GET /api/data` | Combined snapshot payload mirroring `window.__LIFTOFF_DATA__` for custom React/Next.js/Astro frontends. |
| `GET /api/actions` | Pending, executed, dismissed, and undone staged actions (`StagedActionRecord[]`). |
| `GET /api/staging-twins` | Draft-First Staging Twin records (`DraftStagingTwinRecord[]`), Pre-Publish QA reports, and diff blocks. |
| `GET /api/org-guardrails` | Enrolled org guardrail seats, `PreToolUse` allow/block/stage events, and dual-hashed Protected Deliverable Saves. |
| `GET /api/trust-dial` | Current 3-Stage Trust Graduation Dial state (`shadow`, `approval`, or `autopilot`), match accuracy streak, and graduation eligibility. |
| `GET /api/pqc` | Post-Quantum & CNSA 2.0 capability matrix (`ML-KEM-768`, `ML-DSA-65`, `SHA-384`, `SHA3-256`, active hybrid suites, and OpenSSL version). |
| `GET /api/cost` & `GET /api/roi` | Live monthly infrastructure cost estimate and factual weekly ROI / cache-savings / signal-acceptance ledger (`?days=7`). |
| `GET /api/watchdog` | Watchdog health report, missed-schedule detection, and free-tier RAM headroom warnings. |
| `GET /api/memory` & `GET /api/team` | Cross-run memory + learned rules JSON, and team members / playbook / share-link state. |
| `GET /api/brain` | Queries the Two-Plane Hybrid Team Brain (`canon_chunks` + `[CANON \| LIVE \| INFERENCE]` `atomic_facts` filtered by viewer ACL). |
| `GET /api/blueprints` & `GET /api/autopilot` | Curated `.liftoff.json` blueprint catalog and 1-click browser deploy / `/mcp` connection bundle. |

### Mutations, Web AI `/mcp`, OpenAPI & signed webhooks

| Method & route | Auth | Purpose |
|---|---|---|
| `POST /trigger` & `POST /pause` | Editor + CSRF check | Queues an immediate cloud run (`status/trigger.json`) or toggles `AGENT_PAUSED`. |
| `POST /annotations` | Editor + CSRF check | Appends operator overrides, notes, and `@owner` assignments without locking the runner DB. |
| `POST /actions/decide` | Editor + CSRF check | Approves or dismisses a staged action (`approve` / `dismiss`), executing approved webhooks or promoting Staging Twins. |
| `POST /actions/undo` | Editor + CSRF check | Reverts an executed action using the saved `beforeSnapshot` in `action_undo_ledger_v1` (respects emergency lockdown & SSRF guards). |
| `POST /agents/action` | Editor + CSRF check | Fleet controls: add co-hosted agent, switch failover account, resume checkpoint, or manage cross-cloud peers. |
| `POST /team/trust-dial`, `/team/share-link`, `/team/members`, `/team/playbook`, `/team/view` | Editor + CSRF check | Updates the 3-Stage Trust Dial, issues/revokes `/share/:token` links, manages team roles, saves Playbook versions, or remixes views. |
| `GET\|POST\|DELETE /api/artifact-storage` | Viewer (`GET`) / Editor | Persistent key-value backend for hosted Claude Artifacts calling `window.storage.get/set`. |
| `POST /api/brain` | Editor + CSRF check | Records verified `atomic_facts` or entity updates into the shared Team Brain. |
| `POST /mcp` & `GET /.well-known/oauth-protected-resource` | Bearer / OAuth 2.1 | 41-tool Streamable HTTP MCP endpoint for `claude.ai`, ChatGPT Web, xAI Grok, Meta Muse, Devin, and Cursor. |
| `GET /openapi.json` | Bearer / Access | OpenAPI 3.1 specification for ChatGPT Custom GPT Actions and Microsoft Copilot Studio. |
| `POST /api/webhooks/inbound/:id` | `HMAC-SHA256` / Stripe / Slack | Verifies cryptographic webhook signatures, runs `$0` tier-zero wakeup filtering (`?trigger=1`), and queues scrubbed events. |
| `POST /api/webhooks/reply` | `REPLY_WEBHOOK_SECRET` / Slack / Teams | Two-way chat & email handler for `"Approve act-..."`, `"Undo act-..."`, `"Assign ... to @name"`, `"Run now"`, and `[intake]` briefs. |
| `POST /api/bridges/claude-duet`, `/dots`, `/openbot` | Bridge signature / Bearer | Bidirectional state bridges for Claude Duet, OpenAI Dots, and OpenBot workspaces. |
| `GET /api/mesh/state` & `POST /api/mesh/dispatch` | `X-Liftoff-Mesh-Signature` | `HMAC-SHA256` signed cross-cloud agent-to-agent state sync and task handoff. |

**Plain-English Chat Prompt:**

```text
Query /readyz, /api/trust-dial, /api/org-guardrails, /api/staging-twins, and /api/pqc on our agent server, and show me how to undo action act-204 via POST /actions/undo.
```

**CLI & `curl` examples with sample output:**

```bash
# Inspect readiness, Post-Quantum suites, Trust Dial stage, Staging Twins, and Org Guardrails:
curl -fsS https://agent.example.com/readyz
curl -fsS -H "Authorization: Bearer $UI_AUTH_TOKEN" https://agent.example.com/api/pqc
curl -fsS -H "Authorization: Bearer $UI_AUTH_TOKEN" https://agent.example.com/api/trust-dial
curl -fsS -H "Authorization: Bearer $UI_AUTH_TOKEN" https://agent.example.com/api/staging-twins
curl -fsS -H "Authorization: Bearer $UI_AUTH_TOKEN" https://agent.example.com/api/org-guardrails

# Revert an approved action over JSON API (equivalent to replying "Undo act-204" in Slack):
curl -fsS -X POST https://agent.example.com/actions/undo \
  -H "Authorization: Bearer $UI_AUTH_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"actionId":"act-204","reason":"Revert budget cap test"}'
```

```json
{
  "ready": true,
  "lockdown": false,
  "activeKemSuite": "hybrid-ml-kem-768-x25519",
  "activeSignatureSuite": "hybrid-ml-dsa-65-ed25519",
  "trustDialStage": "approval"
}
```
