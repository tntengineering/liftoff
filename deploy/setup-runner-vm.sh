#!/usr/bin/env bash
# ==============================================================================
# Idempotent Bootstrap / Startup Script for the Runner VM (Debian 12 / Ubuntu)
#
# - Configures a 4 GB `/swapfile` so e2-micro (1 GB RAM) never hits Linux OOM
# - Creates dedicated non-root `agent` user
# - Installs Docker, Git, jq, Node.js 24 LTS, `@anthropic-ai/claude-code`, and `@openai/codex`
# - Pulls `/opt/${AGENT_SLUG}` from Artifact Registry
# - Installs systemd timers & trigger watcher daemon
# ==============================================================================
set -euo pipefail

export DEBIAN_FRONTEND=noninteractive

# Load GCE instance metadata `agent-config` if available
META_CONFIG="$(curl -fsSL -H 'Metadata-Flavor: Google' http://metadata.google.internal/computeMetadata/v1/instance/attributes/agent-config 2>/dev/null || true)"
if [[ -n "${AGENT_CONFIG_PATH:-}" && -f "${AGENT_CONFIG_PATH}" ]]; then
  # shellcheck disable=SC1090
  set -a && source "${AGENT_CONFIG_PATH}" && set +a
elif [[ -n "${META_CONFIG}" ]]; then
  install -d -m 0755 /etc/agent-starter
  printf '%s\n' "${META_CONFIG}" > /etc/agent-starter/agent.config.env
  # shellcheck disable=SC1091
  set -a && source /etc/agent-starter/agent.config.env && set +a
elif [[ -f /etc/agent-starter/agent.config.env ]]; then
  # shellcheck disable=SC1091
  set -a && source /etc/agent-starter/agent.config.env && set +a
fi

AGENT_SLUG="${AGENT_SLUG:-my-agent}"
if [[ ! "${AGENT_SLUG}" =~ ^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,62}$ ]]; then
  echo "Invalid runner name." >&2
  exit 1
fi
AGENT_NAME="${AGENT_NAME:-Autonomous Agent}"
AGENT_CLI="${AGENT_CLI:-claude}"
AGENT_MODEL="${AGENT_MODEL:-}"
AGENT_OPEN_MODEL="${AGENT_OPEN_MODEL:-}"
AGENT_VM_TOOLPACKS="${AGENT_VM_TOOLPACKS:-}"
AGENT_MODE="${AGENT_MODE:-hybrid}"
AGENT_SANDBOX="${AGENT_SANDBOX:-read-only}"
AGENT_SANDBOX_DRIVER="${AGENT_SANDBOX_DRIVER:-auto}"
AGENT_SANDBOX_WRITE_DIRS="${AGENT_SANDBOX_WRITE_DIRS:-}"
AGENT_CLI_ADD_DIRS="${AGENT_CLI_ADD_DIRS:-}"
AGENT_WORKSPACE_CHOWN="${AGENT_WORKSPACE_CHOWN:-false}"
AGENT_WORKSPACE_STORAGE_ACCESS="${AGENT_WORKSPACE_STORAGE_ACCESS:-}"
AGENT_WORKSPACE_STORAGE_PREFIXES="${AGENT_WORKSPACE_STORAGE_PREFIXES:-}"
AGENT_STORAGE_EXTRA_PREFIXES="${AGENT_STORAGE_EXTRA_PREFIXES:-}"
AGENT_UPDATE_ALERTS="${AGENT_UPDATE_ALERTS:-true}"
AGENT_WORKSPACE_TIMEOUT_MS="${AGENT_WORKSPACE_TIMEOUT_MS:-}"
AGENT_WORKSPACE_PROMPT="${AGENT_WORKSPACE_PROMPT:-}"
AGENT_WORKSPACE_PROMPT_FILE="${AGENT_WORKSPACE_PROMPT_FILE:-}"
AGENT_CLI_KEEP_ENV="${AGENT_CLI_KEEP_ENV:-}"
AGENT_CLI_SETTINGS_FILE="${AGENT_CLI_SETTINGS_FILE:-}"
AGENT_APPROVAL_MODE="${AGENT_APPROVAL_MODE:-}"
AGENT_ALLOWED_TOOLS="${AGENT_ALLOWED_TOOLS:-}"
AGENT_CLI_EXTRA_ARGS="${AGENT_CLI_EXTRA_ARGS:-}"
AGENT_CLAUDE_SETTINGS_FILE="${AGENT_CLAUDE_SETTINGS_FILE:-}"
AGENT_CLAUDE_PERMISSION_MODE="${AGENT_CLAUDE_PERMISSION_MODE:-}"
AGENT_CLAUDE_ALLOWED_TOOLS="${AGENT_CLAUDE_ALLOWED_TOOLS:-}"
COMPUTER_USE_ENABLED="${COMPUTER_USE_ENABLED:-false}"
COMPUTER_USE_VISION="${COMPUTER_USE_VISION:-}"
COMPUTER_USE_MAX_STEPS="${COMPUTER_USE_MAX_STEPS:-8}"
AGENT_JUDGE_MODEL="${AGENT_JUDGE_MODEL:-}"
AGENT_JUDGE_PROVIDER="${AGENT_JUDGE_PROVIDER:-}"
AGENT_JUDGE_ENDPOINT="${AGENT_JUDGE_ENDPOINT:-}"
AGENT_JUDGE_THRESHOLD="${AGENT_JUDGE_THRESHOLD:-0.75}"
OLLAMA_HOST="${OLLAMA_HOST:-}"
AGENT_TIMEZONE="${AGENT_TIMEZONE:-America/New_York}"
SCHEDULE="${AGENT_SCHEDULE_ONCALENDAR:-*-*-* 07:07:00 America/New_York}"
POLL_SCHEDULE="${AGENT_POLL_ONCALENDAR:-Mon..Fri *-*-* 08..18:00/15:00 America/New_York}"
ENABLE_WATCHER="${AGENT_ENABLE_TRIGGER_WATCHER:-true}"
ENABLE_POLLER="${AGENT_ENABLE_QUEUE_POLLER:-false}"
SWAP_GB="${GCE_SWAP_SIZE_GB:-4}"

