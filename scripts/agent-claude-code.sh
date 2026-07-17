#!/usr/bin/env bash
set -uo pipefail

REPO_ROOT="${AGENT_REPO_ROOT:-$(git rev-parse --show-toplevel 2>/dev/null || pwd)}"
cd "$REPO_ROOT" || exit 2

STAGE="${AGENT_STAGE:-claude-code}"
PROMPT_FILE="${AGENT_PROMPT_FILE:-}"
RESULT_FILE="${AGENT_RESULT_FILE:-}"
TMP_PROMPT=""
START_EPOCH="$(date +%s)"
START_ISO="$(date -u +%Y-%m-%dT%H:%M:%SZ)"

if [ -n "$PROMPT_FILE" ] && [ -f "$PROMPT_FILE" ]; then
  TMP_PROMPT="$PROMPT_FILE"
else
  TMP_PROMPT="$(mktemp)"
  cat > "$TMP_PROMPT"
fi

prompt_chars=$(wc -c < "$TMP_PROMPT" | tr -d ' ')
prompt_tokens=$(( (prompt_chars + 3) / 4 ))
usage_before="null"
if [ -f scripts/codex-usage.js ]; then
  usage_before="$(node scripts/codex-usage.js 0 2>/dev/null || true)"
  [ -n "$usage_before" ] || usage_before="null"
fi
mkdir -p .agent
node - "$START_ISO" "$STAGE" "$TMP_PROMPT" "$prompt_chars" "$prompt_tokens" "$usage_before" <<'NODE' >> .agent/token-usage.jsonl
const [ts, stage, promptFile, promptChars, promptApproxTokens, usageRaw] = process.argv.slice(2);
let codexUsageBefore = null;
try { codexUsageBefore = JSON.parse(usageRaw); } catch {}
process.stdout.write(JSON.stringify({
  ts,
  event: 'start',
  stage,
  executor: 'claude-code',
  promptFile,
  promptApproxTokens: Number(promptApproxTokens),
  promptChars: Number(promptChars),
  codexUsageBefore,
}) + '\n');
NODE

if [ -n "$RESULT_FILE" ]; then
  mkdir -p "$(dirname "$RESULT_FILE")"
  claude -p --dangerously-skip-permissions --input-format text < "$TMP_PROMPT" > "$RESULT_FILE" 2>&1
  exit_code=$?
  cat "$RESULT_FILE"
else
  result_tmp="$(mktemp)"
  claude -p --dangerously-skip-permissions --input-format text < "$TMP_PROMPT" > "$result_tmp" 2>&1
  exit_code=$?
  cat "$result_tmp"
  RESULT_FILE="$result_tmp"
fi

END_ISO="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
END_EPOCH="$(date +%s)"
result_chars=0
if [ -f "$RESULT_FILE" ]; then result_chars=$(wc -c < "$RESULT_FILE" | tr -d ' '); fi
result_tokens=$(( (result_chars + 3) / 4 ))
usage_after="null"
if [ -f scripts/codex-usage.js ]; then
  usage_after="$(node scripts/codex-usage.js 0 2>/dev/null || true)"
  [ -n "$usage_after" ] || usage_after="null"
fi
node - "$END_ISO" "$STAGE" "$TMP_PROMPT" "$RESULT_FILE" "$prompt_chars" "$prompt_tokens" "$result_chars" "$result_tokens" "$((END_EPOCH - START_EPOCH))" "$exit_code" "$usage_after" <<'NODE' >> .agent/token-usage.jsonl
const [ts, stage, promptFile, resultFile, promptChars, promptApproxTokens, resultChars, resultApproxTokens, durationSeconds, exitCode, usageRaw] = process.argv.slice(2);
let codexUsageAfter = null;
try { codexUsageAfter = JSON.parse(usageRaw); } catch {}
process.stdout.write(JSON.stringify({
  ts,
  event: 'end',
  stage,
  executor: 'claude-code',
  promptFile,
  resultFile,
  promptApproxTokens: Number(promptApproxTokens),
  resultApproxTokens: Number(resultApproxTokens),
  totalApproxTokens: Number(promptApproxTokens) + Number(resultApproxTokens),
  promptChars: Number(promptChars),
  resultChars: Number(resultChars),
  durationSeconds: Number(durationSeconds),
  exitCode: Number(exitCode),
  codexUsageAfter,
}) + '\n');
NODE

if [ "${TMP_PROMPT:-}" != "${PROMPT_FILE:-}" ] && [[ "${TMP_PROMPT:-}" == /tmp/* ]]; then rm -f "$TMP_PROMPT"; fi
exit "$exit_code"
