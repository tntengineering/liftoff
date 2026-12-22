---
title: Multi-agent teams
description: Run unattended Orchestrator, Specialist, and Independent QA Reviewer workflows, parallel swarms, and guardrailed human + AI seats across subscription and open-weight models.
---

<div class="liftoff-themed-diagram">
  <img class="diagram-light" src="/liftoff/assets/multi-agent-banner.svg" alt="LiftOff multi-agent team topology" width="1200" height="320" />
  <img class="diagram-dark" src="/liftoff/assets/multi-agent-banner-dark.svg" alt="LiftOff multi-agent team topology" width="1200" height="320" />
</div>

Asking one giant prompt to triage 40 inbound signals, research historical context, draft fixes, and grade its own accuracy causes missed details and hallucinated citations, while multi-tab desktop sessions stop the moment you close your laptop. LiftOff provides three multi-agent execution modes that run unattended in the cloud or on demand from chat:

- **Scheduled Role Teams (`AGENT_MODE="team"`):** An Orchestrator delegates scoped tasks to isolated Specialist sandboxes and an Independent QA Reviewer (`src/agent/team.ts`).
- **Cross-CLI Teamwork (`liftoff teamwork`):** Combines different model strengths in one pass (for example Claude orchestrates, Gemini researches, Codex implements, and Claude reviews).
- **Bounded Map-Reduce Swarms (`liftoff swarm`):** Evaluates `20` to `100+` URLs, ad creatives, or accounts in parallel waves with ~100ms System-1 Specialty Judges.

## Three-stage unattended pipeline (`AGENT_MODE="team"`)

Use `AGENT_MODE="team"` when recurring work needs separation of duties between planning, execution, and verification so no specialist grades its own homework:

1. **Orchestrator (`agent/roles/orchestrator.md`):** Runs strictly `read-only`, inspects scrubbed inbound items, `RUBRIC.md`, active learned rules, and compacted memory, then assigns each item to a named specialist with an explicit `objective` and `acceptance_criteria`.
2. **Specialists (`agent/roles/implementer.md`, `researcher.md`, or custom roles):** Execute with bounded concurrency (`maxConcurrency`, default `2`). Each task runs inside an isolated directory (`<runDir>/team-sandboxes/<itemId>/`) so parallel tasks never overwrite one another's files.
3. **Independent QA Reviewer (`agent/roles/reviewer.md`):** Audits every deliverable `read-only` against `RUBRIC.md`, acceptance criteria, and deterministic `[ev-...]` citation rules. Rejected drafts receive a 1-pass targeted revision loop before secret scanning and publication.

**Plain-English Chat Prompt (Claude, Codex, Gemini, Antigravity, or Cursor):**

```text
Switch my agent to multi-agent team mode, add a read-only "security-auditor" specialist role running on Gemini, and execute one team run.
```

**CLI commands, flags, and sample output:**

```bash
# Add, pause, resume, or remove specialist roles in agent/team.json:
liftoff agents add-role security-auditor --cli gemini --sandbox read-only \
  --instructions agent/roles/security-auditor.md
liftoff agents pause-role security-auditor
liftoff agents resume-role security-auditor

# Run the three-stage Orchestrator -> Specialists -> QA pipeline:
liftoff run --mode team
```

```text
[Team] Orchestrator (claude, read-only) assigned 4 task(s) across researcher, implementer, security-auditor.
[Team] Specialists completed (maxConcurrency=2, 1 cache hit, 3 fresh deliverables).
[Team] Independent QA Reviewer (claude, read-only): 4/4 passed citation & rubric checks (1 targeted revision).
```

## Cross-CLI `teamwork` & bounded parallel `swarm`

Use `liftoff teamwork` when you want multiple AI harnesses to collaborate on a specific engineering, research, or marketing deliverable right now (and optionally `--save` that role topology into `agent/team.json`). Use `liftoff swarm` when auditing dozens of independent items (landing pages, ad creatives, vendor invoices, or accounts) in parallel with a fast System-1 Specialty Judge (`gemini-decision-2`, `jev`, `shieldgemma:2b`, or `llama-guard3:1b`).

**Plain-English Chat Prompts:**

- **Cross-CLI Teamwork:** `"Use teamwork with Claude as orchestrator and reviewer, Gemini as researcher, and Codex as implementer to audit our checkout funnel drop-off and save the team config."`
- **Map-Reduce Swarm:** `"Run a parallel swarm across our 30 active landing page URLs, batching 2 workers at a time with gemini-decision-2 scoring each page."`

**CLI commands, flags, and sample output:**

```bash
# Cross-CLI multi-agent collaboration across Claude, Gemini, Codex, Grok, Muse, or Ollama:
liftoff teamwork "Prepare Q1 renewal risk brief and stage CRM follow-up drafts" \
  --orchestrator claude \
  --researcher gemini \
  --implementer codex \
  --reviewer claude \
  --save

# Bounded parallel Map-Reduce swarm across URLs or a JSON/JSONL items file:
liftoff swarm \
  --urls "https://example.com/pricing,https://example.com/enterprise" \
  --concurrency 2 \
  --judge gemini-decision-2 \
  --threshold 0.75

# Zero-cost synthetic dry-run to benchmark concurrency and SQLite step_cache behavior:
liftoff swarm --count 24 --concurrency 4 --dry-run
```