PROJECT_ID="${GCP_PROJECT_ID:-}"
REGION="${GCP_REGION:-us-east1}"
STORAGE_BACKEND="${STORAGE_BACKEND:-gcs}"
if [[ "${STORAGE_BACKEND}" == "none" ]]; then
  ENABLE_WATCHER=false
fi
GCS_BUCKET="${GCS_BUCKET:-${PROJECT_ID}-${AGENT_SLUG}}"
IMAGE_URI="${REGION}-docker.pkg.dev/${PROJECT_ID}/${AGENT_SLUG}/agent:latest"

# 1. Configure swapfile (prevents OOM on 1 GB e2-micro instances) and cap journald disk retention
if ! swapon --show | grep -q /swapfile; then
  fallocate -l "${SWAP_GB}G" /swapfile || dd if=/dev/zero of=/swapfile bs=1M count=$((SWAP_GB * 1024))
  chmod 0600 /swapfile
  mkswap /swapfile
  swapon /swapfile
  grep -q "/swapfile" /etc/fstab || echo "/swapfile none swap sw 0 0" >> /etc/fstab
fi

install -d -m 0755 /etc/systemd/journald.conf.d
cat >/etc/systemd/journald.conf.d/liftoff.conf <<'JOURNAL_EOF'
[Journal]
SystemMaxUse=150M
MaxRetentionSec=7day
JOURNAL_EOF
systemctl restart systemd-journald || true

# 2. Dedicated non-root `agent` user and state directories
if ! id -u agent >/dev/null 2>&1; then
  useradd -m -s /bin/bash agent
fi

BASE_DIR="/var/lib/${AGENT_SLUG}"
APP_DIR="/opt/${AGENT_SLUG}"
install -d -m 0750 -o agent -g agent "${BASE_DIR}" "${BASE_DIR}/data" "${BASE_DIR}/data/runs"
install -d -m 0755 "${APP_DIR}"

# 3. Install system packages, Docker, Node.js 24 LTS, Claude Code CLI, and Codex CLI
if ! command -v docker >/dev/null 2>&1 || ! command -v jq >/dev/null 2>&1; then
  apt-get update
  apt-get install -y --no-install-recommends \
    bubblewrap \
    ca-certificates \
    curl \
    docker.io \
    git \
    gnupg \
    jq \
    openssh-client \
    sudo \
    util-linux
  systemctl enable --now docker
fi

if ! command -v bwrap >/dev/null 2>&1; then
  apt-get update && apt-get install -y --no-install-recommends bubblewrap || true
fi

if [[ -d /etc/apparmor.d ]] && command -v apparmor_parser >/dev/null 2>&1 && [[ -x /usr/bin/bwrap ]]; then
  cat >/etc/apparmor.d/bwrap-liftoff <<'AA_EOF'
abi <abi/4.0>,
include <tunables/global>
profile bwrap /usr/bin/bwrap flags=(unconfined) {
  userns,
}
AA_EOF
  apparmor_parser -r /etc/apparmor.d/bwrap-liftoff 2>/dev/null || true
fi

if ! command -v node >/dev/null 2>&1; then
  curl -fsSL https://deb.nodesource.com/setup_24.x | bash -
  apt-get install -y --no-install-recommends nodejs
fi

