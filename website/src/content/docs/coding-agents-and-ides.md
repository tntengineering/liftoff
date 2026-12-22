---
title: Copilot, Antigravity, Devin, Kiro, Droid, Hermes, Pi & Prime
description: Run or connect GitHub Copilot CLI, Google Antigravity, Cognition Devin, AWS Kiro, Factory Droid, Nous Hermes Agent, Pi, Prime Agent, and Qwen Code with LiftOff.
---

Engineering and operations teams rarely standardize on a single AI IDE or CLI: one engineer works in **Google Antigravity** or **Claude Code**, another uses **OpenAI Codex**, **GitHub Copilot CLI**, **Cursor**, **AWS Kiro**, or **Factory Droid**, and autonomous PR tasks run in **Cognition Devin** or **Nous Hermes**. Without a shared memory and credential layer, every tool keeps separate prompts, re-queries raw APIs, and requires duplicate secrets.

Use LiftOff when you want all of your local IDEs, cloud coding agents, and consumer web assistants (`claude.ai`, ChatGPT, Grok, Meta Muse) to share one persistent SQLite `agent.db` and Two-Plane Team Brain, switch or fail over across harnesses, and hand off cloud VMs with zero copy-pasted secrets.

## Supported agent harnesses & how each connects

Choose any harness below as your 24/7 cloud execution engine (`AGENT_CLI`), connect it locally over `stdio`, or attach it remotely over **Streamable HTTP `/mcp`**:

| Agent / Harness | `AGENT_CLI` Cloud Runner | Local / Remote MCP Bridge | Skills & Repo Discovery |
|---|---|---|---|
| **Google Antigravity (`agy`)** | `AGENT_CLI="agy"` (`agy -p ... --sandbox`) | `~/.gemini/antigravity/mcp_config.json` (`liftoff install-mcp`) + `https://<vm>/mcp` | Native `.agents/skills/` (`cloud-launch`, `cloud-manage`, `cloud-migrate`, `teamwork`) |
| **GitHub Copilot (`copilot`)** | `AGENT_CLI="copilot"` (`copilot -p ...`) | `~/.copilot/mcp-config.json` (`liftoff install-mcp`), `/mcp`, & Copilot Studio `/openapi.json` | `.github/` & `.mcp.json` |
| **Cognition Devin (`devin`)** | Cloud-to-cloud via `/mcp` & webhooks | Paste `https://<vm>/mcp` in `Devin -> Settings -> MCP Marketplace -> Custom MCP` | `AGENTS.md` + shared Team Brain |
| **AWS Kiro (`kiro` / `kiro-cli`)** | `AGENT_CLI="kiro"` (`kiro-cli chat --no-interactive`) | `~/.kiro/settings/mcp.json` (`liftoff install-mcp`) + `https://<vm>/mcp` | `AGENTS.md` + spec-driven tasks |
| **Factory Droid (`droid`)** | `AGENT_CLI="droid"` (`droid exec ...`) | `~/.factory/mcp.json` (`liftoff install-mcp`) + `https://<vm>/mcp` | `AGENTS.md` + custom droids |
| **Nous Hermes Agent (`hermes`)** | `AGENT_CLI="hermes"` (`hermes chat -q ...`) + `hermes3:8b` Ollama weights | Stdio `liftoff mcp` & Streamable HTTP `https://<vm>/mcp` | Skill sync + Team Brain |
| **Pi Coding Agent (`pi` / `omp`)** | `AGENT_CLI="pi"` (`pi -p ...`) | Stdio `liftoff mcp` & `.agents/skills/` | Native `.agents/skills/` |
| **Prime Agent (`prime`)** | `AGENT_CLI="prime"` (`prime agent run ...`) | Streamable HTTP `https://<vm>/mcp` & OpenAPI `/openapi.json` | Persistent Python RLM + SQLite `agent.db` |
| **Qwen Code / QM (`qwen` / `qm`)** | `AGENT_CLI="qwen"` (or `qm` alias, `qwen -p ...`) | `~/.qwen/settings.json` (`liftoff install-mcp`) + `https://<vm>/mcp` | `AGENTS.md` + Ollama/vLLM weights |

