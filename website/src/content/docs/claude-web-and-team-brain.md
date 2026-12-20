---
title: Web AI (/mcp), Zero-Knowledge Proxy & Team Brain
description: Connect claude.ai, ChatGPT, xAI Grok, Meta Muse, Devin, and Gemini via Streamable HTTP /mcp, migrate Git Markdown company brains cleanly, and isolate OAuth 2.1 MCP tokens.
---

Marketing, revenue, and operations teams spend their day inside **`claude.ai` Web**, **ChatGPT**, **xAI Grok**, and **Meta Muse**, not inside an SSH terminal. Security engineers reviewing those workflows need OAuth token isolation, deterministic caching, and auditable memory before approving 24/7 access to production SaaS tools.

LiftOff connects both sides in one deployment: teammates launch a shared cloud desk in a browser and attach it to `claude.ai`, ChatGPT, Grok, Meta Muse, or Devin via **Streamable HTTP `/mcp`**, `liftoff-mcp-proxy` isolates SaaS, CRM, and design OAuth credentials inside a zero-knowledge loopback vault, and a **Two-Plane Team Brain** (`liftoff brain migrate`) separates Git-reviewed playbooks from consensus-gated live client context.

## Why teams outgrow single-player scheduled prompts

**Claude Routines** and **ChatGPT Tasks** work well for personal reminders, but they run inside a single person's chat account. Once two or more teammates collaborate on campaign monitoring, pipeline triage, or release checks, single-player scheduled prompts create duplicate work and blind spots:

| Capability | Claude Routines & ChatGPT Tasks | One Shared LiftOff Team Brain |
|---|---|---|
| **Visibility & ownership** | Output stays inside one user's private chat thread; teammates cannot claim or resolve items | Shared state across `claude.ai` Web, ChatGPT Web, Slack, Microsoft Teams, and the LiftOff UI with `@owner` claims |
| **Unchanged-data prompt spend** | Re-reads and re-summarizes identical payloads on every schedule tick, draining usage quotas | **`$0` delta skips:** `SHA-256` cursor diffs and `step_cache` skip unchanged records at zero prompt cost (`estimatedPromptsUsed: 0`) |
| **Rate limits & vendor outages** | Stops completely when one personal seat hits a `429` window or a single model provider degrades | **Cross-vendor failover:** cascades across 2 to 4+ seats (`Claude -> Codex -> Gemini -> Ollama`) from saved SQLite checkpoints |
| **OAuth & MCP credentials** | Each teammate links separate personal OAuth sessions that go offline or collide on refresh | Connected once through `liftoff-mcp-proxy` with OAuth 2.1 Dynamic Client Registration and zero raw Bearer exposure |
| **Team memory & corrections** | Edits in today's thread are forgotten by tomorrow's scheduled prompt | **Two-Plane Team Brain:** Git `.md` `canon_chunks` + `[CANON \| LIVE \| INFERENCE]` `atomic_facts` with a 2-Model Consensus Gate |
| **Billing & host lock-in** | Consumes personal chat quota on routine background noise | `$0.00` per-token API bills (`buildSubscriptionSafeEnv`) on a `$0.00/mo` Always-Free cloud VM across 10 clouds |

### How `$0` delta skips and cross-vendor failover protect daily quotas

1. **Zero-prompt delta skips:** Before waking any LLM, LiftOff's collector computes deterministic `SHA-256` digests over inbound connector cursors and active `agent/RUBRIC.md` rules. When HubSpot deals, ad-spend metrics, or Canva campaign folders have not changed since the prior tick, LiftOff records a verified `step_cache` hit and exits at `$0` prompt spend without touching your Claude or ChatGPT usage window.
2. **Automatic cross-vendor bounce-back:** If a spiky morning campaign push exhausts Seat 1 on Claude, LiftOff's [multi-account failover chain](/liftoff/subscriptions-and-failover/) resumes from the exact SQLite batch checkpoint on Seat 2, OpenAI Codex, Google Gemini, or a local open-weight Ollama model on the same VM, then bounces back automatically once Seat 1's window resets.

## Browser setup & Streamable HTTP `/mcp`

