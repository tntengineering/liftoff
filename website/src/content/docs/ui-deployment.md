---
title: Portable UI & multi-cloud
description: Deploy the runner and optional UI across DigitalOcean, Cloudflare, Fly.io, AWS Lightsail, SSH VPS, Docker Compose, or headless mode.
---

The LiftOff runner and web UI communicate strictly through object storage (`db/agent.db`, `annotations/*.json`, `status/pipeline.json`, `status/trigger.json`). The UI holds zero LLM credentials and zero external API keys.

## Provisioning scripts by host

| Host | Command | Storage & auth |
|---|---|---|
| **Headless (no UI)** | `UI_ENABLED=false ./deploy/provision-gcp.sh --no-ui` | Runner + Slack/Teams/webhook alerts only |
| **Google Cloud** | `./deploy/provision-gcp.sh` | GCS + Cloud Run + Google Cloud IAP |
| **AWS Lightsail** | `./deploy/provision-lightsail.sh` | Ubuntu 24.04 instance + optional S3 & SSM |
| **Microsoft Azure** | `./deploy/provision-azure.sh` | Ubuntu 24.04 LTS VM (`Standard_B1s`) + Azure NSG |
| **DigitalOcean** | `./deploy/provision-digitalocean.sh` | Ubuntu 24.04 Droplet + Spaces S3 or local SQLite |
| **Cloudflare** | `./deploy/provision-cloudflare.sh` | Zero-egress R2 + Containers + Cloudflare Access |
| **Linode (Akamai)** | `./deploy/provision-linode.sh` | Nanode 1 GB Ubuntu 24.04 + Object Storage S3 |
| **Fly.io** | `./deploy/provision-fly.sh` | Fly Machines + Tigris S3 + Token or Access auth |
| **Any SSH Linux VPS** | `./deploy/deploy-ssh-vm.sh root@YOUR_SERVER_IP` | Hetzner, Vultr, or bare metal (`systemd`) |
| **Docker Compose** | `docker compose up -d --build` | Coolify, Portainer, Railway, Render, or home lab |

## Zero-SDK S3 / R2 configuration

`src/storage/s3.ts` signs SigV4 requests with `node:crypto` (`0` AWS SDK packages):

```ini
STORAGE_BACKEND=s3
S3_ENDPOINT=https://<account-id>.r2.cloudflarestorage.com
S3_REGION=auto
S3_BUCKET=my-agent-state
S3_ACCESS_KEY_ID=...
S3_SECRET_ACCESS_KEY=...
```

## Authentication modes (`UI_AUTH_MODE`)

- `iap`: Verifies Google Cloud Identity-Aware Proxy headers (`X-Goog-Authenticated-User-Email`).
- `cloudflare-access`: Reads `Cf-Access-Authenticated-User-Email` behind Cloudflare Zero Trust.
- `token`: Protects browser routes via HTTP Basic Auth and API routes via `Authorization: Bearer <UI_AUTH_TOKEN>`.

## JSON API endpoints (for custom Next.js / Astro frontends)

- `GET /api/status`: Runner health, storage generation, and latest run summary.
- `GET /api/runs` & `GET /api/runs/:runId`: Historical runs and evaluated items.
- `POST /trigger`: Queues an immediate cloud run.
- `POST /annotations`: Appends operator overrides and `@owner` assignments.