## 1. Unified plugin & team guardrails (`liftoff plugin` & `liftoff guard`)

Manually copying skill folders and MCP server entries across Claude and Codex drifts out of date as soon as a teammate updates a prompt. Run `liftoff plugin install` to wire LiftOff's dual-manifest plugin (`plugins/cloud-agent/`), 14 skills, and 41-tool MCP server locally, or `liftoff plugin export` and `liftoff guard enroll` when sharing a live cloud desk with teammates.

**Plain-English Chat Prompt:**

```text
Install LiftOff's unified plugin across Claude and OpenAI Codex, export a credential-free remote /mcp plugin for https://retention.yourteam.com, and enroll cate@company.com into marketer guardrails.
```

**CLI commands + sample output:**

```bash
# Install LiftOff's unified plugin + 14 skills + 41-tool MCP into local Claude & OpenAI Codex:
npx --yes @tntgrowth/liftoff@latest plugin install

# Verify version parity, skill frontmatter & SHA-256 content digest across both catalogs:
npx --yes @tntgrowth/liftoff@latest plugin verify

# Export a credential-free remote /mcp connector plugin for teammates (Claude + Codex + ChatGPT):
npx --yes @tntgrowth/liftoff@latest plugin export \
  --url https://retention.yourteam.com \
  --name retention-desk \
  --out ./release/retention-desk-plugin

# Enroll marketers, analysts, operators, or builders into Managed Team Guardrails:
npx --yes @tntgrowth/liftoff@latest guard enroll --role marketer --user cate@company.com
```

```text
[OK] Verified cloud-agent@liftoff (14 skills, 41 MCP tools, 0 secret findings)
[OK] Exported credential-free remote plugin -> ./release/retention-desk-plugin
[OK] Enrolled Managed Team Guardrails (role=marketer, branch=liftoff/draft/cate-company-com)
```

## 2. Local MCP registration & joining a shared desk (`install-mcp` & `join`)

When an engineer opens Antigravity, Claude Code, Codex, Copilot, Kiro, or Droid on their laptop, they need instant access to either their local `agent.db` or a deployed team desk URL. Use `liftoff install-mcp` for local `stdio` wiring, or `liftoff join <mcp-url>` when onboarding onto an existing team cloud desk.

**Plain-English Chat Prompt:**

```text
Connect all AI coding harnesses on my laptop to our shared cloud desk at https://ops-desk.yourteam.com/mcp, and configure our cloud failover chain across Claude, Codex, Antigravity, and Copilot.
```

**CLI commands + sample output:**

```bash
# Auto-detect and wire local stdio MCP across installed coding harnesses:
npx --yes @tntgrowth/liftoff@latest install-mcp

# Connect local harnesses to a shared remote Team Brain /mcp endpoint in one step:
npx --yes @tntgrowth/liftoff@latest join https://ops-desk.yourteam.com/mcp

# Switch a 24/7 cloud VM agent or failover chain across any supported CLI:
npx --yes @tntgrowth/liftoff@latest switch-account copilot
npx --yes @tntgrowth/liftoff@latest accounts chain "claude,codex,agy,copilot,kiro,droid,hermes,pi,qwen"
```

```text
[OK] Connected 6 local AI clients to remote Streamable HTTP endpoint: https://ops-desk.yourteam.com/mcp
[OK] Updated failover chain: claude -> codex -> agy -> copilot -> kiro -> droid -> hermes -> pi -> qwen
```

## 3. Zero-secret VM handoff between coding agents (`liftoff handoff`)

