#!/usr/bin/env bash
# ==============================================================================
# Idempotent GCP Infrastructure Provisioner for Subscription Agent Starter
#
# Provisions:
#   1. Required GCP APIs
#   2. Private Cloud Storage bucket + configurable SQLite backup lifecycle rule (BACKUP_RETENTION_DAYS, default 365; 0 = unlimited)
#   3. Artifact Registry Docker repository
#   4. Least-privilege Service Accounts (runner, ui, deployer)
#   5. Keyless GitHub Actions OIDC Workload Identity Pool & Provider
#   6. Secret Manager secret placeholders (materialized only into RAM on VM)
#   7. e2-micro Debian 12 Runner VM (bootstrapped with 4 GB swap + systemd timers)
#   8. Optional Cloud Run UI service (with optional Google Cloud IAP)
#
# Usage:
#   ./deploy/provision-gcp.sh [--config agent.config.env] [--no-ui] [--dry-run]
# ==============================================================================
set -euo pipefail

CONFIG_FILE="agent.config.env"
FORCE_NO_UI="false"
DRY_RUN="false"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --config)
      CONFIG_FILE="$2"
      shift 2
      ;;
    --no-ui|--skip-ui)
      FORCE_NO_UI="true"
      shift
      ;;
    --dry-run)
      DRY_RUN="true"
      shift
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 1
      ;;
  esac
done

if [[ ! -f "${CONFIG_FILE}" ]]; then
  echo "ERROR: Configuration file '${CONFIG_FILE}' not found. Run 'npm run agent:init' first." >&2
  exit 1
fi

USER_FORCED_IAP="${GCP_ENABLE_IAP:-}"
USER_GITHUB_REPO="${GITHUB_REPO:-}"

# shellcheck disable=SC1090
set -a && source "${CONFIG_FILE}" && set +a

AGENT_SLUG="${AGENT_SLUG:-my-agent}"
PROJECT_ID="${GCP_PROJECT_ID:-}"
if [[ -z "${PROJECT_ID}" || "${PROJECT_ID}" == "your-gcp-project-id" ]]; then
  echo "Set GCP_PROJECT_ID in ${CONFIG_FILE} before deploying to Google Cloud." >&2
  exit 1
fi
REGION="${GCP_REGION:-us-east1}"
ZONE="${GCP_ZONE:-${REGION}-b}"
MACHINE_TYPE="${GCE_MACHINE_TYPE:-e2-micro}"
DISK_SIZE_GB="${GCE_DISK_SIZE_GB:-20}"
GCS_BUCKET="${GCS_BUCKET:-${PROJECT_ID}-${AGENT_SLUG}}"
UI_ENABLED="${UI_ENABLED:-true}"
if [[ "${FORCE_NO_UI}" == "true" ]]; then
  UI_ENABLED="false"
fi
if [[ -n "${USER_FORCED_IAP}" ]]; then
  ENABLE_IAP="${USER_FORCED_IAP}"
else
  ENABLE_IAP="${GCP_ENABLE_IAP:-true}"
fi

# Only use GITHUB_REPO when explicitly configured in environment or agent.config.env (never auto-detect via `gh repo view` in cwd)
if [[ -n "${USER_GITHUB_REPO}" ]]; then
  GITHUB_REPO="${USER_GITHUB_REPO}"
else
  GITHUB_REPO="${GITHUB_REPO:-}"
fi
if [[ "${GITHUB_REPO}" == "your-org/your-agent-repo" ]]; then
  GITHUB_REPO=""
fi

# Resolve plain-English AGENT_SCHEDULE if provided
if [[ -n "${AGENT_SCHEDULE:-}" ]] && command -v node >/dev/null 2>&1 && [[ -f "src/cli.ts" ]]; then
  RESOLVED_CAL="$(node --experimental-strip-types src/cli.ts resolve-schedule --schedule "${AGENT_SCHEDULE}" --timezone "${AGENT_TIMEZONE:-America/New_York}" 2>/dev/null || true)"
  if [[ -n "${RESOLVED_CAL}" ]]; then
    export AGENT_SCHEDULE_ONCALENDAR="${RESOLVED_CAL}"
    echo "==> Schedule '${AGENT_SCHEDULE}' -> OnCalendar='${AGENT_SCHEDULE_ONCALENDAR}'"
  fi
