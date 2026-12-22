---
title: Local AI MCP bridge
description: Reference for all 42 built-in LiftOff MCP tools across daily briefings, SQL queries, natural-language stack recommendations, draft staging, Trust Dial, Team Brain, multi-cloud deployment, and Post-Quantum security.
---

<div class="liftoff-themed-diagram">
  <img class="diagram-light" src="/liftoff/assets/shared-brain-banner.svg" alt="LiftOff local AI SQLite MCP bridge" width="1200" height="320" />
  <img class="diagram-dark" src="/liftoff/assets/shared-brain-banner-dark.svg" alt="LiftOff local AI SQLite MCP bridge" width="1200" height="320" />
</div>

Asking your local AI assistant *"What is urgent today?"* without a shared state layer forces it to re-fetch raw Slack threads, ClickUp tasks, HubSpot deals, and GitHub pull requests from scratch on every turn. That burns context window tokens, hits SaaS rate limits, and misses items a teammate already resolved ten minutes ago.

Use LiftOff's zero-dependency **42-tool MCP server** (`src/mcp/server.ts`) whenever you want **Claude Desktop**, **Claude Code**, **OpenAI Codex**, **Gemini CLI**, **Google Antigravity**, **GitHub Copilot**, **Cursor**, **AWS Kiro**, **Factory Droid**, or web clients (`claude.ai`, `ChatGPT`, `Grok`, `Meta Muse`, `Devin`) to read pre-analyzed `agent.db` snapshots in milliseconds, write `@owner` updates back to the team, stitch custom workflows in plain English, stage reversible drafts, and manage cloud infrastructure directly from chat.

## Connect your AI clients in one command

Run `liftoff install-mcp` (or `liftoff plugin install`) on your workstation to register the local `stdio` MCP server, or run `liftoff join <https://desk/mcp>` to connect your local harnesses and browser AI connectors to a shared cloud Team Brain over **Streamable HTTP `/mcp`**.

**Plain-English Chat Prompt:**

```text
Wire LiftOff's 42-tool MCP server into all AI coding assistants installed on my laptop, then pull today's pre-analyzed urgent briefing without re-polling raw Slack or HubSpot APIs.
```

**CLI commands + sample output:**

```bash
# Register local stdio MCP across Claude Desktop/Code, Codex, Gemini, Antigravity, Copilot, Kiro, Droid & Qwen:
npx --yes @tntgrowth/liftoff@latest install-mcp

# Or install the unified Claude + Codex plugin + 14 skills + MCP together:
npx --yes @tntgrowth/liftoff@latest plugin install

# Or connect to a deployed team cloud desk over Streamable HTTP /mcp:
npx --yes @tntgrowth/liftoff@latest join https://ops-desk.company.com/mcp
```

```text
[OK] Wired liftoff MCP server (42 tools, transport=stdio):
  - Claude Desktop: ~/Library/Application Support/Claude/claude_desktop_config.json
  - Claude Code:    ~/.claude.json
  - OpenAI Codex:   ~/.codex/config.toml
  - Gemini CLI:     ~/.gemini/settings.json
  - Antigravity:    ~/.gemini/antigravity/mcp_config.json
```

## Complete reference: all `42` MCP tools

Every tool below is served identically over local `stdio` (`liftoff mcp`) and authenticated **Streamable HTTP** (`https://<your-vm>/mcp`), with role-based access enforcement (`Admin`, `Editor`, and read-only `Viewer`) and automatic outbound secret scrubbing.

### 1. Daily Briefing, SQL & Item Triage (`8` tools)

Use these tools first at the start of any work session to read already-evaluated findings, run analytical SQL across historical runs, claim `@owner` items, or inspect weekly ROI and OpenTelemetry traces without re-scraping upstream SaaS APIs.

