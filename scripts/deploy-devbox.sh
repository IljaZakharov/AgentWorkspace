#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

BASE_URL="${VOICE_HUB_BASE_URL:-}"
LOG_DIR="$ROOT/logs"
LOG_FILE="$LOG_DIR/hub.log"
PID_FILE="$ROOT/.hub.pid"
RUN_GATE="${RUN_RELEASE_GATE:-1}"

if [[ "$RUN_GATE" != "0" ]]; then
  npm run gate:release
fi

mkdir -p "$LOG_DIR"

# Stop the known local devbox hub process tree. Keep pattern specific: Voice Hub's doppler/npm/node chain only.
PIDS="$(pgrep -f 'doppler run -- npm start|npm start|node -r ./env\.js hub\.js' || true)"
if [[ -n "$PIDS" ]]; then
  echo "Stopping existing Voice Hub processes: $PIDS"
  # shellcheck disable=SC2086
  kill -TERM $PIDS 2>/dev/null || true
  for _ in {1..30}; do
    sleep 0.2
    if ! pgrep -f 'doppler run -- npm start|npm start|node -r ./env\.js hub\.js' >/dev/null 2>&1; then
      break
    fi
  done
  if pgrep -f 'doppler run -- npm start|npm start|node -r ./env\.js hub\.js' >/dev/null 2>&1; then
    echo "Existing hub did not stop after TERM; sending KILL to remaining known hub processes" >&2
    pkill -KILL -f 'doppler run -- npm start|npm start|node -r ./env\.js hub\.js' || true
  fi
fi

: > "$LOG_FILE"
nohup bash scripts/start-with-doppler.sh >> "$LOG_FILE" 2>&1 &
START_PID=$!
echo "$START_PID" > "$PID_FILE"
echo "Started Voice Hub via scripts/start-with-doppler.sh pid=$START_PID log=$LOG_FILE"

if [[ -z "$BASE_URL" ]]; then
  for _ in {1..60}; do
    if grep -Eq 'http://0\.0\.0\.0:[0-9]+' "$LOG_FILE"; then
      PORT_FROM_LOG="$(grep -Eo 'http://0\.0\.0\.0:[0-9]+' "$LOG_FILE" | tail -1 | sed 's#.*:##')"
      BASE_URL="http://127.0.0.1:${PORT_FROM_LOG}"
      break
    fi
    sleep 0.5
  done
fi

if [[ -z "$BASE_URL" ]]; then
  BASE_URL="http://127.0.0.1:${PORT:-3000}"
fi
export VOICE_HUB_BASE_URL="$BASE_URL"

node - <<'NODE'
const baseUrl = process.env.VOICE_HUB_BASE_URL;
const deadline = Date.now() + 30000;
let lastError;
(async () => {
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/health`);
      const data = await res.json();
      if (res.ok && data.ok) {
        console.log(JSON.stringify({ ok: true, baseUrl, health: data }, null, 2));
        return;
      }
      lastError = new Error(`health ${res.status}: ${JSON.stringify(data)}`);
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  console.error(`Voice Hub failed health check at ${baseUrl}/health`);
  if (lastError) console.error(lastError.stack || lastError.message || String(lastError));
  process.exit(1);
})();
NODE

echo "Deployment completed."
