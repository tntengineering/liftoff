#!/usr/bin/env bash
# ==============================================================================
# Browser-Bridge Subscription Authenticator & Account Switcher
# (`deploy/connect-subscription.sh`)
#
# Connects (or switches!) your flat-rate Claude, ChatGPT Codex, or Google Gemini
# subscription on the cloud runner VM using your laptop's normal web browser.
#
# Why zero API fees?
#   This never uses pay-per-token API keys (ANTHROPIC_API_KEY, OPENAI_API_KEY,
#   and GEMINI_API_KEY are actively stripped at runtime). Your cloud runner
#   uses your existing flat-rate subscription login instead.
#
# Usage:
#   ./deploy/connect-subscription.sh [--config agent.config.env] [--cli claude|codex|gemini] [--switch]
# ==============================================================================
set -euo pipefail

CONFIG_FILE="agent.config.env"
OVERRIDE_CLI=""
SWITCH_ACCOUNT="false"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --config)
      CONFIG_FILE="$2"
      shift 2
      ;;
    --cli)
      OVERRIDE_CLI="$2"
      shift 2
      ;;
    --switch)
      SWITCH_ACCOUNT="true"
      shift
      ;;
    *)
      # Backwards-compatible positional config file path
      if [[ -f "$1" ]]; then
        CONFIG_FILE="$1"
        shift
      else
        echo "Unknown argument: $1" >&2
        echo "Usage: ./deploy/connect-subscription.sh [--config agent.config.env] [--cli claude|codex|gemini] [--switch]" >&2
        exit 1
      fi
      ;;
  esac
done

if [[ ! -f "${CONFIG_FILE}" ]]; then
  echo "ERROR: ${CONFIG_FILE} not found. Run 'npm run setup' or '/launch' first." >&2
  exit 1
fi

# shellcheck disable=SC1090
set -a && source "${CONFIG_FILE}" && set +a

AGENT_SLUG="${AGENT_SLUG:-my-agent}"
PREV_CLI="${AGENT_CLI:-claude}"
TARGET_CLI="${OVERRIDE_CLI:-${PREV_CLI}}"
DEPLOY_TARGET="$(printf '%s' "${DEPLOY_TARGET:-gcp}" | tr '[:upper:]' '[:lower:]')"
SSH_HOST="${DEPLOY_SSH_HOST:-}"

