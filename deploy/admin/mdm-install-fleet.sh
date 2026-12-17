#!/usr/bin/env bash
# ==============================================================================
# MDM / IT Fleet Installer (Jamf, Kandji, Mosyle, Intune, Ansible)
#
# Pre-installs the self-contained Cloud Agent skills (including the offline
# starter template) across a Mac or Linux machine so teammates open Claude Code
# or OpenAI Codex and immediately have it — without ever touching GitHub!
#
# Installs into:
#   - /etc/codex/skills/               (System-wide OpenAI Codex admin skills)
#   - /Users/*/.claude/skills/         (Claude Code per-user skills on macOS)
#   - /Users/*/.agents/skills/         (Codex & Antigravity per-user skills)
# ==============================================================================
set -euo pipefail

PACKAGE_SPEC="${AGENT_STARTER_NPM_SPEC:-subscription-agent-starter@latest}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
LOCAL_REPO_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"

run_installer_for_home() {
  local target_home="$1"
  local target_user="$2"
  if [[ -f "${LOCAL_REPO_ROOT}/src/cli.ts" ]]; then
    HOME="${target_home}" node --experimental-strip-types "${LOCAL_REPO_ROOT}/src/cli.ts" install-skills
  else
    HOME="${target_home}" npx --yes "${PACKAGE_SPEC}" install-skills
  fi
  if [[ -n "${target_user}" ]] && id -u "${target_user}" >/dev/null 2>&1; then
    chown -R "${target_user}" "${target_home}/.claude" "${target_home}/.agents" "${target_home}/.codex" 2>/dev/null || true
  fi
}

# 1. Install system-wide Codex admin skills (/etc/codex/skills) when running as root
if [[ "$(id -u)" -eq 0 ]]; then
  mkdir -p /etc/codex/skills
  if [[ -f "${LOCAL_REPO_ROOT}/src/cli.ts" ]]; then
    node --experimental-strip-types "${LOCAL_REPO_ROOT}/src/cli.ts" install-skills --system
  else
    npx --yes "${PACKAGE_SPEC}" install-skills --system
  fi

  # Populate existing macOS / Linux user profiles
  for home_dir in /Users/* /home/*; do
    [[ -d "${home_dir}" ]] || continue
    base_user="$(basename "${home_dir}")"
    [[ "${base_user}" == "Shared" || "${base_user}" == "Guest" ]] && continue
    if id -u "${base_user}" >/dev/null 2>&1; then
      run_installer_for_home "${home_dir}" "${base_user}"
    fi
  done
else
  run_installer_for_home "${HOME}" ""
fi

echo "[ok] Cloud Agent skills pre-installed across Claude Code and OpenAI Codex."