Marketers, revenue leads, and ops teams can launch a 24/7 cloud desk on any supported cloud provider and wire it into `claude.ai` Web, ChatGPT, or Grok in under three minutes without editing `.env` files.

### 1. Launch your cloud desk in a browser

1. Open your organization's LiftOff browser launcher (or local browser Setup Studio) and choose a plain-English Starter Recipe such as **Paid Media Command Desk**, **Creative & Search Audit**, or **Morning VIP Inbox**, or paste a `.liftoff.json` blueprint URL.
2. Sign in with Google Workspace, Cloudflare Access, or your existing AI subscription in the browser. LiftOff provisions (or co-hosts at `$0.00/mo` incremental server spend) your cloud runner with the free-tier billing failsafe enabled.
3. Copy the HTTPS MCP endpoint printed on your confirmation card: `https://<your-vm>/mcp`.

### 2. Connect `claude.ai`, ChatGPT, xAI Grok, Meta Muse & Gemini

Alongside the local stdio server (`liftoff mcp`), LiftOff serves the 2026 MCP **Streamable HTTP** transport (`https://<your-vm>/mcp`) plus an **OpenAPI 3.1** action schema (`https://<your-vm>/openapi.json`), so every major online AI assistant shares one live Team Brain:

| Online AI Client | Transport | Where to Paste Your LiftOff Endpoint |
|---|---|---|
| **`claude.ai` Web & Mobile** (Pro, Max, Team, Enterprise) | Streamable HTTP `/mcp` | `Settings -> Connectors -> Add custom connector -> https://<your-vm>/mcp` (or `Organization settings -> Connectors` once for the whole workspace) |
| **ChatGPT Web & Custom GPTs** | Streamable HTTP `/mcp` + OpenAPI 3.1 | `Settings -> Connectors -> https://<your-vm>/mcp`, or inside Custom GPT Builder `Configure -> Actions -> Import from URL -> https://<your-vm>/openapi.json` |
| **xAI Grok Web & Grok Build CLI** | Streamable HTTP `/mcp` | `grok.com/connectors -> New Connector -> Custom -> https://<your-vm>/mcp` (or `grok mcp add liftoff --transport http --url https://<your-vm>/mcp`) |
| **Meta Muse App & Muse Code CLI** | Streamable HTTP `/mcp` | `Meta Muse -> Settings -> Connectors -> Custom Connector -> https://<your-vm>/mcp` (or `streamable_http` in `~/.config/muse/settings.json`) |
| **Google Gemini, Perplexity & OpenBot** | Streamable HTTP `/mcp` + Webhook Bridge | Register `https://<your-vm>/mcp` or connect bidirectional webhooks via `liftoff connect openbot` |

<div class="runtime-tabs" data-runtime-tabs>
  <div class="rt-bar" role="tablist" aria-label="Choose chat or CLI runtime">
    <button type="button" class="rt-tab" role="tab" data-rt="chat" aria-selected="true">Chat / claude.ai</button>
    <button type="button" class="rt-tab" role="tab" data-rt="node" aria-selected="false">npx</button>
    <button type="button" class="rt-tab" role="tab" data-rt="python" aria-selected="false">Python</button>
    <button type="button" class="rt-tab" role="tab" data-rt="go-rust" aria-selected="false">Go / Rust</button>
  </div>
  <div class="rt-panel" data-rt="chat"><pre><code>1. In claude.ai Web, open Settings -&gt; Connectors -&gt; Add custom connector
2. Enter: https://&lt;your-vm&gt;/mcp and finish browser OAuth sign-in
3. Ask in chat:
   "Pull today's urgent Paid Media briefing, assign act-108 to @maya, and skip unchanged HubSpot rows."</code></pre></div>
  <div class="rt-panel" data-rt="node" hidden><pre><code># Launch the cloud runner on your preferred cloud (gcp, cloudflare, aws, azure, hetzner, digitalocean):
npx --yes @tntgrowth/liftoff deploy -c &lt;cloud&gt; --enable-mcp-http

