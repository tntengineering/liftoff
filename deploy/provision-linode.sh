#!/usr/bin/env bash
# ==============================================================================
# Native Linode (Akamai Cloud) 1-Command Provisioner (`deploy/provision-linode.sh`)
#
# Creates an Ubuntu 24.04 Linode instance (`g6-nanode-1` $5/mo 1 GB RAM by default)
# via `LINODE_CLI_TOKEN` REST API v4 (zero extra CLI required) and bootstraps
# LiftOff via `deploy/deploy-ssh-vm.sh`.
#
# Usage:
#   LINODE_CLI_TOKEN=... ./deploy/provision-linode.sh [--config agent.config.env] [--region us-east] [--type g6-nanode-1] [--no-ui]
# ==============================================================================
set -euo pipefail

CONFIG_FILE="agent.config.env"
LINODE_REGION_VAL="${LINODE_REGION:-us-east}"
LINODE_TYPE_VAL="${LINODE_TYPE:-g6-nanode-1}"
FORCE_NO_UI="false"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --config)
      CONFIG_FILE="$2"
      shift 2
      ;;
    --region)
      LINODE_REGION_VAL="$2"
      shift 2
      ;;
    --type)
      LINODE_TYPE_VAL="$2"
      shift 2
      ;;
    --no-ui)
      FORCE_NO_UI="true"
      shift
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 1
      ;;
  esac
done

TOKEN="${LINODE_CLI_TOKEN:-${LINODE_TOKEN:-}}"
if [[ -z "${TOKEN}" ]] && command -v node >/dev/null 2>&1 && [[ -f "src/security/vault.ts" ]]; then
  TOKEN="$(node --experimental-strip-types -e '
    import { getVaultSecret } from "./src/security/vault.ts";
    const v = getVaultSecret(process.cwd(), "LINODE_CLI_TOKEN") || getVaultSecret(process.cwd(), "LINODE_TOKEN");
    if (v) process.stdout.write(v);
  ' 2>/dev/null || true)"
fi
if [[ -z "${TOKEN}" ]]; then
  echo "Error: Set LINODE_CLI_TOKEN via 'liftoff vault set LINODE_CLI_TOKEN <token>' or environment." >&2
  exit 1
fi

if [[ ! -f "${CONFIG_FILE}" ]]; then
  cp agent.config.env.example "${CONFIG_FILE}"
fi

# shellcheck disable=SC1090
set -a && source "${CONFIG_FILE}" && set +a

AGENT_SLUG="${AGENT_SLUG:-my-agent}"
LABEL="liftoff-${AGENT_SLUG}"
SSH_PUB_KEY_FILE=""

for candidate in "${HOME}/.ssh/id_ed25519.pub" "${HOME}/.ssh/id_rsa.pub"; do
  if [[ -f "${candidate}" ]]; then
    SSH_PUB_KEY_FILE="${candidate}"
    break
  fi
done

if [[ -z "${SSH_PUB_KEY_FILE}" ]]; then
  mkdir -p "${HOME}/.ssh"
  ssh-keygen -t ed25519 -N "" -f "${HOME}/.ssh/id_ed25519" -C "${LABEL}"
  SSH_PUB_KEY_FILE="${HOME}/.ssh/id_ed25519.pub"
fi

SSH_PUB_KEY="$(tr -d '\r\n' < "${SSH_PUB_KEY_FILE}")"

echo "==> Checking existing Linode '${LABEL}' in '${LINODE_REGION_VAL}'..."
LIST_JSON="$(curl -fsSL -H "Authorization: Bearer ${TOKEN}" "https://api.linode.com/v4/linode/instances")"
EXISTING_ID="$(node -e '
  const data = JSON.parse(process.argv[1]).data || [];
  const found = data.find(i => i.label === process.argv[2]);
  if (found) process.stdout.write(String(found.id));
' "${LIST_JSON}" "${LABEL}")"

if [[ -z "${EXISTING_ID}" ]]; then
  ROOT_PASS="$(node -e 'process.stdout.write(require("crypto").randomBytes(24).toString("base64url") + "A1!")')"
  CREATE_BODY="$(node -e '
    process.stdout.write(JSON.stringify({
      label: process.argv[1],
      region: process.argv[2],
      type: process.argv[3],
      image: "linode/ubuntu24.04",
      root_pass: process.argv[4],
      authorized_keys: [process.argv[5]],
      booted: true,
      tags: ["liftoff"]
    }));
  ' "${LABEL}" "${LINODE_REGION_VAL}" "${LINODE_TYPE_VAL}" "${ROOT_PASS}" "${SSH_PUB_KEY}")"

  echo "==> Creating Linode '${LABEL}' (${LINODE_TYPE_VAL} in ${LINODE_REGION_VAL})..."
  CREATED_JSON="$(curl -fsSL -X POST \
    -H "Authorization: Bearer ${TOKEN}" \
    -H "Content-Type: application/json" \
    -d "${CREATE_BODY}" \
    "https://api.linode.com/v4/linode/instances")"
  EXISTING_ID="$(node -e 'process.stdout.write(String(JSON.parse(process.argv[1]).id))' "${CREATED_JSON}")"
fi

echo "==> Waiting for Linode '${LABEL}' (ID ${EXISTING_ID}) to reach running state..."
PUBLIC_IP=""
for _ in $(seq 1 45); do
  INST_JSON="$(curl -fsSL -H "Authorization: Bearer ${TOKEN}" "https://api.linode.com/v4/linode/instances/${EXISTING_ID}")"
  PUBLIC_IP="$(node -e '
    const inst = JSON.parse(process.argv[1]);
    if (inst.status === "running" && Array.isArray(inst.ipv4) && inst.ipv4[0]) {
      process.stdout.write(inst.ipv4[0]);
    }
  ' "${INST_JSON}")"
  if [[ -n "${PUBLIC_IP}" ]]; then
    break
  fi
  sleep 4
done

if [[ -z "${PUBLIC_IP}" ]]; then
  echo "Error: Timed out waiting for Linode '${LABEL}' public IPv4." >&2
  exit 1
fi

upsert_cfg() {
  local key="$1"
  local val="$2"
  node -e '
    const fs = require("fs");
    const file = process.argv[1];
    const key = process.argv[2];
    const val = process.argv[3];
    let text = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
    const line = `${key}="${val}"`;
    const re = new RegExp(`^#?\\s*${key}=.*$`, "m");
    text = re.test(text) ? text.replace(re, line) : `${text.trimEnd()}\n${line}\n`;
    fs.writeFileSync(file, text, "utf8");
  ' "${CONFIG_FILE}" "${key}" "${val}"
}

upsert_cfg "DEPLOY_TARGET" "linode"
upsert_cfg "VPS_PROVIDER" "linode"
upsert_cfg "DEPLOY_SSH_HOST" "root@${PUBLIC_IP}"

SSH_ARGS=("root@${PUBLIC_IP}" "--config" "${CONFIG_FILE}")
if [[ "${FORCE_NO_UI}" == "true" ]]; then
  SSH_ARGS+=("--no-ui")
fi

echo "==> Bootstrapping LiftOff onto Linode root@${PUBLIC_IP}..."
./deploy/deploy-ssh-vm.sh "${SSH_ARGS[@]}"

echo "=================================================================="
echo "Linode Ready: ${LABEL} (${PUBLIC_IP})"
echo "Next: ./deploy/connect-subscription.sh"
echo "=================================================================="
