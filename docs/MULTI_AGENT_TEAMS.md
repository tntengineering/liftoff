# Multi-Agent Orchestration (`AGENT_MODE=team`)

<p align="center">
  <img src="assets/multi-agent-banner.svg" alt="LiftOff Multi-Agent Team Engine — Orchestrator, Parallel Specialists, and Independent QA Reviewer" width="100%" />
</p>

LiftOff includes a built-in, crash-safe **Multi-Agent Team Engine** ([`src/agent/team.ts`](../src/agent/team.ts)) configured via [`agent/team.json`](../agent/team.json) and Markdown role instructions in [`agent/roles/`](../agent/roles/).

---

## 1. How It Works: `Orchestrator -> Specialists -> QA Reviewer`

```mermaid
flowchart LR
  IN["Inbound Signals + Memory"] --> ORCH["1. Orchestrator (read-only)"]
  ORCH -->|"Task Plan + Acceptance Criteria"| RES["2a. Researcher (read-only sandbox)"]
  ORCH -->|"Task Plan + Acceptance Criteria"| IMP["2b. Implementer (isolated workspace-write)"]
  RES --> REV["3. Independent QA Reviewer (read-only)"]
  IMP --> REV
  REV -->|"Rejected -> Required Fixes (1-pass loop)"| IMP
  REV -->|"Approved -> SQLite + Dashboard Trace"| OUT["Published Run & Team UI"]
```

1. **Orchestrator (`agent/roles/orchestrator.md`):**
   - Runs strictly `read-only`. Reads inbound signals, `RUBRIC.md`, active learned rules, and cross-run memory, then assigns each item to a named specialist (`implementer`, `researcher`, or any custom role you add to `agent/team.json`) with a clear `objective` and `acceptance_criteria`.
2. **Specialists / Implementers (`agent/roles/implementer.md`, `researcher.md`):**
   - Execute with bounded concurrency (`maxConcurrency`, default `2`).
   - Every task receives its **own isolated sandbox directory** (`<runDir>/team-sandboxes/<itemId>/`) so parallel implementers never step on each other's files.
3. **Independent QA Reviewer (`agent/roles/reviewer.md`):**
   - Audits every specialist's deliverable in a strict `read-only` sandbox against `RUBRIC.md`, the Orchestrator's `acceptance_criteria`, and deterministic `[ev-...]` citation checks.
   - If the Reviewer rejects a deliverable (`approved: false`), LiftOff automatically sends the exact `required_fixes` back to the specialist for **Revision Round 1** before publishing!

---

## 2. Mixing Subscriptions & Open-Source Models Across Roles (`agent/team.json`)

By default, every role uses `"cli": "inherit"` (inheriting `AGENT_CLI` from `agent.config.env`, so a single subscription or local open-source model works out of the box).

You can **mix frontier subscriptions and open-source models across roles**—for example, using **Claude** or **Codex** for orchestration/review while routing high-volume specialist passes to **Ollama (`qwen3`, `llama3.3`, `deepseek-r1`)**, **`openai-compat` (`vLLM` / `LM Studio`)**, or **Gemini**:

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
      "cli": "gemini",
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

Before starting a `team` run, LiftOff automatically verifies subscription auth for every unique CLI referenced in `agent/team.json`.

---

## 3. Crash Checkpoints & Hardware Sizing

- **SQLite Task Checkpoints:** The Orchestrator plan, each specialist deliverable, and each QA review verdict are individually cached in SQLite's `step_cache`. If a VM restarts mid-workflow, completed specialist tasks are recovered instantly without re-running.
- **VM Sizing Tip:** Sequential or 2-worker teams (`"maxConcurrency": 2`) run comfortably on the default `e2-micro` + 4 GB swapfile. If you increase `maxConcurrency` to `4+` heavy parallel implementers, set `GCE_MACHINE_TYPE="e2-small"` or `"e2-medium"` in `agent.config.env`.
