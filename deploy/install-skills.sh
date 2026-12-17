#!/usr/bin/env bash
# ==============================================================================
# Installs the Cloud Agent Launch & Manage skills globally into:
#   - ~/.claude/skills/   (Claude Code)
#   - ~/.codex/skills/    (OpenAI Codex)
# so you can say "Deploy this agent to the cloud" from ANY folder on your laptop!
# ==============================================================================
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

for TARGET_BASE in "${HOME}/.claude/skills" "${HOME}/.codex/skills"; do
  mkdir -p "${TARGET_BASE}/cloud-agent-launch" "${TARGET_BASE}/cloud-agent-manage"
  cp "${REPO_ROOT}/plugins/cloud-agent/skills/launch/SKILL.md" "${TARGET_BASE}/cloud-agent-launch/SKILL.md"
  cp "${REPO_ROOT}/.agents/skills/cloud-manage/SKILL.md" "${TARGET_BASE}/cloud-agent-manage/SKILL.md"
  echo "[ok] Installed cloud-agent skills into ${TARGET_BASE}"
done

cat <<'EOF'

Done! Open Claude Code (`claude`) or OpenAI Codex (`codex`) inside ANY local
project folder on your computer and say:

  "Move my agent in this folder to run autonomously in the cloud."
EOF