case "${DEPLOY_TARGET}" in
  ssh|aws|lightsail|azure|digitalocean|linode|hetzner)
    if [[ -z "${SSH_HOST}" ]]; then
      if [[ "${DEPLOY_TARGET}" == "ssh" ]]; then
        echo "ERROR: DEPLOY_SSH_HOST must be set in ${CONFIG_FILE} when DEPLOY_TARGET=ssh." >&2
      else
        echo "ERROR: DEPLOY_SSH_HOST must be set in ${CONFIG_FILE} when DEPLOY_TARGET=${DEPLOY_TARGET}." >&2
        echo "Or sync subscription secrets via: npx --yes @tntgrowth/liftoff@latest vault set CLAUDE_CODE_OAUTH_TOKEN <token> && npx --yes @tntgrowth/liftoff@latest vault sync -c ${DEPLOY_TARGET}" >&2
      fi
      exit 1
    fi
    echo ""
    echo "=================================================================="
    echo " Subscription-Only Sign-In -> SSH Server (${SSH_HOST}, ${DEPLOY_TARGET})"
    echo "=================================================================="
    if [[ "${TARGET_CLI}" == "claude" ]]; then
      if command -v claude >/dev/null 2>&1; then
        claude setup-token || true
      else
        npx --yes @anthropic-ai/claude-code@latest setup-token || true
      fi
      read -r -s -p "Paste your Claude setup-token here and press Enter: " CLAUDE_OAT
      echo ""
      if [[ -z "${CLAUDE_OAT}" ]]; then
        echo "ERROR: No token entered." >&2
        exit 1
      fi
      ssh "${SSH_HOST}" "sudo install -d -m 0700 /etc/${AGENT_SLUG} && sudo touch /etc/${AGENT_SLUG}/secrets.env && sudo chmod 0600 /etc/${AGENT_SLUG}/secrets.env && sudo sed -i '/^CLAUDE_CODE_OAUTH_TOKEN=/d' /etc/${AGENT_SLUG}/secrets.env"
      printf 'CLAUDE_CODE_OAUTH_TOKEN=%s\n' "${CLAUDE_OAT}" | ssh "${SSH_HOST}" "sudo tee -a /etc/${AGENT_SLUG}/secrets.env >/dev/null"
      echo "Connected! '${AGENT_SLUG}' on ${SSH_HOST} now uses your Claude subscription."
      exit 0
    elif [[ "${TARGET_CLI}" == "codex" ]]; then
      if [[ "${SWITCH_ACCOUNT}" == "true" ]]; then
        ssh "${SSH_HOST}" "sudo -iu agent codex logout || true" >/dev/null 2>&1 || true
      fi
      ssh -t "${SSH_HOST}" "sudo -iu agent codex login --device-auth"
      echo "Connected! '${AGENT_SLUG}' on ${SSH_HOST} now uses your ChatGPT Codex subscription."
      exit 0
    elif [[ "${TARGET_CLI}" == "gemini" ]]; then
      TMP_GEMINI_HOME="$(mktemp -d 2>/dev/null || mktemp -d -t liftoff-gemini)"
      chmod 0700 "${TMP_GEMINI_HOME}"
      trap 'rm -rf "${TMP_GEMINI_HOME}"' EXIT
      mkdir -p "${TMP_GEMINI_HOME}/.gemini"
      printf '{"selectedAuthType":"oauth-personal"}\n' > "${TMP_GEMINI_HOME}/.gemini/settings.json"
      if [[ "${SWITCH_ACCOUNT}" != "true" && -f "${HOME}/.gemini/oauth_creds.json" ]]; then
        cp "${HOME}/.gemini/oauth_creds.json" "${TMP_GEMINI_HOME}/.gemini/oauth_creds.json"
      else
        GEMINI_CLI_HOME="${TMP_GEMINI_HOME}" npx --yes @google/gemini-cli@latest -p "Reply OK" || true
      fi
      ssh "${SSH_HOST}" "sudo install -d -m 0700 -o agent -g agent /home/agent/.gemini"
      scp -q "${TMP_GEMINI_HOME}/.gemini/oauth_creds.json" "${SSH_HOST}:/tmp/gemini_oauth_creds.json"
      ssh "${SSH_HOST}" "sudo mv /tmp/gemini_oauth_creds.json /home/agent/.gemini/oauth_creds.json && sudo chown agent:agent /home/agent/.gemini/oauth_creds.json && sudo chmod 0600 /home/agent/.gemini/oauth_creds.json && printf '{\"selectedAuthType\":\"oauth-personal\"}\n' | sudo -u agent tee /home/agent/.gemini/settings.json >/dev/null"
      echo "Connected! '${AGENT_SLUG}' on ${SSH_HOST} now uses your Google Gemini subscription."
      exit 0
    fi
    echo "AGENT_CLI='${TARGET_CLI}' does not require cloud OAuth setup on ${SSH_HOST}."
    exit 0
    ;;
  cloudflare|cf|fly|fly.io|docker|compose)
    VAULT_CLOUD="${DEPLOY_TARGET}"
    [[ "${VAULT_CLOUD}" == "cf" ]] && VAULT_CLOUD="cloudflare"
    [[ "${VAULT_CLOUD}" == "fly.io" ]] && VAULT_CLOUD="fly"
    [[ "${VAULT_CLOUD}" == "compose" ]] && VAULT_CLOUD="docker"
    echo ""
    echo "=================================================================="
    echo " Subscription Auth Guidance -> ${VAULT_CLOUD}"
    echo "=================================================================="
    if [[ "${TARGET_CLI}" == "claude" ]]; then
      echo "1. Generate your flat-rate Claude subscription OAuth token:"
      echo "   npx --yes @anthropic-ai/claude-code@latest setup-token"
      echo "2. Seal and sync it to ${VAULT_CLOUD} (zero .env files):"
      if [[ "${VAULT_CLOUD}" == "docker" ]]; then
        echo "   liftoff vault set CLAUDE_CODE_OAUTH_TOKEN <paste-token> && docker compose up -d --force-recreate"
      else
        echo "   liftoff vault set CLAUDE_CODE_OAUTH_TOKEN <paste-token> && liftoff vault sync -c ${VAULT_CLOUD}"
      fi
    else
      echo "Store your '${TARGET_CLI}' subscription credential in LiftOff Vault and sync to ${VAULT_CLOUD}:"
      if [[ "${VAULT_CLOUD}" == "docker" ]]; then
        echo "  liftoff vault set <SECRET_KEY> <value> && docker compose up -d --force-recreate"
      else
        echo "  liftoff vault set <SECRET_KEY> <value> && liftoff vault sync -c ${VAULT_CLOUD}"
      fi
    fi
    exit 0
    ;;
