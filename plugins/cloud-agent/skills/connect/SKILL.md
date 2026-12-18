---
name: connect
description: >-
  Add zero-code connectors (Slack, ClickUp, HubSpot, Linear, GitHub, Notion, REST JSON APIs),
  outbound Slack/webhook alerts, or import an existing Claude Artifact (.html / .jsx / .tsx)
  without writing backend glue code.
---

# Zero-Code Connectors, Alerts & Claude Artifact Importer (`/connect`)

Help the user connect external tools, enable Slack/webhook digests, or graduate an existing **Claude Artifact** into their live LiftOff dashboard—**with zero TypeScript edits required**.

## A. Connecting a Tool or Outbound Alert (Zero Code Changes)

LiftOff supports three zero-code integration modes out of the box:

1. **Declarative Inbound Data Sources (`agent/connectors.json`)** — Automatically fetched, paginated, and secret-scrubbed on every scheduled run:
   - **Slack channels:** `npm run agent:connect -- slack --target "<CHANNEL_ID_1,CHANNEL_ID_2>"` (uses `SLACK_READ_TOKEN` or `SLACK_BOT_TOKEN`)
   - **ClickUp lists:** `npm run agent:connect -- clickup --target "<LIST_ID_1,LIST_ID_2>"` (uses `CLICKUP_API_TOKEN`)
   - **HubSpot CRM:** `npm run agent:connect -- hubspot --target "<tickets|deals|contacts>"` (uses `HUBSPOT_ACCESS_TOKEN`)
   - **Linear issues:** `npm run agent:connect -- linear --target "<TEAM_KEY>"` (uses `LINEAR_API_KEY`)
   - **GitHub issues/PRs:** `npm run agent:connect -- github --target "<owner/repo>"` (uses `GITHUB_TOKEN`)
   - **Any REST JSON endpoint:** `npm run agent:connect -- http-json --target "<https://api.example.com/items>"` (optional `authEnvVar` in `agent/connectors.json`)
2. **Outbound Run Digests (`agent/connectors.json`)** — Automatically posts action-required summaries when a run finishes:
   - **Slack Incoming Webhook digest:** `npm run agent:connect -- slack-digest` (uses `SLACK_WEBHOOK_URL`)
   - **Outbound Webhook (Zapier / Make / n8n / Microsoft Teams):** `npm run agent:connect -- webhook --target "<https://hooks.example.com/...>"` (or omit `--target` and store `OUTBOUND_WEBHOOK_URL` as a secret)
3. **1-Click Official MCP Servers (`agent/workspace/.mcp.json`)** — Gives workspace & multi-agent runs full interactive read/search/write MCP tools:
   - `npm run agent:connect -- <slack|clickup|hubspot|linear|github|notion> --mcp`

### Concierge Workflow for Connectors
1. Ask in plain English what they want to connect (e.g., *"Which Slack channel ID or ClickUp list should I pull from, or would you like full interactive MCP tools?"*).
2. Run `npm run agent:connect -- ...` (or inspect/fine-tune `agent/connectors.json` for custom `itemsPath`, `onlyWhenActionRequired`, etc.).
3. Tell them the exact environment secret name needed (never ask them to paste raw API tokens into chat!) and guide them to store it safely via:
   ```bash
   read -r -s -p "Paste token: " VAL && echo "" && printf '%s' "$VAL" | npm run --silent agent:cloud -- add-secret <ENV_NAME> && unset VAL
   ```
   (For local testing only, remind them they can put `<ENV_NAME>=...` in gitignored `.env`.)
4. Offer to run a quick dry-run (`npm run agent:run -- --dry-run`) or push straight to the cloud (`npm run agent:cloud -- deploy`).

---

## B. Graduating an Existing Claude Artifact (`.html` or `.jsx` / `.tsx`)

If the user has an HTML or React Claude Artifact that they want LiftOff to host and update automatically every day:

1. Import their file in one command (or write their pasted Artifact code into `agent/artifact/index.html` or `agent/artifact/artifact.jsx`):
   ```bash
   npm run agent:artifact -- "<path-to-artifact.html-or-artifact.jsx>"
   ```
2. **Optional Smart Wiring:** Check if their Artifact currently uses a hardcoded mock array (like `const data = [...]`). Offer to wire it to `const live = window.__LIFTOFF_DATA__` (or React props `{ data, liftoff }`) so:
   - `data.items` / `data.run` automatically display the latest daily SQLite evaluations!
   - `liftoff.saveNote({ targetId: item.itemId, priority: "high", note: "..." })` saves persistent team overrides straight back to cloud storage for tomorrow's run!
3. Let them preview locally (`npm run agent:serve`) or push live (`npm run agent:cloud -- deploy`).

---

## C. Connecting the User's Local Claude / Codex / Gemini to LiftOff's Pre-Analyzed SQLite Brain

If the user wants their local Claude Desktop, Claude Code, Codex, or Gemini chats to know what their cloud agent already analyzed (e.g. what's late, blocked, or completed in Slack & ClickUp without re-pulling raw messages!), run quietly:
```bash
npm run --silent agent:mcp-install
```
and let them know they can now ask *"What's late or urgent on my desk today?"* from any chat window!