# Inspect active Streamable HTTP /mcp health, TLS origin policy, and OAuth metadata:
npx --yes @tntgrowth/liftoff mcp status --url https://&lt;your-cloud-host&gt;/mcp</code></pre></div>
  <div class="rt-panel" data-rt="python" hidden><pre><code>uvx --from git+https://github.com/tntengineering/liftoff liftoff deploy -c &lt;cloud&gt; --enable-mcp-http
uvx --from git+https://github.com/tntengineering/liftoff liftoff mcp status --url https://&lt;your-cloud-host&gt;/mcp</code></pre></div>
  <div class="rt-panel" data-rt="go-rust" hidden><pre><code># Go (~4 MB static binary): go install github.com/tntengineering/liftoff/cmd/liftoff@latest
# Rust (pure std binary):  cargo install --git https://github.com/tntengineering/liftoff
liftoff deploy -c &lt;cloud&gt; --enable-mcp-http
liftoff mcp status --url https://&lt;your-cloud-host&gt;/mcp</code></pre></div>
</div>

### Transport security on `https://<your-vm>/mcp`

- **OAuth 2.1 + PKCE `S256` gate:** Unauthenticated requests to `/mcp` return `401 Unauthorized` with RFC 9728 Protected Resource Metadata; tokens map callers to LiftOff `Editor` or read-only `Viewer` roles.
- **DNS-rebinding & SSRF guards:** Validates `Origin` and `Host` headers on every Streamable HTTP POST/GET and enforces `assertSafeExternalUrl()` (`169.254.169.254` and private RFC 1918 ranges blocked).
- **Outbound secret & injection scrub:** Every `/mcp` tool response passes `scanForLeakedSecrets()` and `scanInboundPromptInjection()` before frames stream back to `claude.ai` or ChatGPT Web.

## Sharing OAuth & SaaS MCP connectors 24/7 with `liftoff-mcp-proxy`

Teams frequently connect remote MCP servers (CRM, issue trackers, analytics, docs, or design tools) on one person's laptop using a desktop AI client, then discover two failure modes when trying to run workflows 24/7 for the whole team:

1. **macOS Keychain refresh-token collisions:** Local MCP wrappers (`mcp-remote` and desktop OAuth helpers) store rotating, single-use OAuth refresh tokens inside one person's macOS Keychain. Copying that credential to a cloud VM (or across two teammates' machines) triggers a refresh race: the moment the cloud VM rotates the token at 2:00 AM, the laptop's Keychain token is revoked, breaking local Claude Desktop the next morning. Leaving the connector on the laptop alone stops every scheduled check as soon as the lid closes.
2. **Raw Bearer exposure to LLM context and logs:** Wiring `Authorization: Bearer ...` tokens into `.mcp.json` environment blocks or tool arguments risks leaking live SaaS credentials into model prompts, tool error traces, or exported `.liftoff.json` blueprints.

`liftoff-mcp-proxy` eliminates both failure modes by combining **OAuth 2.1 Dynamic Client Registration** with a **zero-knowledge loopback vault**:

| Threat or failure mode | Standard local `.mcp.json` / copied tokens | `liftoff-mcp-proxy` zero-knowledge vault |
|---|---|---|
| **Laptop sleep & Keychain rotation** | Shares one user's macOS Keychain grant; rotating tokens revoke each other | **OAuth 2.1 Dynamic Client Registration (RFC 7591):** registers an independent cloud `client_id` and refresh chain that never touches macOS Keychain |
| **LLM prompt & log token leakage** | Raw tokens sit in child CLI env vars or error output | **Zero-knowledge `127.0.0.1` loopback vault:** agents receive an opaque handle (`vault://canva/brand-studio`); the LLM never sees raw Bearer tokens |
| **Over-scoped write tools** | Full account access exposed to every prompt | Per-connector tool allowlists (for example allowing `canva:list_designs` and `canva:export_preview` while gating destructive deletes behind `/actions`) |
| **Expired SaaS session months later** | Requires SSH into the server or re-copying local files | Sends a single-use 15-minute `liftoff auth-link` browser renewal URL to Slack or Teams |

### How `liftoff-mcp-proxy` brokers a remote MCP tool call

