#!/usr/bin/env bash
# ==============================================================================
# Native AWS Lightsail + S3 + SSM 1-Command Provisioner (`deploy/provision-lightsail.sh`)
#
# Creates an Ubuntu 24.04 AWS Lightsail instance (`nano_3_0` $3.50/mo or `micro_3_0` $5/mo),
# optionally creates an encrypted S3 state bucket + SSM SecureString parameters,
# and bootstraps LiftOff via `deploy/deploy-ssh-vm.sh`!
#
# Usage:
#   ./deploy/provision-lightsail.sh [--config agent.config.env] [--region us-east-1] [--bundle micro_3_0] [--with-s3] [--no-ui]
# ==============================================================================
set -euo pipefail

CONFIG_FILE="agent.config.env"
AWS_REGION_VAL="${AWS_REGION:-us-east-1}"
BUNDLE_ID="${LIGHTSAIL_BUNDLE_ID:-micro_3_0}"
WITH_S3="false"
FORCE_NO_UI="false"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --config)
      CONFIG_FILE="$2"
      shift 2
      ;;
    --region)
      AWS_REGION_VAL="$2"
      shift 2
      ;;
    --bundle)
      BUNDLE_ID="$2"
      shift 2
      ;;
    --with-s3)
      WITH_S3="true"
      shift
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

if ! command -v aws >/dev/null 2>&1; then
  echo "Error: AWS CLI ('aws') is not installed. Install with: brew install awscli" >&2
  exit 1
fi

if [[ ! -f "${CONFIG_FILE}" ]]; then
  cp agent.config.env.example "${CONFIG_FILE}"
fi

# shellcheck disable=SC1090
set -a && source "${CONFIG_FILE}" && set +a

AGENT_SLUG="${AGENT_SLUG:-my-agent}"
INSTANCE_NAME="${AGENT_SLUG}-runner"
AZ="${AWS_REGION_VAL}a"
KEY_NAME="liftoff-${AGENT_SLUG}"
SSH_PUB_KEY_FILE=""

for candidate in "${HOME}/.ssh/id_ed25519.pub" "${HOME}/.ssh/id_rsa.pub"; do
  if [[ -f "${candidate}" ]]; then
    SSH_PUB_KEY_FILE="${candidate}"
    break
  fi
done

if [[ -z "${SSH_PUB_KEY_FILE}" ]]; then
  mkdir -p "${HOME}/.ssh"
  ssh-keygen -t ed25519 -N "" -f "${HOME}/.ssh/id_ed25519" -C "${KEY_NAME}"
  SSH_PUB_KEY_FILE="${HOME}/.ssh/id_ed25519.pub"
fi

echo "==> Ensuring SSH key '${KEY_NAME}' is imported in AWS Lightsail (${AWS_REGION_VAL})..."
aws lightsail import-key-pair \
  --region "${AWS_REGION_VAL}" \
  --key-pair-name "${KEY_NAME}" \
  --public-key-base64 "$(base64 < "${SSH_PUB_KEY_FILE}" | tr -d '\n')" >/dev/null 2>&1 || true

if ! aws lightsail get-instance --region "${AWS_REGION_VAL}" --instance-name "${INSTANCE_NAME}" >/dev/null 2>&1; then
  echo "==> Creating AWS Lightsail Ubuntu 24.04 instance '${INSTANCE_NAME}' (${BUNDLE_ID} in ${AZ})..."
  aws lightsail create-instances \
    --region "${AWS_REGION_VAL}" \
    --instance-names "${INSTANCE_NAME}" \
    --availability-zone "${AZ}" \
    --blueprint-id "ubuntu_24_04" \
    --bundle-id "${BUNDLE_ID}" \
    --key-pair-name "${KEY_NAME}" \
    --tags "key=app,value=liftoff" "key=agent,value=${AGENT_SLUG}" >/dev/null
fi

echo "==> Waiting for Lightsail instance '${INSTANCE_NAME}' to reach running state..."
PUBLIC_IP=""
for _ in $(seq 1 40); do
  STATE_JSON="$(aws lightsail get-instance --region "${AWS_REGION_VAL}" --instance-name "${INSTANCE_NAME}" --output json 2>/dev/null || echo '{}')"
  PUBLIC_IP="$(node -e '
    const inst = JSON.parse(process.argv[1]).instance || {};
    if (inst.state && inst.state.name === "running" && inst.publicIpAddress) {
      process.stdout.write(inst.publicIpAddress);
    }
  ' "${STATE_JSON}")"
  if [[ -n "${PUBLIC_IP}" ]]; then
    break
  fi
  sleep 4
done

if [[ -z "${PUBLIC_IP}" ]]; then
  echo "Error: Timed out waiting for Lightsail instance '${INSTANCE_NAME}' public IP." >&2
  exit 1
fi