# 4. Extract prebuilt `/app` from Artifact Registry image BEFORE installing harnesses, open models, and toolpacks
if [[ -n "${PROJECT_ID}" ]] && command -v gcloud >/dev/null 2>&1; then
  gcloud auth configure-docker "${REGION}-docker.pkg.dev" --quiet >/dev/null 2>&1 || true
  if docker pull "${IMAGE_URI}" >/dev/null 2>&1; then
    CID="$(docker create "${IMAGE_URI}")"
    rm -rf "${APP_DIR}.new"
    mkdir -p "${APP_DIR}.new"
    docker cp "${CID}:/app/." "${APP_DIR}.new/"
    docker rm -f "${CID}" >/dev/null
    docker image prune -af --filter "until=1h" >/dev/null 2>&1 || true
    if [[ -d "${APP_DIR}/node_modules" && ! -d "${APP_DIR}.new/node_modules" ]]; then
      mv "${APP_DIR}/node_modules" "${APP_DIR}.new/node_modules"
    fi
    rm -rf "${APP_DIR}"
    mv "${APP_DIR}.new" "${APP_DIR}"
    chown -R root:root "${APP_DIR}"
    chmod -R a+rX,u+w,go-w "${APP_DIR}"
  fi
fi

# Optional Git repo checkout for live RUBRIC.md / workspace updates
if [[ -n "${GITHUB_REPO:-}" && "${GITHUB_REPO}" != "your-org/your-agent-repo" ]]; then
  TMP_BOOT="/run/${AGENT_SLUG}-bootstrap"
  install -d -m 0700 -o agent -g agent "${TMP_BOOT}"
  if [[ -n "${GCP_GITHUB_SSH_SECRET:-}" ]] && gcloud secrets versions access latest --project="${PROJECT_ID}" --secret="${GCP_GITHUB_SSH_SECRET}" > "${TMP_BOOT}/id_ed25519" 2>/dev/null; then
    chmod 0600 "${TMP_BOOT}/id_ed25519"
    chown agent:agent "${TMP_BOOT}/id_ed25519"
    GIT_SSH_CMD="ssh -i ${TMP_BOOT}/id_ed25519 -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new"
    if [[ ! -d "${BASE_DIR}/repo/.git" ]]; then
      sudo -u agent env GIT_SSH_COMMAND="${GIT_SSH_CMD}" \
        git clone --branch main --single-branch "git@github.com:${GITHUB_REPO}.git" "${BASE_DIR}/repo" || true
    fi
  elif [[ ! -d "${BASE_DIR}/repo/.git" ]]; then
    sudo -u agent git clone --branch main --single-branch "https://github.com/${GITHUB_REPO}.git" "${BASE_DIR}/repo" || true
  fi
  rm -rf "${TMP_BOOT}"
fi

# 4b. Modular VM Capabilities: install configured agent harnesses, loopback Ollama open-weight model, and CLI toolpacks
CAP_FOUND="false"
for cap_installer in "${APP_DIR}/deploy/install-vm-capabilities.sh" "${BASE_DIR}/repo/deploy/install-vm-capabilities.sh" "$(dirname "$0")/install-vm-capabilities.sh"; do
  if [[ -f "${cap_installer}" ]]; then
    bash "${cap_installer}"
    CAP_FOUND="true"
    break
  fi
done

if [[ "${CAP_FOUND}" != "true" ]]; then
  if ! command -v claude >/dev/null 2>&1; then
    npm install -g @anthropic-ai/claude-code@latest
  fi
  if ! command -v codex >/dev/null 2>&1; then
    npm install -g @openai/codex@latest
  fi
  if ! command -v gemini >/dev/null 2>&1; then
    npm install -g @google/gemini-cli@latest
  fi
  if [[ "${AGENT_CLI}" == "ollama" || -n "${AGENT_OPEN_MODEL}" || "${AGENT_FALLBACK_CLIS:-}" == *"ollama"* ]]; then
    TARGET_OPEN_MODEL="${AGENT_OPEN_MODEL:-${AGENT_MODEL:-qwen3:0.6b}}"
    for installer in "${APP_DIR}/deploy/install-open-model.sh" "${BASE_DIR}/repo/deploy/install-open-model.sh" "$(dirname "$0")/install-open-model.sh"; do
      if [[ -f "${installer}" ]]; then
        if [[ "${AGENT_CLI}" != "ollama" ]]; then
          bash "${installer}" "${TARGET_OPEN_MODEL}" --preserve-cli
        else
          bash "${installer}" "${TARGET_OPEN_MODEL}"
        fi
        break
      fi
    done
  fi
fi

# Auto-install auxiliary open-weight Specialty Judge on loopback Ollama while preserving primary AGENT_CLI
if [[ "${AGENT_JUDGE_PROVIDER}" == "ollama" && -n "${AGENT_JUDGE_MODEL}" ]]; then
  JUDGE_PULL_MODEL="${AGENT_JUDGE_MODEL#ollama:}"
  case "${JUDGE_PULL_MODEL}" in
    bge-reranker) JUDGE_PULL_MODEL="bge-m3" ;;
    qwen2.5-vl:3b) JUDGE_PULL_MODEL="qwen2.5vl:3b" ;;
  esac
  for installer in "${APP_DIR}/deploy/install-open-model.sh" "${BASE_DIR}/repo/deploy/install-open-model.sh" "$(dirname "$0")/install-open-model.sh"; do
    if [[ -f "${installer}" ]]; then
      bash "${installer}" "${JUDGE_PULL_MODEL}" --preserve-cli
      break
    fi
  done
