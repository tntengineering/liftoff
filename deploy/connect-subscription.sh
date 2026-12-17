#!/usr/bin/env bash
# ==============================================================================
# Browser-Bridge Subscription Authenticator (`deploy/connect-subscription.sh`)
#
# Connects the user's flat-rate Claude or ChatGPT Codex subscription to their
# cloud runner VM WITHOUT requiring Linux/SSH expertise:
#
# - Claude (`AGENT_CLI=claude`): Runs `claude setup-token` right on the user's
#   laptop (opens their normal browser!) and pipes the token straight into
#   Google Secret Manager (`${AGENT_SLUG}-claude-oauth-token`). Zero SSH!
# - Codex (`AGENT_CLI=codex`): Starts `codex login --device-auth` on the VM and
#   displays the 1-click browser verification link + 8-letter code.
# ==============================================================================
set -euo pipefail

CONFIG_FILE="${1:-agent.config.env}"
if [[ ! -f "${CONFIG_FILE}" ]]; then
  echo "ERROR: ${CONFIG_FILE} not found. Run 'npm run setup' or '/launch' first." >&2
  exit 1
fi

# shellcheck disable=SC1090
set -a && source "${CONFIG_FILE}" && set +a

AGENT_SLUG="${AGENT_SLUG:-my-agent}"
AGENT_CLI="${AGENT_CLI:-claude}"
PROJECT_ID="${GCP_PROJECT_ID:?GCP_PROJECT_ID must be set in ${CONFIG_FILE}}"
REGION="${GCP_REGION:-us-east1}"
ZONE="${GCP_ZONE:-${REGION}-b}"
VM_NAME="${AGENT_SLUG}-runner"

if [[ "${AGENT_CLI}" == "claude" ]]; then
  echo ""
  echo "=================================================================="
  echo " Connecting Your Claude Subscription (Browser Sign-In)"
  echo "=================================================================="
  echo "1. Your browser will open to authorize Claude Code."
  echo "2. Copy the generated OAuth token when shown and paste it below"
  echo "   (input is hidden so your token never appears in terminal history)."
  echo ""

  if command -v claude >/dev/null 2>&1; then
    claude setup-token || true
  else
    echo "Tip: Run 'npx @anthropic-ai/claude-code setup-token' if you don't have a token yet."
  fi

  echo ""
  read -r -s -p "Paste your Claude setup-token here and press Enter: " CLAUDE_OAT
  echo ""
  if [[ -z "${CLAUDE_OAT}" ]]; then
    echo "ERROR: No token entered." >&2
    exit 1
  fi

  printf '%s' "${CLAUDE_OAT}" | gcloud secrets versions add "${AGENT_SLUG}-claude-oauth-token" \
    --project="${PROJECT_ID}" \
    --data-file=- >/dev/null

  echo "Connected! Your cloud runner (${VM_NAME}) now uses your Claude subscription."
  exit 0
fi

if [[ "${AGENT_CLI}" == "codex" ]]; then
  echo ""
  echo "=================================================================="
  echo " Connecting Your ChatGPT Codex Subscription (1-Click Device Link)"
  echo "=================================================================="
  echo "Open the URL printed below in your browser and enter the code shown:"
  echo ""
  gcloud compute ssh "${VM_NAME}" \
    --project="${PROJECT_ID}" \
    --zone="${ZONE}" \
    -- -t "sudo -iu agent codex login --device-auth"
  echo ""
  echo "Connected! Your cloud runner (${VM_NAME}) now uses your Codex subscription."
  exit 0
fi

echo "AGENT_CLI='${AGENT_CLI}' does not require cloud OAuth setup."
