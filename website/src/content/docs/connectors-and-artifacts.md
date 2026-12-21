---
title: Connectors, OAuth, SQL & Artifacts
description: Connect Slack, Microsoft Teams, Gmail, Outlook via Browser OAuth (with developer token fallback), plus any MCP server, REST/GraphQL API, signed webhook, read-only SQL database, public web URL, or Artifact across Node, Python, Go, and Rust.
---

LiftOff is completely tool-agnostic and runtime-agnostic: connect any platform that exposes **Browser OAuth**, an **MCP server**, a **REST or GraphQL API**, a **signed webhook**, a **read-only SQL database**, or a **public web page**, using plain-English chat or your preferred runtime (**Node.js**, **Python**, **Go**, or **Rust**).

## Browser OAuth first (with token fallback for developers)

When connecting **Slack**, **Microsoft Teams**, **Google Gmail**, **Microsoft 365 Outlook**, **HubSpot**, **Linear**, or **GitHub**, LiftOff prompts you to sign in via **Browser OAuth 2.0 + PKCE** first (or reuses an existing signed-in MCP from Claude Desktop or Codex via `sync-local`). Refresh tokens save automatically to mode-`0600` `.secrets.env` and mount in RAM-only `tmpfs` on cloud runners.

If you are a developer working in CI or prefer service credentials, pass `--token` (or expand **Developer fallback** in `/setup`) to supply a bot token or webhook URL directly.

<div class="runtime-tabs" data-runtime-tabs>
  <div class="rt-bar" role="tablist" aria-label="Choose chat or CLI runtime">
    <button type="button" class="rt-tab" role="tab" data-rt="cli" aria-selected="true">liftoff CLI (Any Runtime)</button>
    <button type="button" class="rt-tab" role="tab" data-rt="chat" aria-selected="false">Plain-English Chat</button>
    <button type="button" class="rt-tab" role="tab" data-rt="python" aria-selected="false">Python (uvx)</button>
    <button type="button" class="rt-tab" role="tab" data-rt="go" aria-selected="false">Go</button>
    <button type="button" class="rt-tab" role="tab" data-rt="rust" aria-selected="false">Rust</button>
    <button type="button" class="rt-tab" role="tab" data-rt="node" aria-selected="false">Node (npx)</button>
  </div>
  <div class="rt-panel" data-rt="cli"><pre><code># 1-click Browser OAuth 2.0 + PKCE sign-in (recommended):
liftoff auth slack
liftoff auth teams
liftoff auth gmail
liftoff auth outlook
# Optional developer fallback (bot token or Incoming Webhook URL):
liftoff auth slack --token "xoxb-your-bot-token"</code></pre></div>
  <div class="rt-panel" data-rt="chat" hidden><pre><code>"Connect my Slack workspace and Gmail via Browser OAuth, and send urgent digests to Microsoft Teams."</code></pre></div>
  <div class="rt-panel" data-rt="python" hidden><pre><code>uvx --from git+https://github.com/tntengineering/liftoff liftoff auth slack
uvx --from git+https://github.com/tntengineering/liftoff liftoff auth gmail
# Optional developer fallback:
uvx --from git+https://github.com/tntengineering/liftoff liftoff auth slack --token "xoxb-your-bot-token"</code></pre></div>
  <div class="rt-panel" data-rt="go" hidden><pre><code># Install ~4 MB Go binary once: go install github.com/tntengineering/liftoff/cmd/liftoff@latest
liftoff auth slack
liftoff auth outlook
liftoff auth slack --token "xoxb-your-bot-token"</code></pre></div>
  <div class="rt-panel" data-rt="rust" hidden><pre><code># Install native Rust binary once: cargo install --git https://github.com/tntengineering/liftoff
liftoff auth slack
liftoff auth teams
liftoff auth slack --token "xoxb-your-bot-token"</code></pre></div>
  <div class="rt-panel" data-rt="node" hidden><pre><code>npx --yes @tntgrowth/liftoff auth slack
npx --yes @tntgrowth/liftoff auth gmail
npx --yes @tntgrowth/liftoff auth teams</code></pre></div>
</div>

## Connect any MCP, API, webhook, SQL database, or web URL

Every runtime writes to the same declarative `agent/connectors.json` and `agent/workspace/.mcp.json` files:

<div class="runtime-tabs" data-runtime-tabs>
  <div class="rt-bar" role="tablist" aria-label="Choose chat or CLI runtime">
    <button type="button" class="rt-tab" role="tab" data-rt="cli" aria-selected="true">liftoff CLI (Any Runtime)</button>
    <button type="button" class="rt-tab" role="tab" data-rt="chat" aria-selected="false">Plain-English Chat</button>
    <button type="button" class="rt-tab" role="tab" data-rt="python" aria-selected="false">Python (uvx)</button>
    <button type="button" class="rt-tab" role="tab" data-rt="go" aria-selected="false">Go</button>
    <button type="button" class="rt-tab" role="tab" data-rt="rust" aria-selected="false">Rust</button>
    <button type="button" class="rt-tab" role="tab" data-rt="node" aria-selected="false">Node (npx)</button>
  </div>
  <div class="rt-panel" data-rt="cli"><pre><code># Reuse MCP servers already configured in Claude Desktop, Claude Code, Codex, Gemini, or Cursor:
liftoff connect sync-local
# Watch any public web page for pricing or changelog diffs (zero API keys):
liftoff connect web-diff --target "https://competitor.com/pricing,https://vendor.com/changelog"
# Connect any REST/GraphQL JSON endpoint, signed inbound webhook, or read-only SQL database:
liftoff connect http-json --target "https://api.yourcompany.com/v1/events"
liftoff connect inbound-webhook --target "events"
# Connect read-only cloud warehouses, real-time OLAP, dbt Semantic Layer & PostHog HogQL:
liftoff connect bigquery --project my-gcp-proj --cursor updated_at --max-bytes 1073741824 --target "SELECT id, title, summary, updated_at FROM \`my-gcp-proj.growth.campaigns\` WHERE updated_at &gt; @cursor LIMIT 25"
liftoff connect snowflake --warehouse COMPUTE_WH --cursor UPDATED_AT --target "SELECT ID, TITLE, SUMMARY, UPDATED_AT FROM ANALYTICS.PUBLIC.SIGNALS WHERE UPDATED_AT &gt; '{{cursor}}' LIMIT 25"
liftoff connect databricks --warehouse 4b9e12a --max-bytes 1073741824 --target "SELECT id, title, summary, updated_at FROM main.analytics.signals LIMIT 25"
liftoff connect clickhouse --max-bytes 1073741824 --target "SELECT id, title, summary, updated_at FROM events_signals LIMIT 25"
liftoff connect dbt --target "roas,cac,net_arr"
liftoff connect posthog --project 48120 --target "SELECT uuid AS id, event AS title, timestamp AS updated_at FROM events LIMIT 25"
liftoff connect posthog --mcp
liftoff connect sql-postgres --target "SELECT id, title, summary FROM accounts WHERE arr &gt; 50000"
# Provision a SELECT-only DB role, wrap third-party stdio MCPs & audit all connector scopes:
liftoff db-guard sql-role --engine postgres --database app_production
liftoff db-guard wrap-mcp
liftoff db-guard check
# Built-in issue trackers, support queues, CRMs, and workspace MCP presets:
liftoff connect github --target "owner/repo"
liftoff connect jira --target "project = ENG AND statusCategory != Done"
liftoff connect linear --target "ENG"
liftoff connect zendesk
liftoff connect postgres --mcp</code></pre></div>
  <div class="rt-panel" data-rt="chat" hidden><pre><code>"Sync my local Claude and Codex MCP servers, connect BigQuery in read-only mode with a 1 GB scan cap, and watch https://competitor.com/pricing every morning."</code></pre></div>
  <div class="rt-panel" data-rt="python" hidden><pre><code>uvx --from git+https://github.com/tntengineering/liftoff liftoff connect sync-local