fi

RUNNER_SA_NAME="${AGENT_SLUG}-runner"
UI_SA_NAME="${AGENT_SLUG}-ui"
DEPLOYER_SA_NAME="${AGENT_SLUG}-deployer"

RUNNER_SA="${RUNNER_SA_NAME}@${PROJECT_ID}.iam.gserviceaccount.com"
UI_SA="${UI_SA_NAME}@${PROJECT_ID}.iam.gserviceaccount.com"
DEPLOYER_SA="${DEPLOYER_SA_NAME}@${PROJECT_ID}.iam.gserviceaccount.com"
VM_NAME="${AGENT_SLUG}-runner"
if [[ -n "${GCE_INSTANCE_NAME:-}" && "${GCE_INSTANCE_NAME}" != "${VM_NAME}" ]]; then
  echo "Shared or custom VM configured. Provisioning would create a different VM. Check the existing host first." >&2
  exit 1
fi
UI_SERVICE="${AGENT_SLUG}-ui"
IMAGE_URI="${REGION}-docker.pkg.dev/${PROJECT_ID}/${AGENT_SLUG}/agent:latest"

run_cmd() {
  if [[ "${DRY_RUN}" == "true" ]]; then
    echo "[dry-run] $*"
  else
    "$@"
  fi
}

echo "==> Provisioning '${AGENT_SLUG}' in GCP project '${PROJECT_ID}' (${REGION}) [UI_ENABLED=${UI_ENABLED}]"

# 0. Preflight GCP Billing Account Link Check (Google requires billing linked even for $0/mo Always-Free e2-micro)
if [[ "${DRY_RUN}" != "true" ]]; then
  BILLING_ACTIVE="$(gcloud billing projects describe "${PROJECT_ID}" --format='value(billingEnabled)' 2>/dev/null || true)"
  if [[ "${BILLING_ACTIVE}" != "True" && "${BILLING_ACTIVE}" != "true" ]]; then
    OPEN_BILLING_ACCT="$(gcloud billing accounts list --filter='open=true' --format='value(name)' --limit=1 2>/dev/null | sed 's|^billingAccounts/||' || true)"
    if [[ -n "${OPEN_BILLING_ACCT}" ]]; then
      echo "==> Linking open GCP billing account '${OPEN_BILLING_ACCT}' to '${PROJECT_ID}'..."
      gcloud billing projects link "${PROJECT_ID}" --billing-account="${OPEN_BILLING_ACCT}" || true
      BILLING_ACTIVE="$(gcloud billing projects describe "${PROJECT_ID}" --format='value(billingEnabled)' 2>/dev/null || true)"
    fi
    if [[ "${BILLING_ACTIVE}" != "True" && "${BILLING_ACTIVE}" != "true" ]]; then
      echo "ERROR: GCP project '${PROJECT_ID}' does not have an active Billing Account linked yet." >&2
      echo "Google Cloud requires a linked billing account even for the \$0.00/mo Always-Free e2-micro VM." >&2
      echo "" >&2
      echo "  Option 1 - Send this 1-liner to a GCP Billing Admin in Slack:" >&2
      echo "    gcloud billing projects link ${PROJECT_ID} --billing-account=${OPEN_BILLING_ACCT:-<ORG_BILLING_ACCOUNT_ID>}" >&2
      echo "  Option 2 - Check which existing org projects already have billing active:" >&2
      echo "    npx @tntgrowth/liftoff preflight" >&2
      echo "  Option 3 - Co-host on an existing team VM (\$0 extra) or deploy to Cloudflare:" >&2
      echo "    npx @tntgrowth/liftoff deploy -c cloudflare" >&2
      exit 1
    fi
  fi
fi

# 1. Enable APIs
APIS=(
  compute.googleapis.com
  secretmanager.googleapis.com
  artifactregistry.googleapis.com
  cloudbuild.googleapis.com
  iamcredentials.googleapis.com
  storage.googleapis.com
)
if [[ "${UI_ENABLED}" == "true" ]]; then
  APIS+=(run.googleapis.com iap.googleapis.com)
fi
run_cmd gcloud services enable "${APIS[@]}" --project="${PROJECT_ID}"

