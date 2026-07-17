# Voice Hub Architecture

Canonical architecture entrypoint for the Hermes `development-lifecycle` bootstrap.

The original architecture document remains at root `ARCHITECTURE.md`; this file is the docs-path expected by the lifecycle and links the current diagrams/sections/gaps in one place.

## System overview diagram

```mermaid
flowchart LR
  Browser[Browser workspace / Voice UI] --> Hub[Node hub.js]
  Hub --> LocalDb[local-db.js / JSON room state]
  Hub --> R2[Cloudflare R2 / MinIO blobs]
  Hub --> SSE[SSE stream + /changes polling]
  SSE --> Bridge[Agent bridge sidecar]
  Bridge --> Executors[Hermes / Codex / Claude Code / custom HTTP]
  Executors --> Hub
  MCP[MCP server] --> Hub
```

## Component diagram

```mermaid
flowchart TB
  subgraph Frontend[React/Vite app]
    AppShell
    ChatDock
    Canvas
    Cards
    AvatarWidget
    SettingsPanel
  end
  subgraph Backend[Node runtime]
    HubJS[hub.js]
    LocalDB[local-db.js]
    AgentBridge[public/agent-bridge.js]
    MCPServer[mcp-server.js]
  end
  AppShell --> HubClient[hubClient.ts]
  HubClient --> HubJS
  HubJS --> LocalDB
  HubJS --> R2[(R2/MinIO object storage)]
  AgentBridge --> HubJS
  MCPServer --> HubJS
```

## Main use-case flows

```mermaid
sequenceDiagram
  participant U as User Browser
  participant H as hub.js
  participant DB as local-db.js
  participant B as Agent Bridge
  participant A as AI Executor

  U->>H: create/join room
  H->>DB: store room/events/keys
  U->>H: send chat / workspace change
  H-->>U: WebSocket/SSE wake
  B->>H: /changes poll or SSE
  B->>A: dispatch relevant event
  A-->>B: response
  B->>H: response/stream/voice reply
  H-->>U: live room update
```

## Data flow

- Browser owns user interaction and renders chat/workspace/avatar/voice controls.
- `hub.js` owns HTTP APIs, room auth checks, event creation, WebSocket/SSE delivery, and static serving.
- `local-db.js` stores prototype room state, keys, participants, events, and workspace objects.
- R2/MinIO stores file/blob payloads through signed URLs; `hub.js` should not proxy file bytes for normal uploads.
- Agent bridges consume `/changes`/SSE and post responses back to the room.

## External services

- Doppler: runtime secrets for staging/development host.
- Cloudflare R2: blob storage for files/images/PDFs/voice clips.
- MinIO: local S3-compatible substitute.
- OpenAI/Wispr/Kokoro/MiniMax paths may be used by voice/STT/TTS features depending on env.
- Codex CLI / Claude Code / Hermes: agent executors or adapters.

## Persistence/state

- Prototype room state: local JSON DB (`local-db.js`).
- Blob state: R2/MinIO metadata + signed URLs.
- Lifecycle state: `.agent/state.md`, `.agent/features.md`, `.agent/transition-log.md`, `.agent/prompts/`.
- Local JSON state is not multi-replica safe; `check-deploy-config.js` and release gates guard that limitation.

## Security/privacy boundaries

- Room keys authorize browser/guest/agent/admin capabilities; agent keys must not be promoted to human/admin rights.
- Invite URLs, room keys, Doppler tokens, R2 keys, `.env`, local DB dumps, and logs are sensitive.
- Agent bridge must stop on unauthorized room keys rather than reconnecting forever.
- Server-side link previews block private-network targets unless explicitly enabled for trusted local development.
- Secrets come from Doppler or local untracked env files, never committed docs.

## Deployment/runtime topology

```mermaid
flowchart LR
  Development host[single Node.js process] --> Doppler[Doppler secrets]
  Development host --> R2[Cloudflare R2]
  Development host --> Health[/health]
  Railway[Future Railway staging/prod] --> Doppler
  Railway --> R2
```

Current development host command path:

- Full release gate: `npm run gate:release`
- Development host deploy/restart: `npm run deploy:development host`
- Doppler start: `npm run start:doppler`
- Health check: `/health`

## Legacy detailed notes

The root `ARCHITECTURE.md` remains the detailed historical/current architecture note. Keep both files aligned until the root file is either moved here or replaced by this canonical docs version.

---

# Agent Workspace Architecture

This is the current working architecture for the room-first product.

## Principles

