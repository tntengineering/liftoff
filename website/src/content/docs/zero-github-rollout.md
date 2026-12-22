---
title: Zero-GitHub org rollout
description: Roll out LiftOff plugins, credential-free /mcp desk connectors, and role-based safety guardrails across Claude Team/Enterprise, OpenAI Codex, and MDM workstations.
---

Rolling an AI agent workflow out to marketing, revenue, finance, or operations teams usually stalls the moment someone has to create a GitHub account, clone a repository, paste API keys into JSON files, or worry about breaking a production branch. Use LiftOff's zero-GitHub org rollout tools when an administrator or lead engineer wants to pre-install skills, share a credential-free remote `/mcp` plugin package, and enroll teammates inside role-scoped safety guardrails.

With LiftOff pre-installed, teammates open **Claude**, **Codex**, **ChatGPT**, or **Gemini** and work in plain English from day one.

## 1. Install the unified local plugin (`liftoff plugin install`)

Maintaining separate skill folders for Anthropic Claude and OpenAI Codex causes version drift across laptops. Run `liftoff plugin install` on any workstation (or inside an onboarding script) to install LiftOff's dual-manifest plugin (`plugins/cloud-agent/`: `.claude-plugin/marketplace.json` + OpenAI `agent-plugins.org` v1.0.0 `plugin.json`), all 14 skills, and all 41 MCP tools in a single step.

**Plain-English Chat Prompt:**

```text
Install LiftOff's unified Claude and OpenAI Codex plugin bundle on this workstation and verify SHA-256 content parity across both plugin manifests.
```

**CLI commands + sample output:**

```bash
# Install across both Claude (Desktop/Code/Cowork) and OpenAI Codex (or pass --target claude|codex):
npx --yes @tntgrowth/liftoff@latest plugin install

# Verify manifest schema, skill frontmatter, and SHA-256 file digests:
npx --yes @tntgrowth/liftoff@latest plugin verify
```

```text
[OK] Verified cloud-agent@liftoff (14 skills, MCP wired, zero secret findings)
[OK] Installed Claude plugin + OpenAI Codex marketplace entry + 41-tool stdio MCP config
```

## 2. Share a credential-free remote `/mcp` plugin (`liftoff plugin export`)

Emailing `.env` files or raw bearer tokens so teammates can query a deployed cloud desk creates an immediate security audit failure. Run `liftoff plugin export --url https://<desk>` once your cloud desk is live: LiftOff generates a secret-scrubbed, dual-manifest plugin package pointed at `https://<desk>/mcp` so teammates install one folder or `.zip` into Claude Desktop, Claude Cowork, Codex Desktop, or ChatGPT Workspace and sign in with their own OAuth 2.1 / SSO identity (`Editor` or `Viewer`).

Every exported bundle runs `assertSafeExternalUrl()` and `scanForLeakedSecrets()` before writing files and records SHA-256 digests in its manifest.

**Plain-English Chat Prompt:**

```text
Export a credential-free remote /mcp plugin package for our live desk at https://retention.company.com so marketing and account leads can install it in Claude and ChatGPT without touching API keys or GitHub.
```

**CLI commands + sample output:**

```bash
# Generate a shareable, zero-secret plugin folder for Claude + OpenAI Codex + ChatGPT:
npx --yes @tntgrowth/liftoff@latest plugin export \
  --url https://retention.company.com \
  --name retention-desk \
  --display-name "Retention & VIP Ops Desk" \
  --out ./release/retention-desk-plugin

# Optional: zip the exported folder to upload in claude.ai Organization Settings or Slack:
cd ./release && zip -r retention-desk-plugin.zip retention-desk-plugin/
```

```text
[OK] Exported credential-free remote plugin: retention-desk
  - Remote /mcp endpoint: https://retention.company.com/mcp
  - Claude manifest:      ./release/retention-desk-plugin/.claude-plugin/marketplace.json
  - OpenAI manifest:      ./release/retention-desk-plugin/.agents/plugins/marketplace.json
  - Leaked secrets scan:  0 findings (safe to distribute across organization)
```

## 3. Enroll business roles in Managed Team Guardrails (`liftoff guard enroll`)

When marketers, analysts, or operations managers use local AI coding tools without guardrails, a single mistyped prompt can push straight to `main`, overwrite a Google Sheets formula column, publish an unreviewed WordPress page, or jump an ad budget past cap. Run `liftoff guard enroll --role <role>` to wrap each teammate's Claude and Codex sessions in automatic safety boundaries:

- **Real-time `PreToolUse` firewall:** Blocks `rm -rf`, `git push --force`, direct pushes to `main`/`master`, and `curl | sh`; intercepts live CMS publishes (`liftoff staging`), external client emails (`liftoff outbox`), sheet formula overwrites, and over-cap ad spend into `/actions` for human approval.
- **Isolated `liftoff/draft/*` sandbox worktrees:** Keeps every non-engineering edit inside `.agent-data/sandboxes/<user>` on a dedicated `liftoff/draft/<user>` branch so production code is never touched directly.
- **Automatic `Stop` deliverable snapshots:** Computes Post-Quantum dual digests (`SHA-256` + `SHA-384` / `SHA3-256`), quarantines any accidental secret files, and saves deliverables cleanly whenever a session closes.

