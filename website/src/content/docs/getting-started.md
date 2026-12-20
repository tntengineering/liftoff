---
title: Quickstart & onboarding
description: Launch a cloud agent from Claude Desktop, Codex, Claude Code, Gemini CLI, or the optional local Setup Studio without needing a GitHub account.
---

Every setup and management step in LiftOff works in plain English inside **Claude Desktop**, **Codex**, **Claude Code**, or **Gemini CLI**. No `git` setup, YAML editing, or browser wizard is required.

## Paste into Claude, Codex, or Gemini

Paste into your AI client (Claude Desktop, Codex, Claude Code, or Gemini CLI):

```text
Install LiftOff (github.com/tntengineering/liftoff) and create a 24/7 cloud agent for me.
```

## Or install from your terminal (Node, Python, Go, Rust, or curl)

LiftOff ships zero-dependency runtimes in **Node.js**, **Python**, **Go**, and **Rust**. Pick whichever toolchain you already have installed:

```bash
# Node.js (>= 22.13, built-in node:sqlite + full UI & MCP server)
npx --yes @tntgrowth/liftoff bootstrap "My Cloud Agent"

# Python (>= 3.10, stdlib sqlite3)
uvx --from git+https://github.com/tntengineering/liftoff liftoff bootstrap "My Cloud Agent"

# Go (>= 1.22, ~4 MB static binary + low-RAM VM trigger daemon)
go install github.com/tntengineering/liftoff/cmd/liftoff@latest && liftoff bootstrap "My Cloud Agent"

# Rust (zero external crates, native std binary)
cargo install --git https://github.com/tntengineering/liftoff && liftoff bootstrap "My Cloud Agent"

# Universal shell installer (auto-detects Node, Python, Go, or Rust)
curl -fsSL https://raw.githubusercontent.com/tntengineering/liftoff/main/install.sh | bash -s -- "My Cloud Agent"
```

## Plain-English commands

Once installed, manage everything conversationally or with slash commands:

| Goal | What to say in chat | Slash / CLI command |
|---|---|---|
| Pick a ready-made Starter Recipe | *"Start from the Morning VIP Inbox or Website Competitor Watcher recipe."* | `liftoff recipes` |
| Import or export a multi-agent Blueprint | *"Import the Paid Media Command Desk blueprint onto one $0.00/mo VM."* | `liftoff blueprint import paid-media-command-desk` |
| Run a safe read-only Practice Preview | *"Show me a practice preview card before turning on my daily schedule."* | `liftoff preview` |
| Create or deploy an agent | *"Create a cloud agent that checks Zendesk and Jira every weekday at 8am."* | `/launch` |
| Configure schedule or rules | *"Change my schedule to every hour and disable the web dashboard."* | `liftoff_configure_agent` (MCP) |
| Reply to approve, undo, assign, or teach | *"Approve act-104"*, *"Undo act-104"*, or *"Learn: Always ignore staging alerts"* | `liftoff reply "Undo act-104"` |
| Backtest a rule on 7 days of history | *"Replay 'Ignore weekend variance under $40' on the past 7 days before saving."* | `liftoff replay --rule "..." --days 7` |
| Migrate clouds or check 7-day ROI | *"Move my agent to Cloudflare R2 and show my 7-day ROI ledger."* | `liftoff migrate-host -c cloudflare` / `liftoff roi --days 7` |
| Set up backup accounts | *"When Seat 1 hits its limit, cascade to Seat 2, then Seat 3, then Claude."* | `/switch-account` |
| Add a co-hosted agent (`$0` extra) | *"Add Churn Signal Radar on my existing server running every hour."* | `/agents` |
| Check monthly server spend | *"How much are my agents costing me right now?"* | `/cost` |
| Pause or resume an agent | *"Pause my Morning Triage agent while I am out next week."* | `/pause` |
| Connect Browser OAuth, APIs, or URLs | *"Connect Slack and Gmail via Browser OAuth, and watch https://competitor.com/pricing."* | `liftoff auth slack` / `/connect` |
| Inspect a portal with no API | *"Start from Portal & No-API Browser Agent and inspect my vendor billing portal in read-only mode."* | `liftoff computer-use run` |
| Share with teammates | *"Give alex@company.com Editor access and leadership Viewer access."* | `/share` |
| Trigger an immediate run | *"Run my cloud agent right now."* | `/run-now` |

## 1-click Starter Recipes & Practice Preview Card

Not sure what rubric or connectors to start with? Pick one of 12 built-in plain-English Starter Recipes across marketing, cross-channel ad-ops, revenue, support, engineering, and no-API web portals (`ad-spend-guard`, `synter-cross-channel-ads`, `call-lead-scorer`, `landing-page-qa`, `creative-search-audit`, `inbox-vip`, `lead-router`, `sla-watchdog`, `web-competitor`, `revenue-health`, `pr-incident-triage`, or `portal-browser-ops`) and inspect a 100% read-only **Practice Preview Card** before turning on a 24/7 schedule:

```bash
# Browse all 12 plain-English Starter Recipes:
liftoff recipes

# Apply a recipe and inspect tomorrow's sample digest + $0.00/mo cost preview:
liftoff recipes apply synter-cross-channel-ads
liftoff recipes apply portal-browser-ops
liftoff preview
```

## Optional local Setup Studio (`http://127.0.0.1:8080/setup`)

Prefer configuring settings in a browser window? Start the local-only Setup Studio (`127.0.0.1`, disabled in production):

```bash
cd ~/CloudAgents/my-cloud-agent && liftoff setup
```

<div class="liftoff-themed-diagram">
  <img class="diagram-light" src="/liftoff/assets/setup-wizard-preview.svg" alt="LiftOff local Setup Studio Console at http://127.0.0.1:8080/setup" width="1200" height="560" />
  <img class="diagram-dark" src="/liftoff/assets/setup-wizard-preview-dark.svg" alt="LiftOff local Setup Studio Console at http://127.0.0.1:8080/setup" width="1200" height="560" />
</div>

Every control in `/setup` writes to the same `agent.config.env`, `agent/RUBRIC.md`, and `agent/connectors.json` files managed by `liftoff_configure_agent` in chat.

## Deploy to any cloud host

| Platform | Unified CLI command (`$0/mo` Free-Tier Guard armed) |
|---|---|
| **Google Cloud Platform (GCP)** | `liftoff deploy -c gcp` |
| **Cloudflare (R2 + Zero Trust Access)** | `liftoff deploy -c cloudflare` |
| **AWS (Lightsail + S3)** | `liftoff deploy -c aws` |
| **Microsoft Azure** | `liftoff deploy -c azure` |
| **DigitalOcean** | `liftoff deploy -c digitalocean --allow-paid` |
| **Linode (Akamai Cloud)** | `liftoff deploy -c linode --allow-paid` |
| **Fly.io (Machines + Tigris S3)** | `liftoff deploy -c fly --allow-paid` |
| **Hetzner Cloud / Any SSH VPS** | `liftoff deploy -c hetzner --allow-paid` |
| **Docker Compose** | `liftoff deploy -c docker` |