fi

# Optional Computer-Use headless browser sandbox (Xvfb + Chromium + Playwright + optional local vision model)
if [[ "${COMPUTER_USE_ENABLED}" == "true" ]]; then
  CU_ARGS=()
  if [[ "${COMPUTER_USE_VISION}" == "qwen2.5-vl:3b" || "${COMPUTER_USE_VISION}" == "qwen2.5vl:3b" || "${COMPUTER_USE_VISION}" == ollama:* ]]; then
    CU_ARGS+=("--with-vision-model" "--vision-model" "${COMPUTER_USE_VISION}")
  fi
  if [[ "${AGENT_BILLING_FAILSAFE:-}" == "allow-paid" ]]; then
    CU_ARGS+=("--allow-paid")
  fi
  for cu_installer in "${APP_DIR}/deploy/install-computer-use.sh" "${BASE_DIR}/repo/deploy/install-computer-use.sh" "$(dirname "$0")/install-computer-use.sh"; do
    if [[ -f "${cu_installer}" ]]; then
      bash "${cu_installer}" ${CU_ARGS[@]+"${CU_ARGS[@]}"}
      break
    fi
  done
fi

if ! command -v iptables >/dev/null || ! command -v ip6tables >/dev/null; then
  apt-get update
  apt-get install -y --no-install-recommends iptables
fi

# SSH installs run setup once. Restore the agent's metadata block before starting services after a reboot.
install -d -m 0755 /usr/local/libexec
cat >/usr/local/libexec/liftoff-block-metadata <<'BLOCK_EOF'
#!/usr/bin/env bash
set -euo pipefail
block_metadata() {
  local fw="$1" cidr="$2"
  # Keep metadata HTTP/IMDS blocked for UID agent while allowing port-53 DNS queries to the VM resolver (e.g. GCE 169.254.169.254:53).
  "${fw}" -w 5 -C OUTPUT -d "${cidr}" -m owner --uid-owner agent -j REJECT 2>/dev/null \
    || "${fw}" -w 5 -I OUTPUT 1 -d "${cidr}" -m owner --uid-owner agent -j REJECT
  "${fw}" -w 5 -C OUTPUT -d "${cidr}" -p tcp --dport 53 -m owner --uid-owner agent -j ACCEPT 2>/dev/null \
    || "${fw}" -w 5 -I OUTPUT 1 -d "${cidr}" -p tcp --dport 53 -m owner --uid-owner agent -j ACCEPT
  "${fw}" -w 5 -C OUTPUT -d "${cidr}" -p udp --dport 53 -m owner --uid-owner agent -j ACCEPT 2>/dev/null \
    || "${fw}" -w 5 -I OUTPUT 1 -d "${cidr}" -p udp --dport 53 -m owner --uid-owner agent -j ACCEPT
}
block_metadata iptables 169.254.169.254/32
if [[ -e /proc/net/if_inet6 ]]; then
  block_metadata ip6tables fd00:ec2::254/128
  block_metadata ip6tables fd20:ce::254/128
fi
BLOCK_EOF
chmod 0755 /usr/local/libexec/liftoff-block-metadata
cat >/etc/systemd/system/liftoff-block-metadata.service <<'BLOCK_UNIT'
[Unit]
Description=Restrict cloud metadata access for LiftOff agents

[Service]
Type=oneshot
ExecStart=/usr/local/libexec/liftoff-block-metadata
RemainAfterExit=yes
BLOCK_UNIT
/usr/local/libexec/liftoff-block-metadata

if [[ "${1:-}" == "--ssh-install" && ( ! -f "${APP_DIR}/dist/cli.js" || ! -f "${APP_DIR}/dist/host-runner.js" ) ]]; then
  (
    cd "${APP_DIR}"
    if [[ -f package-lock.json ]]; then npm ci; else npm install --no-package-lock; fi
    npm run build
    rm -rf node_modules
  )
fi

# Install root-owned runner wrapper script (never from agent-writable repo checkout)
for candidate in "${APP_DIR}/deploy/run-agent-vm.sh" "/var/lib/google/startup-scripts/run-agent-vm.sh"; do
  if [[ -f "${candidate}" ]]; then
    install -o root -g root -m 0755 "${candidate}" "/usr/local/bin/${AGENT_SLUG}-run"
    break
  fi
done

