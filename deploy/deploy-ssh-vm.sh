#!/usr/bin/env bash
# ==============================================================================
# Universal Any-Cloud / VPS Deployer (`deploy/deploy-ssh-vm.sh`)
#
# Deploys LiftOff to ANY Ubuntu / Debian Linux server with zero cloud lock-in:
#   - DigitalOcean Droplets
#   - Hetzner Cloud VMs
#   - AWS Lightsail / EC2
#   - Linode / Vultr / OVH
#   - Tailscale / Home Lab Linux servers
#
# Sets up:
#   1. 4 GB swapfile + dedicated non-root `agent` user
#   2. Node.js 24 LTS + `claude`, `codex`, and `gemini` subscription CLIs
#   3. Scheduled `systemd` timer + trigger watcher + optional self-hosted Web UI
#   4. Works with `STORAGE_BACKEND=local` (single box, zero external storage needed!)
#      OR `STORAGE_BACKEND=s3` (Cloudflare R2, DigitalOcean Spaces, AWS S3, Tigris)
#
# Usage:
#   ./deploy/deploy-ssh-vm.sh [user@server-ip] [--config agent.config.env] [--no-ui]
# ==============================================================================
set -euo pipefail

SSH_TARGET=""
CONFIG_FILE="agent.config.env"
FORCE_NO_UI="false"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --config)
      CONFIG_FILE="$2"
      shift 2
      ;;
    --no-ui)
      FORCE_NO_UI="true"
      shift
      ;;
    -*)
      echo "Unknown option: $1" >&2
      exit 1
      ;;
    *)
      SSH_TARGET="$1"
      shift
      ;;
  esac
done

if [[ ! -f "${CONFIG_FILE}" ]]; then
  cp agent.config.env.example "${CONFIG_FILE}"
fi

# shellcheck disable=SC1090
set -a && source "${CONFIG_FILE}" && set +a

SSH_TARGET="${SSH_TARGET:-${DEPLOY_SSH_HOST:-}}"
if [[ -z "${SSH_TARGET}" ]]; then
  echo "Usage: ./deploy/deploy-ssh-vm.sh <user@server-ip> [--config agent.config.env] [--no-ui]" >&2
  exit 1
fi

AGENT_SLUG="${AGENT_SLUG:-my-agent}"
UI_ENABLED="${UI_ENABLED:-true}"
if [[ "${FORCE_NO_UI}" == "true" ]]; then
  UI_ENABLED="false"
fi

# Persist DEPLOY_TARGET (preserving specific VPS provider targets) and DEPLOY_SSH_HOST so connect-subscription.sh works seamlessly
CURRENT_DEPLOY_TARGET="$(printf '%s' "${DEPLOY_TARGET:-}" | tr '[:upper:]' '[:lower:]')"
case "${CURRENT_DEPLOY_TARGET}" in
  aws|lightsail|azure|digitalocean|linode|hetzner)
    ;;
  *)
    if grep -q "^DEPLOY_TARGET=" "${CONFIG_FILE}"; then
      sed -i.bak 's/^DEPLOY_TARGET=.*/DEPLOY_TARGET="ssh"/' "${CONFIG_FILE}" && rm -f "${CONFIG_FILE}.bak"
    else
      printf '\nDEPLOY_TARGET="ssh"\n' >> "${CONFIG_FILE}"
    fi
    ;;
esac
if grep -q "^DEPLOY_SSH_HOST=" "${CONFIG_FILE}"; then
  sed -i.bak "s|^DEPLOY_SSH_HOST=.*|DEPLOY_SSH_HOST=\"${SSH_TARGET}\"|" "${CONFIG_FILE}" && rm -f "${CONFIG_FILE}.bak"
else
  printf 'DEPLOY_SSH_HOST="%s"\n' "${SSH_TARGET}" >> "${CONFIG_FILE}"
fi

# Resolve plain-English AGENT_SCHEDULE if provided
if [[ -n "${AGENT_SCHEDULE:-}" ]] && command -v node >/dev/null 2>&1 && [[ -f "src/cli.ts" ]]; then
  RESOLVED_CAL="$(node --experimental-strip-types src/cli.ts resolve-schedule --schedule "${AGENT_SCHEDULE}" --timezone "${AGENT_TIMEZONE:-America/New_York}" 2>/dev/null || true)"
  if [[ -n "${RESOLVED_CAL}" ]]; then
    if grep -q "^AGENT_SCHEDULE_ONCALENDAR=" "${CONFIG_FILE}"; then
      sed -i.bak "s|^AGENT_SCHEDULE_ONCALENDAR=.*|AGENT_SCHEDULE_ONCALENDAR=\"${RESOLVED_CAL}\"|" "${CONFIG_FILE}" && rm -f "${CONFIG_FILE}.bak"
    else
      printf 'AGENT_SCHEDULE_ONCALENDAR="%s"\n' "${RESOLVED_CAL}" >> "${CONFIG_FILE}"
    fi
  fi
fi

# Default STORAGE_BACKEND to "local" on single-server SSH deploys unless s3/gcs was explicitly configured
EFFECTIVE_STORAGE="${STORAGE_BACKEND:-local}"
if [[ "${EFFECTIVE_STORAGE}" == "gcs" && -z "${GCS_BUCKET:-}" ]]; then
  EFFECTIVE_STORAGE="local"
