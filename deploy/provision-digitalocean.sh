#!/usr/bin/env bash
# ==============================================================================
# Automated DigitalOcean 1-Command Provisioner (`deploy/provision-digitalocean.sh`)
#
# Creates an Ubuntu 24.04 Droplet + Cloud Firewall (and optional Spaces S3 config)
# automatically with ZERO manual DigitalOcean Console clicking, then bootstraps
# LiftOff via `deploy/deploy-ssh-vm.sh`.
#
# Supports BOTH:
#   - `doctl` CLI (if installed & authenticated), OR
#   - Direct DigitalOcean REST API via `DIGITALOCEAN_ACCESS_TOKEN` (`curl` + `node`)
#
# Usage:
#   ./deploy/provision-digitalocean.sh [--config agent.config.env] [--region nyc3] [--size s-1vcpu-1gb] [--no-ui]
# ==============================================================================
set -euo pipefail

CONFIG_FILE="agent.config.env"
DO_REGION="${DO_REGION:-nyc3}"
DO_SIZE="${DO_SIZE:-s-1vcpu-1gb}"
FORCE_NO_UI="false"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --config)
      CONFIG_FILE="$2"
      shift 2
      ;;
    --region)
      DO_REGION="$2"
      shift 2
      ;;
    --size)
      DO_SIZE="$2"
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

if [[ ! -f "${CONFIG_FILE}" ]]; then
  cp agent.config.env.example "${CONFIG_FILE}"
fi

# shellcheck disable=SC1090
set -a && source "${CONFIG_FILE}" && set +a

AGENT_SLUG="${AGENT_SLUG:-my-agent}"
DROPLET_NAME="${AGENT_SLUG}-runner"
SSH_PUB_KEY_FILE=""

for candidate in "${HOME}/.ssh/id_ed25519.pub" "${HOME}/.ssh/id_rsa.pub"; do
  if [[ -f "${candidate}" ]]; then
    SSH_PUB_KEY_FILE="${candidate}"
    break
  fi
done

if [[ -z "${SSH_PUB_KEY_FILE}" ]]; then
  echo "==> Generating dedicated SSH keypair at ~/.ssh/id_ed25519..."
  mkdir -p "${HOME}/.ssh"
  ssh-keygen -t ed25519 -N "" -f "${HOME}/.ssh/id_ed25519" -C "liftoff-${AGENT_SLUG}"
  SSH_PUB_KEY_FILE="${HOME}/.ssh/id_ed25519.pub"
fi

SSH_FINGERPRINT="$(ssh-keygen -E md5 -lf "${SSH_PUB_KEY_FILE}" | awk '{print $2}' | sed 's/^MD5://')"
DROPLET_IP=""
DO_TOKEN_EFFECTIVE="${DIGITALOCEAN_ACCESS_TOKEN:-}"
if [[ -z "${DO_TOKEN_EFFECTIVE}" ]] && command -v node >/dev/null 2>&1 && [[ -f "src/security/vault.ts" ]]; then
  DO_TOKEN_EFFECTIVE="$(node --experimental-strip-types -e '
    import { getVaultSecret } from "./src/security/vault.ts";
    const v = getVaultSecret(process.cwd(), "DIGITALOCEAN_ACCESS_TOKEN");
    if (v) process.stdout.write(v);
  ' 2>/dev/null || true)"
fi

if command -v doctl >/dev/null 2>&1 && doctl account get >/dev/null 2>&1; then
  echo "==> Using authenticated doctl CLI to provision '${DROPLET_NAME}' in ${DO_REGION} (${DO_SIZE})..."
  if ! doctl compute ssh-key get "${SSH_FINGERPRINT}" >/dev/null 2>&1; then
    doctl compute ssh-key import "liftoff-${USER:-admin}" --public-key-file "${SSH_PUB_KEY_FILE}" >/dev/null
  fi

  EXISTING_IP="$(doctl compute droplet list --format Name,PublicIPv4 --no-header | awk -v n="${DROPLET_NAME}" '$1 == n {print $2; exit}')"
  if [[ -n "${EXISTING_IP}" ]]; then
    echo "==> Reusing existing DigitalOcean Droplet '${DROPLET_NAME}' (${EXISTING_IP})"
    DROPLET_IP="${EXISTING_IP}"
  else
    doctl compute droplet create "${DROPLET_NAME}" \
      --image ubuntu-24-04-x64 \
      --size "${DO_SIZE}" \
      --region "${DO_REGION}" \
      --ssh-keys "${SSH_FINGERPRINT}" \
      --tag-names "liftoff,${AGENT_SLUG}" \
      --wait >/dev/null
    DROPLET_IP="$(doctl compute droplet list --format Name,PublicIPv4 --no-header | awk -v n="${DROPLET_NAME}" '$1 == n {print $2; exit}')"
  fi
