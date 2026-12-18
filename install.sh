#!/usr/bin/env bash
# ==============================================================================
# LiftOff by TNT Growth — 1-Command Installer (`install.sh`)
#
# Installs LiftOff's Claude Code, OpenAI Codex, and Google Gemini skills locally
# and optionally scaffolds a new autonomous cloud agent workspace in ~/CloudAgents.
#
# Usage:
#   curl -fsSL https://raw.githubusercontent.com/tntengineering/liftoff/main/install.sh | bash
#   curl -fsSL https://raw.githubusercontent.com/tntengineering/liftoff/main/install.sh | bash -s -- "My Cloud Agent"
# ==============================================================================
set -euo pipefail

AGENT_NAME="${1:-}"
INSTALL_HOME="${LIFTOFF_HOME:-${HOME}/.liftoff/runtime}"
REPO_URL="${LIFTOFF_REPO_URL:-https://github.com/tntengineering/liftoff.git}"

if ! command -v node >/dev/null 2>&1; then
  echo "Error: Node.js >= 22.13.0 is required (install via https://nodejs.org or 'brew install node')." >&2
  exit 1
fi

NODE_OK="$(node -e '
  const [maj, min] = process.versions.node.split(".").map(Number);
  process.stdout.write(maj > 22 || (maj === 22 && min >= 13) ? "yes" : "no");
')"
if [[ "${NODE_OK}" != "yes" ]]; then
  echo "Error: LiftOff requires Node.js >= 22.13.0 (built-in node:sqlite). Current: $(node -v)" >&2
  exit 1
fi

mkdir -p "$(dirname "${INSTALL_HOME}")"
if [[ -d "${INSTALL_HOME}/.git" ]]; then
  git -C "${INSTALL_HOME}" pull --ff-only --quiet || true
elif command -v git >/dev/null 2>&1; then
  rm -rf "${INSTALL_HOME}"
  git clone --depth 1 "${REPO_URL}" "${INSTALL_HOME}"
else
  rm -rf "${INSTALL_HOME}"
  mkdir -p "${INSTALL_HOME}"
  curl -fsSL "https://github.com/tntengineering/liftoff/archive/refs/heads/main.tar.gz" | tar -xz --strip-components=1 -C "${INSTALL_HOME}"
fi

if [[ -n "${AGENT_NAME}" ]]; then
  node --experimental-strip-types "${INSTALL_HOME}/src/cli.ts" bootstrap "${AGENT_NAME}"
else
  node --experimental-strip-types "${INSTALL_HOME}/src/cli.ts" install-skills
fi
