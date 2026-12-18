---
title: Multi-agent teams
description: Run unattended Orchestrator, Specialist, and Independent QA Reviewer workflows across subscription and open-weight models.
---

<div class="liftoff-themed-diagram">
  <img class="diagram-light" src="/liftoff/assets/multi-agent-banner.svg" alt="LiftOff multi-agent team topology" width="1200" height="320" />
  <img class="diagram-dark" src="/liftoff/assets/multi-agent-banner-dark.svg" alt="LiftOff multi-agent team topology" width="1200" height="320" />
</div>

Setting `AGENT_MODE="team"` activates LiftOff's multi-agent orchestration engine (`src/agent/team.ts`), configured via `agent/team.json` and Markdown role prompts in `agent/roles/`.

## Stage pipeline

1. **Orchestrator (`agent/roles/orchestrator.md`):** Runs `read-only`, inspects scrubbed inbound items, `RUBRIC.md`, active learned rules, and compacted memory, then assigns each item to a named specialist with an explicit `objective` and `acceptance_criteria`.
2. **Specialists (`agent/roles/implementer.md`, `researcher.md`, or custom roles):** Execute with bounded concurrency (`maxConcurrency`, default `2`). Each task runs inside an isolated directory (`<runDir>/team-sandboxes/<itemId>/`).
3. **Independent QA Reviewer (`agent/roles/reviewer.md`):** Audits every deliverable `read-only` against `RUBRIC.md`, acceptance criteria, and deterministic `[ev-...]` citation rules. Rejected drafts receive a 1-pass targeted revision loop before secret scanning and publication.

## Mixing subscriptions & open-weight models (`agent/team.json`)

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

## Crash checkpoints & VM sizing

- **Stage-level `step_cache`:** Orchestrator plans, specialist deliverables, and QA verdicts checkpoint individually in SQLite so interrupted runs resume without repeating completed specialist passes.
- **RAM guidance:** `maxConcurrency: 2` fits on a 1 GB VM (`e2-micro` + 4 GB swapfile). For `4+` concurrent workers or local `ollama` weights, use `e2-small` / `e2-medium` or check `/cost` for exact RAM headroom.