1. **Independent OAuth 2.1 Dynamic Client Registration (`POST /register`):** When an admin connects Canva (or any OAuth 2.1 MCP server), `liftoff-mcp-proxy` discovers the provider's `.well-known/oauth-authorization-server` metadata, executes RFC 7591 Dynamic Client Registration with PKCE (`S256`), and obtains a dedicated `client_id` + refresh-token lineage scoped strictly to the cloud proxy. Designers keep using Canva locally in Claude Desktop via macOS Keychain with zero token collisions.
2. **Volatile loopback secret vault (`127.0.0.1` on RAM `tmpfs`):** Access and refresh tokens are sealed inside `/run/<slug>/mcp-vault` (`0600` RAM-backed `tmpfs`, never written to `agent.db` or Git) behind a local-only Unix/loopback listener (`127.0.0.1`). Child agent processes run under `buildSubscriptionSafeEnv` and hold only a short-lived proxy capability ticket.
3. **Header injection & response scrubbing at the wire boundary:** When a marketer in `claude.ai` asks *"Check whether all Q4 Canva launch banners match the new headline in our launch brief"*, `liftoff-mcp-proxy` verifies the caller's role, injects `Authorization: Bearer <token>` on the outbound TLS request to Canva's MCP endpoint, refreshes expired tokens atomically under `flock`, and strips any echoed tokens, signed upload cookies, or secret query parameters (`scrubSecrets`) before returning structured JSON to the model.

<div class="runtime-tabs" data-runtime-tabs>
  <div class="rt-bar" role="tablist" aria-label="Choose chat or CLI runtime">
    <button type="button" class="rt-tab" role="tab" data-rt="chat" aria-selected="true">Chat / claude.ai</button>
    <button type="button" class="rt-tab" role="tab" data-rt="node" aria-selected="false">npx</button>
    <button type="button" class="rt-tab" role="tab" data-rt="python" aria-selected="false">Python</button>
    <button type="button" class="rt-tab" role="tab" data-rt="go-rust" aria-selected="false">Go / Rust</button>
  </div>
  <div class="rt-panel" data-rt="chat"><pre><code>"Connect our Canva brand workspace through liftoff-mcp-proxy in read-only mode so the whole marketing team can audit campaign banners in claude.ai 24/7 without exposing tokens or breaking my laptop login."</code></pre></div>
  <div class="rt-panel" data-rt="node" hidden><pre><code># Register Canva via OAuth 2.1 Dynamic Client Registration into the 127.0.0.1 loopback vault:
npx --yes @tntgrowth/liftoff mcp-proxy register canva --dcr --mode read-only

# List proxied connectors and verify zero raw tokens exist in workspace configs:
npx --yes @tntgrowth/liftoff mcp-proxy list
npx --yes @tntgrowth/liftoff security-audit</code></pre></div>
  <div class="rt-panel" data-rt="python" hidden><pre><code>uvx --from git+https://github.com/tntengineering/liftoff liftoff mcp-proxy register canva --dcr --mode read-only
uvx --from git+https://github.com/tntengineering/liftoff liftoff mcp-proxy list
uvx --from git+https://github.com/tntengineering/liftoff liftoff security-audit</code></pre></div>
  <div class="rt-panel" data-rt="go-rust" hidden><pre><code>liftoff mcp-proxy register canva --dcr --mode read-only
liftoff mcp-proxy list
liftoff security-audit</code></pre></div>
</div>

## Two-Plane Hybrid Team Brain

Dumping brand guidelines, pricing rules, security policies, and noisy daily webhook observations into a single flat vector store causes memory drift: unverified model guesses mix with official company policy until future runs treat an older hallucination as ground truth.

LiftOff splits team memory into a **Two-Plane Hybrid Team Brain** backed by Git `.md` files, **SQLite FTS5** (built into `node:sqlite` with zero extensions) or **PostgreSQL**, and a **2-Model Consensus Gate**:

### Plane 1: Human-owned Canon (`canon_chunks` in Git `.md`)

Authoritative team knowledge (brand voice specs, approved pricing tiers, escalation SLAs, `agent/RUBRIC.md`, and legal copy rules) lives as plain Markdown files in Git (`agent/canon/*.md` and `agent/RUBRIC.md`).

