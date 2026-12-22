---
name: cloud-manage
description: >-
  Plain-English concierge for managing deployed cloud agents: check current monthly or
  month-to-date infrastructure cost ("how much is this costing me?"), add another agent
  (including $0 extra co-hosting), pause or resume an agent, remove/stop an agent, set up
  backup accounts or bounce-back chains when an account runs out of usage/credits (automatic
  or pause-and-advise alerts), resume an interrupted run on another account/model, connect
  Slack/ClickUp/HubSpot/Linear/Notion, import a Claude Artifact, scan and install third-party
  SKILL.md bundles (`liftoff skills add <owner/repo>`), check status/logs, trigger an immediate
  run, switch accounts/providers, or share dashboard access.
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
  - For removal, use `liftoff offboard --json` to list agents. Open **Remove an agent** in local Setup Studio. Explain what stays and have the owner confirm the selected resource. Shared servers must remain.
  - Manage specialist sub-agents in Team mode: `npm run --silent agent:fleet -- add-role | pause-role | resume-role | remove-role <role>`
- **"Connect Slack / Teams / Gmail / Outlook / Any API, Webhook, SQL DB, or MCP" or "Move my Claude Artifact" (`/connect`):**
  - **Always offer Browser OAuth first** for Slack, Microsoft Teams, Google Gmail, Microsoft 365 Outlook, HubSpot, Linear, and GitHub via `liftoff_oauth_connect` (`liftoff auth <provider>`), or reuse existing local MCP sign-ins via `liftoff connect sync-local`. Offer `--token` / webhook URLs only as an optional fallback for developers!
  - Universal connectors, zero-API web page watchers (`web-diff`), REST/GraphQL APIs (`http-json`), signed webhooks (`inbound-webhook`), & SQL pollers (`sql-postgres`): `liftoff connect <web-diff|http-json|inbound-webhook|sql-postgres|slack|github|jira|linear|hubspot|zendesk|servicenow|slack-digest|teams-digest|webhook> [--target <id/url>] [--mcp]`
  - Host a `.html` or `.jsx` Claude Artifact live at `/`: `liftoff import-artifact "<path-or-url>"`
- **"Approve that Slack draft", "Assign sig-101 to @maya", or "Learn: Always ignore staging alerts":**
  Call the `liftoff_handle_reply` MCP tool (or run `node ./bin/liftoff.mjs reply "<message>"`) to approve/dismiss staged actions, claim/assign items, or teach Playbook rules in one step.
- **Teach a new permanent rule or review self-improvement:**
  `node --experimental-strip-types src/cli.ts learn --rule "<rule>"`
- **Switch subscription account, set up 2–4+ backup accounts for usage limits, or resume a paused run (`/switch-account`):**
  - First inspect active/backup accounts and whether a run paused mid-task on a usage limit:
    `node ./bin/liftoff.mjs accounts list` (or call the `liftoff_manage_accounts` MCP tool with `action: "status"`).
  - **If their agent ran out of usage/credits and they say *"Switch to my backup account and keep going"*:**
    Run `node ./bin/liftoff.mjs switch-account --next --resume` (or `node ./bin/liftoff.mjs switch-account <claude|codex:seat2|gemini|ollama> --resume` for a specific account/model) and tell them in plain English which account picked up the saved checkpoint!
  - **If they say *"When this account runs out of credits, bounce to my second account and then Claude"* or *"Pause and alert me before switching accounts"*:**
    1. If they need to sign into a 2nd, 3rd, or 4th seat on the *same* provider without overwriting their main login, create the isolated seat profile via `node ./bin/liftoff.mjs accounts add <claude|codex|gemini>:<seat2>` and help them sign into it via the printed browser command.
    2. Ask one plain-English question if they haven't specified: *"When an account hits its usage limit, should your agent switch to the next backup **automatically**, or **pause, save its work, and message you first**?"*
    3. Save their chain and policy via `node ./bin/liftoff.mjs accounts chain "<seat2,seat3,claude>" --policy <automatic|pause>` (and wire Slack or Microsoft Teams alerts via `npm run --silent agent:connect -- <slack-digest|teams-digest>` if they want chat notifications).
    4. If already deployed to the cloud, push the updated setting quietly via `npm run agent:cloud -- deploy`.
  - **For a standard cloud browser sign-in swap (e.g. personal -> work):**
    `npm run agent:cloud -- switch-account [claude|codex|gemini]`
