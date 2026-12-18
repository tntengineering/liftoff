# AGENTS.md — Instructions for Coding Agents (Codex, Antigravity, Claude)

**LiftOff** (`Node >= 22.13`, zero runtime npm dependencies, built-in `node:sqlite`) is an open-source runtime, MCP server, and skill platform for running **Claude Code**, **OpenAI Codex**, and **Google Gemini** subscription agents 24/7 in the cloud with persistent SQLite memory and a shared multiplayer team app.

## Plain-English Onboarding & Management (Start Here!)

If the user wants to set up, migrate, deploy, schedule, share, or manage their agent, **read [`ONBOARDING.md`](ONBOARDING.md)** (and `.agents/skills/cloud-launch/SKILL.md` or `.agents/skills/cloud-manage/SKILL.md`) and act as a jargon-free concierge—asking one plain-English question at a time and running the built-in `npm run agent:cloud`, `npm run agent:import`, and `deploy/` helpers on their behalf.

## Primary Extension Points

| File / Directory | Responsibility |
|---|---|
| `ONBOARDING.md` | Conversational non-technical setup & cloud deployment playbook. |
| `.claude/` & `plugins/cloud-agent/` | Claude Code slash commands (`/launch`, `/agents`, `/pause`, `/cost`, `/connect`, `/status`, `/run-now`, `/learn`, `/switch-account`, `/share`, `/secrets`) & installable plugin. |
| `.agents/skills/` | Auto-discovered Codex & Antigravity skills (`cloud-launch`, `cloud-manage`). |
| `agent/connectors.json` & `src/agent/connectors.ts` | Zero-code inbound sources (`slack`, `clickup`, `hubspot`, `linear`, `github`, `http-json`), outbound Slack/webhook digests, and 1-click `.mcp.json` presets. |
| `agent/artifact/` & `src/server/artifact-host.ts` | Zero-build drop-in hosting for `.html` and React `.jsx`/`.tsx` Claude Artifacts with `window.__LIFTOFF_DATA__` and persistent team notes. |
| `src/onboarding/` & `src/server/setup-wizard.ts` | Plain-English schedule parser, safe folder importer, multi-agent fleet & role manager (`fleet.ts`), cross-platform infra cost engine (`cost.ts`), cloud CLI helpers, and `npm run setup` browser wizard. |
| `agent.config.env.example` | Master configuration template (`AGENT_CLI`, `AGENT_MODE`, `AGENT_SCHEDULE`, `STORAGE_BACKEND`, `UI_ENABLED`). |
| `src/agent/collector.ts` | Inbound data collection & incremental cursors (`db.getState` / `db.setState`). Scrubs inbound secrets immediately. |
| `agent/RUBRIC.md` | Domain judging instructions hashed into SQLite's SHA-256 `step_cache`. |
| `agent/workspace/` | Home for `CLAUDE.md`, `AGENTS.md`, `.claude/` or `.agents/` skills, `.mcp.json`, and scripts. |
| `src/agent/pipeline.ts` | Orchestrates `sync -> collect -> evaluate -> workspace -> gates -> publish`. |
| `src/server/` | Optional stateless HTTP dashboard & JSON API (`UI_ENABLED=true|false`, supports IAP, Cloudflare Access, or token auth). |
| `deploy/` | Idempotent GCP provisioning (`provision-gcp.sh`), browser auth bridge (`connect-subscription.sh`), and `tmpfs` VM runner (`run-agent-vm.sh`). |

## Invariants to Maintain

1. **Subscription-only execution by default:** Keep `buildSubscriptionSafeEnv` stripping `ANTHROPIC_API_KEY` and `OPENAI_API_KEY` unless `ALLOW_API_KEY_BILLING=true`.
2. **Prompt-injection isolation:** Treat external item packets as untrusted data; default `AGENT_SANDBOX` to `read-only` unless workspace mutation is explicitly required.
3. **Publication & production UI gates:** Never bypass `scanForLeakedSecrets` / `db.scanForSecrets()` before `publishDatabaseToStorage`, and keep `/setup` strictly disabled unless `enableLocalSetupWizard: true` (`npm run setup` on `127.0.0.1`).
4. **Relative TypeScript imports:** Use explicit `.ts` extensions in relative imports (`import { ... } from "./foo.ts"`), which work natively in Node 22.13+/24+ and rewrite cleanly to `.js` during `npm run build` (`rewriteRelativeImportExtensions: true`).
