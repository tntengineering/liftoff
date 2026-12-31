---
title: Google Cloud operations
description: Link a GCP billing account for $0.00/mo Always-Free e2-micro VMs, deploy and manage runners with 1-command LiftOff helpers, share IAP access, and restore SQLite backups.
---

Google Cloud offers one of the best permanent `$0.00/mo` hosting stacks for unattended AI agents: an Always-Free `e2-micro` Linux VM in US regions (`us-east1`, `us-west1`, or `us-central1`), scale-to-zero Cloud Run hosting with Google Sign-In (Identity-Aware Proxy), and RAM-only `tmpfs` secret mounts. Setting those pieces up by hand normally requires dozens of IAM, service-account, and `systemd` commands.

Use this page to prepare your Google Cloud project in two minutes, run daily cloud operations with LiftOff's 1-command helpers, hand off a live VM to coding agents, or inspect the underlying `gcloud` commands.

## Before You Deploy: Linking a Google Cloud Billing Account (Still $0.00/mo on e2-micro)

The most common first-time Google Cloud hurdle is seeing an API enablement error on a brand-new GCP project. **Google Cloud requires an active billing account linked to every project before it allows Compute Engine, Cloud Storage, Secret Manager, Artifact Registry, or Cloud Run APIs to turn on, even when 100% of your usage stays inside the `$0.00/mo` Always-Free tier.**

Linking a billing account does **not** mean you will be billed for a default LiftOff deployment:

