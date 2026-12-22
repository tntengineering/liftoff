---
title: Connectors, OAuth, SQL & Artifacts
description: Connect Slack, Teams, Gmail, Outlook, watched local or Google Drive folders, read-only SQL warehouses, formula-locked spreadsheets, quarantined client outboxes, and draft-first CMS staging across Node, Python, Go, and Rust.
---

Teams should not have to write custom API glue code or risk live data corruption to connect an AI agent to business tools. LiftOff connects **Browser OAuth workspaces**, **watched local and Google Drive folders**, **MCP servers**, **REST or GraphQL APIs**, **signed webhooks**, **read-only SQL warehouses**, **spreadsheets**, **external client outboxes**, **CMS/storefront staging twins**, and **Claude Artifacts** from plain-English chat or any runtime (**Node.js**, **Python**, **Go**, or **Rust**).

Use this page when wiring inbound data sources, protecting live spreadsheets and CMS pages with draft-first staging, quarantining external client messages, or hosting an auto-synced Artifact URL.

## Browser OAuth first (with token fallback for developers)

Asking non-technical teammates to create developer apps and copy bot tokens slows rollouts and leaves static credentials lying around in chat logs. When connecting **Slack**, **Microsoft Teams**, **Google Gmail**, **Microsoft 365 Outlook**, **HubSpot**, **Linear**, or **GitHub**, LiftOff opens **Browser OAuth 2.0 + PKCE** first (or reuses signed-in MCPs from Claude Desktop and Codex via `sync-local`), storing refresh tokens in mode-`0600` `.secrets.env` / `liftoff vault` and mounting them in RAM-only `tmpfs` on cloud runners.

If you are running in CI or prefer service credentials, pass `--token` (or expand **Developer fallback** in `/setup`).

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

Every runtime writes to the same declarative `agent/connectors.json` and `agent/workspace/.mcp.json` files, enforcing `SELECT`-only SQL guards and `1 GiB` warehouse scan caps (`maximumBytesBilled` / `byte_limit` / `max_bytes_to_read`) so runaway queries never spike warehouse bills:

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
# Watch a local drop folder or Google Drive folder for new .txt, .md, .csv, .tsv, .json, or .eml files:
liftoff connect watched-folder --target "./dropzone"
liftoff connect gdrive-folder --target "https://drive.google.com/drive/folders/1AbCdEfGhIjKlMnOpQrStUv"
# Connect any REST/GraphQL JSON endpoint, signed inbound webhook, or read-only SQL database:
liftoff connect http-json --target "https://api.yourcompany.com/v1/events"
liftoff connect inbound-webhook --target "events"
# Connect read-only cloud warehouses, real-time OLAP, dbt Semantic Layer &amp; PostHog HogQL:
liftoff connect bigquery --project my-gcp-proj --cursor updated_at --max-bytes 1073741824 --target "SELECT id, title, summary, updated_at FROM \`my-gcp-proj.growth.campaigns\` WHERE updated_at &gt; @cursor LIMIT 25"
liftoff connect snowflake --warehouse COMPUTE_WH --cursor UPDATED_AT --target "SELECT ID, TITLE, SUMMARY, UPDATED_AT FROM ANALYTICS.PUBLIC.SIGNALS WHERE UPDATED_AT &gt; '{{cursor}}' LIMIT 25"
liftoff connect databricks --warehouse 4b9e12a --max-bytes 1073741824 --target "SELECT id, title, summary, updated_at FROM main.analytics.signals LIMIT 25"
liftoff connect clickhouse --max-bytes 1073741824 --target "SELECT id, title, summary, updated_at FROM events_signals LIMIT 25"
liftoff connect dbt --target "roas,cac,net_arr"
liftoff connect posthog --project 48120 --target "SELECT uuid AS id, event AS title, timestamp AS updated_at FROM events LIMIT 25"
liftoff connect posthog --mcp
liftoff connect sql-postgres --target "SELECT id, title, summary FROM accounts WHERE arr &gt; 50000"
# Provision a SELECT-only DB role, wrap third-party stdio MCPs &amp; audit all connector scopes:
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

## Watched folders & Google Drive dropzones (`watched-folder` & `gdrive-folder`)

Finance, operations, and agency teams often receive weekly CSV exports, vendor invoices, call transcripts, or forwarded `.eml` briefs as files rather than API webhooks. Use `watched-folder` or `gdrive-folder` so teammates can simply drop files into a local folder or shared Google Drive folder and let LiftOff ingest only newly added or edited files.

LiftOff tracks per-file `SHA-256` and `modifiedTime` watermarks (`watched_folder_cursors:<id>`) so unchanged files burn `0` prompts, blocks symlinks and path traversal, exports Google Docs, Sheets, and Slides as clean text or CSV via Drive REST v3, and scrubs secrets immediately on ingest.