```json
{
  "runId": "swarm-20261221-184800",
  "status": "completed",
  "concurrency": 2,
  "peakActiveWorkers": 2,
  "itemsTotal": 2,
  "workerCacheHits": 0,
  "judgeModel": "gemini-decision-2",
  "judgePassCount": 2,
  "itemsActionRequired": 1
}
```

## Mixing subscriptions & open-weight models (`agent/team.json`)

Assign high-reasoning flat-rate subscriptions (`claude`, `codex`, `gemini`) to planning, code edits, and final QA while routing high-volume read-only research to `$0` local open-weight models (`ollama`) in `agent/team.json`:

```json
{
  "maxConcurrency": 2,
  "maxRevisionRounds": 1,
  "orchestrator": {
    "cli": "claude",
    "sandbox": "read-only",
    "instructionsPath": "agent/roles/orchestrator.md"
  },
  "implementers": {
    "researcher": {
      "cli": "ollama",
      "sandbox": "read-only",
      "instructionsPath": "agent/roles/researcher.md"
    },
    "implementer": {
      "cli": "codex",
      "sandbox": "workspace-write",
      "instructionsPath": "agent/roles/implementer.md"
    }
  },
  "reviewer": {
    "cli": "claude",
    "sandbox": "read-only",
    "instructionsPath": "agent/roles/reviewer.md"
  }
}
```

## VM sizing for parallel workers & crash checkpoints

Running too many simultaneous CLI processes on a small VM triggers Linux `OOM` kills, while over-provisioning cloud VMs wastes money. Size your runner based on how many specialists must execute at the exact same second:

- **`$0.00/mo` on `e2-micro` (`1 GB` RAM + `4 GB` swapfile) at `maxConcurrency: 2`:** Default setting. Safely runs `2` parallel subscription CLI workers (`claude`, `codex`, or `gemini`) with zero compute charges on Google Cloud Always-Free (`us-east1`, `us-west1`, `us-central1`).
- **`4` to `5+` parallel tasks at `$0.00/mo` (batched 2-at-a-time):** Keep `maxConcurrency: 2` (or `liftoff swarm --concurrency 2`). LiftOff queues `4`, `10`, or `50` specialist tasks into clean 2-worker batches, checkpointing every completed Orchestrator plan, Specialist output, and QA verdict in SQLite's `step_cache` so an interrupted run resumes immediately without re-running finished tasks.
- **`4` to `5+` simultaneous workers (`e2-small` / Hetzner `CX22`):** When wall-clock latency matters and you want `4` to `10` workers running simultaneously (or local `2.4 GB+` `ollama` weights), step up to Hetzner `CX22` (`4 GB` RAM, `2` vCPU, `~$4.50/mo`) or GCP `e2-small` (`2 GB` RAM, `~$12.23/mo`) / `e2-medium` (`4 GB` RAM) with `--allow-paid`.

**Plain-English Chat Prompt:**

```text
Check our live VM RAM headroom for running 4 parallel team workers, and tell me the exact monthly dollar difference between batching 2-at-a-time on our $0 e2-micro VM versus stepping up to CX22 or e2-small.
```

**CLI commands and sample output:**

```bash
# Check live VM RAM headroom and exact next-tier monthly price delta:
liftoff cost --live
```

```text
VM Capacity Check: 1.0 GB RAM + 4.0 GB swap (e2-micro, $0.00/mo)
  Current maxConcurrency=2 (~620 MB peak) -> SAFE ($0.00/mo)
  For 4+ simultaneous workers: keep maxConcurrency=2 ($0.00/mo batched) or step up to CX22 (~$4.50/mo) / e2-small (~$12.23/mo).
```

## Org Seat Guardrails & Protected Deliverable Saves (`/agents` & `liftoff guard ledger`)

Unattended cloud teams work alongside human marketers, analysts, operators, and engineers using Claude Code and Codex on their own machines. Enrolling human seats with `liftoff guard enroll` prevents accidental production damage and preserves every finished deliverable in the `/agents` **Org Seat & Protected Deliverable Ledger**:

- **Real-time `PreToolUse` firewall:** Blocks `rm -rf`, `git push --force`, protected `main` pushes, and `.env` exfiltration, while automatically rewriting live CMS publishes, formula-overwriting sheet edits, and external client emails into `/actions` drafts.
- **Session-stop Protected Deliverable Saves:** Snapshots deliverables into `.agent-data/` on session completion, quarantines any file containing raw credentials, and records `SHA-256` plus post-quantum `SHA-384` and `SHA3-256` digests (`liftoff guard ledger` and `GET /api/org-guardrails`).

**Plain-English Chat Prompt:**

```text
Enroll alex@example.com as an analyst in Managed Team Guardrails with an isolated sandbox branch, and show the latest protected deliverable saves in the ledger.
```

**CLI commands, flags, and sample output:**

```bash
# Enroll a seat and create an isolated sandbox worktree + draft branch:
liftoff guard enroll --role analyst --user alex@example.com --harness both
liftoff guard isolate --user alex@example.com

# View seat activity, staged PreToolUse intercepts, and Protected Deliverable Saves:
liftoff guard ledger
```

```text
Team Guardrails Ledger: 2 seat(s) | 1 blocked | 3 staged | 8 protected save(s)
  - Seat: alex@example.com [analyst] lastActive=2026-12-21T18:40:12Z branch=draft/alex-cohort-sql
  - [PROTECTED_SAVE] alex@example.com (analyst) Stop: 3 deliverable file(s) sealed (SHA-256 + SHA-384/SHA3-256)
```
