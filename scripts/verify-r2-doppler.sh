#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

if [[ -z "${DOPPLER_TOKEN:-}" && -f .env.doppler ]]; then
  set -a
  # shellcheck disable=SC1091
  source .env.doppler
  set +a
fi

if [[ -z "${DOPPLER_TOKEN:-}" ]]; then
  echo "DOPPLER_TOKEN is required. Set it in the environment or create .env.doppler (chmod 600)." >&2
  exit 1
fi

exec doppler run -- node scripts/verify-r2-real.js