upsert_cfg() {
  local key="$1"
  local val="$2"
  if grep -q "^${key}=" "${CONFIG_FILE}"; then
    sed -i.bak "s|^${key}=.*|${key}=\"${val}\"|" "${CONFIG_FILE}" && rm -f "${CONFIG_FILE}.bak"
  else
    printf '%s="%s"\n' "${key}" "${val}" >> "${CONFIG_FILE}"
  fi
}

upsert_cfg "HOST_PROVIDER" "lightsail"
upsert_cfg "LIGHTSAIL_BUNDLE" "${BUNDLE_ID}"

if [[ "${WITH_S3}" == "true" ]]; then
  ACCOUNT_ID="$(aws sts get-caller-identity --query Account --output text)"
  BUCKET_NAME="${S3_BUCKET:-${AGENT_SLUG}-state-${ACCOUNT_ID}}"
  echo "==> Ensuring encrypted AWS S3 bucket '${BUCKET_NAME}' exists..."
  CREATE_BUCKET_ARGS=(--bucket "${BUCKET_NAME}" --region "${AWS_REGION_VAL}")
  if [[ "${AWS_REGION_VAL}" != "us-east-1" ]]; then
    CREATE_BUCKET_ARGS+=(--create-bucket-configuration "LocationConstraint=${AWS_REGION_VAL}")
  fi
  if ! BUCKET_CHECK="$(aws s3api head-bucket --bucket "${BUCKET_NAME}" --expected-bucket-owner "${ACCOUNT_ID}" 2>&1)"; then
    if [[ "${BUCKET_CHECK}" != *"(404)"* ]]; then
      echo "Cannot verify bucket ownership. Check S3 permissions before continuing." >&2
      exit 1
    fi
    aws s3api create-bucket "${CREATE_BUCKET_ARGS[@]}" >/dev/null
    if [[ -z "${S3_BUCKET:-}" ]]; then
      aws s3api put-bucket-tagging --bucket "${BUCKET_NAME}" --expected-bucket-owner "${ACCOUNT_ID}" \
        --tagging "TagSet=[{Key=liftoff-agent,Value=${AGENT_SLUG}}]" >/dev/null || \
        echo "Bucket tag unavailable. Verify ownership before manual cleanup." >&2
    fi
  fi
  aws s3api put-public-access-block --bucket "${BUCKET_NAME}" \
    --public-access-block-configuration "BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true" >/dev/null 2>&1 || true
  upsert_cfg "STORAGE_BACKEND" "s3"
  upsert_cfg "S3_BUCKET" "${BUCKET_NAME}"
  upsert_cfg "S3_REGION" "${AWS_REGION_VAL}"
fi

upsert_cfg "HOST_PROVIDER" "aws"
upsert_cfg "AWS_REGION" "${AWS_REGION_VAL}"

if [[ -f "agent/secrets.vault.enc" ]] && command -v node >/dev/null 2>&1 && [[ -f "src/cli.ts" ]]; then
  echo "==> Syncing AES-256-GCM vault secrets to AWS SSM Parameter Store (/liftoff/${AGENT_SLUG}/*) over stdin..."
  AWS_REGION="${AWS_REGION_VAL}" node --experimental-strip-types src/cli.ts vault sync -c aws >/dev/null || true
fi

if [[ -f ".secrets.env" ]]; then
  echo "==> Syncing legacy .secrets.env keys to AWS SSM Parameter Store (/liftoff/${AGENT_SLUG}/*)..."
  while IFS='=' read -r k v; do
    [[ -z "${k}" || "${k}" =~ ^# ]] && continue
    clean_v="${v%\"}"
    clean_v="${clean_v#\"}"
    node -e '
      process.stdout.write(JSON.stringify({
        Name: process.argv[1],
        Value: process.argv[2],
        Type: "SecureString",
        Tier: "Standard",
        Overwrite: true
      }));
    ' "/liftoff/${AGENT_SLUG}/${k}" "${clean_v}" \
      | aws ssm put-parameter --region "${AWS_REGION_VAL}" --cli-input-json file:///dev/stdin >/dev/null 2>&1 || true
  done < .secrets.env
fi

echo "==> Waiting for SSH readiness on ubuntu@${PUBLIC_IP}..."
for _ in $(seq 1 30); do
  if ssh -o StrictHostKeyChecking=accept-new -o ConnectTimeout=5 "ubuntu@${PUBLIC_IP}" "echo ready" >/dev/null 2>&1; then
    break
  fi
  sleep 4
done

SSH_ARGS=("ubuntu@${PUBLIC_IP}" "--config" "${CONFIG_FILE}")
if [[ "${FORCE_NO_UI}" == "true" ]]; then
  SSH_ARGS+=("--no-ui")
fi

exec ./deploy/deploy-ssh-vm.sh "${SSH_ARGS[@]}"