After one agent (or engineer) provisions a cloud VM, a second agent inside Cursor, Antigravity, Codex Desktop, Claude Code, or GitHub Actions often needs to deploy repository workflows onto that VM without guessing instance names, GCP project numbers, zones, vault secret identifiers, or SSH tunnel flags. Run `liftoff handoff --repo owner/repo` (or call MCP tool `liftoff_vm_handoff`) to print a formatted **VM Handoff Summary Card** and a pre-filled copy-paste agent prompt containing zero raw secret values.

**Plain-English Chat Prompt:**

```text
Generate the LiftOff VM handoff summary card and copy-paste prompt for acme/billing-service, copy the prompt to my clipboard, and save VM-HANDOFF.md in .agent-data.
```

**CLI commands + sample output:**

```bash
# Print the VM Handoff Card + pre-filled prompt scoped to a target GitHub/GitLab repository:
npx --yes @tntgrowth/liftoff@latest handoff --repo acme/billing-service --copy --save

# Emit only the raw copy-paste prompt for piping into another CLI agent (--prompt-only or --json):
npx --yes @tntgrowth/liftoff@latest handoff --repo acme/billing-service --prompt-only
```

```text
=== LiftOff VM Handoff Summary Card (zero raw secrets) ===
Cloud Target:   gcp (project: acme-agents-prod, zone: us-central1-a, vm: liftoff-ops-vm)
Installed CLIs: claude, codex, gh, rg, python3, uv, sqlite3
Vault Keys:     GITHUB_TOKEN, SLACK_WEBHOOK_URL (mounted in /run/liftoff-ops/tmpfs)
Tunnel Command: gcloud compute ssh liftoff-ops-vm --zone us-central1-a --tunnel-through-iap
Saved handoff files: .agent-data/VM-HANDOFF.md
Copied handoff prompt to clipboard (pbcopy).
```

## 4. Connecting Devin & cloud coding agents over `/mcp`

Cloud-hosted engineering agents like **Cognition Devin** run on remote infrastructure and cannot read a laptop `stdio` socket. Connect them directly to your LiftOff VM over **Streamable HTTP `/mcp`** so they can read triaged incidents and stage external actions safely:

1. Open **Devin -> Settings -> MCP Marketplace -> Add Custom MCP**.
2. Set `url` to `https://<your-vm-host>/mcp` (`transport: "http"`) with your scoped LiftOff `Editor` or `Viewer` bearer token.
3. Ask Devin in chat to query pre-analyzed incidents (`liftoff_get_briefing`), read `[CANON | LIVE]` facts (`liftoff_team_brain`), or stage changes into `/actions` for human approval.

**Plain-English Chat Prompt (inside Devin):**

```text
Call liftoff_get_briefing on our PR Incident Desk, pull [CANON] release policy rules from liftoff_team_brain, open a fix PR for the top critical regression, and stage the release Slack note in /actions for human approval.
```

## 5. Security-scanning & installing `SKILL.md` bundles (`liftoff skills`)

Installing unreviewed third-party agent skills straight from the internet risks hidden prompt-injection overrides, Trojan Unicode characters, or `curl | sh` exfiltration scripts inside helper files. Use `liftoff skills scan` and `liftoff skills add` (compatible with `npx skills add`) to run LiftOff's **Skill Security Scanner** before a single file enters `agent/workspace/`.

The scanner blocks installation (`exit 2`) if any `SKILL.md` or bundled script contains prompt-injection overrides, Trojan Source bidirectional or zero-width Unicode, `.secrets.env` / SSH / environment exfiltration, `169.254.169.254` cloud metadata SSRF, `curl | sh` execution pipes, symlinks, binary executables, or sandbox/billing guard bypasses.

**Plain-English Chat Prompt:**

```text
Security-scan owner/repo --skill seo-audit with strict checks first. If zero blocking findings appear, install it for both .agents/skills and .claude/skills and sync it to our cloud VM.
```

**CLI commands + sample output:**

