#!/usr/bin/env bash
# ==============================================================================
# Autonomous Cloud Runner Script (`systemd` oneshot service)
#
# - Materializes Secret Manager credentials exclusively into RAM (`tmpfs` `/run/${AGENT_SLUG}`)
#   with mode 0600 and wipes them unconditionally on exit (`trap cleanup EXIT`).
# - Refreshes prebuilt `/opt/${AGENT_SLUG}` from Artifact Registry `:latest`.
# - Verifies `claude` or `codex` subscription login before starting.
# - Acquires single-writer `flock` and executes `node dist/cli.js run`.
# - Prunes local raw run directories older than 14 days.
# ==============================================================================
set -euo pipefail

# Load `/etc/default/<slug>` when invoked directly via `sudo /usr/local/bin/<slug>-run`
# (under systemd, `EnvironmentFile=/etc/default/<slug>` is already pre-loaded).
INFERRED_SLUG="${AGENT_SLUG:-}"
if [[ -z "${INFERRED_SLUG}" ]]; then
  SCRIPT_BASE="$(basename "$0")"
  if [[ "${SCRIPT_BASE}" == *-run && "${SCRIPT_BASE}" != "run" ]]; then
    INFERRED_SLUG="${SCRIPT_BASE%-run}"
  else
    INFERRED_SLUG="my-agent"
  fi
