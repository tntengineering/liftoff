---
title: Fleet, capacity & cost
description: Co-host multiple agents on one server for $0.00/mo extra compute, size VMs for parallel workers, audit Org Seat & Protected Deliverable Saves, and inspect live monthly spend.
---

Teams adopting AI agents hit two avoidable problems: spinning up a separate $7 to $20/mo server for every new workflow, and losing visibility when marketers, analysts, or operators run local Claude and Codex sessions without guardrails. LiftOff solves both from the **Agents & Cost** console (`/agents`), in chat (`/agents`, `/pause`, `/cost`), or via the `liftoff` CLI across Node.js, Python, Go, and Rust.

Use this page when co-hosting additional agents at `$0.00/mo` incremental server spend, sizing VMs for parallel `team` or `swarm` workers, auditing enrolled team seats and protected deliverable snapshots, or checking live cross-cloud spend.

## Fleet lifecycle & `$0.00/mo` co-hosting (`liftoff agents`)

Creating a second or third scheduled workflow does not require another cloud VM. Passing `--share-host` places each new agent into isolated `/opt/<slug>`, `/var/lib/<slug>`, and `<slug>-run.timer` units on your existing runner so server bills never double-count. Pausing an unshared Google Cloud agent stops its Compute Engine VM (`TERMINATED`, `$0.00/mo` compute) while keeping its persistent disk, GCS backups, and Secret Manager tokens intact.

**Plain-English Chat Prompt (Claude, Codex, Gemini, Antigravity, or Cursor):**

```text
List all agents in my fleet with their current monthly cost, add a co-hosted "Churn Signal Radar" agent running every hour on my existing server for $0.00/mo extra compute, and show me how to pause it over the holiday weekend.
```

**CLI commands, flags, and sample output:**

```bash
# List agents, schedules, status, and monthly infrastructure cost:
liftoff agents list

# Add a co-hosted agent on your existing server ($0.00/mo extra compute):
liftoff agents add "Churn Signal Radar" --cli claude --schedule "Every hour" --share-host

# Pause or resume an agent (preserves full SQLite & external DB history):
liftoff pause churn-signal-radar
liftoff resume churn-signal-radar

# Decommission cloud timers/VM and remove from fleet:
liftoff agents remove churn-signal-radar --cloud
```

```text
Fleet Summary (2 agents, $0.00/mo total incremental compute):
  1. revenue-ops-radar     [ACTIVE]   Every weekday at 8:00am   gcp e2-micro ($0.00/mo Always-Free)
  2. churn-signal-radar    [ACTIVE]   Every hour                co-hosted on revenue-ops-radar ($0.00/mo extra)
```

## VM sizing for parallel agents (`e2-micro` vs `e2-small` / `CX22`)

Each active subscription CLI subprocess (`claude`, `codex`, `gemini`) uses roughly `180 MB` to `320 MB` of resident memory while streaming JSON evaluations. Choosing the right concurrency and VM tier prevents Linux Out-Of-Memory (`OOM`) kills without paying for idle RAM:

| Workload profile | Recommended VM & concurrency | Monthly infra cost | Why it fits |
|---|---|---|---|
| **1 to 3 staggered agents or `maxConcurrency: 2` parallel workers** | Google Cloud `e2-micro` (`1 GB` RAM + `4 GB` swapfile) or Azure `Standard_B1s` | **`$0.00/mo`** | `4 GB` swap absorbs short CLI spikes while `maxConcurrency: 2` caps simultaneous Node/CLI memory well inside `1 GB` physical RAM. |
| **4 to 5+ worker tasks on a `$0.00/mo` budget** | Keep `e2-micro` (`1 GB` RAM + `4 GB` swapfile) and batch **2-at-a-time** (`maxConcurrency: 2` or `--concurrency 2`) | **`$0.00/mo`** | Evaluates `20` to `100+` items in safe 2-worker waves with SHA-256 `step_cache` checkpoints and zero paid upgrade required. |
| **4 to 10+ simultaneous workers (`swarm` / `team`) or local `ollama` vision/judge weights** | Hetzner `CX22` (`4 GB` RAM, `2` vCPU) or GCP `e2-small` (`2 GB` RAM) / `e2-medium` (`4 GB` RAM) via `--allow-paid` | **`~$4.50/mo`** (`CX22`) or **`~$12.23/mo`** (`e2-small`) | Dedicated RAM runs `4` to `10` workers simultaneously or keeps `2.4 GB` quantized models (`qwen2.5-vl:3b`) resident in memory. |