| MCP tool | Purpose & key arguments |
|---|---|
| `liftoff_list_agents` | Lists all configured local and cloud agents in your fleet with schedules, active/paused status, and monthly infra cost. |
| `liftoff_get_briefing` | Syncs the latest `agent.db` snapshot + teammate annotations (`agent`, `refresh`) and returns urgent, blocked, and handled items in milliseconds. Call this before raw Slack/CRM MCPs. |
| `liftoff_query_items` | Filters pre-analyzed items by `query`, `priority` (`critical`, `high`, `medium`, `low`), `action_only`, `owner`, `source`, `run_id`, and `limit`. |
| `liftoff_sql_query` | Runs validated read-only `SELECT` or `WITH` SQLite queries (`sql`, `max_rows`) across `runs`, `items`, `annotations`, `memory_entries`, and `learned_rules`. |
| `liftoff_save_update` | Writes two-way `@owner` assignments, priority overrides, `action_required: false` resolutions, and context `note` entries back to the shared cloud workspace. |
| `liftoff_trigger_run` | Queues an immediate on-demand run (`agent`, `reason`) picked up within seconds by the cloud trigger watcher. |
| `liftoff_get_roi_ledger` | Computes the Weekly ROI & Signal Quality Ledger (`days`, `send_digest`): items evaluated, `step_cache` prompt savings, human approval/undo rate, and noisy-rule alerts. |
| `liftoff_manage_telemetry` | Configures zero-dependency OpenTelemetry (`otlp`), `langfuse`, `phoenix`, or `posthog` span export plus Inbound Context Slimmer (`off`, `balanced`, `aggressive`) and FTS5 Top-K routing. |

**Plain-English Chat Prompt + Agent MCP call example:**

```text
Check our Retention Desk briefing first, run a read-only SQL query showing which sources produced the most critical items over the past 14 days, and assign sig-204 to @maya with a note that renewal terms are in legal review.
```

```json
{
  "method": "tools/call",
  "params": {
    "name": "liftoff_sql_query",
    "arguments": {
      "agent": "retention-desk",
      "sql": "SELECT source, COUNT(*) AS critical_count FROM items WHERE priority = 'critical' GROUP BY source ORDER BY critical_count DESC",
      "max_rows": 25
    }
  }
}
```

### 2. Draft Staging, Approvals, Replies & Trust Dial (`8` tools)

Use these tools when an agent proposes changes to external systems (CMS pages, storefronts, spreadsheets, webhooks, CRM records) or when graduating an agent from silent Shadow Mode to human-in-the-loop approvals and guardrailed autopilot.

| MCP tool | Purpose & key arguments |
|---|---|
| `liftoff_list_actions` | Lists human-in-the-loop staged actions (`status`: `pending`, `executed`, `failed`, `dismissed`) waiting in `/actions`. |
| `liftoff_approve_action` | Approves and executes (or dismisses) a staged action (`action_id`, `decision`: `approve` or `dismiss`) after explicit human confirmation. |
| `liftoff_undo_action` | Reverts an executed action (`operation`: `undo`, `verify`, `list`; optional `action_id`, `dry_run`) or verifies 4-hour post-action outcomes. |
| `liftoff_handle_reply` | Processes two-way natural-language replies (`reply_text`, `channel`: `slack`, `teams`, `email`, `chat`) for `Approve`, `Undo`, `Assign`, `Learn:`, `Pause`, and `Fwd:` intake. |
| `liftoff_staging_twin` | Creates, previews, promotes, or rolls back Draft-First Staging Twins (`action`: `list`, `preview`, `stage`, `promote`, `undo`) across `wordpress`, `webflow`, `shopify`, `hubspot-cms`, `ghost`, `contentful`, `strapi`, `notion`, `sheets`, and `generic-cms`. |
| `liftoff_trust_dial` | Manages the 3-Stage Trust Graduation Dial (`status`, `set_stage` to `shadow` / `approval` / `autopilot`, `review_item` as `match` / `mismatch`) and Client-Safe Scoped Share Links (`create_share_link`, `list_share_links`, `revoke_share_link`). |
| `liftoff_backtest_rule` | Replays a `candidate_rule` across `days` (default `7`) of historical SQLite items and flags polarity conflicts or silenced critical items before saving. |
| `liftoff_configure_wakeup` | Configures the `$0`-prompt Tier-Zero Instant Webhook Wakeup filter (`debounce_seconds`, `urgent_patterns`, `judge_id`) and Quiet Hours buffer (`quiet_hours_start`, `quiet_hours_end`, `flush_brief`). |

**Plain-English Chat Prompt + CLI equivalent:**

```text
Stage our Shopify landing page copy update in a draft staging twin, backtest the new playbook rule "Ignore weekend spend variance under $50" over the last 7 days, and create a 7-day read-only share link for Acme Corp.
```

```bash
liftoff staging list
liftoff replay --rule "Ignore weekend spend variance under $50" --days 7
liftoff share-link create --client acme --name "Acme Corp" --ttl 7
```

### 3. Team Brain, Skills, Plugins & Scoped Proxy (`6` tools)

Use these tools to query or migrate shared company memory (`[CANON | LIVE | INFERENCE]`), isolate SaaS OAuth tokens inside a `127.0.0.1` zero-knowledge vault, scan third-party `SKILL.md` bundles before installation, or export credential-free `/mcp` plugins for teammates.

