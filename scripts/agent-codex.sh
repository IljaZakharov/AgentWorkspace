#!/usr/bin/env bash
set -euo pipefail

ROOT="${VOICE_HUB_REPO:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}"
cd "$ROOT"

OUT="${CODEX_OUTPUT_LAST_MESSAGE:-}"
PROMPT_TMP="$(mktemp)"
RUN_TMP="$(mktemp)"
cat > "$PROMPT_TMP"
STAGE="${AGENT_STAGE:-$(basename "${PROMPT_TMP}")}"
START_MS="$(node -e 'console.log(Date.now())')"
node scripts/stage-token-meter.js start --executor codex --stage "$STAGE" --prompt-file "$PROMPT_TMP" >/dev/null 2>&1 || true

ARGS=(--dangerously-bypass-approvals-and-sandbox exec --cd "$ROOT" --color never)
if [[ -n "$OUT" ]]; then
  ARGS+=(--output-last-message "$OUT")
fi

set +e
codex "${ARGS[@]}" "$(cat "$PROMPT_TMP")" 2>&1 | tee "$RUN_TMP"
STATUS=${PIPESTATUS[0]}
set -e
RESULT_FILE="$RUN_TMP"
if [[ -n "$OUT" && -f "$OUT" ]]; then
  RESULT_FILE="$OUT"
fi
node scripts/stage-token-meter.js end --executor codex --stage "$STAGE" --prompt-file "$PROMPT_TMP" --result-file "$RESULT_FILE" --start-ms "$START_MS" --exit-code "$STATUS" >/dev/null 2>&1 || true
rm -f "$PROMPT_TMP" "$RUN_TMP"
exit "$STATUS"
