---
title: Preview a cloud deployment and check costs
description: Compare LiftOff hosting estimates, review a dry run, and decide whether to approve a deployment.
---

Start with `liftoff setup` if you want to try an example on your computer. For scheduled work, choose a machine that stays on. Docker and SSH can reuse a host you already operate.

## Deploy from chat or CLI

Run the preview in your agent folder. A dry run checks the deployment without provisioning cloud resources. **A blocked preview can still show an estimate.** Read the reason before changing any flags.

```bash
liftoff deploy -c gcp --dry-run
```

In chat, ask your assistant to “Run a Google Cloud deployment preview with `--dry-run`. Show the proposed machine, monthly estimate and any charges I need to check. Wait for my approval before provisioning.”

These are monthly estimates in USD from the LiftOff CLI. Check your provider’s regional prices, existing credits, remaining allowances, storage and network usage before approving. AI subscriptions and model usage are separate.

| Target | Preview command | What the default estimate covers |
|---|---|---|
| Google Cloud | `liftoff deploy -c gcp --dry-run` | About $3.65 for 730 hours of public IPv4 if your free allowances cover the `e2-micro` and disk. Compute, disk and dashboard usage may add charges. |
| Cloudflare Containers | `liftoff deploy -c cloudflare --dry-run` | $5 for Workers Paid per account, plus usage. Your account may already have the plan. |
| Cloudflare R2 only | `liftoff deploy -c cloudflare --storage-only --dry-run` | Storage and operations use shared allowances. This does not run the agent. |
| AWS Lightsail | `liftoff deploy -c aws --dry-run` | $7 for `micro_3_0` with public IPv4 before credits. |
| Microsoft Azure | `liftoff deploy -c azure --dry-run` | $7.59 for `Standard_B1s` compute before credits. Check disk and network fees separately. |
| Hetzner Cloud | `liftoff deploy -c hetzner --dry-run` | $4.50 for a 4 GB CX22. |
| Linode | `liftoff deploy -c linode --dry-run` | $5 for a 1 GB Nanode. |
| DigitalOcean | `liftoff deploy -c digitalocean --dry-run` | $6 for a 1 GB Basic Droplet. |
| Fly.io | `liftoff deploy -c fly --dry-run` | $5.70 for a 1 GB Machine running continuously. |
| Docker Compose | `liftoff deploy -c docker --dry-run` | Uses your existing computer or server. Its operating costs still apply. |
| SSH Linux server | `liftoff deploy -c ssh --target '<user>@<host>' --dry-run` | Replace the placeholders with your existing login and host. Check available memory and the current server bill. |

## Zero-terminal 1-click browser deploy across clouds

These links open provider consoles. Browser templates can create different resources from the CLI and may bypass its billing checks. Review the services, region and pricing in the console before confirming. For example, the Google Cloud browser link targets Cloud Run while the CLI estimate above covers a VM.

