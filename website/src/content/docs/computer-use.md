---
title: Computer-Use Browser Agents
description: Inspect legacy web portals with no API inside an isolated read-only Xvfb and Chromium sandbox, with Reply-to-Approve gates on every spend or form action.
---

Many high-value business systems still have no REST API, GraphQL endpoint, or webhook export: legacy regional ad networks, partner call-tracking portals, telecom and carrier billing dashboards, and vendor invoice portals.

LiftOff runs **Computer-Use Browser Agents** (`src/agent/computer-use.ts`) inside an isolated `Xvfb` (`1280x800`, `-nolisten tcp`) and headless **Chromium / Playwright** sandbox on your cloud VM. Read-only inspection runs unattended on schedule, while any click or form action that could spend money or submit changes is intercepted before touching the page and staged in `/actions` for human **Reply-to-Approve**.

## Start in plain English (no terminal required)

Paste any of these prompts into **Claude Desktop**, **Claude Code**, **OpenAI Codex**, or **Gemini CLI**:

- *"Install @tntgrowth/liftoff, start from the Portal & No-API Browser Agent recipe, and show me a read-only preview."*
- *"Check https://portal.vendor.example/billing every weekday at 7am in a read-only browser, extract open invoices into SQLite, and ask me in Slack before clicking any form or spend button."*
- *"Use local Qwen 2.5 VL on my cloud VM to inspect my legacy ad portal, and warn me first if my free VM needs more RAM."*

## Multi-runtime CLI quickstart

Every command works across **Node.js (`npx`)**, **Python (`uvx`)**, **Go**, and **Rust**:

```bash
# 1. Start from the built-in Portal & No-API Browser Agent recipe and run a dry-run preview:
npx --yes @tntgrowth/liftoff recipes apply portal-browser-ops
npx --yes @tntgrowth/liftoff preview

# Python / Go / Rust equivalents:
uvx --from git+https://github.com/tntengineering/liftoff liftoff recipes apply portal-browser-ops
go run github.com/tntengineering/liftoff/cmd/liftoff@latest recipes apply portal-browser-ops
liftoff recipes apply portal-browser-ops
```

```bash
# 2. Check Xvfb + Chromium + Playwright readiness (or install packages on your VM):
liftoff computer-use check
liftoff computer-use install --vision qwen2.5-vl:3b

# 3. Run an immediate read-only browser inspection:
liftoff computer-use run \
  --url "https://portal.vendor.example/billing" \
  --goal "Extract open invoice balances and campaign spend rows without submitting forms." \
  --vision claude \
  --max-steps 6

# 4. Wire the portal as a scheduled inbound source in agent/connectors.json:
liftoff connect computer-use \
  --url "https://portal.vendor.example/billing" \
  --goal "Extract open invoice balances and alert banners." \
  --vision qwen2.5-vl:3b
```

## Vision planner options

| Vision engine (`--vision`) | How it runs | Best fit |
|---|---|---|
| `claude` | Uses your flat-rate Claude subscription login (`ANTHROPIC_API_KEY` stripped by default) | Complex multi-tab vendor portals and dense tables |
| `gemini` | Uses your Google Gemini CLI login (`GEMINI_API_KEY` stripped by default) | Fast layout grounding and long DOM + screenshot context |
| `qwen2.5-vl:3b` | Local open-weight vision model on loopback Ollama (`127.0.0.1:11434`, `$0` token bills) | Private portals where screenshots stay 100% on your VM |
| `ollama:<tag>` | Any self-hosted vision model tag pulled onto your VM | Custom open-weight visual QA workflows |

Before installing `qwen2.5-vl:3b` or another local vision model, LiftOff checks available VM RAM (`OpenModelRamFailsafeError`). If a 1 GB `$0.00/mo` free-tier VM lacks headroom for vision weights, LiftOff pauses and prints the exact monthly price delta before resizing anything, or lets you switch to `--vision claude` or `--vision gemini` on the existing `$0` VM.

## Read-only sandbox & Reply-to-Approve safety gates

Computer-use runs pass through five built-in isolation boundaries:

1. **Read-only steps execute automatically:** `navigate`, `screenshot`, `extract_text`, `scroll`, `wait`, and `hover` run inside `Xvfb` + Chromium and save extracted structured rows to `agent.db` (deduplicated by SHA-256 in `step_cache`).
2. **Spend and form mutations stop at `/actions`:** `classifyComputerUseStep()` inspects every planned `click`, `fill`, `press_key`, and `submit_form` step before Playwright executes it. Any form submission, text entry, `Enter` keypress, or click targeting labels such as *Purchase*, *Upgrade*, *Pay*, *Approve*, *Delete*, *Save*, or *Submit* is blocked from executing live and written as a pending staged action (`computer_use_action`) in SQLite.
3. **Approve from Slack, Teams, Email, or `/team`:** Teammates review the screenshot hash, target selector, and rationale, then reply `"Approve act-..."` in Slack or Microsoft Teams (verified via HMAC at `POST /api/webhooks/reply`) or click **Approve** in `/team`.
4. **Control-plane secret stripping:** `buildBrowserSandboxEnv()` strips `CLAUDE_CODE_OAUTH_TOKEN`, `UI_AUTH_TOKEN`, `SLACK_BOT_TOKEN`, webhook signing secrets, and pay-per-token API keys from the Chromium child process environment.
5. **SSRF and private-network firewall:** `assertSafeExternalUrl()` blocks `file://`, `javascript:`, cloud instance metadata (`169.254.169.254`, `metadata.google.internal`), RFC1918 private LANs, and loopback daemon ports (`127.0.0.1:11434`) on both initial URLs and mid-session redirects.
