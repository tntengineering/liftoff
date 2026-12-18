# Zero-Code Connectors, Alerts & Claude Artifact Hosting

LiftOff lets anyone connect external tools (Slack, ClickUp, HubSpot, Linear, GitHub, Notion, REST JSON endpoints), send Slack/webhook run digests, and host daily-updating **Claude Artifacts** (`.html` or `.jsx`/`.tsx`) **without writing or editing TypeScript**.

---

## 1. Zero-Code Connectors & Outbound Alerts

You can add connectors in three ways:
1. **In chat:** Type **`/connect`** in Claude Code, Codex, or Gemini (e.g. *"/connect ClickUp list 90120485 and post urgent digests to Slack"*).
2. **In the browser wizard (`npm run setup`):** Use Section 3 (*Zero-Code Connectors & Alerts*) to pick a connector from a dropdown and click **Add Connector**.
3. **Via CLI or `agent/connectors.json`:**
   ```bash
   # Inbound sources (polled & secret-scrubbed automatically on every run):
   npm run agent:connect -- slack --target "C01234567,C09876543"
   npm run agent:connect -- clickup --target "90120001"
   npm run agent:connect -- hubspot --target "deals"
   npm run agent:connect -- linear --target "ENG"
   npm run agent:connect -- github --target "acme/backend"
   npm run agent:connect -- http-json --target "https://api.example.com/v1/events"

   # Outbound notifications (dispatched after completed runs):
   npm run agent:connect -- slack-digest
   npm run agent:connect -- webhook --target "https://hooks.zapier.com/hooks/catch/..."

   # 1-Click Official MCP Servers (writes agent/workspace/.mcp.json for interactive agent tools):
   npm run agent:connect -- slack --mcp
   npm run agent:connect -- hubspot --mcp
   npm run agent:connect -- notion --mcp
   ```

### Declarative `agent/connectors.json` Schema

All inbound sources and outbound alerts live in [`agent/connectors.json`](../agent/connectors.json), while API keys stay strictly in local `.env` (gitignored) or cloud Secret Manager (`/secrets` -> mounted into RAM `tmpfs` during runs):

```json
{
  "useSampleSignalsWhenEmpty": false,
  "sources": [
    {
      "id": "support-slack",
      "type": "slack",
      "channels": ["C01234567"],
      "tokenEnvVar": "SLACK_READ_TOKEN",
      "limit": 20
    },
    {
      "id": "sprint-clickup",
      "type": "clickup",
      "listIds": ["90120001"],
      "tokenEnvVar": "CLICKUP_API_TOKEN"
    },
    {
      "id": "crm-deals",
      "type": "hubspot",
      "objectType": "deals",
      "tokenEnvVar": "HUBSPOT_ACCESS_TOKEN"
    },
    {
      "id": "custom-feed",
      "type": "http-json",
      "url": "https://internal.example.com/api/alerts",
      "authEnvVar": "INTERNAL_API_TOKEN",
      "itemsPath": "data.alerts",
      "idField": "id",
      "titleField": "headline",
      "textField": "details"
    }
  ],
  "notifications": [
    {
      "id": "morning-slack-digest",
      "type": "slack-webhook",
      "webhookEnvVar": "SLACK_WEBHOOK_URL",
      "onlyWhenActionRequired": true
    },
    {
      "id": "ops-automation-hook",
      "type": "webhook",
      "urlEnvVar": "OUTBOUND_WEBHOOK_URL",
      "onlyWhenActionRequired": false
    }
  ],
  "mcpServers": ["hubspot", "notion"]
}
```