uvx --from git+https://github.com/tntengineering/liftoff liftoff connect bigquery --project my-gcp-proj --cursor updated_at --target "SELECT id, title, summary, updated_at FROM \`my-gcp-proj.growth.campaigns\` WHERE updated_at &gt; @cursor LIMIT 25"
uvx --from git+https://github.com/tntengineering/liftoff liftoff connect databricks --warehouse 4b9e12a --target "SELECT id, title, summary, updated_at FROM main.analytics.signals LIMIT 25"
uvx --from git+https://github.com/tntengineering/liftoff liftoff connect clickhouse --target "SELECT id, title, summary, updated_at FROM events_signals LIMIT 25"
uvx --from git+https://github.com/tntengineering/liftoff liftoff connect dbt --target "roas,cac"
uvx --from git+https://github.com/tntengineering/liftoff liftoff connect posthog --target "SELECT uuid AS id, event AS title, timestamp AS updated_at FROM events LIMIT 25"</code></pre></div>
  <div class="rt-panel" data-rt="go" hidden><pre><code>liftoff connect sync-local
liftoff connect bigquery --project my-gcp-proj --cursor updated_at --target "SELECT id, title, summary, updated_at FROM \`my-gcp-proj.growth.campaigns\` WHERE updated_at &gt; @cursor LIMIT 25"
liftoff connect databricks --warehouse 4b9e12a --target "SELECT id, title, summary, updated_at FROM main.analytics.signals LIMIT 25"
liftoff connect clickhouse --target "SELECT id, title, summary, updated_at FROM events_signals LIMIT 25"
liftoff connect dbt --target "roas,cac"
liftoff connect posthog --target "SELECT uuid AS id, event AS title, timestamp AS updated_at FROM events LIMIT 25"</code></pre></div>
  <div class="rt-panel" data-rt="rust" hidden><pre><code>liftoff connect sync-local
liftoff connect bigquery --project my-gcp-proj --cursor updated_at --target "SELECT id, title, summary, updated_at FROM \`my-gcp-proj.growth.campaigns\` WHERE updated_at &gt; @cursor LIMIT 25"
liftoff connect databricks --warehouse 4b9e12a --target "SELECT id, title, summary, updated_at FROM main.analytics.signals LIMIT 25"
liftoff connect clickhouse --target "SELECT id, title, summary, updated_at FROM events_signals LIMIT 25"
liftoff connect dbt --target "roas,cac"
liftoff connect posthog --target "SELECT uuid AS id, event AS title, timestamp AS updated_at FROM events LIMIT 25"</code></pre></div>
  <div class="rt-panel" data-rt="node" hidden><pre><code>npx --yes @tntgrowth/liftoff connect sync-local
npx --yes @tntgrowth/liftoff connect bigquery --project my-gcp-proj --cursor updated_at --target "SELECT id, title, summary, updated_at FROM \`my-gcp-proj.growth.campaigns\` WHERE updated_at &gt; @cursor LIMIT 25"
npx --yes @tntgrowth/liftoff connect snowflake --warehouse COMPUTE_WH --target "SELECT ID, TITLE, SUMMARY FROM ANALYTICS.PUBLIC.SIGNALS LIMIT 25"
npx --yes @tntgrowth/liftoff connect inbound-webhook --target "events"</code></pre></div>
</div>

## Universal connector reference