- **Push updated rules, connectors, open-source models, or deploy to any cloud (zero GitHub needed):**
  - Unified multi-cloud deploy (starts on `$0.00/mo` free infra and pauses before any paid container/VM unless `--allow-paid` is approved):
    `node ./bin/liftoff.mjs deploy -c <gcp|cloudflare|aws|azure|digitalocean|linode|fly|hetzner|ssh|docker> [--model qwen3:0.6b]` (or call `liftoff_deploy_cloud`).
  - Install or switch open-weight models on an existing VM (bound strictly to loopback `127.0.0.1:11434`):
    `node ./bin/liftoff.mjs models install <qwen3:0.6b|gemma3:4b|qwen3:8b> [--gcp | --ssh user@ip]`
- **Add, scan, list, or remove third-party `SKILL.md` skills ("Add the owner/repo skill to my cloud agent"):**
  - Always security-scan and install via `liftoff_manage_skills` (`action: "add"`, `source: "<owner/repo|url|path>"`) or `node ./bin/liftoff.mjs skills add <owner/repo> [--skill <name>] [--sync-vm]`.
  - If the Skill Security Scanner blocks a skill (prompt injection, Trojan Unicode, secret exfiltration, SSRF `169.254.169.254`, or `curl | sh` RCE), explain in plain English why it was blocked and never force-copy unverified files into `agent/workspace/`.
- **Run a security & secret-isolation check ("Is my agent secure?" / "How are secrets handled?"):**
  Run `node ./bin/liftoff.mjs security-audit` (or call `liftoff_security_audit`) and summarize RAM-only `/run/<slug>` `tmpfs` secrets, SSRF `169.254.169.254` metadata firewall, read-only prompt-injection sandboxing, and the SHA-256 hash-chained `security_audit_log`.
- **Verify SQL database, CRM, Ads, Billing & MCP connector safety ("Make sure my agent can never delete records or run unsafe SQL"):**
  Run `node ./bin/liftoff.mjs db-guard check` (or call `liftoff_db_guard`), generate read-only `liftoff_reader` SQL roles (`liftoff db-guard sql-role --engine postgres|mysql|snowflake|bigquery|clickhouse`), and wrap workspace `stdio` MCP servers (`liftoff db-guard wrap-mcp`) so destructive tools (`delete_*`, `drop_*`, `refund_*`) are blocked and writes stage in `/actions` with `Idempotency-Key` replay protection.
- **Check health, live URL, logs, VM handoff card, or trigger an immediate run:**
  - `npm run agent:cloud -- status` | `logs` | `run-now`
  - **"What are my VM details / project number / zone?" or "Give me the prompt to connect my other repo / GitHub Action to this VM":** Call the `liftoff_vm_handoff` MCP tool (or run `node ./bin/liftoff.mjs handoff --save`) and paste the formatted **VM Handoff Summary Card** and **Copy-Paste Prompt** verbatim in a fenced code block!
- **Share or revoke Google Sign-In dashboard access:**
  `npm run agent:cloud -- share <email>` | `revoke <email>`
- **Safely store or sync an external API token across any cloud (zero `.env` files):**
  Pipe hidden input into `node ./bin/liftoff.mjs vault set <ENV_NAME> --sync` (or `node ./bin/liftoff.mjs vault sync -c <cloudflare|aws|gcp|azure|digitalocean|linode|hetzner|fly|ssh|docker|render|railway>`), or `npm run --silent agent:cloud -- add-secret <ENV_NAME> [-c <cloud>]`. Never write plaintext `.env` files.
