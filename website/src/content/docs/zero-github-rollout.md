---
title: Zero-GitHub org rollout
description: Pre-install LiftOff across a Claude Team or Enterprise organization, OpenAI Codex fleet, or MDM-managed workstations.
---

With LiftOff pre-installed across an organization, teammates never visit `github.com`, clone a repository, or edit JSON files. They open **Claude** or **Codex** and describe the agent they want in plain English.

## Upload inside `claude.ai` admin settings

For **Claude Team & Enterprise** administrators:

1. Download `cloud-agent-skill.zip` (attached to every GitHub Actions CI run under `cloud-agent-portable-skill`, or built via `npm run pack:skill`).
2. Open `claude.ai` -> **Organization settings** -> **Plugins & skills**.
3. Under **Policy**, confirm **Skills** and **Cloud code execution and file creation** are enabled.
4. Click **Add** -> **Upload a skill** and select `cloud-agent-skill.zip`.

Every member of the organization receives the skill across Claude Desktop and Claude Code.

## Claude Code marketplace & MDM `managed-settings.json`

In **Claude Code**, add the plugin directly:

```text
/plugin marketplace add tntengineering/liftoff
/plugin install cloud-agent@liftoff
```

For fleet-wide MDM deployment (Jamf, Kandji, Intune), place `deploy/admin/claude-managed-settings.json` at the system path:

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

## OpenAI Codex & Gemini CLI fleet script

Deploy `deploy/admin/mdm-install-fleet.sh` via MDM (or run `./deploy/install-skills.sh` on any workstation) to install self-contained offline skills into:

- `/etc/codex/skills/` (system-wide OpenAI Codex skills)
- `~/.claude/skills/`, `~/.agents/skills/`, and `~/.gemini/skills/`
- Local MCP client configs (`claude_desktop_config.json`, `~/.codex/config.toml`, `~/.claude.json`, `~/.gemini/settings.json`)
