# GCP Infrastructure & Operations Guide

Complete reference for provisioning and operating an autonomous subscription-backed agent on Google Cloud Platform using [`deploy/provision-gcp.sh`](../deploy/provision-gcp.sh), [`deploy/setup-runner-vm.sh`](../deploy/setup-runner-vm.sh), and [`deploy/run-agent-vm.sh`](../deploy/run-agent-vm.sh).

---

## 1. Cloud Resource Inventory

Assuming `AGENT_SLUG="my-agent"` and `GCP_PROJECT_ID="my-gcp-project"` in `agent.config.env`:

| Resource | Identifier / Location | Purpose |
|---|---|---|
| **Compute Engine VM** | `my-agent-runner` (`$GCP_ZONE`, `e2-micro`, Debian 12, 20 GB disk + **4 GB `/swapfile`**) | Persistent subscription-authenticated runner executing `my-agent-run.timer` (`systemd`) and `my-agent-trigger-watcher.service`. |
| **Cloud Storage Bucket** | `gs://my-gcp-project-my-agent` (`$GCP_REGION`, uniform access, public access prevented) | Holds `db/agent.db` (persistent run history), `db/backups/agent-*.db` (`BACKUP_RETENTION_DAYS`, `365` default or `0` to disable auto-delete), `annotations/*.json`, `status/pipeline.json`, `status/trigger.json`, and `latest/report.html` + `latest/data.json`. |
| **Artifact Registry** | `$GCP_REGION-docker.pkg.dev/my-gcp-project/my-agent/agent` | Stores container releases tagged with `:$GITHUB_SHA`, `:$BUILD_ID`, and `:latest`. |
| **Secret Manager** | `my-agent-claude-oauth-token` + any secrets in `GCP_RUNTIME_SECRETS` | External API tokens and optional headless Claude OAuth token, materialized **exclusively into RAM** (`/run/my-agent` `tmpfs`, `0600`) during runs and wiped on exit. |
| **Cloud Run Service *(Optional)*** | `my-agent-ui` (`$GCP_REGION`, `256Mi` RAM, `max-instances=3`, `--no-allow-unauthenticated`, `--iap`) | Stateless web UI & JSON API (`node dist/cli.js serve`). Omitted when `UI_ENABLED=false` or `--no-ui` is passed. |
| **Service Accounts** | `my-agent-runner@...`<br>`my-agent-ui@...`<br>`my-agent-deployer@...` | Strict least-privilege identities: UI has **zero** Secret Manager access; Runner accesses only allowlisted secrets and the state bucket; Deployer builds and rolls out on `main`. |
| **Workload Identity** | Pool: `github-actions` (`global`)<br>Provider: `github` | Keyless GitHub Actions OIDC authentication restricted to `assertion.repository == '$GITHUB_REPO' && assertion.ref == 'refs/heads/main'`. |

### Why `e2-micro` + 4 GB Swap?
- Google Cloud's `e2-micro` (1 GB RAM) qualifies for the GCP Free Tier in eligible regions (`us-east1`, `us-west1`, `us-central1`) or costs ~$6–$7/mo otherwise—giving you a persistent Linux host that retains OAuth sessions for `claude` or `codex` without paying per-token API fees.
- Adding a **4 GB `/swapfile`** during [`deploy/setup-runner-vm.sh`](../deploy/setup-runner-vm.sh) prevents the Linux OOM killer from terminating Node.js, `claude`, or `codex` during large JSON parsing bursts.
- Container compilation happens in **GCP Cloud Build**, never on the `e2-micro` VM itself.

---

## 2. Continuous Integration & Continuous Deployment (GitHub -> GCP)

1. **Pull Requests (`.github/workflows/ci.yml`):**
   - Runs TypeScript typechecking (`npm run typecheck`), automated unit & integration tests (`npm test`), shell syntax validation (`bash -n deploy/*.sh`), and a Docker build check.
2. **Merge to `main` (`.github/workflows/deploy.yml`):**
   - Authenticates keylessly to GCP via Workload Identity Federation once you set repository variables (`GCP_PROJECT_ID`, `GCP_PROJECT_NUMBER`, `GCP_REGION`, `AGENT_SLUG`, `UI_ENABLED`).
   - Submits [`deploy/cloudbuild.gcp.yaml`](../deploy/cloudbuild.gcp.yaml) to Cloud Build to push `agent:$GITHUB_SHA` and `agent:latest`.
   - Automatically updates Cloud Run (`${AGENT_SLUG}-ui`) when `UI_ENABLED != 'false'`.
   - On its next scheduled or triggered run, `${AGENT_SLUG}-runner` pulls `agent:latest` and fast-forwards `origin/main` (`agent/RUBRIC.md` & `agent/workspace/`) automatically.

---

## 3. Day-2 Operations Runbook

### A. Authenticate or Switch Subscription CLIs (`claude` <-> `codex`)

#### OpenAI Codex CLI (`AGENT_CLI=codex`)
```bash
gcloud compute ssh "${AGENT_SLUG}-runner" \
  --project="${GCP_PROJECT_ID}" \
  --zone="${GCP_ZONE}" \
  -- -t "sudo -iu agent codex login --device-auth"
```

