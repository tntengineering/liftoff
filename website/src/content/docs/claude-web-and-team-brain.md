---
title: Web AI (/mcp), Zero-Knowledge Proxy & Team Brain
description: Connect claude.ai, ChatGPT, xAI Grok, Meta Muse, Devin, and Gemini via Streamable HTTP /mcp, migrate Git Markdown company brains cleanly, and isolate OAuth 2.1 MCP tokens.
---

Marketing, revenue, and operations teams spend their day inside **`claude.ai` Web**, **ChatGPT**, **xAI Grok**, and **Meta Muse** rather than an SSH terminal, while security engineers reviewing those workflows require OAuth token isolation, deterministic caching, and auditable memory before approving 24/7 access to production SaaS data.

Use LiftOff's **Streamable HTTP `/mcp`**, **Zero-Knowledge MCP Proxy** (`liftoff proxy`), and **Two-Plane Team Brain** (`liftoff brain`) when you want browser AI assistants and local coding tools to share one live team workspace without leaking raw OAuth tokens, colliding with laptop Keychain logins, or mixing unverified model guesses into official company playbooks.

## Why teams outgrow single-player scheduled prompts

**Claude Routines** and **ChatGPT Tasks** work well for individual reminders, but they execute inside one person's private chat account. As soon as two or more teammates share campaign monitoring, pipeline triage, or release checks, single-player scheduled prompts create duplicate work and blind spots:

| Capability | Claude Routines & ChatGPT Tasks | One Shared LiftOff Team Brain |
|---|---|---|
| **Visibility & ownership** | Output stays inside one user's private chat thread; teammates cannot claim or resolve items | Shared state across `claude.ai` Web, ChatGPT Web, Slack, Microsoft Teams, and `/team` with `@owner` claims |
| **Unchanged-data prompt spend** | Re-reads and re-summarizes identical payloads on every schedule tick, draining usage quotas | **`$0` delta skips:** `SHA-256` cursor diffs and `step_cache` skip unchanged records at zero prompt cost (`estimatedPromptsUsed: 0`) |
| **Rate limits & vendor outages** | Stops completely when one personal seat hits a `429` window or a single model provider degrades | **Cross-vendor failover:** cascades across 2 to 4+ seats (`Claude -> Codex -> Gemini -> Ollama`) from saved SQLite checkpoints |
| **OAuth & MCP credentials** | Each teammate links separate personal OAuth sessions that go offline or collide on refresh | Connected once through `liftoff proxy` with OAuth 2.1 Dynamic Client Registration and zero raw Bearer exposure |
| **Team memory & corrections** | Edits in today's thread are forgotten by tomorrow's scheduled prompt | **Two-Plane Team Brain:** Git `.md` `canon_chunks` + `[CANON \| LIVE \| INFERENCE]` `atomic_facts` with a 2-Model Consensus Gate |
| **Billing & host lock-in** | Consumes personal chat quota on routine background noise | `$0.00` per-token API bills (`buildSubscriptionSafeEnv`) on a `$0.00/mo` Always-Free cloud VM across 10 clouds |

### How `$0` delta skips and cross-vendor failover protect daily quotas

1. **Zero-prompt delta skips:** Before waking any LLM, LiftOff's collector computes deterministic `SHA-256` digests over inbound connector cursors and active `agent/RUBRIC.md` rules. When HubSpot deals, ad-spend metrics, or campaign folders have not changed since the prior tick, LiftOff records a verified `step_cache` hit and exits at `$0` prompt spend without touching your Claude or ChatGPT usage window.
2. **Automatic cross-vendor bounce-back:** If a spiky morning campaign push exhausts Seat 1 on Claude, LiftOff's [multi-account failover chain](/liftoff/subscriptions-and-failover/) resumes from the exact SQLite batch checkpoint on Seat 2, OpenAI Codex, Google Gemini, or a local open-weight Ollama model on the same VM, then bounces back automatically once Seat 1's window resets.

## 1. Connect `claude.ai`, ChatGPT, Grok, Meta Muse & local CLIs over `/mcp`

Use **Streamable HTTP `/mcp`** (`https://<your-vm>/mcp`) and `liftoff join` when you want teammates in web browsers and terminal harnesses to query the exact same cloud desk without copying database files or API keys.

### Browser setup in three steps

