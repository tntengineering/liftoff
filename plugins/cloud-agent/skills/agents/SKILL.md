---
name: agents
description: >-
  Add additional autonomous agents (optionally co-hosted on your existing server for $0 extra
  infra cost), list your agent fleet, pause or resume scheduled runs, remove/decommission agents,
  or add/pause/remove specialist sub-agents in Multi-Agent Team mode.
---

# Manage Multiple Agents, Pause/Resume & Team Sub-Agents (`/agents`)

> **Non-Technical Concierge Rule:** **Run these commands quietly on the user's behalf—NEVER ask a non-technical user to type `npm run ...` or `--flags`!** If they opened chat outside their agent folder (e.g. Desktop or Home), find their agents in `~/CloudAgents/*` automatically. Mention they can also click **Pause**, **Resume**, **Remove**, or **+ Add Another Agent** visually in the **Agents & Cost** tab (`/agents`) of their web browser dashboard!

Help the user manage their fleet of autonomous agents **or** specialist sub-agents inside `AGENT_MODE=team` in plain English—with zero server or cloud console commands required from them.

## 1. Fleet-Level Commands (Multiple Autonomous Agents)

- **List all agents, active/paused states & monthly cost:**
  ```bash
  npm run --silent agent:fleet -- list
  ```
- **Add an additional autonomous agent (`~/CloudAgents/<slug>`):**
  - Ask what the new agent should do, how often it should run, and whether they want to **pack it onto their existing server/VM (`--share-host`) for $0.00/mo extra infra cost**!
  ```bash
  npm run agent:fleet -- add "<New Agent Name>" --cli <claude|codex|gemini> --schedule "<plain English schedule>" --share-host
  ```
  - Then customize `<destDir>/agent/RUBRIC.md` (and connectors via `npm --prefix <destDir> run agent:connect -- ...`) and deploy (`./deploy/deploy-ssh-vm.sh` or `./deploy/provision-gcp.sh`).
- **Pause an agent (vacation, off-season campaign, or maintenance):**
  ```bash
  npm run agent:fleet -- pause [agent-slug]
  ```
  - On **Google Cloud**: automatically stops the GCE VM (unless shared with another active agent) so **compute cost drops to $0.00/mo** while preserving 90-day SQLite history, GCS backups, and Secret Manager sessions!
  - On **SSH / Linux VPS**: disables `<slug>-run.timer` and `<slug>-trigger-watcher.service` immediately so zero scheduled runs fire until resumed.
- **Resume a paused agent:**
  ```bash
  npm run agent:fleet -- resume [agent-slug]
  ```
- **Remove / decommission an agent:**
  - Always confirm with the user before deleting cloud resources (`--cloud`) or local files (`--purge-local`)! Note that GCP teardown preserves GCS SQLite backups by default for safety.
  ```bash
  npm run agent:fleet -- remove <agent-slug> --cloud
  ```

---

## 2. Specialist Sub-Agents Inside `AGENT_MODE=team` (`agent/team.json`)

If the user means adding, pausing, or removing a **specialist sub-agent** (e.g. `security-auditor`, `copywriter`, `data-analyst`) inside the current project's `Orchestrator -> Specialists -> QA Reviewer` team:

- **Add a new specialist sub-agent role:**
  ```bash
  npm run agent:fleet -- add-role <role-name> --cli <claude|codex|gemini|inherit> --sandbox <read-only|workspace-write> --instructions "<plain-English role prompt>"
  ```
  *(Ensure `AGENT_MODE="team"` in `agent.config.env` if they want team orchestration active!)*
- **Pause or resume a specialist sub-agent:**
  ```bash
  npm run agent:fleet -- pause-role <role-name>
  npm run agent:fleet -- resume-role <role-name>
  ```
- **Remove a specialist sub-agent:**
  ```bash
  npm run agent:fleet -- remove-role <role-name>
  ```
