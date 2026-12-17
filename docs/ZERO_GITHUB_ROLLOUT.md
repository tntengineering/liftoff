# Pre-Installing LiftOff on Your Claude Org & Codex Fleet (Zero GitHub)

With **LiftOff** pre-installed on your organization, teammates **never visit `github.com`, never create a Git repository, and never configure JSON files**.

They simply open **Claude** (Desktop Cowork / Code tab or CLI) or **Codex** on their computer and say:
> *"I want to build an agent that checks our support queue every weekday at 8:30am and runs in the cloud even when my laptop is closed."*

Claude automatically activates the LiftOff `launch` wizard, interviews them one plain-English question at a time, explains that it uses their flat-rate subscription (zero API bills), scaffolds the project locally into `~/CloudAgents/<name>`, deploys to the cloud, and hands back their live dashboard URL.

---

## 1. Adding LiftOff to Your Claude Team / Enterprise Organization

There are **two ways** to push this across your Claude organization—choose whichever matches how your team uses Claude:

### Option A: Upload Inside `claude.ai` Admin Settings (No JSON or MDM Needed!)
Best for **Claude Team & Enterprise** admins who want a 60-second setup in the web browser:

1. Download **`cloud-agent-skill.zip`** (attached automatically to every GitHub Actions CI run under **Artifacts -> `cloud-agent-portable-skill`**, or build locally with `npm run pack:skill`).
2. In your browser, go to **`claude.ai`** -> **Organization settings** -> **Plugins & skills**.
3. Open the **Policy** tab and confirm **Skills** and **Cloud code execution and file creation** are toggled **ON**.
4. Click **"Add"** (top right) -> **"Upload a skill"** (or *Upload a plugin*) and select `cloud-agent-skill.zip`.
   *(Once this GitHub repo is public, you can also register the GitHub marketplace URL directly in **Plugins & skills** for automatic updates!)*
5. Every teammate immediately receives the skill across **Claude Desktop (Cowork / Code)** and **Claude Code**.

### Option B: `managed-settings.json` (For MDM / Jamf / Kandji / Intune on Claude Code)
If you manage developer or operator machines via MDM and want **Claude Code** to auto-install and auto-update the plugin from GitHub (once the repo is public):

Copy [`deploy/admin/claude-managed-settings.json`](../deploy/admin/claude-managed-settings.json) to the system managed-settings path:
- **macOS:** `/Library/Application Support/ClaudeCode/managed-settings.json`
- **Windows:** `C:\Program Files\ClaudeCode\managed-settings.json`
- **Linux:** `/etc/claude-code/managed-settings.json`

*(Want to test the JSON on just **your own** Mac first before rolling out org-wide? Paste those two keys—`extraKnownMarketplaces` and `enabledPlugins`—into your personal `~/.claude/settings.json`!)*

```json
{
  "extraKnownMarketplaces": {
    "agent-starter": {
      "source": {
        "source": "github",
        "repo": "tntengineering/agent-starter"
      },
      "autoUpdate": true
    }
  },
  "enabledPlugins": {
    "cloud-agent@agent-starter": true
  }
}
```

---

## 2. Pre-Installing for OpenAI Codex & Gemini CLI Fleets

Deploy [`deploy/admin/mdm-install-fleet.sh`](../deploy/admin/mdm-install-fleet.sh) via MDM (or run `./deploy/install-skills.sh` on any machine). It installs the **self-contained offline skills** (embedding the full LiftOff starter template inside the skill folder) into:
- `/etc/codex/skills/` (system-wide OpenAI Codex admin skills)
- `~/.claude/skills/`, `~/.agents/skills/`, and `~/.gemini/skills/`

---

## 3. External / Open-Source Users (1-Command `npx`)

```bash
npx subscription-agent-starter install-skills
```
Or create a standalone local project directly:
```bash
npx subscription-agent-starter create ~/CloudAgents/my-agent
```
