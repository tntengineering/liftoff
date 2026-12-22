# Fleet, capacity & cost

Manage multiple agents from the **Agents & Cost** tab (`/agents`), in chat (`/agents`, `/pause`, `/cost`), or via the Node CLI. Interactive offboarding works in Node, Python, Go and Rust.

Run `liftoff status --json` in the agent folder to check the last local evidence. A saved schedule alone cannot confirm a running scheduler. For Google Cloud, use `liftoff cloud status` for the VM status. Check the timer on the host separately. If more than one folder has the same name, copy the full path from `liftoff agents list`.

## Choose where to start

Open `liftoff setup` for a guided preview on your computer. You can try an example without opening a hosting account. Local jobs need a running computer. To continue while your laptop is closed, use an existing server or compare cloud options.

For the Node CLI, `liftoff deploy -c gcp --dry-run` checks the estimated base price without provisioning. The default policy stops at a billing advisory for paid or metered resources. Check your provider's current quote, available credits and usage rates before authorizing a deployment. The `--allow-paid` flag accepts charges. The `--strict-free` flag blocks these resources even with approval. Direct provider links and standalone provider scripts operate outside this check.

## Verify a deployment

A deployment result of `provisioner_completed` means the provider command exited successfully. `deploymentVerified` stays false at this stage. A requested model still needs a real run.

1. In the agent folder, use `liftoff cloud verify` to compare the dedicated server with the provider record. This uses the ownership checks from offboarding. A shared server or missing provider identity needs manual review. This step never deletes anything.
2. On a Linux VM installed with the updated LiftOff systemd scripts, run `node /opt/SLUG/dist/cli.js cloud runner-status SLUG` with the actual agent slug in both places. The account needs read access to the runner data. The check compares the timer, watcher and queue poller states with the installed settings. It also looks for a successful service exit and a completed pipeline run since the runner configuration was written. A pause, missing data or a pending first run can leave this unconfirmed.
3. Review the last run and its output before leaving the agent unattended. The two checks cover separate observations. A server ID alone cannot confirm the agent ran. A completed run cannot confirm delivery to a recipient.

## Fleet lifecycle commands

```bash
# List agents, schedules, status, and monthly infrastructure cost:
liftoff agents list

# Share an existing server if it has enough capacity:
liftoff agents add "Churn Signal Radar" --cli claude --schedule "Every hour" --share-host

# Pause or resume an agent (preserves full SQLite & external DB history):
liftoff pause churn-signal-radar
liftoff resume churn-signal-radar

liftoff offboard --json
liftoff offboard
```

**Schedule saved** means the agent has settings but no confirmed timer. **Scheduled** requires a recent local daemon heartbeat. Local source checks have separate results and timers. **Overdue** means the expected time after the last success has passed by more than five minutes. For a hosted agent, check the dashboard for current evidence. An old record or missing evidence can show **Stale** or **Status unknown**. [Review delivery problems](GUIDED_SETUP.md#review-notification-delivery) separately.

## Remove an agent or server

`liftoff offboard` runs directly in the Node, Python, Go and Rust CLIs. They share the fleet list in `~/.liftoff/agents.json` and check `~/CloudAgents` and the current folder. For an unregistered project elsewhere, open a terminal in its folder. LiftOff only knows about agents this computer can see.

Use `liftoff offboard --dry-run` or `liftoff offboard --json` to review options without contacting a provider. Piping input or redirecting output also gives you a read-only list. To make a change, run `liftoff offboard` in an interactive terminal.

1. Pause the task and check that required files and backups are safe. Open **Remove an agent** in Setup Studio on the computer where you registered the agents, or run `liftoff offboard` in a terminal.
2. Choose the agent by folder and host. **Remove from this list only** hides it on this computer. Files, timers, cloud services and charges remain. To stop hosting, review the server first.
3. For a dedicated server, choose **Delete the server only**. For Google Cloud you can include the dedicated Cloud Run dashboard. Check the exact resource IDs and confirm that nobody else uses the machine. Deleting a VM may also destroy its disks. Known shared servers stay protected, including those with paused or hidden agents whose configuration files are still present. Unregistered workloads on the provider may be invisible here.
4. Type the exact phrase shown. `REMOVE` hides the listing. `DELETE` requests deletion of the named resource. LiftOff checks the configuration and provider IDs again and leaves the agent listed after a cloud request. If a request fails or times out, inspect the provider before retrying. Check for remaining disks, addresses, dashboards, snapshots, access grants and costs. Revoke credentials separately.
5. Keep backups unless you intend to delete them. The separate bucket action requires the default dedicated bucket name, a matching `liftoff-agent` label on GCS or tag on S3, and the bucket name in the confirmation. Check retention rules and versioned objects first. After verifying the provider result, remove the local listing.

| Provider | Local command and identifying information |
|---|---|
| Google Compute Engine and Cloud Run | `gcloud` with the project, location and matching runner or UI service account |
| AWS Lightsail | `aws` with the region, instance name and public address |
| Microsoft Azure | `az` with the resource group, VM name and public address |
| DigitalOcean, Hetzner or Linode | `doctl`, `hcloud` or `linode-cli` with the server name and public address |
| Fly.io | `flyctl` with a single machine in the registered app |

Sign in to the correct provider account before reviewing server deletion. For generic SSH, shared hosts, containers and missing identifiers, use the hosting account to stop or remove only the intended workload. The old `remove --cloud` shortcut directs you to the picker. Local `--purge-local` is a separate permanent file deletion.

## Co-hosting, RAM safety & cross-cloud peer mesh

- **Shared servers.** `--share-host` saves an assignment. Verify the installation and timers on the host. Google Cloud provisioning stops if it would create a different VM. Pausing a known cohost targets its own units. Hidden and paused agents still count when LiftOff checks for other workloads.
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
