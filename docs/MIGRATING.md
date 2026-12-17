# Migrating a Working Local Agent to the Cloud

This guide walks through taking an agent that already runs on your laptop with **Claude Code** or **OpenAI Codex** and moving it into this starter so it runs autonomously in the cloud.

---

## Fast Path: Let Claude Code or Codex Migrate It for You

Because this repository ships with [`CLAUDE.md`](../CLAUDE.md) and [`AGENTS.md`](../AGENTS.md), you can open `claude` or `codex` inside this starter repo and paste:

```text
Inspect my existing local agent at ../path-to-my-local-agent and migrate it into this starter repo:
1. Choose the best AGENT_MODE ("workspace", "pipeline", or "hybrid") based on how my local agent works.
2. Port its prompts/skills/scripts into `agent/workspace/` and/or wire its data collection and schema into `src/agent/collector.ts`, `src/agent/pipeline.ts`, and `agent/RUBRIC.md`.
3. Move any external API tokens or credentials out of code into `.env.example` and `GCP_RUNTIME_SECRETS` in `agent.config.env.example`.
4. Keep `AGENT_SANDBOX=read-only` unless my agent explicitly needs to mutate local workspace files.
```

---

## Choosing Your Migration Pattern

### Pattern A: Workspace / Skill / MCP Agent (`AGENT_MODE=workspace`)
**Best when your local agent is:** a folder containing `CLAUDE.md` or `AGENTS.md`, `.claude/` skills or slash commands, `.mcp.json` servers, or local scripts that you normally run by opening `claude` or `codex` in that folder.

1. Copy your agent's files into [`agent/workspace/`](../agent/workspace/):
   - `agent/workspace/CLAUDE.md` and/or `agent/workspace/AGENTS.md`
   - `agent/workspace/.claude/` or `agent/workspace/.agents/`
   - `agent/workspace/.mcp.json` (if using MCP servers—use `${ENV_VAR}` references for credentials)
2. Set `AGENT_MODE="workspace"` in `agent.config.env`.
3. Decide on sandbox permissions:
   - Leave `AGENT_SANDBOX="read-only"` if your agent only reads context/MCPs and produces reports.
   - Set `AGENT_SANDBOX="workspace-write"` if your agent runs local scripts or writes artifacts inside `agent/workspace/`.
4. Customize the prompt passed to `runWorkspaceTask(...)` in [`src/agent/pipeline.ts`](../src/agent/pipeline.ts) if your agent expects a specific daily prompt.

### Pattern B: Deterministic Data Pipeline + Structured CLI Judge (`AGENT_MODE=pipeline`)
**Best when your local agent:** fetches tickets, PRs, emails, leads, or alerts from an API, asks Claude/Codex to classify/score/summarize each item, and publishes a dashboard or report (like `engineering-desk`).

1. **Data Collection (`src/agent/collector.ts`):**
   - Replace `collectSignals(...)` with `fetch(...)` calls to your APIs (GitHub, Linear, ClickUp, Slack, HubSpot, Postgres, etc.).
   - Use `db.getState("cursor")` and `db.setState("cursor", nextCursor)` for incremental polling watermarks.
   - Always pass inbound strings through `scrubSecrets(...)` so URL query tokens never persist on disk.
2. **Judging Rules (`agent/RUBRIC.md`):**
   - Write crisp domain criteria in [`agent/RUBRIC.md`](../agent/RUBRIC.md).
   - Because `runStructuredBatchStep` hashes `RUBRIC.md` + the JSON Schema + each item's payload with SHA-256 into `step_cache`, **unchanged items are never re-judged** unless you edit `RUBRIC.md` or the item changes!
3. **Output Schema (`src/agent/pipeline.ts`):**
   - Adjust `ITEM_EVALUATION_SCHEMA` and `validateSemantics` if your domain has custom fields. Keep `additionalProperties: false` and list all properties in `required` so both OpenAI Codex and Claude Code Structured Outputs enforce strict schemas.

### Pattern C: Hybrid (`AGENT_MODE=hybrid`, Default)
Runs Pattern B first (cached structured per-item evaluation) and then passes the structured results to Pattern A (`agent/workspace/`) to author an executive Markdown briefing or perform follow-up actions.

---

## Pre-Cloud Checklist (On Your Laptop)

1. **Create config files:**
   ```bash
   npm run agent:init
   ```
2. **Verify local health & subscription auth:**
   ```bash
   npm run agent:doctor
   ```
   > **Note on API Keys:** If you have `ANTHROPIC_API_KEY` or `OPENAI_API_KEY` exported in your shell `.zshrc`/`.bashrc`, `agent-starter` automatically strips them when spawning `claude` or `codex` so your run uses your flat-rate subscription rather than charging per-token API credits.
3. **Run a dry-run locally:**
   ```bash
   npm run agent:run -- --dry-run
   ```
   Inspect `.agent-data/runs/<runId>/report.html`, `data.json`, and `gates.json`.
4. **Preview the UI locally (if using the UI):**
   ```bash
   npm run agent:serve
   ```
   Open `http://127.0.0.1:8080` to verify your items, filters, CSV export, and annotations.

---

## Deploying to Autonomous Cloud Execution

1. Fill in `GCP_PROJECT_ID`, `GITHUB_REPO`, `AGENT_SLUG`, `AGENT_CLI`, and `GCP_RUNTIME_SECRETS` in `agent.config.env`.
2. Provision GCP infrastructure:
   ```bash
   ./deploy/provision-gcp.sh
   # Or skip Cloud Run UI if you only want the background VM runner (or host UI elsewhere):
   ./deploy/provision-gcp.sh --no-ui
   ```
3. Add values for any external connector secrets in GCP Secret Manager (see [`docs/GCP_OPERATIONS.md`](GCP_OPERATIONS.md#d-add-or-rotate-external-secrets-in-gcp-secret-manager)).
4. Complete the one-time subscription login on the VM:
   - **Codex:** `gcloud compute ssh <slug>-runner --zone=<zone> -- -t "sudo -iu agent codex login --device-auth"`
   - **Claude Code:** Run `claude setup-token` on your laptop and upload to `<slug>-claude-oauth-token` in Secret Manager (or SSH in and run `sudo -iu agent claude auth login`).
5. Trigger an immediate test run on the VM and stream logs:
   ```bash
   gcloud compute ssh <slug>-runner --zone=<zone> \
     --command="sudo systemctl start --no-block <slug>-run.service && sudo journalctl -u <slug>-run.service -f"
   ```