# 2. Private GCS Bucket + configurable backup retention lifecycle (0 / unlimited = never auto-delete)
BACKUP_RETENTION_DAYS="${BACKUP_RETENTION_DAYS:-365}"
if ! gcloud storage buckets describe "gs://${GCS_BUCKET}" --project="${PROJECT_ID}" >/dev/null 2>&1; then
  run_cmd gcloud storage buckets create "gs://${GCS_BUCKET}" \
    --project="${PROJECT_ID}" \
    --location="${REGION}" \
    --uniform-bucket-level-access \
    --public-access-prevention
  if [[ "${GCS_BUCKET}" == "${PROJECT_ID}-${AGENT_SLUG}" ]]; then
    run_cmd gcloud storage buckets update "gs://${GCS_BUCKET}" \
      --project="${PROJECT_ID}" --update-labels="liftoff-agent=${AGENT_SLUG}" || \
      echo "Bucket label unavailable. Verify ownership before manual cleanup." >&2
  fi
fi

if [[ "${BACKUP_RETENTION_DAYS}" =~ ^[1-9][0-9]*$ ]]; then
  LIFECYCLE_TMP="$(mktemp)"
  cat >"${LIFECYCLE_TMP}" <<EOF
{
  "rule": [
    {
      "action": { "type": "Delete" },
      "condition": {
        "age": ${BACKUP_RETENTION_DAYS},
        "matchesPrefix": ["db/backups/"]
      }
    }
  ]
}
EOF
  run_cmd gcloud storage buckets update "gs://${GCS_BUCKET}" \
    --project="${PROJECT_ID}" \
    --lifecycle-file="${LIFECYCLE_TMP}"
  rm -f "${LIFECYCLE_TMP}"
else
  echo "[info] BACKUP_RETENTION_DAYS=${BACKUP_RETENTION_DAYS} - keeping point-in-time SQLite backups indefinitely (no GCS deletion rule)."
fi

# 3. Artifact Registry Docker Repository
if ! gcloud artifacts repositories describe "${AGENT_SLUG}" --location="${REGION}" --project="${PROJECT_ID}" >/dev/null 2>&1; then
  run_cmd gcloud artifacts repositories create "${AGENT_SLUG}" \
    --project="${PROJECT_ID}" \
    --location="${REGION}" \
    --repository-format=docker \
    --description="Container images for ${AGENT_SLUG}"
fi

# 4. Least-Privilege Service Accounts
create_sa_if_missing() {
  local sa_name="$1"
  local display="$2"
  local sa_email="${sa_name}@${PROJECT_ID}.iam.gserviceaccount.com"
  if ! gcloud iam service-accounts describe "${sa_email}" --project="${PROJECT_ID}" >/dev/null 2>&1; then
    run_cmd gcloud iam service-accounts create "${sa_name}" \
      --project="${PROJECT_ID}" \
      --display-name="${display}"
  fi
}

create_sa_if_missing "${RUNNER_SA_NAME}" "${AGENT_SLUG} GCE Autonomous Runner"
create_sa_if_missing "${DEPLOYER_SA_NAME}" "${AGENT_SLUG} GitHub Actions Deployer"
if [[ "${UI_ENABLED}" == "true" ]]; then
  create_sa_if_missing "${UI_SA_NAME}" "${AGENT_SLUG} Cloud Run UI"
fi

# Runner IAM: object storage + logging + artifact reader
run_cmd gcloud storage buckets add-iam-policy-binding "gs://${GCS_BUCKET}" \
  --member="serviceAccount:${RUNNER_SA}" \
  --role="roles/storage.objectAdmin" >/dev/null
run_cmd gcloud artifacts repositories add-iam-policy-binding "${AGENT_SLUG}" \
  --project="${PROJECT_ID}" \
  --location="${REGION}" \
  --member="serviceAccount:${RUNNER_SA}" \
  --role="roles/artifactregistry.reader" >/dev/null
run_cmd gcloud projects add-iam-policy-binding "${PROJECT_ID}" \
  --member="serviceAccount:${RUNNER_SA}" \
  --role="roles/logging.logWriter" >/dev/null