**Plain-English Chat Prompt (Claude, Codex, Gemini, Antigravity, or Cursor):**

```text
Watch my local ./dropzone folder and our shared Google Drive client-briefs folder for new CSVs, Markdown notes, Google Docs, or .eml files, and evaluate only newly changed files on each run.
```

**CLI commands, flags, and sample output:**

```bash
# Watch a local dropzone directory for .txt, .md, .csv, .tsv, .json, or .eml files:
liftoff connect watched-folder --target ./dropzone

# Watch a shared Google Drive folder (token stored encrypted in liftoff vault):
liftoff vault set GOOGLE_DRIVE_ACCESS_TOKEN
liftoff connect gdrive-folder --target "https://drive.google.com/drive/folders/1AbCdEfGhIjKlMnOpQrStUv"
```

```text
[OK] Added inbound source "watched-folder" -> ./dropzone (symlink escape blocked, SHA-256 cursor active).
[OK] Added inbound source "gdrive-folder" -> folderId=1AbCdEfGhIjKlMnOpQrStUv (Google Docs/Sheets/CSV export enabled).
```

## Spreadsheet Formula-Lock & `<Tab Name> (Draft Preview)` staging

Letting an autonomous agent write directly into a live Google Sheet, Excel 365 workbook, Airtable base, or Smartsheet grid commonly destroys financial models by overwriting `=SUMIFS(...)` or `=XLOOKUP(...)` formulas with static numbers.

LiftOff's **Spreadsheet Formula-Lock** (`src/security/sheet-guard.ts`) inspects every outbound spreadsheet mutation (`spreadsheets.values`, `update_cells`, `append_rows`, `batchUpdate`, `write_range`) before execution:

- **Protects live formula cells:** Detects existing `=...` formula cells in the baseline range and blocks static overwrites (`formulaCellsProtected`).
- **Redirects writes to `'<Tab Name> (Draft Preview)'`:** Automatically rewrites target ranges such as `Q4 Forecast!B2:E10` into `'Q4 Forecast (Draft Preview)'!B2:E10` and stages a side-by-side comparison at `GET /actions/:id/preview` so analysts can inspect changes before promoting live.

**Plain-English Chat Prompt:**

```text
Enroll my analyst seat so spreadsheet writes never overwrite =SUMIFS or =XLOOKUP formulas and always land in a "<Tab Name> (Draft Preview)" tab first, then inspect a sample update to Q4 Forecast!B2:D6.
```

**CLI commands, flags, and sample output:**

```bash
# Enroll real-time PreToolUse spreadsheet formula protection for Claude and Codex:
liftoff guard enroll --role analyst

# Dry-run inspect a spreadsheet write call to see Formula-Lock and Draft Preview tab rewriting:
liftoff db-guard inspect-call \
  --connector sheets \
  --tool spreadsheets.values.update \
  --args '{"range":"Q4 Forecast!B2:C3","values":[["Paid Search",14200],["=SUMIFS(D:D,A:A,\"Paid\")",14200]]}'
```

```text
[STAGE_APPROVAL] Spreadsheet Formula-Lock engaged:
  Original range:   Q4 Forecast!B2:C3
  Rewritten tab:    'Q4 Forecast (Draft Preview)'!B2:C3
  Protected cells:  1 formula cell preserved (=SUMIFS); staged for review at /actions.
```

## External Client Outbox Quarantine (`liftoff outbox`)

An autonomous agent replying to an internal Slack channel is routine; that same agent accidentally emailing an external client domain, posting in an external `#ext-*` Slack Connect channel, or leaking internal phrases like `gross margin`, `agency markup`, or `churn risk` can damage a client relationship immediately.

LiftOff's **External Client Outbox Quarantine** (`src/security/outbox-quarantine.ts`) classifies every outbound Gmail, Outlook, Slack / Slack Connect, Microsoft Teams, and HubSpot/CRM sequence payload against `ORG_INTERNAL_DOMAINS` (with fallback to `UI_ADMIN_EMAILS`) and scans copy against `OUTBOX_CONFIDENTIAL_TERMS`:

- External recipients and shared Slack Connect channels (`is_ext_shared`, `#ext-*`, `client-*`) are rewritten to safe Draft mode and held in `/actions` with an **`EXTERNAL CLIENT`** badge.
- Any message containing confidential internal terms (`gross margin`, `net margin`, `churn risk`, `internal only`, `do not share`, `cost basis`, `agency markup`, `termination`) is quarantined with a **`CONFIDENTIAL TERM`** warning badge before anything leaves your workspace.

**Plain-English Chat Prompt:**