| Connector / Preset | Default Secret Env Var(s) | How It Runs |
|---|---|---|
| `slack` (inbound) | `SLACK_READ_TOKEN` (or `SLACK_BOT_TOKEN`) | Polls `conversations.history`, scrubs tokens, deduplicates via SQLite SHA-256 cache. |
| `clickup` (inbound) | `CLICKUP_API_TOKEN` | Polls open tasks across `listIds` via ClickUp REST v2. |
| `hubspot` (inbound) | `HUBSPOT_ACCESS_TOKEN` | Polls CRM `tickets`, `deals`, or `contacts` via HubSpot v3. |
| `linear` (inbound) | `LINEAR_API_KEY` | Queries active issues (optionally filtered by `teamKey`) via Linear GraphQL. |
| `github` (inbound) | `GITHUB_TOKEN` | Polls repository issues & PRs via GitHub REST API. |
| `jira` (inbound) | `JIRA_BASE_URL`, `JIRA_EMAIL`, `JIRA_API_TOKEN` | Queries open Jira issues via JQL (`/rest/api/3/search`). |
| `gmail` (inbound) | `GMAIL_ACCESS_TOKEN` (or `GMAIL_CLIENT_ID` + `GMAIL_CLIENT_SECRET` + `GMAIL_REFRESH_TOKEN`) | Queries Gmail threads (`is:unread newer_than:2d`) via Gmail REST v1. |
| `outlook` (inbound) | `MS_GRAPH_ACCESS_TOKEN` (or `MS_TENANT_ID` + `MS_CLIENT_ID` + `MS_CLIENT_SECRET`) | Queries Microsoft 365 / Outlook messages via Microsoft Graph v1.0. |
| `zendesk` (inbound) | `ZENDESK_SUBDOMAIN`, `ZENDESK_EMAIL`, `ZENDESK_API_TOKEN` | Searches active Zendesk tickets (`type:ticket status<solved`). |
| `servicenow` (inbound) | `SERVICENOW_INSTANCE_URL`, `SERVICENOW_TOKEN` (or Basic Auth) | Polls ServiceNow `incident` (or custom) tables via `sysparm_query`. |
| `sql-poll` (inbound) | `POSTGRES_READONLY_URL` / `MYSQL_READONLY_URL` / `SQLITE_READONLY_PATH` | Runs strictly validated read-only `SELECT` / `WITH` queries (`default_transaction_read_only=on`). |
| `clay` / `inbound-webhook` | `INBOUND_WEBHOOK_SECRET` (or `INBOUND_WEBHOOK_SECRET_<SOURCE>`) | Verified `POST /api/webhooks/inbound/<sourceId>` receiver (`HMAC-SHA256`, Slack `v0=`, Stripe `v1=`, or shared token; append `?trigger=1` to wake runner immediately). |
| `http-json` (inbound) | Custom `authEnvVar` (optional) | Polls any JSON endpoint and maps nested arrays via dot-path `itemsPath`. |
| `teams-webhook` (outbound) | `TEAMS_WEBHOOK_URL` | Posts formatted Microsoft Teams `MessageCard` run digests. |

---

### Sharing Your Local Claude / Codex MCP Connectors with Your Cloud Agent

Already have MCP tools (Clay, HubSpot, Stripe, Postgres, Notion, Linear, custom HTTP/SSE servers) configured on your laptop inside **Claude Code**, **Claude Desktop**, **OpenAI Codex**, **Gemini CLI**, or **Cursor**?

Click **Import My Local Claude / Codex Connectors** in `npm run setup` (or run `npm run agent:connect -- sync-local`):
1. LiftOff discovers your local MCP servers and writes them into `agent/workspace/.mcp.json` so your cloud agent has the **exact same tools** during autonomous runs.
2. **Automatic Secret Isolation:** Any raw API key or Bearer token sitting in your local MCP config is automatically replaced with `${ENV_VAR}` in `agent/workspace/.mcp.json` (never committed to Git!) and saved into gitignored `.secrets.env` (`0600`) ready to upload via `/secrets`.
3. **Note on Browser-Only Chat Connectors:** Portable CLI/remote MCPs (`npx`, `uvx`, HTTP/SSE URLs) share seamlessly to the cloud; proprietary web-session OAuth toggles inside consumer `claude.ai` / `chatgpt.com` browser tabs do not export tokens to disk, so connect those in 1 click using LiftOff's built-in `/connect` presets instead.
| `slack-webhook` / `slack-channel` | `SLACK_WEBHOOK_URL` / `SLACK_BOT_TOKEN` | Posts a secret-scrubbed summary + top action-required items to Slack. |
| `webhook` (outbound) | `OUTBOUND_WEBHOOK_URL` (or inline `url`) | POSTs `{ agent, run, items }` JSON to Zapier, Make, n8n, or internal webhooks. |
| `--mcp` (`slack`, `clickup`, `hubspot`, `linear`, `github`, `notion`) | Preset-specific env vars | Registers the official MCP server in `agent/workspace/.mcp.json` for `workspace` and `team` runs. |

---

## 2. Graduating a Daily Claude Artifact to LiftOff (`agent/artifact/`)

If you already built a `.html` or React `.jsx`/`.tsx` **Claude Artifact** that visualizes daily operations, metrics, or triage queues, you can move it to LiftOff **without setting up Vite, Next.js, Webpack, or a custom backend**:

```bash
# Drop in any HTML or React (.jsx/.tsx) Claude Artifact:
npm run agent:artifact -- ~/Downloads/daily-ops-artifact.jsx
```

Or paste the Artifact code straight into **`npm run setup`** (Section 2B) or save it as:
- `agent/artifact/index.html` (standalone HTML/CSS/JS Artifact), or
- `agent/artifact/artifact.jsx` / `artifact.tsx` (single-file React + Tailwind Artifact — `import React, { useState } from "react"` and `export default function ...` work out of the box!).

### Live Data & Two-Way Persistence Bridge (`window.liftoff`)

