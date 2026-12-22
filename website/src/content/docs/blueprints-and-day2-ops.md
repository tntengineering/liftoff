---
title: Blueprints & daily controls
description: Import, export, and verify secret-free .liftoff.json multi-agent desk blueprints, migrate cloud hosts with zero downtime, renew logins from Slack, undo approved actions, backtest playbook rules, gate 15-second event wakeups, and audit weekly ROI across Node, Python, Go, and Rust.
---

Launching your first cloud agent takes a few minutes. Running a multi-agent desk unattended for months requires safe sharing across teams or clients, host portability when free trials end, credential renewal without SSH, reversible approvals, rule backtesting before promotion, webhook noise filtering, and factual weekly ROI tracking.

Every control on this page runs from plain-English chat inside **Claude Desktop**, **Claude Code**, **OpenAI Codex**, **Google Gemini**, **Antigravity**, or **Cursor**, or from your terminal across **Node.js (`npx`)**, **Python (`uvx`)**, **Go**, and **Rust** with zero third-party runtime dependencies.

## Shareable `.liftoff.json` multi-agent blueprints

Copying `.env` folders or raw repos between teammates and agency clients risks leaking webhook tokens or overwriting schedules. Use `.liftoff.json` blueprints (`schemaVersion: "liftoff.blueprint.v1"`) whenever you want to package or import an entire multi-agent desk (co-hosted schedules, evaluation rubrics, safe connector presets, Specialty Judge assignments, quiet-hours windows, and optional custom Artifact HTML) as one secret-free, SHA-256-verified JSON file:

<div class="runtime-tabs" data-runtime-tabs>
  <div class="rt-bar" role="tablist" aria-label="Choose chat or CLI runtime">
    <button type="button" class="rt-tab" role="tab" data-rt="cli" aria-selected="true">liftoff CLI (Any Runtime)</button>
    <button type="button" class="rt-tab" role="tab" data-rt="chat" aria-selected="false">Plain-English Chat</button>
    <button type="button" class="rt-tab" role="tab" data-rt="node" aria-selected="false">Node (npx)</button>
    <button type="button" class="rt-tab" role="tab" data-rt="python" aria-selected="false">Python (uvx)</button>
    <button type="button" class="rt-tab" role="tab" data-rt="go" aria-selected="false">Go</button>
    <button type="button" class="rt-tab" role="tab" data-rt="rust" aria-selected="false">Rust</button>
  </div>
  <div class="rt-panel" data-rt="cli"><pre><code># Browse built-in curated multi-agent desk blueprints:
liftoff blueprint list

# Import by curated ID, hosted HTTPS URL, or local .liftoff.json file:
liftoff blueprint import paid-media-command-desk
liftoff blueprint import https://tntengineering.github.io/liftoff/blueprints/paid-media-command-desk.liftoff.json

# Export your current setup into a secret-scrubbed, SHA-256-sealed bundle:
liftoff blueprint export --out my-desk.liftoff.json</code></pre></div>
  <div class="rt-panel" data-rt="chat" hidden><pre><code>"Install @tntgrowth/liftoff, import https://tntengineering.github.io/liftoff/blueprints/paid-media-command-desk.liftoff.json onto a $0.00/mo free-tier VM, and show me a read-only preview."</code></pre></div>
  <div class="rt-panel" data-rt="node" hidden><pre><code>npx --yes @tntgrowth/liftoff blueprint list
npx --yes @tntgrowth/liftoff blueprint import https://tntengineering.github.io/liftoff/blueprints/paid-media-command-desk.liftoff.json
npx --yes @tntgrowth/liftoff blueprint export --out my-desk.liftoff.json</code></pre></div>
  <div class="rt-panel" data-rt="python" hidden><pre><code>uvx --from git+https://github.com/tntengineering/liftoff liftoff blueprint list
uvx --from git+https://github.com/tntengineering/liftoff liftoff blueprint import https://tntengineering.github.io/liftoff/blueprints/paid-media-command-desk.liftoff.json
uvx --from git+https://github.com/tntengineering/liftoff liftoff blueprint export --out my-desk.liftoff.json</code></pre></div>
  <div class="rt-panel" data-rt="go" hidden><pre><code># Install ~4 MB Go binary once: go install github.com/tntengineering/liftoff/cmd/liftoff@latest