# UI IAM: strictly GCS bucket access ONLY (zero access to Secret Manager API tokens!)
if [[ "${UI_ENABLED}" == "true" ]]; then
  run_cmd gcloud storage buckets add-iam-policy-binding "gs://${GCS_BUCKET}" \
    --member="serviceAccount:${UI_SA}" \
    --role="roles/storage.objectAdmin" >/dev/null
fi

# Deployer IAM
for role in \
  roles/cloudbuild.builds.editor \
  roles/artifactregistry.writer \
  roles/run.developer \
  roles/serviceusage.serviceUsageConsumer \
  roles/browser; do
  run_cmd gcloud projects add-iam-policy-binding "${PROJECT_ID}" \
    --member="serviceAccount:${DEPLOYER_SA}" \
    --role="${role}" >/dev/null
done

if [[ "${UI_ENABLED}" == "true" ]]; then
  run_cmd gcloud iam service-accounts add-iam-policy-binding "${UI_SA}" \
    --project="${PROJECT_ID}" \
    --member="serviceAccount:${DEPLOYER_SA}" \
    --role="roles/iam.serviceAccountUser" >/dev/null
fi

# 5. Secret Manager secrets (runner-only access)
ensure_secret_with_runner_access() {
  local sec_name="$1"
  if [[ -z "${sec_name}" ]]; then return; fi
  if ! gcloud secrets describe "${sec_name}" --project="${PROJECT_ID}" >/dev/null 2>&1; then
    run_cmd gcloud secrets create "${sec_name}" \
      --project="${PROJECT_ID}" \
      --replication-policy="automatic"
  fi
  run_cmd gcloud secrets add-iam-policy-binding "${sec_name}" \
    --project="${PROJECT_ID}" \
    --member="serviceAccount:${RUNNER_SA}" \
    --role="roles/secretmanager.secretAccessor" >/dev/null
}

if [[ -n "${GCP_GITHUB_SSH_SECRET:-}" ]]; then
  ensure_secret_with_runner_access "${GCP_GITHUB_SSH_SECRET}"
fi
for pair in ${GCP_RUNTIME_SECRETS:-}; do
  SEC_NAME="${pair#*:}"
  ensure_secret_with_runner_access "${SEC_NAME}"
done
# Optional headless Claude, Codex & Gemini subscription secrets (populated via deploy/connect-subscription.sh)
ensure_secret_with_runner_access "${AGENT_SLUG}-claude-oauth-token"
ensure_secret_with_runner_access "${AGENT_SLUG}-codex-auth-json"
ensure_secret_with_runner_access "${AGENT_SLUG}-gemini-oauth-creds"

# 6. Keyless GitHub Actions Workload Identity Federation
PROJECT_NUMBER="$(gcloud projects describe "${PROJECT_ID}" --format='value(projectNumber)' 2>/dev/null || echo 'PROJECT_NUMBER')"
if [[ -n "${GITHUB_REPO}" && "${GITHUB_REPO}" != "your-org/your-agent-repo" ]]; then
  if ! gcloud iam workload-identity-pools describe "github-actions" --project="${PROJECT_ID}" --location="global" >/dev/null 2>&1; then
    run_cmd gcloud iam workload-identity-pools create "github-actions" \
      --project="${PROJECT_ID}" \
      --location="global" \
      --display-name="GitHub Actions Pool"
  fi
  if ! gcloud iam workload-identity-pools providers describe "github" --project="${PROJECT_ID}" --location="global" --workload-identity-pool="github-actions" >/dev/null 2>&1; then
    run_cmd gcloud iam workload-identity-pools providers create-oidc "github" \
      --project="${PROJECT_ID}" \
      --location="global" \
      --workload-identity-pool="github-actions" \
      --issuer-uri="https://token.actions.githubusercontent.com" \
      --attribute-mapping="google.subject=assertion.sub,attribute.repository=assertion.repository,attribute.ref=assertion.ref" \
      --attribute-condition="assertion.repository == '${GITHUB_REPO}' && assertion.ref == 'refs/heads/main'"
  fi
  run_cmd gcloud iam service-accounts add-iam-policy-binding "${DEPLOYER_SA}" \
    --project="${PROJECT_ID}" \
    --role="roles/iam.workloadIdentityUser" \
    --member="principalSet://iam.googleapis.com/projects/${PROJECT_NUMBER}/locations/global/workloadIdentityPools/github-actions/attribute.repository/${GITHUB_REPO}" >/dev/null