# Allow trigger-watcher (User=agent) to start ${AGENT_SLUG}-run.service in its own cgroup (and invoke the wrapper manually)
install -d -m 0750 /etc/sudoers.d
cat >"/etc/sudoers.d/${AGENT_SLUG}-runner" <<SUDO_EOF
agent ALL=(root) NOPASSWD: /bin/systemctl start --no-block ${AGENT_SLUG}-run.service, /usr/bin/systemctl start --no-block ${AGENT_SLUG}-run.service, /usr/local/bin/${AGENT_SLUG}-run ""
SUDO_EOF
chmod 0440 "/etc/sudoers.d/${AGENT_SLUG}-runner"

HOST_CONFIG="/etc/liftoff/${AGENT_SLUG}"
STORAGE_SOCKET=""
PRE_RUN_SOCKET=""
if [[ "${STORAGE_BACKEND}" == "gcs" || ( "${STORAGE_BACKEND}" == "s3" && -f "${HOST_CONFIG}/storage.env" ) ]]; then
  STORAGE_SOCKET="/run/liftoff-hosts/${AGENT_SLUG}-storage.sock"
fi
if [[ -e "${HOST_CONFIG}/pre-run" || -L "${HOST_CONFIG}/pre-run" ]]; then
  PRE_RUN_SOCKET="/run/liftoff-hosts/${AGENT_SLUG}-prepare.sock"
fi

HOST_GROUP=agent
if [[ -n "${STORAGE_SOCKET}${PRE_RUN_SOCKET}" ]]; then
  HOST_GROUP="lo-$(printf '%s' "${AGENT_SLUG}" | sha256sum | cut -c1-20)"
  getent group "${HOST_GROUP}" >/dev/null || groupadd --system "${HOST_GROUP}"
fi

# Keep ${APP_DIR}/agent/workspace root-owned by default so host / pre-run scripts cannot be
# altered by a prior agent run; only .memory and .cli-scratch are agent-owned unless AGENT_WORKSPACE_CHOWN=true.
install -d -m 0755 "${APP_DIR}/agent/workspace"
if [[ "${AGENT_WORKSPACE_CHOWN}" =~ ^([Tt][Rr][Uu][Ee]|1|[Yy][Ee][Ss]|[Oo][Nn])$ ]]; then
  chown -R "agent:${HOST_GROUP}" "${APP_DIR}/agent/workspace"
  chmod -R u+rwX "${APP_DIR}/agent/workspace"
else
  chown -R root:root "${APP_DIR}/agent/workspace"
  chmod -R a+rX,u+w,go-w "${APP_DIR}/agent/workspace"
fi
install -d -m 0750 -o agent -g "${HOST_GROUP}" \
  "${APP_DIR}/agent/workspace/.memory" \
  "${APP_DIR}/agent/workspace/.cli-scratch"

PREV_DEFAULT_CUSTOM=""
if [[ -f "/etc/default/${AGENT_SLUG}" ]]; then
  PREV_DEFAULT_CUSTOM="$(cat "/etc/default/${AGENT_SLUG}")"
fi