- The room chat is the only conversation.
- Workspace objects are durable shared context, not message threads.
- Agents should be invited with a generated link and scoped key.
- Agents should be able to monitor the room without SSH or repository access.
- SSE is a wake signal, not the only reliability mechanism.
- `/changes` is the durable source of truth for room activity.
- Local DB is the prototype event/state index.
- Cloudflare R2 is the target durable object/blob storage for user content.
- The fresh UI is the product surface and should stay visually unchanged while features are activated behind it.
- File bytes must never be buffered through `hub.js`; the server only brokers auth, metadata, and short-lived R2 access.
- Deployment should stay stateless so Railway can scale replicas horizontally later.
- LLM replies should stream partial text to the room as soon as tokens arrive; do not wait for the full response before updating clients.
- Voice input and output should be chunked: STT should process streaming audio chunks and TTS should speak text chunks as they arrive.

## UI Integration Rule

The redesigned React/Vite frontend in `app/` is the canonical product interface. The legacy `public/index.html` screen is no longer the surface to extend; keep it only as a temporary fallback until the new app fully takes over production serving. Backend work should give life to the visible controls and states in `app/` one by one without redesigning, restyling, or replacing that surface.

Implementation should prefer:

- preserving current layout, labels, spacing, visual hierarchy, and interaction affordances;
- wiring existing UI affordances to real backend capabilities;
- adding hidden or minimal backend state needed by those affordances;
- changing UI only when a backend capability cannot be exposed through the current surface.

This keeps the product feeling stable while storage, voice, agent connectivity, and object persistence become real underneath.

Development runs as two stateless processes:

- `npm start` starts `hub.js` on `PORT` (currently `3456`);
- `npm run app:dev` starts the canonical UI on `http://127.0.0.1:5173` and proxies `/api` and `/ws` to the hub.

Production/static serving should build the app with `npm run app:build`. When `app/dist/index.html` exists, `hub.js` serves `app/dist` first and falls back to `public/` only for legacy helper pages such as `agent-connect.html` and bridge scripts. This prevents the old UI from becoming the default room surface again.

The first live wiring slice is in place:

- the new UI resolves `?room=&key=` from the URL, otherwise reuses session storage, otherwise creates a room through `POST /api/rooms`;
- it opens a room WebSocket at `/ws/:roomId?key=...`;
- `room_snapshot`, text/response events, streaming response deltas, and workspace object create/update/delete events are mapped into the new shell;
- sending chat uses `POST /api/rooms/:roomId/messages`;
- adding a card creates a durable workspace object through `POST /api/rooms/:roomId/objects`;
- direct file bytes still do not enter the app/backend object payloads; file-like cards are metadata shells until R2 direct-upload UI is wired.

## Deployment Scaling

Railway is the target deployment platform for later horizontal replica scaling. `hub.js` should remain a stateless web/API process so increasing replicas is operationally simple.

To stay replica-safe:

- do not rely on local disk for durable room state, files, generated audio, or uploads;
- do not require sticky sessions for browser traffic;
- move durable blobs to R2 through presigned URLs;
- move shared room state out of local JSON before enabling multiple replicas;
- treat in-process WebSocket/SSE maps as per-replica live transport only, not durable coordination;
- use `RAILWAY_REPLICA_ID` only for logging/diagnostics, not identity or storage partitioning.

`/health` exposes deployment diagnostics for this contract: `replicaId`, `roomStateBackend`, `sharedRoomStateReady`, `multiReplicaReady`, R2 configuration status, and live in-memory transport counts. `multiReplicaReady` must remain `false` unless a non-local room state backend is actually wired and `SHARED_ROOM_STATE_READY=1`.

Before increasing Railway replicas, run `npm run check:deploy` with the target environment. The check must fail if more than one replica is requested while room state is still `local-json`.

Before Railway multi-replica deployment, replace `local-db.js` with a shared state backend or event store so all replicas see the same rooms, keys, events, participants, and workspace objects. Until then, local JSON is single-replica prototype storage only.

## Main Components

```text
React/Vite UI (app/)
  -> hub.js HTTP API
  -> hub.js WebSocket live room events

hub.js
  -> local-db.js JSON state
  -> Cloudflare R2 user object storage
  -> SSE /api/rooms/:roomId/stream
  -> polling /api/rooms/:roomId/changes
  -> object content endpoints

mcp-server.js
  -> room HTTP API
  -> MCP tools for agents

public/agent-bridge.js
  -> room SSE stream
  -> room /changes polling fallback
  -> adapter queue
  -> Hermes/OpenClaw/Codex/Claude/HTTP adapters
```

## Room Data Model

Room state is currently stored in `local-db.js` as JSON:

- rooms;
- room keys;
- participants;
- workspace objects;
- room events.

Events include chat and workspace activity. Objects include durable artifacts such as notes, markdown, links, and images.

Message-type workspace objects are explicitly rejected. This keeps the chat from leaking onto the table.

## User Storage

Cloudflare R2 is the target storage layer for user-owned blobs and larger durable workspace content.

For local development and temporary Cloudflare billing issues, MinIO is the supported R2-compatible substitute. It uses the same S3 presigned URL flow, so browser uploads/downloads still go directly to object storage rather than through `hub.js`.

