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
  - `node --experimental-strip-types src/cli.ts resolve-schedule --schedule "<plain English>" --timezone "<tz>"` — convert plain-English schedules into `OnCalendar`
  - `./deploy/provision-gcp.sh` & `./deploy/connect-subscription.sh` — one-command cloud setup & browser sign-in
  - `npm run agent:cloud -- status | run-now | logs | share <email> | revoke <email> | add-secret <ENV_NAME>`

## Technical Invariants (When Writing or Adapting Agent Code)

1. **Zero-Token-Billing Default:** Never add per-token Anthropic/OpenAI SDK calls unless explicitly requested; route LLM steps through `runStructuredBatchStep` or `runWorkspaceTask` (`src/cli-runner/steps.ts`), and preserve `buildSubscriptionSafeEnv`.
2. **Secret Hygiene:** Never hardcode credentials or commit `.env` / `agent.config.env`. Pass inbound external strings through `scrubSecrets(...)` (`src/security/redact.ts`) and keep outbound `scanForLeakedSecrets` / `db.scanForSecrets()` gates intact.
3. **Structured Output Schemas:** Keep `additionalProperties: false` and complete `required` arrays on every object schema so both `claude -p --json-schema` and `codex exec --output-schema` enforce strict outputs.
4. **Relative Imports:** Use explicit `.ts` extensions in relative imports (`import { ... } from "./foo.ts"`).
