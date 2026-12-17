#!/usr/bin/env bash
# Self-contained offline project scaffolder bundled inside the skill/plugin.
# Works with ZERO GitHub access — copies either ./template/ or the enclosing plugin repo root.
set -euo pipefail

DEST_DIR="${1:-}"
if [[ -z "${DEST_DIR}" ]]; then
  echo "Usage: scaffold.sh <destination-folder>" >&2
  exit 1
fi

if [[ "${DEST_DIR}" == "~/"* ]]; then
  DEST_DIR="${HOME}/${DEST_DIR:2}"
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

if [[ -f "${SCRIPT_DIR}/template/package.json" ]]; then
  SRC_ROOT="${SCRIPT_DIR}/template"
elif [[ -f "${SCRIPT_DIR}/../template/package.json" ]]; then
  SRC_ROOT="$(cd "${SCRIPT_DIR}/../template" && pwd)"
elif [[ -f "${SCRIPT_DIR}/../../package.json" ]]; then
  SRC_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"
elif [[ -f "${SCRIPT_DIR}/../../../package.json" ]]; then
  SRC_ROOT="$(cd "${SCRIPT_DIR}/../../.." && pwd)"
else
  echo "ERROR: Could not locate bundled starter template relative to ${SCRIPT_DIR}" >&2
  exit 1
fi

mkdir -p "${DEST_DIR}"

for f in package.json package-lock.json tsconfig.json tsconfig.build.json Dockerfile docker-compose.yml .dockerignore .gitignore .editorconfig cloudbuild.yaml agent.config.env.example .env.example LICENSE README.md ONBOARDING.md CLAUDE.md AGENTS.md; do
  if [[ -f "${SRC_ROOT}/${f}" ]]; then
    cp "${SRC_ROOT}/${f}" "${DEST_DIR}/${f}"
  fi
done

for d in src dist agent deploy docs .claude .agents .github; do
  if [[ -d "${SRC_ROOT}/${d}" ]]; then
    mkdir -p "${DEST_DIR}/${d}"
    cp -R "${SRC_ROOT}/${d}/." "${DEST_DIR}/${d}/"
  fi
done

chmod +x "${DEST_DIR}"/deploy/*.sh 2>/dev/null || true
[[ -f "${DEST_DIR}/agent.config.env" ]] || cp "${DEST_DIR}/agent.config.env.example" "${DEST_DIR}/agent.config.env"
[[ -f "${DEST_DIR}/.env" ]] || cp "${DEST_DIR}/.env.example" "${DEST_DIR}/.env"

echo "${DEST_DIR}"
