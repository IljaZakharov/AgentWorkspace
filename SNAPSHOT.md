# AgentWorkspace public snapshot

This repository is a sanitized snapshot of the Agent Workspace / Voice Hub `main` branch.

Sanitization applied before publishing:

- internal `.agent/` lifecycle prompts/results removed;
- runtime data/log/cache directories removed;
- local setup scripts and machine-specific files removed;
- example environment files normalized so secret-looking placeholders are blank.

Do not commit real `.env` files, room keys, API keys, runtime databases, logs, or local agent prompt history.
