#!/usr/bin/env bash
# ==============================================================================
# Modular VM Capability Installer (Harnesses x Open-Weight Brains x Toolpacks)
#
# Idempotently installs ONLY the requested agent harnesses, loopback open-weight
# Ollama models, and workstation CLI toolpacks onto any Linux runner VM
# (GCP, AWS, Azure, Hetzner, DigitalOcean, Linode, or custom SSH).
#
# Usage:
#   ./deploy/install-vm-capabilities.sh [--harnesses claude,opencode]
#     [--open-model qwen2.5-coder:7b] [--preserve-cli]
#     [--toolpacks github,python,devtools] [--allow-paid]
# ==============================================================================
set -euo pipefail

export DEBIAN_FRONTEND=noninteractive

HARNESSES_RAW="${AGENT_CLI:-claude},${AGENT_FALLBACK_CLIS:-}"
OPEN_MODEL_RAW="${AGENT_OPEN_MODEL:-}"
TOOLPACKS_RAW="${AGENT_VM_TOOLPACKS:-}"
PRESERVE_CLI="false"
ALLOW_PAID="false"

if [[ "${AGENT_CLI:-}" == "ollama" && -z "${OPEN_MODEL_RAW}" ]]; then
  OPEN_MODEL_RAW="${AGENT_MODEL:-qwen3:0.6b}"
elif [[ ",${AGENT_FALLBACK_CLIS:-}," == *",ollama,"* && -z "${OPEN_MODEL_RAW}" ]]; then
  OPEN_MODEL_RAW="qwen3:0.6b"
  PRESERVE_CLI="true"
fi

if [[ -n "${OPEN_MODEL_RAW}" && "${AGENT_CLI:-ollama}" != "ollama" ]]; then
  PRESERVE_CLI="true"
fi

if [[ "${AGENT_BILLING_FAILSAFE:-}" == "allow-paid" ]]; then
  ALLOW_PAID="true"
fi

while [[ $# -gt 0 ]]; do
  case "$1" in
    --harnesses|--cli)
      HARNESSES_RAW="$2"
      shift 2
      ;;
    --open-model|--model)
      OPEN_MODEL_RAW="$2"
      shift 2
      ;;
    --toolpacks|--tools)
      TOOLPACKS_RAW="$2"
      shift 2
      ;;
    --preserve-cli)
      PRESERVE_CLI="true"
      shift
      ;;
    --allow-paid)
      ALLOW_PAID="true"
      shift
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 1
      ;;
  esac
done

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APT_UPDATED="false"

ensure_apt_updated() {
  if [[ "${APT_UPDATED}" != "true" ]] && command -v apt-get >/dev/null 2>&1; then
    apt-get update -qq
    APT_UPDATED="true"
  fi
}

ensure_uv_installed() {
  if command -v uv >/dev/null 2>&1 || [[ -x /usr/local/bin/uv ]]; then
    return 0
  fi
  echo "==> Installing Astral uv Python/tool runner..."
  UV_UNMANAGED_INSTALL="/usr/local/bin" curl -fsSL https://astral.sh/uv/install.sh | sh
}

install_harness_cli() {
  local raw="$1"
  local h="${raw%%:*}"
  h="$(printf '%s' "${h}" | tr '[:upper:]' '[:lower:]' | xargs)"
  [[ -z "${h}" ]] && return 0

  case "${h}" in
    claude)
      if ! command -v claude >/dev/null 2>&1; then
        npm install -g @anthropic-ai/claude-code@latest
      fi
      ;;
    codex)
      if ! command -v codex >/dev/null 2>&1; then
        npm install -g @openai/codex@latest
      fi
      ;;
    gemini)
      if ! command -v gemini >/dev/null 2>&1; then
        npm install -g @google/gemini-cli@latest
      fi
      ;;
    opencode)
      if ! command -v opencode >/dev/null 2>&1; then
        npm install -g opencode-ai@latest
      fi
      ;;
    qwen)
      if ! command -v qwen >/dev/null 2>&1; then
        npm install -g @qwen-code/qwen-code@latest
      fi
      ;;
    pi)
      if ! command -v pi >/dev/null 2>&1; then
        npm install -g @mariozechner/pi-coding-agent@latest
      fi
      ;;
    copilot)
      if ! command -v copilot >/dev/null 2>&1; then
        npm install -g @github/copilot@latest
      fi
      ;;
    hermes)
      if ! command -v hermes >/dev/null 2>&1 && [[ ! -x /home/agent/.local/bin/hermes ]]; then
        ensure_apt_updated
        apt-get install -y --no-install-recommends python3 python3-venv || true
        ensure_uv_installed
        if id -u agent >/dev/null 2>&1; then
          sudo -u agent env HOME="/home/agent" PATH="/usr/local/bin:/usr/bin:/bin" \
            /usr/local/bin/uv tool install hermes-agent || true
        else
          /usr/local/bin/uv tool install hermes-agent || true
        fi
      fi
      ;;
    *)
      # Built-in adapters (ollama, openai-compat, glm, kimi, grok, muse, ergo, agy, mock) require no extra npm global
      ;;
  esac
}

