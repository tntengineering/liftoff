# Fleet Lifecycle (`add` / `pause` / `remove`) & Infrastructure Cost (`/cost`)

Run multiple agents on the same server, pause or decommission agents at any time, and inspect monthly and month-to-date infrastructure spend across any cloud provider.

---

## 1. Web Dashboard & Chat Controls

1. **Web Dashboard (`/agents`):**
   - Open **Agents & Cost** in the top navigation bar to view monthly server cost, month-to-date spend, `$0.00/mo` token usage, and estimated API savings.
   - Add another agent (co-hosted on your existing server at `$0.00/mo` extra by default), or pause, resume, and remove existing agents and specialist sub-agents.
2. **Chat Controls (`/cost`, `/agents`, `/pause`):**
   - *"How much are my agents costing me right now?"*
   - *"Add a second agent called Churn Signal Radar that runs every hour on my existing server."*
   - *"Pause Churn Signal Radar while I'm away."*
   - *"Resume Churn Signal Radar."*
   - *"Remove my old test agent."*

---

## 2. CLI Reference (`npm run agent:fleet`)

Every agent you create or deploy is automatically discovered across `~/CloudAgents/*` and `~/.liftoff/agents.json`.

```bash
# List all agents, active/paused status, schedule, and monthly infra cost:
npm run agent:fleet -- list

# Spin up a 2nd or 3rd agent packed onto your EXISTING server/VM for $0.00/mo extra infra:
npm run agent:fleet -- add "Churn Signal Radar" --cli claude --schedule "Every hour" --share-host

# Pause an agent (e.g. during holidays or between campaigns — preserves 100% of SQLite memory!):
npm run agent:fleet -- pause churn-signal-radar
# (Shorthand: npx liftoff pause [slug])

# Resume a paused agent:
npm run agent:fleet -- resume churn-signal-radar
# (Shorthand: npx liftoff resume [slug])

# Decommission cloud timers/VM and remove from fleet:
npm run agent:fleet -- remove churn-signal-radar --cloud
```

### How `--share-host` Keeps Additional Agents at `$0.00/mo` (Plus Safety Guardrails)
- **On Any SSH Linux VPS (DigitalOcean, Hetzner, Lightsail, Linode):** Each agent installs into its own isolated `/opt/<slug>`, `/var/lib/<slug>`, `/etc/agent-starter/<slug>.config.env`, and `<slug>-run.timer` (with auto-incremented UI ports `8080`, `8081`, `8082`...). Packing 2–3 lightweight scheduled agents onto one `$4.50–$6.00/mo` VPS adds **$0.00/mo** in server cost.
- **Automatic VM Upgrade Safety & Price-Delta Advisor:** LiftOff calculates estimated peak RAM across co-hosted agents, multi-agent `team` workers, self-hosted UI processes, and local `ollama` weights. Before a server runs out of RAM, `/agents` and `npm run agent:cost` flag the bottleneck and display the exact next VM tier and **monthly price difference (`+$X.XX/mo`)**.
- **Cross-VM & Cross-Platform Peer Mesh (`link-peer` / `dispatch-peer`):** Agents running on separate VMs or completely different clouds (e.g. DigitalOcean <-> Render <-> Railway <-> Fly.io <-> GCP) communicate over HMAC-SHA256 authenticated HTTPS (`AGENT_MESH_SECRET`):
  ```bash
  # Subscribe this agent to pre-analyzed findings from a peer running on Render:
  npm run agent:fleet -- link-peer render-renewals https://renewals-agent.onrender.com --platform render

  # Push an immediate handoff event to a peer on DigitalOcean and trigger its run:
  npm run agent:fleet -- dispatch-peer https://gtm-agent.ondigitalocean.app "VIP Lead Escalation" "Series B account needs immediate review" --force
  ```
- **On Google Cloud (GCP):** Co-hosted agents can share the same `<donor>-runner` VM while writing to isolated GCS buckets (`<project>-<slug>`). And when you **pause** an unshared GCP agent (`liftoff pause`), LiftOff automatically stops the GCE VM (`TERMINATED`) so **compute billing drops to `$0.00/mo`** while keeping your disk, persistent SQLite backups, and OAuth secrets intact!