```bash
# Scan a GitHub repository, HTTPS URL, or local folder without writing to disk:
npx --yes @tntgrowth/liftoff@latest skills scan owner/repo --skill seo-audit --strict

# Scan and install into both .agents/skills/ (Codex, Gemini, Antigravity, Hermes) and .claude/skills/:
npx --yes @tntgrowth/liftoff@latest skills add owner/repo --skill seo-audit --sync-vm

# Verify SHA-256 lockfile integrity (agent/skills-lock.json) or remove an installed skill:
npx --yes @tntgrowth/liftoff@latest skills list
npx --yes @tntgrowth/liftoff@latest skills remove seo-audit
```

```text
[PASS] Skill Security Scanner: seo-audit (0 prompt-injection, 0 Trojan Unicode, 0 SSRF/RCE findings)
[OK] Installed into agent/workspace/.agents/skills/seo-audit & .claude/skills/seo-audit (locked in skills-lock.json)
```

## 6. Composable VM architecture: Harness x Open-Weight Brain x Toolpacks

When you want a self-hosted PR reviewer, data auditor, or portal inspector without external API bills, mix any **Agent Harness** (`--harness`), **Open-Weight Model** (`--model`, bound strictly to `127.0.0.1:11434`), and **VM Workstation Toolpack** (`--tools`) on one cloud VM.

**Plain-English Chat Prompt:**

```text
Deploy an always-on GitHub PR reviewer on GCP running OpenCode with Qwen 2.5 Coder 7B and the github and devtools toolpacks, with recurring timers and alerts disabled until we wire our repo webhook.
```

**CLI commands + sample output:**

```bash
# Inspect all available harnesses and modular workstation toolpacks:
npx --yes @tntgrowth/liftoff@latest toolpacks

# Example 1: Self-hosted GitHub PR reviewer on GCP (OpenCode + Qwen 2.5 Coder 7B + gh + ripgrep)
npx --yes @tntgrowth/liftoff@latest deploy -c gcp \
  --harness opencode \
  --model qwen2.5-coder:7b \
  --tools github,devtools \
  --always-on --no-sources --no-alerts --allow-paid

# Example 2: GitLab MR & Python data reviewer on Hetzner (Nous Hermes + GLM-4 9B + glab + uv)
npx --yes @tntgrowth/liftoff@latest deploy -c hetzner \
  --harness hermes \
  --model glm4:9b \
  --tools gitlab,python \
  --always-on --no-sources --no-alerts --allow-paid
```

```text
[OK] Provisioned composable VM (harness=opencode, model=qwen2.5-coder:7b on 127.0.0.1:11434)
[OK] Installed workstation toolpacks: github (gh, rg, diff, patch), devtools (fd, tree)
```

| Toolpack (`--tools`) | Installed VM Binaries | Typical Agent Use Case |
|---|---|---|
| `github` (`gh`) | `gh`, `rg`, `diff`, `patch` | Fetching PR diffs, checking Actions runs, and posting PR code reviews (`GITHUB_TOKEN` bridged to `GH_TOKEN` in RAM `tmpfs`). |
| `gitlab` (`glab`) | `glab`, `rg`, `diff`, `patch` | GitLab merge-request diffs and MR review notes (`GITLAB_TOKEN`). |
| `devtools` (`rg`) | `rg`, `fd`, `diff`, `patch`, `tree` | Fast codebase search and patch inspection for coding harnesses. |
| `python` (`uv`) | `python3`, `venv`, `uv` | Python collectors, MCP servers, `dbt`, data analysis, and `hermes-agent`. |
| `database` (`sql`) | `psql`, `mysql`, `sqlite3` | Read/admin SQL schema diagnostics alongside `liftoff guard`. |
| `kubernetes` (`k8s`) | `kubectl` | Cluster health checks, rollout inspection, and pod log triage. |
| `browser` | `xvfb-run`, `chromium` | Isolated headless Chromium sandbox for portals with no API. |