fi

# 7. Initial Container Build via Cloud Build
echo "==> Building and pushing initial container image via Cloud Build..."
run_cmd gcloud builds submit \
  --project="${PROJECT_ID}" \
  --region="${REGION}" \
  --config=deploy/cloudbuild.gcp.yaml \
  --substitutions="_REGION=${REGION},_REPO=${AGENT_SLUG},_IMAGE=agent,_UI_SERVICE=${UI_SERVICE},_TAG=bootstrap,_DEPLOY_CLOUD_RUN=false" \
  .

# 8. Provision e2-micro Runner VM
if ! gcloud compute instances describe "${VM_NAME}" --project="${PROJECT_ID}" --zone="${ZONE}" >/dev/null 2>&1; then
  run_cmd gcloud compute instances create "${VM_NAME}" \
    --project="${PROJECT_ID}" \
    --zone="${ZONE}" \
    --machine-type="${MACHINE_TYPE}" \
    --image-family="debian-12" \
    --image-project="debian-cloud" \
    --boot-disk-size="${DISK_SIZE_GB}GB" \
    --boot-disk-type="pd-standard" \
    --service-account="${RUNNER_SA}" \
    --scopes="https://www.googleapis.com/auth/cloud-platform" \
    --metadata-from-file="startup-script=deploy/setup-runner-vm.sh,agent-config=${CONFIG_FILE}"
else
  current_account="$(gcloud compute instances describe "${VM_NAME}" --project="${PROJECT_ID}" --zone="${ZONE}" --format='value(serviceAccounts[0].email)')"
  if [[ "${current_account}" != "${RUNNER_SA}" ]]; then
    echo "Could not confirm the LiftOff runner identity. Left the VM startup script unchanged." >&2
    exit 1
  fi
  run_cmd gcloud compute instances add-metadata "${VM_NAME}" --project="${PROJECT_ID}" --zone="${ZONE}" \
    --metadata-from-file="startup-script=deploy/setup-runner-vm.sh,agent-config=${CONFIG_FILE}"
  if [[ "$(gcloud compute instances describe "${VM_NAME}" --project="${PROJECT_ID}" --zone="${ZONE}" --format='value(status)')" == "RUNNING" ]]; then
    run_cmd gcloud compute ssh "${VM_NAME}" --project="${PROJECT_ID}" --zone="${ZONE}" \
      --command="sudo google_metadata_script_runner startup"
  else
    echo "The runner will apply the updated startup script at its next boot."
  fi
fi