| Connector | Auth (OAuth first, token fallback) | Execution behavior |
|---|---|---|
| `web-diff` | None (`0` API keys required) | Strips HTML/scripts, hashes readable text with SHA-256 in SQLite state, and emits `+ added` / `- removed` diffs only when text changes (`assertSafeExternalUrl` SSRF-guarded). |
| `http-json` | Optional custom `authEnvVar` | Polls any REST or GraphQL JSON endpoint and maps nested arrays via `itemsPath`. |
| `inbound-webhook` | `INBOUND_WEBHOOK_SECRET` | Verifies `HMAC-SHA256`, Slack `v0=`, Microsoft Teams `HMAC`, or Stripe `t=,v1=` signatures at `POST /api/webhooks/inbound/:id` (`?trigger=1` wakes runner). |
| `sql-poll` (`bigquery`) | `GOOGLE_APPLICATION_CREDENTIALS` (read-only SA JWT), `BIGQUERY_SERVICE_ACCOUNT_JSON`, or `BIGQUERY_ACCESS_TOKEN` | Zero-dependency BigQuery REST v2 poller enforcing `SELECT`/`WITH`, incremental `@cursor` / `{{cursor}}` watermarks, and a mandatory **`maximumBytesBilled` scan-cost guardrail** (default `1,073,741,824` bytes = 1 GiB / `~$0.005` cap). |
| `sql-poll` (`snowflake`) | `SNOWFLAKE_ACCOUNT` + `SNOWFLAKE_ACCESS_TOKEN` | Zero-dependency Snowflake SQL API v2 poller enforcing single-statement `SELECT`/`WITH` (`MULTI_STATEMENT_COUNT=1`) and incremental `{{cursor}}` watermarks. |
| `sql-poll` (`databricks`) | `DATABRICKS_HOST` + `DATABRICKS_WAREHOUSE_ID` + `DATABRICKS_TOKEN` | Zero-dependency Databricks SQL Statement Execution API v2.0 poller with Unity Catalog support, single-statement `SELECT`/`WITH` guard, and `byte_limit` (`1 GiB` default) scan cap. |
| `sql-poll` (`clickhouse`) | `CLICKHOUSE_URL` + `CLICKHOUSE_PASSWORD` | Stateless ClickHouse HTTPS poller enforcing `readonly=1`, single-statement `SELECT`/`WITH`, and `max_bytes_to_read` (`1 GiB` default) scan guardrail. |
| `dbt` (`dbt Cloud` / `dbt Core`) | `DBT_SERVICE_TOKEN` + `DBT_CLOUD_ACCOUNT_ID` / `DBT_ENVIRONMENT_ID` or local `manifest.json` | Upstream model freshness circuit-breaker (pauses false-alarm warehouse alerts when overnight ETL jobs fail) plus MetricFlow Semantic Layer GraphQL queries. |
| `sql-poll` (`posthog`) + `posthog --mcp` | `POSTHOG_PROJECT_ID` + `POSTHOG_PERSONAL_API_KEY` | Host-side read-only HogQL poller (zero LLM tokens burned when product metrics are unchanged via SQLite `step_cache`) plus 1-click official `mcp.posthog.com` workspace preset. |
| `synter` (`synterai.com` / `synter.dev`) | `SYNTER_API_KEY` (`$0` free read-only MCP tier or `https://mcp.synterai.com`) | Configures `@synterai/mcp-server@latest --read-only` across 43+ ad platforms (Google Ads, Meta, LinkedIn, TikTok, Reddit, X, Microsoft Ads, Amazon DSP, DV360) with Markov/Shapley attribution and draft-first budget staging (`liftoff connect synter` or `liftoff recipes apply synter-cross-channel-ads`). |
| `sql-poll` (`postgres` / `mysql` / `sqlite`) | `POSTGRES_READONLY_URL` / `MYSQL_READONLY_URL` / `SQLITE_READONLY_PATH` | Enforces read-only `SELECT` / `WITH` queries (`default_transaction_read_only=on`) and incremental `{{cursor}}` watermarks. |
| `slack` | Browser OAuth (`liftoff auth slack`) or `SLACK_READ_TOKEN` | Incremental `conversations.history` poller with automatic OAuth token refresh and secret scrubbing. |
| `gmail` | Browser OAuth (`liftoff auth gmail`) or `GMAIL_ACCESS_TOKEN` | Queries unread Gmail threads via REST v1 with automatic PKCE `refresh_token` rotation. |
| `outlook` | Browser OAuth (`liftoff auth outlook`) or `MS_GRAPH_ACCESS_TOKEN` | Queries Microsoft 365 messages via Graph v1.0 with delegated `refresh_token` or client credentials. |
| `github` | Browser OAuth (`liftoff auth github`) or `GITHUB_TOKEN` | Polls repository issues and pull requests. |
| `linear` | Browser OAuth (`liftoff auth linear`) or `LINEAR_API_KEY` | Queries active issues via Linear GraphQL. |
| `hubspot` | Browser OAuth (`liftoff auth hubspot`) or `HUBSPOT_ACCESS_TOKEN` | Polls CRM `tickets`, `deals`, or `contacts` via HubSpot v3. |
| `jira` | `JIRA_BASE_URL`, `JIRA_EMAIL`, `JIRA_API_TOKEN` | Queries issues via JQL (`/rest/api/3/search`). |
| `zendesk` | `ZENDESK_SUBDOMAIN`, `ZENDESK_EMAIL`, `ZENDESK_API_TOKEN` | Searches active Zendesk tickets (`status<solved`). |
| `servicenow` | `SERVICENOW_INSTANCE_URL`, `SERVICENOW_TOKEN` | Polls ServiceNow `incident` or custom tables. |
| `clickup` | `CLICKUP_API_TOKEN` | Polls open tasks across ClickUp `listIds`. |
| `slack-webhook` / `teams-webhook` / `webhook` | Browser OAuth incoming webhook or `SLACK_WEBHOOK_URL` / `TEAMS_WEBHOOK_URL` / `OUTBOUND_WEBHOOK_URL` | Dispatches post-run summaries when action is required. |