# 5. Write environment file and systemd units
cat >"/etc/default/${AGENT_SLUG}" <<EOF
AGENT_SLUG=${AGENT_SLUG}
AGENT_NAME="${AGENT_NAME}"
AGENT_CLI=${AGENT_CLI}
AGENT_MODEL=${AGENT_MODEL}
AGENT_OPEN_MODEL=${AGENT_OPEN_MODEL}
AGENT_VM_TOOLPACKS="${AGENT_VM_TOOLPACKS}"
AGENT_MODE=${AGENT_MODE}
AGENT_TRUST_MODE=${AGENT_TRUST_MODE:-approval}
AGENT_SANDBOX=${AGENT_SANDBOX}
AGENT_SANDBOX_DRIVER=${AGENT_SANDBOX_DRIVER}
AGENT_SANDBOX_WRITE_DIRS="${AGENT_SANDBOX_WRITE_DIRS}"
AGENT_CLI_ADD_DIRS="${AGENT_CLI_ADD_DIRS}"
AGENT_WORKSPACE_CHOWN=${AGENT_WORKSPACE_CHOWN}
AGENT_WORKSPACE_STORAGE_ACCESS=${AGENT_WORKSPACE_STORAGE_ACCESS}
AGENT_WORKSPACE_STORAGE_PREFIXES="${AGENT_WORKSPACE_STORAGE_PREFIXES}"
AGENT_STORAGE_EXTRA_PREFIXES="${AGENT_STORAGE_EXTRA_PREFIXES}"
AGENT_UPDATE_ALERTS=${AGENT_UPDATE_ALERTS}
AGENT_WORKSPACE_TIMEOUT_MS=${AGENT_WORKSPACE_TIMEOUT_MS}
AGENT_WORKSPACE_PROMPT="${AGENT_WORKSPACE_PROMPT}"
AGENT_WORKSPACE_PROMPT_FILE="${AGENT_WORKSPACE_PROMPT_FILE}"
AGENT_CLI_KEEP_ENV="${AGENT_CLI_KEEP_ENV}"
AGENT_CLI_SETTINGS_FILE="${AGENT_CLI_SETTINGS_FILE}"
AGENT_APPROVAL_MODE=${AGENT_APPROVAL_MODE}
AGENT_ALLOWED_TOOLS="${AGENT_ALLOWED_TOOLS}"
AGENT_CLI_EXTRA_ARGS="${AGENT_CLI_EXTRA_ARGS}"
AGENT_CLAUDE_SETTINGS_FILE="${AGENT_CLAUDE_SETTINGS_FILE}"
AGENT_CLAUDE_PERMISSION_MODE=${AGENT_CLAUDE_PERMISSION_MODE}
AGENT_CLAUDE_ALLOWED_TOOLS="${AGENT_CLAUDE_ALLOWED_TOOLS}"
COMPUTER_USE_ENABLED=${COMPUTER_USE_ENABLED}
COMPUTER_USE_VISION=${COMPUTER_USE_VISION}
COMPUTER_USE_MAX_STEPS=${COMPUTER_USE_MAX_STEPS}
AGENT_JUDGE_MODEL=${AGENT_JUDGE_MODEL}
AGENT_JUDGE_PROVIDER=${AGENT_JUDGE_PROVIDER}
AGENT_JUDGE_ENDPOINT="${AGENT_JUDGE_ENDPOINT}"
AGENT_JUDGE_THRESHOLD=${AGENT_JUDGE_THRESHOLD}
OLLAMA_HOST="${OLLAMA_HOST}"
AGENT_MEMORY_ENABLED=${AGENT_MEMORY_ENABLED:-true}
AGENT_SELF_IMPROVE_MODE=${AGENT_SELF_IMPROVE_MODE:-propose}
AGENT_TIMEZONE=${AGENT_TIMEZONE}
STORAGE_BACKEND=${STORAGE_BACKEND}
GCS_BUCKET=${GCS_BUCKET}
S3_BUCKET=${S3_BUCKET:-}
S3_REGION=${S3_REGION:-}
S3_FORCE_PATH_STYLE=${S3_FORCE_PATH_STYLE:-false}
LIFTOFF_HOST_GROUP=${HOST_GROUP}
LIFTOFF_STORAGE_SOCKET=${STORAGE_SOCKET}
LIFTOFF_PRE_RUN_SOCKET=${PRE_RUN_SOCKET}
S3_ENDPOINT="${S3_ENDPOINT:-}"
HOST_PROVIDER=${HOST_PROVIDER:-}
VPS_PROVIDER=${VPS_PROVIDER:-}
DEPLOY_TARGET=${DEPLOY_TARGET:-}
GCP_PROJECT_ID=${PROJECT_ID}
GCP_REGION=${REGION}
GITHUB_REPO=${GITHUB_REPO:-}
GCP_GITHUB_SSH_SECRET=${GCP_GITHUB_SSH_SECRET:-}
GCP_RUNTIME_SECRETS="${GCP_RUNTIME_SECRETS:-}"
AZURE_KEYVAULT_NAME=${AZURE_KEYVAULT_NAME:-}
AZURE_RUNTIME_SECRETS="${AZURE_RUNTIME_SECRETS:-}"
AGENT_SCHEDULE_ONCALENDAR="${SCHEDULE}"
AGENT_ENABLE_TRIGGER_WATCHER=${ENABLE_WATCHER}
AGENT_ENABLE_QUEUE_POLLER=${ENABLE_POLLER}
AGENT_DATA_DIR=${BASE_DIR}/data
AGENT_REPO_DIR=${APP_DIR}
PORT=${PORT:-8080}
EOF