| MCP tool | Purpose & key arguments |
|---|---|
| `liftoff_team_brain` | Queries or updates the Two-Plane Hybrid Team Brain (`query`, `record_fact`, `record_verdict`, `ingest_canon`, `consensus_check`, `audit_migration` with `source_dir` and `apply`). |
| `liftoff_mcp_proxy` | Discovers local `.mcp.json` / `~/.claude.json` connectors (`discover_local`), inspects vaulted `0600` OAuth 2.1 grants (`list_grants`), and writes secret-free `127.0.0.1` loopback proxy entries (`write_proxy_config`). |
| `liftoff_oauth_connect` | Connects `slack`, `teams`, `gmail`, `outlook`, `hubspot`, `linear`, or `github` via Browser OAuth (`start_browser_oauth`), with `save_token_fallback` for service accounts. |
| `liftoff_manage_skills` | Security-scans (`scan`) and installs (`add`) `SKILL.md` bundles into `.agents/skills/` and `.claude/skills/`, verifies `agent/skills-lock.json` (`list`), or removes skills (`remove`). |
| `liftoff_plugin_bundle` | Verifies dual Claude + OpenAI Codex plugin manifests (`verify`), installs locally (`install`), or exports a credential-free remote `/mcp` plugin package (`export` with `remote_url`). |
| `liftoff_autopilot` | Returns zero-terminal browser launch URLs, `claude.ai` / ChatGPT / Grok / Meta Muse `/mcp` + `/openapi.json` connection guides (`links`), delegated OAuth URLs (`oauth_start`), or 3-step Autopilot setup (`enable`). |

**Plain-English Chat Prompt + CLI equivalent:**

```text
Audit ./company-brain for a Two-Plane Team Brain split without writing changes yet, then security-scan owner/repo --skill seo-audit before adding it to our workspace.
```

```bash
liftoff brain migrate ./company-brain
liftoff skills scan owner/repo --skill seo-audit
```

### 4. Cloud Deploy, Recommender, Accounts, Fleet & Handoff (`14` tools)

Use these tools to stitch custom stacks from natural language, flag missing SaaS connectors, check workstation readiness, apply Starter Recipes, deploy onto any of 10 cloud targets behind the `$0.00/mo` Free-Tier Billing Failsafe, configure multi-seat rate-limit failover, run headless browser checks on portals with no API, or hand off a deployed VM to another coding agent.

| MCP tool | Purpose & key arguments |
|---|---|
| `liftoff_recommend_stack` | Natural-language stack recommender & missing-connector flagger (`action`: `recommend`, `flag_missing_connector`, `list_flagged`; `goal`, `connector_name`, `use_case`): stitches matched connectors, schedules, `$0.00/mo` VM tiers, guardrails, and Claude/Codex plugin commands, or flags missing connectors with an immediate `http-json` / `webhook` workaround. |
| `liftoff_prepare_computer` | Checks installed AI logins and cloud CLIs (`check_all`), installs missing helpers (`install`), opens browser sign-in (`sign_in`), or stores tokens in `0600` secrets (`save_token`). |
| `liftoff_starter_recipes` | Lists (`list`) or applies (`apply`) the 12 Starter Recipes and runs a 100% read-only Practice Preview Card (`preview`). |
| `liftoff_configure_agent` | Conversational replacement for `/setup`: updates schedules, engines, `RUBRIC.md`, connectors (`add_connector`), Artifacts (`replicate_artifact`), co-hosted fleet agents (`create_agent`), and `pause` / `resume`. |
| `liftoff_deploy_cloud` | Deploys to `gcp`, `cloudflare`, `aws`, `azure`, `digitalocean`, `linode`, `fly`, `hetzner`, `ssh`, or `docker` with `$0.00/mo` Free-Tier Failsafe, `--harness`, `--model`, and `--tools` support. |
| `liftoff_vm_handoff` | Generates the zero-secret VM Handoff Summary Card and pre-filled copy-paste agent prompt (`target_repo`, `cloud`, `save`) with VM IDs, zone, vault key names, and IAP/SSH commands. |
| `liftoff_manage_accounts` | Configures 2 to 4+ seat failover chains (`set_chain`), `automatic` vs `pause` quota policies, additional seats (`add_profile`), and mid-task checkpoint resumption (`rotate_next`, `switch`). |
| `liftoff_create_reauth_link` | Issues a single-use, 15-minute HMAC-SHA256 browser renewal link (`provider`, `account_profile`, `ttl_minutes`) to refresh expired logins from mobile or desktop without SSH. |
| `liftoff_manage_persistence` | Lists, configures, provisions, or backfills the 12 persistence and vector stores (`sqlite`, `r2`, `gcs`, `postgres`, `turso`, `mysql`, `cosmosdb`, `mongodb`, `dynamodb`, `redis`, `qdrant`, `mem0`). |
| `liftoff_manage_blueprint` | Lists curated `.liftoff.json` blueprints (`list`), exports zero-secret desk bundles (`export`), imports blueprints (`import`), or migrates cloud hosts with AES-256-GCM state encryption (`migrate_host`). |
| `liftoff_token_saver` | Inspects or switches built-in token-saving compression (`status`, `off`, `lite`, `caveman`, `ultra`) to stretch subscription usage windows 3x to 4x. |
| `liftoff_teamwork` | Runs a 3-stage `Orchestrator -> Specialists -> QA Reviewer` workflow across `claude`, `gemini`, `codex`, `grok`, `muse`, and `ollama` sharing one SQLite database. |
| `liftoff_computer_use` | Inspects legacy portals with no API inside an isolated headless Xvfb + Chromium + Playwright sandbox (`check`, `run`, `configure`) with spend/submit actions staged to `/actions`. |
| `liftoff_swarm` | Fans out a bounded read-only Map-Reduce Swarm (`concurrency` 1 to 64) across 20 to 100+ URLs or accounts with `step_cache` deduplication and specialty judge scoring. |