- `liftoff deploy -c gcp` defaults to `e2-micro` in `us-east1` with a `20 GB` standard persistent disk (`pd-standard`, under Google's `30 GB` Always-Free limit) plus a `4 GB` swapfile and scale-to-zero Cloud Run.
- `AGENT_BILLING_FAILSAFE="confirm"` (enabled by default, or `"strict-free"` via `--strict-free`) blocks non-free VM types such as `e2-small` or `e2-medium` unless you explicitly pass `--allow-paid`.
- To link a billing account yourself, your Google user needs the **`Billing Account User` (`roles/billing.user`)** role on the organization's billing account and **`Project Owner`** or **`Project Billing Manager` (`roles/billing.projectManager`)** on the target GCP project.
- If you work in a company org where only Finance or IT holds `Billing Account User`, `liftoff cloud preflight` and `liftoff deploy -c gcp` automatically detect sibling GCP projects that already have billing enabled, generate a copy-paste Slack one-liner for your Billing Admin, and list `$0` zero-billing alternatives (`--share-host` or `-c cloudflare`).

**Chat prompt (Claude, Codex, Gemini, Antigravity, or Cursor):**

```text
Run Google Cloud preflight to check which of my GCP projects already have an active billing account linked, link my open billing account if needed, and verify that my deploy stays on the $0.00/mo Always-Free e2-micro tier.
```

**CLI commands, flags, and sample output:**

```bash
# 1. Inspect local logins, GCP projects, and billing readiness automatically:
liftoff cloud preflight

# 2. List open billing accounts and link one to your project (requires Billing Account User role):
gcloud billing accounts list
gcloud billing projects link my-gcp-proj --billing-account=012345-6789AB-CDEF01

# 3. Verify billingEnabled=true before deploying on the $0.00/mo Always-Free tier:
gcloud billing projects describe my-gcp-proj --format="json(billingEnabled,billingAccountName)"
```

```json
{
  "billingAccountName": "billingAccounts/012345-6789AB-CDEF01",
  "billingEnabled": true
}
```

## 1-command LiftOff operations (recommended)

Once your project has billing linked, you do not need to write SSH scripts or memorize `gcloud` flags. LiftOff wraps provisioning, OAuth sign-in, health checks, immediate runs, log streaming, colleague access, and multi-agent VM handoffs into top-level commands that work across macOS, Linux, and Windows.

Use these commands for initial launch and everyday management:

**Chat prompts:**

- **Deploy & sign in:** `"Deploy my agent to Google Cloud project my-gcp-proj on the $0.00/mo e2-micro tier with GitHub and Python tools, and connect my Claude subscription."`
- **Check health, run now, or inspect logs:** `"Check my Google Cloud agent status, trigger an immediate run, and show me the latest runner logs."`
- **Share UI or hand off the VM to another coding agent:** `"Grant colleague@example.com Google Sign-In access to the dashboard, and copy a VM handoff prompt for owner/repo to my clipboard."`

**CLI commands, flags, and sample output:**

```bash
# 1. Provision the $0.00/mo GCP stack (VM, GCS, Secret Manager, Cloud Run IAP):
liftoff deploy -c gcp --project my-gcp-proj --harness claude --tools github,devtools,python

# 2. Connect or rotate your flat-rate Claude, Codex, or Gemini subscription (zero API keys):
liftoff connect-subscription --cli claude
liftoff connect-subscription --cli codex --switch

# 3. Check live VM state, Cloud Run URL, and schedule health:
liftoff status

# 4. Trigger an immediate cloud run and stream recent systemd journal output:
liftoff run-now
liftoff logs

# 5. Grant or revoke Google Sign-In (IAP) access for a teammate:
liftoff cloud share colleague@example.com
liftoff cloud revoke colleague@example.com

# 6. Generate a zero-secret VM Handoff Card + Copy-Paste Prompt for Claude Code, Codex, Cursor, or Antigravity:
liftoff handoff --repo owner/repo --copy
```

```text
=== LiftOff VM Handoff Summary (my-agent-runner) ===
Cloud Target:     gcp (us-east1-b, e2-micro $0.00/mo Always-Free + 4 GB swap)
Dashboard URL:    https://my-agent-ui-uc.a.run.app (Google Sign-In IAP enabled)
Target Repo:      owner/repo
Installed Tools:  claude, git, gh, python3, sqlite3, bwrap sandbox
[OK] Copied secret-free agent handoff prompt to system clipboard.
```

## Provisioned GCP resources & least-privilege isolation

Under the hood, `liftoff deploy -c gcp` invokes `./deploy/provision-gcp.sh` to create an isolated, idempotent stack where the public web UI holds zero Secret Manager permissions and runner OAuth tokens exist only in volatile RAM during active runs:

| Resource | Identifier | Purpose |
|---|---|---|
| **Compute Engine VM** | `<slug>-runner` (`e2-micro`, Debian 12, 20 GB disk + 4 GB swapfile) | Runs `<slug>-run.timer` and `<slug>-trigger-watcher.service`. |
| **Cloud Storage bucket** | `gs://<project>-<slug>` (uniform access, public access blocked) | Stores `db/agent.db` (persistent run history), `db/backups/agent-*.db` (`BACKUP_RETENTION_DAYS`, `365` default or `0` to disable auto-delete), `annotations/*.json`, and `status/*.json`. |
| **Artifact Registry** | `<region>-docker.pkg.dev/<project>/<slug>/agent` | Holds immutable container builds (`:$GITHUB_SHA`, `:latest`). |
| **Secret Manager** | `<slug>-claude-oauth-token`, `<slug>-gemini-oauth-creds`, runtime secrets | Mounted into `/run/<slug>` (`tmpfs`, `0600`) only during active runs. |
| **Cloud Run (`UI_ENABLED=true`)** | `<slug>-ui` (`256Mi`, scales to zero, `--iap`) | Stateless dashboard and JSON API with zero Secret Manager access. |
| **Workload Identity** | `github-actions` OIDC pool | Keyless CI/CD deploys restricted to `refs/heads/main`. |

## Multi-hour workspace runs, agnostic CLI settings & extra sandbox directories

For long-running autonomous coding or operations engines on a managed Linux VM, configure these provider-agnostic settings in `agent.config.env` or `/etc/default/<slug>` (every non-root variable in `/etc/default/<slug>` is forwarded automatically to `agent` without needing `secrets.env`):

| Setting | Example | What it solves |
|---|---|---|
| `AGENT_WORKSPACE_TIMEOUT_MS` | `14400000` or `4h` (or `0` for unlimited) | Raises the default 10-minute (`600000` ms) workspace timeout and scales `systemd` `TimeoutStartSec` on `<slug>-run.service` for multi-hour runs. |
| `AGENT_CLI_SETTINGS_FILE` | `/etc/liftoff/cli-settings.json` | Maps settings natively across every CLI (`claude --settings`, `GEMINI_CLI_SYSTEM_SETTINGS_PATH`, staged `$CODEX_HOME/config.toml`, `OPENCODE_CONFIG`, Copilot `--config-dir` / `--additional-mcp-config`, `$GROK_HOME/settings.json`, `HERMES_CONFIG`). Also supports per-CLI `AGENT_<CLI>_SETTINGS_FILE` (such as `AGENT_GEMINI_SETTINGS_FILE`, `AGENT_CODEX_SETTINGS_FILE`, `AGENT_CLAUDE_SETTINGS_FILE`) and multi-CLI JSON envelopes. |
| `AGENT_APPROVAL_MODE` & `AGENT_ALLOWED_TOOLS` | `full-auto` / `Bash,Edit,Write,Read` | Applies headless shell/tool permissions consistently across Claude, Gemini, Codex, Copilot, Grok, Muse, Qwen, and Kiro without vendor-specific flags. |
| `AGENT_CLI_EXTRA_ARGS` | `--subagents` (or `AGENT_<CLI>_EXTRA_ARGS`) | Appends custom CLI flags to any harness. |
| `AGENT_SANDBOX_WRITE_DIRS` | `/var/lib/my-engine` | Mounts additional host data directories read-write inside `bwrap` and OpenShell while keeping `/`, `/etc`, `/usr`, and secret paths read-only. |

Managed runners also pre-create `<workspace>/.memory` and `<workspace>/.cli-scratch` owned by `agent` inside root-owned `/opt/<slug>` and bind `/run/systemd/resolve` read-only inside `bwrap` so VM DNS resolution continues to work.

## Advanced reference: direct `gcloud` & shell commands

Use the direct shell scripts and `gcloud` commands below when wiring custom CI/CD pipelines, troubleshooting a VM over SSH, or restoring `agent.db` from a point-in-time GCS backup snapshot.

**Chat prompt:**

```text
List the point-in-time SQLite backups in our Google Cloud Storage bucket and restore yesterday's backup snapshot after confirming the timestamp with me.
```

### Run the idempotent GCP provisioner directly

```bash
# Dry-run or execute provisioning from agent.config.env (pass --no-ui for headless mode):
./deploy/provision-gcp.sh --config agent.config.env --dry-run
./deploy/provision-gcp.sh --config agent.config.env
```

### Connect or rotate subscription sign-ins manually

```bash
# Guided browser helper for claude, codex, or gemini:
./deploy/connect-subscription.sh

# Direct Codex device-code login over SSH:
gcloud compute ssh "${AGENT_SLUG}-runner" --project="${GCP_PROJECT_ID}" --zone="${GCP_ZONE}" \
  -- -t "sudo -iu agent codex login --device-auth"
```

### Trigger an immediate VM run & stream live `journalctl` logs

```bash
gcloud compute ssh "${AGENT_SLUG}-runner" --project="${GCP_PROJECT_ID}" --zone="${GCP_ZONE}" \
  --command="sudo systemctl start --no-block ${AGENT_SLUG}-run.service && sudo journalctl -u ${AGENT_SLUG}-run.service -f"
```

### Grant Google Sign-In (IAP) access via `gcloud`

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
# List timestamped SQLite snapshots in GCS and copy a clean backup back to db/agent.db:
gcloud storage ls -l "gs://${GCS_BUCKET}/db/backups/"
gcloud storage cp "gs://${GCS_BUCKET}/db/backups/agent-YYYYMMDDTHHMMSSZ.db" "gs://${GCS_BUCKET}/db/agent.db"
```
