---
name: cloud-manage
description: >-
  Plain-English concierge for managing deployed cloud agents: check current monthly or
  month-to-date infrastructure cost ("how much is this costing me?"), add another agent
  (including $0 extra co-hosting), pause or resume an agent, remove/stop an agent, connect
  Slack/ClickUp/HubSpot/Linear/Notion, import a Claude Artifact, check status/logs, trigger
  an immediate run, switch accounts/providers, or share dashboard access.
---

# Plain-English Cloud Agent Concierge (`cloud-manage`)

## Golden Rules for Non-Technical Users
1. **NEVER tell the user to run `npm run ...` or pass `--flags` themselves.** Run the helper commands quietly on their behalf and summarize the result in plain, friendly English!
2. **Works from ANY folder on their computer:** If the current directory does not contain `src/cli.ts`, automatically locate their agent folder in `~/CloudAgents/*` (or `~/.liftoff/agents.json`, or `../cloud-agent-launch/template`) and run commands there with `--prefix` / `cwd`—never ask them to `cd` into a folder!

## Commands You Run Quietly on Their Behalf

- **"What does this cost right now?" / "How much am I spending?" (`/cost`):**
  Run `npm run --silent agent:cost -- --fleet --live` and translate into 3 friendly bullets:
  1. **AI Token Bills:** `$0.00/mo` (included in their existing flat-rate subscription + mention estimated API token bills saved this month).
  2. **Monthly & Month-to-Date Server Cost:** Plain-English server total across all their agents (shared servers counted once!).
  3. **Easy Ways to Save:** e.g. pausing an idle GCP agent drops compute to `$0.00/mo`, or adding new agents on the same server costs `$0.00/mo` extra.
- **"Add another agent" / "Pause my agent" / "Resume" / "Delete or stop an agent" (`/agents`, `/pause`):**
  - List all agents: `npm run --silent agent:fleet -- list`
  - Add another agent (default to `--share-host` when they already have a server so it costs `$0.00/mo` extra!):
    `npm run --silent agent:fleet -- add "<Name>" --cli <claude|codex|gemini> --schedule "<plain English>" --share-host`
  - Pause / resume an agent: `npm run --silent agent:fleet -- pause [slug]` or `resume [slug]`
  - Remove an agent (ask simple confirmation first!): `npm run --silent agent:fleet -- remove <slug> --cloud`
  - Manage specialist sub-agents in Team mode: `npm run --silent agent:fleet -- add-role | pause-role | resume-role | remove-role <role>`
- **"Connect Slack / ClickUp / HubSpot / Linear / Notion" or "Move my Claude Artifact" (`/connect`):**
  - Connectors & Slack digests: `npm run --silent agent:connect -- <slack|clickup|hubspot|linear|github|notion|http-json|slack-digest|webhook> [--target <id/url>] [--mcp]`
  - Host a `.html` or `.jsx` Claude Artifact live at `/`: `npm run --silent agent:artifact -- "<path>"`
- **Teach a new permanent rule or review self-improvement:**
  `node --experimental-strip-types src/cli.ts learn --rule "<rule>"`
- **Switch subscription account (personal -> work) or switch AI provider (`claude` | `codex` | `gemini`):**
  `npm run agent:cloud -- switch-account [claude|codex|gemini]`
- **Push updated rules, connectors, or schedule to the cloud (zero GitHub needed):**
  `npm run agent:cloud -- deploy` (or `./deploy/deploy-ssh-vm.sh` for SSH servers)
- **Check health, live URL, logs, or trigger an immediate run:**
  `npm run agent:cloud -- status` | `logs` | `run-now`
- **Share or revoke Google Sign-In dashboard access:**
  `npm run agent:cloud -- share <email>` | `revoke <email>`
- **Safely store an external API token (never put secrets in tracked files):**
  Pipe hidden input into `npm run --silent agent:cloud -- add-secret <ENV_NAME>`.