| Role profile (`--role`) | Intended teammates | Default shell & branch policy |
|---|---|---|
| `marketer` | Content, paid media, lifecycle, brand | Confined to isolated `liftoff/draft/*` sandbox; live CMS publishes and budget jumps staged as draft twins; auto-saves deliverables on session stop. |
| `analyst` | RevOps, BI, finance, marketing analytics | Read-only SQL `SELECT` / `WITH` enforced (`DELETE`/`DROP` blocked); sheet formulas protected; isolated draft branch enforced. |
| `operator` | Account managers, support leads, ops | External client outbox quarantined; bulk CRM mutations capped and staged in `/actions`; protected `main` branch writes blocked. |
| `builder` | Engineers & technical owners | Full workspace build tools with `main`/`master` force-push protection, secret scan gates, and audit logging active. |

**Plain-English Chat Prompt:**

```text
Enroll cate@company.com with the marketer guardrail profile and sam@company.com with the analyst profile so their Claude and Codex sessions run in isolated draft sandboxes and stage any live CMS or budget changes for approval.
```

**CLI commands + sample output:**

```bash
# Enroll teammates by role (--role marketer | analyst | operator | builder, optional --global):
npx --yes @tntgrowth/liftoff@latest guard enroll --role marketer --user cate@company.com
npx --yes @tntgrowth/liftoff@latest guard enroll --role analyst --user sam@company.com

# Provision a fresh isolated draft worktree anytime or audit the org guardrail ledger:
npx --yes @tntgrowth/liftoff@latest guard isolate --user cate@company.com
npx --yes @tntgrowth/liftoff@latest guard ledger
```

```text
[OK] Enrolled Managed Team Guardrails (role=marketer, user=cate@company.com):
  - Policy file:     .agent-data/org-guardrails.json
  - Claude hooks:    .claude/settings.local.json (PreToolUse + Stop protected save)
  - Isolated work:   .agent-data/sandboxes/cate-company-com (branch liftoff/draft/cate-company-com)
```

## 4. Upload org-wide inside `claude.ai` admin settings

Use `claude.ai` Organization Settings when you want every member of a **Claude Team** or **Claude Enterprise** workspace to receive LiftOff (or your exported remote desk plugin) automatically without running any terminal command:

1. Build or download `cloud-agent-skill.zip` (attached to every GitHub Actions CI run under `cloud-agent-portable-skill`, built via `npm run pack:skill`, or zipped from `liftoff plugin export`).
2. Open `claude.ai` -> **Organization settings** -> **Plugins & skills**.
3. Under **Policy**, confirm **Skills** and **Cloud code execution and file creation** are enabled.
4. Click **Add** -> **Upload a skill** and select `cloud-agent-skill.zip` (and optionally add `https://<your-desk>/mcp` under **Organization settings -> Connectors**).

**Plain-English Chat Prompt (for any teammate once uploaded):**

```text
Check our Retention & VIP Ops Desk briefing for today, show any staged draft previews waiting for my approval, and summarize open items for Acme Corp.
```

## 5. Claude Code marketplace & MDM `managed-settings.json`

For engineering and hybrid fleets managed through **Jamf**, **Kandji**, **Microsoft Intune**, or ** FleetDM**, pre-configure Claude Code's marketplace or push `deploy/admin/claude-managed-settings.json` so every managed workstation enables `cloud-agent@liftoff` automatically.

In **Claude Code** interactive sessions:

```text
/plugin marketplace add tntengineering/liftoff
/plugin install cloud-agent@liftoff
```

For fleet-wide MDM deployment, place `deploy/admin/claude-managed-settings.json` at the system path:

- **macOS:** `/Library/Application Support/ClaudeCode/managed-settings.json`
- **Windows:** `C:\Program Files\ClaudeCode\managed-settings.json`
- **Linux:** `/etc/claude-code/managed-settings.json`

```json
{
  "extraKnownMarketplaces": {
    "liftoff": {
      "source": {
        "source": "github",
        "repo": "tntengineering/liftoff"
      },
      "autoUpdate": true
    }
  },
  "enabledPlugins": {
    "cloud-agent@liftoff": true
  }
}
```

## 6. OpenAI Codex & Gemini CLI MDM fleet script

Push `deploy/admin/mdm-install-fleet.sh` via MDM (or run `./deploy/install-skills.sh` on a workstation image) when you want offline-ready skills and MCP bindings pre-wired across OpenAI Codex, Claude, Gemini CLI, and `.agents/skills/` before an employee logs in:

```bash
# Run on a workstation or golden VM image (or deploy deploy/admin/mdm-install-fleet.sh via Jamf/Intune):
./deploy/install-skills.sh

# Connect a teammate's workstation to your shared cloud Team Brain URL in one command:
npx --yes @tntgrowth/liftoff@latest join https://retention.company.com/mcp
```

Installed fleet paths:

- `/etc/codex/skills/` (system-wide OpenAI Codex skills) and `.agents/plugins/marketplace.json`
- `~/.claude/skills/`, `~/.agents/skills/`, and `~/.gemini/skills/`
- Local MCP client configs (`claude_desktop_config.json`, `~/.codex/config.toml`, `~/.claude.json`, `~/.gemini/settings.json`, `~/.gemini/antigravity/mcp_config.json`)
