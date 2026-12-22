#!/usr/bin/env bash
set -euo pipefail

archive="${1:?Expected the archive sent to npm}"
tag="${2:?Expected the npm distribution tag}"
deadline=$((SECONDS + 900))
while true; do
  if node scripts/verify-package.mjs --published "$archive" --tag "$tag"; then
    exit 0
  fi
  if (( SECONDS >= deadline )); then
    echo "::error::The public npm package did not pass the release checks within 15 minutes."
    exit 1
  fi
  echo "Waiting for the verified package on npm tag $tag."
  sleep 25
done
