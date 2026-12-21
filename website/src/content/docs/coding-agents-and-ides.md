---
title: Copilot, Antigravity, Devin, Kiro, Droid, Hermes, Pi & Prime
description: Run or connect GitHub Copilot CLI, Google Antigravity, Cognition Devin, AWS Kiro, Factory Droid, Nous Hermes Agent, Pi, Prime Agent, and Qwen Code with LiftOff.
---

LiftOff works across consumer Web AI apps (`claude.ai`, ChatGPT, Grok, Meta Muse) and modern coding harnesses so engineers and operators share one persistent Team Brain without rewriting prompts or duplicating credentials.

## Supported Agent Harnesses & How Each Connects

| Agent / Harness | `AGENT_CLI` Cloud Runner | Local / Remote MCP Bridge | Skills & Repo Discovery |
|---|---|---|---|
| **Google Antigravity (`agy`)** | `AGENT_CLI="agy"` (`agy -p ... --sandbox`) | `~/.gemini/antigravity/mcp_config.json` (`liftoff install-mcp`) + `https://<vm>/mcp` | Native `.agents/skills/` (`cloud-launch`, `cloud-manage`, `teamwork`) |
| **GitHub Copilot (`copilot`)** | `AGENT_CLI="copilot"` (`copilot -p ...`) | `~/.copilot/mcp-config.json` (`liftoff install-mcp`), `/mcp`, & Copilot Studio `/openapi.json` | `.github/` & `.mcp.json` |
| **Cognition Devin (`devin`)** | Cloud-to-cloud via MCP & webhooks | Paste `https://<vm>/mcp` in `Devin -> Settings -> MCP Marketplace -> Custom MCP` (or `https://mcp.devin.ai/mcp` in `liftoff-mcp-proxy`) | `AGENTS.md` + shared Team Brain |
| **AWS Kiro (`kiro` / `kiro-cli`)** | `AGENT_CLI="kiro"` (`kiro-cli chat --no-interactive`) | `~/.kiro/settings/mcp.json` (`liftoff install-mcp`) + `https://<vm>/mcp` | `AGENTS.md` + spec-driven tasks |
| **Factory Droid (`droid`)** | `AGENT_CLI="droid"` (`droid exec ...`) | `~/.factory/mcp.json` (`liftoff install-mcp`) + `https://<vm>/mcp` | `AGENTS.md` + custom droids |
| **Nous Hermes Agent (`hermes`)** | `AGENT_CLI="hermes"` (`hermes chat -q ...`) + `hermes3:8b` Ollama weights | Stdio `liftoff mcp` & Streamable HTTP `https://<vm>/mcp` | Self-improving skill sync + Team Brain |
| **Pi Coding Agent (`pi` / `omp`)** | `AGENT_CLI="pi"` (`pi -p ...`) | Stdio `liftoff mcp` & `.agents/skills/` | Native `.agents/skills/` |
| **Prime Agent (`prime`)** | `AGENT_CLI="prime"` (`prime agent run ...`) | Streamable HTTP `https://<vm>/mcp` & OpenAPI `/openapi.json` | Persistent Python RLM + SQLite `agent.db` |
| **Qwen Code / QM (`qwen` / `qm`)** | `AGENT_CLI="qwen"` (or `qm` alias, `qwen -p ...`) | `~/.qwen/settings.json` (`liftoff install-mcp`) + `https://<vm>/mcp` | `AGENTS.md` + Ollama/vLLM weights |

## Unified Claude & OpenAI Codex / ChatGPT Plugin (`liftoff plugin`)

LiftOff ships a dual-manifest plugin bundle (`plugins/cloud-agent/`) compatible with **Anthropic Claude Code / Desktop / Cowork** (`.claude-plugin/marketplace.json`) and **OpenAI Codex Desktop / ChatGPT Workspace** (`agent-plugins.org` v1.0.0 `plugin.json` + `.agents/plugins/marketplace.json`), with `.mcp.json` auto-wired out of the box:

```bash
# Install LiftOff's unified plugin + 14 skills + MCP into local Claude & OpenAI Codex:
npx --yes @tntgrowth/liftoff plugin install

# Verify version parity, frontmatter & SHA-256 content digest across both catalogs:
npx --yes @tntgrowth/liftoff plugin verify

# Export a credential-free remote /mcp connector plugin for teammates (Claude + Codex + ChatGPT):
npx --yes @tntgrowth/liftoff plugin export \
  --url https://retention.yourteam.com \
  --name retention-desk \
  --out ./release/retention-desk-plugin

# Enroll marketers, analysts, or operators into Managed Team Guardrails (PreToolUse + Stop auto-save):
npx --yes @tntgrowth/liftoff guard enroll --role marketer --user cate@company.com
```

## 1-Command Local MCP Registration

