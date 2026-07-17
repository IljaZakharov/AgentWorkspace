#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

if [[ -z "${DOPPLER_TOKEN:-}" && -f .env.doppler ]]; then
  # .env.doppler is intentionally gitignored and should be chmod 600.
  set -a
  # shellcheck disable=SC1091
  source .env.doppler
  set +a
fi

if [[ -z "${DOPPLER_TOKEN:-}" ]]; then
  echo "DOPPLER_TOKEN is required. Set it in the environment or create .env.doppler (chmod 600)." >&2
  exit 1
fi

if ! command -v doppler >/dev/null 2>&1; then
  echo "doppler CLI is required on this host." >&2
  exit 1
fi

exec doppler run -- npm start