| Provider | Open in browser | Repository files |
|---|---|---|
| **Google Cloud** | [Deploy to Cloud Run](https://deploy.cloud.run/?git_repo=https%3A%2F%2Fgithub.com%2Ftntengineering%2Fliftoff) or [Open Cloud Shell](https://shell.cloud.google.com/cloudshell/editor?cloudshell_git_repo=https%3A%2F%2Fgithub.com%2Ftntengineering%2Fliftoff&cloudshell_tutorial=CLOUD_SHELL_TUTORIAL.md&cloudshell_workspace=.) | `app.json` + `CLOUD_SHELL_TUTORIAL.md` |
| **Cloudflare** | [Deploy to Cloudflare](https://deploy.workers.cloudflare.com/?url=https%3A%2F%2Fgithub.com%2Ftntengineering%2Fliftoff) | `deploy/provision-cloudflare.sh` |
| **AWS Lightsail** | [Launch CloudFormation Stack](https://console.aws.amazon.com/cloudformation/home#/stacks/create/review?stackName=liftoff-agent&templateURL=https%3A%2F%2Ftntengineering.github.io%2Fliftoff%2Fdeploy%2Faws-lightsail.cfn.yaml) or [AWS CloudShell](https://console.aws.amazon.com/cloudshell/home) | `deploy/aws-lightsail.cfn.yaml` |
| **Microsoft Azure** | [Deploy ARM Template](https://portal.azure.com/#create/Microsoft.Template/uri/https%3A%2F%2Ftntengineering.github.io%2Fliftoff%2Fdeploy%2Fazuredeploy.json) or [Azure Cloud Shell](https://shell.azure.com) | `deploy/azuredeploy.json` |
| **Render** | [Deploy to Render](https://render.com/deploy?repo=https%3A%2F%2Fgithub.com%2Ftntengineering%2Fliftoff) | `render.yaml` |
| **Railway** | [Deploy on Railway](https://railway.com/new/github/tntengineering/liftoff) | `railway.json` |
| **DigitalOcean** | [Deploy to App Platform](https://cloud.digitalocean.com/apps/new?repo=https%3A%2F%2Fgithub.com%2Ftntengineering%2Fliftoff%2Ftree%2Fmain) | `.do/deploy.template.yaml` |
| **Fly.io** | [Launch on Fly.io](https://fly.io/launch?repo=https%3A%2F%2Fgithub.com%2Ftntengineering%2Fliftoff) | `Dockerfile` |
| **GitHub Codespaces** | [Open in Codespaces](https://codespaces.new/tntengineering/liftoff?quickstart=1) | `Dockerfile` |

Run `liftoff autopilot` to print launcher links and the connection details for `/mcp` and `/openapi.json`.

## Free-tier-first defaults & paid-upgrade failsafe

The default `confirm` policy blocks deployment without approval when LiftOff expects charges or cannot verify that hosting is free. This includes Google Cloud’s default public IP and Cloudflare storage with unknown remaining allowances.

### Provisioning failsafe (before creating cloud resources)

- Keep `--dry-run` while comparing options. Change one option at a time, such as the machine size or region.
- Use `--strict-free` to block paid or unverified targets for that command. Set `AGENT_BILLING_FAILSAFE="strict-free"` in `agent.config.env` for the workspace. This policy takes precedence over `--allow-paid`.
- After you approve the cost, remove `--dry-run` to provision. Under `confirm`, add `--allow-paid` for a target that requires approval. A workspace with the `allow-paid` policy already grants that approval.

```bash
liftoff deploy -c docker --strict-free --dry-run
liftoff deploy -c gcp --machine e2-medium --dry-run
```

### Runtime workload failsafe (when a free container runs low on headroom)

The watchdog can report `free_tier_upgrade_needed` when estimated memory use calls for a larger machine. It recommends a size and leaves the resize to you. Check actual memory use and preview the proposed size before approving. Set a separate spending alert with your provider to track usage charges.

## Automatic open-weight model installation on VMs

Compare model memory requirements with available VM memory. Leave room for the operating system and any agents that run together. A larger model may require a paid resize. For Ollama, choose a Linux VM with enough memory.

```bash
liftoff models list
liftoff deploy -c gcp --model qwen3:0.6b --dry-run
liftoff deploy -c hetzner --model gemma3:4b --dry-run
```

For a VM you already operate, preview the installation with `liftoff models install qwen3:0.6b --gcp --dry-run` or replace `--gcp` with `--ssh '<user>@<host>'`.

## Zero-.env secret provisioning across every cloud

Check which secrets are in your local vault and preview the sync before copying credentials to a cloud account. Confirm the destination, access permissions and any secret storage or request charges.

```bash
liftoff vault status
liftoff vault sync -c gcp --dry-run
```

Use `liftoff vault --help` for other targets. Remove `--dry-run` only when the destination and access settings are correct.
