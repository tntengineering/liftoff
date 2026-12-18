<p align="center">
  <img src="docs/assets/banner.svg" alt="LiftOff — Run 24/7 AI Agents on Any Subscription or Open-Source Model with SQLite Memory, Local MCP Sync, and Team Multiplayer" width="100%" />
</p>

<h1 align="center">LiftOff</h1>

<p align="center">
  <strong>Close your laptop. Your AI agents keep working.</strong><br/>
  Put AI agents to work 24/7 in plain English using <strong>any subscription</strong> (<strong>Claude</strong>, <strong>ChatGPT Codex</strong>, <strong>Gemini</strong>) or <strong>any open-source model</strong> (<strong>Ollama</strong>, <strong>Llama</strong>, <strong>Qwen</strong>, <strong>DeepSeek</strong>, <strong>vLLM</strong>) — with zero per-token API bills and zero cloud lock-in.
</p>

<p align="center">
  <a href="#why-liftoff">⚡ Why LiftOff?</a> •
  <a href="#multiplayer">👥 Team Multiplayer</a> •
  <a href="#local-mcp-brain">🧠 Local AI MCP Bridge</a> •
  <a href="#zero-github-quickstart">🚀 Quickstart (No GitHub)</a> •
  <a href="#zero-code-connectors">🔌 Zero-Code Connectors</a> •
  <a href="#claude-artifacts">🎨 Move an Artifact</a> •
  <a href="#deploy-anywhere">🌍 Deploy Anywhere</a> •
  <a href="#fleet-and-cost">💰 Fleet &amp; Cost</a> •
  <a href="#multi-agent-teams">🤝 Multi-Agent Teams</a> •
  <a href="#plain-english-commands">💬 Slash Commands</a> •
  <a href="#roadmap">🗺️ Roadmap</a>
</p>

---

### ✨ Features at a Glance (Click Any Feature to Jump)