When LiftOff serves `/` (gated behind Google Sign-In IAP, Cloudflare Access, or token auth), it automatically injects your latest SQLite run data and helper methods before mounting your Artifact:

```jsx
import React, { useState } from "react";

export default function DailyOpsArtifact({ data, liftoff }) {
  // Also available globally as window.__LIFTOFF_DATA__ and window.liftoff
  const items = data?.items ?? [];
  const run = data?.run;
  const [savingId, setSavingId] = useState(null);

  async function markResolved(itemId) {
    setSavingId(itemId);
    await liftoff.saveNote({
      targetId: itemId,
      actionRequired: false,
      priority: "low",
      note: "Reviewed and resolved in Artifact UI",
    });
    window.location.reload();
  }

  return (
    <main className="max-w-5xl mx-auto p-6">
      <h1 className="text-2xl font-bold mb-2">{data?.agentName}</h1>
      <p className="text-sm text-slate-500 mb-6">
        Latest run: {run?.runId ?? "No runs yet"} ({items.length} items)
      </p>
      <div className=" grid gap-4">
        {items.map((item) => (
          <div key={item.itemId} className="bg-white border rounded-xl p-4 shadow-sm">
            <div className="flex justify-between items-start">
              <strong>{item.title}</strong>
              <span className="text-xs uppercase font-semibold px-2 py-1 rounded bg-slate-100">
                {item.priority}
              </span>
            </div>
            <p className="text-sm text-slate-600 mt-1">{item.nextStep}</p>
            <button
              onClick={() => markResolved(item.itemId)}
              disabled={savingId === item.id}
              className="mt-3 text-xs bg-blue-600 text-white px-3 py-1.5 rounded-md"
            >
              {savingId === item.id ? "Saving..." : "Mark Handled for Tomorrow's Run"}
            </button>
          </div>
        ))}
      </div>
    </main>
  );
}
```

### Built-In URL Parameters, JSON Endpoints & Native `window.storage` Compatibility
- **100% Compatible with Claude's `window.storage` API:** If your existing Claude Artifact (e.g. a Client Retention tracker with a context form) calls `await window.storage.get(key, shared)` / `await window.storage.set(key, value, shared)`, it works **unmodified** in LiftOff (`/api/artifact-storage`)! Even better: unlike Claude (where `window.storage` is isolated from Claude Memory, unreachable by Scheduled Tasks, and permanently deleted if an Artifact is unpublished), LiftOff persists `window.storage` durably in cloud storage and **automatically feeds shared form entries into your scheduled AI runs**!
- **`GET /`** - Renders your custom Artifact with a slim top bar containing a **historical run selector**, links to `/items` (CSV export), `/team`, `/memory`, & `/agents`, viewer identity, and a **Run Now** button.
- **`GET /?chromeless=1`** — Renders your custom Artifact full-bleed with zero LiftOff top bar (ideal for wallboard TVs or Notion/iframe embeds).
- **`GET /?native=1`** — Views LiftOff's built-in standard dashboard anytime without deleting your Artifact.
- **`GET /api/data?run=<optional-run-id>`** — Returns `{ agentName, viewer, run, runs, items, annotations, pipelineStatus }` as JSON.

---

## 3. Built-In LiftOff MCP Server (Let Your Local Claude / Codex / Gemini Read Your Cloud SQLite Brain!)

Once your cloud agent analyzes Slack, ClickUp, HubSpot, Linear, or GitHub on a schedule, **your local AI sessions shouldn't waste 60 seconds and thousands of tokens re-pulling raw messages from scratch**.

Click **`Connect My Local Claude / Codex / Gemini`** in `npm run setup` (or ask `/connect`, or run `npm run agent:mcp-install`) to auto-wire LiftOff's built-in MCP server across **Claude Desktop**, **Claude Code**, **OpenAI Codex**, and **Google Gemini**:

| MCP Tool | What Local Claude / Codex / Gemini Gets Instantly |
|---|---|
| `liftoff_list_agents` | Discovers all autonomous agents in your fleet (`Engineering Desk`, `Client Retention`, `Churn Radar`). |
| `liftoff_get_briefing` | Syncs the latest cloud `agent.db` + human dashboard overrides in milliseconds and returns what is late, blocked, urgent, and completed. |
| `liftoff_query_items` | Filters pre-analyzed items by `priority`, `action_only`, `owner`, `source`, or search text. |
| `liftoff_sql_query` | Runs read-only SQLite `SELECT` queries across full historical runs, items, annotations, and learned rules in `agent.db`. |
| `liftoff_save_update` | Saves `@owner` assignments, handled statuses, or notes from local chat straight back to the shared cloud dashboard! |
| `liftoff_trigger_run` | Queues an immediate cloud run right from local chat. |