```text
Check an outbound update addressed to vp@clientcorp.com and #ext-clientcorp-growth for external domains or confidential margin terms, and stage it in our /actions quarantine queue for human approval.
```

**CLI commands, flags, and sample output:**

```bash
# Inspect an outbound email or Slack Connect message for external recipients and confidential terms:
liftoff outbox check \
  --to "vp@clientcorp.com,ops@ourcompany.com" \
  --subject "Q4 Campaign Pacing Update" \
  --text "ROAS improved 18% this week; gross margin remains above target." \
  --stage
```

```text
[QUARANTINED] Badge: CONFIDENTIAL TERM + EXTERNAL CLIENT
  External recipients: vp@clientcorp.com
  Confidential hits:   "gross margin"
  Staged action:       act-out-319 (rewritten to draft; review at /actions before sending)
```

## Draft-first CMS & storefront staging (`liftoff connect` & `liftoff staging`)

Marketing websites, ecommerce storefronts, and landing pages (`wordpress`, `webflow`, `shopify`, `hubspot-cms`, `ghost`, `contentful`, `strapi`, `notion`, or custom REST endpoints) rarely live in GitHub pull requests. LiftOff gives non-GitHub surfaces the safety equivalent of an isolated Git worktree before changes reach production (`src/security/draft-staging.ts`):

1. **Read-only CMS signal polling:** `liftoff connect wordpress|webflow|shopify|hubspot-cms` monitors live pages with zero raw tokens stored in SQLite.
2. **Real-time live-publish interception:** When enrolled via `liftoff guard enroll --role marketer`, MCP calls attempting direct publication (`status: "publish"`, `published: true`, `isDraft: false`, `state: "PUBLISHED"`, or `/publish` endpoints) are automatically rewritten into isolated drafts.
3. **Automated Pre-Publish QA & visual preview:** Flags placeholder copy (`Lorem ipsum`, `[TODO]`, `example.com`), broken or `javascript:` links, insecure `http://` assets, inline `<script>` tags, missing `alt` attributes, and leaked secrets, then renders a side-by-side **Before vs. After** comparison at `GET /actions/:id/preview`.
4. **Vault-scoped 1-click Promote & Undo:** `WORDPRESS_AUTH_TOKEN`, `WEBFLOW_API_TOKEN`, `SHOPIFY_ACCESS_TOKEN`, and `HUBSPOT_ACCESS_TOKEN` resolve at execution time from `liftoff vault` and save the live production baseline so `liftoff staging undo` (or replying `"Undo act-..."` in Slack) restores the prior page in one step.

**Plain-English Chat Prompt:**

```text
Connect our Webflow, Shopify, WordPress, and HubSpot CMS sites in read-only mode, stage a draft update to our WordPress enterprise pricing page with Pre-Publish QA, and open the side-by-side Before vs. After preview before promoting live.
```

**CLI commands, flags, and sample output:**

```bash
# 1. Connect WordPress, Webflow, Shopify, or HubSpot CMS in read-only signal mode:
liftoff connect wordpress --target https://marketing.example.com
liftoff connect webflow --target https://api.webflow.com
liftoff connect shopify --target https://acme-store.myshopify.com
liftoff connect hubspot-cms --target https://api.hubapi.com

# 2. Capture live baseline, run Pre-Publish QA, and stage an isolated draft preview:
liftoff staging stage \
  --provider wordpress \
  --url https://marketing.example.com/wp-json/wp/v2/pages/42 \
  --auth-env WORDPRESS_AUTH_TOKEN \
  --title "Enterprise Pricing" \
  --content "<h1>Enterprise Pricing</h1><p>Flat predictable seats with 24/7 cloud execution.</p>"

# 3. List staged twins, inspect Before vs. After diff, promote to production, or revert in 1 command:
liftoff staging list
liftoff staging preview act-stg-123
liftoff staging promote act-stg-123
liftoff staging undo act-stg-123
```

```text
[OK] Staged Draft Twin (actionId=act-stg-123, provider=wordpress):
  Pre-Publish QA: PASS (0 critical, 0 warnings; live baseline saved for 1-click Undo)
  Visual Preview: GET /actions/act-stg-123/preview
  Promote Live:   liftoff staging promote act-stg-123
```

Pair Staging Twins with the **3-Stage Trust Graduation Dial** (`liftoff trust set shadow|approval|autopilot`) and **Client-Safe Scoped Share Links** (`liftoff share-link create --client acme --ttl 7`, served at `GET /share/:token`) to graduate new workflows safely from silent shadow runs to human-approved drafts.

## Universal connector reference

