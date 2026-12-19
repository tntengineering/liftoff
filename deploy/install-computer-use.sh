#!/usr/bin/env bash
# Idempotent Linux installer for LiftOff Computer-Use Sandbox (Xvfb + Chromium + Playwright)
# and optional local open-weight vision planner (qwen2.5vl:3b on loopback Ollama).
set -euo pipefail

CONFIG_FILE=""
WITH_VISION_MODEL="false"
VISION_MODEL="qwen2.5vl:3b"
ALLOW_PAID="false"
DRY_RUN="false"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --config)
      CONFIG_FILE="$2"
      shift 2
      ;;
    --with-vision-model)
      WITH_VISION_MODEL="true"
      shift
      ;;
    --vision-model)
      VISION_MODEL="${2#ollama:}"
      WITH_VISION_MODEL="true"
      shift 2
      ;;
    --allow-paid|--force-ram)
      ALLOW_PAID="true"
      shift
      ;;
    --dry-run)
      DRY_RUN="true"
      shift
      ;;
    *)
      echo "Unknown option: $1" >&2
      echo "Usage: ./deploy/install-computer-use.sh [--config agent.config.env] [--with-vision-model] [--vision-model qwen2.5vl:3b] [--allow-paid|--force-ram] [--dry-run]" >&2
      exit 1
      ;;
  esac
done

if [[ "${VISION_MODEL}" == "qwen2.5-vl:3b" ]]; then
  VISION_MODEL="qwen2.5vl:3b"
fi

# Inspect host physical RAM + swap from /proc/meminfo on Linux (or sysctl fallback on macOS).
MEM_TOTAL_MB=4096
SWAP_TOTAL_MB=0
if [[ -r /proc/meminfo ]]; then
  MEM_KB="$(awk '/^MemTotal:/ {print $2}' /proc/meminfo || echo 0)"
  SWAP_KB="$(awk '/^SwapTotal:/ {print $2}' /proc/meminfo || echo 0)"
  MEM_TOTAL_MB=$(( ${MEM_KB:-0} / 1024 ))
  SWAP_TOTAL_MB=$(( ${SWAP_KB:-0} / 1024 ))
elif command -v sysctl >/dev/null 2>&1; then
  HW_BYTES="$(sysctl -n hw.memsize 2>/dev/null || echo 4294967296)"
  MEM_TOTAL_MB=$(( ${HW_BYTES} / 1048576 ))
fi

EFFECTIVE_MEM_PLUS_SWAP_MB=$(( MEM_TOTAL_MB + SWAP_TOTAL_MB ))
REQUIRED_TOTAL_MB=2048
if [[ "${WITH_VISION_MODEL}" == "true" ]]; then
  REQUIRED_TOTAL_MB=4096
fi

if [[ "${ALLOW_PAID}" != "true" ]]; then
  if [[ "${EFFECTIVE_MEM_PLUS_SWAP_MB}" -lt "${REQUIRED_TOTAL_MB}" ]]; then
    echo "[VM RAM Failsafe] Computer-Use sandbox requires >= ${REQUIRED_TOTAL_MB} MB RAM+swap (detected ${MEM_TOTAL_MB} MB RAM + ${SWAP_TOTAL_MB} MB swap = ${EFFECTIVE_MEM_PLUS_SWAP_MB} MB)." >&2
    echo "  - Resize the VM or configure a swapfile, or pass --allow-paid / --force-ram to override." >&2
    exit 4
  fi
  if [[ "${WITH_VISION_MODEL}" == "true" && "${MEM_TOTAL_MB}" -lt 3500 ]]; then
    echo "[VM RAM Failsafe] Local vision model '${VISION_MODEL}' plus headless Chromium requires >= 4096 MB physical VM RAM (detected ${MEM_TOTAL_MB} MB physical RAM)." >&2
    echo "  - Use Claude or Gemini Computer Use (--vision claude | --vision gemini) on smaller VMs, resize to a 4 GB+ VM, or pass --allow-paid / --force-ram." >&2
    exit 4
  fi
fi

if [[ "${DRY_RUN}" == "true" ]]; then
  echo "==> [dry-run] Verified host memory (${MEM_TOTAL_MB} MB RAM + ${SWAP_TOTAL_MB} MB swap >= ${REQUIRED_TOTAL_MB} MB)."
  echo "==> [dry-run] Would install xvfb, chromium, fonts-liberation, libnss3, libgbm1, and playwright."
  if [[ "${WITH_VISION_MODEL}" == "true" ]]; then
    echo "==> [dry-run] Would pull '${VISION_MODEL}' via install-open-model.sh --preserve-cli."
  fi
  exit 0
fi

if [[ "$(uname -s)" == "Linux" ]]; then
  export DEBIAN_FRONTEND=noninteractive
  if command -v apt-get >/dev/null 2>&1; then
    if ! command -v xvfb-run >/dev/null 2>&1 || { ! command -v chromium >/dev/null 2>&1 && ! command -v chromium-browser >/dev/null 2>&1; }; then
      echo "==> Installing Xvfb, headless Chromium, and sandbox display libraries..."
      apt-get update
      apt-get install -y --no-install-recommends \
        ca-certificates \
        fonts-liberation \
        libatk-bridge2.0-0 \
        libdrm2 \
        libgbm1 \
        libgtk-3-0 \
        libnss3 \
        libx11-xcb1 \
        libxkbcommon0 \
        xvfb
      apt-get install -y --no-install-recommends chromium || apt-get install -y --no-install-recommends chromium-browser
    fi
  fi
fi

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

if command -v npm >/dev/null 2>&1; then
  if ! node -e 'require.resolve("playwright", { paths: [process.argv[1]] })' "${REPO_ROOT}" >/dev/null 2>&1; then
    echo "==> Installing Playwright runtime driver (reusing system Chromium)..."
    PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm install --prefix "${REPO_ROOT}" --no-save --no-package-lock playwright
  fi
fi

if [[ "${WITH_VISION_MODEL}" == "true" ]]; then
  OPEN_MODEL_INSTALLER="${SCRIPT_DIR}/install-open-model.sh"
  if [[ -f "${OPEN_MODEL_INSTALLER}" ]]; then
    if [[ -n "${CONFIG_FILE}" ]]; then
      bash "${OPEN_MODEL_INSTALLER}" "${VISION_MODEL}" --config "${CONFIG_FILE}" --preserve-cli
    else
      bash "${OPEN_MODEL_INSTALLER}" "${VISION_MODEL}" --preserve-cli
    fi
  fi
fi

if [[ -n "${CONFIG_FILE}" && -f "${CONFIG_FILE}" ]] && command -v node >/dev/null 2>&1; then
  node -e '
    const fs = require("fs");
    const file = process.argv[1];
    const withVision = process.argv[2] === "true";
    const visionModel = process.argv[3];
    let text = fs.readFileSync(file, "utf8");
    const setKey = (k, v) => {
      const line = `${k}="${v}"`;
      const re = new RegExp(`^#?\\s*${k}=.*$`, "m");
      text = re.test(text) ? text.replace(re, line) : `${text.trimEnd()}\n${line}\n`;
    };
    setKey("COMPUTER_USE_ENABLED", "true");
    if (withVision && visionModel) {
      setKey("COMPUTER_USE_VISION", visionModel === "qwen2.5vl:3b" ? "qwen2.5-vl:3b" : visionModel);
    }
    fs.writeFileSync(file, text, "utf8");
  ' "${CONFIG_FILE}" "${WITH_VISION_MODEL}" "${VISION_MODEL}"
fi

echo "==> Ready: Computer-Use Xvfb + Chromium + Playwright sandbox configured."