1. Launch your cloud desk (`liftoff deploy -c <cloud>` or via your organization's browser launcher) and choose a Starter Recipe such as **Paid Media Command Desk**, **Creative & Search Audit**, or **Morning VIP Inbox**, or import a `.liftoff.json` blueprint.
2. Sign in with Google Workspace, Cloudflare Access, or your existing AI subscription. LiftOff provisions (or co-hosts at `$0.00/mo` incremental server spend) your cloud runner with the free-tier billing failsafe enabled.
3. Paste `https://<your-vm>/mcp` into your web AI assistant or run `liftoff join https://<your-vm>/mcp` on any teammate laptop:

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
  <div class="rt-panel" data-rt="node" hidden><pre><code># Deploy the cloud desk, join local harnesses to /mcp, and verify live /mcp auth &amp; SSRF gates:
npx --yes @tntgrowth/liftoff@latest deploy -c &lt;cloud&gt;
npx --yes @tntgrowth/liftoff@latest join https://&lt;your-vm&gt;/mcp
npx --yes @tntgrowth/liftoff@latest verify-live</code></pre></div>
  <div class="rt-panel" data-rt="python" hidden><pre><code>uvx --from git+https://github.com/tntengineering/liftoff liftoff deploy -c &lt;cloud&gt;
uvx --from git+https://github.com/tntengineering/liftoff liftoff join https://&lt;your-vm&gt;/mcp
uvx --from git+https://github.com/tntengineering/liftoff liftoff verify-live</code></pre></div>
  <div class="rt-panel" data-rt="go-rust" hidden><pre><code># Go (~4 MB static binary): go install github.com/tntengineering/liftoff/cmd/liftoff@latest
# Rust (pure std binary):  cargo install --git https://github.com/tntengineering/liftoff
liftoff deploy -c &lt;cloud&gt;
liftoff join https://&lt;your-vm&gt;/mcp
liftoff verify-live</code></pre></div>
</div>

### Transport security on `https://<your-vm>/mcp`

- **OAuth 2.1 + PKCE `S256` gate:** Unauthenticated requests to `/mcp` return `401 Unauthorized` with RFC 9728 Protected Resource Metadata; tokens map callers to LiftOff `Admin`, `Editor`, or read-only `Viewer` roles.
- **DNS-rebinding & SSRF guards:** Validates `Origin` and `Host` headers on every Streamable HTTP POST/GET and enforces `assertSafeExternalUrl()` (`169.254.169.254` and private RFC 1918 ranges blocked).
- **Outbound secret & injection scrub:** Every `/mcp` tool response passes `scanForLeakedSecrets()` and `scanInboundPromptInjection()` before frames stream back to `claude.ai` or ChatGPT Web.

## 2. Isolate SaaS & OAuth MCP tokens 24/7 with `liftoff proxy`

Connecting remote SaaS MCP servers (CRM, issue trackers, analytics, docs, or design tools) on one person's laptop breaks down in two ways as soon as a team tries to run checks 24/7:

1. **macOS Keychain refresh-token collisions:** Desktop MCP wrappers store single-use rotating OAuth refresh tokens inside one person's macOS Keychain. Copying that credential onto a cloud VM causes a refresh race: when the cloud VM rotates the token at 2:00 AM, the laptop's Keychain token is revoked, breaking local Claude Desktop the next morning. Leaving the connector on the laptop alone stops every scheduled check when the lid closes.
2. **Raw Bearer exposure in prompts and configs:** Putting `Authorization: Bearer ...` tokens inside `.mcp.json` environment blocks risks leaking live SaaS credentials into model prompts, tool error traces, or exported `.liftoff.json` blueprints.

Use `liftoff proxy` (MCP tools `liftoff_mcp_proxy` and `liftoff_autopilot`) to discover local MCP connectors safely and broker cloud calls through **OAuth 2.1 Dynamic Client Registration** inside a **zero-knowledge `127.0.0.1` loopback vault**:

| Threat or failure mode | Standard local `.mcp.json` / copied tokens | `liftoff proxy` zero-knowledge vault |
|---|---|---|
| **Laptop sleep & Keychain rotation** | Shares one user's macOS Keychain grant; rotating tokens revoke each other | **OAuth 2.1 Dynamic Client Registration (RFC 7591):** registers an independent cloud `client_id` and refresh chain that never touches macOS Keychain |
| **LLM prompt & log token leakage** | Raw tokens sit in child CLI env vars or error output | **Zero-knowledge `127.0.0.1` loopback vault:** agents receive a secret-free loopback proxy entry; the LLM never sees raw Bearer tokens |
| **Over-scoped write tools** | Full account access exposed to every prompt | Wrapped by `liftoff guard` tool allowlists so destructive deletes or spend spikes stage into `/actions` |
| **Expired SaaS session months later** | Requires SSH into the server or re-copying local files | Issues a single-use 15-minute `liftoff auth-link` browser renewal URL to Slack or Teams |

### How the zero-knowledge loopback vault brokers a tool call

1. **Independent OAuth 2.1 Dynamic Client Registration (`POST /register`):** When an admin connects an OAuth 2.1 MCP provider via `liftoff autopilot` (`oauth_start`), LiftOff discovers `.well-known/oauth-authorization-server` metadata, runs RFC 7591 Dynamic Client Registration with PKCE (`S256`), and obtains a dedicated cloud `client_id` + refresh lineage that never collides with laptop Keychain sessions.
2. **Volatile loopback secret vault (`127.0.0.1` on RAM `tmpfs`):** Access and refresh tokens stay sealed inside `0600` vault storage (`/run/<slug>/mcp-vault` on Linux `tmpfs`, never written to `agent.db` or Git) behind `127.0.0.1` (default port `43119`).
3. **Header injection & response scrubbing at the wire boundary:** The proxy verifies the caller's role, injects `Authorization: Bearer <token>` on the outbound TLS call, refreshes expired tokens atomically under `flock`, and runs `scrubSecrets` before returning JSON to the model.

<div class="runtime-tabs" data-runtime-tabs>
  <div class="rt-bar" role="tablist" aria-label="Choose chat or CLI runtime">
    <button type="button" class="rt-tab" role="tab" data-rt="chat" aria-selected="true">Chat / claude.ai</button>
    <button type="button" class="rt-tab" role="tab" data-rt="node" aria-selected="false">npx</button>
    <button type="button" class="rt-tab" role="tab" data-rt="python" aria-selected="false">Python</button>
    <button type="button" class="rt-tab" role="tab" data-rt="go-rust" aria-selected="false">Go / Rust</button>
  </div>
  <div class="rt-panel" data-rt="chat"><pre><code>"Discover my local MCP connectors with liftoff_mcp_proxy without copying macOS Keychain tokens, write secret-free 127.0.0.1 loopback proxy configs, and verify zero raw tokens exist in the workspace."</code></pre></div>
  <div class="rt-panel" data-rt="node" hidden><pre><code># Discover local .mcp.json / ~/.claude.json connectors safely (zero Keychain token copying):
npx --yes @tntgrowth/liftoff@latest proxy discover

# Inspect vaulted 0600 OAuth 2.1 grants and run the 13-layer + PQC security audit:
npx --yes @tntgrowth/liftoff@latest proxy grants
npx --yes @tntgrowth/liftoff@latest security-audit</code></pre></div>
  <div class="rt-panel" data-rt="python" hidden><pre><code>uvx --from git+https://github.com/tntengineering/liftoff liftoff proxy discover
uvx --from git+https://github.com/tntengineering/liftoff liftoff proxy grants
uvx --from git+https://github.com/tntengineering/liftoff liftoff security-audit</code></pre></div>
  <div class="rt-panel" data-rt="go-rust" hidden><pre><code>liftoff proxy discover
liftoff proxy grants
liftoff security-audit</code></pre></div>
</div>

## 3. Two-Plane Hybrid Team Brain (`liftoff brain`)

Dumping official pricing policies, brand rules, and noisy daily webhook observations into a single flat vector store causes memory drift: unverified model inferences mix with company policy until later runs cite a past guess as ground truth.

Use LiftOff's **Two-Plane Hybrid Team Brain** (`liftoff brain` and MCP tool `liftoff_team_brain`) to keep human-authored SOPs strictly separated from live operational facts, backed by Git `.md` files, **SQLite FTS5** (built into `node:sqlite`), optional **PostgreSQL** (`tsvector` + `GIN`), and a **2-Model Consensus Gate**.

### Plane 1: Human-owned Canon (`canon_chunks` in Git `.md`)

Authoritative team knowledge (brand voice specs, approved pricing tiers, escalation SLAs, `agent/RUBRIC.md`, and legal copy rules) stays as plain Markdown files in Git (`agent/canon/*.md` and `agent/RUBRIC.md`):

- On `liftoff brain ingest`, LiftOff parses headings into deterministic `canon_chunks` rows (`chunk_id`, `source_path`, `heading_path`, `content`, `sha256`, `git_commit`).
- Autonomous agent runs have **read-only** access to `canon_chunks`. No prompt injection, webhook payload, or model inference can overwrite Plane 1; changing canon requires a Git commit or explicit human sign-off.

### Plane 2: Epistemic fact ledger (`atomic_facts` in SQLite FTS5 / Postgres)

Live operational facts discovered across runs (such as *"Enterprise deal Acme Corp moved to Security Review"* or *"Meta ad set 4412 exceeded $65 CPA cap"*) live in `atomic_facts` with per-client email ACLs (`acl_emails`) and an explicit epistemic provenance tag (`[CANON | LIVE | INFERENCE]`):

| Epistemic tag | Backing table & source | Mutability & freshness | Allowed authority in prompts & actions |
|---|---|---|---|
| **`[CANON]`** | Mirrored from Git `.md` `canon_chunks` and human-verified rules (`verified_by`) | Immutable to agents; updated only on Git revision or operator sign-off | Highest precedence; overrides conflicting `[LIVE]` or `[INFERENCE]` entries |
| **`[LIVE]`** | `atomic_facts` (SQLite FTS5 / Postgres) tied to verified `[ev-...]` connector payloads | Carries `observed_at`, `source_cursor`, and `valid_until` TTL so stale telemetry expires cleanly | Eligible for briefings, SQL queries, and rule-gated alerts when citation hashes match |
| **`[INFERENCE]`** | `atomic_facts` synthesized across multiple `[LIVE]` signals | Quarantined unless verified; auto-pruned if supporting `[LIVE]` evidence is invalidated | Labeled `[INFERENCE]` in briefings; blocked from triggering autonomous external writes |

### 2-Model Consensus Gate before memory promotion

Before an autonomous run promotes a candidate fact into shared `atomic_facts`, LiftOff runs a **2-Model Consensus Gate** (`consensus_check`):

1. **Independent proposer and verifier:** When Model A (`claude`, `codex`, or `gemini`) proposes a fact, an independent second CLI or ~100ms Specialty Judge (`gemini-decision-2`, `jev`) verifies it strictly against raw `[ev-...]` connector payloads and `canon_chunks` without seeing Model A's reasoning trace.
2. **Evidence, canon-conflict, and secret checks:** Promotion succeeds only when both evaluators agree, confirm zero `polarity_conflict` against `[CANON]`, and pass `scanInboundPromptInjection()` + `db.scanForSecrets()`.
3. **Quarantine on disagreement:** Disagreements stay out of `atomic_facts` and stage a compact review card in `/actions` or Slack for human decision.

<div class="runtime-tabs" data-runtime-tabs>
  <div class="rt-bar" role="tablist" aria-label="Choose chat or CLI runtime">
    <button type="button" class="rt-tab" role="tab" data-rt="chat" aria-selected="true">Chat / claude.ai</button>
    <button type="button" class="rt-tab" role="tab" data-rt="node" aria-selected="false">npx</button>
    <button type="button" class="rt-tab" role="tab" data-rt="python" aria-selected="false">Python</button>
    <button type="button" class="rt-tab" role="tab" data-rt="go-rust" aria-selected="false">Go / Rust</button>
  </div>
  <div class="rt-panel" data-rt="chat"><pre><code>"Ingest agent/canon into Plane 1 [CANON], query our Team Brain for Q4 enterprise pricing rules and active Acme launch blockers, and verify any new [LIVE] fact with Claude + Gemini 2-model consensus."</code></pre></div>
  <div class="rt-panel" data-rt="node" hidden><pre><code># Ingest Git .md canon docs, record a scoped [LIVE] fact, and search SQLite FTS5 Team Brain:
npx --yes @tntgrowth/liftoff@latest brain ingest agent/canon
npx --yes @tntgrowth/liftoff@latest brain fact "Acme Corp moved to Security Review" --id acme
npx --yes @tntgrowth/liftoff@latest brain query "Acme Q4 pricing"</code></pre></div>
  <div class="rt-panel" data-rt="python" hidden><pre><code>uvx --from git+https://github.com/tntengineering/liftoff liftoff brain ingest agent/canon
uvx --from git+https://github.com/tntengineering/liftoff liftoff brain fact "Acme Corp moved to Security Review" --id acme
uvx --from git+https://github.com/tntengineering/liftoff liftoff brain query "Acme Q4 pricing"</code></pre></div>
  <div class="rt-panel" data-rt="go-rust" hidden><pre><code>liftoff brain ingest agent/canon
liftoff brain fact "Acme Corp moved to Security Review" --id acme
liftoff brain query "Acme Q4 pricing"</code></pre></div>
</div>

## 4. Guided migration from a Git Markdown brain (`liftoff brain migrate`)

Many organizations start with a single GitHub repository of Markdown files holding both company SOPs and per-client notes, then hit two walls once 10+ teammates collaborate daily:

- **Pull-request bottlenecks on live client state:** Every call summary, CPA target update, or renewal note requires a Git branch and PR against `clients/` or `projects/`, causing merge conflicts and stale local clones.
- **All-or-nothing Git access:** Anyone who clones the repository downloads every client's notes onto their laptop disk with no per-client access control.

Use `liftoff brain migrate ./my-brain` (or MCP tool `liftoff_team_brain` with `action: "audit_migration"`) to scan your Markdown repository, run `scanForLeakedSecrets()` pre-flight, preview what stays in GitHub vs what moves to the cloud VM, and execute the split cleanly with `--apply`:

| Folder Pattern in Your Repo | Recommended Destination | Why |
|---|---|---|
| `wiki/`, `domains/`, `playbooks/`, `policies/`, `methods/`, `sop/`, `skills/`, `.claude-plugin/`, `AGENTS.md`, `CLAUDE.md`, `RUBRIC.md` | **Keep on GitHub (Plane 1 `[CANON]`)** | Preserves pull-request review, `CODEOWNERS`, Git blame, and versioned skill releases. LiftOff indexes these files into read-only SQLite FTS5 `canon_chunks` so autonomous runs cite them without ever overwriting them. |
| `clients/`, `accounts/`, `projects/`, `campaigns/`, `people/`, `verdicts/`, `decisions/`, `meetings/`, `calls/`, `notes/`, `inbox/` | **Move to Cloud VM (Plane 2 `[LIVE]`)** | Ends daily PR merge queues. Imports client and project folders into `brain_entities` + `[LIVE]` `atomic_facts` with per-client email ACLs (`aclEmails`) and instant read/write access across `claude.ai`, ChatGPT, Grok, Meta Muse, and Slack over `/mcp`. |

**Plain-English Chat Prompt:**

```text
Run a read-only Team Brain migration audit on ./my-brain first so we can review which folders stay on GitHub as Plane 1 [CANON] and which client folders move to Plane 2 [LIVE], then apply the migration.
```

**CLI commands + sample output:**

```bash
# 1. Dry-run audit: inspect Keep-on-GitHub [CANON] vs Move-to-Cloud-VM [LIVE] (zero writes):
npx --yes @tntgrowth/liftoff@latest brain migrate ./my-brain

# 2. Apply the split: index Plane 1 [CANON] chunks into FTS5 and import Plane 2 [LIVE] client entities:
npx --yes @tntgrowth/liftoff@latest brain migrate ./my-brain --apply
```

```text
=== Guided Team Brain Migration Plan (48 file(s) scanned in ./my-brain) ===
Plane 1: Keep on GitHub (19 file(s) -> PR review, CODEOWNERS & auto-indexed [CANON])
Plane 2: Move to Cloud VM Team Brain (29 file(s) -> per-client ACLs & live /mcp state)
[APPLIED] Indexed 19 [CANON] doc(s), upserted 11 entity record(s), and recorded 84 [LIVE] fact(s).
```

## Related guides

- [Local AI MCP bridge (all 41 tools)](/liftoff/local-mcp/)
- [Team multiplayer, Trust Dial & client share links](/liftoff/multiplayer/)
- [Zero-GitHub org rollout](/liftoff/zero-github-rollout/)
- [Copilot, Antigravity, Devin & CLIs](/liftoff/coding-agents-and-ides/)
- [Subscriptions & multi-account failover](/liftoff/subscriptions-and-failover/)
- [Security & secret isolation](/liftoff/security/)
