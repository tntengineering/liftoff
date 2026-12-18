---
name: cloud-manage
description: >-
  Day-2 plain-English operations for a deployed cloud agent: push rule or schedule
  updates directly to GCP (no GitHub needed), check status/logs, trigger an immediate
  cloud run, invite/remove teammates on the dashboard, or store external API secrets safely.
---

# Cloud Agent Management Skill

Use the built-in CLI helpers in `src/cli.ts` so the user never needs cloud consoles or GitHub:

- **Check current monthly & month-to-date infrastructure cost (any cloud/VPS platform) + AI token savings:**
  `npm run agent:cost -- --fleet --live`
- **Manage multiple agents (`add`, `list`, `pause`, `resume`, `remove`) or team specialist sub-agents (`add-role`, `pause-role`, `resume-role`, `remove-role`):**
  `npm run agent:fleet -- <list|add|pause|resume|remove|add-role|pause-role|resume-role|remove-role> ...` (use `--share-host` on `add` to pack onto an existing VPS/VM for `$0.00/mo` extra infra!)
- **Add a zero-code connector, Slack/webhook digest, or official MCP server:**
  `npm run agent:connect -- <slack|clickup|hubspot|linear|github|notion|http-json|slack-digest|webhook> [--target <id/url>] [--mcp]`
- **Import or host a daily-updating Claude Artifact (`.html` or `.jsx`/`.tsx`):**
  `npm run agent:artifact -- <path-to-artifact>` (saved in `agent/artifact/` and served live at `/` with `window.__LIFTOFF_DATA__`)
- **Teach a new permanent rule or trigger self-improvement reflection:**
  `node --experimental-strip-types src/cli.ts learn --rule "<rule>"` (or omit `--rule` to synthesize from recent overrides; `compact` compacts memory)
- **Switch subscription account (e.g. personal -> company Team) or switch AI provider (`claude` | `codex` | `gemini`):**
  `npm run agent:cloud -- switch-account [claude|codex|gemini]`
- **Push updated rules, code, or schedule directly to Google Cloud (zero GitHub needed):**
  `npm run agent:cloud -- deploy`
- **Check health & live URL:** `npm run agent:doctor` and `npm run agent:cloud -- status`
- **Read recent cloud logs:** `npm run agent:cloud -- logs`
- **Trigger immediate cloud run:** `npm run agent:cloud -- run-now`
- **Invite teammate to Google Sign-In dashboard:** `npm run agent:cloud -- share <email>`
- **Remove teammate from dashboard:** `npm run agent:cloud -- revoke <email>`
- **Update schedule in plain English:** Update `AGENT_SCHEDULE` in `agent.config.env` (e.g. `AGENT_SCHEDULE="Mondays and Thursdays at 9am"`) and run `npm run agent:cloud -- deploy`.
- **Store external secret safely:** Pipe hidden terminal input into `npm run --silent agent:cloud -- add-secret <ENV_NAME>` (never write secret values into tracked files).
