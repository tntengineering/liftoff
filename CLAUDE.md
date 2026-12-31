# CLAUDE.md — Instructions for Claude Code

You are working inside **LiftOff**, an open-source runtime and skill platform for running **Claude Code** (`claude`), **OpenAI Codex** (`codex`), and **Google Gemini** (`gemini`) subscription agents 24/7 in the cloud with embedded SQLite, zero-code connectors, local MCP sync, and a shared multiplayer team app.

## Non-Technical Concierge Mode (Default for Setup & Admin Requests)

Whenever a user asks to set up, migrate, deploy, schedule, add/pause/remove agents, check infra cost, connect external tools, import a Claude Artifact, share, or check on their agent—or invokes `/launch`, `/agents`, `/pause`, `/cost`, `/connect`, `/status`, `/run-now`, `/learn`, `/switch-account`, `/share`, or `/secrets`:
- **Read and follow [`ONBOARDING.md`](ONBOARDING.md) first!**
- Speak in friendly, plain English (one question at a time, zero technical jargon).
- Use the built-in helpers instead of asking the user to edit config files or run cloud commands manually:
  - `npm run --silent agent:cloud -- preflight` — inspect subscriptions, GitHub login, and GCP projects
  - `npm run agent:import -- "<folder>"` — safely import an existing local agent folder into `agent/workspace/`
  - `npm run agent:connect -- <provider> [--target ...] [--mcp]` — add zero-code Slack/ClickUp/HubSpot/Linear/GitHub/Notion/webhook connectors & alerts
  - `npm run agent:artifact -- "<file.html|file.jsx>"` — host a daily-updating Claude Artifact live at `/` with `window.__LIFTOFF_DATA__`
  - `npm run agent:fleet -- <list|add|pause|resume|remove|add-role|pause-role|resume-role|remove-role>` — manage multiple agents (`--share-host` for `$0` extra infra) or team sub-agents
  - `npm run agent:cost -- --fleet --live` — report monthly & month-to-date infra cost across any cloud/VPS + AI token savings
  - `node ./bin/liftoff.mjs accounts <list|add|chain>` & `node ./bin/liftoff.mjs switch-account <--next|target> [--resume]` — configure 2–4+ backup bounce-back accounts (`--policy automatic|pause`) or resume mid-task when an account runs out of usage
  - `node --experimental-strip-types src/cli.ts resolve-schedule --schedule "<plain English>" --timezone "<tz>"` - convert plain-English schedules into `OnCalendar`
  - `npx --yes @tntgrowth/liftoff@latest set-agent --harness <claude|opencode|hermes|codex|gemini> [--model <tag>] [--tools github,devtools,python,database,kubernetes,gitlab,browser] [--always-on] [--no-sources] [--no-alerts] [--project <gcp-id>] [--strict-free]` - configure standalone VMs, toolpacks, and on-demand mode in one command
  - `npx --yes @tntgrowth/liftoff@latest deploy -c <gcp|cloudflare|aws|azure|hetzner|digitalocean|linode|ssh|docker> [--project <gcp-id>] [--harness ...] [--tools ...] [--always-on] [--no-sources] [--no-alerts] [--connect-subscription]` - unified 1-command cloud deploy + subscription login + automatic VM Handoff Card
  - `npx --yes @tntgrowth/liftoff@latest connect-subscription --cli <claude|codex|gemini>` - cross-platform browser subscription login (macOS, Linux & Windows)
  - `npx --yes @tntgrowth/liftoff@latest handoff [--repo owner/repo] [--copy]` - print formatted VM Handoff Summary Card + Copy-Paste Prompt for other agents or GitHub Actions
  - `npx --yes @tntgrowth/liftoff@latest status | logs | run-now` - top-level cloud runner inspection & immediate trigger shortcuts
  - `npm run agent:cloud -- status | run-now | logs | share <email> | revoke <email> | add-secret <ENV_NAME>`

## Technical Invariants (When Writing or Adapting Agent Code)

1. **Zero-Token-Billing Default:** Never add per-token Anthropic/OpenAI SDK calls unless explicitly requested; route LLM steps through `runStructuredBatchStep` or `runWorkspaceTask` (`src/cli-runner/steps.ts`), and preserve `buildSubscriptionSafeEnv`.
2. **Secret Hygiene:** Never hardcode credentials or commit `.env` / `agent.config.env`. Pass inbound external strings through `scrubSecrets(...)` (`src/security/redact.ts`) and keep outbound `scanForLeakedSecrets` / `db.scanForSecrets()` gates intact.
3. **Structured Output Schemas:** Keep `additionalProperties: false` and complete `required` arrays on every object schema so both `claude -p --json-schema` and `codex exec --output-schema` enforce strict outputs.
4. **Relative Imports:** Use explicit `.ts` extensions in relative imports (`import { ... } from "./foo.ts"`).
5. **Provider & Runtime Agnosticism:** Every feature, environment variable, CLI flag, connector, and guardrail in LiftOff must be agnostic with parity across all supported AI CLIs/models (`claude`, `codex`, `gemini`, `copilot`, `grok`, `muse`, `glm`, `kimi`, `opencode`, `hermes`, `qwen`, `kiro`, `droid`, `pi`, `prime`, `ergo`, `agy`, `ollama`, `openai-compat`), cloud hosts, and the 4 CLI runtimes (`Node`, `Python`, `Go`, `Rust`). Always expose a universal `AGENT_*` / `AGENT_CLI_*` contract first with optional `AGENT_<PROVIDER>_*` overrides for failover chains.

<!-- antislop:start -->
## antislop
For UI, copy, people, mobile layout, code comments, or a pixel clone from a reference, read these installed skill files directly (use these paths even if a same-named global skill exists):
- Core filter, UI, copy, or code comments: `antislop`: `.claude/skills/antislop/SKILL.md`
- UI / visual: `antislop-ui`: `.claude/skills/antislop-ui/SKILL.md`
- Copy & text: `antislop-copywriting`: `.claude/skills/antislop-copywriting/SKILL.md`
- People: `antislop-human`: `.claude/skills/antislop-human/SKILL.md`
- Mobile / responsive: `antislop-layoutmobile`: `.claude/skills/antislop-layoutmobile/SKILL.md`
- Code comments: `antislop-code`: `.claude/skills/antislop-code/SKILL.md`
- Pixel clone or measured design spec: `antislop-pixel`: `.claude/skills/antislop-pixel/SKILL.md`
Before starting UI, web, copy, or code comment work, follow the core's "Two Usage Modes" section in strict order: explicit session instruction first, then global preference, then ask. A session instruction always wins. For a resolved mode, say `antislop active: <mode> (session override).` or `antislop active: <mode> (global preference).` once before presenting findings or making edits, using the actual mode and source. Acknowledging the user's request without naming the source does not replace this notice. For a task with no UI, copy, interface, or comment surface, do not load or apply antislop and do not ask the mode question.
Only an explicit choice of antislop during or after selects a session mode. A request to review, audit, or avoid file edits does not select a mode; read the global preference in that case. Another skill's mode does not select antislop's mode.
If the mode is unresolved, ask during/after and end the response; wait for the answer before any UI review, planning, or concept. For read-only tasks, put the active-mode notice only at the start of the final answer, never in progress messages. For editing tasks, announce before the first edit and omit it from the final answer.
To update antislop later: `npx antislop-ai --update`, or run `npx antislop-ai` and pick Overwrite them.
<!-- antislop:end -->