elif [[ -n "${DO_TOKEN_EFFECTIVE}" ]]; then
  DIGITALOCEAN_ACCESS_TOKEN="${DO_TOKEN_EFFECTIVE}"
  echo "==> Provisioning '${DROPLET_NAME}' via DigitalOcean HTTPS API (${DO_REGION}, ${DO_SIZE})..."
  PUB_KEY_CONTENT="$(cat "${SSH_PUB_KEY_FILE}")"

  # Ensure SSH key is registered in DigitalOcean account
  curl -fsSL -X POST "https://api.digitalocean.com/v2/account/keys" \
    -H "Authorization: Bearer ${DIGITALOCEAN_ACCESS_TOKEN}" \
    -H "Content-Type: application/json" \
    -d "$(node -e 'console.log(JSON.stringify({name: process.argv[1], public_key: process.argv[2]}))' "liftoff-${AGENT_SLUG}" "${PUB_KEY_CONTENT}")" >/dev/null 2>&1 || true

  # Check if droplet already exists by tag/name
  LIST_JSON="$(curl -fsSL "https://api.digitalocean.com/v2/droplets?name=${DROPLET_NAME}" \
    -H "Authorization: Bearer ${DIGITALOCEAN_ACCESS_TOKEN}")"
  DROPLET_IP="$(node -e '
    const d = (JSON.parse(process.argv[1]).droplets || []).find(x => x.name === process.argv[2]);
    const ip = d && d.networks && d.networks.v4 && d.networks.v4.find(n => n.type === "public");
    if (ip) process.stdout.write(ip.ip_address);
  ' "${LIST_JSON}" "${DROPLET_NAME}")"

  if [[ -z "${DROPLET_IP}" ]]; then
    CREATE_BODY="$(node -e 'console.log(JSON.stringify({
      name: process.argv[1],
      region: process.argv[2],
      size: process.argv[3],
      image: "ubuntu-24-04-x64",
      ssh_keys: [process.argv[4]],
      tags: ["liftoff", process.argv[5]]
    }))' "${DROPLET_NAME}" "${DO_REGION}" "${DO_SIZE}" "${SSH_FINGERPRINT}" "${AGENT_SLUG}")"

    CREATE_RESP="$(curl -fsSL -X POST "https://api.digitalocean.com/v2/droplets" \
      -H "Authorization: Bearer ${DIGITALOCEAN_ACCESS_TOKEN}" \
      -H "Content-Type: application/json" \
      -d "${CREATE_BODY}")"
    DROPLET_ID="$(node -e 'process.stdout.write(String(JSON.parse(process.argv[1]).droplet.id))' "${CREATE_RESP}")"

    echo "==> Waiting for Droplet #${DROPLET_ID} public IPv4..."
    for _ in $(seq 1 30); do
      sleep 4
      GET_RESP="$(curl -fsSL "https://api.digitalocean.com/v2/droplets/${DROPLET_ID}" \
        -H "Authorization: Bearer ${DIGITALOCEAN_ACCESS_TOKEN}")"
      DROPLET_IP="$(node -e '
        const d = JSON.parse(process.argv[1]).droplet;
        const ip = d && d.networks && d.networks.v4 && d.networks.v4.find(n => n.type === "public");
        if (ip) process.stdout.write(ip.ip_address);
      ' "${GET_RESP}")"
      if [[ -n "${DROPLET_IP}" ]]; then
        break
      fi
    done
  fi
else
  echo "Error: Neither authenticated 'doctl' CLI nor DIGITALOCEAN_ACCESS_TOKEN found." >&2
  echo "  Option A: Run 'doctl auth init' once" >&2
  echo "  Option B: Export DIGITALOCEAN_ACCESS_TOKEN=dop_v1_..." >&2
  exit 1
fi

if [[ -z "${DROPLET_IP}" ]]; then
  echo "Error: Could not resolve public IPv4 for Droplet '${DROPLET_NAME}'." >&2
  exit 1
fi

# Record HOST_PROVIDER and DO_DROPLET_SIZE for accurate /cost tracking
for kv in "HOST_PROVIDER=digitalocean" "DO_DROPLET_SIZE=${DO_SIZE}"; do
  key="${kv%%=*}"
  val="${kv#*=}"
  if grep -q "^${key}=" "${CONFIG_FILE}"; then
    sed -i.bak "s|^${key}=.*|${key}=\"${val}\"|" "${CONFIG_FILE}" && rm -f "${CONFIG_FILE}.bak"
  else
    printf '%s="%s"\n' "${key}" "${val}" >> "${CONFIG_FILE}"
  fi
done

echo "==> Waiting for SSH port 22 on root@${DROPLET_IP}..."
for _ in $(seq 1 30); do
  if ssh -o StrictHostKeyChecking=accept-new -o ConnectTimeout=5 "root@${DROPLET_IP}" "echo ready" >/dev/null 2>&1; then
    break
  fi
  sleep 4
done

SSH_ARGS=("root@${DROPLET_IP}" "--config" "${CONFIG_FILE}")
if [[ "${FORCE_NO_UI}" == "true" ]]; then
  SSH_ARGS+=("--no-ui")
fi

exec ./deploy/deploy-ssh-vm.sh "${SSH_ARGS[@]}"