- On sync, LiftOff parses headings into deterministic `canon_chunks` rows (`chunk_id`, `source_path`, `heading_path`, `content`, `sha256`, `git_commit`).
- Autonomous agent runs have **read-only** access to `canon_chunks`. No prompt injection, webhook payload, or model inference can mutate Plane 1; changing canon requires a Git commit or an explicit human approval via `/learn` or the [Team multiplayer](/liftoff/multiplayer/) playbook UI.

### Plane 2: Epistemic fact ledger (`atomic_facts` in SQLite FTS5 / Postgres)

Live operational facts discovered across runs (for example, *"Enterprise deal Acme Corp moved to Security Review"* or *"Meta ad set 4412 exceeded $65 CPA cap"*) are stored in `atomic_facts`, indexed with **SQLite FTS5** (`BM25` ranking + prefix search) for single-VM speed and optionally synced to **PostgreSQL** (`tsvector` + `GIN` indexes) via `liftoff persistence add postgres` for multi-region teams.

Every row in `atomic_facts` carries an explicit epistemic classification tag (`[CANON | LIVE | INFERENCE]`):

| Epistemic tag | Backing table & source | Mutability & freshness | Allowed authority in prompts & actions |
|---|---|---|---|
| **`[CANON]`** | Mirrored from Git `.md` `canon_chunks` and human-signed `/learn` rules | Immutable to agents; updated only on Git revision or operator sign-off | Highest precedence; overrides conflicting `[LIVE]` or `[INFERENCE]` entries |
| **`[LIVE]`** | `atomic_facts` (SQLite FTS5 / Postgres) tied to verified `[ev-...]` connector payloads | Carries `observed_at`, `source_cursor`, and `valid_until` TTL so stale telemetry expires cleanly | Eligible for briefings, SQL queries, and rule-gated alerts when citation hashes match |
| **`[INFERENCE]`** | `atomic_facts` (SQLite FTS5 / Postgres) synthesized across multiple `[LIVE]` signals | Quarantined unless verified; auto-pruned if supporting `[LIVE]` evidence is invalidated | Labeled `[INFERENCE]` in `claude.ai` briefings; blocked from triggering autonomous external writes |

### 2-Model Consensus Gate before memory promotion

Before any autonomous run promotes a new durable fact into shared `atomic_facts` (or proposes a team playbook rule), LiftOff runs a **2-Model Consensus Gate** to block single-model hallucinations and indirect prompt injection:

1. **Independent proposer and verifier:** When the primary runner (for example `Claude`) extracts a candidate fact, a second independent model or ~100ms System-1 Specialty Judge (`OpenAI Codex`, `Google Gemini`, `gemini-decision-2`, or `jev`) evaluates the candidate strictly against the raw `[ev-...]` connector evidence and active `canon_chunks`, without receiving the proposer's reasoning trace.
2. **Evidence, canon-conflict, and injection checks:** Promotion succeeds only when both evaluators agree on the `[LIVE]` or `[INFERENCE]` classification, verify every cited `[ev-...]` ID exists in the current run snapshot, confirm zero `polarity_conflict` against `[CANON]` chunks, and pass `scanInboundPromptInjection()` + `db.scanForSecrets()`.
3. **Quarantine on disagreement:** If the two models disagree (or confidence falls below your configured threshold, default `0.80`), LiftOff keeps the candidate out of `atomic_facts` and queues a compact review card in `claude.ai`, Slack, or `/actions` so a teammate can approve or dismiss it in one reply.

<div class="runtime-tabs" data-runtime-tabs>
  <div class="rt-bar" role="tablist" aria-label="Choose chat or CLI runtime">
    <button type="button" class="rt-tab" role="tab" data-rt="chat" aria-selected="true">Chat / claude.ai</button>
    <button type="button" class="rt-tab" role="tab" data-rt="node" aria-selected="false">npx</button>
    <button type="button" class="rt-tab" role="tab" data-rt="python" aria-selected="false">Python</button>
    <button type="button" class="rt-tab" role="tab" data-rt="go-rust" aria-selected="false">Go / Rust</button>
  </div>
  <div class="rt-panel" data-rt="chat"><pre><code>"Search our Team Brain for Q4 enterprise pricing rules and active Canva launch blockers, show [CANON] vs [LIVE] vs [INFERENCE] citations separately, and require Claude + Gemini consensus on new memory facts."</code></pre></div>
  <div class="rt-panel" data-rt="node" hidden><pre><code># Index Git .md canon_chunks and enable the 2-Model Consensus Gate on atomic_facts:
npx --yes @tntgrowth/liftoff brain sync-canon
npx --yes @tntgrowth/liftoff brain configure --consensus claude,gemini --threshold 0.80

# Query SQLite FTS5 (or mirrored Postgres) filtered by epistemic tier:
npx --yes @tntgrowth/liftoff brain search "Q4 pricing launch" --tiers CANON,LIVE</code></pre></div>
  <div class="rt-panel" data-rt="python" hidden><pre><code>uvx --from git+https://github.com/tntengineering/liftoff liftoff brain sync-canon
uvx --from git+https://github.com/tntengineering/liftoff liftoff brain configure --consensus claude,gemini --threshold 0.80
uvx --from git+https://github.com/tntengineering/liftoff liftoff brain search "Q4 pricing launch" --tiers CANON,LIVE</code></pre></div>
  <div class="rt-panel" data-rt="go-rust" hidden><pre><code>liftoff brain sync-canon
liftoff brain configure --consensus claude,gemini --threshold 0.80
liftoff brain search "Q4 pricing launch" --tiers CANON,LIVE</code></pre></div>
</div>

## Guided Migration from a Git Markdown Brain (`liftoff brain migrate`)

Teams often start with a Markdown company-brain repository on GitHub (containing both SOP playbooks and per-client context folders), then hit two scaling walls once 10+ people collaborate daily:

- **PR merge bottlenecks on live client state:** Every call summary, CPA target update, or account note opens a pull request against `clients/` or `projects/`, creating merge conflicts and stale local clones.
- **No per-client access control in Git:** Anyone who clones the repository downloads every client's notes onto their laptop disk.

Pointing `liftoff brain migrate <path>` (or asking your AI in plain English to run `liftoff_team_brain` with `action: "audit_migration"`) scans your repository, runs `scanForLeakedSecrets()` pre-flight, and generates a guided split before changing anything:

| Folder Pattern in Your Repo | Recommended Destination | Why |
|---|---|---|
| `wiki/`, `domains/`, `playbooks/`, `policies/`, `methods/`, `sop/`, `skills/`, `.claude-plugin/`, `AGENTS.md`, `CLAUDE.md`, `RUBRIC.md` | **Keep on GitHub (Plane 1 `[CANON]`)** | Preserves pull-request review, `CODEOWNERS`, Git blame, and versioned skill releases. LiftOff indexes these files into read-only SQLite FTS5 `canon_chunks` on `git push` so autonomous runs can cite them without ever overwriting them. |
| `clients/`, `accounts/`, `projects/`, `campaigns/`, `people/`, `verdicts/`, `decisions/`, `meetings/`, `calls/`, `notes/`, `inbox/` | **Move to Cloud VM (Plane 2 `[LIVE]`)** | Ends daily PR merge queues. Imports client and project folders into `brain_entities` + `[LIVE]` `atomic_facts` with per-client email ACLs (`aclEmails`) and instant read/write access across `claude.ai`, ChatGPT, Grok, Meta Muse, and Slack over `/mcp`. |

```bash
# 1. Dry-run audit: inspect what stays in GitHub vs what moves to the Cloud VM (zero writes):
npx --yes @tntgrowth/liftoff brain migrate ./my-company-brain

# 2. Apply the split: index Plane 1 [CANON] docs into FTS5 and import Plane 2 [LIVE] client entities:
npx --yes @tntgrowth/liftoff brain migrate ./my-company-brain --apply
```

## Related guides

- [Local AI MCP bridge](/liftoff/local-mcp/)
- [Subscriptions & multi-account failover](/liftoff/subscriptions-and-failover/)
- [Connectors, SQL & Artifacts](/liftoff/connectors-and-artifacts/)
- [Security & secret isolation](/liftoff/security/)
- [Team multiplayer & playbook](/liftoff/multiplayer/)
- [Blueprints & daily controls](/liftoff/blueprints-and-day2-ops/)