fi
if [[ -f "/etc/default/${INFERRED_SLUG}" ]]; then
  while IFS= read -r cfg_line || [[ -n "${cfg_line}" ]]; do
    cfg_line="${cfg_line#"${cfg_line%%[![:space:]]*}"}"
    [[ -z "${cfg_line}" || "${cfg_line}" == \#* ]] && continue
    cfg_line="${cfg_line#export }"
    [[ "${cfg_line}" == *=* ]] || continue
    cfg_key="${cfg_line%%=*}"
    cfg_val="${cfg_line#*=}"
    cfg_key="${cfg_key//[[:space:]]/}"
    [[ "${cfg_key}" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]] || continue
    if [[ "${cfg_val}" =~ ^\"(.*)\"$ ]]; then
      cfg_val="${BASH_REMATCH[1]}"
    elif [[ "${cfg_val}" =~ ^\'(.*)\'$ ]]; then
      cfg_val="${BASH_REMATCH[1]}"
    fi
    if [[ -z "${!cfg_key+x}" ]]; then
      export "${cfg_key}=${cfg_val}"
    fi
  done < "/etc/default/${INFERRED_SLUG}"
fi

AGENT_SLUG="${AGENT_SLUG:-${INFERRED_SLUG:-my-agent}}"
AGENT_CLI="${AGENT_CLI:-claude}"
AGENT_OPEN_MODEL="${AGENT_OPEN_MODEL:-}"
AGENT_VM_TOOLPACKS="${AGENT_VM_TOOLPACKS:-}"
COMPUTER_USE_ENABLED="${COMPUTER_USE_ENABLED:-false}"
COMPUTER_USE_VISION="${COMPUTER_USE_VISION:-}"
COMPUTER_USE_MAX_STEPS="${COMPUTER_USE_MAX_STEPS:-8}"
AGENT_JUDGE_MODEL="${AGENT_JUDGE_MODEL:-}"
AGENT_JUDGE_PROVIDER="${AGENT_JUDGE_PROVIDER:-}"
AGENT_JUDGE_ENDPOINT="${AGENT_JUDGE_ENDPOINT:-}"
AGENT_JUDGE_THRESHOLD="${AGENT_JUDGE_THRESHOLD:-0.75}"
OLLAMA_HOST="${OLLAMA_HOST:-}"
AGENT_TIMEZONE="${AGENT_TIMEZONE:-America/New_York}"
PROJECT_ID="${GCP_PROJECT_ID:-}"
REGION="${GCP_REGION:-us-east1}"
STORAGE_BACKEND="${STORAGE_BACKEND:-gcs}"
GCS_BUCKET="${GCS_BUCKET:-${PROJECT_ID}-${AGENT_SLUG}}"

BASE_DIR="/var/lib/${AGENT_SLUG}"
APP_DIR="/opt/${AGENT_SLUG}"
REPO_CHECKOUT="${BASE_DIR}/repo"
DATA_DIR="${AGENT_DATA_DIR:-${BASE_DIR}/data}"
RUNTIME_SECRET_DIR="/run/${AGENT_SLUG}"
FLOCK_FILE="/run/lock/${AGENT_SLUG}.lock"
IMAGE_URI="${REGION}-docker.pkg.dev/${PROJECT_ID}/${AGENT_SLUG}/agent:latest"

STARTED_AT="$(TZ="${AGENT_TIMEZONE}" date +%Y-%m-%dT%H:%M:%S%:z)"
PIPELINE_DONE=0

write_gcs_failure_status() {
  local message="$1"
  if [[ "${STORAGE_BACKEND}" != "gcs" || -z "${GCS_BUCKET}" ]] || ! command -v gcloud >/dev/null 2>&1; then
    return
  fi
  local now_ts
  now_ts="$(TZ="${AGENT_TIMEZONE}" date +%Y-%m-%dT%H:%M:%S%:z)"
  jq -n \
    --arg state "failed" \
    --arg stage "${message}" \
    --arg startedAt "${STARTED_AT}" \
    --arg updatedAt "${now_ts}" \
    --arg finishedAt "${now_ts}" \
    '{state: $state, stage: $stage, runId: "", startedAt: $startedAt, updatedAt: $updatedAt, finishedAt: $finishedAt}' \
    | gcloud storage cp - "gs://${GCS_BUCKET}/status/pipeline.json" --content-type="application/json" >/dev/null 2>&1 || true
}

cleanup() {
  local rc=$?
  rm -rf "${RUNTIME_SECRET_DIR}"
  if [[ "${rc}" -ne 0 && "${PIPELINE_DONE}" -eq 0 ]]; then
    write_gcs_failure_status "Runner exited with status ${rc}"
  fi
}

install -d -m 0755 "/run/lock"
exec 9>"${FLOCK_FILE}"
if ! flock -w 300 9; then
  echo "Another run is still in progress; skipping overlapping trigger cleanly"
  exit 0
fi

trap cleanup EXIT

install -d -m 0700 -o agent -g agent "${RUNTIME_SECRET_DIR}"
install -d -m 0750 -o agent -g agent "${BASE_DIR}" "${DATA_DIR}" "${DATA_DIR}/runs"

ENV_FILE="${RUNTIME_SECRET_DIR}/agent.env"
: > "${ENV_FILE}"
chmod 0600 "${ENV_FILE}"

# 1. Materialize secrets into RAM-backed tmpfs without echoing values
GIT_SSH_CMD="ssh"
if [[ -n "${PROJECT_ID}" ]] && command -v gcloud >/dev/null 2>&1; then
  if [[ -n "${GCP_GITHUB_SSH_SECRET:-}" ]]; then
    SSH_KEY_FILE="${RUNTIME_SECRET_DIR}/id_ed25519"
    if gcloud secrets versions access latest --project="${PROJECT_ID}" --secret="${GCP_GITHUB_SSH_SECRET}" > "${SSH_KEY_FILE}" 2>/dev/null; then
      chmod 0600 "${SSH_KEY_FILE}"
      chown agent:agent "${SSH_KEY_FILE}"
      GIT_SSH_CMD="ssh -i ${SSH_KEY_FILE} -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new"
    fi
  fi

  # Optional headless Claude subscription token (`claude setup-token`)
  if CLAUDE_TOK="$(gcloud secrets versions access latest --project="${PROJECT_ID}" --secret="${AGENT_SLUG}-claude-oauth-token" 2>/dev/null | tr -d '\r\n')" && [[ -n "${CLAUDE_TOK}" ]]; then
    printf 'CLAUDE_CODE_OAUTH_TOKEN=%s\n' "${CLAUDE_TOK}" >> "${ENV_FILE}"
  fi

  # Optional headless Google Gemini subscription OAuth credentials (`oauth_creds.json` in RAM tmpfs)
  if GEMINI_OAUTH_JSON="$(gcloud secrets versions access latest --project="${PROJECT_ID}" --secret="${AGENT_SLUG}-gemini-oauth-creds" 2>/dev/null)" && [[ -n "${GEMINI_OAUTH_JSON}" ]]; then
    GEMINI_TMP_HOME="${RUNTIME_SECRET_DIR}/gemini-home"
    install -d -m 0700 -o agent -g agent "${GEMINI_TMP_HOME}" "${GEMINI_TMP_HOME}/.gemini"
    printf '%s\n' "${GEMINI_OAUTH_JSON}" > "${GEMINI_TMP_HOME}/.gemini/oauth_creds.json"
    printf '{"selectedAuthType":"oauth-personal"}\n' > "${GEMINI_TMP_HOME}/.gemini/settings.json"
    chmod 0600 "${GEMINI_TMP_HOME}/.gemini/oauth_creds.json" "${GEMINI_TMP_HOME}/.gemini/settings.json"
    chown -R agent:agent "${GEMINI_TMP_HOME}"
    printf 'GEMINI_CLI_HOME=%s\n' "${GEMINI_TMP_HOME}" >> "${ENV_FILE}"
  fi

  # Configured external connector tokens (`ENV_VAR:secret-name`)
  for pair in ${GCP_RUNTIME_SECRETS:-}; do
    ENV_KEY="${pair%%:*}"
    SEC_NAME="${pair#*:}"
    if [[ -n "${ENV_KEY}" && -n "${SEC_NAME}" ]]; then
      if VAL="$(gcloud secrets versions access latest --project="${PROJECT_ID}" --secret="${SEC_NAME}" 2>/dev/null | tr -d '\r\n')" && [[ -n "${VAL}" ]]; then
        printf '%s=%s\n' "${ENV_KEY}" "${VAL}" >> "${ENV_FILE}"
      fi
    fi
  done
fi

if [[ -n "${CREDENTIALS_DIRECTORY:-}" ]] && [[ -d "${CREDENTIALS_DIRECTORY}" ]]; then
  # Linux systemd-creds encrypted store ($CREDENTIALS_DIRECTORY in kernel ramfs, $0 on any Ubuntu 24.04 VM)
  for cred_file in "${CREDENTIALS_DIRECTORY}"/*; do
    [[ -f "${cred_file}" ]] || continue
    cred_key="$(basename "${cred_file}")"
    if [[ "${cred_key}" == "liftoff-vault-key" || "${cred_key}" == "liftoff-vault-key.cred" ]]; then
      printf 'LIFTOFF_VAULT_KEY=%s\n' "$(tr -d '\r\n' < "${cred_file}")" >> "${ENV_FILE}"
    elif [[ "${cred_key}" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]]; then
      printf '%s=%s\n' "${cred_key}" "$(tr -d '\r\n' < "${cred_file}")" >> "${ENV_FILE}"
    fi
  done
elif [[ -f "/run/${AGENT_SLUG}-vault/liftoff_vault_key" ]]; then
  # Volatile RAM fallback (/run tmpfs) for Linux hosts without systemd-creds TPM2/host keys
  printf 'LIFTOFF_VAULT_KEY=%s\n' "$(tr -d '\r\n' < "/run/${AGENT_SLUG}-vault/liftoff_vault_key")" >> "${ENV_FILE}"
fi

if command -v aws >/dev/null 2>&1 && [[ "${HOST_PROVIDER:-${VPS_PROVIDER:-${DEPLOY_TARGET:-}}}" =~ ^(aws|lightsail)$ ]]; then
  # AWS Systems Manager Parameter Store Standard SecureString ($0.00/mo forever, AWS KMS encrypted)
  aws ssm get-parameters-by-path --path "/liftoff/${AGENT_SLUG}/" --with-decryption \
    --query "Parameters[*].[Name,Value]" --output text 2>/dev/null \
    | while IFS=$'\t' read -r p_name p_val; do
        p_key="${p_name##*/}"
        if [[ -n "${p_key}" && -n "${p_val}" ]]; then
          printf '%s=%s\n' "${p_key}" "${p_val}" >> "${ENV_FILE}"
        fi
      done || true
fi

if [[ -n "${AZURE_KEYVAULT_NAME:-}" ]] && command -v az >/dev/null 2>&1; then
  # Microsoft Azure Key Vault via VM Managed Identity into RAM tmpfs
  az login --identity --allow-no-subscriptions --output none >/dev/null 2>&1 || true
  for pair in ${AZURE_RUNTIME_SECRETS:-}; do
    ENV_KEY="${pair%%:*}"
    SEC_NAME="${pair#*:}"
    if [[ -n "${ENV_KEY}" && -n "${SEC_NAME}" ]]; then
      if VAL="$(az keyvault secret show --vault-name "${AZURE_KEYVAULT_NAME}" --name "${SEC_NAME}" --query value --output tsv 2>/dev/null | tr -d '\r\n')" && [[ -n "${VAL}" ]]; then
        printf '%s=%s\n' "${ENV_KEY}" "${VAL}" >> "${ENV_FILE}"
      fi
    fi
  done
fi

if [[ -f "/etc/${AGENT_SLUG}/secrets.env" ]]; then
  # Legacy VPS fallback
  cat "/etc/${AGENT_SLUG}/secrets.env" >> "${ENV_FILE}"
fi
chown agent:agent "${ENV_FILE}"

IMAGE_DIGEST_CHANGED=0
# 2. Refresh prebuilt application from Artifact Registry if available
if [[ -n "${PROJECT_ID}" ]] && command -v docker >/dev/null 2>&1 && command -v gcloud >/dev/null 2>&1; then
  gcloud auth configure-docker "${REGION}-docker.pkg.dev" --quiet >/dev/null 2>&1 || true
  PREV_IMAGE_DIGEST=""
  if [[ -f "${APP_DIR}/.image-digest" ]]; then
    PREV_IMAGE_DIGEST="$(tr -d '\r\n' < "${APP_DIR}/.image-digest")"
  else
    PREV_IMAGE_DIGEST="$(docker image inspect --format '{{.Id}}' "${IMAGE_URI}" 2>/dev/null || true)"
  fi
  PRE_CLI_SHA=""
  if [[ -f "${APP_DIR}/dist/cli.js" ]]; then
    PRE_CLI_SHA="$(sha256sum "${APP_DIR}/dist/cli.js" | awk '{print $1}')"
  fi
  if docker pull "${IMAGE_URI}" >/dev/null 2>&1; then
    IMAGE_DIGEST="$(docker image inspect --format '{{.Id}}' "${IMAGE_URI}" 2>/dev/null || true)"
    CID="$(docker create "${IMAGE_URI}")"
    rm -rf "${APP_DIR}.new"
    mkdir -p "${APP_DIR}.new"
    docker cp "${CID}:/app/." "${APP_DIR}.new/"
    docker rm -f "${CID}" >/dev/null
    docker image prune -af --filter "until=1h" >/dev/null 2>&1 || true
    if [[ -n "${IMAGE_DIGEST}" ]]; then
      printf '%s\n' "${IMAGE_DIGEST}" > "${APP_DIR}.new/.image-digest"
      if [[ -n "${PREV_IMAGE_DIGEST}" ]]; then
        if [[ "${IMAGE_DIGEST}" != "${PREV_IMAGE_DIGEST}" ]]; then
          IMAGE_DIGEST_CHANGED=1
        fi
      elif [[ -f "${APP_DIR}.new/dist/cli.js" ]]; then
        POST_CLI_SHA="$(sha256sum "${APP_DIR}.new/dist/cli.js" | awk '{print $1}')"
        if [[ -z "${PRE_CLI_SHA}" || "${POST_CLI_SHA}" != "${PRE_CLI_SHA}" ]]; then
          IMAGE_DIGEST_CHANGED=1
        fi
      fi
    fi
    if [[ -d "${APP_DIR}/node_modules" && ! -d "${APP_DIR}.new/node_modules" ]]; then
      mv "${APP_DIR}/node_modules" "${APP_DIR}.new/node_modules"
    fi
    if [[ -f "${APP_DIR}/agent/secrets.vault.enc" && ! -f "${APP_DIR}.new/agent/secrets.vault.enc" ]]; then
      mkdir -p "${APP_DIR}.new/agent"
      cp -p "${APP_DIR}/agent/secrets.vault.enc" "${APP_DIR}.new/agent/secrets.vault.enc"
    fi
    rm -rf "${APP_DIR}"
    mv "${APP_DIR}.new" "${APP_DIR}"
    chown -R root:root "${APP_DIR}"
    chmod -R a+rX,u+w,go-w "${APP_DIR}"
    if [[ -f "${APP_DIR}/agent/secrets.vault.enc" ]] && getent group agent >/dev/null 2>&1; then
      chown root:agent "${APP_DIR}/agent/secrets.vault.enc"
      chmod 0640 "${APP_DIR}/agent/secrets.vault.enc"
    fi
    if [[ -f "${APP_DIR}/deploy/run-agent-vm.sh" ]]; then
      install -o root -g root -m 0755 "${APP_DIR}/deploy/run-agent-vm.sh" "/usr/local/bin/${AGENT_SLUG}-run"
    fi
  fi
fi

# 3. Fast-forward optional Git checkout so RUBRIC.md / workspace edits apply immediately
# Security boundary: /opt/${AGENT_SLUG} and /usr/local/bin/${AGENT_SLUG}-run remain strictly root:root
# and never execute or copy scripts from agent-writable ${REPO_CHECKOUT}.
EFFECTIVE_REPO_DIR="${APP_DIR}"
if [[ -d "${REPO_CHECKOUT}/.git" ]]; then
  sudo -u agent env GIT_SSH_COMMAND="${GIT_SSH_CMD}" \
    git -C "${REPO_CHECKOUT}" fetch --quiet origin main || true
  sudo -u agent git -C "${REPO_CHECKOUT}" merge --ff-only FETCH_HEAD || true
fi
# Wipe deploy SSH key from /run tmpfs before launching the LLM agent pipeline
rm -f "${RUNTIME_SECRET_DIR}/id_ed25519"

# 3b. Merge any 1-tap reauth credential renewed in ${DATA_DIR}/reauth-vault into RAM tmpfs env
if [[ -d "${DATA_DIR}/reauth-vault" ]]; then
  for reauth_env in "${DATA_DIR}/reauth-vault"/*.env; do
    if [[ -f "${reauth_env}" ]]; then
      grep -E '^[A-Za-z_][A-Za-z0-9_]*=' "${reauth_env}" >> "${ENV_FILE}" || true
    fi
  done
  chown agent:agent "${ENV_FILE}"
  chmod 0600 "${ENV_FILE}"
fi

# Bridge GITHUB_TOKEN -> GH_TOKEN in RAM tmpfs so `gh` CLI authenticates seamlessly when GITHUB_TOKEN is set
if grep -q "^GITHUB_TOKEN=" "${ENV_FILE}" && ! grep -q "^GH_TOKEN=" "${ENV_FILE}"; then
  GH_VAL="$(grep -m1 "^GITHUB_TOKEN=" "${ENV_FILE}" | cut -d= -f2-)"
  if [[ -n "${GH_VAL}" ]]; then
    printf 'GH_TOKEN=%s\n' "${GH_VAL}" >> "${ENV_FILE}"
  fi
  chown agent:agent "${ENV_FILE}"
  chmod 0600 "${ENV_FILE}"
fi

# 4. Verify (and auto-restore if VM was replaced!) subscription CLI or loopback open-weight brain before starting run
CODEX_PRE_SHA=""
if [[ -n "${AGENT_OPEN_MODEL}" || "${AGENT_CLI}" == "ollama" ]]; then
  NEEDED_OPEN_MODEL="${AGENT_OPEN_MODEL:-${AGENT_MODEL:-qwen3:0.6b}}"
  NEEDED_OPEN_MODEL="${NEEDED_OPEN_MODEL#ollama:}"
  NEEDED_OPEN_MODEL="${NEEDED_OPEN_MODEL#ollama/}"
  if ! curl -fsSL "http://127.0.0.1:11434/api/tags" 2>/dev/null | grep -Fq "${NEEDED_OPEN_MODEL}" && [[ -f "${APP_DIR}/deploy/install-open-model.sh" ]]; then
    if [[ "${AGENT_CLI}" != "ollama" ]]; then
      bash "${APP_DIR}/deploy/install-open-model.sh" "${NEEDED_OPEN_MODEL}" --preserve-cli
    else
      bash "${APP_DIR}/deploy/install-open-model.sh" "${NEEDED_OPEN_MODEL}"
    fi
  fi
elif [[ "${AGENT_CLI}" == "codex" ]]; then
  if [[ ! -f "/home/agent/.codex/auth.json" ]] && [[ -n "${PROJECT_ID}" ]] && command -v gcloud >/dev/null 2>&1; then
    if CODEX_BACKUP="$(gcloud secrets versions access latest --project="${PROJECT_ID}" --secret="${AGENT_SLUG}-codex-auth-json" 2>/dev/null)" && [[ -n "${CODEX_BACKUP}" ]]; then
      install -d -m 0700 -o agent -g agent "/home/agent/.codex"
      printf '%s\n' "${CODEX_BACKUP}" > "/home/agent/.codex/auth.json"
      chmod 0600 "/home/agent/.codex/auth.json"
      chown agent:agent "/home/agent/.codex/auth.json"
    fi
  fi
  if [[ -f "/home/agent/.codex/auth.json" ]]; then
    CODEX_PRE_SHA="$(sha256sum /home/agent/.codex/auth.json | awk '{print $1}')"
  fi
  if ! sudo -iu agent codex login status >/dev/null 2>&1; then
    echo "ERROR: Codex subscription auth is not active for user 'agent'. Run './deploy/connect-subscription.sh --cli codex' from your computer." >&2
    exit 2
  fi
elif [[ "${AGENT_CLI}" == "claude" ]]; then
  if ! grep -q "^CLAUDE_CODE_OAUTH_TOKEN=" "${ENV_FILE}" && ! sudo -iu agent claude auth status >/dev/null 2>&1; then
    echo "ERROR: Claude subscription auth is not active for user 'agent'. Run './deploy/connect-subscription.sh --cli claude' from your computer." >&2
    exit 2
  fi
elif [[ "${AGENT_CLI}" == "gemini" ]]; then
  if ! grep -q "^GEMINI_CLI_HOME=" "${ENV_FILE}" && [[ ! -f "/home/agent/.gemini/oauth_creds.json" ]]; then
    echo "ERROR: Google Gemini subscription auth is not active. Run './deploy/connect-subscription.sh --cli gemini' from your computer." >&2
    exit 2
  fi
fi

if [[ "${AGENT_JUDGE_PROVIDER}" == "ollama" && -n "${AGENT_JUDGE_MODEL}" && -f "${APP_DIR}/deploy/install-open-model.sh" ]]; then
  JUDGE_PULL_MODEL="${AGENT_JUDGE_MODEL#ollama:}"
  case "${JUDGE_PULL_MODEL}" in
    bge-reranker) JUDGE_PULL_MODEL="bge-m3" ;;
    qwen2.5-vl:3b) JUDGE_PULL_MODEL="qwen2.5vl:3b" ;;
  esac
  if ! curl -fsSL "${OLLAMA_HOST:-http://127.0.0.1:11434}/api/tags" 2>/dev/null | grep -Fq "${JUDGE_PULL_MODEL}"; then
    bash "${APP_DIR}/deploy/install-open-model.sh" "${JUDGE_PULL_MODEL}" --preserve-cli
  fi
fi

if [[ "${COMPUTER_USE_ENABLED}" == "true" && -f "${APP_DIR}/deploy/install-computer-use.sh" ]] && { ! command -v xvfb-run >/dev/null 2>&1 || ! node -e 'require.resolve("playwright", { paths: [process.argv[1]] })' "${APP_DIR}" >/dev/null 2>&1; }; then
  CU_RUN_ARGS=()
  if [[ "${COMPUTER_USE_VISION}" == "qwen2.5-vl:3b" || "${COMPUTER_USE_VISION}" == "qwen2.5vl:3b" || "${COMPUTER_USE_VISION}" == ollama:* ]]; then
    CU_RUN_ARGS+=("--with-vision-model" "--vision-model" "${COMPUTER_USE_VISION}")
  fi
  if [[ "${AGENT_BILLING_FAILSAFE:-}" == "allow-paid" ]]; then
    CU_RUN_ARGS+=("--allow-paid")
  fi
  bash "${APP_DIR}/deploy/install-computer-use.sh" ${CU_RUN_ARGS[@]+"${CU_RUN_ARGS[@]}"}
fi

# 5. Execute pipeline under single-writer flock
RUBRIC_ARG="${APP_DIR}/agent/RUBRIC.md"
WORKSPACE_ARG="${APP_DIR}/agent/workspace"
if [[ -f "${REPO_CHECKOUT}/agent/RUBRIC.md" ]]; then
  RUBRIC_ARG="${REPO_CHECKOUT}/agent/RUBRIC.md"
fi
if [[ -d "${REPO_CHECKOUT}/agent/workspace" ]]; then
  WORKSPACE_ARG="${REPO_CHECKOUT}/agent/workspace"
fi
if [[ -n "${AGENT_WORKSPACE_DIR:-}" ]]; then
  WORKSPACE_ARG="${AGENT_WORKSPACE_DIR}"
fi
if [[ -n "${AGENT_RUBRIC_PATH:-}" ]]; then
  RUBRIC_ARG="${AGENT_RUBRIC_PATH}"
fi

RUN_GROUP="${LIFTOFF_HOST_GROUP:-agent}"
install -d -m 0755 "${WORKSPACE_ARG}"
if [[ "${AGENT_WORKSPACE_CHOWN:-false}" =~ ^([Tt][Rr][Uu][Ee]|1|[Yy][Ee][Ss]|[Oo][Nn])$ ]]; then
  chown -R "agent:${RUN_GROUP}" "${WORKSPACE_ARG}"
  chmod -R u+rwX "${WORKSPACE_ARG}"
fi
install -d -m 0750 -o agent -g "${RUN_GROUP}" \
  "${WORKSPACE_ARG}/.memory" \
  "${WORKSPACE_ARG}/.cli-scratch"

if [[ -n "${AGENT_SANDBOX_WRITE_DIRS:-}" ]]; then
  IFS=',:' read -r -a EXTRA_WRITE_ARR <<< "${AGENT_SANDBOX_WRITE_DIRS}"
  for raw_wdir in "${EXTRA_WRITE_ARR[@]}"; do
    wdir="${raw_wdir#"${raw_wdir%%[![:space:]]*}"}"
    wdir="${wdir%"${wdir##*[![:space:]]}"}"
    [[ -z "${wdir}" ]] && continue
    if [[ "${wdir}" != /* ]]; then
      wdir="${EFFECTIVE_REPO_DIR}/${wdir}"
    fi
    case "${wdir}" in
      /|/bin|/bin/*|/sbin|/sbin/*|/usr|/usr/*|/lib|/lib/*|/lib64|/lib64/*|/etc|/etc/*|/boot|/boot/*|/proc|/proc/*|/sys|/sys/*|/dev|/dev/*|/root|/root/*|/run|/run/systemd*|/run/lock*|/run/liftoff*|/run/secrets*|/run/credentials*)
        echo "WARNING: Skipping unsafe AGENT_SANDBOX_WRITE_DIRS entry: ${wdir}" >&2
        ;;
      *)
        if [[ ! -d "${wdir}" ]]; then
          install -d -m 0750 -o agent -g "${RUN_GROUP}" "${wdir}"
        fi
        ;;
    esac
  done
fi

# Forward all non-root/non-bootstrap variables from `/etc/default/<agent>` into the `agent` process
PASSTHROUGH_ENV=()
while IFS='=' read -r -d '' env_k env_v; do
  [[ "${env_k}" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]] || continue
  case "${env_k}" in
    HOME|USER|LOGNAME|SHELL|PATH|PWD|OLDPWD|SHLVL|_|MAIL|TERM|SUDO_COMMAND|SUDO_USER|SUDO_UID|SUDO_GID|INVOCATION_ID|JOURNAL_STREAM|SYSTEMD_EXEC_PID|CREDENTIALS_DIRECTORY|GCP_GITHUB_SSH_SECRET|GCP_RUNTIME_SECRETS|AZURE_RUNTIME_SECRETS|AZURE_KEYVAULT_NAME)
      continue
      ;;
  esac
  PASSTHROUGH_ENV+=("${env_k}=${env_v}")
done < <(env -0)

sudo -u agent -g "${RUN_GROUP}" env \
  ${PASSTHROUGH_ENV[@]+"${PASSTHROUGH_ENV[@]}"} \
  HOME="/home/agent" \
  USER="agent" \
  LOGNAME="agent" \
  PATH="/home/agent/.local/bin:/usr/local/bin:/usr/bin:/bin" \
  AGENT_SLUG="${AGENT_SLUG}" \
  AGENT_CLI="${AGENT_CLI}" \
  AGENT_MODEL="${AGENT_MODEL:-}" \
  AGENT_OPEN_MODEL="${AGENT_OPEN_MODEL:-}" \
  AGENT_VM_TOOLPACKS="${AGENT_VM_TOOLPACKS:-}" \
  AGENT_MODE="${AGENT_MODE:-hybrid}" \
  AGENT_TRUST_MODE="${AGENT_TRUST_MODE:-approval}" \
  AGENT_SANDBOX="${AGENT_SANDBOX:-read-only}" \
  AGENT_SANDBOX_DRIVER="${AGENT_SANDBOX_DRIVER:-auto}" \
  AGENT_SANDBOX_WRITE_DIRS="${AGENT_SANDBOX_WRITE_DIRS:-}" \
  AGENT_CLI_ADD_DIRS="${AGENT_CLI_ADD_DIRS:-}" \
  AGENT_WORKSPACE_CHOWN="${AGENT_WORKSPACE_CHOWN:-false}" \
  AGENT_WORKSPACE_STORAGE_ACCESS="${AGENT_WORKSPACE_STORAGE_ACCESS:-}" \
  AGENT_WORKSPACE_STORAGE_PREFIXES="${AGENT_WORKSPACE_STORAGE_PREFIXES:-}" \
  AGENT_UPDATE_ALERTS="${AGENT_UPDATE_ALERTS:-true}" \
  AGENT_WORKSPACE_TIMEOUT_MS="${AGENT_WORKSPACE_TIMEOUT_MS:-}" \ \
  AGENT_WORKSPACE_PROMPT="${AGENT_WORKSPACE_PROMPT:-}" \
  AGENT_WORKSPACE_PROMPT_FILE="${AGENT_WORKSPACE_PROMPT_FILE:-}" \
  AGENT_CLI_KEEP_ENV="${AGENT_CLI_KEEP_ENV:-}" \
  AGENT_CLI_SETTINGS_FILE="${AGENT_CLI_SETTINGS_FILE:-}" \
  AGENT_APPROVAL_MODE="${AGENT_APPROVAL_MODE:-}" \
  AGENT_ALLOWED_TOOLS="${AGENT_ALLOWED_TOOLS:-}" \
  AGENT_CLI_EXTRA_ARGS="${AGENT_CLI_EXTRA_ARGS:-}" \
  AGENT_CLAUDE_SETTINGS_FILE="${AGENT_CLAUDE_SETTINGS_FILE:-}" \
  AGENT_CLAUDE_PERMISSION_MODE="${AGENT_CLAUDE_PERMISSION_MODE:-}" \
  AGENT_CLAUDE_ALLOWED_TOOLS="${AGENT_CLAUDE_ALLOWED_TOOLS:-}" \
  LIFTOFF_UNLINK_ENV_FILE_ON_LOAD="true" \
  COMPUTER_USE_ENABLED="${COMPUTER_USE_ENABLED}" \
  COMPUTER_USE_VISION="${COMPUTER_USE_VISION}" \
  COMPUTER_USE_MAX_STEPS="${COMPUTER_USE_MAX_STEPS}" \
  AGENT_JUDGE_MODEL="${AGENT_JUDGE_MODEL}" \
  AGENT_JUDGE_PROVIDER="${AGENT_JUDGE_PROVIDER}" \
  AGENT_JUDGE_ENDPOINT="${AGENT_JUDGE_ENDPOINT}" \
  AGENT_JUDGE_THRESHOLD="${AGENT_JUDGE_THRESHOLD}" \
  OLLAMA_HOST="${OLLAMA_HOST}" \
  AGENT_MEMORY_ENABLED="${AGENT_MEMORY_ENABLED:-true}" \
  AGENT_SELF_IMPROVE_MODE="${AGENT_SELF_IMPROVE_MODE:-propose}" \
  AGENT_TIMEZONE="${AGENT_TIMEZONE}" \
  AGENT_REPO_DIR="${EFFECTIVE_REPO_DIR}" \
  AGENT_RUBRIC_PATH="${RUBRIC_ARG}" \
  AGENT_WORKSPACE_DIR="${WORKSPACE_ARG}" \
  AGENT_DATA_DIR="${DATA_DIR}" \
  AGENT_ENV_FILE="${ENV_FILE}" \
  STORAGE_BACKEND="${STORAGE_BACKEND}" \
  GCS_BUCKET="${GCS_BUCKET}" \
  S3_ENDPOINT="${S3_ENDPOINT:-}" \
  S3_REGION="${S3_REGION:-}" \
  S3_BUCKET="${S3_BUCKET:-}" \
  S3_FORCE_PATH_STYLE="${S3_FORCE_PATH_STYLE:-false}" \
  LIFTOFF_STORAGE_SOCKET="${LIFTOFF_STORAGE_SOCKET:-}" \
  LIFTOFF_PRE_RUN_SOCKET="${LIFTOFF_PRE_RUN_SOCKET:-}" \
  /usr/bin/node "${APP_DIR}/dist/cli.js" run 9>&-

PIPELINE_DONE=1

# Sync refreshed Codex OAuth token back to Secret Manager if rotated during run
if [[ "${AGENT_CLI}" == "codex" && -f "/home/agent/.codex/auth.json" && -n "${PROJECT_ID}" ]] && command -v gcloud >/dev/null 2>&1; then
  CODEX_POST_SHA="$(sha256sum /home/agent/.codex/auth.json | awk '{print $1}')"
  if [[ -n "${CODEX_POST_SHA}" && "${CODEX_POST_SHA}" != "${CODEX_PRE_SHA}" ]]; then
    gcloud secrets versions add "${AGENT_SLUG}-codex-auth-json" \
      --project="${PROJECT_ID}" \
      --data-file="/home/agent/.codex/auth.json" >/dev/null 2>&1 || true
  fi
fi

# 6. Prune local raw run directories older than 14 days to bound disk usage
find "${DATA_DIR}/runs" -mindepth 1 -maxdepth 1 -type d -mtime +14 -exec rm -rf {} +

if [[ "${IMAGE_DIGEST_CHANGED}" -eq 1 ]] && systemctl is-enabled --quiet "${AGENT_SLUG}-trigger-watcher.service" 2>/dev/null; then
  systemctl restart --no-block "${AGENT_SLUG}-trigger-watcher.service" || true
fi
