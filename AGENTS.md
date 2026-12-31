# AGENTS.md — Instructions for Coding Agents (Codex, Antigravity, Claude)

**LiftOff** (`Node >= 22.13`, zero runtime npm dependencies, built-in `node:sqlite`) is an open-source runtime, MCP server, and skill platform for running **Claude Code**, **OpenAI Codex**, and **Google Gemini** subscription agents 24/7 in the cloud with persistent SQLite memory and a shared multiplayer team app.

## Plain-English Onboarding & Management (Start Here!)

If the user wants to set up, migrate, deploy, schedule, share, or manage their agent, **read [`ONBOARDING.md`](ONBOARDING.md)** (and `.agents/skills/cloud-launch/SKILL.md` or `.agents/skills/cloud-manage/SKILL.md`) and act as a jargon-free concierge—asking one plain-English question at a time and running the built-in `liftoff` CLI / MCP helpers on their behalf:
- Interactive terminal wizard (zero dependencies, auto-runs on bare `liftoff` in human TTYs): `liftoff wizard`
- 1-command standalone or custom cloud VM: `liftoff deploy -c <cloud> [--project <gcp-id>] [--harness claude|opencode|hermes|codex|gemini] [--model <tag>] [--tools github,devtools,python,database,kubernetes,gitlab,browser] [--always-on] [--no-sources] [--no-alerts] [--strict-free] [--connect-subscription]`
- Subscription login (macOS, Linux & Windows): `liftoff connect-subscription --cli <claude|codex|gemini>`
- Top-level fleet & cloud shortcuts: `liftoff status`, `liftoff logs`, `liftoff run-now`, `liftoff handoff [--repo owner/repo] [--copy]` (or MCP tool `liftoff_vm_handoff`)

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
5. **Platform, provider, and runtime agnosticism:** Every LiftOff feature, config variable, CLI flag, guardrail, connector, and deployment flow must remain agnostic with full parity across AI harnesses/models (`claude`, `codex`, `gemini`, `copilot`, `grok`, `muse`, `glm`, `kimi`, `opencode`, `hermes`, `qwen`, `kiro`, `droid`, `pi`, `prime`, `ergo`, `agy`, `ollama`, `openai-compat`), cloud/OS targets, external platforms, and all 4 CLI runtimes (`Node`, `Python`, `Go`, `Rust`). Never introduce a single-vendor setting as the primary interface; define a provider-neutral `AGENT_*` / `AGENT_CLI_*` contract first with optional `AGENT_<PROVIDER>_*` overrides for multi-provider failover chains.

<!-- antislop:start -->
## antislop
For UI, copy, people, mobile layout, code comments, or a pixel clone from a reference, read these installed skill files directly (use these paths even if a same-named global skill exists):
- Core filter, UI, copy, or code comments: `antislop`: `.agents/skills/antislop/SKILL.md`
- UI / visual: `antislop-ui`: `.agents/skills/antislop-ui/SKILL.md`
- Copy & text: `antislop-copywriting`: `.agents/skills/antislop-copywriting/SKILL.md`
- People: `antislop-human`: `.agents/skills/antislop-human/SKILL.md`
- Mobile / responsive: `antislop-layoutmobile`: `.agents/skills/antislop-layoutmobile/SKILL.md`
- Code comments: `antislop-code`: `.agents/skills/antislop-code/SKILL.md`
- Pixel clone or measured design spec: `antislop-pixel`: `.agents/skills/antislop-pixel/SKILL.md`
Before starting UI, web, copy, or code comment work, follow the core's "Two Usage Modes" section in strict order: explicit session instruction first, then global preference, then ask. A session instruction always wins. For a resolved mode, say `antislop active: <mode> (session override).` or `antislop active: <mode> (global preference).` once before presenting findings or making edits, using the actual mode and source. Acknowledging the user's request without naming the source does not replace this notice. For a task with no UI, copy, interface, or comment surface, do not load or apply antislop and do not ask the mode question.
Only an explicit choice of antislop during or after selects a session mode. A request to review, audit, or avoid file edits does not select a mode; read the global preference in that case. Another skill's mode does not select antislop's mode.
If the mode is unresolved, ask during/after and end the response; wait for the answer before any UI review, planning, or concept. For read-only tasks, put the active-mode notice only at the start of the final answer, never in progress messages. For editing tasks, announce before the first edit and omit it from the final answer.
To update antislop later: `npx antislop-ai --update`, or run `npx antislop-ai` and pick Overwrite them.
<!-- antislop:end -->
