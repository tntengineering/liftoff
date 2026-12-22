---
title: Computer-Use Browser Agents
description: Inspect legacy web portals with no API inside an isolated read-only Xvfb and Chromium sandbox, with Reply-to-Approve gates on every spend or form action.
---

Many high-value business systems still have no REST API, GraphQL endpoint, or webhook export: legacy regional ad networks, partner call-tracking portals, telecom and carrier billing dashboards, and vendor invoice portals. Without browser automation, an operator has to log in manually every morning and copy numbers into a spreadsheet.

LiftOff runs **Computer-Use Browser Agents** (`src/agent/computer-use.ts`) inside an isolated `Xvfb` (`1280x800`, `-nolisten tcp`) and headless **Chromium / Playwright** sandbox on your cloud VM. Use this workflow whenever you need unattended read-only extraction from a web portal while guaranteeing that any click or form action that could spend money or alter settings pauses in `/actions` for human **Reply-to-Approve**.

## Start in plain English or CLI

Every browser inspection workflow can be configured from chat or from any LiftOff runtime (**Node.js (`npx`)**, **Python (`uvx`)**, **Go**, or **Rust**).

**Plain-English Chat Prompts (Claude, Codex, Gemini, Antigravity, or Cursor):**

- *"Install @tntgrowth/liftoff, start from the Portal & No-API Browser Agent recipe, and show me a read-only preview."*
- *"Check https://portal.vendor.example/billing every weekday at 7am in a read-only browser, extract open invoices into SQLite, and ask me in Slack before clicking any form or spend button."*
- *"Use local Qwen 2.5 VL on my cloud VM to inspect my legacy ad portal, and warn me first if my free VM needs more RAM."*

**CLI commands, flags, and sample output:**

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

```text
[Computer-Use] Xvfb :99 (1280x800, -nolisten tcp) + Chromium sandbox ready.
[Step 1/6] navigate -> https://portal.vendor.example/billing (SSRF check: PASS)
[Step 2/6] extract_text -> Extracted 3 open invoice rows into agent.db (SHA-256 cached).
[Step 3/6] click ("Pay Now") -> INTERCEPTED by classifyComputerUseStep() -> staged as act-cu-102 in /actions.
```

## Vision planner options & `$0.00/mo` RAM failsafe

Choose `--vision claude` or `--vision gemini` when running on a `$0.00/mo` `1 GB` `e2-micro` VM so the VM only needs enough memory for headless Chromium. Choose `--vision qwen2.5-vl:3b` (on a `>= 4 GB` VM such as Hetzner `CX22` or `e2-medium`) when compliance requires portal screenshots to never leave your private server:

| Vision engine (`--vision`) | How it runs | Best fit |
|---|---|---|
| `claude` | Uses your flat-rate Claude subscription login (`ANTHROPIC_API_KEY` stripped by default) | Complex multi-tab vendor portals and dense tables on `$0.00/mo` `1 GB` VMs |
| `gemini` | Uses your Google Gemini CLI login (`GEMINI_API_KEY` stripped by default) | Fast layout grounding and long DOM + screenshot context on `$0.00/mo` `1 GB` VMs |
| `qwen2.5-vl:3b` | Local open-weight vision model on loopback Ollama (`127.0.0.1:11434`, `$0` token bills) | Private portals where screenshots stay 100% on your `>= 4 GB` VM |
| `ollama:<tag>` | Any self-hosted vision model tag pulled onto your VM | Custom open-weight visual QA workflows |

Before installing `qwen2.5-vl:3b` or another local vision model, LiftOff checks available VM RAM (`OpenModelRamFailsafeError`). If a `1 GB` `$0.00/mo` free-tier VM lacks headroom for vision weights, LiftOff pauses and prints the exact monthly price delta before resizing anything, or lets you switch to `--vision claude` or `--vision gemini` on the existing `$0` VM.

**Plain-English Chat Prompt:**

```text
Check whether our current VM has enough RAM for local qwen2.5-vl:3b vision weights, and if not, configure computer-use to use our flat-rate Gemini login so our VM stays at $0.00/mo.
```

**CLI commands and sample failsafe output:**

```bash
liftoff computer-use install --vision qwen2.5-vl:3b --dry-run
liftoff connect computer-use --url "https://portal.vendor.example/billing" --vision gemini
```

```text
[Failsafe] Model "qwen2.5-vl:3b" (~2.4 GB RAM) exceeds 1.0 GB free-tier VM headroom.
  Stay at $0.00/mo with: --vision claude  or  --vision gemini
  Or run on a 4 GB VM (~$4.50/mo Hetzner CX22) by passing --allow-paid.
```

## Read-only sandbox & Reply-to-Approve safety gates

Giving an unconstrained browser agent credentials to a billing or ad portal is dangerous without action-level interception. LiftOff enforces five built-in isolation boundaries on every browser session:

1. **Read-only steps execute automatically:** `navigate`, `screenshot`, `extract_text`, `scroll`, `wait`, and `hover` run inside `Xvfb` + Chromium and save extracted structured rows to `agent.db` (deduplicated by SHA-256 in `step_cache`).
2. **Spend and form mutations stop at `/actions`:** `classifyComputerUseStep()` inspects every planned `click`, `fill`, `press_key`, and `submit_form` step before Playwright executes it. Any form submission, text entry, `Enter` keypress, or click targeting labels such as *Purchase*, *Upgrade*, *Pay*, *Approve*, *Delete*, *Save*, or *Submit* is blocked from executing live and written as a pending staged action (`computer_use_action`) in SQLite.
3. **Approve from Slack, Teams, Email, or `/team`:** Teammates review the screenshot hash, target selector, and rationale, then reply `"Approve act-..."` in Slack or Microsoft Teams (verified via HMAC at `POST /api/webhooks/reply`) or click **Approve** in `/actions`.
4. **Control-plane secret stripping:** `buildBrowserSandboxEnv()` strips `CLAUDE_CODE_OAUTH_TOKEN`, `UI_AUTH_TOKEN`, `SLACK_BOT_TOKEN`, webhook signing secrets, and pay-per-token API keys from the Chromium child process environment.
5. **SSRF and private-network firewall:** `assertSafeExternalUrl()` blocks `file://`, `javascript:`, cloud instance metadata (`169.254.169.254`, `metadata.google.internal`), RFC1918 private LANs, and loopback daemon ports (`127.0.0.1:11434`) on both initial URLs and mid-session redirects.

**Plain-English Chat Prompt:**

```text
List pending staged browser actions in /actions, approve act-cu-102 once I confirm the invoice total, or dismiss it if the amount does not match our PO.
```

**CLI commands and sample output:**

```bash
# Approve or dismiss a staged browser action from CLI or Slack/Teams reply:
liftoff reply "Approve act-cu-102"
liftoff reply "Dismiss act-cu-102"
```

```text
[OK] Approved staged browser action act-cu-102 (recorded in action_undo_ledger_v1 and security_audit_log).
```