Running `liftoff install-mcp` registers the local `liftoff` stdio MCP server across Claude Desktop, Claude Code, Codex, and Gemini CLI, and automatically wires `~/.copilot/mcp-config.json`, `~/.gemini/antigravity/mcp_config.json`, `~/.kiro/settings/mcp.json`, `~/.factory/mcp.json`, and `~/.qwen/settings.json` whenever those tools are present on your machine:

```bash
# Auto-detect and wire installed local coding harnesses:
npx --yes @tntgrowth/liftoff install-mcp

# Switch a 24/7 cloud VM agent or failover chain across any supported CLI:
npx --yes @tntgrowth/liftoff switch-account copilot
npx --yes @tntgrowth/liftoff accounts chain "claude,codex,agy,copilot,kiro,droid,hermes,pi,qwen"
```

## Connecting Devin & Cloud Coding Agents Over `/mcp`

Cloud-hosted engineering agents like **Devin** connect directly to your LiftOff VM over **Streamable HTTP `/mcp`**:

1. Open **Devin -> Settings -> MCP Marketplace -> Add Custom MCP**.
2. Set `url` to `https://<your-vm-host>/mcp` (`transport: "http"`) with your scoped LiftOff bearer token.
3. Devin can now query pre-analyzed incidents (`liftoff_get_briefing`), read `[CANON | LIVE]` facts (`liftoff_team_brain`), and stage external actions into `/actions` for Slack approval.

## Installing & Security-Scanning `SKILL.md` Bundles (`liftoff skills`)

LiftOff is compatible with the open `npx skills add` ecosystem and scans every third-party `SKILL.md` and bundled script before writing a single file into `agent/workspace/`:

```bash
# Scan a GitHub repository, HTTPS URL, or local folder without installing:
npx --yes @tntgrowth/liftoff skills scan owner/repo --skill seo-audit

# Scan and install into both .agents/skills/ (Codex, Gemini, Antigravity, Hermes) and .claude/skills/:
npx --yes @tntgrowth/liftoff skills add owner/repo --skill seo-audit --sync-vm

# Verify SHA-256 lockfile integrity (agent/skills-lock.json) or remove a skill:
npx --yes @tntgrowth/liftoff skills list
npx --yes @tntgrowth/liftoff skills remove seo-audit
```

The built-in **Skill Security Scanner** blocks installation (`exit 2`) if any `SKILL.md` or bundled helper script contains prompt-injection overrides, Trojan Source bidirectional/zero-width Unicode, `.secrets.env` or SSH/environment exfiltration, `169.254.169.254` cloud metadata SSRF, `curl | sh` remote code execution pipes, symlinks, binary executables, or sandbox/billing guard bypasses.

## Composable VM Architecture: Harness x Open-Weight Brain x Toolpacks

LiftOff stays a pure infrastructure, secret-vault, and memory layer while letting you mix and match any **Agent Harness** ("hands"), **Open-Weight Model** ("brain" on `127.0.0.1:11434`), and **VM Workstation Toolpack** (`--tools`) on a single cloud VM:

```bash
# Inspect all available harnesses and modular workstation toolpacks:
npx --yes @tntgrowth/liftoff toolpacks

# Example 1: Self-hosted GitHub PR code reviewer on GCP (OpenCode + Qwen 2.5 Coder 7B + gh + ripgrep)
npx --yes @tntgrowth/liftoff deploy -c gcp \
  --harness opencode \
  --model qwen2.5-coder:7b \
  --tools github,devtools \
  --always-on --no-sources --no-alerts --allow-paid

# Example 2: GitLab MR & Python data reviewer on Hetzner (Nous Hermes + GLM-4 9B + glab + uv)
npx --yes @tntgrowth/liftoff deploy -c hetzner \
  --harness hermes \
  --model glm4:9b \
  --tools gitlab,python \
  --always-on --no-sources --no-alerts --allow-paid
```

| Toolpack (`--tools`) | Installed VM Binaries | Typical Agent Use Case |
|---|---|---|
| `github` (`gh`) | `gh`, `rg`, `diff`, `patch` | Fetching PR diffs, checking Actions runs, and posting PR code reviews (`GITHUB_TOKEN` bridged to `GH_TOKEN` in RAM `tmpfs`). |
| `gitlab` (`glab`) | `glab`, `rg`, `diff`, `patch` | GitLab merge-request diffs and MR review notes (`GITLAB_TOKEN`). |
| `devtools` (`rg`) | `rg`, `fd`, `diff`, `patch`, `tree` | Fast codebase search and patch inspection for coding harnesses. |
| `python` (`uv`) | `python3`, `venv`, `uv` | Python MCP servers, `dbt`, data analysis, and `hermes-agent`. |
| `database` (`sql`) | `psql`, `mysql`, `sqlite3` | Read/admin SQL schema diagnostics alongside `liftoff guard`. |
| `kubernetes` (`k8s`) | `kubectl` | Cluster health checks, rollout inspection, and pod log triage. |
| `browser` | `xvfb-run`, `chromium` | Isolated headless Chromium sandbox for portals with no API. |
