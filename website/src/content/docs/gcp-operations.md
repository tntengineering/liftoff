---
title: Google Cloud operations
description: Provisioning, IAM isolation, RAM tmpfs secrets, subscription OAuth login, IAP access control, and point-in-time SQLite restore on GCP.
---

`./deploy/provision-gcp.sh` provisions an isolated, idempotent Google Cloud stack with least-privilege service accounts.

## Provisioned GCP resources

| Resource | Identifier | Purpose |
|---|---|---|
| **Compute Engine VM** | `<slug>-runner` (`e2-micro`, Debian 12, 20 GB disk + 4 GB swapfile) | Runs `<slug>-run.timer` and `<slug>-trigger-watcher.service`. |
| **Cloud Storage bucket** | `gs://<project>-<slug>` (uniform access, public access blocked) | Stores `db/agent.db` (persistent run history), `db/backups/agent-*.db` (`BACKUP_RETENTION_DAYS`, `365` default or `0` to disable auto-delete), `annotations/*.json`, and `status/*.json`. |
| **Artifact Registry** | `<region>-docker.pkg.dev/<project>/<slug>/agent` | Holds immutable container builds (`:$GITHUB_SHA`, `:latest`). |
| **Secret Manager** | `<slug>-claude-oauth-token`, `<slug>-gemini-oauth-creds`, runtime secrets | Mounted into `/run/<slug>` (`tmpfs`, `0600`) only during active runs. |
| **Cloud Run (`UI_ENABLED=true`)** | `<slug>-ui` (`256Mi`, scales to zero, `--iap`) | Stateless dashboard and JSON API with zero Secret Manager access. |
| **Workload Identity** | `github-actions` OIDC pool | Keyless CI/CD deploys restricted to `refs/heads/main`. |

## Ongoing management & maintenance

### Connect or rotate subscription sign-ins

```bash
# Guided browser helper for claude, codex, or gemini:
./deploy/connect-subscription.sh

# Direct Codex device-code login over SSH:
gcloud compute ssh "${AGENT_SLUG}-runner" --project="${GCP_PROJECT_ID}" --zone="${GCP_ZONE}" \
  -- -t "sudo -iu agent codex login --device-auth"
```

### Trigger an immediate VM run & stream logs

```bash
gcloud compute ssh "${AGENT_SLUG}-runner" --project="${GCP_PROJECT_ID}" --zone="${GCP_ZONE}" \
  --command="sudo systemctl start --no-block ${AGENT_SLUG}-run.service && sudo journalctl -u ${AGENT_SLUG}-run.service -f"
```

### Grant Google Sign-In (IAP) access to teammates

```bash
gcloud run services add-iam-policy-binding "${AGENT_SLUG}-ui" \
  --project="${GCP_PROJECT_ID}" --region="${GCP_REGION}" \
  --member="user:colleague@example.com" --role="roles/run.invoker"

gcloud iap web add-iam-policy-binding \
  --project="${GCP_PROJECT_ID}" --resource-type=cloud-run --region="${GCP_REGION}" \
  --service="${AGENT_SLUG}-ui" --member="user:colleague@example.com" \
  --role="roles/iap.httpsResourceAccessor"
```

### Restore `agent.db` from a point-in-time backup

```bash
gcloud storage ls -l "gs://${GCS_BUCKET}/db/backups/"
gcloud storage cp "gs://${GCS_BUCKET}/db/backups/agent-YYYYMMDDTHHMMSSZ.db" "gs://${GCS_BUCKET}/db/agent.db"
```