## Local MCP connector sync (`sync-local`)

Running `liftoff connect sync-local` (or clicking **Import Claude & Codex MCPs** in `/setup`) copies portable MCP servers (`npx`, `uvx`, HTTP/SSE) from your local AI clients into `agent/workspace/.mcp.json`, replaces inline tokens with `${ENV_VAR}` references, and writes secret values into gitignored `.secrets.env` (`0600`).

## Replicate & auto-sync a Claude Artifact from a URL (zero GitHub repo)

Turn an existing `.html` or React `.jsx`/`.tsx` Artifact, GitHub Gist, or prototype into a hosted team app from any runtime. Passing `--auto-sync` saves `agent/artifact-sync.json` so scheduled runs automatically check the upstream URL's SHA-256 hash and hot-update `agent/artifact/` + versioned rollback history whenever the Artifact changes, with zero GitHub repository required:

<div class="runtime-tabs" data-runtime-tabs>
  <div class="rt-bar" role="tablist" aria-label="Choose chat or CLI runtime">
    <button type="button" class="rt-tab" role="tab" data-rt="cli" aria-selected="true">liftoff CLI (Any Runtime)</button>
    <button type="button" class="rt-tab" role="tab" data-rt="chat" aria-selected="false">Plain-English Chat</button>
    <button type="button" class="rt-tab" role="tab" data-rt="python" aria-selected="false">Python (uvx)</button>
    <button type="button" class="rt-tab" role="tab" data-rt="go" aria-selected="false">Go</button>
    <button type="button" class="rt-tab" role="tab" data-rt="rust" aria-selected="false">Rust</button>
    <button type="button" class="rt-tab" role="tab" data-rt="node" aria-selected="false">Node (npx)</button>
  </div>
  <div class="rt-panel" data-rt="cli"><pre><code>liftoff import-artifact https://gist.github.com/org/daily-retention-board.jsx --auto-sync
liftoff sync-artifact</code></pre></div>
  <div class="rt-panel" data-rt="chat" hidden><pre><code>"Replicate this Artifact URL into my live cloud team app with auto-sync enabled so I never need a GitHub repo: https://gist.github.com/org/daily-retention-board.jsx"</code></pre></div>
  <div class="rt-panel" data-rt="python" hidden><pre><code>uvx --from git+https://github.com/tntengineering/liftoff liftoff import-artifact https://gist.github.com/org/daily-retention-board.jsx --auto-sync
uvx --from git+https://github.com/tntengineering/liftoff liftoff sync-artifact</code></pre></div>
  <div class="rt-panel" data-rt="go" hidden><pre><code>liftoff import-artifact https://gist.github.com/org/daily-retention-board.jsx --auto-sync
liftoff sync-artifact</code></pre></div>
  <div class="rt-panel" data-rt="rust" hidden><pre><code>liftoff import-artifact https://gist.github.com/org/daily-retention-board.jsx --auto-sync
liftoff sync-artifact</code></pre></div>
  <div class="rt-panel" data-rt="node" hidden><pre><code>npx --yes @tntgrowth/liftoff import-artifact https://gist.github.com/org/daily-retention-board.jsx --auto-sync
npx --yes @tntgrowth/liftoff sync-artifact</code></pre></div>
</div>

- **Zero-GitHub SHA-256 Auto-Sync:** Compares upstream SHA-256 on every scheduled run (`agent/artifact-sync.json`), skipping unchanged runs at `$0` overhead and saving a versioned rollback snapshot in `SharedArtifactState` whenever the Artifact updates.