LiftOff's runtime watchdog (`src/agent/watchdog.ts`) estimates peak RAM across co-hosted agents, `team` workers, UI servers, and `ollama` models. When estimated usage crosses `75%` on a `$0.00/mo` VM, LiftOff never upgrades your server behind your back; it posts the exact next-tier machine ID and monthly dollar delta (`+$X.XX/mo`) to Slack, Microsoft Teams, and `/agents`.

**Plain-English Chat Prompt:**

```text
Run a read-only Map-Reduce swarm across 24 campaign URLs batched 2-at-a-time so it stays within our $0.00/mo e2-micro RAM budget, then run cross-CLI teamwork with Claude orchestrating, Gemini researching, and Codex implementing.
```

**CLI commands, flags, and sample output (`liftoff swarm` & `liftoff teamwork`):**

```bash
# Batch 24 items 2-at-a-time on a $0.00/mo 1 GB e2-micro VM with a ~100ms System-1 Judge:
liftoff swarm --count 24 --concurrency 2 --judge gemini-decision-2 --dry-run

# On a 4 GB CX22 / e2-medium VM, fan out 8 workers in parallel across live URLs:
liftoff swarm --urls "https://acme.com/pricing,https://acme.com/demo" --concurrency 8 --judge jev

# Run cross-CLI multi-agent teamwork across Claude, Gemini, and Codex:
liftoff teamwork "Audit Q4 paid search landing pages for broken forms and CPA spikes" \
  --orchestrator claude \
  --researcher gemini \
  --implementer codex \
  --reviewer claude \
  --save
```

```text
Swarm Run Completed (runId=swarm-20261221-1845, concurrency=2, peakActiveWorkers=2):
  Items evaluated: 24 (workerCacheHits=6, judgeModel=gemini-decision-2, actionRequired=3)
  RAM Headroom:    PASS (fits 1 GB e2-micro + 4 GB swap at $0.00/mo)
```

## Org Seat Guardrails & Protected Deliverable Saves (`/agents` & `liftoff guard ledger`)

When marketers, analysts, operators, and builders use Claude Code or OpenAI Codex on their laptops, two risks come up: a destructive shell or live-publish tool call can hit production without review, or hours of finished deliverables can be lost when a local session closes without committing.

Enrolling team members with `liftoff guard enroll` connects their local AI sessions to the **Org Seat & Protected Deliverable Ledger** displayed on `/agents` (and served as JSON at `GET /api/org-guardrails`):

- **Role-scoped `PreToolUse` blast-radius caps:** Enforces per-role limits (`marketer`, `analyst`, `operator`, `builder`) on bulk record edits, daily ad-spend deltas, protected `main` branch pushes, and live CMS/outbox mutations, staging high-impact writes in `/actions` instead of executing raw calls.
- **Isolated draft worktrees (`liftoff guard isolate`):** Confines non-builder file edits inside an isolated sandbox directory and draft Git branch so production files stay untouched.
- **Protected Deliverable Saves on session stop:** Automatically snapshots created or updated deliverables when a session finishes, scrubs any accidental secrets into quarantine, and seals every file with `SHA-256` plus post-quantum `SHA-384` and `SHA3-256` digests (`ProtectedDeliverableSnapshot`).

**Plain-English Chat Prompt:**

```text
Enroll maya@example.com in Managed Team Guardrails with the marketer role across Claude and Codex, then print our Org Guardrails seat and protected deliverable ledger.
```

**CLI commands, flags, and sample output:**

