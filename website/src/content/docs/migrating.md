---
title: Migrating a local agent
description: Move an existing Claude Code, OpenAI Codex, or script-based local agent folder into autonomous 24/7 cloud execution.
---

Import an existing folder from your laptop via chat (`liftoff_import_folder` MCP tool), `/setup`, or CLI:

```bash
liftoff import ~/Desktop/my-local-agent
```

`liftoff import` copies prompts (`CLAUDE.md`, `AGENTS.md`, `GEMINI.md`), `.claude/` and `.agents/` skills, `.mcp.json`, and scripts into `agent/workspace/` while automatically skipping `.env` and private key files.

## Choosing an execution mode (`AGENT_MODE`)

| Mode | Best fit | How it runs |
|---|---|---|
| `workspace` | Existing folder with `CLAUDE.md` / `AGENTS.md`, skills, `.mcp.json`, or scripts | Runs your workspace directly inside `agent/workspace/` (`read-only` or `workspace-write`). |
| `pipeline` | Structured API / SQL triage queues | Collects items (`src/agent/collector.ts` + `agent/connectors.json`), scores uncached items against `agent/RUBRIC.md` with strict JSON Schema validation, and writes to `agent.db`. |
| `hybrid` (default) | Triage queues + executive summary | Runs cached structured per-item evaluation first, then invokes `agent/workspace/` to write the run briefing. |
| `team` | Multi-stage research, implementation, and review | Runs `Orchestrator -> Specialists -> QA Reviewer` (`agent/team.json`). |

## Local verification before cloud deploy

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
  <div class="rt-panel" data-rt="node" hidden><pre><code>npx --yes github:tntengineering/liftoff init
npx --yes github:tntengineering/liftoff doctor
npx --yes github:tntengineering/liftoff preview</code></pre></div>
</div>
