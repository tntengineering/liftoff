---
title: Migrating a local agent
description: Move an existing Claude Code, OpenAI Codex, Python, or Node laptop workflow into unattended 24/7 cloud execution with Shadow Mode validation and multi-seat failover.
---

Many high-value internal agents start as a folder of scripts, `CLAUDE.md` / `AGENTS.md` instructions, and `.env` files on one builder's laptop. The workflow breaks down as soon as that person goes on vacation, closes their laptop at midnight, hits a single-seat rate limit, or leaves the team with no handoff runbook.

Use `liftoff import` and the 5-step migration flow below when you want to move an existing local agent or GitHub repository onto an unattended cloud VM without rewriting your domain scripts, leaking `.env` secrets, or spamming live Slack channels before the cloud output matches your laptop baseline.

## Quick import from chat or CLI

Run `liftoff import` (or ask your AI assistant to run `liftoff_configure_agent` / `/migrate-repo`) to copy `CLAUDE.md`, `AGENTS.md`, `GEMINI.md`, `.claude/` and `.agents/` skills, `.mcp.json`, and scripts into `agent/workspace/` while automatically skipping `.env`, `.pem`, and private key files.

**Plain-English Chat Prompt:**

```text
Migrate my local folder ~/Desktop/client-retention-bot into a LiftOff cloud project at ~/CloudAgents/client-retention. Skip all .env files, keep data pulls in plain code, and start in silent Shadow Mode.
```

**CLI commands + sample output:**

```bash
npx --yes @tntgrowth/liftoff@latest bootstrap "Client Retention Agent" --dir ~/CloudAgents/client-retention
cd ~/CloudAgents/client-retention
npx --yes @tntgrowth/liftoff@latest import ~/Desktop/client-retention-bot
```

```text
[OK] Scaffolded LiftOff project at ~/CloudAgents/client-retention
[OK] Imported 14 workspace files into agent/workspace/ (skipped .env, service-account.pem)
```

## End-to-end walkthrough: moving a Client Retention Agent to the cloud

Suppose an account operations lead built a **Client Retention Agent** on their laptop that pulls HubSpot renewal dates, ClickUp delivery blockers, and call transcripts twice a week, scores churn risk in Claude Code, and posts an HTML scorecard plus Slack alerts. Here is the exact sequence to move it to 24/7 cloud production safely.

### Step 1: Separate plain-code data pulls from AI scoring

Letting an interactive LLM subagent paginate through REST APIs or raw SQL tables burns your subscription quota on deterministic JSON plumbing. Keep data pulls in plain Python, Node.js, or read-only SQL connectors (`agent/connectors.json` or `agent/workspace/scripts/pull_retention_signals.py`) so the subscription CLI (`Claude`, `Codex`, or `Gemini`) wakes up only to score changed client records against `agent/RUBRIC.md`.

`buildSubscriptionSafeEnv` automatically strips `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, and `GEMINI_API_KEY` during evaluation so background runs never generate per-token API bills.

**Plain-English Chat Prompt:**

```text
Wire HubSpot deals and ClickUp blockers as read-only connectors in agent/connectors.json, keep our Python transcript poller as a plain-code collector, and seal our HubSpot and ClickUp tokens inside LiftOff's encrypted vault with zero .env files.
```

**CLI commands + sample output:**

```bash
# Connect read-only inbound sources and wrap any database/CRM connectors in safety guards:
npx --yes @tntgrowth/liftoff@latest connect hubspot
npx --yes @tntgrowth/liftoff@latest connect clickup
npx --yes @tntgrowth/liftoff@latest guard check

# Move credentials out of laptop .env files into the zero-.env AES-256-GCM vault:
npx --yes @tntgrowth/liftoff@latest vault migrate --shred
npx --yes @tntgrowth/liftoff@latest vault status
```

```text
[OK] Migrated 3 secret keys into encrypted AES-256-GCM vault and shredded plaintext .env
[PASS] Connector Guard: read-only scopes verified; destructive CRM deletes blocked
```

### Step 2: Schedule `"Tue and Thu at 12:15 AM ET"` in silent `Shadow Mode`

Never point a newly migrated cloud agent straight at a shared `#client-retention` Slack channel on night one. Set the production schedule (`"Tue and Thu at 12:15 AM ET"`) while locking the **Trust Graduation Dial** to `shadow` (`--no-alerts`) so the cloud runner evaluates real Tuesday and Thursday snapshots silently and lets you compare them side by side against your laptop baseline.