# Preserve custom user variables from source config or prior `/etc/default/<slug>`
append_missing_env_lines() {
  local raw_text="$1"
  [[ -n "${raw_text}" ]] || return 0
  while IFS= read -r line || [[ -n "${line}" ]]; do
    local trimmed="${line#"${line%%[![:space:]]*}"}"
    [[ -z "${trimmed}" || "${trimmed}" == \#* ]] && continue
    trimmed="${trimmed#export }"
    [[ "${trimmed}" == *=* ]] || continue
    local k="${trimmed%%=*}"
    k="${k//[[:space:]]/}"
    [[ "${k}" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]] || continue
    if ! grep -q "^${k}=" "/etc/default/${AGENT_SLUG}"; then
      printf '%s\n' "${trimmed}" >> "/etc/default/${AGENT_SLUG}"
    fi
  done <<< "${raw_text}"
}
if [[ -n "${AGENT_CONFIG_PATH:-}" && -f "${AGENT_CONFIG_PATH}" ]]; then
  append_missing_env_lines "$(cat "${AGENT_CONFIG_PATH}")"
elif [[ -f "/etc/agent-starter/agent.config.env" ]]; then
  append_missing_env_lines "$(cat /etc/agent-starter/agent.config.env)"
fi
append_missing_env_lines "${PREV_DEFAULT_CUSTOM}"

RUN_TIMEOUT_START_SEC="${AGENT_SERVICE_TIMEOUT_SEC:-14400}"
if [[ -n "${AGENT_WORKSPACE_TIMEOUT_MS}" ]]; then
  TIMEOUT_LOWER="$(printf '%s' "${AGENT_WORKSPACE_TIMEOUT_MS}" | tr '[:upper:]' '[:lower:]')"
  case "${TIMEOUT_LOWER}" in
    0|none|off|unlimited|infinite|infinity)
      RUN_TIMEOUT_START_SEC="infinity"
      ;;
    *h)
      if [[ "${TIMEOUT_LOWER}" =~ ^([0-9]+)h$ ]]; then
        CALC_SEC=$(( BASH_REMATCH[1] * 3600 + 900 ))
        if (( CALC_SEC > 14400 )); then RUN_TIMEOUT_START_SEC="${CALC_SEC}"; fi
      fi
      ;;
    *m)
      if [[ "${TIMEOUT_LOWER}" =~ ^([0-9]+)m$ ]]; then
        CALC_SEC=$(( BASH_REMATCH[1] * 60 + 900 ))
        if (( CALC_SEC > 14400 )); then RUN_TIMEOUT_START_SEC="${CALC_SEC}"; fi
      fi
      ;;
    *s)
      if [[ "${TIMEOUT_LOWER}" =~ ^([0-9]+)s$ ]]; then
        CALC_SEC=$(( BASH_REMATCH[1] + 900 ))
        if (( CALC_SEC > 14400 )); then RUN_TIMEOUT_START_SEC="${CALC_SEC}"; fi
      fi
      ;;
    *)
      if [[ "${TIMEOUT_LOWER}" =~ ^[0-9]+$ ]]; then
        CALC_SEC=$(( (TIMEOUT_LOWER + 999) / 1000 + 900 ))
        if (( CALC_SEC > 14400 )); then RUN_TIMEOUT_START_SEC="${CALC_SEC}"; fi
      fi
      ;;
  esac
fi

configure_host_socket() {
  local role="$1" socket="$2" unit="${AGENT_SLUG}-host-$1" setting
  if [[ -z "$socket" ]]; then
    if [[ -f "/etc/systemd/system/${unit}.socket" ]]; then
      systemctl disable --now "${unit}.socket"
      systemctl stop "${unit}.service"
      rm -f "/etc/systemd/system/${unit}."{socket,service}
    fi
    return
  fi

  if [[ ! -f "${APP_DIR}/dist/host-runner.js" ]]; then
    echo "Install the LiftOff image or bundle with host-runner.js before enabling host services." >&2
    exit 1
  fi
  if [[ "$role" == "prepare" ]]; then
    if [[ -L "${HOST_CONFIG}/pre-run" || ! -f "${HOST_CONFIG}/pre-run" || "$(stat -c '%u:%a' "${HOST_CONFIG}/pre-run")" != "0:755" ]]; then
      echo "Install the pre-run executable as root with mode 0755." >&2
      exit 1
    fi
    setting="Environment=LIFTOFF_PRE_RUN_PROGRAM=${HOST_CONFIG}/pre-run"
  else
    setting="EnvironmentFile=/etc/default/${AGENT_SLUG}"
    if [[ -e "${HOST_CONFIG}/storage.env" ]]; then
      if [[ -L "${HOST_CONFIG}/storage.env" || "$(stat -c '%u:%a' "${HOST_CONFIG}/storage.env")" != "0:600" ]]; then
        echo "Install storage.env as root with mode 0600." >&2
        exit 1
      fi
      setting+=$'\n'"EnvironmentFile=${HOST_CONFIG}/storage.env"
    fi
  fi
  cat >"/etc/systemd/system/${unit}.socket" <<EOF
[Socket]
ListenStream=${socket}
SocketUser=root
SocketGroup=${HOST_GROUP}
SocketMode=0660
DirectoryMode=0755
RemoveOnStop=true

[Install]
WantedBy=sockets.target
EOF
  cat >"/etc/systemd/system/${unit}.service" <<EOF
[Unit]
Description=LiftOff ${role} for ${AGENT_SLUG}
Requires=${unit}.socket
After=${unit}.socket network-online.target

[Service]
DynamicUser=yes
NoNewPrivileges=yes
PrivateTmp=yes
ProtectSystem=strict
ProtectHome=yes
UMask=0077
${setting}
ExecStart=/usr/bin/node ${APP_DIR}/dist/host-runner.js
EOF
  systemctl daemon-reload
  systemctl enable --now "${unit}.socket"
  systemctl try-restart "${unit}.service"
}
configure_host_socket storage "${STORAGE_SOCKET}"
configure_host_socket prepare "${PRE_RUN_SOCKET}"