#### Claude Code CLI (`AGENT_CLI=claude`)
**Option 1 — Headless Long-Lived OAuth Token (Recommended for VMs):**
Generate a subscription OAuth token on your laptop and push it via stdin to Secret Manager (automatically loaded into `/run/${AGENT_SLUG}/agent.env` `tmpfs` during runs):
```bash
# Run locally on your laptop where a browser is available:
claude setup-token

# Pipe the generated token into Secret Manager (never echo into shell history):
printf '%s' "$CLAUDE_TOKEN" | gcloud secrets versions add "${AGENT_SLUG}-claude-oauth-token" \
  --project="${GCP_PROJECT_ID}" \
  --data-file=-
```

**Option 2 — Interactive SSH Login:**
```bash
gcloud compute ssh "${AGENT_SLUG}-runner" \
  --project="${GCP_PROJECT_ID}" \
  --zone="${GCP_ZONE}" \
  -- -t "sudo -iu agent claude auth login"
```

#### Switching Between `claude`, `codex`, and `agy`
Edit `/etc/default/${AGENT_SLUG}` on `${AGENT_SLUG}-runner` (`AGENT_CLI=claude|codex|agy` and optional `AGENT_MODEL=...`), then restart the trigger watcher if enabled:
```bash
sudo systemctl restart "${AGENT_SLUG}-trigger-watcher.service"
```

---

### B. Trigger an Immediate Run or Inspect Live Logs

```bash
# Start an immediate background run on the VM and follow live systemd logs:
gcloud compute ssh "${AGENT_SLUG}-runner" \
  --project="${GCP_PROJECT_ID}" \
  --zone="${GCP_ZONE}" \
  --command="sudo systemctl start --no-block ${AGENT_SLUG}-run.service && sudo journalctl -u ${AGENT_SLUG}-run.service -f"

# Check next scheduled timer execution:
gcloud compute ssh "${AGENT_SLUG}-runner" \
  --project="${GCP_PROJECT_ID}" \
  --zone="${GCP_ZONE}" \
  --command="systemctl list-timers ${AGENT_SLUG}-run.timer --no-pager"
```

---

### C. Manage Who Can View the Cloud Run UI (Google Cloud IAP)

When `UI_ENABLED=true` and `GCP_ENABLE_IAP=true`, access is gated by Google Cloud Identity-Aware Proxy:

```bash
# Grant access to a Google Workspace or Gmail user:
gcloud run services add-iam-policy-binding "${AGENT_SLUG}-ui" \
  --project="${GCP_PROJECT_ID}" \
  --region="${GCP_REGION}" \
  --member="user:COLLEAGUE@EXAMPLE.COM" \
  --role="roles/run.invoker"

gcloud iap web add-iam-policy-binding \
  --project="${GCP_PROJECT_ID}" \
  --resource-type=cloud-run \
  --region="${GCP_REGION}" \
  --service="${AGENT_SLUG}-ui" \
  --member="user:COLLEAGUE@EXAMPLE.COM" \
  --role="roles/iap.httpsResourceAccessor"
```
*(Use `remove-iam-policy-binding` to revoke access. To grant operator write/trigger privileges in the UI, also include their email in `UI_ADMIN_EMAILS`.)*

#### Custom Domain & Cloudflare DNS Gotcha
If mapping a custom domain to Cloud Run:
```bash
gcloud beta run domain-mappings create \
  --service="${AGENT_SLUG}-ui" \
  --domain="agent.yourdomain.com" \
  --region="${GCP_REGION}" \
  --project="${GCP_PROJECT_ID}"
```
In Cloudflare (or your DNS provider), create `CNAME agent -> ghs.googlehosted.com` with **Proxy OFF (DNS-only / grey cloud)** so Google Cloud can issue/renew managed TLS certificates and pass `__Host-GCP_IAP_AUTH_TOKEN_*` cookies directly to Google's edge.

---

### D. Add or Rotate External Secrets in GCP Secret Manager

1. Declare the mapping in `agent.config.env`:
   ```ini
   GCP_RUNTIME_SECRETS="GITHUB_TOKEN:my-agent-github-token SLACK_READ_TOKEN:my-agent-slack-token"
   ```
2. Upload or rotate secret values from stdin (never pass tokens as CLI arguments):
   ```bash
   printf '%s' "$NEW_TOKEN" | gcloud secrets versions add my-agent-github-token \
     --project="${GCP_PROJECT_ID}" \
     --data-file=-
   ```
The next run of [`deploy/run-agent-vm.sh`](../deploy/run-agent-vm.sh) automatically fetches `versions/latest` into `/run/${AGENT_SLUG}/agent.env` (`tmpfs`) and wipes it on exit.

---

### E. Restore `agent.db` from a Point-in-Time Backup

Every published run writes a compacted SQLite backup under `gs://${GCS_BUCKET}/db/backups/`:

```bash
# 1. List available backups:
gcloud storage ls -l "gs://${GCS_BUCKET}/db/backups/"

# 2. Restore a specific snapshot to live db/agent.db:
gcloud storage cp \
  "gs://${GCS_BUCKET}/db/backups/agent-YYYYMMDDTHHMMSSZ.db" \
  "gs://${GCS_BUCKET}/db/agent.db"
```
Then visit `https://<your-ui-domain>/?refresh=1` to force the UI server to sync the restored generation immediately.