# 9. Optional Cloud Run UI Service
if [[ "${UI_ENABLED}" == "true" ]]; then
  IAP_ARGS=()
  UI_SECRET_ARGS=()
  UI_INGRESS_AUTH_FLAG="--no-allow-unauthenticated"
  UI_AUTH="auto"
  if [[ "${ENABLE_IAP}" == "true" ]]; then
    ORG_TYPE="$(gcloud projects describe "${PROJECT_ID}" --format='value(parent.type)' 2>/dev/null || true)"
    if [[ "${USER_FORCED_IAP}" != "true" && "${GCP_FORCE_IAP:-false}" != "true" && "${ORG_TYPE}" != "organization" ]]; then
      echo "[notice] GCP project '${PROJECT_ID}' does not belong to an Organization (parent.type='${ORG_TYPE:-none}')."
      echo "         Google Cloud IAP requires an Organization; falling back to Cloud Run token auth (UI_AUTH_MODE=token)."
      ENABLE_IAP="false"
      UI_AUTH="token"
    else
      IAP_ARGS+=(--iap)
      UI_AUTH="iap"
    fi
  else
    UI_AUTH="token"
  fi

  if [[ "${UI_AUTH}" == "token" ]]; then
    UI_TOKEN_SEC="${AGENT_SLUG}-ui-auth-token"
    if ! gcloud secrets describe "${UI_TOKEN_SEC}" --project="${PROJECT_ID}" >/dev/null 2>&1; then
      run_cmd gcloud secrets create "${UI_TOKEN_SEC}" \
        --project="${PROJECT_ID}" \
        --replication-policy="automatic"
      GEN_UI_TOKEN="${UI_AUTH_TOKEN:-}"
      if [[ -z "${GEN_UI_TOKEN}" ]]; then
        GEN_UI_TOKEN="$(openssl rand -hex 32 2>/dev/null || node -e "process.stdout.write(require('node:crypto').randomBytes(32).toString('hex'))")"
      fi
      if [[ "${DRY_RUN}" != "true" ]]; then
        printf '%s' "${GEN_UI_TOKEN}" | gcloud secrets versions add "${UI_TOKEN_SEC}" \
          --project="${PROJECT_ID}" \
          --data-file=- >/dev/null
      fi
    fi
    run_cmd gcloud secrets add-iam-policy-binding "${UI_TOKEN_SEC}" \
      --project="${PROJECT_ID}" \
      --member="serviceAccount:${UI_SA}" \
      --role="roles/secretmanager.secretAccessor" >/dev/null
    UI_SECRET_ARGS+=(--set-secrets="UI_AUTH_TOKEN=${UI_TOKEN_SEC}:latest")
    UI_INGRESS_AUTH_FLAG="--allow-unauthenticated"
    echo "[info] Cloud Run UI protected by Bearer/Basic token in Secret Manager (${UI_TOKEN_SEC})."
    echo "       Retrieve token: gcloud secrets versions access latest --secret=${UI_TOKEN_SEC} --project=${PROJECT_ID}"
  fi

  run_cmd gcloud run deploy "${UI_SERVICE}" \
    --project="${PROJECT_ID}" \
    --region="${REGION}" \
    --image="${IMAGE_URI}" \
    --service-account="${UI_SA}" \
    --memory="256Mi" \
    --max-instances="3" \
    "${UI_INGRESS_AUTH_FLAG}" \
    ${IAP_ARGS[@]+"${IAP_ARGS[@]}"} \
    ${UI_SECRET_ARGS[@]+"${UI_SECRET_ARGS[@]}"} \
    --set-env-vars="AGENT_SLUG=${AGENT_SLUG},AGENT_NAME=${AGENT_NAME:-Autonomous Agent},STORAGE_BACKEND=gcs,GCS_BUCKET=${GCS_BUCKET},UI_ENABLED=true,UI_AUTH_MODE=${UI_AUTH},UI_ADMIN_EMAILS=${UI_ADMIN_EMAILS:-}"

  IFS=',' read -ra ADMINS <<< "${UI_ADMIN_EMAILS:-}"
  for email in "${ADMINS[@]}"; do
    CLEAN_EMAIL="$(echo "${email}" | xargs)"
    if [[ -n "${CLEAN_EMAIL}" && "${CLEAN_EMAIL}" != "you@example.com" ]]; then
      run_cmd gcloud run services add-iam-policy-binding "${UI_SERVICE}" \
        --project="${PROJECT_ID}" \
        --region="${REGION}" \
        --member="user:${CLEAN_EMAIL}" \
        --role="roles/run.invoker" >/dev/null
      if [[ "${ENABLE_IAP}" == "true" ]]; then
        run_cmd gcloud iap web add-iam-policy-binding \
          --project="${PROJECT_ID}" \
          --resource-type=cloud-run \
          --region="${REGION}" \
          --service="${UI_SERVICE}" \
          --member="user:${CLEAN_EMAIL}" \
          --role="roles/iap.httpsResourceAccessor" >/dev/null || true
      fi
    fi
  done
fi

# 10. Auto-configure GitHub Actions variables via `gh` if available (zero manual GitHub Settings clicks!)
if [[ -n "${GITHUB_REPO}" && "${GITHUB_REPO}" != "your-org/your-agent-repo" ]] && command -v gh >/dev/null 2>&1; then
  if gh auth status >/dev/null 2>&1; then
    echo "==> Configuring GitHub Actions variables on ${GITHUB_REPO}..."
    run_cmd gh variable set GCP_PROJECT_ID --repo "${GITHUB_REPO}" --body "${PROJECT_ID}" || true
    run_cmd gh variable set GCP_PROJECT_NUMBER --repo "${GITHUB_REPO}" --body "${PROJECT_NUMBER}" || true
    run_cmd gh variable set GCP_REGION --repo "${GITHUB_REPO}" --body "${REGION}" || true
    run_cmd gh variable set AGENT_SLUG --repo "${GITHUB_REPO}" --body "${AGENT_SLUG}" || true
    run_cmd gh variable set UI_ENABLED --repo "${GITHUB_REPO}" --body "${UI_ENABLED}" || true
  fi
