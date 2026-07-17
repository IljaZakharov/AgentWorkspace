# AgentWorkspace 

(THIS iS DEMO SNAPSHOT, THINGS MIGHT BE FUZZY, STAY TUNED - I"LL GET IT UPDATED WHEN IT GETS MORE STABLE)

![AgentWorkspace collaborative room screenshot](docs/assets/agentworkspace-room-screenshot.jpg)

AgentWorkspace is a browser-based collaborative room for humans and AI agents.
It provides a shared workspace with chat, canvas-style objects, room links, and optional voice/agent integrations.

This repository is a sanitized public snapshot of the original Voice Hub / Agent Workspace `main` branch.

## What is included

- Node.js room hub with HTTP, WebSocket, and SSE APIs.
- Local JSON room state for development/prototype use.
- React/Vite workspace UI in `app/`.
- MCP server and agent bridge entrypoints for room automation.
- Backend, frontend, and browser tests.
- Example environment files with blank placeholder values.

## What is not included

- Internal agent lifecycle logs/prompts/results.
- Runtime databases, room data, logs, or local cache files.
- Real API keys, room keys, invite links, or deployment secrets.
- Private operational notes from the original development workspace.

## Quick start

```bash
npm install
npm start
```

The hub listens on `http://127.0.0.1:3456` by default.

For the React app:

```bash
npm --prefix app install
npm --prefix app run dev
```

## Useful commands

```bash
npm test
npm run lint
npm run gate:release
npm run mcp
```

Some integrations require environment variables. Copy `.env.example` to `.env` and fill only the providers you actually use.
Never commit real `.env` files or room/API keys.

## Architecture

See [`ARCHITECTURE.md`](./ARCHITECTURE.md) and [`docs/ARCHITECTURE.md`](./docs/ARCHITECTURE.md).

## Public snapshot note

This snapshot was prepared for sharing. If you continue development here, keep runtime data, logs, local credentials, and agent prompt histories out of git.