**Plain-English Chat Prompt + CLI equivalent:**

```text
Set up a 3-seat bounce-back chain from claude:seat1 to claude:seat2 to codex, enable caveman token-saver mode, and generate the VM handoff card for acme/ops-workflows.
```

```bash
liftoff accounts chain "claude:seat1,claude:seat2,codex" --policy automatic
liftoff token-saver caveman
liftoff handoff --repo acme/ops-workflows
```

### 5. Security, DB Guard, Sandbox, Post-Quantum & Golden Eval (`6` tools)

Use these tools to verify all 13 security layers, lock SQL/CRM/Ads/Stripe connectors to least-privilege policies, enforce Linux kernel confinement, probe NIST Post-Quantum cryptography, attach ~100ms System-1 judges, and prevent rubric regressions against past human corrections.

| MCP tool | Purpose & key arguments |
|---|---|
| `liftoff_security_audit` | Runs LiftOff's defense-in-depth security, secret hygiene, SSRF firewall, prompt-injection canary, SHA-256 `security_audit_log` chain, and Post-Quantum readiness audit (`fix_permissions`). |
| `liftoff_db_guard` | Universal Connector & Database Safety Firewall: audits credentials (`check`), generates read-only SQL roles (`sql_role`), runs `EXPLAIN` checks (`explain`), wraps `stdio` MCPs (`wrap_mcp`), sets spend/bulk caps (`policy`), and enrolls team role guardrails (`enroll`, `isolate`, `ledger`). |
| `liftoff_sandbox` | Inspects and configures the Two-Tier OS Kernel Sandbox (`status`, `set`, `policy`): Tier 1 zero-RAM `bwrap` confinement on `$0` 1 GB VMs and Tier 2 CNCF `openshell` on `>= 4 GB` hosts. |
| `liftoff_pqc` | Probes NIST FIPS 203 `ML-KEM-768` & FIPS 204 `ML-DSA-65` Post-Quantum capabilities (`status`), computes `SHA-256` / `SHA-384` / `SHA3-256` dual digests (`digest`), and generates hybrid keypairs (`keygen`). |
| `liftoff_configure_judge` | Lists, configures, auto-installs, or evaluates ~100ms System-1 Specialty Judges (`gemini-decision-2`, `jev`, `shieldgemma:2b`, `llama-guard3:1b`, `bge-reranker`, `qwen2.5-vl:3b`). |
| `liftoff_golden_eval` | Captures human overrides (`Dismiss`, `Undo`, `item_override`) as SQLite regression test cases (`capture`, `add`, `list`) and replays `RUBRIC.md` or model updates (`run`, `min_pass_rate`). |

**Plain-English Chat Prompt + CLI equivalent:**

```text
Audit our database and MCP connectors with liftoff_db_guard, generate a read-only PostgreSQL role for analytics_prod, and run our Golden Eval regression suite with an 85% minimum pass rate before saving rubric edits.
```

```bash
liftoff guard check
liftoff guard sql-role --engine postgres --db analytics_prod
liftoff eval capture && liftoff eval run --min-pass-rate 0.85
```
