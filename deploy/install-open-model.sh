#!/usr/bin/env bash
# Installs Ollama bound strictly to loopback (127.0.0.1:11434) and pulls an open-weight model.
set -euo pipefail

MODEL="${1:-${AGENT_MODEL:-qwen3:0.6b}}"
MODEL="${MODEL#ollama:}"
CONFIG_FILE=""
PRESERVE_CLI="false"

shift || true
while [[ $# -gt 0 ]]; do
  case "$1" in
    --config)
      CONFIG_FILE="$2"
      shift 2
      ;;
    --preserve-cli)
      PRESERVE_CLI="true"
      shift
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 1
      ;;
  esac
done

if [[ -z "${MODEL}" ]]; then
  echo "Usage: ./deploy/install-open-model.sh <model:tag> [--config agent.config.env] [--preserve-cli]" >&2
  exit 1
fi

export OLLAMA_HOST="127.0.0.1:11434"

if ! command -v ollama >/dev/null 2>&1; then
  if [[ "$(uname -s)" == "Linux" ]]; then
    echo "==> Installing Ollama runtime on Linux..."
    curl -fsSL https://ollama.com/install.sh | sh
  else
    echo "Error: Ollama is not installed. On macOS run 'brew install ollama' and retry." >&2
    exit 1
  fi
fi

# Lock systemd unit to loopback so port 11434 is never exposed on public network interfaces.
if [[ "$(uname -s)" == "Linux" ]] && command -v systemctl >/dev/null 2>&1 && [[ "$(id -u)" -eq 0 ]]; then
  install -d -m 0755 /etc/systemd/system/ollama.service.d
  cat >/etc/systemd/system/ollama.service.d/liftoff-loopback.conf <<'EOF'
[Service]
Environment="OLLAMA_HOST=127.0.0.1:11434"
Environment="OLLAMA_ORIGINS=http://127.0.0.1,http://localhost"
EOF
  systemctl daemon-reload
  systemctl enable --now ollama
fi

# Ensure loopback daemon is reachable before pulling weights.
READY="false"
for _ in $(seq 1 20); do
  if curl -fsSL "http://127.0.0.1:11434/api/tags" >/dev/null 2>&1; then
    READY="true"
    break
  fi
  sleep 1
done

if [[ "${READY}" != "true" ]]; then
  nohup env OLLAMA_HOST="127.0.0.1:11434" ollama serve >/tmp/liftoff-ollama.log 2>&1 &
  for _ in $(seq 1 20); do
    if curl -fsSL "http://127.0.0.1:11434/api/tags" >/dev/null 2>&1; then
      READY="true"
      break
    fi
    sleep 1
  done
fi

if [[ "${READY}" != "true" ]]; then
  echo "Error: Ollama daemon failed to start on 127.0.0.1:11434." >&2
  exit 1
fi

echo "==> Pulling open-weight model '${MODEL}' onto loopback Ollama..."
OLLAMA_HOST="127.0.0.1:11434" ollama pull "${MODEL}"

if [[ -n "${CONFIG_FILE}" && -f "${CONFIG_FILE}" ]] && command -v node >/dev/null 2>&1; then
  node -e '
    const fs = require("fs");
    const file = process.argv[1];
    const model = process.argv[2];
    const preserveCli = process.argv[3] === "true";
    let text = fs.readFileSync(file, "utf8");
    const setKey = (k, v) => {
      const line = `${k}="${v}"`;
      const re = new RegExp(`^#?\\s*${k}=.*$`, "m");
      text = re.test(text) ? text.replace(re, line) : `${text.trimEnd()}\n${line}\n`;
    };
    if (!preserveCli) {
      setKey("AGENT_CLI", "ollama");
      setKey("AGENT_MODEL", model);
    }
    setKey("OLLAMA_HOST", "http://127.0.0.1:11434");
    fs.writeFileSync(file, text, "utf8");
  ' "${CONFIG_FILE}" "${MODEL}" "${PRESERVE_CLI}"
fi

echo "==> Ready: open-weight model '${MODEL}' installed on 127.0.0.1:11434 (0 public ports)."