install_gh_cli() {
  if command -v gh >/dev/null 2>&1; then
    return 0
  fi
  ensure_apt_updated
  if apt-cache show gh >/dev/null 2>&1; then
    apt-get install -y --no-install-recommends gh
    return 0
  fi
  install -d -m 0755 /etc/apt/keyrings
  curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg \
    | tee /etc/apt/keyrings/githubcli-archive-keyring.gpg >/dev/null
  chmod go+r /etc/apt/keyrings/githubcli-archive-keyring.gpg
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" \
    > /etc/apt/sources.list.d/github-cli.list
  apt-get update -qq
  apt-get install -y --no-install-recommends gh
}

install_toolpack() {
  local raw="$1"
  local pack
  pack="$(printf '%s' "${raw}" | tr '[:upper:]' '[:lower:]' | xargs)"
  [[ -z "${pack}" || "${pack}" == "none" || "${pack}" == "off" ]] && return 0

  case "${pack}" in
    github|gh|git-pr|github-cli|pr-review)
      echo "==> Installing VM toolpack: github (gh, ripgrep, diffutils, patch)..."
      install_gh_cli
      ensure_apt_updated
      apt-get install -y --no-install-recommends ripgrep diffutils patch
      ;;
    gitlab|glab|gitlab-cli|mr-review)
      echo "==> Installing VM toolpack: gitlab (glab, ripgrep, diffutils, patch)..."
      ensure_apt_updated
      apt-get install -y --no-install-recommends ripgrep diffutils patch
      if ! command -v glab >/dev/null 2>&1; then
        apt-get install -y --no-install-recommends glab || true
      fi
      ;;
    devtools|rg|ripgrep|fd|code-tools|search)
      echo "==> Installing VM toolpack: devtools (ripgrep, fd-find, diffutils, patch, tree)..."
      ensure_apt_updated
      apt-get install -y --no-install-recommends ripgrep fd-find diffutils patch tree
      if command -v fdfind >/dev/null 2>&1 && ! command -v fd >/dev/null 2>&1; then
        ln -sf "$(command -v fdfind)" /usr/local/bin/fd
      fi
      ;;
    python|py|uv|pipx|python3|data)
      echo "==> Installing VM toolpack: python (python3, python3-venv, uv)..."
      ensure_apt_updated
      apt-get install -y --no-install-recommends python3 python3-venv python3-pip
      ensure_uv_installed
      ;;
    database|db|sql|psql|mysql|sqlite|sqlite3)
      echo "==> Installing VM toolpack: database (postgresql-client, default-mysql-client, sqlite3)..."
      ensure_apt_updated
      apt-get install -y --no-install-recommends postgresql-client default-mysql-client sqlite3
      ;;
    kubernetes|k8s|kubectl|cluster)
      echo "==> Installing VM toolpack: kubernetes (kubectl)..."
      if ! command -v kubectl >/dev/null 2>&1; then
        local arch
        arch="$(dpkg --print-architecture 2>/dev/null || echo amd64)"
        local kver
        kver="$(curl -fsSL https://dl.k8s.io/release/stable.txt)"
        curl -fsSL "https://dl.k8s.io/release/${kver}/bin/linux/${arch}/kubectl" -o /usr/local/bin/kubectl
        chmod 0755 /usr/local/bin/kubectl
      fi
      ;;
    browser|computer-use|playwright|chromium|xvfb)
      echo "==> Installing VM toolpack: browser (headless Xvfb + Chromium sandbox)..."
      if [[ -f "${SCRIPT_DIR}/install-computer-use.sh" ]]; then
        local cu_args=()
        if [[ "${ALLOW_PAID}" == "true" ]]; then
          cu_args+=("--allow-paid")
        fi
        bash "${SCRIPT_DIR}/install-computer-use.sh" ${cu_args[@]+"${cu_args[@]}"}
      fi
      ;;
    *)
      echo "[warn] Skipping unrecognized VM toolpack '${pack}'." >&2
      ;;
  esac
}

# 1. Core subscription failover harnesses + any explicitly configured harness(es)
if command -v npm >/dev/null 2>&1; then
  for base_cli in claude codex gemini; do
    install_harness_cli "${base_cli}"
  done
  IFS=', ' read -r -a REQ_HARNESSES <<< "${HARNESSES_RAW}"
  for req_h in "${REQ_HARNESSES[@]}"; do
    install_harness_cli "${req_h}"
  done
fi

# 2. Self-hosted open-weight Ollama brain on loopback (127.0.0.1:11434)
if [[ -n "${OPEN_MODEL_RAW}" ]]; then
  CLEAN_MODEL="${OPEN_MODEL_RAW#ollama:}"
  CLEAN_MODEL="${CLEAN_MODEL#ollama/}"
  if [[ -f "${SCRIPT_DIR}/install-open-model.sh" ]]; then
    OPEN_ARGS=("${CLEAN_MODEL}")
    if [[ "${PRESERVE_CLI}" == "true" ]]; then
      OPEN_ARGS+=("--preserve-cli")
    fi
    bash "${SCRIPT_DIR}/install-open-model.sh" "${OPEN_ARGS[@]}"
  fi
fi

# 3. Modular workstation CLI toolpacks
if [[ -n "${TOOLPACKS_RAW}" ]]; then
  IFS=', ' read -r -a REQ_PACKS <<< "${TOOLPACKS_RAW}"
  for req_pack in "${REQ_PACKS[@]}"; do
    install_toolpack "${req_pack}"
  done
fi

echo "==> VM capabilities ready (harnesses='${HARNESSES_RAW}', open_model='${OPEN_MODEL_RAW:-none}', toolpacks='${TOOLPACKS_RAW:-none}')."
