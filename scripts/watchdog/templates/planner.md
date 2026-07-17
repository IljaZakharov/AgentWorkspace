# Voice Hub planner task — {{feature_id}}

Repo: {{repo}}
Branch: {{branch}}
Feature spec: {{feature_spec}}
Phase: {{phase}}
Executor: {{executor}}
Timestamp: {{timestamp}}

You are the planning worker. Do not implement code. Read the feature spec and inspect only the repository areas needed to produce a concrete implementation plan.

Output to stdout:
1. Minimal change set: files/components likely touched.
2. Acceptance criteria → tests mapping.
3. Security/auth/state risks and controls.
4. Exact commands the implementer should run, including `{{quality_gate}}` when relevant.
5. Any blockers/open questions.

Rules:
- No push, merge, deploy, branch deletion, or production mutation.
- Keep output concise; do not dump raw logs.
- If frontend/UI work, include browser/E2E evidence required.

Feature spec body:

```md
{{feature_spec_body}}
```
