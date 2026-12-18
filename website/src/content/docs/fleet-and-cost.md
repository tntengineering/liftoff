---
title: Fleet, capacity & cost
description: Co-host multiple agents on one server for $0.00/mo extra compute, monitor VM RAM headroom, link cross-cloud peers, and inspect live monthly spend.
---

Manage multiple agents from the **Agents & Cost** tab (`/agents`), in chat (`/agents`, `/pause`, `/cost`), or via `npm run agent:fleet`.

## Fleet lifecycle commands

```bash
# List agents, schedules, status, and monthly infrastructure cost:
npm run agent:fleet -- list

# Add a co-hosted agent on your existing server ($0.00/mo extra compute):
npm run agent:fleet -- add "Churn Signal Radar" --cli claude --schedule "Every hour" --share-host

# Pause or resume an agent (preserves full SQLite & external DB history):
npm run agent:fleet -- pause churn-signal-radar
npm run agent:fleet -- resume churn-signal-radar

# Decommission cloud timers/VM and remove from fleet:
npm run agent:fleet -- remove churn-signal-radar --cloud
```

## Co-hosting, RAM safety & cross-cloud peer mesh

- **`$0.00/mo` co-hosting (`--share-host`):** On Linux VPS hosts, each agent uses isolated `/opt/<slug>`, `/var/lib/<slug>`, and `<slug>-run.timer` units, never double-counting shared server bills.
- **Paused GCP VMs drop to `$0.00/mo` compute:** Pausing an unshared Google Cloud agent stops the Compute Engine VM (`TERMINATED`) while retaining persistent disk, GCS backups, and Secret Manager tokens.
- **VM RAM headroom & upgrade price delta:** LiftOff estimates peak RAM across co-hosted agents, `team` workers, UI servers, and `ollama` models, recommending the next tier with exact monthly price delta (`+$X.XX/mo`) before OOM occurs.
- **Cross-cloud peer mesh (`link-peer` / `dispatch-peer`):** Agents on separate VMs or different clouds (GCP, DigitalOcean, Render, Railway, Fly.io) exchange signed handoffs over HTTPS (`HMAC-SHA256` via `AGENT_MESH_SECRET`).

## Cross-platform cost engine (`/cost`)

```bash
npm run agent:cost -- --fleet --live
```

| Platform | Detection method | Typical monthly host cost |
|---|---|---|
| **AI token usage** | Verifies `ALLOW_API_KEY_BILLING=false` | `$0.00/mo` |
| **Google Cloud (`gcp`)** | `GCE_MACHINE_TYPE`, `GCP_REGION`, live `RUNNING`/`TERMINATED` state | `$0.00/mo` (`e2-micro` US Always-Free or paused) or `~$6.91/mo` standard |
| **AWS Lightsail (`lightsail`)** | AWS DMI + RAM tier | `$3.50` to `$5.00/mo` |
| **Microsoft Azure (`azure`)** | `AZURE_VM_SIZE` (`Standard_B1s` / `Standard_B1ms`) | `$0.00/mo` (12-mo free tier) or `~$7.59/mo` pay-as-you-go |
| **DigitalOcean (`digitalocean`)** | Droplet RAM (`/proc/meminfo` + DMI) + optional Spaces | `$4.00` to `$6.00/mo` (shared across co-hosted agents) |
| **Linode / Akamai (`linode`)** | DMI vendor + Nanode / Standard RAM tier | `$5.00/mo` (`g6-nanode-1`) |
| **Hetzner (`hetzner`)** | DMI vendor + RAM tier (`CX22` / `CX32`) | `~$4.50/mo` |
| **Cloudflare (`cloudflare`)** | R2 `<10 GB` + Access `<=50` users free tiers + Containers | `$0.00` to `$5.00/mo` |
| **Fly.io / Render / Railway** | `FLY_VM_MEMORY_MB` or starter plan mapping | `$1.94` to `$7.00/mo` |
| **Docker / Local** | Self-hosted container or workstation | `$0.00/mo` |