esac

PROJECT_ID="${GCP_PROJECT_ID:?GCP_PROJECT_ID must be set in ${CONFIG_FILE}}"
REGION="${GCP_REGION:-us-east1}"
ZONE="${GCP_ZONE:-${REGION}-b}"
VM_NAME="${AGENT_SLUG}-runner"

echo ""
echo "=================================================================="
echo " Subscription-Only Sign-In (Zero Per-Token API Billing)"
echo "=================================================================="
echo "Provider : ${TARGET_CLI}"
echo "Agent    : ${AGENT_SLUG} (GCP project: ${PROJECT_ID})"
echo "Billing  : Uses your flat-rate subscription - API keys are blocked."
echo "=================================================================="

# Ensure secret container exists before uploading
ensure_secret() {
  local sec_name="$1"
  local runner_sa="${AGENT_SLUG}-runner@${PROJECT_ID}.iam.gserviceaccount.com"
  if ! gcloud secrets describe "${sec_name}" --project="${PROJECT_ID}" >/dev/null 2>&1; then
    gcloud secrets create "${sec_name}" --project="${PROJECT_ID}" --replication-policy="automatic" >/dev/null
    gcloud secrets add-iam-policy-binding "${sec_name}" \
      --project="${PROJECT_ID}" \
      --member="serviceAccount:${runner_sa}" \
      --role="roles/secretmanager.secretAccessor" >/dev/null || true
  fi
}

# Sync provider switch to agent.config.env and live cloud VM if changed
sync_provider_to_vm_if_needed() {
  if [[ "${TARGET_CLI}" != "${PREV_CLI}" ]]; then
    if grep -q "^AGENT_CLI=" "${CONFIG_FILE}"; then
      sed -i.bak "s/^AGENT_CLI=.*/AGENT_CLI=\"${TARGET_CLI}\"/" "${CONFIG_FILE}" && rm -f "${CONFIG_FILE}.bak"
    else
      printf '\nAGENT_CLI="%s"\n' "${TARGET_CLI}" >> "${CONFIG_FILE}"
    fi
    echo "==> Updated AGENT_CLI=\"${TARGET_CLI}\" in ${CONFIG_FILE}"

    if gcloud compute instances describe "${VM_NAME}" --project="${PROJECT_ID}" --zone="${ZONE}" >/dev/null 2>&1; then
      echo "==> Applying provider switch (${PREV_CLI} -> ${TARGET_CLI}) on cloud runner ${VM_NAME}..."
      gcloud compute instances add-metadata "${VM_NAME}" \
        --project="${PROJECT_ID}" \
        --zone="${ZONE}" \
        --metadata-from-file="agent-config=${CONFIG_FILE}" >/dev/null
      gcloud compute ssh "${VM_NAME}" \
        --project="${PROJECT_ID}" \
        --zone="${ZONE}" \
        --command="sudo sed -i 's/^AGENT_CLI=.*/AGENT_CLI=${TARGET_CLI}/' /etc/default/${AGENT_SLUG} && sudo systemctl restart ${AGENT_SLUG}-trigger-watcher.service || true" >/dev/null || true
    fi
  fi
}

if [[ "${TARGET_CLI}" == "claude" ]]; then
  echo ""
  if [[ "${SWITCH_ACCOUNT}" == "true" ]]; then
    echo "Switching Claude Account:"
    echo "  In your web browser, make sure you are signed into the NEW Claude"
    echo "  account (e.g. your Team/Work account) before approving."
  fi
  echo "1. Your browser will open to authorize your Claude subscription."
  echo "2. Copy the generated OAuth token and paste it below (input is hidden)."
  echo ""

  if command -v claude >/dev/null 2>&1; then
    claude setup-token || true
  else
    npx --yes @anthropic-ai/claude-code@latest setup-token || true
  fi

  echo ""
  read -r -s -p "Paste your Claude setup-token here and press Enter: " CLAUDE_OAT
  echo ""
  if [[ -z "${CLAUDE_OAT}" ]]; then
    echo "ERROR: No token entered." >&2
    exit 1
  fi

  SEC_NAME="${AGENT_SLUG}-claude-oauth-token"
  ensure_secret "${SEC_NAME}"
  printf '%s' "${CLAUDE_OAT}" | gcloud secrets versions add "${SEC_NAME}" \
    --project="${PROJECT_ID}" \
    --data-file=- >/dev/null

  sync_provider_to_vm_if_needed
  echo "Connected! '${AGENT_SLUG}' now runs on that Claude subscription."
  exit 0