| Connector | Auth (OAuth first, token fallback) | Execution behavior |
|---|---|---|
| `web-diff` | None (`0` API keys required) | Strips HTML/scripts, hashes readable text with SHA-256 in SQLite state, and emits `+ added` / `- removed` diffs only when text changes (`assertSafeExternalUrl` SSRF-guarded). |
| `watched-folder` / `gdrive-folder` | None for local folders; `GOOGLE_DRIVE_ACCESS_TOKEN` (from `liftoff vault`) for Google Drive REST v3 | Polls dropped `.txt`, `.md`, `.csv`, `.tsv`, `.json`, and `.eml` files (plus Google Docs/Sheets/Slides plain-text/CSV export), skips symlinks and unchanged SHA-256 / `modifiedTime` watermarks (`watched_folder_cursors:<id>`), and scrubs secrets immediately on ingest. |
| `wordpress` / `webflow` / `shopify` / `hubspot-cms` / `ghost` / `contentful` / `strapi` | `WORDPRESS_AUTH_TOKEN`, `WEBFLOW_API_TOKEN`, `SHOPIFY_ACCESS_TOKEN`, `HUBSPOT_ACCESS_TOKEN` (resolved via `liftoff vault`) | Read-only page/collection polling plus Draft-First Staging Twins (`liftoff staging`), Pre-Publish QA, `GET /actions/:id/preview` visual diffs, and 1-click baseline rollback. |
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
| `github` / `linear` / `hubspot` | Browser OAuth (`liftoff auth ...`) or developer token | Polls GitHub issues/PRs, Linear GraphQL issues, or HubSpot v3 `tickets`, `deals`, and `contacts`. |
| `jira` / `zendesk` / `servicenow` / `clickup` | Scoped API token in `liftoff vault` | Queries Jira JQL, active Zendesk tickets (`status<solved`), ServiceNow `incident` tables, or ClickUp `listIds`. |
| `slack-webhook` / `teams-webhook` / `webhook` | Browser OAuth incoming webhook or vault URL | Dispatches post-run summaries when action is required. |

## Local MCP connector sync (`sync-local`)

Running `liftoff connect sync-local` (or clicking **Import Claude & Codex MCPs** in `/setup`) copies portable MCP servers (`npx`, `uvx`, HTTP/SSE) from your local AI clients into `agent/workspace/.mcp.json`, replaces inline tokens with `${ENV_VAR}` references, and writes secret values into gitignored `.secrets.env` (`0600`).

## Replicate & auto-sync a Claude Artifact from a URL (zero GitHub repo)

Sharing a Claude Artifact in chat forks disconnected copies whenever teammates edit it, and its `window.storage` state never reaches scheduled background runs. Turn any `.html` or React `.jsx`/`.tsx` Artifact, GitHub Gist, or web prototype into one shared cloud app from any runtime. Passing `--auto-sync` saves `agent/artifact-sync.json` so scheduled runs check the upstream URL's SHA-256 hash and hot-update `agent/artifact/` plus rollback history whenever the Artifact changes, with zero GitHub repository required:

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

## Two-way Reply-to-Approve, Natural-Language Intents & Forwarded Intake (`POST /api/webhooks/reply`)

Teammates do not have to open a browser dashboard to act on a morning digest. Point a Slack Slash Command / Events subscription, Microsoft Teams Outgoing Webhook, or inbound email parser (Postmark, SendGrid, Mailgun) at `POST /api/webhooks/reply` signed with `REPLY_WEBHOOK_SECRET`:

- **Approve, dismiss, or undo staged actions:** `"Approve act-104"`, `"Dismiss act-104"`, or `"Undo act-104"`
- **Claim, assign, or resolve items:** `"Assign sig-201 to @maya"` or `"Resolve sig-201"`
- **Natural-language schedule & status controls:** `"Run now"` / `"Trigger a check"`, `"Pause schedule"` / `"Hold runs"`, `"Resume schedule"`, or `"Status?"` / `"How are things looking?"` (returns active Trust Dial stage, pending approvals count, and latest run health)
- **Forwarded email & brief intake:** Forward any client email (`"Fwd: Q4 launch brief..."`) or prefix a chat note with `[intake]` to queue sanitized, secret-scrubbed briefs into `forwarded_intake_queue_v1` for the next run
- **Teach new Playbook rules:** `"Learn: Always ignore automated staging alerts"`

**Plain-English Chat Prompt:**

```text
Simulate replying "Status?" and "[intake] Q1 Acme expansion brief: launch UK paid search under $400/day cap" through LiftOff's two-way reply router.
```

**CLI commands and sample output:**

```bash
liftoff reply "Status?"
liftoff reply "[intake] Q1 Acme expansion brief: launch UK paid search under $400/day cap"
```

```text
[Reply] Trust Dial: approval | Pending actions: 2 | Latest run: completed (0 errors).
[Reply] Queued sanitized brief into forwarded_intake_queue_v1 (0 secrets detected).
```
