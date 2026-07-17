# Voice Hub watchdog FSM

Script-only finite-state watchdog for cheap autonomous development orchestration.

## Commands

```bash
npm run watchdog:fsm:dry   # inspect current action without writes/dispatch
npm run watchdog:fsm       # perform exactly one FSM action
```

The script uses `.agent/state.md`, `.agent/features.md`, `.agent/run.lock`, stable templates under `scripts/watchdog/templates/`, and existing executor wrappers:

- `scripts/agent-claude-code.sh`
- `scripts/agent-codex.sh`
- `scripts/codex-usage.js`

## One-action rule

Each run performs at most one action:

- idle silently when phase is paused/accepted/ready or worker is alive;
- collect a dead lock;
- run verification for `phase=verification`;
- dispatch one worker for `planning`, `implementation`, or `review`.

It never does collect → verify → review → dispatch in a single tick.

## Executor policy

- Planning: frontend/UI prefers Claude Code, otherwise Codex.
- Implementation/tests: Codex first, Claude Code fallback.
- Review: prefer the opposite executor from the latest implementation stage; fallback to the other.
- Codex dispatch is blocked when `scripts/codex-usage.js` reports remaining primary budget below the threshold (default 30%).

## Cron usage

For high-frequency monitoring, run this as a script-only/no-agent cron. If stdout is empty, nothing is delivered. Keep a separate rare/manual manager audit for expensive reasoning.
