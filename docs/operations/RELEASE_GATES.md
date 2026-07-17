# Voice Hub Release Gates

Voice Hub development must optimize for stable deploys over speed.

## Rule

No deploy/restart/user-facing "done" unless the current change has passed every required gate below.

## Canonical one-line commands

Use these two commands for every devbox release:

```bash
npm run gate:release
```

Runs deploy config checks, backend/auth smokes, frontend lint, unit tests, coverage, build, browser e2e, and bundle performance budget.

```bash
npm run deploy:devbox
```

Runs `gate:release`, restarts Voice Hub via `scripts/start-with-doppler.sh`, then verifies `/health`.

If you must restart without rerunning the full gate during debugging only:

```bash
RUN_RELEASE_GATE=0 npm run deploy:devbox
```

Do not use the skip form for a user-facing deploy.


## Codex usage guard

Before any Codex-heavy step (implementation agent, large review, debug loop, or parallel workers), run:

```bash
npm run codex:guard
```

The guard calls Codex/ChatGPT usage (`/backend-api/wham/usage`) via local Codex auth and fails if the primary 5-hour window has less than 30% remaining.

Policy:

- `primary.remainingPercent >= 30` → Codex workers may run.
- `< 30` → do not start new Codex workers; wait for reset or switch to Claude/manual bounded work.
- Never print Codex tokens or auth file contents.

For a readable usage report without changing the threshold:

```bash
npm run codex:usage
```

## Gates for every non-trivial change

1. **Intent / scope**
   - What user-visible problem is being solved?
   - What files/components are expected to change?
   - What is explicitly out of scope?
   - If Codex will be used, `npm run codex:guard` must pass first.

2. **Implementation**
   - Implementation may be done by Codex, Claude Code, or Hermes.
   - Controller role: PM/reviewer/verifier, not silent solo coding for large changes.

3. **Independent review**
   - UI/design changes: Claude Code + frontend-design plugin when available.
   - Backend/auth/API changes: Codex or separate reviewer.
   - Reviewer must check for regressions, security issues, and product logic.

4. **Automated checks**
   - `npm --prefix app run lint`
   - `npm --prefix app run test -- tests/unit/appShell.test.tsx`
   - Any touched focused unit tests.
   - `npm run app:build`

5. **Smoke / e2e**
   - For room/auth/agent changes: run a smoke that creates/opens a room and creates an agent invite.
   - For UI gating: verify disconnected/invalid-room state does not show workspace controls.
   - For uploads/R2: health must show `r2.configured=true` before declaring upload flows healthy.

6. **Deploy/restart**
   - Restart only after review + checks pass.
   - Restart via `scripts/start-with-doppler.sh`, not raw `doppler run`, so `.env.doppler` is loaded.

7. **Post-deploy verification**
   - `/health` returns ok.
   - Served JS/CSS bundle contains expected markers.
   - Manual or browser smoke for the changed user flow.

## Current dev-mode product rule

Until production user/billing work starts, Voice Hub runs as single-human-user dev mode:

- `admin`, `browser`, and `guest` represent the same human user.
- `agent` keys are never promoted to human/admin rights.
- If no valid room is connected, the app shows a compact room chooser, not a fake workspace.
- Add-agent UI must not appear as a working control unless the room can create an agent invite.

## Future epic

Real users, organizations, billing, quotas, and permission boundaries are a separate production-hardening epic. They must not block core workspace/agent functionality while still in dev mode.