```bash
# Enroll a teammate seat (roles: marketer | analyst | operator | builder):
liftoff guard enroll --role marketer --user maya@example.com --harness both

# Inspect enrolled seats, blocked/staged PreToolUse events, and Protected Deliverable Saves:
liftoff guard ledger
liftoff guard ledger --json
```

```text
Team Guardrails Ledger: 3 seat(s) | 2 blocked | 5 staged | 14 protected save(s)
  - Seat: maya@example.com [marketer] lastActive=2026-12-21T18:20:00Z branch=draft/maya-q4-lp
  - [STAGE_APPROVAL] maya@example.com (marketer) webflow.publish_site: Rewritten to Draft Staging Twin (act-stg-108)
  - [PROTECTED_SAVE] maya@example.com (marketer) Stop: Saved 4 deliverable file(s) (SHA-256 + SHA-384/SHA3-256 verified)
```

## Cross-cloud peer mesh & live cost engine (`/cost`)

When teams run separate agents across different clouds or departments (for example a RevOps agent on Google Cloud and a Product Analytics agent on Cloudflare or Hetzner), `link-peer` and `dispatch-peer` exchange `HMAC-SHA256`-signed handoffs over HTTPS (`AGENT_MESH_SECRET`) while `liftoff cost --fleet --live` aggregates real-time monthly spend in one table.

**Plain-English Chat Prompt:**

```text
Show me a live monthly infrastructure and token cost breakdown across my entire agent fleet, and verify that per-token API billing is $0.00/mo.
```

**CLI commands, flags, and sample output:**

```bash
# Inspect live monthly and month-to-date infrastructure spend across all agents:
liftoff cost --fleet --live
liftoff cost --fleet --live --json
```

```text
LiftOff Fleet Cost Report (live probe):
  AI Token Billing:      $0.00/mo (ALLOW_API_KEY_BILLING=false, flat-rate subscriptions active)
  revenue-ops-radar:     $0.00/mo (gcp e2-micro RUNNING in us-east1-b, Always-Free eligible)
  churn-signal-radar:    $0.00/mo (co-hosted via --share-host on revenue-ops-radar)
  Total Monthly Infra:   $0.00/mo
```

| Platform | Detection method | Typical monthly host cost |
|---|---|---|
| **AI token usage** | Verifies `ALLOW_API_KEY_BILLING=false` | `$0.00/mo` |
| **Google Cloud (`gcp`)** | `GCE_MACHINE_TYPE`, `GCP_REGION`, live `RUNNING`/`TERMINATED` state | `$0.00/mo` (`e2-micro` US Always-Free or paused) or `~$6.91/mo` standard |
| **AWS Lightsail (`lightsail`)** | AWS DMI + RAM tier | `$0.00/mo` first 90 days (`micro_3_0`), then `$3.50` to `$5.00/mo` |
| **Microsoft Azure (`azure`)** | `AZURE_VM_SIZE` (`Standard_B1s` / `Standard_B1ms`) | `$0.00/mo` (12-mo free tier) or `~$7.59/mo` pay-as-you-go |
| **DigitalOcean (`digitalocean`)** | Droplet RAM (`/proc/meminfo` + DMI) + optional Spaces | `$4.00` to `$6.00/mo` (shared across co-hosted agents) |
| **Linode / Akamai (`linode`)** | DMI vendor + Nanode / Standard RAM tier | `$5.00/mo` (`g6-nanode-1`) |
| **Hetzner (`hetzner`)** | DMI vendor + RAM tier (`CX22` / `CX32`) | `~$4.50/mo` (`4 GB` RAM, `2` vCPU) |
| **Cloudflare (`cloudflare`)** | R2 `<10 GB` + Access `<=50` users free tiers + Containers | `$0.00` to `$5.00/mo` |
| **Fly.io / Render / Railway** | `FLY_VM_MEMORY_MB` or starter plan mapping | `$0.00` (Render Free) or `$1.94` to `$7.00/mo` |
| **Docker / Local** | Self-hosted container or workstation | `$0.00/mo` |
