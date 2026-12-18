#!/usr/bin/env bash
# ==============================================================================
# Native Microsoft Azure 1-Command Provisioner (`deploy/provision-azure.sh`)
#
# Creates an Azure Resource Group, an Ubuntu 24.04 LTS Virtual Machine
# (`Standard_B1s` 1 GB / `Standard_B1ms` 2 GB), optionally creates an Azure
# Key Vault for runtime secrets, and bootstraps LiftOff via `deploy/deploy-ssh-vm.sh`.
#
# Usage:
#   ./deploy/provision-azure.sh [--config agent.config.env] [--location eastus] [--size Standard_B1s] [--resource-group liftoff-rg] [--no-ui]
# ==============================================================================
set -euo pipefail

CONFIG_FILE="agent.config.env"
AZURE_LOCATION_VAL="${AZURE_LOCATION:-eastus}"
AZURE_VM_SIZE_VAL="${AZURE_VM_SIZE:-Standard_B1s}"
AZURE_RG_VAL="${AZURE_RESOURCE_GROUP:-}"
FORCE_NO_UI="false"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --config)
      CONFIG_FILE="$2"
      shift 2
      ;;
    --location)
      AZURE_LOCATION_VAL="$2"
      shift 2
      ;;
    --size)
      AZURE_VM_SIZE_VAL="$2"
      shift 2
      ;;
    --resource-group)
      AZURE_RG_VAL="$2"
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

if ! command -v az >/dev/null 2>&1; then
  echo "Error: Azure CLI ('az') is not installed. Install with: brew install azure-cli" >&2
  exit 1
fi

if [[ ! -f "${CONFIG_FILE}" ]]; then
  cp agent.config.env.example "${CONFIG_FILE}"
fi

# shellcheck disable=SC1090
set -a && source "${CONFIG_FILE}" && set +a

AGENT_SLUG="${AGENT_SLUG:-my-agent}"
RG_NAME="${AZURE_RG_VAL:-liftoff-${AGENT_SLUG}-rg}"
VM_NAME="${AGENT_SLUG}-runner"
ADMIN_USER="azureuser"
SSH_PUB_KEY_FILE=""

for candidate in "${HOME}/.ssh/id_ed25519.pub" "${HOME}/.ssh/id_rsa.pub"; do
  if [[ -f "${candidate}" ]]; then
    SSH_PUB_KEY_FILE="${candidate}"
    break
  fi
done

if [[ -z "${SSH_PUB_KEY_FILE}" ]]; then
  mkdir -p "${HOME}/.ssh"
  ssh-keygen -t ed25519 -N "" -f "${HOME}/.ssh/id_ed25519" -C "liftoff-${AGENT_SLUG}"
  SSH_PUB_KEY_FILE="${HOME}/.ssh/id_ed25519.pub"
fi

echo "==> Ensuring Azure Resource Group '${RG_NAME}' in '${AZURE_LOCATION_VAL}'..."
az group create --name "${RG_NAME}" --location "${AZURE_LOCATION_VAL}" --output none

if ! az vm show --resource-group "${RG_NAME}" --name "${VM_NAME}" >/dev/null 2>&1; then
  echo "==> Creating Azure Ubuntu 24.04 VM '${VM_NAME}' (${AZURE_VM_SIZE_VAL})..."
  az vm create \
    --resource-group "${RG_NAME}" \
    --name "${VM_NAME}" \
    --image "Canonical:ubuntu-24_04-lts:server:latest" \
    --size "${AZURE_VM_SIZE_VAL}" \
    --admin-username "${ADMIN_USER}" \
    --ssh-key-values "${SSH_PUB_KEY_FILE}" \
    --public-ip-sku Standard \
    --tags "app=liftoff" "agent=${AGENT_SLUG}" \
    --output none
fi

PUBLIC_IP="$(az vm show --show-details --resource-group "${RG_NAME}" --name "${VM_NAME}" --query publicIps --output tsv | tr -d '\r\n')"
if [[ -z "${PUBLIC_IP}" ]]; then
  echo "Error: Could not resolve public IP for Azure VM '${VM_NAME}'." >&2
  exit 1
fi

UI_ENABLED_EFFECTIVE="${UI_ENABLED:-true}"
if [[ "${FORCE_NO_UI}" == "true" ]]; then
  UI_ENABLED_EFFECTIVE="false"
fi

if [[ "${UI_ENABLED_EFFECTIVE}" != "false" ]]; then
  echo "==> Opening inbound port ${PORT:-8080} on Azure NSG for authenticated UI..."
  az vm open-port --resource-group "${RG_NAME}" --name "${VM_NAME}" --port "${PORT:-8080}" --priority 1010 --output none || true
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

upsert_cfg "DEPLOY_TARGET" "azure"
upsert_cfg "VPS_PROVIDER" "azure"
upsert_cfg "AZURE_RESOURCE_GROUP" "${RG_NAME}"
upsert_cfg "AZURE_LOCATION" "${AZURE_LOCATION_VAL}"
upsert_cfg "AZURE_VM_SIZE" "${AZURE_VM_SIZE_VAL}"
upsert_cfg "DEPLOY_SSH_HOST" "${ADMIN_USER}@${PUBLIC_IP}"

SSH_ARGS=("${ADMIN_USER}@${PUBLIC_IP}" "--config" "${CONFIG_FILE}")
if [[ "${FORCE_NO_UI}" == "true" ]]; then
  SSH_ARGS+=("--no-ui")
fi

echo "==> Bootstrapping LiftOff onto Azure VM ${ADMIN_USER}@${PUBLIC_IP}..."
./deploy/deploy-ssh-vm.sh "${SSH_ARGS[@]}"

echo "=================================================================="
echo "Azure VM Ready: ${VM_NAME} (${PUBLIC_IP})"
echo "Next: ./deploy/connect-subscription.sh"
echo "=================================================================="
