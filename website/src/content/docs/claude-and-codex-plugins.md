---
title: Claude & Codex plugins + stack recommender
description: Install LiftOff as a native plugin inside Claude Code, Claude Desktop, OpenAI Codex Desktop, and ChatGPT, stitch custom workflows in plain English, and flag missing connectors.
---

You do not need to memorize CLI flags or hand-write configuration files to use LiftOff. Installing the **LiftOff Cloud Agent Plugin** gives **Claude Code**, **Claude Desktop / Cowork**, **OpenAI Codex Desktop**, and **ChatGPT Workspace** 14 guided plain-English skills, real-time `PreToolUse` safety guardrails, and an auto-wired MCP connection to your cloud agents.

## Install the plugin in 30 seconds

Pick the AI app you already use, or run one command to wire both Claude and OpenAI Codex at once:

### Option 1: Install across both Claude & OpenAI Codex (1 command)

```bash
npx --yes @tntgrowth/liftoff@latest plugin install
```

What this sets up automatically:
- Installs LiftOff's 14 skills + safety hooks into `~/.claude/plugins/liftoff-cloud-agent` (Claude Code & Desktop) and `~/.agents/plugins/liftoff-cloud-agent` + `~/.agents/plugins/marketplace.json` (OpenAI Codex Desktop).
- Registers LiftOff's local MCP server in your AI client config so you can query live SQLite agent memory in milliseconds.
- Verifies the SHA-256 package content digest (`liftoff plugin verify`).

### Option 2: Native slash commands inside Claude Code

Inside any **Claude Code** terminal or desktop session, add the marketplace directly from GitHub:

```text
/plugin marketplace add tntengineering/liftoff
/plugin install cloud-agent@liftoff
```

### Option 3: Upload once for your whole company in `claude.ai` Team / Enterprise

Organization admins can pre-install the plugin for every marketer, analyst, and operator with zero terminal steps:
1. Build or download `cloud-agent-skill.zip` (`npm run pack:skill` or from GitHub Releases).
2. In `claude.ai`, open **Organization settings** -> **Plugins & skills** -> **Upload a skill**.
3. Every seat in your organization immediately gets LiftOff's plain-English cloud agent skills.

### Option 4: Export a zero-secret remote `/mcp` plugin for teammates

Already deployed a shared cloud desk (for example at `https://retention.yourcompany.com`) and want colleagues in Claude or Codex to tap into it without cloning GitHub or handling cloud keys?

```bash
npx --yes @tntgrowth/liftoff@latest plugin export \
  --url https://retention.yourcompany.com \
  --name retention-desk \
  --display-name "Retention Desk"
```

This generates a standalone, credential-free dual Claude + OpenAI Codex plugin folder (`release/liftoff-remote-desk-plugin`) pointing straight at `https://retention.yourcompany.com/mcp`.

## What you can say after installing the plugin (14 built-in skills)

Once installed, talk to Claude or Codex in everyday English or use slash commands:

| Skill / Slash Command | Plain-English prompt example | What LiftOff runs behind the scenes |
|---|---|---|
| `/launch` | *"Create an agent that checks Google Ads and BigQuery every morning at 8am on a $0/mo VM."* | Scaffolds workspace, runs read-only preview, checks `$0` Free-Tier Failsafe, and deploys. |
| `/migrate-repo` | *"Move `github.com/my-org/retention-agent` to run Tue and Thu at 12:15 AM ET in Shadow Mode first."* | Keeps plain-code data pulls out of LLM tokens, enables `Shadow Mode`, and sets multi-day ET timer. |
| `/connect` | *"Connect Webflow, Shopify, Slack, and our Finance Google Sheet."* | Wires OAuth / read-only connectors and activates Draft-First Staging + Sheet Formula-Lock. |
| `/guardrails` | *"Enroll this laptop under the marketer guardrail profile so live site or client email mistakes are blocked."* | Runs `liftoff guard enroll --role marketer`, activating `PreToolUse` hooks + session-end protected saves. |
| `/connector-safety` | *"Audit our Postgres connection and wrap our MCP servers so nothing can run DELETE or spike ad spend."* | Runs `liftoff db-guard check`, generates `liftoff_reader` SQL role, and wraps `.mcp.json` tools. |
| `/secrets` | *"Move my `.env` keys into the encrypted vault, shred the plaintext file, and sync to Cloudflare."* | Runs `liftoff vault migrate --shred` and `liftoff vault sync -c cloudflare` over `stdin`. |
| `/cost` | *"How much are all my cloud agents costing me per month right now?"* | Calculates live VM + storage spend (`$0.00/mo` co-hosting aware) and RAM headroom. |
| `/switch-account` | *"When my primary Codex seat hits a usage cap, fail over to seat 2, then Claude, and resume where it stopped."* | Configures multi-account bounce-back (`CONTINUATION.md` + SQLite `step_cache`). |
| `/handoff` | *"Give me the VM handoff card and prompt so another agent can wire GitHub Actions PR reviews to my VM."* | Runs `liftoff handoff --repo owner/repo`, printing VM details + a copy-paste prompt. |
| `/share` | *"Give `cate@company.com` Editor access and create a client-safe read-only link for `acme`."* | Adds Editor role in `/team` and issues a revocable `/share/<token>` client link stripping internal notes. |
| `/run-now` & `/status` | *"Run my retention agent right now and show me the latest findings."* | Queues an immediate cloud run and reads pre-analyzed SQLite state. |
| `/learn` | *"Learn: Never flag weekend CPA swings under $40 unless conversions drop to zero."* | Backtests the rule on 7 days of SQLite history (`liftoff replay`) and saves to the Shared Playbook. |

## Describe what you need in plain English (`liftoff recommend`)

Not sure which connectors, VM size, or safety guardrails fit your workflow? Describe your goal in plain English on the LiftOff homepage (**Build Your Own Agent -> Stitch stack**), in chat (`liftoff_recommend_stack`), or in your terminal:

```bash
liftoff recommend "Every Tue and Thu at 12:15 AM ET, pull Fathom call transcripts, ClickUp tasks, Slack messages, and Finance Google Sheets, score churn risk with Claude, and post nothing externally until we compare 3 runs"
```

LiftOff analyzes your sentence and stitches a complete blueprint:
1. **Matched built-in connectors:** `slack`, `clickup`, and `sheets` (with `=SUMIFS` Formula-Lock enabled automatically).
2. **Safety & rollout mode:** Selects **Stage 1 Silent Shadow Mode** (`liftoff trust set shadow`) because you asked to compare runs before posting externally.
3. **Cloud sizing:** Confirms whether your workload fits a `$0.00/mo` `1 GB` free VM (`e2-micro` + `4 GB` swap) or needs a `4 GB` VM.
4. **Missing connector detection + immediate workaround:** Notices **Fathom** does not have a dedicated 1-command preset yet, gives you an immediate bridge command (`liftoff connect http-json` + encrypted `FATHOM_API_TOKEN` in `liftoff vault`), and gives you a 1-click command to flag **Fathom** to the LiftOff team!

## Flagging a missing connector (`liftoff request-connector`)

If your workflow needs a SaaS tool, ERP, call recorder, or industry portal that LiftOff does not natively ship yet, flag it directly from the landing page (**Flag missing connector** button) or CLI:

```bash
# Record the request locally and print a pre-filled 1-click GitHub connector request URL:
liftoff request-connector fathom --use-case "Pull client call transcripts Tue/Thu for Retention Desk"

# List connectors flagged by your team:
liftoff request-connector --list
```
