---
title: Migrating a local agent
description: Move an existing Claude Code, OpenAI Codex, or script-based local agent folder into autonomous 24/7 cloud execution.
---

Import an existing folder from your laptop via chat (`liftoff_import_folder` MCP tool), `/setup`, or CLI:

```bash
npm run agent:import -- ~/Desktop/my-local-agent
```

`agent:import` copies prompts (`CLAUDE.md`, `AGENTS.md`, `GEMINI.md`), `.claude/` and `.agents/` skills, `.mcp.json`, and scripts into `agent/workspace/` while automatically skipping `.env` and private key files.

## Choosing an execution mode (`AGENT_MODE`)

| Mode | Best fit | How it runs |
|---|---|---|
| `workspace` | Existing folder with `CLAUDE.md` / `AGENTS.md`, skills, `.mcp.json`, or scripts | Runs your workspace directly inside `agent/workspace/` (`read-only` or `workspace-write`). |
| `pipeline` | Structured API / SQL triage queues | Collects items (`src/agent/collector.ts` + `agent/connectors.json`), scores uncached items against `agent/RUBRIC.md` with strict JSON Schema validation, and writes to `agent.db`. |
| `hybrid` (default) | Triage queues + executive summary | Runs cached structured per-item evaluation first, then invokes `agent/workspace/` to write the run briefing. |
| `team` | Multi-stage research, implementation, and review | Runs `Orchestrator -> Specialists -> QA Reviewer` (`agent/team.json`). |

## Local verification before cloud deploy

```bash
# 1. Initialize config files:
npm run agent:init

# 2. Check CLI sign-ins and runtime prerequisites:
npm run agent:doctor

# 3. Execute a local dry-run:
npm run agent:run -- --dry-run

# 4. Preview the dashboard locally:
npm run agent:serve
```