**Plain-English Chat Prompt:**

```text
Schedule the Client Retention Agent for "Tue and Thu at 12:15 AM ET" in America/New_York, set the Trust Graduation Dial to silent Shadow Mode so zero Slack alerts fire yet, and run a dry-run baseline comparison.
```

**CLI commands + sample output:**

```bash
# Verify how LiftOff parses the plain-English schedule into a systemd timer:
npx --yes @tntgrowth/liftoff@latest resolve-schedule "Tue and Thu at 12:15 AM ET"

# Lock the agent into silent Shadow Mode and capture Golden Eval baseline cases:
npx --yes @tntgrowth/liftoff@latest trust set shadow
npx --yes @tntgrowth/liftoff@latest run --dry-run
npx --yes @tntgrowth/liftoff@latest eval capture
npx --yes @tntgrowth/liftoff@latest eval run --min-pass-rate 0.90
```

```text
Schedule: "Tue and Thu at 12:15 AM ET" -> OnCalendar=Tue,Thu *-*-* 00:15:00 America/New_York
[OK] Trust Graduation Dial: Shadow Mode (Silent) - outbound Slack/Email digests suppressed
[PASS] Golden Eval Suite: 14/15 baseline items matched expected priority & @owner (93.3% >= 90.0%)
```

### Step 3: Add multi-seat usage failover & owner-only watchdog alerts

If a heavy end-of-quarter Tuesday run hits Seat 1's usage window at 12:40 AM, a single-account script aborts mid-batch. Configure a multi-seat failover chain (`claude:seat1 -> claude:seat2 -> codex`) and built-in token-saving compression so unfinished items resume automatically from SQLite's batch checkpoint (`CONTINUATION.md`).

**Plain-English Chat Prompt:**

```text
Set up automatic failover from claude:seat1 to claude:seat2 and then codex if a midnight retention run hits a usage limit, turn on lite token-saver mode, and check our account chain status.
```

**CLI commands + sample output:**

```bash
npx --yes @tntgrowth/liftoff@latest accounts chain "claude:seat1,claude:seat2,codex" --policy automatic
npx --yes @tntgrowth/liftoff@latest token-saver lite
npx --yes @tntgrowth/liftoff@latest accounts list
```

```text
[OK] Saved failover chain: claude:seat1 -> claude:seat2 -> codex (policy: automatic checkpoint resume)
[OK] Token-saver mode: lite (-30% internal reasoning tokens; client summaries unchanged)
```

### Step 4: Deploy to the cloud & verify live health

Deploy onto a `$0.00/mo` Always-Free VM (or any preferred cloud host) with the `python` and `database` workstation toolpacks installed and `--no-alerts` armed while Shadow Mode validation finishes.

**Plain-English Chat Prompt:**

```text
Deploy our Client Retention Agent to Google Cloud on the $0.00/mo free tier with Python and database toolpacks, keep outbound alerts suppressed during Shadow Mode, sync vault secrets, and run post-deploy live verification.
```

**CLI commands + sample output:**

```bash
npx --yes @tntgrowth/liftoff@latest vault sync -c gcp
npx --yes @tntgrowth/liftoff@latest deploy -c gcp \
  --tools python,database \
  --no-alerts \
  --connect-subscription
npx --yes @tntgrowth/liftoff@latest verify-live
```

```text
[OK] Provisioned GCP VM (e2-micro, $0.00/mo Always-Free tier) with toolpacks: python, database
[OK] Systemd schedule armed: Tue,Thu 00:15 America/New_York (Shadow Mode: alerts suppressed)
[PASS] Live Verification: SQLite WAL ok | Secret redaction ok | /mcp auth 401 gate ok | SSRF guard ok
```

### Step 5: Hand over to operations & graduate out of Shadow Mode

Once 3+ shadow runs (10+ reviewed client items) reach 90%+ agreement with your ops lead, share the `/team` console, export a zero-secret `.agent-data/VM-HANDOFF.md` runbook so no knowledge stays trapped on one person's laptop, and graduate the Trust Dial to `approval`.