fi

echo "==> Packaging local project for '${AGENT_SLUG}' -> ${SSH_TARGET}..."
STAGE_TMP_DIR="$(umask 077 && (mktemp -d 2>/dev/null || mktemp -d -t liftoff-ssh))"
chmod 0700 "${STAGE_TMP_DIR}"
STAGE_TAR="${STAGE_TMP_DIR}/bundle.tar.gz"
trap 'rm -rf "${STAGE_TMP_DIR}"' EXIT

tar -czf "${STAGE_TAR}" \
  --exclude=".git" \
  --exclude="node_modules" \
  --exclude=".agent-data" \
  --exclude="dist-test" \
  --exclude="release" \
  --exclude=".env" \
  --exclude=".env.*" \
  --exclude=".secrets.env" \
  --exclude="*.enc" \
  .
chmod 0600 "${STAGE_TAR}"

echo "==> Uploading and bootstrapping ${SSH_TARGET} (DigitalOcean / Hetzner / Lightsail / Linux VPS)..."
scp -q "${STAGE_TAR}" "${SSH_TARGET}:/tmp/${AGENT_SLUG}-bundle.tar.gz"
scp -q "${CONFIG_FILE}" "${SSH_TARGET}:/tmp/${AGENT_SLUG}.config.env"

ssh "${SSH_TARGET}" "sudo bash -s" -- "${AGENT_SLUG}" "${EFFECTIVE_STORAGE}" "${UI_ENABLED}" <<'REMOTE_EOF'
set -euo pipefail
SLUG="$1"
EFF_STORAGE="$2"
ENABLE_UI="$3"
APP_DIR="/opt/${SLUG}"

install -d -m 0755 /etc/agent-starter "${APP_DIR}"
mv "/tmp/${SLUG}.config.env" "/etc/agent-starter/${SLUG}.config.env"
sed -i "s/^STORAGE_BACKEND=.*/STORAGE_BACKEND=\"${EFF_STORAGE}\"/" "/etc/agent-starter/${SLUG}.config.env" || true
cp "/etc/agent-starter/${SLUG}.config.env" /etc/agent-starter/agent.config.env

rm -rf "${APP_DIR}.new" && mkdir -p "${APP_DIR}.new"
tar -xzf "/tmp/${SLUG}-bundle.tar.gz" -C "${APP_DIR}.new"
rm -f "/tmp/${SLUG}-bundle.tar.gz"
rm -rf "${APP_DIR}" && mv "${APP_DIR}.new" "${APP_DIR}"

AGENT_CONFIG_PATH="/etc/agent-starter/${SLUG}.config.env" bash "${APP_DIR}/deploy/setup-runner-vm.sh"

# Build TypeScript dist on the server if dist/cli.js wasn't prebuilt
if [[ ! -f "${APP_DIR}/dist/cli.js" ]]; then
  (cd "${APP_DIR}" && if [ -f package-lock.json ]; then npm ci; else npm install --no-package-lock; fi && npm run build && rm -rf node_modules)
fi
chown -R root:root "${APP_DIR}"
chmod -R a+rX,u+w,go-w "${APP_DIR}"
install -o root -g root -m 0755 "${APP_DIR}/deploy/run-agent-vm.sh" "/usr/local/bin/${SLUG}-run"

# Optional self-hosted UI systemd service on the same VPS (when UI_ENABLED=true)
if [[ "${ENABLE_UI}" == "true" ]]; then
  cat >"/etc/systemd/system/${SLUG}-ui.service" <<UI_EOF
[Unit]
Description=${SLUG} LiftOff Web Dashboard & API
Wants=network-online.target
After=network-online.target

[Service]
Type=simple
User=agent
Group=agent
EnvironmentFile=/etc/default/${SLUG}
ExecStart=/usr/bin/node ${APP_DIR}/dist/cli.js serve
Restart=always
RestartSec=5
StandardOutput=journal
StandardError=journal

[Install]
WantedBy=multi-user.target
UI_EOF
  systemctl daemon-reload
  systemctl enable --now "${SLUG}-ui.service"
fi

systemctl daemon-reload
systemctl enable --now "${SLUG}-run.timer"
if [[ -f "${APP_DIR}/dist/cli.js" ]]; then
  systemctl enable --now "${SLUG}-trigger-watcher.service" || true
fi
REMOTE_EOF

if [[ -f "agent/secrets.vault.enc" ]] && command -v node >/dev/null 2>&1 && [[ -f "src/cli.ts" ]]; then
  echo "==> Sealing AES-256-GCM vault onto ${SSH_TARGET} via systemd-creds (zero .env files)..."
  node --experimental-strip-types src/cli.ts vault sync -c ssh --target "${SSH_TARGET}" >/dev/null
fi

cat <<EOF

================================================================================
Deployed '${AGENT_SLUG}' to ${SSH_TARGET}!

Next steps:
1. Connect your Claude, ChatGPT Codex, or Google Gemini subscription:
   ./deploy/connect-subscription.sh

2. Trigger an immediate test run on your server:
   ssh ${SSH_TARGET} "sudo systemctl start ${AGENT_SLUG}-run.service && sudo journalctl -u ${AGENT_SLUG}-run.service -n 40 --no-pager"
================================================================================
EOF
