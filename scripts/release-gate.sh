#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

run_step() {
  local name="$1"
  shift
  printf '\n==> %s\n' "$name"
  "$@"
}

run_step "deploy config smoke" npm run check:deploy
run_step "backend/auth/unit smokes" npm run test:all
run_step "agent bridge production tests" bash -lc 'for test_file in tests/backend/test-agent-bridge-dedupe.js tests/backend/test-agent-bridge-setup-check.js tests/backend/test-agent-bridge-unauthorized.js tests/backend/test-agent-bridge-voice-reply.js; do node "$test_file"; done'
run_step "frontend lint" npm run app:lint
run_step "frontend unit tests" npm run app:test
run_step "frontend coverage" npm run app:coverage
run_step "frontend build" npm run app:build
run_step "browser e2e" npm run app:test:e2e
run_step "performance budget" npm run perf:budget

printf '\nRelease gate passed.\n'
