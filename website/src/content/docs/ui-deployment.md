---
title: Portable UI & multi-cloud
description: Deploy the runner and optional UI across DigitalOcean, Cloudflare, Fly.io, AWS Lightsail, SSH VPS, Docker Compose, or headless mode.
---

The LiftOff runner and web UI communicate strictly through object storage (`db/agent.db`, `annotations/*.json`, `status/pipeline.json`, `status/trigger.json`). The UI holds zero LLM credentials and zero external API keys.

## Provisioning scripts by host

| Host | Unified CLI command | Storage & auth |
|---|---|---|
| **Headless (no UI)** | `liftoff deploy -c gcp --no-ui` | Runner + Slack/Teams/webhook alerts only |
| **Google Cloud** | `liftoff deploy -c gcp` | `$0.00/mo` free `e2-micro` + GCS + Cloud Run IAP |
| **Cloudflare** | `liftoff deploy -c cloudflare` | `$0.00/mo` zero-egress R2 + Containers + Cloudflare Access |
| **AWS Lightsail** | `liftoff deploy -c aws` | `$0.00/mo` 90-day free `micro_3_0` Ubuntu 24.04 + S3/SSM |
| **Microsoft Azure** | `liftoff deploy -c azure` | `$0.00/mo` 12-mo free `Standard_B1s` Ubuntu 24.04 + NSG |
| **DigitalOcean** | `liftoff deploy -c digitalocean --allow-paid` | `$6.00/mo` Ubuntu 24.04 Droplet + Spaces S3 or local SQLite |
| **Linode (Akamai)** | `liftoff deploy -c linode --allow-paid` | `$5.00/mo` Nanode 1 GB Ubuntu 24.04 + Object Storage S3 |
| **Hetzner Cloud** | `liftoff deploy -c hetzner --allow-paid` | `~$4.50/mo` CX22 4 GB Ubuntu 24.04 + local/S3 SQLite |
| **Fly.io** | `liftoff deploy -c fly --allow-paid` | `~$3.19/mo` Fly Machines + Tigris S3 + Token or Access auth |
| **Any SSH Linux VPS** | `liftoff deploy -c ssh --target root@YOUR_SERVER_IP` | Existing Ubuntu/Debian server (`systemd`) |
| **Docker Compose** | `liftoff deploy -c docker` | Coolify, Portainer, Railway, Render, or home lab |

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
