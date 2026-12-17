#!/usr/bin/env bash
# ==============================================================================
# Installs the self-contained Cloud Agent skills (including the offline starter
# template payload) into:
#   - ~/.claude/skills/   (Claude Code)
#   - ~/.agents/skills/   (OpenAI Codex & Google Antigravity)
#   - ~/.codex/skills/    (Codex legacy compatibility)
# Pass `--system` with sudo to also install into `/etc/codex/skills` for MDM/IT!
# ==============================================================================
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

if [[ -f "${REPO_ROOT}/dist/cli.js" ]]; then
  node "${REPO_ROOT}/dist/cli.js" install-skills "$@"
else
  node --experimental-strip-types "${REPO_ROOT}/src/cli.ts" install-skills "$@"
fi
