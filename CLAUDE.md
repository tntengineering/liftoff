# CLAUDE.md — Instructions for Claude Code

You are working inside **Subscription Agent Starter**, a TypeScript template for running **Claude Code** (`claude`) or **OpenAI Codex** (`codex`) subscription agents autonomously in the cloud with embedded SQLite, pluggable object storage (`local`, `gcs`, `s3`), and an optional portable web UI.

## How to Migrate a User's Existing Local Agent Into This Repo

When a user asks you to migrate an existing local agent (e.g., from another directory on their computer):

1. **Inspect the user's source agent first:**
   - Identify whether it is:
     - **Workspace/Skill-driven** (`CLAUDE.md`, `.claude/` skills/commands, `.mcp.json`, helper scripts) -> use `AGENT_MODE="workspace"` or `"hybrid"` and place workspace files in `agent/workspace/`.
     - **Data-pipeline / Triage-driven** (fetches external APIs, evaluates items with an LLM, renders reports) -> use `AGENT_MODE="pipeline"` or `"hybrid"`, implement collection in `src/agent/collector.ts`, update rules in `agent/RUBRIC.md`, and adjust `ITEM_EVALUATION_SCHEMA` in `src/agent/pipeline.ts`.
2. **Preserve Zero-Token-Billing & Secret Hygiene:**
   - Never introduce per-token Anthropic/OpenAI SDK calls unless the user explicitly asks; route LLM steps through `runStructuredBatchStep` or `runWorkspaceTask` (`src/cli-runner/steps.ts`).
   - Never hardcode credentials or commit `.env` / `agent.config.env`. Document external env vars in `.env.example` and map cloud secrets in `GCP_RUNTIME_SECRETS` inside `agent.config.env.example`.
   - Always pass inbound external text through `scrubSecrets(...)` (`src/security/redact.ts`).
3. **Keep Strict Structured Output Schema Compatibility:**
   - Every object in `ITEM_EVALUATION_SCHEMA` (or custom schemas) must include `additionalProperties: false` and list all properties in `required` so both `claude -p --json-schema` and `codex exec --output-schema` accept it.
4. **Verify Migration Readiness:**
   - Check `agent.config.env` settings (`AGENT_SLUG`, `AGENT_CLI`, `AGENT_MODE`, `AGENT_SANDBOX`, `UI_ENABLED`, `STORAGE_BACKEND`).
   - Ensure unit/integration tests in `tests/` cover any new schema or collector transformations.