---

## 2. Managing Specialist Sub-Agents Inside `AGENT_MODE=team`

Want to add, pause, or remove a specialist worker inside your current agent's `Orchestrator -> Specialists -> QA Reviewer` pipeline (`agent/team.json`)?

```bash
# Add a new specialist role (auto-creates agent/roles/security-auditor.md + updates agent/team.json):
npm run agent:fleet -- add-role security-auditor --cli codex --sandbox read-only \
  --instructions "Audit PRs and dependency diffs for auth bypasses, leaked tokens, and SSRF."

# Temporarily pause a specialist role without deleting its prompt:
npm run agent:fleet -- pause-role security-auditor

# Resume or remove a specialist role:
npm run agent:fleet -- resume-role security-auditor
npm run agent:fleet -- remove-role security-auditor
```

---

## 3. Platform-Agnostic Infrastructure Cost Meter (`/cost`)

Run **`/cost`** in chat, visit **`GET /api/cost`** (or look at the top bar of your Web Dashboard), or run:

```bash
# Instant estimate from config + SQLite run history:
npm run agent:cost

# Probe live GCP VM states / SSH VPS RAM & vendor DMI + deduplicate shared fleet servers:
npm run agent:cost -- --fleet --live
```

### How LiftOff Knows Your Cost on Every Platform

| Platform | How LiftOff Detects & Calculates Cost | Typical Monthly Infra Cost |
|---|---|---|
| **AI Model / Token Usage (All Platforms)** | Verifies `ALLOW_API_KEY_BILLING=false` (API keys stripped) and counts month-to-date runs & items in `agent.db` to estimate API token bills saved | **`$0.00 / mo`** extra |
| **Google Cloud (`gcp`)** | Reads `GCE_MACHINE_TYPE`, `GCP_REGION`, `GCE_DISK_SIZE_GB`, `GCP_RUNTIME_SECRETS`, and live VM status (`RUNNING` vs `TERMINATED` when `--live` is set) | **`$0.00 / mo`** (`e2-micro` US Always-Free Tier or stopped VM) • `~$6.91 / mo` standard list |
| **DigitalOcean (`digitalocean`)** | Auto-detects Droplet RAM over SSH (`/proc/meminfo` + DMI `DigitalOcean`) or `VPS_RAM_MB`, plus Spaces S3 if configured | **`$4.00 – $6.00 / mo`** (shared across all agents on that Droplet!) |
| **Hetzner Cloud (`hetzner`)** | Auto-detects DMI `Hetzner` + RAM tier (`CX22` / `CX32`) | **`~$4.50 / mo`** |
| **AWS Lightsail / EC2 (`lightsail`)** | Auto-detects AWS/Amazon DMI + RAM tier | **`$3.50 – $5.00 / mo`** |
| **Linode / Vultr / Any VPS (`linode`, `vultr`, `vps`)** | Auto-detects DMI vendor + RAM tier (or uses exact `INFRA_MONTHLY_COST_USD` override if set) | **`$5.00 – $6.00 / mo`** |
| **Cloudflare (`cloudflare`)** | Checks R2 `<10 GB` Free Tier + Cloudflare Access `<=50` users Free Tier + Workers plan | **`$0.00 – $5.00 / mo`** |
| **Fly.io / Render / Railway** | Maps `FLY_VM_MEMORY_MB` (`$1.94–$5.70/mo`) or Render/Railway starter plans (`$0` when paused/stopped) | **`$1.94 – $7.00 / mo`** |
| **Docker / Local (`docker`, `local`)** | Self-hosted container or workstation + optional S3/R2 storage | **`$0.00 / mo`** |

> **Custom Invoice Override:** Have reserved instances, startup credits, or a custom bare-metal server? Set `INFRA_MONTHLY_COST_USD="4.20"` in `agent.config.env` and `/cost` will use your exact price across single-agent and shared-fleet calculations!
