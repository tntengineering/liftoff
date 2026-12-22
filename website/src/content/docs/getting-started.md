---
title: Quickstart & onboarding
description: Launch a cloud agent from Claude Desktop, Codex, Claude Code, Gemini CLI, the interactive terminal wizard, or the local Setup Studio without needing a GitHub account.
---

Setting up a scheduled cloud agent usually stalls on cloud IAM roles, `.env` credential files, and fear that an untested bot will post noisy alerts to a live team channel. Use this guide when you want to go from zero to a safe, read-only or shadow-mode cloud agent in a few minutes using either plain-English chat or one terminal command, with zero GitHub account or YAML editing required.

## 1. Launch from chat or the interactive terminal wizard

When you are starting fresh and do not want to memorize CLI flags, you can either paste one sentence into your AI assistant or run LiftOff's zero-dependency arrow-key terminal wizard (`npx --yes @tntgrowth/liftoff@latest`). Both paths scaffold your project, wire local MCP tools, and let you preview results before turning on a schedule.

**Plain-English Chat Prompt (paste into Claude, Codex, Gemini, Antigravity, or Cursor):**

```text
Install @tntgrowth/liftoff and walk me through creating a 24/7 cloud agent one plain-English question at a time. Start in silent Shadow Mode on a $0.00/mo free-tier host.
```

**Interactive terminal launcher & multi-runtime installers:**

Running `@tntgrowth/liftoff@latest` with no arguments inside a terminal automatically opens the interactive arrow-key launcher (`liftoff wizard`). You can also install via Python, Go, Rust, or `curl`:

```bash
# Interactive arrow-key launcher (Node.js >= 22.13, built-in node:sqlite + full UI & 41-tool MCP):
npx --yes @tntgrowth/liftoff@latest

# Or bootstrap a named project directly in any of LiftOff's 4 zero-dependency runtimes:
npx --yes @tntgrowth/liftoff@latest bootstrap "My Cloud Agent"
uvx --from git+https://github.com/tntengineering/liftoff liftoff bootstrap "My Cloud Agent"
go install github.com/tntengineering/liftoff/cmd/liftoff@latest && liftoff bootstrap "My Cloud Agent"
cargo install --git https://github.com/tntengineering/liftoff && liftoff bootstrap "My Cloud Agent"

# Universal shell installer (auto-detects Node, Python, Go, or Rust):
curl -fsSL https://tntengineering.github.io/liftoff/install.sh | bash -s -- "My Cloud Agent"
```

```text
+  LiftOff Cloud Agent Launcher
|
*  What should this agent watch or handle?
|  [*] Starter Recipe (12 ready-made templates)
|  [ ] Import an existing local folder or script
|  [ ] Standalone VM + Open-Weight Model (add sources later)
+  Selected: Morning VIP Inbox -> Shadow Mode armed ($0.00/mo Free-Tier Guard active)
```

## 2. Install the Unified Claude + Codex Plugin (`liftoff plugin install`)

Installing slash commands, skills, and MCP server configs one tool at a time leaves Claude Desktop, Claude Code, and OpenAI Codex out of sync. Run `liftoff plugin install` when you want a single verified package (`plugins/cloud-agent/`) to wire all 14 LiftOff skills and all 41 MCP tools across Anthropic (`.claude-plugin`) and OpenAI Codex / ChatGPT (`agent-plugins.org` v1.0.0) simultaneously.

**Plain-English Chat Prompt:**

```text
Install LiftOff's unified plugin bundle across both Claude and OpenAI Codex on my machine, and verify the SHA-256 manifest parity.
```

**CLI commands + sample output:**

```bash
# Install the unified plugin + 14 skills + 41-tool MCP server into Claude & OpenAI Codex:
npx --yes @tntgrowth/liftoff@latest plugin install

# Optional: target one client family (--target claude|codex|all) or verify SHA-256 digests:
npx --yes @tntgrowth/liftoff@latest plugin verify
```

