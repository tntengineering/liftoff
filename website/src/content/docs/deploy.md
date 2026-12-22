---
title: Multi-cloud deploy & free-tier failsafe
description: Deploy to Cloudflare, Google Cloud, AWS, Azure, DigitalOcean, Linode, Fly.io, Hetzner, SSH Linux, or Docker from chat or liftoff deploy -c <cloud>, with $0.00/mo free-tier defaults, paid-upgrade failsafe alerts, and open-weight VM models.
---

Agents running on a laptop stop as soon as the lid closes, Wi-Fi drops, or a local terminal restarts, while manual cloud deployments normally demand Terraform scripts, Docker registries, IAM policies, and careful billing checks. LiftOff turns any local Claude, Codex, Gemini, Antigravity, or Cursor workflow into a 24/7 cloud runner starting on `$0.00/mo` infrastructure.

Use this page when launching your first unattended cloud agent, deploying from a browser without a local terminal, installing open-weight models on a private VM, or syncing encrypted secrets without `.env` files.

## Deploy from chat or CLI

Every cloud target below solves the same operational problem: provisioning a scheduled background runner, persistent state storage, and optional authenticated team UI in one step while running the same preflight and Free-Tier Billing Failsafe check. Choose a `$0.00/mo` provider (`gcp`, `cloudflare`, `aws`, `azure`, `docker`, or an existing `ssh` server) to start with zero incremental server spend, or pass `--allow-paid` when you explicitly want a dedicated paid VPS:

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

**Plain-English Chat Prompt (Claude, Codex, Gemini, Antigravity, or Cursor):**

```text
Preview a dry-run deployment of my agent to Google Cloud on the $0.00/mo free tier with Claude, GitHub, and Python toolpacks installed, then deploy it once the $0 cost check passes.
```

**CLI commands, flags, and sample output:**

```bash
# Preview the exact resource plan and monthly cost without creating cloud resources:
liftoff deploy -c cloudflare --dry-run
liftoff deploy -c gcp --project my-gcp-proj --dry-run

# Provision a standalone or custom cloud VM with toolpacks and subscription login:
liftoff deploy -c gcp \
  --project my-gcp-proj \
  --harness claude \
  --tools github,devtools,python \
  --connect-subscription
```

```text
[Preflight] Billing failsafe: PASS ($0.00/mo Always-Free e2-micro in us-east1-b + 20 GB standard disk + 4 GB swap)
[Preflight] Per-token API billing: BLOCKED (ALLOW_API_KEY_BILLING=false)
[dry-run] Ready to provision runner "my-agent-runner" and scale-to-zero UI "my-agent-ui" ($0.00/mo estimated).
```

## Zero-terminal 1-click browser deploy across clouds

Not every operator works in a local terminal. If your team works inside `claude.ai`, ChatGPT Web, xAI Grok, or Meta Muse in a web browser, use LiftOff's 1-click browser launchers to deploy directly from your cloud provider's web console without installing `git`, `node`, or cloud CLIs locally:

| Cloud provider | 1-click browser launcher | Repo manifest | Default browser tier |
|---|---|---|---|
| **Google Cloud** | [Deploy to Cloud Run](https://deploy.cloud.run/?git_repo=https%3A%2F%2Fgithub.com%2Ftntengineering%2Fliftoff) or [Open Cloud Shell](https://shell.cloud.google.com/cloudshell/editor?cloudshell_git_repo=https%3A%2F%2Fgithub.com%2Ftntengineering%2Fliftoff&cloudshell_tutorial=CLOUD_SHELL_TUTORIAL.md&cloudshell_workspace=.) | `app.json` + `CLOUD_SHELL_TUTORIAL.md` | `$0.00/mo` scale-to-zero Cloud Run or Always-Free `e2-micro` |
| **Cloudflare** | [Deploy to Cloudflare](https://deploy.workers.cloudflare.com/?url=https%3A%2F%2Fgithub.com%2Ftntengineering%2Fliftoff) | `deploy/provision-cloudflare.sh` | `$0.00/mo` R2 (`<10 GB`) + Zero Trust Access |
| **AWS Lightsail** | [Launch CloudFormation Stack](https://console.aws.amazon.com/cloudformation/home#/stacks/create/review?stackName=liftoff-agent&templateURL=https%3A%2F%2Ftntengineering.github.io%2Fliftoff%2Fdeploy%2Faws-lightsail.cfn.yaml) or [AWS CloudShell](https://console.aws.amazon.com/cloudshell/home) | `deploy/aws-lightsail.cfn.yaml` | `$0.00/mo` first 90 days (`micro_3_0` Ubuntu 24.04 + `169.254.169.254` firewall) |
| **Microsoft Azure** | [Deploy ARM Template](https://portal.azure.com/#create/Microsoft.Template/uri/https%3A%2F%2Ftntengineering.github.io%2Fliftoff%2Fdeploy%2Fazuredeploy.json) or [Azure Cloud Shell](https://shell.azure.com) | `deploy/azuredeploy.json` | `$0.00/mo` 12-month free `Standard_B1s` Ubuntu 24.04 LTS |
| **Render** | [Deploy to Render](https://render.com/deploy?repo=https%3A%2F%2Fgithub.com%2Ftntengineering%2Fliftoff) | `render.yaml` | `$0.00/mo` Free Docker Blueprint (`/healthz` + auto-generated `UI_AUTH_TOKEN`) |
| **Railway** | [Deploy on Railway](https://railway.com/new/github/tntengineering/liftoff) | `railway.json` | Docker daemon service (`/healthz` monitored) |
| **DigitalOcean** | [Deploy to App Platform](https://cloud.digitalocean.com/apps/new?repo=https%3A%2F%2Fgithub.com%2Ftntengineering%2Fliftoff%2Ftree%2Fmain) | `.do/deploy.template.yaml` | App Platform Docker container (`apps-s-1vcpu-1gb`) |
| **Fly.io** | [Launch on Fly.io](https://fly.io/launch?repo=https%3A%2F%2Fgithub.com%2Ftntengineering%2Fliftoff) | `Dockerfile` | `~$3.19/mo` `shared-cpu-1x` Fly Machine |
| **GitHub Codespaces** | [Open in Codespaces](https://codespaces.new/tntengineering/liftoff?quickstart=1) | `Dockerfile` | `$0.00/mo` (`60` free core-hours/month on GitHub Free) |

**Plain-English Chat Prompt:**

```text
Print the 1-click browser deploy links across all supported clouds along with the /mcp and /openapi.json connection steps for claude.ai and ChatGPT Web.
```

**CLI commands and sample output:**

```bash
# Print all 1-click browser deploy URLs plus /mcp and /openapi.json setup instructions:
liftoff autopilot
```

```text
Zero-Terminal Browser Launchers:
  - Google Cloud ($0/mo): https://deploy.cloud.run/?git_repo=https%3A%2F%2Fgithub.com%2Ftntengineering%2Fliftoff
  - Cloudflare ($0/mo):   https://deploy.workers.cloudflare.com/?url=https%3A%2F%2Fgithub.com%2Ftntengineering%2Fliftoff
  - Web AI Connector:     Paste https://<your-cloud-host>/mcp into claude.ai, ChatGPT Web, Grok, or Meta Muse
```

## Free-tier-first defaults & paid-upgrade failsafe

Cloud experiments often cause unexpected monthly bills when a script defaults to a paid instance size or auto-scales RAM without asking. LiftOff starts on `$0.00/mo` free infrastructure whenever a provider offers a free tier (`e2-micro` in `us-east1` on Google Cloud, `R2` + `Access` on Cloudflare, `Standard_B1s` on Azure, `micro_3_0` on AWS Lightsail, and existing Docker/SSH hosts). Use `AGENT_BILLING_FAILSAFE="confirm"` (the default) when you want explicit dollar approval before any paid host is created, or `AGENT_BILLING_FAILSAFE="strict-free"` (`--strict-free`) to forbid paid infrastructure completely.

LiftOff blocks silent transitions into paid compute at two checkpoints:

### Provisioning failsafe (before creating cloud resources)

If you pick a paid-only VPS (`digitalocean`, `linode`, `hetzner`, `fly`), select a non-free VM size (`--machine e2-medium`), or request an open-weight model whose quantized weights exceed a `1 GB` free VM (`--model qwen3:8b`), `liftoff deploy` stops before creating anything and prints:

1. Why the configuration leaves the `$0.00/mo` free tier (exact RAM math or provider pricing).
2. The monthly price delta (`+$4.50/mo` to `+$48.92/mo`).
3. `$0.00/mo` free-tier alternatives (`liftoff deploy -c gcp`, `liftoff deploy -c cloudflare`, or `--model qwen3:0.6b`).
4. The explicit confirmation flag (`--allow-paid`) required to proceed.

When triggered from Claude, Codex, or Gemini via the `liftoff_deploy_cloud` MCP tool, your assistant presents the exact dollar difference in chat and waits for your approval before passing `allow_paid: true`.

### Runtime workload failsafe (when a free container runs low on headroom)

When an existing `$0.00/mo` free VM or container grows past `75%` estimated RAM (for example after co-hosting 4+ agents or enabling parallel `team` workers), LiftOff never upgrades your cloud billing behind your back. Instead, `src/agent/watchdog.ts` dispatches a `free_tier_upgrade_needed` alert to Slack, Microsoft Teams, your webhook, and `/agents` with the exact next-tier machine ID and monthly dollar delta.

**Plain-English Chat Prompt:**

```text
Lock my workspace to strict-free billing mode so no command or sub-agent can ever provision a paid cloud VM without changing policy first.
```

**CLI commands, flags, and sample failsafe output:**

```bash
# Enforce $0.00/mo free-tier-only provisioning:
liftoff deploy -c gcp --strict-free

# Attempting a paid host without --allow-paid halts safely before creating resources:
liftoff deploy -c hetzner
```

```text
[BLOCKED] Free-Tier Billing Failsafe (AGENT_BILLING_FAILSAFE="confirm"):
  Target "hetzner" (CX22, 4 GB RAM) leaves the $0.00/mo free tier (+$4.50/mo).
  $0.00/mo alternatives: liftoff deploy -c gcp  |  liftoff deploy -c cloudflare
  To approve +$4.50/mo and proceed, re-run with: liftoff deploy -c hetzner --allow-paid
```

## Automatic open-weight model installation on VMs

Use open-weight models when you want zero commercial AI subscription dependency or when strict compliance rules require prompts and screenshots to stay 100% inside your private VM. LiftOff installs Ollama on the cloud VM, binds it strictly to loopback `127.0.0.1:11434` (`0` public network ports via a `systemd` drop-in unit), verifies VM RAM headroom before pulling quantized weights, and sets `AGENT_CLI="ollama"`:

**Plain-English Chat Prompt:**

```text
Deploy my agent to Google Cloud on the $0.00/mo free tier and install qwen3:0.6b on the VM, or show me the RAM requirements for gemma3:4b first.
```

**CLI commands, flags, and sample output:**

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

```text
Model Catalog (loopback 127.0.0.1:11434):
  - qwen3:0.6b       ~520 MB RAM   Fits $0.00/mo 1 GB free-tier VM (e2-micro + 4 GB swap)
  - qwen2.5-vl:3b    ~2.4 GB RAM   Requires >= 4 GB RAM VM (e.g. Hetzner CX22 ~$4.50/mo or e2-medium)
  - gemma3:4b        ~3.1 GB RAM   Requires >= 4 GB RAM VM (--allow-paid failsafe protected)
```

## Zero-.env secret provisioning across every cloud

Plaintext `.env` files left on developer laptops or copied onto servers are one of the most common causes of credential leaks. LiftOff encrypts connector tokens and webhook secrets once inside `agent/secrets.vault.enc` (`AES-256-GCM`, decrypted locally via macOS Keychain or Linux Secret Service) and syncs them over `stdin` (`0` secrets in process `argv`) to whichever cloud platform you deploy to:

**Plain-English Chat Prompt:**

```text
Migrate and shred any plaintext .env files into LiftOff's encrypted vault, then sync my vault secrets to Google Cloud Secret Manager at $0 cost.
```

**CLI commands, flags, and sample output:**

```bash
# Encrypt a secret locally and sync to your configured cloud in one step:
liftoff vault set SLACK_READ_TOKEN --sync

# Migrate and shred legacy .env / .secrets.env files:
liftoff vault migrate --shred
liftoff vault status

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

```text
[OK] Migrated 4 secret(s) to agent/secrets.vault.enc (AES-256-GCM, key stored in macOS Keychain) and shredded .secrets.env.
[OK] Synced 4 secret(s) to Google Secret Manager (mounted only at /run/my-agent tmpfs during active runs).
```
