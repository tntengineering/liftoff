---
title: Multi-cloud deploy & free-tier failsafe
description: Deploy to Cloudflare, Google Cloud, AWS, Azure, DigitalOcean, Linode, Fly.io, Hetzner, SSH Linux, or Docker from chat or liftoff deploy -c <cloud>, with free-tier defaults, paid-upgrade failsafe alerts, and automatic open-weight model installation.
---

LiftOff deploys to any cloud where you already have an account. You can trigger deployments either by typing a plain-English prompt in Claude, ChatGPT Codex, or Gemini, or by running `liftoff deploy -c <cloud>` in a terminal.

## Deploy from chat or CLI

Every target below runs the same underlying preflight, Free-Tier Billing Failsafe check, and VM bootstrap:

| Cloud target | Plain-English prompt in Claude, Codex, or Gemini | Terminal CLI command | Default tier & monthly infra cost |
|---|---|---|---|
| **Google Cloud** | `"Deploy my agent to Google Cloud on the $0 free tier"` | `liftoff deploy -c gcp` | `$0.00/mo` Always-Free `e2-micro` (`us-east1`) + Cloud Run scale-to-zero |
| **Cloudflare** | `"Deploy my agent state and Zero-Trust UI to Cloudflare"` | `liftoff deploy -c cloudflare` | `$0.00/mo` R2 (`<10 GB`, zero egress) + Cloudflare Access (`<=50` seats) |
| **AWS Lightsail** | `"Deploy my agent to AWS Lightsail on the free micro tier"` | `liftoff deploy -c aws` | `$0.00/mo` first 90 days (`micro_3_0` 1 GB RAM; `$5.00/mo` after) |
| **Microsoft Azure** | `"Deploy my agent to Azure on the free Standard_B1s tier"` | `liftoff deploy -c azure` | `$0.00/mo` first 12 months (`Standard_B1s` 1 GB RAM; `$7.59/mo` after) |
| **Docker Compose** | `"Start my agent in Docker Compose on this machine"` | `liftoff deploy -c docker` | `$0.00/mo` on your existing Docker, Coolify, or Portainer host |
| **Hetzner Cloud** | `"Deploy my agent to Hetzner Cloud and confirm the monthly cost"` | `liftoff deploy -c hetzner --allow-paid` | `~$4.50/mo` CX22 (`4 GB` RAM, `2` vCPU) |
| **Linode (Akamai)** | `"Deploy my agent to Linode and confirm the monthly cost"` | `liftoff deploy -c linode --allow-paid` | `$5.00/mo` Nanode (`1 GB` RAM) |
| **DigitalOcean** | `"Deploy my agent to DigitalOcean and confirm the monthly cost"` | `liftoff deploy -c digitalocean --allow-paid` | `$6.00/mo` Basic Droplet (`1 GB` RAM) |
| **Fly.io** | `"Deploy my agent to Fly.io and confirm the monthly cost"` | `liftoff deploy -c fly --allow-paid` | `~$3.19/mo` Fly Machine (`512 MB` RAM) |
| **Any SSH Linux VPS** | `"Deploy my agent over SSH to root@203.0.113.10"` | `liftoff deploy -c ssh --target root@203.0.113.10` | `$0.00/mo` incremental spend on a server you already run |

Preview the exact resource plan and monthly cost without creating cloud resources:

```bash
liftoff deploy -c cloudflare --dry-run
liftoff deploy -c gcp --dry-run
```

## Zero-terminal 1-click browser deploy across clouds

If you use `claude.ai`, ChatGPT Web, Grok, or Meta Muse in a browser without a local terminal, LiftOff includes official 1-click browser deploy manifests across clouds so you are never locked into a single vendor:

| Cloud provider | 1-click browser launcher | Repo manifest | Default browser tier |
|---|---|---|---|
| **Google Cloud** | [Deploy to Cloud Run](https://deploy.cloud.run/?git_repo=https%3A%2F%2Fgithub.com%2Ftntengineering%2Fliftoff) or [Open Cloud Shell](https://shell.cloud.google.com/cloudshell/editor?cloudshell_git_repo=https%3A%2F%2Fgithub.com%2Ftntengineering%2Fliftoff&cloudshell_tutorial=CLOUD_SHELL_TUTORIAL.md&cloudshell_workspace=.) | `app.json` + `CLOUD_SHELL_TUTORIAL.md` | `$0.00/mo` scale-to-zero Cloud Run or Always-Free `e2-micro` |
| **Cloudflare** | [Deploy to Cloudflare](https://deploy.workers.cloudflare.com/?url=https%3A%2F%2Fgithub.com%2Ftntengineering%2Fliftoff) | `deploy/provision-cloudflare.sh` | `$0.00/mo` R2 (`<10 GB`) + Zero Trust Access |
| **AWS Lightsail** | [Launch CloudFormation Stack](https://console.aws.amazon.com/cloudformation/home#/stacks/create/review?stackName=liftoff-agent&templateURL=https%3A%2F%2Fraw.githubusercontent.com%2Ftntengineering%2Fliftoff%2Fmain%2Fdeploy%2Faws-lightsail.cfn.yaml) or [AWS CloudShell](https://console.aws.amazon.com/cloudshell/home) | `deploy/aws-lightsail.cfn.yaml` | `$0.00/mo` first 90 days (`micro_3_0` Ubuntu 24.04 + `169.254.169.254` firewall) |
| **Microsoft Azure** | [Deploy ARM Template](https://portal.azure.com/#create/Microsoft.Template/uri/https%3A%2F%2Fraw.githubusercontent.com%2Ftntengineering%2Fliftoff%2Fmain%2Fdeploy%2Fazuredeploy.json) or [Azure Cloud Shell](https://shell.azure.com) | `deploy/azuredeploy.json` | `$0.00/mo` 12-month free `Standard_B1s` Ubuntu 24.04 LTS |
| **Render** | [Deploy to Render](https://render.com/deploy?repo=https%3A%2F%2Fgithub.com%2Ftntengineering%2Fliftoff) | `render.yaml` | `$0.00/mo` Free Docker Blueprint (`/healthz` + auto-generated `UI_AUTH_TOKEN`) |
| **Railway** | [Deploy on Railway](https://railway.com/new/github/tntengineering/liftoff) | `railway.json` | Docker daemon service (`/healthz` monitored) |
| **DigitalOcean** | [Deploy to App Platform](https://cloud.digitalocean.com/apps/new?repo=https%3A%2F%2Fgithub.com%2Ftntengineering%2Fliftoff%2Ftree%2Fmain) | `.do/deploy.template.yaml` | App Platform Docker container (`apps-s-1vcpu-1gb`) |
| **Fly.io** | [Launch on Fly.io](https://fly.io/launch?repo=https%3A%2F%2Fgithub.com%2Ftntengineering%2Fliftoff) | `Dockerfile` | `~$3.19/mo` `shared-cpu-1x` Fly Machine |
| **GitHub Codespaces** | [Open in Codespaces](https://codespaces.new/tntengineering/liftoff?quickstart=1) | `Dockerfile` | `$0.00/mo` (`60` free core-hours/month on GitHub Free) |

Run `liftoff autopilot` in Node, Python, Go, or Rust to print all 1-click browser deploy URLs alongside your `/mcp` and `/openapi.json` connector guides.

## Free-tier-first defaults & paid-upgrade failsafe

LiftOff starts on `$0.00/mo` free infrastructure whenever a provider supports a free tier (`e2-micro` in `us-east1` on Google Cloud, `R2` + `Access` on Cloudflare, `Standard_B1s` on Azure, `micro_3_0` on AWS Lightsail, and existing Docker/SSH hosts).

Controlled by `AGENT_BILLING_FAILSAFE="confirm"` (default), LiftOff blocks silent transitions into paid compute at two checkpoints:

### Provisioning failsafe (before creating cloud resources)

If you pick a paid-only VPS (`digitalocean`, `linode`, `hetzner`, `fly`), select a non-free VM size (`--machine e2-medium`), or request an open-weight model whose quantized weights exceed a `1 GB` free VM (`--model qwen3:8b`), `liftoff deploy` stops before creating anything and prints:

1. Why the configuration leaves the `$0.00/mo` free tier (exact RAM math or provider pricing).
2. The monthly price delta (`+$4.50/mo` to `+$48.92/mo`).
3. `$0.00/mo` free-tier alternatives (`liftoff deploy -c gcp`, `liftoff deploy -c cloudflare`, or `--model qwen3:0.6b`).
4. The explicit confirmation flag (`--allow-paid`) required to proceed.

When triggered from Claude, Codex, or Gemini via the `liftoff_deploy_cloud` MCP tool, your assistant presents the exact dollar difference in chat and waits for your approval before passing `allow_paid: true`.

To forbid paid cloud creation under all circumstances, set `AGENT_BILLING_FAILSAFE="strict-free"` in `agent.config.env` (or pass `--strict-free`).

### Runtime workload failsafe (when a free container runs low on headroom)

When an existing `$0.00/mo` free VM or container grows past `75%` estimated RAM (for example after co-hosting 4+ agents or enabling parallel `team` workers), LiftOff never auto-upgrades your cloud billing behind your back. Instead, `src/agent/watchdog.ts` dispatches a `free_tier_upgrade_needed` alert to Slack, Microsoft Teams, your webhook, and `/agents` with the exact next-tier machine ID and monthly dollar delta.

## Automatic open-weight model installation on VMs

When you use open-source models instead of a commercial subscription, LiftOff installs Ollama on the cloud VM, locks it to loopback `127.0.0.1:11434` (`0` public network ports via a `systemd` drop-in unit), pulls the quantized weights, and sets `AGENT_CLI="ollama"`:

```bash
# Fits a 1 GB $0.00/mo free-tier VM (with 4 GB swap):
liftoff deploy -c gcp --model qwen3:0.6b

# 4B or 8B models check RAM headroom first and ask before provisioning a 4-8 GB VM:
liftoff deploy -c hetzner --model gemma3:4b --allow-paid

# List curated open-weight models and RAM requirements:
liftoff models list

# Install or switch open-weight models on an already-running VM:
liftoff models install qwen3:0.6b --gcp
liftoff models install gemma3:4b --ssh root@203.0.113.10
```

Or ask directly in chat:

```text
Deploy my agent to Google Cloud on the free tier and install qwen3:0.6b on the VM.
```

## Zero-.env secret provisioning across every cloud

Store connector tokens and webhook secrets once in LiftOff's AES-256-GCM vault (`agent/secrets.vault.enc`, unlocked locally via macOS Keychain or Linux Secret Service) and sync them to whichever cloud platform you deploy to without creating plaintext `.env` files:

```bash
# Encrypt a secret locally and sync to your configured cloud in one step:
liftoff vault set SLACK_READ_TOKEN --sync

# Migrate and shred legacy .env / .secrets.env files:
liftoff vault migrate --shred

# Sync explicitly to any supported cloud (stdin-only, zero secrets in process argv):
liftoff vault sync -c cloudflare                      # Cloudflare KMS Worker/Container Secrets ($0)
liftoff vault sync -c aws                             # AWS SSM Standard SecureString ($0 forever)
liftoff vault sync -c gcp                             # Google Secret Manager + /run tmpfs ($0 tier)
liftoff vault sync -c azure                           # Ubuntu 24.04 systemd-creds ($0) or --vault-name <kv>
liftoff vault sync -c digitalocean                    # Droplet systemd-creds or DO_APP_ID SECRET spec ($0)
liftoff vault sync -c linode --target root@203.0.113.5
liftoff vault sync -c hetzner --target root@203.0.113.9
liftoff vault sync -c ssh --target ubuntu@203.0.113.12
liftoff vault sync -c fly                             # flyctl secrets import ($0)
liftoff vault sync -c docker                          # Generates /run/secrets/liftoff_vault_key mount ($0)
liftoff vault sync -c render                          # Render REST API over curl -K - stdin ($0)
liftoff vault sync -c railway                         # Railway GraphQL v2 upsert over curl -K - stdin ($0)
```