```text
[OK] Verified cloud-agent plugin (14 skills, MCP wired, platforms: claude, codex)
[OK] Installed Claude plugin & global skills + OpenAI Codex marketplace entry
[OK] Registered local LiftOff MCP server across detected AI harnesses
```

## 3. Enroll teammates in Managed Team Guardrails (`liftoff guard enroll`)

Giving marketers, analysts, or operations leads full coding-agent access without boundaries risks accidental edits to `main`, destructive shell commands, or unreviewed budget changes. Use `liftoff guard enroll` before handing an AI workspace to teammates so every session runs inside an isolated `liftoff/draft/*` worktree with real-time `PreToolUse` safety checks and automatic `Stop` deliverable snapshots.

Available role profiles (`--role`): `marketer`, `analyst`, `operator`, and `builder`.

**Plain-English Chat Prompt:**

```text
Enroll cate@company.com into LiftOff's marketer guardrails so her Claude and Codex sessions work in an isolated draft branch, block destructive commands, stage live spend or CMS publishes for approval, and auto-save deliverables when she closes a session.
```

**CLI commands + sample output:**

```bash
# Enroll a marketer, analyst, operator, or builder into PreToolUse + Stop guardrails:
npx --yes @tntgrowth/liftoff@latest guard enroll --role marketer --user cate@company.com

# Inspect enrolled seats, blocked calls, staged approvals, and protected snapshots:
npx --yes @tntgrowth/liftoff@latest guard ledger
```

```text
[OK] Enrolled Managed Team Guardrails (role=marketer, user=cate@company.com):
  - Policy file:     .agent-data/org-guardrails.json
  - Claude hooks:    .claude/settings.local.json (PreToolUse + Stop)
  - Isolated work:   .agent-data/sandboxes/cate-company-com (branch liftoff/draft/cate-company-com)
```

## 4. Stage website, CMS & spreadsheet edits safely (`liftoff staging`)

Code repositories have pull requests, but WordPress pages, Webflow sites, Shopify storefronts, HubSpot CMS pages, Notion docs, and Google Sheets normally change live production immediately. Use `liftoff staging` whenever an agent or marketer proposes updates to a CMS page, storefront, or spreadsheet: LiftOff backs up the live baseline, rewrites live-publish flags into an isolated draft twin, checks for broken links or overwritten spreadsheet formulas, renders a side-by-side preview, and supports 1-click `promote` or `undo`.

Supported `--provider` values: `wordpress`, `webflow`, `shopify`, `hubspot-cms`, `ghost`, `contentful`, `strapi`, `notion`, `sheets`, and `generic-cms`.

**Plain-English Chat Prompt:**

```text
Stage our updated Q4 enterprise headline on https://cms.acme.com/wp-json/wp/v2/pages/42 as a draft staging twin first. Run pre-publish QA for broken links or placeholders, show me the plain-English impact receipt, and wait for my approval before promoting live.
```

**CLI commands + sample output:**

```bash
# 1. Capture live baseline, run Pre-Publish QA, and stage an isolated draft twin:
npx --yes @tntgrowth/liftoff@latest staging stage \
  --provider wordpress \
  --url "https://cms.acme.com/wp-json/wp/v2/pages/42" \
  --auth-env WORDPRESS_AUTH_TOKEN \
  --title "Pricing Page Q4 Refresh" \
  --payload '{"title":"Enterprise Pricing","status":"publish"}'

# 2. Inspect pending draft twins, promote after review, or revert to the saved baseline:
npx --yes @tntgrowth/liftoff@latest staging list
npx --yes @tntgrowth/liftoff@latest staging preview act-stg-104
npx --yes @tntgrowth/liftoff@latest staging promote act-stg-104
npx --yes @tntgrowth/liftoff@latest staging undo act-stg-104
```

