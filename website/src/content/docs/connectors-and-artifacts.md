---
title: Connectors, SQL & Artifacts
description: Connect 16+ inbound APIs, signed webhooks, read-only SQL databases, local MCP configs, and HTML/React Claude Artifacts with zero code changes.
---

LiftOff collects signals, verifies inbound webhooks, queries read-only SQL databases, syncs existing local MCP servers, and hosts `.html` or `.jsx`/`.tsx` Artifacts without requiring custom TypeScript or a frontend build pipeline.

## Add connectors via chat, `/setup`, or CLI

```bash
# Sync MCP servers already configured in local Claude Desktop, Claude Code, Codex, Gemini, or Cursor:
npm run agent:connect -- sync-local

# Zero-API web page change watcher (competitor pricing, changelogs, status pages):
liftoff connect web-diff --target "https://competitor.com/pricing,https://vendor.com/changelog"

# Inbound APIs & read-only SQL pollers:
npm run agent:connect -- clay
npm run agent:connect -- slack --target "C01234567"
npm run agent:connect -- hubspot --target "deals"
npm run agent:connect -- jira --target "project = ENG AND statusCategory != Done"
npm run agent:connect -- linear --target "ENG"
npm run agent:connect -- github --target "owner/repo"
npm run agent:connect -- gmail --target "is:unread label:vip"
npm run agent:connect -- outlook
npm run agent:connect -- zendesk
npm run agent:connect -- servicenow
npm run agent:connect -- sql-postgres --target "SELECT id, title, summary FROM accounts WHERE arr > 50000"

# Outbound digests:
npm run agent:connect -- slack-digest
npm run agent:connect -- teams-digest

# Official workspace MCP presets:
npm run agent:connect -- clay --mcp
npm run agent:connect -- hubspot --mcp
```

## Connector reference

| Connector | Secret variable(s) | Execution behavior |
|---|---|---|
| `web-diff` | None (`0` API keys required) | Strips HTML/scripts, hashes readable text with SHA-256 in SQLite state, and emits `+ added` / `- removed` diffs only when text changes (`assertSafeExternalUrl` SSRF-guarded). |
| `slack` | `SLACK_READ_TOKEN` | Incremental `conversations.history` poller with secret scrubbing. |
| `clickup` | `CLICKUP_API_TOKEN` | Polls open tasks across ClickUp `listIds`. |
| `hubspot` | `HUBSPOT_ACCESS_TOKEN` | Polls CRM `tickets`, `deals`, or `contacts` via HubSpot v3. |
| `linear` | `LINEAR_API_KEY` | Queries active issues via Linear GraphQL. |
| `github` | `GITHUB_TOKEN` | Polls repository issues and pull requests. |
| `jira` | `JIRA_BASE_URL`, `JIRA_EMAIL`, `JIRA_API_TOKEN` | Queries issues via JQL (`/rest/api/3/search`). |
| `gmail` | `GMAIL_ACCESS_TOKEN` (or OAuth refresh vars) | Queries unread Gmail threads via REST v1. |
| `outlook` | `MS_GRAPH_ACCESS_TOKEN` (or client credentials) | Queries Microsoft 365 messages via Graph v1.0. |
| `zendesk` | `ZENDESK_SUBDOMAIN`, `ZENDESK_EMAIL`, `ZENDESK_API_TOKEN` | Searches active Zendesk tickets (`status<solved`). |
| `servicenow` | `SERVICENOW_INSTANCE_URL`, `SERVICENOW_TOKEN` | Polls ServiceNow `incident` or custom tables. |
| `sql-poll` | `POSTGRES_READONLY_URL` / `MYSQL_READONLY_URL` / `SQLITE_READONLY_PATH` | Enforces read-only `SELECT` / `WITH` queries (`default_transaction_read_only=on`). |
| `clay` / `inbound-webhook` | `INBOUND_WEBHOOK_SECRET` | Verifies `HMAC-SHA256`, Slack `v0=`, or Stripe `t=,v1=` signatures at `POST /api/webhooks/inbound/:id` (`?trigger=1` wakes runner). |
| `http-json` | Custom `authEnvVar` | Polls any JSON REST endpoint and maps nested arrays via `itemsPath`. |
| `slack-webhook` / `teams-webhook` / `webhook` | `SLACK_WEBHOOK_URL` / `TEAMS_WEBHOOK_URL` / `OUTBOUND_WEBHOOK_URL` | Dispatches post-run summaries when action is required. |

## Local MCP connector sync (`sync-local`)

Running `npm run agent:connect -- sync-local` (or clicking **Import Claude & Codex MCPs** in `/setup`) copies portable MCP servers (`npx`, `uvx`, HTTP/SSE) from your local AI clients into `agent/workspace/.mcp.json`, replaces inline tokens with `${ENV_VAR}` references, and writes secret values into gitignored `.secrets.env` (`0600`).

## Replicate a Claude Artifact or prototype from a URL

Turn an existing `.html` or React `.jsx`/`.tsx` Artifact, GitHub Gist, or prototype into a hosted team app:

```bash
npm run agent:artifact -- https://gist.github.com/org/daily-retention-board.jsx
```

- **Live SQLite injection:** Injects `window.__LIFTOFF_DATA__` and `window.liftoff.saveNote(...)` at `/`.
- **Durable `window.storage` bridge:** Existing Artifacts calling `await window.storage.get(key, shared)` and `window.storage.set(key, value, shared)` persist to GCS or S3/R2 (`/api/artifact-storage`) and feed shared entries into scheduled AI runs.
- **Display modes:** `/` adds a historical run selector bar; `/?chromeless=1` renders full-bleed for embeds; `/?native=1` renders LiftOff's built-in console view.

## Two-way Reply-to-Approve, Assign & Train (`POST /api/webhooks/reply`)

Teammates never have to open a browser dashboard to act on a morning digest. Point a Slack Slash Command / Events subscription, Microsoft Teams Outgoing Webhook, or inbound email parser (Postmark, SendGrid, Mailgun) at `POST /api/webhooks/reply` signed with `REPLY_WEBHOOK_SECRET`:

- **Approve or dismiss staged actions:** `"Approve act-104"` or `"Dismiss act-104"`
- **Claim, assign, or resolve items:** `"Assign sig-201 to @maya"` or `"Resolve sig-201"`
- **Teach new Playbook rules:** `"Learn: Always ignore automated staging alerts"`

Every reply verifies `X-Slack-Signature` (`v0=`), Microsoft Teams `Authorization: HMAC <base64>`, `X-Webhook-Signature` (`HMAC-SHA256`), or `X-Webhook-Secret`, scrubs secrets, and syncs across SQLite and object storage.