- **Live SQLite injection:** Injects `window.__LIFTOFF_DATA__` and `window.liftoff.saveNote(...)` at `/`.
- **Durable `window.storage` bridge:** Existing Artifacts calling `await window.storage.get(key, shared)` and `window.storage.set(key, value, shared)` persist to GCS or S3/R2 (`/api/artifact-storage`) and feed shared entries into scheduled AI runs.
- **Display modes:** `/` adds a historical run selector bar; `/?chromeless=1` renders full-bleed for embeds; `/?native=1` renders LiftOff's built-in console view.

## Two-way Reply-to-Approve, Assign & Train (`POST /api/webhooks/reply`)

Teammates never have to open a browser dashboard to act on a morning digest. Point a Slack Slash Command / Events subscription, Microsoft Teams Outgoing Webhook, or inbound email parser (Postmark, SendGrid, Mailgun) at `POST /api/webhooks/reply` signed with `REPLY_WEBHOOK_SECRET`:

- **Approve or dismiss staged actions:** `"Approve act-104"` or `"Dismiss act-104"`
- **Claim, assign, or resolve items:** `"Assign sig-201 to @maya"` or `"Resolve sig-201"`
- **Teach new Playbook rules:** `"Learn: Always ignore automated staging alerts"`

Every reply verifies `X-Slack-Signature` (`v0=`), Microsoft Teams `Authorization: HMAC <base64>`, `X-Webhook-Signature` (`HMAC-SHA256`), or `X-Webhook-Secret`, scrubs secrets, and syncs across SQLite and object storage.

## Platform-Agnostic Draft-First Staging Twins (`liftoff staging` & `GET /actions/:id/preview`)

Teams managing websites, storefronts, landing pages, or spreadsheet models rarely keep those surfaces in GitHub. LiftOff gives any CMS, storefront, document workspace, or custom REST/MCP endpoint (`wordpress`, `webflow`, `shopify`, `hubspot-cms`, `ghost`, `contentful`, `strapi`, `notion`, `sheets`, or `cms-rest`) the safety equivalent of an isolated Git worktree before changes touch production:

```bash
# 1. Connect any CMS or storefront in read-only signal mode (zero raw tokens in SQLite)
liftoff connect webflow --target https://api.webflow.com
liftoff connect shopify --target https://acme-store.myshopify.com
liftoff connect wordpress --target https://marketing.example.com

# 2. Capture live baseline, run Pre-Publish QA, and stage an isolated draft preview
liftoff staging stage --url https://marketing.example.com/wp-json/wp/v2/pages/42 \
  --auth-env WORDPRESS_AUTH_TOKEN \
  --title "Updated Enterprise Pricing" \
  --content "<h1>Enterprise Pricing</h1><p>Flat predictable seats with 24/7 cloud execution.</p>"

# 3. Inspect side-by-side Before vs. After diff, promote to production, or revert in 1 command
liftoff staging preview act-stg-123
liftoff staging promote act-stg-123
liftoff staging undo act-stg-123
```

- **Real-time `PreToolUse` live-publish interception:** When enrolled with `liftoff guard enroll --role marketer`, outbound MCP calls attempting direct live publication (`status: "publish"`, `published: true`, `isDraft: false`, `state: "PUBLISHED"`, `/publish` endpoints, or overwriting existing `=` spreadsheet formula cells) are rewritten into isolated drafts and routed to `/actions/<id>/preview`.
- **Automated Pre-Publish QA:** Scans proposed updates before approval, flagging placeholder copy (`Lorem ipsum`, `[TODO]`, `example.com`), broken or `javascript:` links, insecure `http://` assets, inline `<script>` handlers, missing image `alt` text, formula overwrites, and leaked secrets.
- **Plain-English Impact Receipts & Visual Preview:** Normalizes `budget_micros`, cents, and HTML markup into human-readable Before vs. After cards at `/actions` and a dedicated zero-JS side-by-side comparison page at `GET /actions/:id/preview`.
- **Vault-scoped 1-click Promote & Undo:** `WORDPRESS_AUTH_TOKEN`, `WEBFLOW_API_TOKEN`, `SHOPIFY_ACCESS_TOKEN`, `HUBSPOT_ACCESS_TOKEN`, and custom API tokens resolve at execution time from `liftoff vault` (`withResolvedCmsAuthHeaders`) so credentials never enter `agent.db` while supporting 1-click or 1-reply `"Undo"` rollback to the saved live baseline.