- 🚀 [**Plain-English, Zero-GitHub Onboarding**](#zero-github-quickstart) — Pre-install on your Claude Org / Codex fleet or click through the local browser wizard (`npm run setup`) with zero coding or `git` required.
- 👥 [**True Team Multiplayer (Not Forked Chat Copies)**](#multiplayer) — Invite **Editors** & read-only **Viewers** right in the browser (`/team`), assign `@teammate` owners, edit your **Shared Playbook**, and customize your **Shared View** in plain English with 1-click version rollback.
- 🧠 [**1-Click Local AI Brain (`liftoff mcp`)**](#local-mcp-brain) — Your local Claude Desktop, Claude Code, Codex, and Gemini sessions read your cloud agent's **already-analyzed SQLite database & team notes** in milliseconds instead of re-querying every external tool from scratch.
- 🤖 [**Any Subscription OR Open-Source Model ($0 Token Bills)**](#subscription-only-billing) — Run on flat-rate **Claude**, **ChatGPT Codex**, or **Google Gemini** subscriptions (with pay-per-token API keys stripped), OR run **100% open-source models** via **Ollama**, **vLLM**, **LM Studio**, **llama.cpp**, or **OpenCode** (`Llama`, `Qwen`, `DeepSeek`, `Gemma`, `Mistral`).
- 🔌 [**Zero-Code Connectors & Team Alerts**](#zero-code-connectors) — Connect **GitHub**, **Jira**, **Linear**, **Notion**, **Slack**, **Microsoft Teams**, **ClickUp**, **HubSpot**, and **any REST JSON API** via `/connect` or browser dropdowns with zero code changes.
- 🎨 [**Drop-In Daily Claude Artifact Hosting**](#claude-artifacts) — Drop any `.html` or React `.jsx`/`.tsx` Claude Artifact into `agent/artifact/` to turn it into a permanent, authenticated team app with live SQLite data, 90-day history, and two-way saved edits.
- 🌍 [**Deploy Anywhere — Zero Platform Lock-In**](#deploy-anywhere) — 1-command deploy to Google Cloud (`provision-gcp.sh`), *any* DigitalOcean / Hetzner / Lightsail / Linux server (`deploy-ssh-vm.sh`), or Docker Compose (`docker-compose.yml`), backed by pluggable Local, GCS, or S3/R2 storage.
- 💰 [**Multi-Agent Fleet Control (`add` / `pause` / `remove`) & Live Infra Cost (`/cost`)**](#fleet-and-cost) — Spin up additional agents on your existing server at **$0/mo extra infra**, pause/resume schedules (auto-stopping idle GCP VMs to **$0/mo**), and check exact infra cost across *any* cloud.
- 🤝 [**Autonomous Multi-Agent Teams (`Orchestrator -> Implementers -> QA`)**](#multi-agent-teams) — Mix subscription models (Claude, Codex, Gemini) and open-source models (Ollama, vLLM, OpenCode) across specialist roles in isolated sandboxes with automatic QA revision loops.
- 🧠 [**Persistent Cross-Run Memory & Safe Self-Improvement**](#memory-and-self-improvement) — Bounded SQLite memory with auto-compaction plus a self-improvement loop that learns from human dashboard overrides (`propose` 1-click approval or `autonomous` mode).
- 🛡️ [**Crash-Proof Cloud Recovery & Zero Re-Login**](#crash-proof-recovery) — Mid-run SQLite checkpoints resume right where an interrupted run stopped, and subscription sessions survive reboots.
- 📊 [**Optional Portable Team Dashboard**](#optional-team-dashboard) — Host on Cloud Run (IAP), Cloudflare, DigitalOcean, Fly.io, Render, or your VPS—or disable the UI completely (`UI_ENABLED=false`).
- ⚡ [**Built Beyond Chat Scheduled Tasks & Static Artifacts**](#why-liftoff) — Born out of production operations at **TNT Growth** for real, stateful team workflows.

---

<a id="why-liftoff"></a>
## ⚡ Why LiftOff Instead of Cloud Chat Sessions or Scheduled Prompts?

Cloud coding sessions (like Codex Cloud or Claude Code on the web) and chat scheduled prompts are built for **one-off, single-user tasks in temporary containers**. You hit four walls as soon as you want an **ongoing system** for yourself or a team:

1. **Permanent 90-Day Database vs. Ephemeral Chat Containers:** Cloud chat sessions spin up a temporary sandbox that expires after a task finishes. LiftOff wakes up on schedule while your laptop is closed, pulls live APIs, skips unchanged items via SHA-256 caching, and stores 90 days of queryable history in **SQLite (`agent.db`)**.
2. **Decisions Today Change Tomorrow's Run:** Correcting an agent inside a chat thread gets lost in scrollback tomorrow. In LiftOff, updating the **Shared Playbook** or overriding an item in the browser permanently updates the agent's memory and learned rules.
3. **Zero Single-Account Bottleneck:** A scheduled chat prompt is trapped inside *one person's* personal login. LiftOff runs on shared infrastructure with **one permanent URL** where any teammate can view results, claim items, pause schedules, or swap accounts in 1 click.
4. **Any Model — Subscription OR Open-Source (`$0` Per-Token API Bills):** Use the flat-rate **Claude**, **ChatGPT**, or **Gemini** subscription you already pay for, OR run open-source models (**Llama**, **Qwen**, **DeepSeek**, **Gemma**, **Mistral**) via **Ollama**, **vLLM**, **LM Studio**, or **OpenCode**—and even mix them in the same workflow.

| Capability | ChatGPT / Claude Web Scheduled Tasks & Artifacts | Local Desktop Cron / Cowork | **LiftOff** |
|---|---|---|---|
| **Runs when your laptop is closed / offline** | Yes, but inside a locked-down consumer chat sandbox | **No** — stops when your Mac sleeps or loses Wi-Fi | **Yes** — runs 24/7 on a ~$0–$7/mo cloud runner |
| **Connects private APIs, scripts & MCPs safely** | Limited to consumer connectors; risky to paste API tokens in prompts | Uses local `.env` files on one person's laptop | **Full scripts + MCPs** with tokens loaded from Secret Manager into RAM-only `tmpfs` |
| **Persistent multi-month memory & caching** | Artifact `window.storage` is trapped in browser UI (invisible to Claude Memory & Scheduled Tasks; wiped if unpublished) | Local files stuck on your hard drive | **Unified SQLite + 90d GCS/S3 backups + SHA-256 cache** (native `window.storage` shim feeds directly into AI runs!) |
| **Learns & self-improves over time** | Forgets corrections in tomorrow's scheduled chat | Static prompts unless you hand-edit files | **Self-improvement loop** learns from dashboard overrides (`propose` 1-click approval or `autonomous` mode) |
| **Survives crashes, reboots & VM replacements** | N/A | Crashes or sleeps kill your run | **Crash-safe mid-run checkpoint resume** + all 3 OAuth sessions backed up in Secret Manager |
| **Shared team web app with saved edits** | Static / single-player; teammates can't save overrides back to tomorrow's run | None (localhost only) | **Private Google Sign-In / Cloudflare dashboard** with filters, CSV export, "Run Now", and persistent team notes |
| **Switch AI models or accounts anytime** | Locked to one account and one vendor | Manual setup per tool | **Any subscription OR open-source model** (`Claude` • `Codex` • `Gemini` • `Ollama` • `vLLM` • `OpenCode`) |
| **Deterministic anti-hallucination & secret gates** | Pure chat output | Up to you to build | **Strict JSON Schemas + auto-retry + outbound secret scanner** that halts before leaking credentials |

---

<a id="multiplayer"></a>
## 👥 True Team Multiplayer vs. Sharing Claude Artifacts

<p align="center">
  <img src="docs/assets/dashboard-preview.svg" alt="LiftOff Shared Multiplayer Team Workspace Preview" width="100%" />
</p>

When you share a **Claude Artifact** and a teammate clicks **"Remix / Edit"**, Claude **forks a disconnected private copy** into their personal chat. Within two days, 4 people have 4 different links with stale numbers, and nobody sees anyone else's work.

LiftOff gives non-technical teams a **single live multiplayer workspace** (`/team` — full guide in [`docs/MULTIPLAYER.md`](docs/MULTIPLAYER.md)):

| Collaboration Need | Shared Claude Artifacts | **LiftOff Multiplayer (`/team`)** |
|---|---|---|
| **When a teammate edits the view or rules** | **Forks a private copy.** Teammate B's edits never appear on Teammate A's link. | **Updates ONE shared live app** for everyone—with **1-click Undo / Version History** if you ever want to roll back. |
| **3-Way Human + AI Collaboration** | Artifact `window.storage` forms stay siloed inside the UI — **never go to Claude Memory** and **Scheduled Tasks cannot read/write them**. | **Unites UI forms + Scheduled AI:** Submissions via `window.storage` or `saveNote` feed directly into tomorrow's 7:00 AM AI run & self-improvement loop! |
| **Plain-English Playbook & View Studio** | Requires re-prompting in one person's chat and re-sharing a new link. | Any **Editor** updates the plain-English **Shared Playbook** or customizes the **Shared Kanban / Scorecard View** right in Chrome. |
| **Sharing with Execs & Clients** | Requires paid seats or exposes raw forkable prompts. | **1-click Browser Invites (`Editor` vs. `Viewer`):** Give execs or clients clean read-only access with **zero extra AI subscription seats**. |

---

<a id="local-mcp-brain"></a>
## 🧠 Stop Re-Querying Every Tool: Your Local AI Reads Your Cloud Agent's Shared Brain

<p align="center">
  <img src="docs/assets/shared-brain-banner.svg" alt="LiftOff Shared 90-Day SQLite Brain — Analyze Once in the Cloud, Share Across Web and Local AI" width="100%" />
</p>

Without LiftOff, every time you or a teammate ask your local AI *"What's blocked or needs attention today?"*, it has to call raw issue-tracker, repo, chat, or CRM APIs from scratch—burning 60 seconds, stuffing raw noise into your context window, and missing what teammates already marked handled.

LiftOff flips that with a **built-in zero-dependency MCP server** (wired automatically during `/launch` or in **1 click** via the *Connect My Local Claude / Codex / Gemini* button in Setup—zero JSON editing!):

1. **Cloud Agent Analyzes Once on Schedule:** Wakes up in the background, polls your configured sources (GitHub, Jira, Linear, Teams/Slack, Notion, CRM, or custom APIs), evaluates what changed against your Shared Playbook, merges teammate overrides, and publishes `agent.db`.
2. **Your Local AI Apps Read `agent.db` First (<200ms):**
   - Ask *"What's urgent or late today, and did Alex handle Issue #402?"* from **any** window -> local AI syncs the pre-computed SQLite findings (`liftoff_get_briefing` / `liftoff_query_items`) and answers immediately.
   - Ask *"Which service or queue had the most high-priority items over the last 6 weeks?"* -> local AI runs read-only longitudinal SQL (`liftoff_sql_query`) across 90 days of snapshots.
   - Say *"Mark #402 handled—merged fix in PR #88"* -> `liftoff_save_update` writes straight back to the shared cloud workspace so your whole team sees it!

---

<a id="use-cases"></a>
## 🎯 Example Workflows Across Any Team

- **Engineering, PR & Incident Triage:** Wakes up every morning, checks open GitHub PRs, Jira/Linear issues, or error feeds, flags what is genuinely blocked vs. waiting on review, and updates a shared board where engineers claim items.
- **Customer Support & SLA Watchdog:** Polls support queues, chat channels, or webhooks every 15 minutes, spots unacknowledged escalations, and sends digests to **Microsoft Teams** or **Slack**.
- **Research, Security & Competitor Monitoring:** Tracks changelogs, advisories, papers, or pricing pages overnight, stores 90-day diffs in SQLite, and keeps a clean searchable digest ready in your local AI via MCP.
- **Sales, RevOps & Account Health:** Checks CRM pipeline changes, renewal dates, or billing anomalies, combines them with human context notes, and shares a read-only scorecard with leadership.
- **"Graduate My Local Agent Folder" Without a Rewrite:** Take any working `AGENTS.md` / `CLAUDE.md` / `GEMINI.md` folder of skills, `.mcp.json` tools, and Python/Node scripts off your laptop so it runs 24/7—using either your existing AI subscription or a self-hosted open-source model.

---

<a id="zero-code-connectors"></a>
## 🔌 Connect Anything: Zero-Code Connectors, Clay, SQL & Local MCP Sync

Adding new data sources, signed webhooks, or MCP tools **requires zero code changes**—and if your local Claude, Codex, Gemini, or Cursor already has MCP connectors configured, LiftOff **imports them into your cloud agent in 1 click** (full guide in [`docs/CONNECTORS_AND_ARTIFACTS.md`](docs/CONNECTORS_AND_ARTIFACTS.md)):

| Integration Mode | Built-In Zero-Code Providers | How It Works |
|---|---|---|
| **1-Click Local MCP Sync (`sync-local`)** | Any MCP server already in **Claude Code**, **Claude Desktop**, **Codex**, **Gemini CLI**, or **Cursor** | Copies your local MCPs into `agent/workspace/.mcp.json`, automatically scrubs hardcoded tokens into `${ENV_VAR}` + gitignored `.secrets.env`, and skips circular links. |
| **Inbound Data Pollers (`sources`)** | **Clay**, **Gmail / Google Workspace**, **Microsoft 365 / Outlook**, **Zendesk**, **ServiceNow**, **GitHub**, **Jira** (JQL), **Linear**, **Slack**, **ClickUp**, **HubSpot**, **Any REST JSON URL** | Polled on schedule, scrubbed for leaked secrets, and deduplicated via SQLite's SHA-256 cache before calling your model. |
| **Read-Only Databases (`sql-poll`)** | **PostgreSQL**, **MySQL**, **SQLite** | Enforces a strict read-only `SELECT` / `WITH` SQL guard (`default_transaction_read_only=on`) so agents safely answer live data questions without write risk. |
| **Signed Inbound Webhooks (`/api/webhooks/inbound/:id`)** | **Clay** (HTTP API column), **GitHub**, **Slack Events** (`v0=`), **Stripe** (`t=,v1=`), **Custom HMAC-SHA256** | Verifies cryptographic signatures (`timingSafeEqual` + replay window), queues scrubbed events durably, and optionally triggers an immediate cloud run (`?trigger=1`). |
| **Outbound Digests & Hooks (`notifications`)** | **Microsoft Teams**, **Slack** (Webhook or Bot), **Generic Outbound Webhook** (Zapier / Make / n8n / PagerDuty) | Posts action-required digests + priorities automatically when a scheduled or on-demand run completes. |
| **1-Click Official MCP Presets (`--mcp`)** | **Clay**, **PostgreSQL**, **Google Drive**, **Stripe**, **GitHub**, **Linear**, **Notion**, **Slack**, **HubSpot**, **ClickUp** | Writes `agent/workspace/.mcp.json` so `workspace` and `team` runs get interactive MCP tools—with tokens kept solely in RAM `tmpfs` via `/secrets`. |

> **💬 Non-Technical? Just Ask in Chat or Click in Your Browser (`npm run setup`):**
> - **Share Local Connectors:** Click **Import My Local Claude / Codex Connectors** in Setup (or ask *"Share my local Claude MCP connectors with my cloud agent"*).
> - **Connect Clay, Gmail, Databases, or Trackers:** Ask *"Connect Clay so my agent enriches and answers questions on new leads"* or *"Connect unread Gmail & Zendesk tickets and post summaries to Teams"* (or type **`/connect`**).
> - **`@Claude` in Slack vs. LiftOff:** Use `@Claude` in Slack when you want a reactive 1-off chat reply inside a thread. Use **LiftOff** when you need an agent that **wakes up on its own**, joins data across Clay + SQL + CRM + trackers into **90-day SQLite memory**, enforces a **Shared Team Playbook**, and updates a **permanent multiplayer app** without someone tagging a bot first.

<details>
<summary><strong>Developer CLI equivalent (optional)</strong></summary>

```bash
npm run agent:connect -- sync-local
npm run agent:connect -- clay
npm run agent:connect -- gmail --target "is:unread label:vip"
npm run agent:connect -- sql-postgres --target "SELECT id, title, summary FROM accounts WHERE arr > 50000"
npm run agent:connect -- jira --target "project = ENG AND statusCategory != Done"
npm run agent:connect -- teams-digest
npm run agent:connect -- clay --mcp
```
</details>

---

<a id="claude-artifacts"></a>
## 🎨 Already Have a Daily Claude Artifact? Move It to LiftOff in 30 Seconds

If you already have an `.html` or React (`.jsx` / `.tsx`) **Claude Artifact** that runs daily and updates metrics, queues, or briefings, you don't have to rebuild it in Next.js or Vite:

1. **Drop your Artifact in with zero code or terminal flags:**
   - **In your browser:** Paste your HTML or React Artifact code into the **Claude Artifact** box in Setup (`http://127.0.0.1:8080/setup`) and click **Host My Claude Artifact**.
   - **Or in chat:** Tell Claude/Codex *"Host my `my-daily-artifact.jsx` Claude Artifact as my live dashboard"* (or type **`/connect`**).
2. **Automatic live data, native `window.storage` support & zero build step:** LiftOff serves your `.html` or React/Tailwind `.jsx` directly at `/` behind Google Sign-In / Cloudflare Access, injects every run's structured SQLite output into `window.__LIFTOFF_DATA__`, adds a slim historical run switcher + **"Run Now"** bar, **and natively supports Claude's `window.storage` (`get`/`set`/`delete`/`list`) API** so existing Artifact context forms work with zero code edits!

### Why Move a Daily-Updating Artifact to LiftOff? (Beyond "Artifacts Are for Prototypes")

Even when a Claude Artifact already refreshes on a daily schedule inside Claude, teams hit five concrete operational ceilings that LiftOff solves immediately:

1. **One Permanent, Authenticated Team URL (No Buried Chat Threads):** Scheduled updates inside Claude generate new chat turns or static snapshot links you have to re-share. LiftOff hosts your exact Artifact at **one permanent URL** (e.g. `ops.yourcompany.com`) gated by Google Sign-In or Cloudflare Access—everyone bookmarks it once and sees fresh data every morning.
2. **90-Day SQLite Trend Memory & SHA-256 Caching (Zero Context-Window Amnesia or Quota Burn):** Updating an Artifact daily in a chat thread either forgets last month's baselines or stuffs growing history into the prompt until accuracy degrades and subscription rate limits trigger. LiftOff stores 90 days of structured SQLite runs, skips unchanged items via SHA-256 caching, and adds a 1-click **time-machine dropdown** to inspect any past day's snapshot.
3. **Connects Form Inputs (`window.storage`) to Scheduled AI Runs & Memory:** In Claude, an Artifact form using `window.storage` saves key-value state inside that browser mini-app—**but `window.storage` is a siloed island**: it **does NOT go into Claude Memory**, **Scheduled Tasks cannot read or write to it**, and **unpublishing an Artifact permanently wipes all `window.storage` data**. LiftOff natively supports `window.storage` *and* bridges it directly into your 90-day backed-up storage and tomorrow morning's scheduled AI evaluation!
4. **Server-Side API Pagination & RAM-Only Secret Isolation:** Browser-sandboxed Artifacts hit CORS walls against HubSpot, ClickUp, Linear, or internal APIs and can never safely hold API tokens, while chat connectors truncate big payloads. LiftOff fetches & paginates your APIs server-side using Secret Manager keys mounted only in RAM (`tmpfs`), scrubs secrets, and hands clean JSON (`window.__LIFTOFF_DATA__`) to your UI.
5. **Proactive Slack/Webhook Alerts + Zero Single-Employee Seat Fragility:** Your daily update doesn't sit silently waiting for someone to open Claude—LiftOff pushes urgent digests straight to **Slack or webhooks**, and if the original creator goes on PTO or changes roles, `/switch-account` swaps the underlying Claude, Codex, or Gemini seat in 30 seconds without rebuilding anything.

---

<a id="multi-agent-teams"></a>
## 🤝 Multi-Agent Teams (`AGENT_MODE=team`) vs. Codex / Claude Desktop Sessions

<p align="center">
  <img src="docs/assets/multi-agent-banner.svg" alt="LiftOff Multi-Agent Team Engine — Orchestrator, Isolated Specialists, and Independent QA Reviewer" width="100%" />
</p>

Running parallel threads in **Codex Desktop** or **Claude Desktop** is great while you are actively coding at your desk—but LiftOff's built-in `Orchestrator -> Implementers -> QA Reviewer` mode ([`docs/MULTI_AGENT_TEAMS.md`](docs/MULTI_AGENT_TEAMS.md)) solves a fundamentally different problem:

| Dimension | Codex Desktop / Claude Desktop Sessions | **LiftOff Cloud Multi-Agent (`AGENT_MODE=team`)** |
|---|---|---|
| **Who drives the handoffs?** | **You** sit in the chair opening tabs, nudging threads, and keeping your laptop awake. | **Unattended 24/7:** An Orchestrator wakes up on schedule/trigger, delegates to specialists, runs QA review, and publishes while your laptop is closed. |
| **Cross-provider adversarial review** | Locked to **one** vendor per app (Claude subagents can't spawn Codex; Codex threads can't spawn open-source models). | **Mix subscriptions & open-source models per role (`agent/team.json`):** e.g. **Ollama (`Qwen`/`Llama`)** researches, **Codex** implements, and **Claude/Gemini** runs independent QA review. |
| **Per-role security sandboxes** | Broad tool permissions shared across an interactive session. | **Role-isolated:** Orchestrator & QA Reviewer run strictly `read-only`; each Implementer task gets an isolated sandbox directory, gated by Reviewer approval + secret scan. |
| **Crash & retry resilience** | If your laptop sleeps or step 4/5 errors out, orchestration state is lost. | **SQLite stage checkpoints:** Completed specialist tasks are cached; rejected drafts auto-loop for a 1-pass revision, and VM restarts resume right where they left off. |
| **Shared team audit trail** | Stuck inside one person's local desktop app history. | **Web Dashboard Execution Trace:** Teammates inspect the Orchestrator objective, specialist deliverable, and QA Reviewer verdict on every item (`/items/:id`). |

---

<a id="zero-github-quickstart"></a>
## 🚀 Not Technical? Start Right Inside Claude, Codex, or Gemini (Zero GitHub Required)

Users **never need a GitHub account, `git`, or `github.com`**—both installation and cloud deployment work directly from chat:

### 1. Pre-Install Once (Or Push Org-Wide in 60 Seconds)
- **Claude Team / Enterprise Admin Push (0 clicks for teammates):**
  - **In `claude.ai`:** Go to **Organization settings -> Plugins & skills -> Add -> Upload a skill** and drop in `cloud-agent-skill.zip` (or register this repo once public!).
  - **Or via MDM (`managed-settings.json`):** Deploy [`deploy/admin/claude-managed-settings.json`](deploy/admin/claude-managed-settings.json) to `/Library/Application Support/ClaudeCode/managed-settings.json` (or [`deploy/admin/mdm-install-fleet.sh`](deploy/admin/mdm-install-fleet.sh) for Claude + Codex + Gemini). Full steps in [`docs/ZERO_GITHUB_ROLLOUT.md`](docs/ZERO_GITHUB_ROLLOUT.md).
- **1-Command `npx` Skill Installer (Claude + Codex + Gemini CLI):**
  ```bash
  npx subscription-agent-starter install-skills
  ```
- **Then from ANY folder on your computer**, open Claude, Codex, or Gemini and just describe what you want:
  > *"Move my agent in this folder to run in the cloud every weekday at 8:30am, and give my team a private dashboard."*

### 2. Point-and-Click Web Browser Setup Wizard
Prefer clicking dropdowns and buttons in Safari or Chrome instead of chatting in a terminal?
```bash
npx subscription-agent-starter create ~/CloudAgents/my-agent
cd ~/CloudAgents/my-agent && npm run setup
```
Opens **`http://127.0.0.1:8080/setup`** where you can import a local folder in 1 click, choose your subscription (**Claude**, **Codex**, or **Gemini**), pick a schedule from a dropdown (*"Weekdays at 8:00 AM"*), run a practice test, and preview your dashboard.

---

<a id="deploy-anywhere"></a>
## 🌍 Deploy Anywhere — Zero Cloud or AI Vendor Lock-In

LiftOff uses **zero cloud-specific SDKs** and **zero runtime npm dependencies**. Your agent, SQLite database, storage adapter (`local`, `gcs`, or S3-compatible `s3`), and optional UI are completely portable across providers:

| Platform / Host | Turnkey Provisioning & Storage | One-Line Deploy |
|---|---|---|
| **Google Cloud Platform (GCP)** | Free-tier eligible `e2-micro` runner VM + private GCS backups + optional Cloud Run Google Sign-In (IAP) UI | `./deploy/provision-gcp.sh` |
| **DigitalOcean (Automated Droplet)** | Creates Ubuntu 24.04 Droplet via `doctl` or `DIGITALOCEAN_ACCESS_TOKEN` REST API + bootstraps systemd & UI | `./deploy/provision-digitalocean.sh` |
| **Cloudflare (R2 + Containers)** | Creates `$0` zero-egress R2 bucket + generates & deploys `wrangler.containers.toml` gated by Cloudflare Access | `./deploy/provision-cloudflare.sh` |
| **Fly.io (Machines + Tigris S3)** | Creates Fly App, provisions Tigris S3 (or Fly Volume), imports encrypted secrets, and deploys `fly.toml` | `./deploy/provision-fly.sh` |
| **AWS Lightsail (+ S3 & SSM)** | Creates `$3.50–$5/mo` Lightsail Ubuntu 24.04 instance + optional S3 bucket & SSM SecureString secrets | `./deploy/provision-lightsail.sh` |
| **Hetzner / Linode / Any SSH Linux VPS** | Deploys scheduled agent + trigger watcher + optional UI onto any existing Ubuntu/Debian server | `./deploy/deploy-ssh-vm.sh root@YOUR_SERVER_IP` |
| **Docker / Coolify / Portainer / Railway** | Portable container + Compose stack running the dashboard and trigger watcher anywhere Docker runs | `docker compose up -d --build` |

---

<a id="fleet-and-cost"></a>
## 💰 Manage Multiple Agents & Know Your Exact Cost (Zero Terminal Needed)

Running 2, 5, or 10 agents shouldn't multiply your server bill—or require terminal flags to see what you're spending (full guide in [`docs/FLEET_AND_COST.md`](docs/FLEET_AND_COST.md)):

### 1. Two Jargon-Free Ways for Non-Technical Users

- **Option A — Click Around in Your Web Dashboard (`Agents & Cost` Tab):**
  Open your private Web Dashboard and click **`Agents & Cost`** in the top bar:
  - See big, plain-English cards for **AI Token Bills (`$0.00/mo`)**, **Monthly Server Cost**, and **Spent So Far This Month**.
  - Click **Pause**, **Resume**, or **Remove** next to any agent in one click.
  - Fill in the 3-box **+ Add Another Autonomous Agent** form (with *"Put on my existing server for $0.00/mo extra cost"* checked by default!).
- **Option B — Just Ask in Plain English (From *Any* Folder):**
  Open Claude, Codex, or Gemini anywhere on your computer and say:
  - *"How much are my agents costing me right now?"* (or **`/cost`**)
  - *"Add a second agent called Churn Signal Radar that runs every hour on my same server so it doesn't cost extra."* (or **`/agents`**)
  - *"Pause my Morning Triage agent while I'm out next week."* (or **`/pause`**)
  - *"Remove my old Competitor Watch agent so I'm not paying for it."*

### 2. Smart Cost Protection Across *Every* Cloud Platform
- **`$0.00/mo` Extra When Packing Multiple Agents on One Server:** Each agent gets its own isolated folder and schedule timer, so running 3–5 agents on one `$4.50–$6.00/mo` DigitalOcean / Hetzner VPS or one Google Cloud VM adds **$0/mo** in server cost—and LiftOff never double-counts shared servers.
- **`$0.00/mo` Compute When Paused on Google Cloud:** Pausing an unshared GCP agent automatically stops the VM (`TERMINATED`) so compute drops to **`$0.00/mo`** while keeping 90-day SQLite memory and sign-ins intact.
- **Knows Every Platform Automatically:** Detects **GCP Always-Free Tier** (`$0.00/mo` `e2-micro` vs `$6.11/mo` standard), **DigitalOcean** (`$4–$6/mo`), **Hetzner** (`~$4.50/mo`), **AWS Lightsail** (`$3.50–$5/mo`), **Linode**, **Cloudflare R2 + Access Free Tier** (`$0.00/mo`), **Fly.io**, **Render/Railway**, and **Docker** (`$0.00/mo`)—plus estimates how much you saved vs. pay-per-token API bills.

<details>
<summary><strong>Developer CLI &amp; JSON API equivalents (optional)</strong></summary>

```bash
npm run agent:cost -- --fleet --live
npm run agent:fleet -- list
npm run agent:fleet -- add "Churn Signal Radar" --cli claude --schedule "Every hour" --share-host
npm run agent:fleet -- pause churn-signal-radar
npm run agent:fleet -- resume churn-signal-radar
npm run agent:fleet -- remove churn-signal-radar --cloud
# Or fetch JSON from the server: GET /api/cost
```
</details>

---

<a id="plain-english-commands"></a>
## 💬 Everyday Plain-English Commands

Once your agent is created, you never need cloud consoles or server commands—just ask in plain English or use a slash command:

| Command / Phrase | What LiftOff Does For You |
|---|---|
| **`/launch`** | Conversational wizard to build/import, test, and deploy your agent to the cloud. |
| **`/status`** | Checks cloud health, your schedule, recent logs, and gives you your live dashboard link. |
| **`/run-now`** | Triggers an immediate cloud run and summarizes what your agent found. |
| **`/agents` or *"Add another agent..."*** | Creates another agent (`$0` extra on the same server!), lists your fleet, removes agents, or adds/pauses team sub-agents. |
| **`/pause` or *"Pause my agent"*** | Pauses or resumes an agent's schedule (auto-stops unshared GCP VMs to drop compute cost to `$0/mo`). |
| **`/cost` or *"What does this cost?"*** | Shows current monthly & month-to-date infra cost across *any* cloud/VPS platform + estimated AI token savings. |
| **`/connect`** | Connects Slack, ClickUp, HubSpot, Linear, GitHub, Notion, webhooks—or imports a Claude Artifact with zero code changes. |
| **`/learn <rule>`** | Teaches your agent a new permanent rule, reviews self-improvement proposals, or compacts memory. |
| **`/switch-account`** | Switches from a personal account to a work/team account—or switches between **Claude**, **Codex**, and **Gemini**! |
| **`/share teammate@company.com`** | Grants (or revokes) Google Sign-In access to your private web dashboard. |
| **`/secrets`** | Safely saves or rotates Slack / ClickUp / Linear / GitHub keys in Secret Manager. |

---

<a id="under-the-hood"></a>
## ⚙️ Why Teams Love LiftOff Under the Hood

Inspired by production operations at **TNT Growth**, the friendly plain-English UX is backed by rigorous cloud engineering:

- <a id="subscription-only-billing"></a>🤖 **Subscriptions OR Open-Source Models ($0 Surprise API Bills):** Run headlessly via `claude -p`, `codex exec`, or `gemini -p` (with `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, `GOOGLE_API_KEY`, and `GOOGLE_GENAI_USE_VERTEXAI` **actively stripped** by default so runs strictly use flat-rate plans)—OR set `AGENT_CLI="ollama"`, `"openai-compat"` (`vLLM`, `LM Studio`, `llama.cpp`, `OpenRouter`), or `"opencode"` to run **Llama, Qwen, DeepSeek, Gemma, Mistral**, or any custom model endpoint!
- 🤝 **Three Execution Topologies (`AGENT_MODE`):**
  1. **Workspace / Skill Agents (`workspace`):** Drop in `CLAUDE.md`, `AGENTS.md`, `GEMINI.md`, skills, `.mcp.json`, and scripts (`npm run agent:import -- ~/my-folder`).
  2. **Structured Pipeline + Executive Briefing (`pipeline` / `hybrid`):** Collect external signals, evaluate batches in a `read-only` sandbox with strict JSON Schemas, cache unchanged items by canonical SHA-256 in SQLite, and auto-retry validation failures once.
  3. **Multi-Agent Teams (`team` — `agent/team.json`):** Autonomous `Orchestrator -> Implementers -> Independent QA Reviewer` pipeline with isolated per-task sandboxes, automatic revision loops, and optional cross-provider mixing (`claude` + `codex` + `gemini`).
- <a id="memory-and-self-improvement"></a>🧠 **Persistent Context Compaction & Self-Improvement (`src/agent/memory.ts`):** Maintains bounded cross-run memory (auto-compacted when entries grow past threshold and synced to `agent/workspace/.memory/MEMORY.md`), learns automatically from dashboard human overrides, and supports both **1-click human-approved rule proposals (`propose`)** and **opt-in autonomous self-editing (`autonomous`)** on `/memory`.
- <a id="crash-proof-recovery"></a>🛡️ **Crash-Proof Recovery & Zero Re-Login:** Mid-run `step_cache` checkpoints survive VM reboots (`Restart=on-failure`), and **Claude, Codex, and Gemini** OAuth sessions are all backed up encrypted in Secret Manager so even replacing the VM never loses context or requires signing in again.
- <a id="optional-team-dashboard"></a>📊 **Optional, Portable UI:** Run the built-in dashboard + JSON API on **GCP Cloud Run behind Identity-Aware Proxy (IAP)**, host it anywhere else (**Cloudflare, DigitalOcean, Fly.io, Render, Railway, Docker**, or a custom **Vercel/Next.js** frontend), or set `UI_ENABLED=false` for a pure headless runner.

```mermaid
flowchart LR
  USER["Plain English (/launch or Browser Wizard)"] --> REPO["Local Project or GitHub Repo"]
  SRC["External Sources (Slack / ClickUp / GitHub / APIs)"] --> VM["Runner VM (systemd Timer + Trigger Watcher)"]
  SUB["Subscription CLI (Claude / Codex / Gemini)"] --> VM
  SEC["Secret Manager -> RAM tmpfs (/run/agent)"] --> VM
  VM -->|"WAL + VACUUM INTO + Secret Scan"| DB["Embedded SQLite (agent.db)"]
  DB <-->|"Conditional Sync + 90d Backups + Annotations"| OBJ["Object Storage (GCS / S3 / R2 / Local)"]
  OBJ <-->|"Stateless Read + Append-Only Events"| UI["Optional Web UI & JSON API (Cloud Run / Cloudflare / Any)"]
```

---

<a id="roadmap"></a>
## 🗺️ Roadmap

- [x] **Automated API Provisioners (`doctl` / API & Cloudflare):** Shipped! 1-command Droplet creation ([`deploy/provision-digitalocean.sh`](deploy/provision-digitalocean.sh)) and Cloudflare R2 + Containers provisioning ([`deploy/provision-cloudflare.sh`](deploy/provision-cloudflare.sh)).
- [x] **Native Fly.io & AWS Lightsail CLI Provisioners:** Shipped! Automated `flyctl` Machine + Tigris S3 setup ([`deploy/provision-fly.sh`](deploy/provision-fly.sh)) and 1-command AWS Lightsail + S3 + SSM setup ([`deploy/provision-lightsail.sh`](deploy/provision-lightsail.sh)).
- [x] **Zero-Code Connectors, Alerts & Drop-In Artifact Hosting:** Shipped! Built-in adapters for GitHub, Jira, Linear, Microsoft Teams, Slack, Notion MCP, ClickUp, HubSpot, REST JSON feeds, webhooks, and zero-build `.html`/`.jsx` Artifacts.
- [x] **Enterprise & GTM Connectors, Read-Only SQL, Signed Webhooks & Local MCP Sync:** Shipped! Native **Clay**, **Gmail/Google Workspace**, **Microsoft 365/Outlook**, **Zendesk**, **ServiceNow**, read-only **Postgres/MySQL/SQLite** pollers, cryptographic inbound webhook verification (`HMAC-SHA256` / Slack `v0=` / Stripe `v1=`), and 1-click local Claude/Codex MCP sharing (`sync-local`).

---

<a id="developer-cli"></a>
## 🛠️ Developer CLI Quickstart

> **Prerequisites:** Node.js **`>= 22.13.0`** (Node 24 LTS recommended).

```bash
# Point-and-click browser setup wizard:
npm run setup

# Or CLI workflow:
npm run agent:init
npm run agent:doctor
AGENT_CLI=mock npm run agent:run
npm run agent:serve
```

| Command | Description |
|---|---|
| `npm run setup` | Opens the local point-and-click Setup Wizard (`http://127.0.0.1:8080/setup`). |
| `npm run agent:fleet -- <cmd>` | Fleet & sub-agent manager (`list`, `add --share-host`, `pause`, `resume`, `remove`, `add-role`, `pause-role`). |
| `npm run agent:cost` | Cross-platform monthly & month-to-date infra cost report (`--fleet`, `--live`, `--json`). |
| `npm run agent:mcp-install` | 1-click connects Claude Desktop, Claude Code, Codex & Gemini to your pre-analyzed SQLite brain. |
| `npm run agent:connect -- <p>` | Adds a zero-code connector, Slack/webhook digest, or MCP server (`agent/connectors.json` / `.mcp.json`). |
| `npm run agent:artifact -- <f>` | Hosts an existing `.html` or `.jsx`/`.tsx` Claude Artifact live at `/` with SQLite data & saved notes. |
| `npm run agent:import -- <dir>` | Copies an existing local agent folder into `agent/workspace/` (skipping `.env`/keys). |
| `npm run agent:cloud -- <cmd>` | Zero-console helpers (`preflight`, `deploy`, `switch-account`, `status`, `run-now`, `logs`, `share`, `revoke`, `add-secret`). |
| `npm run agent:init` | Creates `agent.config.env` and `.env` from templates. |
| `npm run agent:doctor` | Verifies Node `node:sqlite`, subscription login, API-key isolation, and storage connectivity. |
| `npm run agent:run` | Runs `sync -> collect -> evaluate -> workspace -> gates -> publish` (`--cli`, `--mode`, `--dry-run`). |
| `npm run agent:serve` | Starts the stateless HTTP dashboard and JSON API server (`/`, `/items`, `/memory`, `/api/status`, `/healthz`). |
| `./deploy/provision-gcp.sh` | Idempotent GCP setup (`--no-ui` supported; auto-wires GitHub Actions variables if using GitHub). |
| `./deploy/connect-subscription.sh` | Browser sign-in & account-switching bridge (`--cli claude\|codex\|gemini --switch`). |

---

<a id="docs-index"></a>
## 📚 Documentation Index

| Guide | What It Covers |
|---|---|
| [`docs/ZERO_GITHUB_ROLLOUT.md`](docs/ZERO_GITHUB_ROLLOUT.md) | Click-by-click guide to pre-install on your Claude Org (`claude.ai` or `managed-settings.json`), MDM, or `npx`. |
| [`docs/MULTIPLAYER.md`](docs/MULTIPLAYER.md) | Browser-first team invites (`Editor` vs. `Viewer`), `@teammate` assignments, Shared Playbook, & Shared View Studio. |
| [`docs/FLEET_AND_COST.md`](docs/FLEET_AND_COST.md) | Adding, co-hosting (`$0` extra), pausing, & removing agents + cross-platform `/cost` tracking. |
| [`docs/CONNECTORS_AND_ARTIFACTS.md`](docs/CONNECTORS_AND_ARTIFACTS.md) | Zero-code connectors (Slack, ClickUp, HubSpot, Linear, Notion, webhooks) & migrating daily Claude Artifacts. |
| [`docs/MULTI_AGENT_TEAMS.md`](docs/MULTI_AGENT_TEAMS.md) | Configuring `Orchestrator -> Implementers -> Reviewer` teams and mixing Claude, Codex, and Gemini per role. |
| [`docs/SUBSCRIPTIONS_AND_SWITCHING.md`](docs/SUBSCRIPTIONS_AND_SWITCHING.md) | How subscription-only billing blocks API charges & how to switch accounts/providers in 1 step. |
| [`ONBOARDING.md`](ONBOARDING.md) | Conversational plain-English onboarding playbook used by `/launch`, Claude, Codex, and Gemini. |
| [`docs/MIGRATING.md`](docs/MIGRATING.md) | Detailed guide for migrating workspace/skill agents and data-pipeline agents. |
| [`docs/GCP_OPERATIONS.md`](docs/GCP_OPERATIONS.md) | Complete GCP resource inventory, IAM, `tmpfs` secrets, IAP, Cloudflare domains, and SQLite restores. |
| [`docs/UI_DEPLOYMENT.md`](docs/UI_DEPLOYMENT.md) | Running with no UI, deploying on GCP Cloud Run + IAP, hosting on DigitalOcean/Fly/Render via S3/R2, or Vercel APIs. |
| [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) | Security gates, API-key stripping, SHA-256 caching, and SQLite concurrency design. |
