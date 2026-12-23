<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://tntengineering.github.io/liftoff/assets/banner-dark.svg" />
    <img src="https://tntengineering.github.io/liftoff/assets/banner.svg" alt="LiftOff scheduled AI agents" width="1200" height="420" fetchpriority="high" />
  </picture>
</p>

<h1 align="center">LiftOff <code>v0.9-beta</code></h1>

<p align="center">
  <strong>Public beta · MIT License · <a href="SECURITY.md">Security Policy</a> · <a href="CHANGELOG.md">Changelog</a> · <a href="https://tntgrowth.com/book-a-call">Get setup help</a></strong>
</p>

<p align="center">
  <strong>Which campaigns hit their limit? Which calls need a reply? Did a form disappear?</strong><br/>
  LiftOff checks your data on a computer you control. You can review the findings locally or set up an AI agent for your team.
</p>

## Try a check

[Try a check in your browser](https://tntengineering.github.io/liftoff/#recipes-section) without installing anything. Enter a spend amount and budget, or a short call note without personal details. These two checks run in the page. LiftOff does not save or send your entries. You can also explore sample results.

| Task | Use your own data in Setup Studio |
|---|---|
| Review ad spend | Paste campaign, spend and budget columns or connect a Google Sheet. For one Meta Ads campaign, compare today's spend with a daily limit you choose. |
| Find leads to call back | Paste a lead reference and short notes, connect a Google Sheet or check up to 100 recent inbound HubSpot calls for missed calls and voicemail. |
| Check a landing page | Enter a public HTTPS address. Compare form counts and tracking markers in the HTML. Test actual submissions and conversions separately. |

Ask Claude Code or Codex on your computer to “Open LiftOff Setup Studio in a new folder and show me an example before saving anything.” Or use Node 22.13 or later to run `npx @tntgrowth/liftoff setup` in a new folder. From this checkout, run `npm run setup`.

Choose a task and save a source to see the first result. For live sources, choose a frequency and select **Start local checks**. Keep the computer awake and Setup Studio running. Pasted rows stay the same until you replace them. Local checks use rules and show results in Setup Studio. They do not call an AI model or send alerts.

[Connect a source and review your results](docs/GUIDED_SETUP.md) · [Set up an AI agent](#zero-github-quickstart) · [Compare hosting costs](#deploy-anywhere) · [Recover an interrupted notification](docs/GUIDED_SETUP.md#review-notification-delivery) · [Review an overnight code change](docs/GUIDED_SETUP.md#overnight-coding) · [Remove an agent or server](docs/FLEET_AND_COST.md#remove-an-agent-or-server)

<p align="center">
  <a href="https://tntengineering.github.io/liftoff/#deploy-section"><strong>1-Click Browser Deploy (Cloud Run, Cloudflare, AWS, Azure, Render, Railway, DO, Fly &amp; Codespaces)</strong></a> ·
  <a href="https://tntengineering.github.io/liftoff/claude-and-codex-plugins/"><strong>Install Claude &amp; Codex Plugin</strong></a> ·
  <a href="https://shell.cloud.google.com/cloudshell/editor?cloudshell_git_repo=https%3A%2F%2Fgithub.com%2Ftntengineering%2Fliftoff&amp;cloudshell_tutorial=CLOUD_SHELL_TUTORIAL.md&amp;cloudshell_workspace=."><strong>Open Free Cloud Shell</strong></a> ·
  <a href="https://tntengineering.github.io/liftoff/claude-web-and-team-brain/"><strong>Connect claude.ai, ChatGPT, Grok &amp; Meta Muse (/mcp &amp; /openapi.json)</strong></a>
</p>

<p align="center">
  <a href="https://tntengineering.github.io/liftoff/">Website</a> ·
  <a href="#why-liftoff">Why LiftOff</a> ·
  <a href="#multiplayer">Team Multiplayer</a> ·
  <a href="#local-mcp-brain">Local AI MCP</a> ·
  <a href="#computer-use-agents">Computer Use</a> ·
  <a href="#shareable-blueprints">Blueprints &amp; Safeguards</a> ·
  <a href="#zero-github-quickstart">Quickstart</a> ·
  <a href="#zero-code-connectors">Connectors</a> ·
  <a href="#claude-artifacts">Replicate Artifact</a> ·
  <a href="#deploy-anywhere">Deploy Anywhere</a> ·
  <a href="#multi-account-failover">Multi-Account Failover</a> ·
  <a href="#fleet-and-cost">Fleet &amp; Cost</a> ·
  <a href="#multi-agent-teams">Multi-Agent Teams</a> ·
  <a href="#plain-english-commands">Commands</a> ·
  <a href="#roadmap">Roadmap</a>
</p>

---

### Core Capabilities

- [**Claude and Codex plugins**](https://tntengineering.github.io/liftoff/claude-and-codex-plugins/) let teammates choose connections and schedules with `liftoff recommend`. Review proposed changes with `liftoff staging`, hold client messages in `liftoff outbox` and set approval rules with `liftoff trust`.
- [**Shared AI tools**](https://tntengineering.github.io/liftoff/claude-web-and-team-brain/) connect a hosted workspace to compatible assistants using the authenticated `/mcp` endpoint or `/openapi.json`. Review hosting costs before enabling remote access.
- [**Two-Plane Hybrid Team Brain & Guided Git Migration (`liftoff brain migrate`)**](https://tntengineering.github.io/liftoff/claude-web-and-team-brain/): Scan any Markdown company-brain repository (`liftoff brain migrate ./my-brain [--apply]`) to keep slow-changing playbooks, policies, and skills in GitHub (`canon_chunks` FTS5) while moving high-churn `clients/`, `projects/`, and verdicts into shared SQLite/Postgres (`[CANON | LIVE | INFERENCE]` `atomic_facts` with per-client email ACLs) plus optional 2-model consensus verification before high-stakes writes.
- [**Zero-GitHub Onboarding & Starter Recipes**](#zero-github-quickstart): Prompt **Claude Desktop**, **Codex**, **Claude Code**, or **Gemini** directly in chat, pick from 11 ready-made **Starter Recipes** (marketing, revenue, support, engineering, and no-API web portals) with a safe read-only **Practice Preview Card** (`liftoff recipes` / `liftoff preview`), push org-wide across your Claude Team, or open the optional local Setup Studio (`npm run setup`) with no coding or `git` required.
- [**Shareable `.liftoff.json` Blueprints & Rollback Safeguards**](#shareable-blueprints): Import or export secret-scrubbed, SHA-256-verified multi-agent desks (`liftoff blueprint`), prepare encrypted snapshots for a host move (`liftoff migrate-host`), renew logins via single-use 15m HMAC links (`liftoff auth-link`), undo actions in one Slack reply (`Undo act-204`), backtest rules across 7 days of SQLite history (`liftoff replay`), gate 15s event wakeups at `$0` prompt cost (`liftoff wakeup` & `liftoff quiet-hours`), and audit weekly ROI (`liftoff roi --days 7`).
- [**Computer-Use Browser Agents (`Xvfb + Chromium`)**](#computer-use-agents): Inspect legacy ad networks, call-tracking portals, and vendor billing dashboards that have no API inside an isolated read-only headless browser (`claude`, `gemini`, or `$0` local `qwen2.5-vl:3b`), while intercepting any spend or form click into `/actions` **Reply-to-Approve**.
- [**True Team Multiplayer & Two-Way Chat Replies**](#multiplayer): Invite **Editors** and read-only **Viewers** in the browser (`/team`), or reply `"Approve"`, `"Assign <id> to @name"`, or `"Learn: <rule>"` directly inside Slack, Microsoft Teams, or Email (`POST /api/webhooks/reply`) without opening a browser.
- [**Local AI SQLite Bridge (`liftoff mcp`)**](#local-mcp-brain): Local Claude Desktop, Claude Code, Codex, and Gemini sessions query your cloud agent's pre-analyzed SQLite database and team notes in milliseconds instead of re-polling external APIs.
- [**Model access**](#subscription-only-billing) supports Claude, ChatGPT Codex and Gemini sign-ins. You can also run a model on hardware you control. Plan limits and hosting costs apply.
- [**Multi-Account Bounce-Back, Usage Alerts & Mid-Task Resume**](#multi-account-failover): Chain 2, 3, or 4+ backup accounts across the same model (`codex:seat1 -> codex:seat2 -> codex:seat3`) or across models (`-> claude -> gemini -> ollama`) with rescued mid-task checkpoints, Slack/Teams alerts, and selectable **Automatic Cascade** or **Pause & Advise** policies.
- [**Universal Connectors, Browser OAuth & Local MCP Sync**](#zero-code-connectors): Connect any **MCP server**, **REST or GraphQL API**, **signed webhook**, **read-only Postgres/MySQL/SQLite database**, **public web URL** (`web-diff` zero-API watcher), or **Browser OAuth** workspace (**Slack**, **Microsoft Teams**, **Gmail**, **Outlook**, **GitHub**, **Linear**, **HubSpot**, **Jira**, **Zendesk**, **ServiceNow**), with API tokens available as a developer fallback.
- [**URL-First Artifact Replication**](#claude-artifacts): Paste a link to a `.html` or React `.jsx`/`.tsx` Artifact, Gist, or web prototype to host it behind Google Sign-In or Cloudflare Access with live SQLite state and saved snapshot history.
- [**Deploy Anywhere**](#deploy-anywhere): 1-command provisioning for **Google Cloud**, **AWS Lightsail (+ S3)**, **Microsoft Azure**, **DigitalOcean**, **Cloudflare (R2 + Containers)**, **Linode (Akamai)**, **Fly.io**, **Hetzner / any SSH Linux VPS**, or **Docker Compose**.
- [**Fleet costs**](#fleet-and-cost) shows estimated hosting costs and available memory. Check whether your existing server has room for another agent before adding capacity.
- [**Multi-Agent Teams (`Orchestrator -> Implementers -> QA`)**](#multi-agent-teams): Mix subscription and open-source models across isolated role sandboxes with an independent QA Reviewer and 1-pass targeted revisions.
- [**Cross-Run Memory & Override Learning**](#memory-and-self-improvement): Bounded SQLite memory with auto-compaction plus rule learning from human dashboard overrides (`propose` approval or `autonomous` mode).
- [**Crash-Safe Checkpoints & Any-Cloud Zero-`.env` Vault (`liftoff vault`)**](#crash-proof-recovery): Mid-run SQLite `step_cache` checkpoints resume where interrupted runs stopped, and `liftoff vault` replaces plaintext `.env` files with an AES-256-GCM + OS Keychain vault locally and `$0.00/mo` live `stdin`-only secret provisioning across all 12 supported clouds (**Cloudflare KMS `wrangler secret bulk`**, **AWS SSM `SecureString`**, **Google Secret Manager**, **Azure `systemd-creds` / Key Vault**, **DigitalOcean Droplets / App Platform `SECRET`**, **Linode**, **Hetzner**, **Oracle / SSH Linux `systemd-creds`**, **Fly Secrets**, **Docker `/run/secrets`**, **Render**, and **Railway**), while stripping all connector secrets from child AI CLI `process.env`.
- [**Optional Portable Team Dashboard**](#optional-team-dashboard): Host on Cloud Run (IAP), Cloudflare, DigitalOcean, Fly.io, Render, or your VPS, or set `UI_ENABLED=false` for a headless runner.

---

<a id="why-liftoff"></a>
## Why LiftOff Instead of Cloud Chat Sessions or Scheduled Prompts?

Cloud coding sessions (Codex Cloud, Claude Code on the web) and scheduled chat prompts run **one-off, single-user tasks in temporary containers**. Four operational limits show up as soon as you need a permanent workflow for a team:

1. **Persistent Memory (Built-in SQLite or Postgres/Turso) vs. Temporary Chat Sandboxes:** Cloud chat sessions spin up a temporary sandbox that disappears when a task ends. LiftOff wakes up on schedule while your laptop is closed, polls live APIs, skips unchanged items via SHA-256 caching, and saves searchable run history to **built-in SQLite (`agent.db`)** with no forced expiration, plus optional sync to **PostgreSQL (`Supabase`, `Neon`, `RDS`, `Cloud SQL`)**, **Turso (`libSQL`)**, or **MySQL** (`liftoff db-sync`).
2. **Decisions Today Change Tomorrow's Run:** Corrections buried in a chat thread disappear tomorrow. Updating the **Shared Playbook** or overriding an item in LiftOff writes directly to persistent memory and learned rules.
3. **No Single-Account Bottleneck:** Scheduled chat prompts live inside one employee's login. LiftOff serves one permanent URL where teammates view results, claim items, pause schedules, or rotate accounts in one click.
4. **Model choice**. Use an existing eligible subscription or run an open-weight model on a machine with enough memory.

| Capability | Chat Scheduled Tasks & Artifacts | Local Desktop Cron / Cowork | **LiftOff** |
|---|---|---|---|
| **Runs when your laptop is closed** | Inside a consumer chat sandbox | Stops when your laptop sleeps or drops Wi-Fi | A scheduled job can run on an always-on host. Costs depend on the host. |
| **Connects private APIs, SQL & MCPs** | Consumer connectors only; unsafe to paste tokens in prompts | `.env` files on one person's laptop | **Scripts, SQL pollers & MCPs** with keys mounted in RAM `tmpfs` |
| **Persistent memory & DB choice** | Artifact `window.storage` stays trapped in browser UI (wiped if unpublished) | Local files on one hard drive | **Persistent SQLite + Postgres/Turso/MySQL sync** + SHA-256 cache + `window.storage` bridge |
| **Learns from human corrections** | Forgets overrides in tomorrow's scheduled thread | Static prompts unless hand-edited | **Override learning** (`propose` 1-click approval or `autonomous` mode) |
| **Survives crashes & VM replacements** | N/A | Crashes or sleep kill the run | **Mid-run checkpoint resume** + encrypted OAuth backups in Secret Manager |
| **Shared team web app** | Single-player; edits fork disconnected copies | Localhost only | **Google Sign-In / Cloudflare Access UI** with filters, CSV export, and notes |
| **Model & account portability** | Locked to one login and one vendor | Manual setup per tool | **Claude, Codex, Gemini, Ollama, vLLM, OpenCode** + multi-account failover |
| **Anti-hallucination & secret gates** | Unchecked chat text | Up to you to build | **Strict JSON Schemas + 1-pass retry + outbound secret scanner** |

---

<a id="multiplayer"></a>
## True Team Multiplayer vs. Sharing Claude Artifacts

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://tntengineering.github.io/liftoff/assets/dashboard-preview-dark.svg" />
    <img src="https://tntengineering.github.io/liftoff/assets/dashboard-preview.svg" alt="LiftOff Shared Multiplayer Team Console (/team)" width="1200" height="460" />
  </picture>
</p>

When you share a **Claude Artifact** and a teammate clicks **"Remix / Edit"**, Claude forks a disconnected private copy into their personal chat. Within days, four people hold four links with different numbers.

LiftOff hosts **one live workspace** (`/team`, documented in [`docs/MULTIPLAYER.md`](docs/MULTIPLAYER.md)):

| Collaboration Need | Shared Claude Artifacts | **LiftOff Multiplayer (`/team`)** |
|---|---|---|
| **Teammate edits the view or rules** | Forks a private copy; edits never appear on the original link. | Updates **one shared app** for everyone, with **1-click Version History** to roll back. |
| **Human + Scheduled AI Loop** | Artifact `window.storage` forms never reach Claude Memory or Scheduled Tasks. | Submissions via `window.storage` or `saveNote` feed directly into tomorrow's scheduled AI run. |
| **Playbook & View Customization** | Re-prompt in one person's chat and re-share a new URL. | Any **Editor** updates the **Shared Playbook** or customizes the Kanban/Scorecard view in the browser. |
| **Sharing with Leadership or Clients** | Requires paid seats or exposes forkable prompts. | **Browser Invites (`Editor` vs. `Viewer`):** Grant read-only access with zero extra AI seats. |

---

<a id="local-mcp-brain"></a>
## Local AI MCP Bridge: Query Your Cloud Agent's SQLite Brain Instantly

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://tntengineering.github.io/liftoff/assets/shared-brain-banner-dark.svg" />
    <img src="https://tntengineering.github.io/liftoff/assets/shared-brain-banner.svg" alt="LiftOff Shared SQLite Brain: Analyze Once in the Cloud, Query Locally via MCP" width="1200" height="320" />
  </picture>
</p>

Without LiftOff, asking your local AI *"What is blocked today?"* forces it to re-query raw issue trackers, chat channels, and CRMs from scratch, burning context tokens and missing items teammates already resolved.

LiftOff registers a built-in zero-dependency stdio MCP server across **Claude Desktop**, **Claude Code**, **Codex**, and **Gemini CLI**:

1. **Cloud Runner Analyzes Once on Schedule:** Polls configured sources, scores changes against your Shared Playbook, merges teammate overrides, and publishes `agent.db`.
2. **Local AI Queries `agent.db` First:**
   - Ask *"What is urgent today, and did Alex resolve sig-101?"* to pull pre-computed SQLite state (`liftoff_get_briefing` / `liftoff_query_items`).
   - Ask *"Which queue had the most critical items over the past 6 months?"* to run read-only SQL (`liftoff_sql_query`) across your saved run history.
   - Say *"Mark sig-101 handled, rollback PR merged"* to write back via `liftoff_save_update` so the whole team sees it.

---

<a id="use-cases"></a>
## Example Workflows Across Teams

- **Engineering, PR & Incident Triage:** Checks open GitHub PRs, Jira/Linear issues, and error feeds each morning, distinguishes blocked work from routine updates, and posts to a shared triage queue.
- **Customer Support & SLA Watchdog:** Polls Zendesk, ServiceNow, Gmail, Outlook, or Slack channels every 15 minutes and alerts Microsoft Teams or Slack before SLAs breach.
- **Call Tracking, Attribution & GTM Enrichment:** Receives signed webhooks from **Clay** or polls call-tracking and CRM APIs on an hourly schedule, deduplicating records in SQLite without re-writing boilerplate scripts in chat.
- **Sales, RevOps & Renewal Health:** Combines HubSpot pipeline changes and read-only Postgres warehouse metrics with rep context notes for leadership review.
- **Migrate a Local Agent Folder:** Move an existing `AGENTS.md`, `CLAUDE.md`, `.mcp.json`, and script folder off your laptop so it runs unattended 24/7.

---

<a id="zero-code-connectors"></a>
## Zero-Code Connectors, Warehouses, Read-Only SQL & Local MCP Sync

Adding data sources, cloud warehouses, signed webhooks, or MCP tools requires zero code edits, and existing MCP servers in local Claude, Codex, Gemini, or Cursor import in one click ([`docs/CONNECTORS_AND_ARTIFACTS.md`](docs/CONNECTORS_AND_ARTIFACTS.md)):

| Integration Mode | Built-In Providers | How It Works |
|---|---|---|
| **Browser OAuth 2.0 + PKCE (`liftoff auth`)** | **Slack**, **Microsoft Teams**, **Gmail**, **Outlook (M365)**, **HubSpot**, **Linear**, **GitHub** | Opens official browser sign-in, stores refresh tokens in `0600` `.secrets.env` (auto-refreshed before runs), and offers `--token` / webhook URLs as a developer fallback. |
| **Local MCP Sync (`sync-local`)** | Any MCP server in **Claude Desktop**, **Claude Code**, **Codex**, **Gemini CLI**, or **Cursor** | Copies local MCPs into `agent/workspace/.mcp.json`, scrubs inline tokens into `${ENV_VAR}` + gitignored `.secrets.env`, and skips circular self-links. |
| **Inbound APIs & Web Watcher (`sources`)** | **Any REST/GraphQL JSON URL**, **Web Page Watcher (`web-diff`)**, **Gmail**, **Outlook**, **Zendesk**, **ServiceNow**, **GitHub**, **Jira**, **Linear**, **Slack**, **ClickUp**, **HubSpot** | Polled incrementally with SQLite cursors, scrubbed for secrets, and cached by canonical SHA-256. |
| **Read-Only Warehouses, OLAP & dbt (`sql-poll` / `dbt`)** | **Google BigQuery** (`maximumBytesBilled` scan-cost cap), **Snowflake** (`SQL v2`), **Databricks** (`Unity Catalog` + `byte_limit`), **ClickHouse** (`readonly=1` + `max_bytes_to_read`), **dbt** (Semantic Layer + upstream freshness circuit-breaker), **PostHog** (`HogQL`), **PostgreSQL**, **MySQL**, **SQLite** | Enforces a single-statement read-only `SELECT` / `WITH` guard, incremental `@cursor` / `{{cursor}}` watermarks in SQLite, **1 GiB scan-cost guardrails** across BigQuery/Databricks/ClickHouse, and dbt freshness checks so broken overnight pipelines never trigger false-alarm spend alerts. |
| **Signed Webhooks & Replies (`/api/webhooks/*`)** | **Any HMAC-SHA256 source**, **GitHub**, **Slack Events** (`v0=`), **Teams** (`HMAC`), **Stripe** (`t=,v1=`), **Zapier / n8n / Make** | Verifies cryptographic signatures (`timingSafeEqual` + replay window), stores scrubbed payloads, and handles two-way replies at `/api/webhooks/reply`. |
| **Outbound Digests (`notifications`)** | **Microsoft Teams**, **Slack**, **Generic Webhook** (Zapier, Make, n8n, PagerDuty) | Dispatches action-required summaries when scheduled or on-demand runs finish. |
| **Workspace MCP Presets (`--mcp`)** | **BigQuery**, **Snowflake**, **Databricks**, **ClickHouse**, **dbt**, **PostHog**, **PostgreSQL**, **GitHub**, **Slack**, **Linear**, **Notion**, **Google Drive**, **Stripe**, **HubSpot**, **ClickUp**, or any custom MCP | Pre-wires `agent/workspace/.mcp.json` with credentials loaded into RAM `tmpfs` via `liftoff vault`. |

> **`@Claude` in Slack vs. LiftOff:** Tagging `@Claude` in Slack answers one reactive question inside a thread. LiftOff runs **unattended on a schedule or webhook**, joins signals across your APIs, MCPs, SQL databases, email, and issue trackers into **persistent SQLite or Postgres memory**, follows your **Shared Playbook**, and updates a permanent team workspace.

<details>
<summary><strong>Multi-runtime CLI reference (Node, Python, Go, Rust)</strong></summary>

```bash
# Any installed liftoff runtime (Node / npx, Python / uvx, Go, or Rust):
liftoff auth slack
liftoff auth gmail
liftoff connect sync-local
liftoff connect web-diff --target "https://competitor.com/pricing"
liftoff connect http-json --target "https://api.yourcompany.com/v1/events"
liftoff connect inbound-webhook --target "events"
liftoff connect bigquery --project my-gcp-proj --cursor updated_at --max-bytes 1073741824 --target "SELECT id, title, summary, updated_at FROM \`my-gcp-proj.growth.daily_campaigns\` WHERE updated_at > @cursor LIMIT 25"
liftoff connect snowflake --warehouse COMPUTE_WH --cursor UPDATED_AT --target "SELECT ID, TITLE, SUMMARY, UPDATED_AT FROM ANALYTICS.PUBLIC.SIGNALS WHERE UPDATED_AT > '{{cursor}}' LIMIT 25"
liftoff connect sql-postgres --target "SELECT id, title, summary FROM accounts WHERE arr > 50000"
liftoff connect jira --target "project = ENG AND statusCategory != Done"
liftoff connect teams-digest
```
</details>

---

<a id="claude-artifacts"></a>
## Replicate & Auto-Sync Any Claude Artifact From a URL (Zero GitHub Repo)

Turn an existing **Claude Artifact**, GitHub Gist, or web prototype into an authenticated 24/7 cloud app without rewriting it in Next.js or maintaining a GitHub repository:

1. **Start From the URL & Enable 1-Click Auto-Sync:**
   - **In chat:** *"Replicate this Artifact URL into a cloud agent with auto-sync enabled: `https://...`"* (or `/connect`).
   - **In Setup Studio (`npm run setup`):** Paste the link into **Artifact, GitHub Gist, or prototype URL**, keep **Auto-sync upstream URL on scheduled runs** checked, and click **Replicate URL**.
   - **In CLI:** `liftoff import-artifact https://gist.github.com/org/board.jsx --auto-sync` (and `liftoff sync-artifact` on demand).
   - **Sign-in gates handled cleanly:** Public preview URLs and Gists import directly. If a URL sits behind private login or bot verification, LiftOff reports the gate and accepts pasted source code instead.
2. **Hot-Reloads UI + Synthesizes Backend Rules Automatically:**
   - **Zero-GitHub SHA-256 Auto-Sync (`agent/artifact-sync.json`):** On every scheduled run, LiftOff checks the upstream URL's SHA-256 hash; if unchanged, it skips at `$0` overhead, and when updated, it hot-reloads `agent/artifact/` and records a new rollback snapshot in `SharedArtifactState`.
   - **Hosted UI (`agent/artifact/`):** Serves `.html` or React `.jsx`/`.tsx` at `/`, injects SQLite snapshots into `window.__LIFTOFF_DATA__`, adds a historical run selector + **"Run Now"** bar, and bridges `window.storage` into persistent cloud storage.
   - **Synthesized Rules & Connectors:** Generates matching evaluation criteria in `agent/RUBRIC.md` and pre-wires detected connectors (including BigQuery, Snowflake, Databricks, ClickHouse, dbt, PostHog, ClickUp, Slack, Postgres, and HubSpot) in `agent/connectors.json`.

---

<a id="computer-use-agents"></a>
## Computer-Use Browser Agents for Portals With No API

When a legacy ad network, call-tracking dashboard, or vendor billing portal has no API or webhook export, LiftOff runs a read-only headless browser (`Xvfb` + Chromium + Playwright) inside your cloud VM ([hosted guide](https://tntengineering.github.io/liftoff/computer-use/)).

1. **Ask in Claude Desktop, Codex, Claude Code, or Gemini:**
   - *"Start from the Portal & No-API Browser Agent recipe and show me a read-only preview."*
   - *"Open https://portal.vendor.example/billing every weekday at 7am, extract open invoice balances into SQLite, and ask me in Slack before clicking any form or spend button."*
2. **Or Run From Any Terminal Runtime (`npx`, `Python`, `Go`, `Rust`):**
   ```bash
   # Apply the built-in no-API portal starter recipe + dry-run preview:
   npx --yes @tntgrowth/liftoff recipes apply portal-browser-ops
   npx --yes @tntgrowth/liftoff preview

   # Check sandbox readiness and run a read-only portal pass (claude | gemini | qwen2.5-vl:3b):
   liftoff computer-use check
   liftoff computer-use run --url "https://portal.vendor.example/billing" --vision qwen2.5-vl:3b --max-steps 6
   ```
3. **Read-Only By Default + Reply-to-Approve Gate:**
   - Read-only steps (`navigate`, `screenshot`, `extract_text`, `scroll`, `wait`, `hover`) execute automatically and cache extracted rows in `agent.db`.
   - Any spend, credential, or form mutation (`submit_form`, `fill`, `Enter`, or clicks on *Purchase / Upgrade / Pay / Delete / Save / Submit*) is intercepted before touching the portal and staged in `/actions` so teammates can reply `"Approve <id>"` in Slack, Microsoft Teams, or `/team`.
   - Control-plane secrets are stripped from the Chromium child environment, `assertSafeExternalUrl()` blocks cloud metadata (`169.254.169.254`) and private LANs, and VM RAM headroom is verified before pulling local vision weights (`qwen2.5-vl:3b`).

---

<a id="shareable-blueprints"></a>
## Shareable Multi-Agent Blueprints & Ongoing Safeguards

Package a team workspace into a `.liftoff.json` file and import it on another host. Check capacity before sharing a server. The [operations guide](https://tntengineering.github.io/liftoff/blueprints-and-day2-ops/) covers rollbacks, rule testing and login renewals.

### 1. Import or Export `.liftoff.json` Multi-Agent Blueprints
Blueprints include connector presets and an integrity check (`integritySha256`). Review the imported settings in `agent/blueprint.manifest.json` and connect the accounts that the team will use.

| Hosted blueprint (`.liftoff.json`) | Agents sharing a host | Terminal install (npx, uvx, Go or Rust) |
|---|---|---|
| [**Paid Media & ROAS Command Desk**](https://tntengineering.github.io/liftoff/blueprints/paid-media-command-desk.liftoff.json) | `ad-spend-guard`, `creative-search-audit`, `landing-page-qa` | `npx --yes @tntgrowth/liftoff blueprint import https://tntengineering.github.io/liftoff/blueprints/paid-media-command-desk.liftoff.json` |
| [**Inbound Call & Speed-to-Lead Desk**](https://tntengineering.github.io/liftoff/blueprints/inbound-call-and-revops-desk.liftoff.json) | `call-lead-scorer`, `lead-router` (15s webhook wakeups) | `npx --yes @tntgrowth/liftoff blueprint import https://tntengineering.github.io/liftoff/blueprints/inbound-call-and-revops-desk.liftoff.json` |
| [**Customer Retention & VIP Inbox Desk**](https://tntengineering.github.io/liftoff/blueprints/retention-and-vip-ops-desk.liftoff.json) | `revenue-health`, `inbox-vip`, `sla-watchdog` (quiet hours) | `npx --yes @tntgrowth/liftoff blueprint import https://tntengineering.github.io/liftoff/blueprints/retention-and-vip-ops-desk.liftoff.json` |
| [**No-API Portal & Billing FinOps Desk**](https://tntengineering.github.io/liftoff/blueprints/no-api-portal-and-finops-desk.liftoff.json) | `portal-browser-ops`, `web-competitor` (`Xvfb` + Undo) | `npx --yes @tntgrowth/liftoff blueprint import https://tntengineering.github.io/liftoff/blueprints/no-api-portal-and-finops-desk.liftoff.json` |
| [**Engineering PR, Incident & Security Desk**](https://tntengineering.github.io/liftoff/blueprints/engineering-release-and-security-desk.liftoff.json) | `pr-incident-triage`, `cross-cli-teamwork-qa`, `nightly-security-audit` | `npx --yes @tntgrowth/liftoff blueprint import https://tntengineering.github.io/liftoff/blueprints/engineering-release-and-security-desk.liftoff.json` |

### 2. Six Built-In Safeguards: Pause, Replay, Undo & Reconnect

| Safeguard & Control | Chat prompt (Claude, Codex, or Gemini) | Node CLI |
|---|---|---|
| **Shareable blueprints** | *"Export my current desk to my-desk.liftoff.json."* | `liftoff blueprint list` / `liftoff blueprint export --out my-desk.liftoff.json` |
| **Host migration** | *"Review the cost and requirements of moving this agent to Google Cloud."* | `liftoff deploy -c gcp --dry-run` estimates hosting. Review the migration plan separately before moving data. |
| **Tap-to-Reauthenticate Links (`auth-link`)** | *"Send a 15-minute tap-to-reauthenticate link to Slack so I can renew my Claude or Slack login from my browser."* | `liftoff auth-link claude` (single-use 15m `HMAC-SHA256` -> `/run` RAM `tmpfs`) |
| **1-Reply Action Undo & `+4h` Verify** | *"Undo act-204"* (directly in Slack, Microsoft Teams, or Email) | `liftoff reply "Undo act-204"` / `liftoff undo act-204` / `liftoff verify-actions --now` |
| **Playbook 7-Day Replay & Conflict Guard** | *"Replay 'Ignore weekend brand CPA variance under $40' on the past 7 days before promoting it live."* | `liftoff replay --rule "Ignore weekend brand CPA variance under $40" --days 7` |
| **`$0` Event Wakeups, Quiet Hours & ROI** | *"Wake within 15s on urgent webhooks, hold routine pings from 10pm to 6am, and show my 7-day ROI ledger."* | `liftoff wakeup configure --debounce 15` / `liftoff quiet-hours set 22-6` / `liftoff roi --days 7` |

---

<a id="multi-agent-teams"></a>
## Multi-Agent Teams (`AGENT_MODE=team`) vs. Desktop Chat Threads

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://tntengineering.github.io/liftoff/assets/multi-agent-banner-dark.svg" />
    <img src="https://tntengineering.github.io/liftoff/assets/multi-agent-banner.svg" alt="LiftOff Multi-Agent Team Topology: Orchestrator, Specialists, and Independent QA Reviewer" width="1200" height="320" />
  </picture>
</p>

Parallel threads in Codex Desktop or Claude Desktop require you at the keyboard. LiftOff's `Orchestrator -> Implementers -> QA Reviewer` topology ([`docs/MULTI_AGENT_TEAMS.md`](docs/MULTI_AGENT_TEAMS.md)) runs unattended:

| Dimension | Desktop App Sessions | **LiftOff Cloud Multi-Agent (`AGENT_MODE=team`)** |
|---|---|---|
| **Handoffs** | Driven manually while your laptop stays awake. | **Unattended 24/7:** Orchestrator plans tasks, invokes specialists, runs QA, and publishes on schedule. |
| **Cross-model review** | Locked to one vendor per desktop app. | **Mix subscriptions and open weights (`agent/team.json`):** e.g. Ollama researches, Codex implements, Claude reviews. |
| **Role sandboxes** | Shared session permissions. | Orchestrator and QA Reviewer run `read-only`; each Implementer task runs in an isolated directory gated by secret scan. |
| **Crash recovery** | Sleep or mid-run failure loses orchestration state. | Completed specialist tasks stay cached in SQLite; rejected drafts run a 1-pass targeted revision. |
| **Team audit trail** | Stored on one person's machine. | Every item (`/items/:id`) records the Orchestrator plan, specialist output, and QA verdict. |

---

<a id="zero-github-quickstart"></a>
## Quickstart (No GitHub Account Required)

### 1. Install as a Claude or OpenAI Codex Plugin (Recommended, 30 Seconds)
Install LiftOff directly inside **Claude Code**, **Claude Desktop**, or **OpenAI Codex** ([full plugin guide](https://tntengineering.github.io/liftoff/claude-and-codex-plugins/)):

```bash
# Inside Claude Code (interactive chat):
/plugin marketplace add tntengineering/liftoff
/plugin install cloud-agent@liftoff

# OpenAI Codex, Claude Desktop, Gemini CLI & all local AI harnesses (1 command):
npx --yes @tntgrowth/liftoff@latest plugin install

# Optional: enroll real-time PreToolUse safety & Draft-First CMS/Sheet staging hooks:
npx --yes @tntgrowth/liftoff@latest guard enroll --role marketer --user you@company.com
```

### 2. Get a Recommended Setup (`liftoff recommend`)
Not sure which connectors, VM tier, or guardrails to combine? Describe your goal in Claude/Codex or from the CLI. LiftOff combines the connectors, schedule, and guardrails for you and gives you a **1-click request link** if a tool does not have a built-in preset yet:

```bash
# Recommend connectors, multi-day schedules, Shadow Mode & Formula-Lock for a workflow:
npx --yes @tntgrowth/liftoff@latest recommend "Every Tue and Thu at 12:15 AM ET, pull Fathom calls, ClickUp tasks, Slack threads, and Finance Sheets, score churn with Claude, and post nothing at first so we can compare runs side by side."

# Flag a missing SaaS/API connector to the LiftOff team (+ get an immediate http-json/webhook bridge):
npx --yes @tntgrowth/liftoff@latest request-connector Fathom --use-case "Client retention call transcripts"
```

### 3. Paste Into Any AI Chat or Bootstrap via CLI
Every setup and management action also works directly in chat. Paste into **Claude Desktop**, **Codex**, **Claude Code**, or **Gemini CLI**:
> *"Install LiftOff (`github.com/tntengineering/liftoff`) and create a 24/7 cloud agent for me."*

Or install from your terminal using **Node (`npx`)**, **Python (`uvx` / `pip`)**, **Go (`go install`)**, **Rust (`cargo install`)**, or **`curl`** (zero third-party runtime dependencies across all four runtimes):
```bash
# Node.js (>= 22.13, built-in node:sqlite)
npx --yes @tntgrowth/liftoff bootstrap "My Cloud Agent"

# Python (>= 3.10, built-in sqlite3)
uvx --from git+https://github.com/tntengineering/liftoff liftoff bootstrap "My Cloud Agent"

# Go (>= 1.22, ~4 MB static binary + low-RAM VM trigger daemon)
go install github.com/tntengineering/liftoff/cmd/liftoff@latest && liftoff bootstrap "My Cloud Agent"

# Rust (zero external crates, native std binary)
cargo install --git https://github.com/tntengineering/liftoff && liftoff bootstrap "My Cloud Agent"

# Universal shell installer (auto-detects Node, Python, Go, or Rust)
curl -fsSL https://tntengineering.github.io/liftoff/install.sh | bash -s -- "My Cloud Agent"
```

### 4. Roll Out Across an Organization (Claude Team / Enterprise or MDM)
- **Claude Code Marketplace:** `/plugin marketplace add tntengineering/liftoff` then `/plugin install cloud-agent@liftoff`
- **Share Your Cloud `/mcp` Desk With Teammates:** `npx --yes @tntgrowth/liftoff@latest plugin export --url https://<your-cloud-desk>`
- **Claude Org Admin (`claude.ai`):** Upload `cloud-agent-skill.zip` under **Organization settings -> Plugins & skills**.
- **MDM Fleet Rollout:** Deploy [`deploy/admin/claude-managed-settings.json`](deploy/admin/claude-managed-settings.json) or [`deploy/admin/mdm-install-fleet.sh`](deploy/admin/mdm-install-fleet.sh) ([`docs/ZERO_GITHUB_ROLLOUT.md`](docs/ZERO_GITHUB_ROLLOUT.md)).

### 5. Optional Local Setup Studio (`http://127.0.0.1:8080/setup`)
Prefer configuring settings visually in Safari or Chrome? The local Setup Studio is **100% optional** (every control below maps 1:1 to prompting Claude Desktop or Codex directly):
```bash
cd ~/CloudAgents/my-cloud-agent && npm run setup
```
Opens **`http://127.0.0.1:8080/setup`** (with Light and Dark themes) for readiness checks, Artifact URL replication, local Claude/Codex connector sync, schedule configuration, multi-account bounce-back, and local practice runs:

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://tntengineering.github.io/liftoff/assets/setup-wizard-preview-dark.svg" />
    <img src="https://tntengineering.github.io/liftoff/assets/setup-wizard-preview.svg" alt="LiftOff Optional Local Setup Studio Console at http://127.0.0.1:8080/setup" width="1200" height="560" />
  </picture>
</p>

---

<a id="deploy-anywhere"></a>
## Estimate hosting costs before deployment

Use the local preview first. The commands below check deployment plans. The CLI may block a paid plan and display its estimate. Check your provider's region, account credits, network, storage and usage rates. AI subscriptions and model usage are separate. `--strict-free` blocks paid or unverified plans. Only use `--allow-paid` after reviewing the charges. Provider launch links use their own billing process.

| Host | What to check | Terminal preview |
|---|---|---|
| Google Cloud | Eligible compute credits can exclude [external IPv4](https://cloud.google.com/vpc/network-pricing#ipaddress). At $0.005/hour, 730 hours cost $3.65 before credits. | `liftoff deploy -c gcp --dry-run` |
| Cloudflare | [Containers require Workers Paid](https://developers.cloudflare.com/containers/platform/pricing/) at $5/month plus possible usage charges. Storage alone does not run an agent. | `liftoff deploy -c cloudflare --dry-run` |
| AWS Lightsail | Check the [bundle and IP address type](https://aws.amazon.com/lightsail/pricing/). | `liftoff deploy -c aws --dry-run` |
| Azure | Verify regional pricing and any remaining credits. | `liftoff deploy -c azure --dry-run` |
| DigitalOcean | Review Droplet size and storage. | `liftoff deploy -c digitalocean --dry-run` |
| Linode | Check the plan and region. | `liftoff deploy -c linode --dry-run` |
| Hetzner | Include enough memory for the chosen model. | `liftoff deploy -c hetzner --model gemma3:4b --dry-run` |
| Fly.io | Check machine size and storage. | `liftoff deploy -c fly --dry-run` |
| SSH Linux VPS | Check the existing hosting bill. | `liftoff deploy -c ssh --target user@YOUR_SERVER_IP --dry-run` |
| Docker | Check existing host capacity and costs. | `liftoff deploy -c docker --dry-run` |

[Set up Run now and prepare files before each run](docs/RUNNER_HOST.md) if your agent needs data from a private cloud service.

### Standalone Always-On Open-Source Model VMs (Any Model, Zero Initial Sources, Zero Alerts)

Spin up an always-on VM running **any open-source model** (any Ollama tag or `hf.co/<org>/<repo>` GGUF model such as `mistral:7b`, `phi4:14b`, `devstral:24b`, `codestral:22b`, `glm4:9b`, `qwen2.5-coder:7b`, `deepseek-r1:7b`, `hermes3:8b`, `gemma3:4b`, or `qwen3:0.6b`) or a flat-rate coding CLI with no initial data sources, no recurring schedule, and no alerts, then attach GitHub PR code reviews or MCP servers whenever you are ready:

```bash
# Option A: Run ANY open-source Ollama or HuggingFace GGUF model inside a right-sized cloud VM
npx --yes @tntgrowth/liftoff set-agent <any-ollama-or-gguf-tag> --always-on --no-sources --no-alerts
npx --yes @tntgrowth/liftoff deploy -c gcp --model <any-ollama-or-gguf-tag> --allow-paid --always-on --no-sources --no-alerts

# Review estimated hosting and available memory for each model.
npx --yes @tntgrowth/liftoff deploy -c gcp --model qwen3:0.6b --always-on --no-sources --no-alerts
npx --yes @tntgrowth/liftoff deploy -c gcp --model glm4:9b --allow-paid --always-on --no-sources --no-alerts
npx --yes @tntgrowth/liftoff deploy -c gcp --model hf.co/unsloth/Qwen3-Coder-14B-GGUF:Q4_K_M --allow-paid --always-on --no-sources --no-alerts

# Option B: Pair ANY Agent Harness ("hands": opencode, hermes, claude, qwen, pi) + Open-Weight Model ("brain") + VM Toolpacks (--tools)
# Example: Self-hosted GitHub PR code reviewer on GCP (OpenCode + Qwen 2.5 Coder 7B + gh & ripgrep):
npx --yes @tntgrowth/liftoff deploy -c gcp \
  --harness opencode \
  --model qwen2.5-coder:7b \
  --tools github,devtools \
  --always-on --no-sources --no-alerts --allow-paid

# Inspect all composable VM workstation toolpacks (github, gitlab, devtools, python, database, kubernetes, browser):
npx --yes @tntgrowth/liftoff toolpacks

# Option C: Subscription CLI on a 1 GB e2-micro VM. Check network and usage charges.
npx --yes @tntgrowth/liftoff deploy -c gcp --cli glm --always-on --no-sources --no-alerts

# Later, attach GitHub PR code reviews or webhooks without reprovisioning the VM:
npx --yes @tntgrowth/liftoff connect github --target owner/repo
```

---

<a id="multi-account-failover"></a>
## Multi-Account Bounce-Back, Usage Alerts & Mid-Task Continuation

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://tntengineering.github.io/liftoff/assets/fleet-and-failover-preview-dark.svg" />
    <img src="https://tntengineering.github.io/liftoff/assets/fleet-and-failover-preview.svg" alt="LiftOff Agents, Cost, and Multi-Account Failover Console (/agents)" width="1200" height="540" />
  </picture>
</p>

When an unattended agent hits a 5-hour or weekly usage cap mid-run, LiftOff saves in-flight progress outside the CLI's proprietary chat session so work continues on another seat of the **same model** or **another model entirely** ([`docs/SUBSCRIPTIONS_AND_SWITCHING.md`](docs/SUBSCRIPTIONS_AND_SWITCHING.md)).

### 1. Configure in Chat (Claude Desktop, Codex, Claude Code) or `/agents`
- **In Chat (`/switch-account` or `liftoff_manage_accounts` MCP):**
  - *"When my ChatGPT account runs out of usage, switch to my second seat, then my third seat, then Claude automatically, and alert me in Slack."*
  - *"If my account runs out of credits, pause the agent, save its progress, and message me before switching."*
  - *"My agent sent a usage alert. Switch to the next backup account and keep working from where it stopped."*
- **In Your Browser (`/agents` or `/setup`):**
  - Pick **Automatic Cascade (`1 -> 2 -> 3 -> 4`)** or **Pause & Advise Me Before Switching**, and list backup accounts in order.
  - When paused on a usage limit, `/agents` shows a 1-click **Switch to Next Account & Resume** button that promotes the next backup and rotates the exhausted seat to the tail of the chain for when its usage window resets.

### 2. Automatic Cascade vs. Pause & Advise

```text
codex:seat1 -> codex:seat2 -> codex:seat3 -> claude:team -> ollama
```

| Policy | Behavior on Usage / Credit Exhaustion | Slack, Microsoft Teams, or Webhook Alert |
|---|---|---|
| **Automatic Cascade** *(default)* | Cascades down your chain (`1 -> 2 -> 3 -> 4`) with rescued progress and finishes the run without stopping. | Reports which account(s) hit their limit and which backup completed the run (or sends a critical alert if all accounts are exhausted). |
| **Pause & Advise** | Saves mid-task progress (`CONTINUATION.md` + SQLite `step_cache`), pauses the schedule, and waits for your approval. | Names the exhausted account and next backup in line so you can approve in 1 click on `/agents` or say *"Switch to the next account and resume"* in chat. |

### 3. What Gets Preserved Mid-Task
- **Cached Evaluations (`agent.db`):** Items already scored in `step_cache` are skipped on resume (`0` duplicate work).
- **Portable Handoff (`CONTINUATION.md` + `status/continuation.json`):** Rescued partial stdout across every attempted hop plus modified files in `agent/workspace/` are injected into the resuming account or model.

<details>
<summary><strong>CLI &amp; config reference</strong></summary>

```bash
# Add isolated auth directories for additional seats on the same model:
liftoff accounts add codex:seat2
liftoff accounts add codex:seat3

# Save a 4-account bounce-back chain (--policy automatic or --policy pause):
liftoff accounts chain "codex:seat2,codex:seat3,claude:team,ollama" --policy automatic

# Rotate to the next backup account and resume an interrupted checkpoint:
liftoff switch-account --next --resume
# Or switch to a specific account/model and resume:
liftoff switch-account claude --resume
```
</details>

---

<a id="fleet-and-cost"></a>
## Fleet Management, Co-Hosting & Infrastructure Cost

Run multiple agents on a single server without multiplying compute bills, and inspect monthly or month-to-date infrastructure spend at any time ([`docs/FLEET_AND_COST.md`](docs/FLEET_AND_COST.md)).

- **Web Dashboard (`/agents`) & Chat Controls (`/cost`, `/agents`, `/pause`):**
  - *"How much are my agents costing me right now?"*
  - *"Add a second agent called Churn Signal Radar on my existing server."*
  - *"Pause Morning Triage until Monday."*
  - *"Remove my old Competitor Watch agent."*
- **Co-Hosting at $0.00/mo Extra:** Additional agents share an existing VM or VPS via isolated directories and `systemd` timers without double-counting shared hosts.
- **VM Capacity Safety & Upgrade Price-Delta Advisor:** Estimates peak RAM across co-hosted agents, `team` concurrency, and local open-weight models, warning before swap/OOM and calculating exact next-tier deltas (e.g. DigitalOcean `1 GB $6/mo -> 2 GB $12/mo` = **+$6.00/mo**, GCP Free `e2-micro -> e2-small` = **+$12.23/mo**, Render `Starter $7 -> Standard $25` = **+$18.00/mo**).
- **Cross-VM & Cross-Cloud Peer Mesh:** Link agents across **DigitalOcean**, **Render**, **Railway**, **Fly.io**, and **GCP** via HMAC-authenticated HTTPS (`liftoff agents link-peer` or `/agents`) to pull peer state (`/api/mesh/state`) and dispatch handoffs (`/api/mesh/dispatch`).
- **Zero Compute Cost When Paused on GCP:** Pausing an unshared Google Cloud agent stops the VM (`TERMINATED`), dropping compute spend to **$0.00/mo** while keeping full SQLite history and saved logins.

**Removing an agent?** Run `liftoff offboard --dry-run` to see the agents on this computer. In Node, Python, Go or Rust, run `liftoff offboard` in a terminal to choose a folder and review the server before confirming. Removing a listing keeps the server running and charges can continue. [Review server and backup deletion](docs/FLEET_AND_COST.md#remove-an-agent-or-server).

<details>
<summary><strong>CLI &amp; JSON API reference</strong></summary>

```bash
npm run agent:cost -- --fleet --live
npm run agent:fleet -- list
npm run agent:fleet -- add "Churn Signal Radar" --cli claude --schedule "Every hour" --share-host
npm run agent:fleet -- pause churn-signal-radar
npm run agent:fleet -- resume churn-signal-radar
liftoff offboard --json
liftoff offboard
# JSON endpoint: GET /api/cost
```
</details>

---

<a id="plain-english-commands"></a>
## Slash Commands & Chat Controls

Manage cloud and local agents from Claude Desktop, Claude Code, Codex, or Gemini:

| Command / Prompt | Action |
|---|---|
| **`/launch`** | Guided setup to build or import an agent, run a practice test, and deploy to your chosen cloud. |
| **`/status`** | Reports cloud runner health, schedule, watchdog state, recent logs, and dashboard URL. |
| **`/run-now`** | Triggers an immediate cloud run and summarizes action-required items. |
| **`/agents`** | Adds co-hosted agents ($0 extra on the same server), lists fleet status, removes agents, or edits team roles. |
| **`/pause`** | Pauses or resumes schedules (stopping unshared GCP VMs to $0.00/mo compute). |
| **`/cost`** | Calculates monthly and month-to-date server spend across clouds. |
| **`/connect`** | Wires Browser OAuth (Slack, Teams, Gmail, Outlook), REST/GraphQL APIs, SQL, webhooks, local MCPs, or Artifact URLs. |
| **`/learn <rule>`** | Adds a permanent learned rule, reviews override proposals, or compacts memory. |
| **`/switch-account`** | Switches accounts or models, configures 2 to 4+ backup bounce-back chains, or resumes paused usage checkpoints. |
| **`/share user@company.com`** | Grants or revokes Google Sign-In access to your web dashboard. |
| **`/secrets`** | Stores or rotates API keys encrypted in Secret Manager. |

---

<a id="under-the-hood"></a>
## Architecture & Runtime Guarantees

Inspired by production operations at **TNT Growth**:

- <a id="subscription-only-billing"></a>**Subscriptions or Open Weights + Multi-Account Continuation (`AGENT_FALLBACK_CLIS`):** Executes headlessly via `claude -p`, `codex exec`, or `gemini -p` (stripping `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, and Vertex AI flags by default), or runs `ollama`, `openai-compat`, or `opencode`.
- **Optional Human-in-the-Loop Action Queue (`ACTION_QUEUE_ENABLED=true`):** Keeps unattended runs read-only while staging outbound actions (`slack_message`, `teams_message`, `webhook_post`, `http_request`) in SQLite for 1-click **Approve & Execute** in `/actions` or `liftoff_approve_action` MCP.
- **Heartbeat & Token-Expiry Watchdog (`liftoff watchdog` / `/api/watchdog`):** Detects expired subscription OAuth tokens, connector `401`/`403` errors, usage exhaustion, or missed schedule windows (`WATCHDOG_MAX_STALE_HOURS`), sending deduplicated Slack/Teams/Webhook alerts and optional dead-man's-switch pings (`HEARTBEAT_PING_URL`).
- <a id="memory-and-self-improvement"></a>**Context Compaction & Override Learning (`src/agent/memory.ts`):** Maintains bounded cross-run memory synced to `agent/workspace/.memory/MEMORY.md` and learns from human overrides (`propose` or `autonomous` on `/memory`).
- <a id="crash-proof-recovery"></a>**13-Layer Defense-in-Depth Security, NIST FIPS 203 & 204 Post-Quantum Cryptography, Two-Tier OS Kernel Sandbox, Universal DB/Connector Firewall, Live Self-Probe & Emergency Kill-Switch (`liftoff pqc`, `liftoff sandbox`, `liftoff db-guard`, `liftoff verify-live`, `liftoff security-audit` & `liftoff lockdown`):**
  1. **Prompt-Injection Canary, Two-Tier OS Kernel Sandbox (`bwrap` + CNCF `openshell`), Subprocess Secret Stripping & `liftoff db-guard`:** Wraps untrusted inbound packets across `pipeline`, `hybrid`, and `team` modes (plus shared `window.storage` Artifact inputs) in `<untrusted_signal_nonce>` tags with spoofed delimiters defanged (`quarantineUntrustedSignal()`), confines Linux child CLIs inside a zero-RAM `bubblewrap` (`bwrap`) mount/PID/`tmpfs` namespace by default (masking `/run` secrets, `~/.ssh`, `~/.aws`, and `.secrets.env`, plus unlinking `/run/<slug>/agent.env` immediately after startup) with an opt-in CNCF **OpenShell** (`liftoff sandbox set openshell`) Landlock v3 + `seccomp_unotify` + L7 egress proxy tier on `>= 4 GB` RAM / Linux `>= 6.2` or K8s gateways, strips LLM billing keys and control-plane/storage/webhook secrets from child CLI processes, enforces single-statement `SELECT` SQL guards (blocking `FOR UPDATE` row locks, `pg_sleep`/`SLEEP` DoS, and second-order `{{cursor}}` injection, with zero-`argv` `PGPASSWORD`/`MYSQL_PWD` credential isolation and `LIMIT 500` caps), and wraps third-party `stdio` MCP servers (`liftoff db-guard wrap-mcp`) to block destructive `delete_*`/`drop_*`/`refund_*` calls while staging writes, external client emails/Slack Connect messages (`liftoff outbox`), spreadsheet formula-locked `<Tab Name> (Draft Preview)` updates, and budget shifts (`>20%`) in `/actions` with `Idempotency-Key` replay protection.
  2. **Outbound Domain Egress Allowlist & DNS-Pinned SSRF Firewall:** Restricts outbound domains via `AGENT_ALLOWED_EGRESS_HOSTS` while `safeExternalFetch()` validates DNS `A`/`AAAA` records and manual `30x` redirect hops against `169.254.169.254` (backed by Linux `iptables --uid-owner agent` on VMs), DNS-rebinding loopback/RFC1918 IPs, and local daemon ports (`11434` Ollama).
  3. **Fail-Closed `/mcp`, Null-Origin Artifact Sandbox, CSRF & Root-Owned VM Runners:** Streamable HTTP `/mcp` (`GET`/`POST`/`DELETE`, 41 tools) and console routes fail closed (`401`) and block spoofed proxy headers; custom Artifacts execute inside a `null`-origin `<iframe sandbox="allow-scripts">` over allowlisted `postMessage` RPCs; `/opt/<slug>` and `/usr/local/bin/<slug>-run` remain `root:root` (`0755`) on runner VMs.
  4. **RAM `tmpfs` Vault, `HOLD.md` Gate, SHA-256/SHA-384 Audit Chain, NIST Post-Quantum (`ML-KEM-768` & `ML-DSA-65`) & `liftoff lockdown`:** Cloud runs materialize secrets exclusively into mode-`0600` `/run/<slug>` RAM `tmpfs` (wiped on exit), scan all SQLite + Team Brain tables for leaked keys/webhooks/JWTs before upload, pair Grover-resistant `AES-256-GCM` + `SHA-256/SHA-384/SHA3-256` dual digests with Shor-resistant **Hybrid NIST FIPS 203 (`ML-KEM-768 + X25519`)** & **FIPS 204 (`ML-DSA-65 + Ed25519`)** post-quantum cryptography (`liftoff pqc`, zero npm dependencies), and provide a 1-command `liftoff lockdown` brake.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://tntengineering.github.io/liftoff/assets/security-defense-banner-dark.svg" />
    <img src="https://tntengineering.github.io/liftoff/assets/security-defense-banner.svg" alt="LiftOff 12-Layer Defense-in-Depth Security Architecture" width="1200" height="340" />
  </picture>
</p>
- <a id="optional-team-dashboard"></a>**Optional Stateless UI:** Deploy on Cloud Run behind IAP, Cloudflare, DigitalOcean, Fly.io, Render, Railway, or Docker, or disable the HTTP UI with `UI_ENABLED=false`.

```mermaid
flowchart LR
  USER["Chat (/launch, MCP) or Optional /setup"] --> REPO["Agent Project"]
  SRC["16+ Connectors, SQL & Signed Webhooks"] --> VM["Cloud Runner (systemd + Trigger Watcher)"]
  SUB["Subscriptions & Open Models (+ Bounce-Back Chain)"] --> VM
  SEC["Secret Manager -> RAM tmpfs (/run/agent)"] --> VM
  VM -->|"WAL + VACUUM INTO + Secret Scan"| DB["Embedded SQLite (agent.db)"]
  DB <-->|"Optimistic Sync + Backups + Postgres/Turso Mirror"| OBJ["Object Storage (GCS / S3 / R2 / Local)"]
  OBJ <-->|"Stateless Read + Append-Only Events"| UI["Optional Web App & Local AI MCP"]
```

---

<a id="roadmap"></a>
## Shipped Milestones

- [x] **Automated Cloud Provisioners:** 1-command provisioning for GCP ([`deploy/provision-gcp.sh`](deploy/provision-gcp.sh)), DigitalOcean ([`deploy/provision-digitalocean.sh`](deploy/provision-digitalocean.sh)), Cloudflare R2 + Containers ([`deploy/provision-cloudflare.sh`](deploy/provision-cloudflare.sh)), Fly.io + Tigris S3 ([`deploy/provision-fly.sh`](deploy/provision-fly.sh)), and AWS Lightsail ([`deploy/provision-lightsail.sh`](deploy/provision-lightsail.sh)).
- [x] **Universal Connectors, Browser OAuth, Read-Only SQL, Signed Webhooks & Local MCP Sync:** Browser OAuth PKCE (`slack`, `teams`, `gmail`, `outlook`, `hubspot`, `linear`, `github` with developer token fallback), zero-API `web-diff` page watcher, read-only Postgres/MySQL/SQLite pollers, HMAC-SHA256 / Slack / Teams / Stripe webhook verification, and 1-click local MCP import.
- [x] **Multi-Account Bounce-Back Chains, Action Queue, Peer Mesh & Watchdog:** 2 to 4+ account failover (`automatic` and `pause` policies) with mid-task continuation checkpoints, human-approved staged actions, cross-cloud peer mesh, and VM RAM headroom checks.

---

<a id="developer-cli"></a>
## Developer CLI Quickstart (Node, Python, Go, or Rust)

Run `liftoff capabilities --json` to check which features your installation provides.

**Full archive** · The [distribution workflow](docs/RUNTIME_CERTIFICATION.md) packages four commands for Linux and macOS. Each opens Setup Studio and runs the same scheduler, AI pipeline, cloud operations and coding tasks. The archive includes Node. The Python command also requires Python 3.10 or later. Look for a matching archive on a verified release before choosing this route.

**Individual packages** · The table covers npm, Python, Go and Rust installed separately.

| Capability | Node | Python | Go | Rust |
|---|---|---|---|---|
| Bootstrap and interactive offboarding | Native | Native | Native | Native |
| Full AI pipeline and scheduler | Native | Requires Node | Requires Node | Requires Node |
| Cloud provisioning | Native | Preview only | Preview only | Preview only |
| Setup Studio and scoped coding | Native | Requires Node | Requires Node | Requires Node |

Python and Go can ask Ollama to read a rubric. These responses stay separate from AI pipeline history. For full execution use the Node package, for example `npx @tntgrowth/liftoff setup`.

For contributions from a repository checkout, `npm ci` installs the development tools. Run `npm run lint` for Biome and the existing Oxlint checks. Biome uses the full stable rule set. Use `const` by default and `let` for reassignment. The lint step also checks embedded browser scripts for legacy declarations.

In tests, validate JSON responses with Zod, for example `schema.parse(await response.json())`. Biome rejects direct type assertions on those responses. Zod is a development dependency.

LiftOff ships zero-dependency CLIs across **Node.js (`>= 22.13`)**, **Python (`>= 3.10`)**, **Go (`>= 1.22`)**, and **Rust**:

```bash
# Node.js (full UI + MCP studio + built-in node:sqlite):
npx --yes @tntgrowth/liftoff bootstrap "My Cloud Agent"

# Python (built-in sqlite3, zero PyPI deps):
uvx --from git+https://github.com/tntengineering/liftoff liftoff bootstrap "My Cloud Agent"

# Go (~4 MB static binary + low-RAM VM trigger watcher):
go install github.com/tntengineering/liftoff/cmd/liftoff@latest && liftoff bootstrap "My Cloud Agent"

# Rust (zero external crates, pure std binary):
cargo install --git https://github.com/tntengineering/liftoff && liftoff bootstrap "My Cloud Agent"
```

Open **Operations** in the dashboard to check agent health, compare runs, review pending work and see usage. The [operations guide](docs/AGENT_OPERATIONS.md) covers missed runs, engine updates and rollback. The full runtime archives share these operations through their bundled Node engine.

The following commands describe the Node CLI.

| Command | Description |
|---|---|
| `liftoff recovery status` | Check the daemon’s catch-up window and latest attempt. Use `liftoff recovery enable 60` for one hour, or `liftoff recovery disable`. |
| `liftoff upgrade plan` | Check the installed and target engine versions before switching. Add `--vm` for a compatible managed runner. |
| `liftoff deploy -c <cloud>` | Unified multi-cloud provisioner (`gcp`, `cloudflare`, `aws`, `azure`, `digitalocean`, `linode`, `fly`, `hetzner`, `ssh`, `docker`) with `$0` Free-Tier Failsafe and `--model <tag>` VM auto-install. |
| `liftoff auth <provider>` | 1-click Browser OAuth 2.0 + PKCE sign-in for `slack`, `teams`, `gmail`, `outlook`, `hubspot`, `linear`, and `github` (or `--token` fallback for devs). |
| `liftoff connect <source>` | Configures any REST/GraphQL API (`http-json`), web page watcher (`web-diff`), local/Google Drive watched folder (`watched-folder` / `gdrive-folder`), no-API browser portal (`computer-use`), signed webhook (`inbound-webhook`), SQL DB (`sql-postgres`), local MCP sync (`sync-local`), or MCP preset (`--mcp`). |
| `liftoff computer-use <cmd>` | Checks/installs the `Xvfb` + Chromium sandbox and runs read-only portal agents (`check`, `install`, `configure`, `run --url <https://...> --vision claude\|gemini\|qwen2.5-vl:3b`) with `/actions` approval gates. |
| `liftoff blueprint <cmd>` | Lists, imports, or exports secret-scrubbed, SHA-256-verified `.liftoff.json` multi-agent desk blueprints (`list`, `import <id\|url\|file>`, `export --out <file>`). |
| `liftoff migrate-host -c <cloud> --dry-run` | Preview a move. Node can also [save, verify and restore a paused copy](docs/VERIFIED_LIFECYCLE.md#moving-an-agent). Both hosts keep their schedules. |
| `liftoff auth-link <provider>` | Issues a single-use 15-minute `HMAC-SHA256` browser renewal link for Slack, Teams, or Email that writes straight into `/run` RAM `tmpfs`. |
| `liftoff replay --rule "..."` | Backtests candidate Playbook rules across `--days 7` of historical SQLite items and flags polarity/owner conflicts before live promotion. |
| `liftoff eval <list\|capture\|add\|run>` | Auto-captures real operator `Dismiss`, `Undo`, and `item_override` corrections into SQLite `eval_cases` and regression-tests `RUBRIC.md` edits or model switches (`--cli`, `--model`, `--min-pass-rate 0.85`). |
| `liftoff telemetry <status\|set\|test>` | Zero-dependency OpenTelemetry GenAI (`OTLP/HTTP`), **Langfuse** (`$0/mo` 50k obs), **Arize Phoenix** (`$0` OSS), **Helicone**, and **PostHog LLM Analytics** trace + human-feedback score exporter. |
| `liftoff context-slim <status\|set\|preview>` | Deterministic Inbound Context Slimmer (strips JSON boilerplate, quoted email threads, and duplicate log lines before prompting) + SQLite FTS5 BM25 Scoped Memory router. |
| `liftoff wakeup` / `quiet-hours` | Configures `$0` zero-prompt 15s webhook wakeups (`configure --debounce 15`) and overnight quiet-hours buffering (`set 22-6 --bypass critical`). |
| `liftoff roi --days 7` | Factual 7-day operational ROI, `step_cache` prompt savings, action Undo/acceptance rate, and live monthly infra cost ledger. |
| `liftoff recipes` / `liftoff preview` | Applies 11 ready-made Starter Recipes (including `portal-browser-ops`) and runs a 100% read-only Practice Preview Card before scheduling. |
| `liftoff reply "<message>"` | Two-way chat & email command router: `Approve [act-id]`, `Undo [act-id]`, `Assign <id> to @owner`, `Run now`, `Pause schedule`, `Resume schedule`, `Status?`, `Fwd: <brief>`, or `Learn: <rule>`. |
| `liftoff import-artifact <url/file>` | Replicates an Artifact URL or local `.html`/`.jsx` file into `agent/artifact/`. |
| `liftoff agents <cmd>` | Fleet and role manager (`list`, `add --share-host`, `pause`, `resume`, `remove`, `add-role`). |
| `liftoff cost` | Monthly and month-to-date infrastructure cost report (`--fleet`, `--live`, `--json`). |
| `liftoff set-agent <cli\|model>` | Configures primary AI harness/CLI (`--harness opencode\|hermes\|claude\|codex\|gemini\|qwen\|pi\|glm\|kimi`), open-weight VM model (`--model glm4:9b\|qwen2.5-coder:7b\|phi4:14b`), modular VM toolpacks (`--tools github,gitlab,devtools,python,database,kubernetes,browser`), `--always-on`, `--no-sources`, and `--no-alerts`. |
| `liftoff toolpacks` | Lists composable VM workstation toolpacks (`github`, `gitlab`, `devtools`, `python`, `database`, `kubernetes`, `browser`) and agent harnesses (`--json`). |
| `liftoff handoff` | Prints the formatted **VM Handoff Summary Card** (exact VM name, GCP project ID & project number, zone, OS user `agent`, Secret Manager identifier, installed CLIs, and zero-port IAP SSH command) plus a pre-filled **Copy-Paste Prompt** (`--prompt-only`, `--copy`, `--repo owner/repo`, `--save`, `--json`). |
| `liftoff connect-subscription` | Cross-platform browser subscription sign-in (`--cli claude\|codex\|gemini`, `--token`, `--switch`) for **Windows PowerShell (`win32`), macOS, Linux, Codex Desktop App, and Claude Code Desktop App**. |
| `liftoff models <list\|install>` | Lists open-weight VM models and installs loopback Ollama (`127.0.0.1:11434`) locally or on `--gcp` / `--ssh` VMs. |
| `liftoff skills <add\|scan\|list\|remove>` | `npx skills add`-compatible installer (`liftoff skills add <owner/repo> [--skill <name>] [--sync-vm]`) with a built-in **Skill Security Scanner** blocking prompt injection, Trojan Unicode, secret exfiltration, cloud metadata SSRF, and remote shell pipes before writing to `agent/workspace/`. |
| `liftoff db-guard <subcmd>` | Universal Connector & Database Safety Firewall (`check`, `sql-role --engine postgres\|mysql\|snowflake\|bigquery\|clickhouse`, `explain`, `wrap-mcp`, `inspect-call`, `policy`, `reset-breaker`; aliased as `liftoff guard`). |
| `liftoff pqc <status\|keygen\|digest>` | Probes OpenSSL **NIST FIPS 203 (`ML-KEM-768`)** & **FIPS 204 (`ML-DSA-65`)** hybrid post-quantum suites, computes CNSA 2.0 `SHA-256 + SHA-384 + SHA3-256` dual digests, and generates `0600` hybrid keypairs. |
| `liftoff trust <status\|set\|review>` | Approval mode holds actions for review and can still send internal digests. For a silent evaluation, run `liftoff trust set shadow` before the first run. |
| `liftoff outbox check` | Tests outbound Gmail/Outlook/Slack Connect/Teams/CRM payloads against `ORG_INTERNAL_DOMAINS` and `OUTBOX_CONFIDENTIAL_TERMS` (`EXTERNAL CLIENT` / `CONFIDENTIAL TERM` quarantine). |
| `liftoff share-link <list\|create\|revoke>` | Issues and revokes SHA-256 hashed, time-bounded read-only client briefing links (`GET /share/<token>`) stripped of internal notes and other clients' rows. |
| `liftoff security-audit` | Checks the local workspace and identifies the settings file used. Missing database checks appear as skipped. |
| `liftoff verify-live` | Runs local self-checks using a temporary server. The optional `--send-test-card` flag sends a real message. |
| `liftoff evidence` | Shows the latest runtime observations on this host. See [deployment evidence](docs/CONTROL_EVIDENCE.md) for independent reviews of cloud access and credential history. |
| `liftoff daemon` | Runs the optional HTTP UI + `watch-trigger` + in-process `AGENT_SCHEDULE` scheduler in a single container for Docker Compose, Fly.io, Railway, Render, and Coolify. |
| `liftoff install-mcp` | Registers LiftOff's stdio MCP server in Claude Desktop, Claude Code, Codex, and Gemini CLI. |
| `liftoff import <dir>` | Imports an existing local agent folder into `agent/workspace/` (skipping `.env` and keys). |
| `liftoff setup` | Starts the optional local Setup Studio (`http://127.0.0.1:8080/setup`). |
| `liftoff doctor` | Checks SQLite, subscription auth, API-key stripping, and storage access. |
| `liftoff run` / `liftoff serve` | Executes an autonomous evaluation pass (`run`) or starts the stateless HTTP dashboard (`serve`). |

---

<a id="docs-index"></a>
## Documentation Index

| Guide | Scope |
|---|---|
| [`DESIGN.md`](DESIGN.md) | LiftOff visual tokens, typography, WCAG AA/AAA contrast ratios, and Liveliness Dials. |
| [`ONBOARDING.md`](ONBOARDING.md) | Guided setup playbook used by Claude, Codex, and Gemini skills. |
| [`docs/ZERO_GITHUB_ROLLOUT.md`](docs/ZERO_GITHUB_ROLLOUT.md) | Pre-installing across Claude Team/Enterprise (`claude.ai`), `managed-settings.json`, MDM, or `npx`. |
| [`docs/MULTIPLAYER.md`](docs/MULTIPLAYER.md) | Team invites (`Editor` vs. `Viewer`), `@owner` assignments, Shared Playbook, and View Studio. |
| [`docs/SUBSCRIPTIONS_AND_SWITCHING.md`](docs/SUBSCRIPTIONS_AND_SWITCHING.md) | API-key stripping, multi-account bounce-back chains, usage alerts, and mid-task continuation. |
| [`docs/FLEET_AND_COST.md`](docs/FLEET_AND_COST.md) | Co-hosting at $0 extra, VM capacity checks, cross-cloud peer mesh, and `/cost` calculation. |
| [`docs/CONNECTORS_AND_ARTIFACTS.md`](docs/CONNECTORS_AND_ARTIFACTS.md) | Connectors, signed webhooks, read-only SQL, local MCP sync, and Artifact replication. |
| [`website/src/content/docs/blueprints-and-day2-ops.md`](website/src/content/docs/blueprints-and-day2-ops.md) | Shareable `.liftoff.json` blueprints, host migration and recovery, 15m HMAC re-auth links, 1-reply Undo, 7-day Playbook replay, 15s wakeups, and weekly ROI ledger. |
| [`website/src/content/docs/computer-use.md`](website/src/content/docs/computer-use.md) | Headless `Xvfb` + Chromium computer-use agents for portals with no API and `/actions` approval gates. |
| [`docs/MULTI_AGENT_TEAMS.md`](docs/MULTI_AGENT_TEAMS.md) | Configuring `Orchestrator -> Implementers -> QA Reviewer` teams across mixed models. |
| [`docs/MIGRATING.md`](docs/MIGRATING.md) | Migrating existing local skill folders and data-pipeline scripts. |
| [`docs/GCP_OPERATIONS.md`](docs/GCP_OPERATIONS.md) | GCP IAM, Secret Manager `tmpfs` mounting, Cloud Run IAP, and SQLite backup restores. |
| [`docs/UI_DEPLOYMENT.md`](docs/UI_DEPLOYMENT.md) | Running headless (`UI_ENABLED=false`) or hosting the UI on Cloud Run, Cloudflare, Fly.io, Render, or Docker. |
| [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) | Prompt-injection isolation, SHA-256 `step_cache`, optimistic storage sync, and secret gates. |