fi

if [[ "${TARGET_CLI}" == "codex" ]]; then
  echo ""
  if [[ "${SWITCH_ACCOUNT}" == "true" ]]; then
    echo "Clearing previous ChatGPT Codex session on ${VM_NAME}..."
    gcloud compute ssh "${VM_NAME}" \
      --project="${PROJECT_ID}" \
      --zone="${ZONE}" \
      --command="sudo -iu agent codex logout || true" >/dev/null 2>&1 || true
    echo "Tip: Open the link below in the browser profile signed into your NEW ChatGPT account."
  fi
  echo "Open the verification link printed below in your browser and enter the 8-letter code:"
  echo ""
  gcloud compute ssh "${VM_NAME}" \
    --project="${PROJECT_ID}" \
    --zone="${ZONE}" \
    -- -t "sudo -iu agent codex login --device-auth"

  # Back up /home/agent/.codex/auth.json into Secret Manager so VM replacements never require re-login!
  CODEX_SEC="${AGENT_SLUG}-codex-auth-json"
  ensure_secret "${CODEX_SEC}"
  if CODEX_AUTH_PAYLOAD="$(gcloud compute ssh "${VM_NAME}" --project="${PROJECT_ID}" --zone="${ZONE}" --command="sudo cat /home/agent/.codex/auth.json 2>/dev/null" 2>/dev/null)" && [[ -n "${CODEX_AUTH_PAYLOAD}" ]]; then
    printf '%s\n' "${CODEX_AUTH_PAYLOAD}" | gcloud secrets versions add "${CODEX_SEC}" \
      --project="${PROJECT_ID}" \
      --data-file=- >/dev/null || true
  fi

  sync_provider_to_vm_if_needed
  echo ""
  echo "Connected! '${AGENT_SLUG}' now runs on that ChatGPT Codex subscription."
  exit 0
fi

if [[ "${TARGET_CLI}" == "gemini" ]]; then
  echo ""
  LOCAL_CREDS="${HOME}/.gemini/oauth_creds.json"
  USE_EXISTING="false"

  if [[ "${SWITCH_ACCOUNT}" != "true" && -f "${LOCAL_CREDS}" ]]; then
    read -r -p "Found an existing Google Gemini login on this computer. Press Enter to use it, or type 's' to sign into a different Google account: " CHOICE
    if [[ -z "${CHOICE}" ]]; then
      USE_EXISTING="true"
    fi
  fi

  SEC_NAME="${AGENT_SLUG}-gemini-oauth-creds"
  ensure_secret "${SEC_NAME}"

  if [[ "${USE_EXISTING}" == "true" ]]; then
    gcloud secrets versions add "${SEC_NAME}" \
      --project="${PROJECT_ID}" \
      --data-file="${LOCAL_CREDS}" >/dev/null
  else
    TMP_GEMINI_HOME="$(mktemp -d)"
    chmod 0700 "${TMP_GEMINI_HOME}"
    trap 'rm -rf "${TMP_GEMINI_HOME}"' EXIT
    mkdir -p "${TMP_GEMINI_HOME}/.gemini"
    printf '{"selectedAuthType":"oauth-personal"}\n' > "${TMP_GEMINI_HOME}/.gemini/settings.json"

    echo "Opening Google Sign-In in your browser (your personal laptop Gemini profile will NOT be overwritten)..."
    echo "Choose whichever Google account holds your Gemini subscription:"
    echo ""
    if command -v gemini >/dev/null 2>&1; then
      GEMINI_CLI_HOME="${TMP_GEMINI_HOME}" gemini -p "Reply OK" || true
    else
      GEMINI_CLI_HOME="${TMP_GEMINI_HOME}" npx --yes @google/gemini-cli@latest -p "Reply OK" || true
    fi

    if [[ ! -f "${TMP_GEMINI_HOME}/.gemini/oauth_creds.json" ]]; then
      echo "ERROR: Google OAuth sign-in did not complete (oauth_creds.json not created)." >&2
      exit 1
    fi

    gcloud secrets versions add "${SEC_NAME}" \
      --project="${PROJECT_ID}" \
      --data-file="${TMP_GEMINI_HOME}/.gemini/oauth_creds.json" >/dev/null
  fi

  sync_provider_to_vm_if_needed
  echo "Connected! '${AGENT_SLUG}' now runs on that Google Gemini subscription (stored encrypted in Secret Manager and loaded only into RAM during runs)."
  exit 0
fi

echo "AGENT_CLI='${TARGET_CLI}' does not require cloud OAuth setup."