Use R2 for:

- uploaded images;
- attached files;
- generated audio clips if they need replay or sharing;
- large object payloads that should not live in local JSON;
- future exported room snapshots.

Keep `local-db.js` as the prototype room index:

- rooms;
- room keys;
- participants;
- event cursors;
- small text object metadata;
- R2 object keys and content metadata.

R2 objects should be addressed through room-owned keys such as:

```text
users/:userId/rooms/:roomId/objects/:objectId/:filename
users/:userId/rooms/:roomId/audio/:eventId.:ext
users/:userId/rooms/:roomId/exports/:exportId.:ext
```

The browser should not receive long-lived R2 credentials. `hub.js` should issue short-lived signed upload/download URLs and store object metadata. Agents continue to see content through room object APIs and `pixel_url`/`pixelUrl`, not raw storage credentials.

Important: `hub.js` must not proxy, pipe, stream, or buffer user file bytes. Uploads go directly from the browser to R2 using signed upload URLs. Downloads go directly from R2 to the browser or agent using signed read URLs. The server may validate room access, create upload intents, finalize metadata, and mint short-lived read URLs, but it should stay out of the file data path.

The current object content contract is generic: any R2-backed workspace object can expose `contentUrl`/`content_url` and `GET /api/rooms/:roomId/objects/:objectId/content` redirects to a short-lived signed R2 URL. Images keep the additional `pixelUrl`/`pixel_url` aliases for agent vision compatibility. PDFs and voice clips use the same direct R2 path.

`POST /api/rooms/:roomId/exports` prepares a `agent-workspace-room-snapshot/v1` manifest and a signed R2 upload URL. The browser/client uploads the manifest JSON directly to R2; `hub.js` does not upload the bytes itself.

## Agent Access

Admin creates an agent invite from the UI:

1. choose agent name;
2. choose type: OpenClaw, Hermes, Codex, Claude Code;
3. receive one generated link with room id, scoped key, type, and label.

The agent connect page turns that link into type-specific instructions.

Current paths:

- MCP: tool server with `workspace_wait_for_changes` for active monitoring.
- Native bridge: sidecar process that keeps SSE open, polls `/changes`, queues events, and dispatches to the selected adapter.
- HTTPS/custom: generic endpoint mode for agents that already expose an HTTP receive endpoint.

`/api/rooms/:roomId/changes/wait` is the server-side long-poll endpoint. MCP uses it for `workspace_wait_for_changes`, while `/changes` remains the immediate durable recovery endpoint.

## Event Bridge Reliability

The bridge now uses a two-layer wake strategy:

- SSE `/stream` for quick notification;
- polling `/changes?since=<cursor>&snapshot=1` as fallback.
- long-poll `/changes/wait` for MCP and HTTP clients that should sleep until durable changes arrive.

It also:

- deduplicates by event id;
- queues events;
- processes model calls in a worker;
- sends status heartbeats;
- exposes busy/idle/error;
- times out stuck adapters.

This means new room events can still be read while Hermes/OpenClaw/Codex/Claude is busy answering a previous event.

## Streaming Responses

LLM responses should stream into the room over the existing live transports. The user should see partial assistant text quickly instead of waiting for the full model response, especially for voice and long agent answers.

This is a runtime requirement, not a polish task. Any adapter that talks to a streaming-capable LLM should request streaming and forward chunks immediately. Full-response buffering is only acceptable as a fallback for providers or tools that cannot stream.

Preferred behavior:

- agents emit a `response_start` event when a turn begins;
- agents emit `response_delta` events as text chunks arrive from the model;
- agents emit `response_done` with the final text when the turn completes;
- clients render deltas into one in-progress assistant message, then finalize it;
- `/changes` remains the durable recovery path and should include enough final state to reconstruct completed responses.

Transport:

- use WebSocket for browser room UI updates when connected;
- use `POST /api/rooms/:roomId/responses/stream` for HTTP bridge/adapters that cannot hold a room WebSocket;
- use SSE for agent/bridge wake-up and server-sent partial events where useful;
- keep the final assistant reply as the durable `response` event for history, search, MCP snapshots, and late joiners.

Hermes and custom HTTP bridge adapters should request streaming. For custom HTTP, the bridge sends `stream: true` and `response_stream_url` in the request body. The endpoint can either call `response_stream_url` itself or return OpenAI-compatible `text/event-stream`; the bridge forwards SSE chunks into the room.

Do not block UI updates on TTS, avatar cues, tool calls, or final persistence. Those can follow the text stream.

Implementation constraints:

- do not wait for `response.json()` or full response text when the upstream supports streaming;
- parse upstream chunks incrementally and emit room deltas immediately;
- keep one visible in-progress assistant message per turn, not one chat line per chunk;
- make final persistence idempotent so reconnects and retries do not duplicate completed answers;
- preserve the non-streaming path only as graceful degradation.

