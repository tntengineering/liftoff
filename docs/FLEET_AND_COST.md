# Fleet, capacity & cost

Manage multiple agents from the **Agents & Cost** tab (`/agents`), in chat (`/agents`, `/pause`, `/cost`), or via the `liftoff` CLI across Node, Python, Go, and Rust.

## Choose where to start

Open `liftoff setup` for a guided preview on your computer. You can try an example without opening a hosting account. Local jobs need a running computer. To continue while your laptop is closed, use an existing server or compare cloud options.

For the Node CLI, `liftoff deploy -c gcp --dry-run` checks the estimated base price without provisioning. The default policy stops at a billing advisory for paid or metered resources. Check your provider's current quote, available credits and usage rates before authorizing a deployment. The `--allow-paid` flag accepts charges. The `--strict-free` flag blocks these resources even with approval. Direct provider links and standalone provider scripts operate outside this check.

## Fleet lifecycle commands

```bash
# List agents, schedules, status, and monthly infrastructure cost:
liftoff agents list

# Share an existing server if it has enough capacity:
liftoff agents add "Churn Signal Radar" --cli claude --schedule "Every hour" --share-host

# Pause or resume an agent (preserves full SQLite & external DB history):
liftoff pause churn-signal-radar
liftoff resume churn-signal-radar

# Decommission cloud timers/VM and remove from fleet:
liftoff agents remove churn-signal-radar --cloud
```

## Co-hosting, RAM safety & cross-cloud peer mesh

- **Shared servers.** Agents can share a fixed server fee. Higher usage and larger servers may cost more.
- **Paused jobs.** Check whether the VM actually stopped with `liftoff cost --fleet --live`. Disks, backups and secret storage can still incur charges.
- **Capacity.** LiftOff estimates memory needs and compares compute tiers. Check provider quotes before upgrading.
- **Cross-cloud peer mesh (`link-peer` / `dispatch-peer`):** Agents on separate VMs or different clouds (GCP, DigitalOcean, Render, Railway, Fly.io) exchange signed handoffs over HTTPS (`HMAC-SHA256` via `AGENT_MESH_SECRET`).

## Cross-platform cost engine (`/cost`)

```bash
liftoff cost --fleet --live
```

The report estimates monthly costs from configuration and optional live machine checks. It does not read invoices. The month-to-date estimate prorates the current rate, so it cannot reconstruct prior machine sizes or uptime.

| Platform | Detection method | Estimated monthly base cost |
|---|---|---|
| **AI usage** | Subscription and API settings | Excluded. Check plan limits, subscription fees and any enabled usage billing. |
| **Google Cloud (`gcp`)** | VM, zone, disk, external IPv4 | About $3.65 for [external IPv4](https://cloud.google.com/vpc/network-pricing#ipaddress) at 730 hours before credits if [free allowances](https://cloud.google.com/free/docs/free-cloud-features) cover compute and disk. |
| **AWS Lightsail (`lightsail`)** | Linux bundle with public IPv4 | [$7 for 1 GB](https://aws.amazon.com/lightsail/pricing/) before credits |
| **Microsoft Azure (`azure`)** | VM size | About $7.59 for Standard_B1s compute. Check regional prices, disk and network costs. |
| **DigitalOcean (`digitalocean`)** | Droplet RAM (`/proc/meminfo` + DMI) + optional Spaces | `$4.00` to `$6.00/mo` (shared across co-hosted agents) |
| **Linode / Akamai (`linode`)** | DMI vendor + Nanode / Standard RAM tier | `$5.00/mo` (`g6-nanode-1`) |
| **Hetzner (`hetzner`)** | DMI vendor + RAM tier (`CX22` / `CX32`) | `~$4.50/mo` |
| **Cloudflare (`cloudflare`)** | Containers or storage only | [Workers Paid](https://developers.cloudflare.com/containers/platform/pricing/) costs $5 per account plus usage for Containers. The `--storage-only` route uses [metered R2](https://developers.cloudflare.com/r2/pricing/) without provisioning Containers. |
| **Fly.io / Render / Railway** | `FLY_VM_MEMORY_MB` or starter plan mapping | `$1.94` to `$7.00/mo` |
| **Docker / Local** | Self-hosted container or workstation | `$0.00/mo` |