```text
[OK] Created Draft Staging Twin twin-8f2a19 (action: act-stg-104, provider: wordpress)
  - Live publish intercepted -> rewritten to isolated draft (status="draft")
  - Pre-Publish QA: PASS (0 critical, 0 warnings; live baseline saved for 1-click undo)
  - Visual Before/After Preview: http://127.0.0.1:8080/actions/act-stg-104/preview
```

## 5. Start silently with the Trust Graduation Dial (`liftoff trust`)

Turning on automated Slack digests or external webhook writes on day one erodes team confidence if the rubric still needs tuning. Use the 3-Stage Trust Graduation Dial (`shadow -> approval -> autopilot`) whenever you launch a new agent: start in silent **Shadow Mode**, score 10+ items across 3+ runs until human agreement reaches 90%+, then graduate to **Approval Required** and finally **Guardrailed Autopilot**.

**Plain-English Chat Prompt:**

```text
Put this agent into silent Shadow Mode so zero Slack digests or external actions fire yet. Show me our current Trust Graduation Dial readiness score.
```

**CLI commands + sample output:**

```bash
# Start in silent Shadow Mode (holds all outbound digests and external actions):
npx --yes @tntgrowth/liftoff@latest trust set shadow

# Record human match/mismatch reviews on evaluated items and check graduation readiness:
npx --yes @tntgrowth/liftoff@latest trust review item-101 --verdict match
npx --yes @tntgrowth/liftoff@latest trust status

# Graduate once 10+ reviewed items across 3+ runs hit 90%+ agreement:
npx --yes @tntgrowth/liftoff@latest trust set approval
```

```text
Trust Graduation Dial: Shadow Mode (Silent)
Status: 1/10 items matched human review across 1 shadow run (100%): need 9 more reviewed items and 2 more distinct runs to graduate to Approval Required.
```

## 6. Starter Recipes & read-only Practice Preview Card

When you want a proven starting rubric instead of a blank page, pick one of 12 built-in Starter Recipes across marketing, cross-channel ad ops, revenue, support, engineering, and no-API web portals (`ad-spend-guard`, `synter-cross-channel-ads`, `call-lead-scorer`, `landing-page-qa`, `creative-search-audit`, `inbox-vip`, `lead-router`, `sla-watchdog`, `web-competitor`, `revenue-health`, `pr-incident-triage`, or `portal-browser-ops`) and inspect a read-only **Practice Preview Card** before scheduling runs.

**Plain-English Chat Prompt:**

```text
Apply the Synter Cross-Channel Ad Ops starter recipe and show me a read-only Practice Preview Card with sample findings and monthly infrastructure cost before enabling any schedule.
```

**CLI commands + sample output:**

```bash
# Browse all 12 Starter Recipes, apply one, and render a read-only Practice Preview Card:
liftoff recipes
liftoff recipes apply synter-cross-channel-ads
liftoff preview
```

```text
[OK] Applied recipe: synter-cross-channel-ads (Synter Cross-Channel Ad Ops)
Practice Preview (100% read-only): 3 sample items evaluated | Infra cost: $0.00/mo | API token bill: $0.00
```

## Everyday plain-English commands vs CLI shortcuts

Once your project is initialized, every daily task works either by asking in natural language or running a single CLI / slash command:

| Goal | Plain-English Chat Prompt | Slash / CLI command |
|---|---|---|
| Import a multi-agent Blueprint | *"Import the Paid Media Command Desk blueprint onto one $0.00/mo VM."* | `liftoff blueprint import paid-media-command-desk` |
| Configure schedule or rubric | *"Run every weekday at 8:00 AM ET and flag P1 support escalations."* | `liftoff_configure_agent` (MCP) |
| Reply to approve, undo, or teach | *"Approve act-104"*, *"Undo act-104"*, or *"Learn: Ignore staging alerts"* | `liftoff reply "Undo act-104"` |
| Backtest a rule on 7 days of history | *"Replay 'Ignore weekend variance under $40' on the past 7 days first."* | `liftoff replay --rule "..." --days 7` |
| Set up multi-seat failover | *"When Seat 1 hits its limit, cascade to Seat 2, then Codex, then Gemini."* | `liftoff accounts chain "claude:seat1,claude:seat2,codex,gemini"` |
| Add a co-hosted agent (`$0` extra) | *"Add Churn Signal Radar on my existing server running every hour."* | `liftoff agents add "Churn Signal Radar" --share-host` |
| Check monthly server spend | *"How much are my cloud agents costing me right now?"* | `liftoff cost --fleet` |
| Connect Browser OAuth or URLs | *"Connect Slack and HubSpot via Browser OAuth, and watch https://competitor.com/pricing."* | `liftoff auth slack` / `liftoff connect web-diff --target https://competitor.com/pricing` |
| Inspect a portal with no API | *"Inspect our vendor billing portal in a read-only headless browser."* | `liftoff computer-use run --url https://portal.vendor.com` |
| Share a client-safe briefing link | *"Create a 7-day read-only link scoped strictly to Acme Corp."* | `liftoff share-link create --client acme` |
| Generate a VM handoff card | *"Print the VM handoff card and copy-paste prompt for owner/repo."* | `liftoff handoff --repo owner/repo --copy` |

## Optional local Setup Studio (`http://127.0.0.1:8080/setup`)

When you prefer point-and-click form controls on your own machine before deploying, start the local-only Setup Studio (bound strictly to `127.0.0.1` and disabled on production servers). Every setting in `/setup` writes to the same `agent.config.env`, `agent/RUBRIC.md`, and `agent/connectors.json` files managed from chat.

**Plain-English Chat Prompt:**

```text
Open the local Setup Studio on 127.0.0.1 so I can review my rubric and connectors in a browser before deploying.
```

**CLI command:**

```bash
cd ~/CloudAgents/my-cloud-agent && liftoff setup
```

<div class="liftoff-themed-diagram">
  <img class="diagram-light" src="/liftoff/assets/setup-wizard-preview.svg" alt="LiftOff local Setup Studio Console at http://127.0.0.1:8080/setup" width="1200" height="560" />
  <img class="diagram-dark" src="/liftoff/assets/setup-wizard-preview-dark.svg" alt="LiftOff local Setup Studio Console at http://127.0.0.1:8080/setup" width="1200" height="560" />
</div>

## Deploy to any cloud host (`$0.00/mo` Free-Tier Guard armed)

Use `liftoff deploy -c <cloud>` when you are ready to move your agent off your laptop onto an unattended host. LiftOff defaults to `$0.00/mo` Always-Free tiers where available and halts with an exact monthly dollar estimate unless you explicitly pass `--allow-paid`.

**Plain-English Chat Prompt:**

```text
Deploy my agent to Google Cloud on the $0.00/mo Always-Free tier with alerts suppressed in Shadow Mode, connect my Claude subscription, and print the VM handoff card.
```

**CLI commands across clouds:**

| Platform | Unified CLI command (`$0.00/mo` Free-Tier Guard armed) |
|---|---|
| **Google Cloud Platform (GCP)** | `liftoff deploy -c gcp --connect-subscription` |
| **Cloudflare (R2 + Zero Trust Access)** | `liftoff deploy -c cloudflare` |
| **AWS (Lightsail + S3)** | `liftoff deploy -c aws` |
| **Microsoft Azure (`Standard_B1s`)** | `liftoff deploy -c azure` |
| **DigitalOcean** | `liftoff deploy -c digitalocean --allow-paid` |
| **Linode (Akamai Cloud)** | `liftoff deploy -c linode --allow-paid` |
| **Fly.io (Machines + Tigris S3)** | `liftoff deploy -c fly --allow-paid` |
| **Hetzner Cloud / Any SSH VPS** | `liftoff deploy -c hetzner --allow-paid` |
| **Docker Compose** | `liftoff deploy -c docker` |