liftoff blueprint list
liftoff blueprint import https://tntengineering.github.io/liftoff/blueprints/paid-media-command-desk.liftoff.json
liftoff blueprint export --out my-desk.liftoff.json</code></pre></div>
  <div class="rt-panel" data-rt="rust" hidden><pre><code># Install native Rust binary once: cargo install --git https://github.com/tntengineering/liftoff
liftoff blueprint list
liftoff blueprint import https://tntengineering.github.io/liftoff/blueprints/paid-media-command-desk.liftoff.json
liftoff blueprint export --out my-desk.liftoff.json</code></pre></div>
</div>

```text
[OK] Verified integritySha256 (0 leaked secrets, 0 prompt-injection flags).
[OK] Imported "paid-media-command-desk" (3 co-hosted agents, coHostStrategy="shared-free-tier-vm", $0.00/mo extra).
```

### Security & integrity checks on every export and import

Both `exportShareableBlueprint()` and `importShareableBlueprint()` enforce four deterministic checks before touching disk:

1. **Zero embedded secrets:** Strips raw webhook URLs and query tokens down to connector preset identifiers (`slack-webhook`, `inbound-webhook`, `hubspot`, `sql-poll`) and runs `scanForLeakedSecrets()` across the entire serialized JSON. Any leaked token aborts export or import immediately.
2. **Canonical SHA-256 integrity seal (`integritySha256`):** Computes a key-sorted canonical JSON SHA-256 digest over every blueprint field. Tampered or truncated files fail verification on import.
3. **Prompt-injection & billing-escalation block:** Scans every rubric, title, and preset with `scanInboundPromptInjection()` and blocks untrusted blueprints that attempt to set `ALLOW_API_KEY_BILLING`, force `AGENT_BILLING_FAILSAFE=allow-paid`, or disable security gates.
4. **SSRF-safe URL fetching & `$0.00/mo` co-hosting:** Remote URLs validate every redirect hop with `assertSafeExternalUrl()` (`169.254.169.254` and private LANs blocked) and write `agent/blueprint.manifest.json` (`coHostStrategy: "shared-free-tier-vm"`, `$0.00/mo` incremental server spend).

### Hosted multi-agent desk blueprints

Download, inspect, or import any of the five official blueprints directly over HTTPS:

| Blueprint ID & direct JSON bundle | Co-hosted agents (`$0.00/mo` shared VM) | Judges & schedule |
|---|---|---|
| [`paid-media-command-desk`](https://tntengineering.github.io/liftoff/blueprints/paid-media-command-desk.liftoff.json) | `ad-spend-guard`, `creative-search-audit`, `landing-page-qa` | `gemini-decision-2`, every 2h to 4h + weekday 8:30am (quiet hours `22:00` to `06:00`) |
| [`inbound-call-and-revops-desk`](https://tntengineering.github.io/liftoff/blueprints/inbound-call-and-revops-desk.liftoff.json) | `call-lead-scorer`, `lead-router` | `gemini-decision-2` & `jev`, 15s signed webhook wakeups + 15m cursor poll |
| [`retention-and-vip-ops-desk`](https://tntengineering.github.io/liftoff/blueprints/retention-and-vip-ops-desk.liftoff.json) | `revenue-health`, `inbox-vip`, `sla-watchdog` | `jev`, weekday 7:30am briefs + 15m Zendesk SLA watch (quiet hours `20:00` to `07:00`) |
| [`no-api-portal-and-finops-desk`](https://tntengineering.github.io/liftoff/blueprints/no-api-portal-and-finops-desk.liftoff.json) | `portal-browser-ops`, `web-competitor` | `qwen2.5-vl:3b` headless `Xvfb` + Chromium portal reader + daily SHA-256 diff |
| [`engineering-release-and-security-desk`](https://tntengineering.github.io/liftoff/blueprints/engineering-release-and-security-desk.liftoff.json) | `pr-incident-triage`, `cross-cli-teamwork-qa`, `nightly-security-audit` | `jev`, `shieldgemma:2b`, `llama-guard3:1b`, weekday PR/release QA + 2:00am audit chain |

## Zero-downtime cloud host migration (`liftoff migrate-host`)

Use `liftoff migrate-host` when a cloud trial expires (such as AWS Lightsail's 90-day trial or Azure's 12-month tier) or when moving onto a larger VPS for local open-weight models. It transfers your compacted SQLite run history and learned rules in an encrypted bundle while pausing the old timer first so two hosts never double-fire alerts:

<div class="runtime-tabs" data-runtime-tabs>
  <div class="rt-bar" role="tablist" aria-label="Choose chat or CLI runtime">
    <button type="button" class="rt-tab" role="tab" data-rt="cli" aria-selected="true">liftoff CLI (Any Runtime)</button>
    <button type="button" class="rt-tab" role="tab" data-rt="chat" aria-selected="false">Plain-English Chat</button>
    <button type="button" class="rt-tab" role="tab" data-rt="node" aria-selected="false">Node (npx)</button>
    <button type="button" class="rt-tab" role="tab" data-rt="python" aria-selected="false">Python (uvx)</button>
    <button type="button" class="rt-tab" role="tab" data-rt="go" aria-selected="false">Go</button>
    <button type="button" class="rt-tab" role="tab" data-rt="rust" aria-selected="false">Rust</button>
  </div>
  <div class="rt-panel" data-rt="cli"><pre><code># Migrate state to another $0.00/mo free-tier cloud (dry-run cutover check first):
liftoff migrate-host -c gcp --dry-run
liftoff migrate-host -c cloudflare

# Moving to a paid VPS pauses with exact monthly USD delta unless --allow-paid is passed:
liftoff migrate-host -c hetzner --allow-paid</code></pre></div>
  <div class="rt-panel" data-rt="chat" hidden><pre><code>"Migrate my cloud agent from AWS Lightsail to Google Cloud on the $0.00/mo free tier without losing my SQLite history or learned rules."</code></pre></div>
  <div class="rt-panel" data-rt="node" hidden><pre><code>npx --yes @tntgrowth/liftoff migrate-host -c gcp
npx --yes @tntgrowth/liftoff migrate-host -c cloudflare</code></pre></div>
  <div class="rt-panel" data-rt="python" hidden><pre><code>uvx --from git+https://github.com/tntengineering/liftoff liftoff migrate-host -c gcp</code></pre></div>
  <div class="rt-panel" data-rt="go" hidden><pre><code>liftoff migrate-host -c gcp</code></pre></div>
  <div class="rt-panel" data-rt="rust" hidden><pre><code>liftoff migrate-host -c gcp</code></pre></div>
</div>

```text
[Migrate] Secret scan passed (0 leaks). Encrypted 184 KB state + 12 learned_rules with AES-256-GCM (LFMIGV01).
[Migrate] Paused old host timer (OLD_HOST_TIMER_PAUSED="true") and cut over to gcp ($0.00/mo e2-micro).
```

How `migrateAgentCloudHost()` protects cutovers:

- **`$0.00/mo` billing failsafe:** Evaluates target cloud pricing via `evaluateFreeTierFailsafe()`. Paid-only targets (`digitalocean`, `linode`, `hetzner`, `fly`) halt with `BillingFailsafeBlockedError` unless `--allow-paid` is explicitly approved.
- **AES-256-GCM encrypted state bundle:** Runs `db.scanForSecrets()` and `scanForLeakedSecrets()` on `RUBRIC.md`, compacts `agent.db` alongside up to 500 `learned_rules`, and encrypts the bundle with `AES-256-GCM` (`scrypt` 32-byte key + 16-byte salt + 12-byte IV + 16-byte authentication tag, header `LFMIGV01`) into mode-`0600` `.agent-data/migration-<cloud>.enc`.
- **Single-writer timer cutover:** Marks `OLD_HOST_TIMER_PAUSED="true"` before activating the destination target so two VMs never double-poll or send duplicate digests, and appends a hash-chained `cloud_host_migrated` event to `security_audit_log`.

## Tap-to-reauthenticate links (`liftoff auth-link`)

When a flat-rate subscription login (`claude`, `codex`, `gemini`) or workspace OAuth token (`slack`, `teams`, `gmail`, `outlook`, `hubspot`, `linear`, `github`) expires weeks after deployment, non-technical operators should not have to open an SSH terminal. Use `liftoff auth-link` to send a single-use, 15-minute browser renewal link straight to Slack, Microsoft Teams, or Email.

**Plain-English Chat Prompt:**

```text
Send a 15-minute tap-to-reauthenticate link to Slack so I can renew our expired Claude and HubSpot sessions from my phone browser without SSH.
```

**CLI commands, flags, and sample output:**

```bash
# Generate a single-use, 15-minute HMAC-signed browser renewal link:
liftoff auth-link claude
liftoff auth-link hubspot --ttl 15
```

```text
[OK] Issued single-use 15m HMAC renewal link (sessionId=ral-48c9, provider=claude):
  URL: https://my-agent-ui.a.run.app/reauth/lfr1_48c9... (expires in 15m, wiped after first use)
```

- **Single-use 15-minute HMAC token:** Signs `sessionId`, `provider`, `profile`, `expiresAt`, and `nonce` with `HMAC-SHA256`, stores only the `SHA-256` nonce hash in `reauth_links_v1`, and verifies callbacks with constant-time `crypto.timingSafeEqual`.
- **Delivered to Slack, Microsoft Teams, or Email:** Tapping the link completes OAuth or token renewal in your browser (`GET /reauth/:token`) and writes refreshed credentials straight into volatile `/run/<slug>` RAM `tmpfs` (or `0600` `.secrets.env`), immediately invalidating the one-time nonce.

## 1-reply action undo & `+4h` outcome verification

Operators hesitate to approve staged ad-spend caps, CRM updates, or webhook actions if rolling back a mistake requires manual cleanup. LiftOff snapshots pre-action state before every execution so any approved action can be undone in a single Slack reply, and automatically checks downstream health four hours later.

**Plain-English Chat Prompt:**

```text
Undo action act-204 immediately, show our action undo ledger, and run our +4h post-action outcome verification checks right now.
```

**CLI commands, flags, and sample output:**

```bash
# Revert an executed action from Slack, Microsoft Teams, or CLI:
liftoff reply "Undo act-204"
liftoff undo act-204

# Inspect the undo ledger or run +4h post-action outcome verification checks:
liftoff actions undo-ledger
liftoff verify-actions --now
```

```text
[Undo] Reverted act-204 via saved beforeSnapshot (undoStatus="undone", operator="cli-local").
[Verify] Checked 3 executed action(s): 3 verified healthy, 0 degraded (+4h receipt saved).
```

1. **Pre-action snapshot (`action_undo_ledger_v1`):** Before executing any approved `/actions` item, LiftOff scrubs secrets (`scrubJsonValue` + `scanForLeakedSecrets`) and records `beforeSnapshot`, `undoTarget`, `undoMethod`, and a rollback payload in SQLite.
2. **1-reply rollback:** Replying `"Undo act-204"` in Slack or Microsoft Teams (or posting to `POST /actions/undo`) checks `assertNotInEmergencyLockdown()` and `assertSafeExternalUrl()`, executes the rollback payload, and marks `undoStatus = "undone"` with operator attribution.
3. **`+4h` outcome verification receipt:** Every executed action schedules a follow-up check (`verifyAfterMinutes = 240` by default). Four hours later, LiftOff inspects downstream item health and records a `verified` or `degraded` receipt so regressions surface automatically.

## Playbook backtesting & conflict guard (`liftoff replay`)

Adding a broad ignore rule to a live prompt often silences real production incidents by mistake. Run `liftoff replay` before saving a new `RUBRIC.md` criterion or `/learn` rule to see exactly which historical items over the past `N` days would have been suppressed, escalated, or rerouted.

**Plain-English Chat Prompt:**

```text
Backtest the rule "Ignore weekend brand CPA variance under $40" across the past 7 days of SQLite history, and only promote it live if zero urgent alerts are silenced and zero conflicts exist.
```

**CLI commands, flags, and sample output:**

```bash
# Replay a candidate rule across the past 7 days of items before promoting live:
liftoff replay --rule "Ignore weekend brand CPA variance under $40" --days 7

# Once safeToPromote is true (0 urgent alerts silenced, 0 conflicts), save it live:
liftoff learn --rule "Route enterprise security questionnaires to @ae-enterprise"
```

```json
{
  "daysInspected": 7,
  "itemsInspected": 64,
  "suppressedCount": 9,
  "urgentSilencedCount": 0,
  "conflicts": [],
  "safeToPromote": true
}
```

- **Historical diff projection:** Evaluates trailing `N` days of SQLite `items` (`--days 7`) and reports exact `suppressedCount`, `escalatedCount`, `reroutedCount`, and `sampleDiffs` without mutating live state or sending external alerts.
- **Conflict & safety guard:** Detects `polarity_conflict` (a new `ignore/suppress` rule colliding with an active `always/escalate` rule on the same domain keywords), `owner_conflict` (competing `@owner` assignments), and `duplicate` rules, and sets `safeToPromote: false` whenever `urgentSilencedCount > 0`.

## Instant event wakeups (`$0` quota pre-filter) & smart quiet hours

Polling every 4 hours is too slow for missed buyer calls or `5xx` outages, yet waking a full reasoning model on every noisy webhook quickly exhausts subscription prompt quotas and pings phones at 2:00am. Use `liftoff wakeup` and `liftoff quiet-hours` to wake the runner within 15 seconds on genuine emergencies while holding routine updates for the morning brief at `$0` prompt cost.

**Plain-English Chat Prompt:**

```text
Configure 15-second webhook wakeups using gemini-decision-2 at a 0.75 threshold, hold non-critical alerts between 10pm and 6am while letting critical outages bypass quiet hours, and test an HTTP 502 payload.
```

**CLI commands, flags, and sample output:**

```bash
# Configure 15-second event wakeups with $0 pre-filter + 15s burst debounce:
liftoff wakeup configure --debounce 15 --judge gemini-decision-2 --threshold 0.75
liftoff wakeup test '{"text":"Urgent HTTP 502 outage"}'

# Hold non-critical pings overnight while letting critical outages break through:
liftoff quiet-hours set 22-6 --bypass critical
liftoff quiet-hours flush
```

```text
Wakeup Filter Verdict: WAKE_IMMEDIATELY (estimatedPromptsUsed=0, matched="5xx/outage", judgeScore=0.94)
Quiet Hours: 22:00 to 06:00 active (bypass="critical"; routine items buffered for morning brief).
```

- **`$0` zero-prompt webhook pre-filter (`estimatedPromptsUsed: 0`):** Drops duplicate payloads inside a 10-minute `SHA-256` window (`drop_duplicate`), coalesces bursts across a 15-second debounce window, and matches high-priority patterns (`5xx`, `p1`, `sev1`, `sla breach`, `missed call`, `disapproved`, `spend spike`, `outage`, `enterprise`, `urgent`) plus optional ~100ms System-1 Judge scoring (`gemini-decision-2` or `jev`). Routine webhooks return `queue_for_schedule` at `$0` prompt cost.
- **Smart quiet hours (`quiet_hours_buffer_v1`):** Buffers `low`, `medium`, and routine `high` items during configured evening hours for your morning digest while allowing `critical` outages through immediately.

## Weekly ROI & signal-quality ledger (`liftoff roi`)

Leadership teams need factual proof that an unattended agent catches real issues without flooding Slack with dismissed noise. Run `liftoff roi` at the end of each week or month to compute verifiable counts directly from `agent.db` (`runs`, `items`, `step_cache`, `staged_actions`, and `action_undo_ledger_v1`) with zero invented multipliers.

**Plain-English Chat Prompt:**

```text
Show our 7-day operational ROI ledger including SHA-256 cache savings, urgent issues caught, signal acceptance rate, and whether any noisy-agent warning was triggered.
```

**CLI commands, flags, and sample output:**

```bash
# Print 7-day operational ROI, cache savings, and signal acceptance rate:
liftoff roi --days 7
liftoff roi --days 30 --json
```

```text
Weekly ROI Ledger (past 7 days):
  Runs completed: 42  |  Items evaluated: 318  |  Urgent issues caught: 7
  SHA-256 step_cache hits: 214 prompts saved (~$18.40 metered API equivalent avoided; actual API bill: $0.00)
  Staged actions: 11 approved, 1 dismissed, 0 undone (signalAcceptanceRate: 91.7%)
  Monthly infra spend: $0.00/mo
```

## Zero-dependency observability (`liftoff telemetry`), context slimming & golden eval (`liftoff eval`)

Before changing `RUBRIC.md` or switching models in production, engineering and ops teams need trace visibility, lean input context, and a regression gate built from real human corrections (`Dismiss`, `Undo`, and item overrides):

<div class="runtime-tabs" data-runtime-tabs>
  <div class="rt-bar" role="tablist" aria-label="Choose chat or CLI runtime">
    <button type="button" class="rt-tab" role="tab" data-rt="cli" aria-selected="true">liftoff CLI (Any Runtime)</button>
    <button type="button" class="rt-tab" role="tab" data-rt="chat" aria-selected="false">Plain-English Chat</button>
    <button type="button" class="rt-tab" role="tab" data-rt="python" aria-selected="false">Python (uvx)</button>
    <button type="button" class="rt-tab" role="tab" data-rt="go" aria-selected="false">Go</button>
    <button type="button" class="rt-tab" role="tab" data-rt="rust" aria-selected="false">Rust</button>
    <button type="button" class="rt-tab" role="tab" data-rt="node" aria-selected="false">Node (npx)</button>
  </div>
  <div class="rt-panel" data-rt="cli"><pre><code># 1. Export scrubbed OpenTelemetry GenAI spans + Slack Approve/Dismiss human scores:
liftoff telemetry set langfuse --public-key "pk-lf-..." --secret-key "sk-lf-..."
liftoff telemetry set phoenix --endpoint "http://127.0.0.1:6006"
liftoff telemetry test

# 2. Preview Inbound Context Slimmer savings + SQLite FTS5 BM25 Scoped Memory:
liftoff context-slim preview --mode balanced
liftoff context-slim set balanced --scoped-top-k 12 --half-life-days 45

# 3. Replay auto-captured human corrections (Dismiss, Undo, overrides) as a CI gate:
liftoff eval capture
liftoff eval run --cli gemini --min-pass-rate 0.90</code></pre></div>
  <div class="rt-panel" data-rt="chat" hidden><pre><code>"Connect Langfuse or Arize Phoenix to track agent traces, preview how much input context we can slim, and run our Golden Eval regression suite before switching to Gemini."</code></pre></div>
  <div class="rt-panel" data-rt="python" hidden><pre><code>uvx --from git+https://github.com/tntengineering/liftoff liftoff telemetry set phoenix --endpoint "http://127.0.0.1:6006"
uvx --from git+https://github.com/tntengineering/liftoff liftoff context-slim preview --mode balanced
uvx --from git+https://github.com/tntengineering/liftoff liftoff eval run --min-pass-rate 0.90</code></pre></div>
  <div class="rt-panel" data-rt="go" hidden><pre><code>liftoff telemetry set phoenix --endpoint "http://127.0.0.1:6006"
liftoff context-slim preview --mode balanced
liftoff eval run --min-pass-rate 0.90</code></pre></div>
  <div class="rt-panel" data-rt="rust" hidden><pre><code>liftoff telemetry set phoenix --endpoint "http://127.0.0.1:6006"
liftoff context-slim preview --mode balanced
liftoff eval run --min-pass-rate 0.90</code></pre></div>
  <div class="rt-panel" data-rt="node" hidden><pre><code>npx --yes @tntgrowth/liftoff telemetry set langfuse --public-key "pk-lf-..." --secret-key "sk-lf-..."
npx --yes @tntgrowth/liftoff context-slim preview --mode balanced
npx --yes @tntgrowth/liftoff eval run --cli gemini --min-pass-rate 0.90</code></pre></div>
</div>

```text
[Context-Slim] Mode "balanced" reduced inbound batch tokens by 64.2% (quoted reply chains & null JSON keys pruned).
[Golden-Eval] Evaluated 22 captured human-correction cases on gemini: 21/22 passed (95.5% >= 0.90 threshold).
```

- **Scrubbed OTLP, Langfuse, Arize Phoenix & PostHog LLM Analytics (`src/agent/observability.ts`):** Deterministically derives W3C `traceId` values from `(agentSlug, runId)` so asynchronous Slack or Web UI `Approve` (`1.0`), `Dismiss` (`0.0`), and `Undo` (`0.0`) decisions attach directly to the originating run trace. Every span attribute and comment passes through `scrubSecrets()` and `safeExternalFetch()`.
- **Inbound Context Slimmer & FTS5 Scoped Memory (`src/agent/context-slimmer.ts` & `src/agent/memory.ts`):** Prunes `null`/empty JSON fields and UI metadata, collapses quoted email reply chains, deduplicates repeated log lines, masks oversized blobs behind SQLite references (`#ev-...`), and ranks `learned_rules` + `memory_entries` per batch via SQLite FTS5 BM25 + exponential recency decay.
- **Auto-Captured Golden Regression Suite (`src/agent/golden-eval.ts`):** Every operator `Dismiss`, `Undo`, or `item_override` automatically populates `eval_cases` in SQLite. Running `liftoff eval run` tests `RUBRIC.md` edits or candidate models in an isolated ephemeral database and exits non-zero (`exit 2`) if pass rate or urgent recall drops below threshold.
