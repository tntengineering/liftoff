#!/usr/bin/env bash
# Creates an Ubuntu 24.04 Hetzner Cloud VM via HCLOUD_TOKEN REST API and bootstraps LiftOff.
set -euo pipefail

CONFIG_FILE="agent.config.env"
HETZNER_LOCATION_VAL="${HETZNER_LOCATION:-ash}"
HETZNER_TYPE_VAL="${HETZNER_SERVER_TYPE:-cx22}"
FORCE_NO_UI="false"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --config)
      CONFIG_FILE="$2"
      shift 2
      ;;
    --region|--location)
      HETZNER_LOCATION_VAL="$2"
      shift 2
      ;;
    --type|--machine)
      HETZNER_TYPE_VAL="$2"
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

TOKEN="${HCLOUD_TOKEN:-${HETZNER_TOKEN:-}}"
if [[ -z "${TOKEN}" ]] && command -v node >/dev/null 2>&1 && [[ -f "src/security/vault.ts" ]]; then
  TOKEN="$(node --experimental-strip-types -e '
    import { getVaultSecret } from "./src/security/vault.ts";
    const v = getVaultSecret(process.cwd(), "HCLOUD_TOKEN") || getVaultSecret(process.cwd(), "HETZNER_TOKEN");
    if (v) process.stdout.write(v);
  ' 2>/dev/null || true)"
fi
if [[ -z "${TOKEN}" ]]; then
  echo "Error: Set HCLOUD_TOKEN via 'liftoff vault set HCLOUD_TOKEN <token>' or environment." >&2
  exit 1
fi

if [[ ! -f "${CONFIG_FILE}" ]]; then
  cp agent.config.env.example "${CONFIG_FILE}"
fi

# shellcheck disable=SC1090
set -a && source "${CONFIG_FILE}" && set +a

AGENT_SLUG="${AGENT_SLUG:-my-agent}"
SERVER_NAME="liftoff-${AGENT_SLUG}"
SSH_PUB_KEY_FILE=""

for candidate in "${HOME}/.ssh/id_ed25519.pub" "${HOME}/.ssh/id_rsa.pub"; do
  if [[ -f "${candidate}" ]]; then
    SSH_PUB_KEY_FILE="${candidate}"
    break
  fi
done

if [[ -z "${SSH_PUB_KEY_FILE}" ]]; then
  mkdir -p "${HOME}/.ssh"
  ssh-keygen -t ed25519 -N "" -f "${HOME}/.ssh/id_ed25519" -C "${SERVER_NAME}"
  SSH_PUB_KEY_FILE="${HOME}/.ssh/id_ed25519.pub"
fi

SSH_PUB_KEY="$(tr -d '\r\n' < "${SSH_PUB_KEY_FILE}")"

KEYS_JSON="$(curl -fsSL -H "Authorization: Bearer ${TOKEN}" "https://api.hetzner.cloud/v1/ssh_keys")"
KEY_ID="$(node -e '
  const keys = JSON.parse(process.argv[1]).ssh_keys || [];
  const pub = process.argv[2].trim();
  const found = keys.find(k => (k.public_key || "").trim() === pub || k.name === process.argv[3]);
  if (found) process.stdout.write(String(found.id));
' "${KEYS_JSON}" "${SSH_PUB_KEY}" "${SERVER_NAME}-key")"

if [[ -z "${KEY_ID}" ]]; then
  KEY_BODY="$(node -e 'process.stdout.write(JSON.stringify({ name: process.argv[1], public_key: process.argv[2] }))' "${SERVER_NAME}-key" "${SSH_PUB_KEY}")"
  CREATED_KEY="$(curl -fsSL -X POST -H "Authorization: Bearer ${TOKEN}" -H "Content-Type: application/json" -d "${KEY_BODY}" "https://api.hetzner.cloud/v1/ssh_keys")"
  KEY_ID="$(node -e 'process.stdout.write(String(JSON.parse(process.argv[1]).ssh_key.id))' "${CREATED_KEY}")"
fi

SERVERS_JSON="$(curl -fsSL -H "Authorization: Bearer ${TOKEN}" "https://api.hetzner.cloud/v1/servers?name=${SERVER_NAME}")"
PUBLIC_IP="$(node -e '
  const servers = JSON.parse(process.argv[1]).servers || [];
  const s = servers[0];
  if (s && s.public_net && s.public_net.ipv4 && s.public_net.ipv4.ip) {
    process.stdout.write(s.public_net.ipv4.ip);
  }
' "${SERVERS_JSON}")"

if [[ -z "${PUBLIC_IP}" ]]; then
  CREATE_BODY="$(node -e '
    process.stdout.write(JSON.stringify({
      name: process.argv[1],
      server_type: process.argv[2],
      location: process.argv[3],
      image: "ubuntu-24.04",
      ssh_keys: [Number(process.argv[4])],
      start_after_create: true,
      labels: { app: "liftoff" }
    }));
  ' "${SERVER_NAME}" "${HETZNER_TYPE_VAL}" "${HETZNER_LOCATION_VAL}" "${KEY_ID}")"
  echo "==> Creating Hetzner server '${SERVER_NAME}' (${HETZNER_TYPE_VAL} in ${HETZNER_LOCATION_VAL})..."
  CREATED_SRV="$(curl -fsSL -X POST -H "Authorization: Bearer ${TOKEN}" -H "Content-Type: application/json" -d "${CREATE_BODY}" "https://api.hetzner.cloud/v1/servers")"
  PUBLIC_IP="$(node -e 'process.stdout.write(JSON.parse(process.argv[1]).server.public_net.ipv4.ip)' "${CREATED_SRV}")"
  sleep 10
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

upsert_cfg "DEPLOY_TARGET" "hetzner"
upsert_cfg "VPS_PROVIDER" "hetzner"
upsert_cfg "DEPLOY_SSH_HOST" "root@${PUBLIC_IP}"

SSH_ARGS=("root@${PUBLIC_IP}" "--config" "${CONFIG_FILE}")
if [[ "${FORCE_NO_UI}" == "true" ]]; then
  SSH_ARGS+=("--no-ui")
fi

echo "==> Bootstrapping LiftOff onto Hetzner root@${PUBLIC_IP}..."
./deploy/deploy-ssh-vm.sh "${SSH_ARGS[@]}"

echo "Hetzner Cloud VM ready: ${SERVER_NAME} (${PUBLIC_IP})"
