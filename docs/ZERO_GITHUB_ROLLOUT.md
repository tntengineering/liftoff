# Zero-GitHub Rollout Guide (Pre-Install in Claude & Codex)

With this setup, a non-technical teammate or external user **never visits `github.com`, never creates a Git repository, and never installs `gh`**.

They simply open **Claude** or **Codex** on their computer and say:
> *"Move my agent in this folder to run in the cloud every weekday at 8:30am."*

---

## 1. Organization-Wide Zero-Touch Push (Recommended for Teams)

### A. Claude Team / Enterprise (0 Clicks for Teammates)
1. Open **`claude.ai`** -> **Admin Settings** -> **Claude Code / Managed Settings** (or deploy `/Library/Application Support/ClaudeCode/managed-settings.json` via MDM).
2. Paste the contents of [`deploy/admin/claude-managed-settings.json`](../deploy/admin/claude-managed-settings.json):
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
   *(If `tntengineering/agent-starter` is private, either host the marketplace JSON/bundle on an internal URL or use the MDM offline installer below; if public, every teammate gets auto-updates out of the box!)*
3. Every person on your team immediately gets **`/cloud-agent:launch`**, **`/cloud-agent:status`**, **`/cloud-agent:run-now`**, **`/cloud-agent:share`**, and **`/cloud-agent:secrets`** the next time they open Claude Code.

### B. OpenAI Codex + Claude Code via MDM (Jamf / Kandji / Intune)
Deploy [`deploy/admin/mdm-install-fleet.sh`](../deploy/admin/mdm-install-fleet.sh) via your MDM tool. It installs the **self-contained offline skills** (with the entire starter template embedded inside the skill folder!) into:
- `/etc/codex/skills/` (system-wide admin skills automatically loaded by Codex for every user)
- `~/.claude/skills/` and `~/.agents/skills/`

---

## 2. One-Command `npx` Install (For External Users — Zero GitHub)

Once published to npm (or internal Google Artifact Registry npm):

```bash
npx subscription-agent-starter install-skills
```

Or scaffold a standalone local agent folder directly without installing global skills:

```bash
npx subscription-agent-starter create ~/CloudAgents/my-agent
```

---

## 3. Slack / Email `.zip` Drop (For Claude Desktop Point-and-Click Users)

Every CI run (or `npm run pack:skill`) builds **`release/cloud-agent-skill.zip`**, which embeds `SKILL.md` + `scaffold.sh` + the prebuilt `template/` directory.

Share `cloud-agent-skill.zip` in Slack:
- **Claude Desktop / Web:** Drag `cloud-agent-skill.zip` into **Settings -> Capabilities -> Skills -> Upload Skill**.
- **Codex / Terminal:** Unzip into `~/.agents/skills/`.

---

## 4. How Deployment Works Without GitHub

1. **Offline Local Scaffolding:** When `/cloud-agent:launch` (or `cloud-launch` in Codex) starts outside a project, it runs its bundled `scaffold.sh ~/CloudAgents/<name>`—creating a runnable project in milliseconds with **zero internet or GitHub access**.
2. **Direct-to-Cloud Provisioning:** `./deploy/provision-gcp.sh` uploads the local folder straight to **Google Cloud Build (`gcloud builds submit .`)** -> **Artifact Registry** -> **Runner VM** + **Optional Cloud Run Google Sign-In Dashboard**.
3. **Direct Day-2 Updates:** Whenever the user asks to change their schedule, update instructions, or add an admin email, the skill runs **`npm run agent:cloud -- deploy`**, pushing changes straight from their laptop to Google Cloud without `git` or GitHub!
