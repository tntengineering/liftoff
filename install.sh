#!/usr/bin/env bash
# ==============================================================================
# LiftOff 1-Command Installer (`install.sh`)
#
# Installs LiftOff across Node.js, Python, Go, or Rust and scaffolds a 24/7
# cloud agent workspace in ~/CloudAgents (plus Claude/Codex/Gemini MCP skills).
#
# Usage:
#   curl -fsSL https://tntengineering.github.io/liftoff/install.sh | bash
#   curl -fsSL https://tntengineering.github.io/liftoff/install.sh | bash -s -- "My Cloud Agent"
# ==============================================================================
set -euo pipefail

AGENT_NAME="${1:-}"
INSTALL_HOME="${LIFTOFF_HOME:-${HOME}/.liftoff/runtime}"
REPO_URL="${LIFTOFF_REPO_URL:-https://github.com/tntengineering/liftoff.git}"
NPM_PKG="${LIFTOFF_NPM_PACKAGE:-@tntgrowth/liftoff@latest}"

mkdir -p "$(dirname "${INSTALL_HOME}")"

INSTALLED_FROM_NPM="no"
if command -v npm >/dev/null 2>&1; then
  TMP_PACK_DIR="$(mktemp -d 2>/dev/null || mktemp -d -t liftoff-pack)"
  if npm pack "${NPM_PKG}" --pack-destination "${TMP_PACK_DIR}" --quiet >/dev/null 2>&1; then
    rm -rf "${INSTALL_HOME}"
    mkdir -p "${INSTALL_HOME}"
    tar -xzf "${TMP_PACK_DIR}"/*.tgz --strip-components=1 -C "${INSTALL_HOME}"
    INSTALLED_FROM_NPM="yes"
  fi
  rm -rf "${TMP_PACK_DIR}"
fi

if [[ "${INSTALLED_FROM_NPM}" != "yes" ]]; then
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
fi

NODE_OK="no"
if command -v node >/dev/null 2>&1; then
  NODE_OK="$(node -e '
    const [maj, min] = process.versions.node.split(".").map(Number);
    process.stdout.write(maj > 22 || (maj === 22 && min >= 13) ? "yes" : "no");
  ' 2>/dev/null || echo "no")"
fi

if [[ "${NODE_OK}" == "yes" ]]; then
  ENTRY="${INSTALL_HOME}/bin/liftoff.mjs"
  if [[ ! -f "${ENTRY}" ]]; then
    ENTRY="${INSTALL_HOME}/src/cli.ts"
  fi
  if [[ -n "${AGENT_NAME}" ]]; then
    exec node --experimental-strip-types "${ENTRY}" bootstrap "${AGENT_NAME}"
  else
    exec node --experimental-strip-types "${ENTRY}" install-skills
  fi
elif command -v python3 >/dev/null 2>&1; then
  PYTHONPATH="${INSTALL_HOME}/python" exec python3 -m liftoff_runtime.cli bootstrap "${AGENT_NAME:-My Cloud Agent}"
elif command -v go >/dev/null 2>&1; then
  mkdir -p "${HOME}/.local/bin"
  (cd "${INSTALL_HOME}" && go build -o "${HOME}/.local/bin/liftoff" ./cmd/liftoff)
  exec "${HOME}/.local/bin/liftoff" bootstrap "${AGENT_NAME:-My Cloud Agent}"
elif command -v cargo >/dev/null 2>&1; then
  (cd "${INSTALL_HOME}" && cargo build --release)
  exec "${INSTALL_HOME}/target/release/liftoff" bootstrap "${AGENT_NAME:-My Cloud Agent}"
else
  echo "Error: Install Node.js >= 22.13, Python >= 3.10, Go >= 1.22, or Rust (cargo) to run LiftOff." >&2
  exit 1
fi