fi

EFFECTIVE_CLI_SUMMARY="${AGENT_CLI:-claude}"
if [[ -n "${AGENT_OPEN_MODEL:-}" ]]; then
  AUTH_SECRET_SUMMARY="self-hosted ${AGENT_OPEN_MODEL} on loopback Ollama (127.0.0.1:11434, \$0 tokens)"
elif [[ "${EFFECTIVE_CLI_SUMMARY}" == "ollama" ]]; then
  AUTH_SECRET_SUMMARY="loopback Ollama daemon on 127.0.0.1:11434 (\$0 tokens)"
elif [[ "${EFFECTIVE_CLI_SUMMARY}" == "codex" ]]; then
  AUTH_SECRET_SUMMARY="${AGENT_SLUG}-codex-auth-json (GCP Secret Manager -> RAM tmpfs)"
elif [[ "${EFFECTIVE_CLI_SUMMARY}" == "gemini" ]]; then
  AUTH_SECRET_SUMMARY="${AGENT_SLUG}-gemini-oauth-creds (GCP Secret Manager -> RAM tmpfs)"
else
  AUTH_SECRET_SUMMARY="${AGENT_SLUG}-claude-oauth-token (GCP Secret Manager -> RAM tmpfs)"
fi

INSTALLED_TOOLS_SUMMARY="${EFFECTIVE_CLI_SUMMARY}, git, jq, curl, node"
if [[ "${AGENT_VM_TOOLPACKS:-}" == *"github"* || "${AGENT_VM_TOOLPACKS:-}" == *"gh"* ]]; then
  INSTALLED_TOOLS_SUMMARY="${INSTALLED_TOOLS_SUMMARY}, gh, rg, diff, patch"
elif [[ -n "${AGENT_VM_TOOLPACKS:-}" ]]; then
  INSTALLED_TOOLS_SUMMARY="${INSTALLED_TOOLS_SUMMARY} (toolpacks: ${AGENT_VM_TOOLPACKS})"
fi

cat <<EOF

================================================================================
LIFTOFF VM HANDOFF SUMMARY (${AGENT_SLUG})
================================================================================
Cloud & Tier      : Google Cloud ${MACHINE_TYPE} in ${ZONE}
GCP Project       : ${PROJECT_ID} (project number: ${PROJECT_NUMBER})
Zone / VM Name    : ${ZONE} / ${VM_NAME} (OS user: agent)
Harness & Auth    : ${EFFECTIVE_CLI_SUMMARY} (${AUTH_SECRET_SUMMARY})
Installed CLIs    : ${INSTALLED_TOOLS_SUMMARY}
Zero-Port Access  : gcloud compute ssh ${VM_NAME} --project=${PROJECT_ID} --zone=${ZONE} --tunnel-through-iap

--- COPY-PASTE PROMPT FOR YOUR OTHER AGENT (CLAUDE / CODEX / CURSOR) ---
I have a standalone GCE VM (${VM_NAME} in GCP project ${PROJECT_ID}, project number ${PROJECT_NUMBER}, zone ${ZONE}) provisioned by LiftOff. It already has ${INSTALLED_TOOLS_SUMMARY} installed under Linux user agent (${AUTH_SECRET_SUMMARY}, with GITHUB_TOKEN automatically bridged to GH_TOKEN in RAM). Connect this repository (${GITHUB_REPO:-<OWNER>/<REPO>}) to that VM using keyless GCP Workload Identity Federation (google-github-actions/auth@v2 -> gcloud compute ssh ${VM_NAME} --project=${PROJECT_ID} --zone=${ZONE} --tunnel-through-iap) with a dedicated least-privilege OIDC binding for pull_request runs.

Next steps:
1. Connect your subscription (browser sign-in, works on macOS, Linux & Windows):
   npx --yes @tntgrowth/liftoff connect-subscription --cli ${EFFECTIVE_CLI_SUMMARY}
2. Reprint or copy this handoff card anytime:
   npx --yes @tntgrowth/liftoff handoff
================================================================================
EOF