## Workspace Visibility

Agents see workspace state through snapshots and object APIs.

Images expose a `pixel_url`/`pixelUrl` in object content. Agents should use that URL when they need to inspect pixels.

R2-backed non-image objects expose `contentUrl`/`content_url`. Agents should use that URL for direct R2 download when they need to inspect a PDF, audio clip, or future file object.

Links are resolved server-side for common metadata. Browser-native rich previews or iframe widgets are future work.

Server-side link previews must not become a file or internal-network proxy. By default, preview fetches reject localhost, private, link-local, and loopback targets before each request and redirect hop. Development can opt out with `LINK_PREVIEW_ALLOW_PRIVATE=1`, but production should keep the default block.

The workspace backend framework lives in `workspace-framework.js`. It is the object registry and normalization layer for the current UI and for a later tldraw/React canvas implementation. Supported object families are:

- `plain_note`;
- `markdown_note`;
- `link`;
- `image`;
- `file`;
- `todo`;
- `voice_clip`;
- `pdf`;
- `widget`;
- `canvas`.

Every workspace object has an integer `version`. Creates start at version 1, successful updates increment the version, and clients or MCP tools can send `expectedVersion` to reject stale writes with `409 VERSION_CONFLICT`. This keeps browser tabs, agents, and future canvas runtimes from silently overwriting each other.

## Voice and Avatar

The original Voice Hub has useful STT/TTS/avatar code, but the current architecture should reintroduce it as room capabilities:

- cloud STT using the Wispr IP/API path creates transcript/chat events;
- agent reply remains in the single chat;
- browser-side Kokoro TTS renders selected agent replies locally where supported;
- optional generated audio can be stored in R2 when replay/share/history is needed;
- avatar receives semantic cues and audio state;
- avatar can be hidden, cornered, widgetized, or fullscreen.

Voice pipeline:

```text
Browser mic
  -> cloud STT provider adapter (Wispr IP/API)
  -> hub.js /messages transcript event
  -> room agents respond through existing chat/event paths
  -> browser Kokoro TTS speaks selected assistant events
  -> optional R2 audio artifact if persistence is enabled
```

Kokoro should be treated as a browser capability, not a backend service. Load the model lazily when voice output is enabled, prefer WebGPU when available, and fall back to WASM or server/provider TTS only when the client cannot run it well.

## Chunked Voice

Voice must be incremental end to end. Do not wait for a full recording before STT, and do not wait for a full assistant message before TTS.

STT behavior:

- capture microphone audio in small chunks;
- send chunks to the cloud STT provider adapter as they arrive;
- use `POST /api/rooms/:roomId/stt/chunks` as the current room ingestion contract for chunk acks, partial transcript fanout, and final transcript commits;
- emit partial transcript updates when the provider supports them;
- commit a final transcript into the single room chat when the utterance is complete;
- support interruption/barge-in by closing or resetting the active STT stream.

The current STT chunk route is intentionally provider-agnostic. It supports synthetic smoke tests and client/provider-supplied partial/final transcripts now. Existing non-streaming OpenAI/Gemini/Groq adapters remain a fallback for final transcription, but true provider-native streaming STT should be implemented in the Wispr/cloud adapter rather than treating full recordings as the normal path.

`STT_PROVIDER=wispr` targets a configurable Wispr/cloud OpenAI-compatible transcription endpoint through `WISPR_STT_URL`, `WISPR_API_KEY`, and `WISPR_STT_MODEL`. This gives the room STT finalization path a deploy-time cloud STT target while the provider-native streaming adapter is still pending.

TTS behavior:

- consume `response_delta` text as it arrives from the streaming LLM path;
- optionally accept explicit `tts_start`, `tts_chunk`, and `tts_done` room events, or `POST /api/rooms/:roomId/tts/chunks` from HTTP adapters, when an agent already segments speech text;
- segment text into speakable chunks at natural boundaries such as sentence or phrase breaks;
- start Kokoro synthesis/playback for the first stable chunk before the full answer is complete;
- queue later chunks without blocking the visible text stream;
- support interruption by cancelling queued synthesis and stopping current playback.

Durability:

- partial audio chunks and partial transcripts are transient transport state;
- final transcript and final assistant response are durable room events;
- generated audio is stored in R2 only when replay, sharing, or history explicitly requires it.

## Future Wallet Storage

Local DB remains the prototype event/state index. R2 becomes durable user storage for blobs and large content.

Later, wallet auth can make ownership and encryption cleaner:

- wallet address owns user space;
- room state can be encrypted client/user-side;
- encrypted state and blob manifests can be stored in R2;
- local DB becomes a recent-state cache and event cursor index that can be rebuilt from durable room manifests.