cat >"/etc/systemd/system/${AGENT_SLUG}-run.service" <<EOF
[Unit]
Description=${AGENT_NAME} Autonomous Pipeline Run
Requires=liftoff-block-metadata.service
Wants=network-online.target docker.service
After=liftoff-block-metadata.service network-online.target docker.service
StartLimitIntervalSec=900
StartLimitBurst=3

[Service]
Type=oneshot
EnvironmentFile=/etc/default/${AGENT_SLUG}
ExecStart=/usr/local/bin/${AGENT_SLUG}-run
Restart=on-failure
RestartSec=30
RestartPreventExitStatus=2 3
TimeoutStartSec=${RUN_TIMEOUT_START_SEC}
StandardOutput=journal
StandardError=journal
EOF

enable_schedule=true
if [[ "${SCHEDULE}" == "disabled" || "${SCHEDULE}" == "none" || "${SCHEDULE}" == "manual" || "${SCHEDULE}" == "always-on" || "${SCHEDULE}" == "off" ]]; then
  enable_schedule=false
  if [[ -f "/etc/systemd/system/${AGENT_SLUG}-run.timer" ]]; then
    systemctl disable --now "${AGENT_SLUG}-run.timer"
  fi
  rm -f "/etc/systemd/system/${AGENT_SLUG}-run.timer"
  systemctl daemon-reload
  echo "Recurring runs are disabled."
else
  cat >"/etc/systemd/system/${AGENT_SLUG}-run.timer" <<EOF
[Unit]
Description=Scheduled Timer for ${AGENT_NAME}

[Timer]
OnCalendar=${SCHEDULE}
Persistent=true
RandomizedDelaySec=90

[Install]
WantedBy=timers.target
EOF
fi

cat >"/etc/systemd/system/${AGENT_SLUG}-trigger-watcher.service" <<EOF
[Unit]
Description=${AGENT_NAME} On-Demand Trigger Watcher
Requires=liftoff-block-metadata.service
Wants=network-online.target
After=liftoff-block-metadata.service network-online.target

[Service]
Type=simple
User=agent
Group=agent
SupplementaryGroups=${HOST_GROUP}
EnvironmentFile=/etc/default/${AGENT_SLUG}
Environment="LIFTOFF_RUNNER_EXEC=sudo -n /bin/systemctl start --no-block ${AGENT_SLUG}-run.service"
ExecStart=/usr/bin/node ${APP_DIR}/dist/cli.js watch-trigger --interval-secs 10
Restart=always
RestartSec=5
StandardOutput=journal
StandardError=journal

[Install]
WantedBy=multi-user.target
EOF

cat >"/etc/systemd/system/${AGENT_SLUG}-poll.service" <<EOF
[Unit]
Description=${AGENT_NAME} Frequent Queue Poller
Requires=liftoff-block-metadata.service
Wants=network-online.target
After=liftoff-block-metadata.service network-online.target

[Service]
Type=oneshot
EnvironmentFile=/etc/default/${AGENT_SLUG}
ExecStart=/usr/local/bin/${AGENT_SLUG}-run
TimeoutStartSec=600
StandardOutput=journal
StandardError=journal
EOF

cat >"/etc/systemd/system/${AGENT_SLUG}-poll.timer" <<EOF
[Unit]
Description=Business-Hours Poller Timer for ${AGENT_NAME}

[Timer]
OnCalendar=${POLL_SCHEDULE}
Persistent=false
RandomizedDelaySec=20

[Install]
WantedBy=timers.target
EOF

systemctl daemon-reload

configure_runner_unit() {
  local unit="$1" requested="$2" expected
  if [[ "${requested}" == "true" && "${AGENT_PAUSED:-false}" != "true" ]]; then
    if [[ "$unit" == *.service ]]; then
      systemctl try-restart "$unit"
    fi
    systemctl enable --now "${unit}"
    expected=active
  else
    systemctl disable --now "${unit}"
    expected=inactive
  fi
  if [[ "$(systemctl show -p ActiveState --value "${unit}")" != "${expected}" ]]; then
    echo "Could not confirm ${unit} is ${expected}. Check the service log." >&2
    return 1
  fi
  printf '%s is %s.\n' "${unit}" "${expected}"
}

if [[ ! -f "${APP_DIR}/dist/cli.js" || ! -x "/usr/local/bin/${AGENT_SLUG}-run" ]]; then
  echo "The runner installation is incomplete. Check the image or uploaded project before enabling schedules." >&2
  exit 1
fi
if [[ "${enable_schedule}" == "true" ]]; then
  configure_runner_unit "${AGENT_SLUG}-run.timer" true
fi
configure_runner_unit "${AGENT_SLUG}-trigger-watcher.service" "${ENABLE_WATCHER}"
configure_runner_unit "${AGENT_SLUG}-poll.timer" "${ENABLE_POLLER}"