**Plain-English Chat Prompt:**

```text
Share Editor access with ops-lead@company.com, issue a 7-day read-only client link for Acme Corp, save the VM handoff runbook, and graduate our Retention Agent from Shadow Mode to Approval Required.
```

**CLI commands + sample output:**

```bash
npx --yes @tntgrowth/liftoff@latest cloud share ops-lead@company.com
npx --yes @tntgrowth/liftoff@latest share-link create --client acme --name "Acme Corp" --ttl 7
npx --yes @tntgrowth/liftoff@latest handoff --save
npx --yes @tntgrowth/liftoff@latest trust set approval
```

```text
[OK] Granted dashboard access to ops-lead@company.com
[OK] Saved zero-secret operations handoff card: .agent-data/VM-HANDOFF.md
[OK] Trust Graduation Dial: Approval Required (digests active; external actions staged in /actions)
```

## Choosing an execution mode (`AGENT_MODE`)

Pick the `AGENT_MODE` in `agent.config.env` that matches how your existing code is structured:

| Mode | Best fit | How it runs |
|---|---|---|
| `workspace` | Existing folder with `CLAUDE.md` / `AGENTS.md`, skills, `.mcp.json`, or custom runner scripts | Runs your workspace directly inside `agent/workspace/` (`read-only` default or `workspace-write`). |
| `pipeline` | Structured API / SQL triage queues | Collects items (`src/agent/collector.ts` + `agent/connectors.json`), skips unchanged SHA-256 cached rows, scores deltas against `agent/RUBRIC.md`, and writes to `agent.db`. |
| `hybrid` (default) | Triage queues + executive briefing | Runs cached structured per-item evaluation first, then invokes `agent/workspace/` (or hosted `agent/artifact/` UI) to synthesize the run briefing. |
| `team` | Multi-stage research, implementation, and QA | Runs `Orchestrator -> Specialists -> QA Reviewer` across one or multiple AI CLIs (`agent/team.json`). |

## Local verification across all four runtimes

Run these read-only checks locally in whichever runtime your team standardizes on before cutting over a production schedule:

<div class="runtime-tabs" data-runtime-tabs>
  <div class="rt-bar" role="tablist" aria-label="Choose runtime">
    <button type="button" class="rt-tab" role="tab" data-rt="cli" aria-selected="true">liftoff CLI (Any Runtime)</button>
    <button type="button" class="rt-tab" role="tab" data-rt="python" aria-selected="false">Python (uvx)</button>
    <button type="button" class="rt-tab" role="tab" data-rt="go" aria-selected="false">Go</button>
    <button type="button" class="rt-tab" role="tab" data-rt="rust" aria-selected="false">Rust</button>
    <button type="button" class="rt-tab" role="tab" data-rt="node" aria-selected="false">Node (npx)</button>
  </div>
  <div class="rt-panel" data-rt="cli"><pre><code>liftoff init
liftoff doctor
liftoff preview
liftoff run --dry-run
liftoff serve</code></pre></div>
  <div class="rt-panel" data-rt="python" hidden><pre><code>uvx --from git+https://github.com/tntengineering/liftoff liftoff bootstrap "Migrated Agent"
uvx --from git+https://github.com/tntengineering/liftoff liftoff doctor
uvx --from git+https://github.com/tntengineering/liftoff liftoff run --dry-run</code></pre></div>
  <div class="rt-panel" data-rt="go" hidden><pre><code>go install github.com/tntengineering/liftoff/cmd/liftoff@latest
liftoff bootstrap "Migrated Agent"
liftoff doctor
liftoff run --dry-run</code></pre></div>
  <div class="rt-panel" data-rt="rust" hidden><pre><code>cargo install --git https://github.com/tntengineering/liftoff
liftoff bootstrap "Migrated Agent"
liftoff doctor</code></pre></div>
  <div class="rt-panel" data-rt="node" hidden><pre><code>npx --yes @tntgrowth/liftoff@latest init
npx --yes @tntgrowth/liftoff@latest doctor
npx --yes @tntgrowth/liftoff@latest preview</code></pre></div>
</div>
