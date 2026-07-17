# Voice Hub implementer task — {{feature_id}}

Repo: {{repo}}
Branch: {{branch}}
Feature spec: {{feature_spec}}
Phase: {{phase}}
Executor: {{executor}}
Timestamp: {{timestamp}}

You are the implementation/testing worker. Implement only the feature described in the spec. Read code as needed, write the smallest change set, and add/update tests that prove the acceptance criteria.

Required behavior:
- Follow the feature spec and non-goals.
- Prefer real browser/E2E coverage for UI/audio/canvas/room behavior.
- Do not weaken gates, skip tests, fake tests, or hide failures.
- Do not push, merge, deploy, stop services, delete branches/worktrees, or mutate production.
- Run focused tests first, then `{{quality_gate}}` if time permits.

Return max 120 lines:
1. Root cause / implementation summary.
2. Files changed.
3. Tests run with exact commands and pass/fail.
4. Remaining blockers or manual QA caveats.

Feature spec body:

```md
{{feature_spec_body}}
```
