#!/usr/bin/env node
const assert = require('assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const WebSocket = require('ws');
const { cardReference } = require('../../workspace-framework');

const ROOT = path.resolve(__dirname, '..', '..');
const PORT = Number(process.env.SMOKE_PORT || (4600 + Math.floor(Math.random() * 800)));
const BASE_URL = `http://127.0.0.1:${PORT}`;
const DB_PATH = path.join(os.tmpdir(), `voice-hub-smoke-${process.pid}-${Date.now()}.json`);
const TIMEOUT_MS = Number(process.env.SMOKE_TIMEOUT_MS || 20000);

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForHealth() {
  const started = Date.now();
  let lastError = null;
  while (Date.now() - started < TIMEOUT_MS) {
    try {
      const res = await fetch(`${BASE_URL}/health`);
      const data = await res.json();
      if (res.ok && data.ok) return data;
    } catch (error) {
      lastError = error;
    }
    await sleep(150);
  }
  throw lastError || new Error('timed out waiting for health');
}

async function request(pathname, options = {}) {
  const res = await fetch(`${BASE_URL}${pathname}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
  });
  const text = await res.text();
  let data = {};
  try { data = text ? JSON.parse(text) : {}; } catch (_) { data = { raw: text }; }
  return { res, data };
}

async function requestJson(pathname, options = {}) {
  const { res, data } = await request(pathname, options);
  assert.ok(res.ok, `${options.method || 'GET'} ${pathname} failed: ${res.status} ${JSON.stringify(data)}`);
  assert.notStrictEqual(data.ok, false, `${options.method || 'GET'} ${pathname} returned ok=false: ${JSON.stringify(data)}`);
  return data;
}

async function openSse(pathname) {
  const controller = new AbortController();
  const res = await fetch(`${BASE_URL}${pathname}`, { signal: controller.signal });
  assert.ok(res.ok, `GET ${pathname} SSE failed: ${res.status}`);
  assert.ok(res.body, `GET ${pathname} SSE returned no body`);
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const queued = [];

  function parseFrame(frame) {
    let event = 'message';
    const data = [];
    for (const line of frame.split('\n')) {
      if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) data.push(line.slice(5).trimStart());
    }
    if (!data.length) return null;
    let payload = { raw: data.join('\n') };
    try { payload = JSON.parse(data.join('\n')); } catch (_) {}
    return { event, payload };
  }

  function drain(predicate) {
    for (let i = 0; i < queued.length; i += 1) {
      if (predicate(queued[i].payload, queued[i].event)) return queued.splice(i, 1)[0];
    }
    return null;
  }

  async function next(predicate, label) {
    const existing = drain(predicate);
    if (existing) return existing.payload;
    const started = Date.now();
    while (Date.now() - started < 5000) {
      const read = await Promise.race([
        reader.read(),
        sleep(5000).then(() => ({ timeout: true })),
      ]);
      if (read.timeout) break;
      if (read.done) break;
      buffer += decoder.decode(read.value, { stream: true }).replace(/\r\n/g, '\n');
      let splitAt = buffer.indexOf('\n\n');
      while (splitAt >= 0) {
        const frame = buffer.slice(0, splitAt);
        buffer = buffer.slice(splitAt + 2);
        const parsed = parseFrame(frame);
        if (parsed) queued.push(parsed);
        const match = drain(predicate);
        if (match) return match.payload;
        splitAt = buffer.indexOf('\n\n');
      }
    }
    throw new Error(`timed out waiting for SSE event: ${label}`);
  }

  return {
    next,
    close() {
      try {
        const cancelled = reader.cancel();
        if (cancelled?.catch) cancelled.catch(() => {});
      } catch (_) {}
      try { controller.abort(); } catch (_) {}
    },
  };
}

async function connectRoomSocket(roomId, key, label) {
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws/${encodeURIComponent(roomId)}?key=${encodeURIComponent(key)}`);
  const snapshotPromise = wsMessage(ws, (msg) => msg.type === 'room_snapshot', `room snapshot ${label}`);
  await new Promise((resolve, reject) => {
    ws.once('open', resolve);
    ws.once('error', reject);
  });
  await snapshotPromise;
  return ws;
}

function wsMessage(ws, predicate, label) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`timed out waiting for websocket message: ${label}`));
    }, 5000);
    const onMessage = (buffer) => {
      let msg;
      try { msg = JSON.parse(buffer.toString()); } catch (error) { cleanup(); reject(error); return; }
      if (predicate(msg)) {
        cleanup();
        resolve(msg);
      }
    };
    const onError = (error) => {
      cleanup();
      reject(error);
    };
    const cleanup = () => {
      clearTimeout(timer);
      ws.off('message', onMessage);
      ws.off('error', onError);
    };
    ws.on('message', onMessage);
    ws.on('error', onError);
  });
}

function childJsonLine(child, streamName, predicate, label, timeoutMs = 5000) {
  const stream = child[streamName];
  assert.ok(stream, `child ${streamName} stream missing`);
  return new Promise((resolve, reject) => {
    let buffer = '';
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`timed out waiting for child ${streamName} JSON line: ${label}`));
    }, timeoutMs);
    const onData = (chunk) => {
      buffer += chunk.toString('utf8');
      let newline = buffer.indexOf('\n');
      while (newline >= 0) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        if (line) {
          try {
            const msg = JSON.parse(line);
            if (predicate(msg)) {
              cleanup();
              resolve(msg);
              return;
            }
          } catch (_) {}
        }
        newline = buffer.indexOf('\n');
      }
    };
    const onError = (error) => {
      cleanup();
      reject(error);
    };
    const cleanup = () => {
      clearTimeout(timer);
      stream.off('data', onData);
      child.off('error', onError);
    };
    stream.on('data', onData);
    child.on('error', onError);
  });
}

function assertDecoratedObject(object, expectedLabelPattern = null) {
  assert.ok(object.id, 'decorated object id missing');
  assert.strictEqual(object.cardRef, cardReference(object.id), 'decorated object cardRef mismatch');
  assert.strictEqual(object.reference, object.cardRef, 'decorated object reference alias mismatch');
  assert.match(object.cardRef, /^#\d{4}$/, 'decorated object cardRef should be visible short ref');
  assert.strictEqual(typeof object.title, 'string', 'decorated object title missing');
  assert.ok(object.title.length > 0, 'decorated object title empty');
  assert.strictEqual(typeof object.summary, 'string', 'decorated object summary missing');
  assert.ok(object.summary.length > 0, 'decorated object summary empty');
  assert.strictEqual(object.referenceLabel, `${object.cardRef} ${object.title}`.trim(), 'decorated object referenceLabel mismatch');
  assert.doesNotMatch(
    object.referenceLabel,
    new RegExp(object.id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
    'referenceLabel should not include internal object id',
  );
  if (expectedLabelPattern) assert.match(object.referenceLabel, expectedLabelPattern);
}

function contentUrlSearchKey(contentUrl) {
  return new URL(contentUrl).searchParams.get('key') || '';
}

function assertContentUrlKey(contentUrl, expectedKey, forbiddenKey, label) {
  assert.ok(contentUrl, `${label} contentUrl missing`);
  assert.strictEqual(contentUrlSearchKey(contentUrl), expectedKey, `${label} contentUrl should use expected room key`);
  if (forbiddenKey) {
    assert.notStrictEqual(contentUrlSearchKey(contentUrl), forbiddenKey, `${label} contentUrl leaked wrong room key`);
  }
}

async function assertHubContentUrlFetches(contentUrl, label) {
  const res = await fetch(contentUrl, { redirect: 'manual' });
  assert.strictEqual(res.status, 302, `${label} contentUrl should redirect to signed R2 URL`);
  assert.ok(res.headers.get('location')?.includes('X-Amz-Signature='), `${label} contentUrl did not redirect to a signed R2 URL`);
}

async function withServer(fn) {
  const appDistPath = path.join(os.tmpdir(), `voice-hub-app-dist-${process.pid}-${Date.now()}`);
  fs.mkdirSync(appDistPath, { recursive: true });
  fs.writeFileSync(
    path.join(appDistPath, 'index.html'),
    '<!doctype html><html><head><title>Voice Hub Smoke App</title></head><body><div id="root">new app shell smoke</div></body></html>',
  );
  const env = {
    ...process.env,
    PORT: String(PORT),
    LOCAL_DB_PATH: DB_PATH,
    APP_DIST_DIR: appDistPath,
    R2_BUCKET: 'voice-hub-smoke',
    R2_ACCOUNT_ID: '0123456789abcdef0123456789abcdef',
    R2_ACCESS_KEY_ID: 'smoke-access-key',
    R2_SECRET_ACCESS_KEY: 'smoke-secret-key',
    R2_KEY_PREFIX: 'smoke',
    STT_FAKE_TEXT: 'chunked smoke transcript',
    RAILWAY_REPLICA_ID: 'smoke-replica-1',
  };
  const child = spawn(process.execPath, ['-r', './env.js', 'hub.js'], {
    cwd: ROOT,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (chunk) => process.stdout.write(`[hub] ${chunk}`));
  child.stderr.on('data', (chunk) => process.stderr.write(`[hub:err] ${chunk}`));
  try {
    await waitForHealth();
    await fn();
  } finally {
    child.kill('SIGTERM');
    await new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (child.exitCode === null) child.kill('SIGKILL');
        resolve();
      }, 2000);
      child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
    try { fs.unlinkSync(DB_PATH); } catch (_) {}
    try { fs.rmSync(appDistPath, { recursive: true, force: true }); } catch (_) {}
  }
}

async function withStreamingBridgeEndpoint(fn) {
  const requests = [];
  const server = http.createServer(async (req, res) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      let body = {};
      try { body = raw ? JSON.parse(raw) : {}; } catch (_) {}
      requests.push(body);
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.write('data: {"choices":[{"delta":{"content":"bridge "}}]}\n\n');
      res.write('data: {"choices":[{"delta":{"content":"ok"}}]}\n\n');
      res.end('data: [DONE]\n\n');
    });
  });
  await new Promise((resolve, reject) => {
    server.listen(0, '127.0.0.1', resolve);
    server.once('error', reject);
  });
  const port = server.address().port;
  try {
    await fn({ url: `http://127.0.0.1:${port}/agent`, requests });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

async function smokeHealthDiagnostics() {
  const health = await requestJson('/health');
  assert.strictEqual(health.service, 'agent-workspace');
  assert.strictEqual(health.replicaId, 'smoke-replica-1');
  assert.strictEqual(health.roomStateBackend, 'local-json');
  assert.strictEqual(health.multiReplicaReady, false);
  assert.strictEqual(health.r2.configured, true);
  assert.ok(health.r2.endpointConfigured, 'R2 endpoint should be configured in smoke');
  assert.ok(Number.isFinite(Number(health.liveTransports.websocketRooms)), 'websocket room diagnostics missing');
}

async function smokeStaticUiServing() {
  const root = await request('/');
  assert.ok(root.res.ok, `GET / failed: ${root.res.status}`);
  assert.match(root.data.raw, /new app shell smoke/, 'hub should serve APP_DIST_DIR before legacy public UI');

  const agentConnect = await request('/agent-connect.html');
  assert.ok(agentConnect.res.ok, `GET /agent-connect.html failed: ${agentConnect.res.status}`);
  assert.match(agentConnect.data.raw, /Agent Workspace Connector/, 'legacy helper page should still fall back to public/');
}

async function smokeRoomChatAndChanges() {
  const created = await requestJson('/api/rooms', {
    method: 'POST',
    body: JSON.stringify({ title: 'Smoke room' }),
  });
  const { room, browserKey, agentKey, adminKey } = created;
  assert.ok(room.id, 'room id missing');
  assert.ok(browserKey, 'browser key missing');
  assert.ok(agentKey, 'agent key missing');
  assert.ok(adminKey, 'admin key missing');

  const snapshot = await requestJson(`/api/rooms/${encodeURIComponent(room.id)}?key=${encodeURIComponent(browserKey)}`);
  assert.strictEqual(snapshot.room.id, room.id);
  assert.deepStrictEqual(snapshot.objects, []);

  const [wsA, wsB] = await Promise.all([
    connectRoomSocket(room.id, browserKey, 'A'),
    connectRoomSocket(room.id, browserKey, 'B'),
  ]);

  wsA.send(JSON.stringify({ type: 'text', text: 'hello smoke', role: 'user', actorName: 'Smoke User' }));
  const liveText = await wsMessage(wsB, (msg) => msg.type === 'text' && msg.text === 'hello smoke', 'live text fanout');
  assert.strictEqual(liveText.role, 'user');

  const changes = await requestJson(`/api/rooms/${encodeURIComponent(room.id)}/changes?key=${encodeURIComponent(browserKey)}&since=0&snapshot=1`);
  assert.ok(changes.events.some((event) => event.type === 'text' && event.payload.text === 'hello smoke'), 'text event missing from changes');
  assert.strictEqual(changes.snapshot.room.id, room.id);

  const waitPromise = requestJson(`/api/rooms/${encodeURIComponent(room.id)}/changes/wait?key=${encodeURIComponent(browserKey)}&since=${encodeURIComponent(changes.latestCursor)}&timeoutMs=5000&snapshot=1`);
  await sleep(50);
  await requestJson(`/api/rooms/${encodeURIComponent(room.id)}/messages?key=${encodeURIComponent(browserKey)}`, {
    method: 'POST',
    body: JSON.stringify({ role: 'user', text: 'long poll smoke', actorName: 'Smoke User' }),
  });
  const waited = await waitPromise;
  assert.strictEqual(waited.timedOut, false);
  assert.ok(waited.waitedMs >= 0, 'waitedMs missing');
  assert.ok(waited.events.some((event) => event.type === 'text' && event.payload.text === 'long poll smoke'), 'long-poll wait missed text event');
  assert.strictEqual(waited.snapshot.room.id, room.id);

  const sse = await openSse(`/api/rooms/${encodeURIComponent(room.id)}/stream?key=${encodeURIComponent(browserKey)}`);
  await sse.next((msg) => msg.type === 'connected' && msg.roomId === room.id, 'SSE connected');
  const sseCreatePromise = sse.next((msg) => (
    msg.type === 'table_object_create'
    && msg.object?.type === 'plain_note'
    && msg.object?.content?.text === 'SSE smoke note'
  ), 'SSE table_object_create');
  await requestJson(`/api/rooms/${encodeURIComponent(room.id)}/objects?key=${encodeURIComponent(browserKey)}`, {
    method: 'POST',
    body: JSON.stringify({
      object: {
        type: 'plain_note',
        content: { text: 'SSE smoke note' },
        x: 22,
        y: 33,
      },
      actorName: 'smoke',
    }),
  });
  const sseCreate = await sseCreatePromise;
  assertDecoratedObject(sseCreate.object, /#\d{4} SSE smoke note/);
  sse.close();

  await withStreamingBridgeEndpoint(async (endpoint) => {
    const agentLink = `${BASE_URL}/agent-connect.html?room=${encodeURIComponent(room.id)}&key=${encodeURIComponent(agentKey)}&type=custom-http&agent=smoke-http`;
    const bridge = spawn(process.execPath, ['public/agent-bridge.js', agentLink], {
      cwd: ROOT,
      env: {
        ...process.env,
        BRIDGE_ADAPTER: 'custom-http',
        BRIDGE_HTTP_ENDPOINT: endpoint.url,
        BRIDGE_POLL_MS: '250',
        BRIDGE_AGENT_TIMEOUT_MS: '10000',
        BRIDGE_OBJECT_EVENTS: '0',
        AGENT_NAME: 'HTTP Bridge Smoke',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const bridgeReadyPromise = childJsonLine(
      bridge,
      'stdout',
      (msg) => msg.type === 'bridge_stream_connected' && msg.roomId === room.id,
      'custom HTTP bridge stream connected',
    );
    bridge.stdout.on('data', (chunk) => process.stdout.write(`[bridge] ${chunk}`));
    bridge.stderr.on('data', (chunk) => process.stderr.write(`[bridge:err] ${chunk}`));
    try {
      const bridgeDeltaPromise = wsMessage(wsB, (msg) => msg.type === 'response_delta' && msg.delta === 'bridge ', 'custom HTTP bridge streamed delta');
      const bridgeDonePromise = wsMessage(wsB, (msg) => msg.type === 'response_done' && msg.text === 'bridge ok', 'custom HTTP bridge streamed done');
      await bridgeReadyPromise;
      wsA.send(JSON.stringify({ type: 'text', text: 'custom bridge streaming smoke', role: 'user', actorName: 'Smoke User' }));
      await bridgeDeltaPromise;
      await bridgeDonePromise;
      assert.ok(endpoint.requests.some((request) => request.stream === true && request.response_stream_url), 'bridge did not request streaming custom HTTP response');
    } finally {
      bridge.kill('SIGTERM');
      await new Promise((resolve) => {
        const timer = setTimeout(() => {
          if (bridge.exitCode === null) bridge.kill('SIGKILL');
          resolve();
        }, 1500);
        bridge.once('exit', () => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
  });

  const agentWs = new WebSocket(`ws://127.0.0.1:${PORT}/ws/${encodeURIComponent(room.id)}?key=${encodeURIComponent(agentKey)}&kind=agent&agent=smoke-agent`);
  const agentSnapshotPromise = wsMessage(agentWs, (msg) => msg.type === 'room_snapshot', 'agent room snapshot');
  await new Promise((resolve, reject) => {
    agentWs.once('open', resolve);
    agentWs.once('error', reject);
  });
  await agentSnapshotPromise;
  agentWs.send(JSON.stringify({ type: 'hello', kind: 'agent', name: 'Smoke Agent', capabilities: { streaming: true } }));

  const turnId = `turn-${Date.now()}`;
  agentWs.send(JSON.stringify({ type: 'response_start', turnId, actorName: 'Smoke Agent' }));
  const start = await wsMessage(wsB, (msg) => msg.type === 'response_start' && msg.turnId === turnId, 'response_start fanout');
  assert.strictEqual(start.role, 'assistant');

  agentWs.send(JSON.stringify({ type: 'response_delta', turnId, delta: 'stream ', actorName: 'Smoke Agent' }));
  const deltaA = await wsMessage(wsB, (msg) => msg.type === 'response_delta' && msg.turnId === turnId, 'response_delta A fanout');
  assert.strictEqual(deltaA.delta, 'stream ');

  agentWs.send(JSON.stringify({ type: 'response_delta', turnId, delta: 'works', actorName: 'Smoke Agent' }));
  const deltaB = await wsMessage(wsB, (msg) => msg.type === 'response_delta' && msg.turnId === turnId && msg.delta === 'works', 'response_delta B fanout');
  assert.strictEqual(deltaB.delta, 'works');

  agentWs.send(JSON.stringify({ type: 'response_done', turnId, text: 'stream works', actorName: 'Smoke Agent' }));
  const done = await wsMessage(wsB, (msg) => msg.type === 'response_done' && msg.turnId === turnId, 'response_done fanout');
  assert.strictEqual(done.text, 'stream works');

  const afterStreaming = await requestJson(`/api/rooms/${encodeURIComponent(room.id)}/changes?key=${encodeURIComponent(browserKey)}&since=0`);
  assert.ok(afterStreaming.events.some((event) => (
    event.type === 'response'
    && event.payload.turnId === turnId
    && event.payload.text === 'stream works'
  )), 'final streaming response missing from durable changes');

  const httpTurnId = `http-turn-${Date.now()}`;
  const httpStartPromise = wsMessage(wsB, (msg) => msg.type === 'response_start' && msg.turnId === httpTurnId, 'http response_start fanout');
  await requestJson(`/api/rooms/${encodeURIComponent(room.id)}/responses/stream?key=${encodeURIComponent(agentKey)}`, {
    method: 'POST',
    body: JSON.stringify({ event: 'start', turnId: httpTurnId, actorName: 'HTTP Smoke Agent' }),
  });
  const httpStart = await httpStartPromise;
  assert.ok(String(httpStart.actorName || '').startsWith('HTTP Smoke Agent'), 'HTTP streaming actor name missing');

  const httpDeltaPromise = wsMessage(wsB, (msg) => msg.type === 'response_delta' && msg.turnId === httpTurnId && msg.delta === 'http ', 'http response_delta fanout');
  await requestJson(`/api/rooms/${encodeURIComponent(room.id)}/responses/stream?key=${encodeURIComponent(agentKey)}`, {
    method: 'POST',
    body: JSON.stringify({ event: 'delta', turnId: httpTurnId, delta: 'http ', actorName: 'HTTP Smoke Agent' }),
  });
  const httpDeltaBPromise = wsMessage(wsB, (msg) => msg.type === 'response_delta' && msg.turnId === httpTurnId && msg.delta === 'streams', 'http response_delta B fanout');
  await requestJson(`/api/rooms/${encodeURIComponent(room.id)}/responses/stream?key=${encodeURIComponent(agentKey)}`, {
    method: 'POST',
    body: JSON.stringify({ event: 'delta', turnId: httpTurnId, delta: 'streams', actorName: 'HTTP Smoke Agent' }),
  });
  const httpDelta = await httpDeltaPromise;
  assert.strictEqual(httpDelta.delta, 'http ');
  await httpDeltaBPromise;

  const httpDonePromise = wsMessage(wsB, (msg) => msg.type === 'response_done' && msg.turnId === httpTurnId, 'http response_done fanout');
  await requestJson(`/api/rooms/${encodeURIComponent(room.id)}/responses/stream?key=${encodeURIComponent(agentKey)}`, {
    method: 'POST',
    body: JSON.stringify({ event: 'done', turnId: httpTurnId, text: 'http streams', actorName: 'HTTP Smoke Agent' }),
  });
  const httpDone = await httpDonePromise;
  assert.strictEqual(httpDone.text, 'http streams');

  const afterHttpStreaming = await requestJson(`/api/rooms/${encodeURIComponent(room.id)}/changes?key=${encodeURIComponent(browserKey)}&since=0`);
  assert.ok(afterHttpStreaming.events.some((event) => (
    event.type === 'response'
    && event.payload.turnId === httpTurnId
    && event.payload.text === 'http streams'
  )), 'final HTTP streaming response missing from durable changes');

  const ttsTurnId = `tts-turn-${Date.now()}`;
  agentWs.send(JSON.stringify({ type: 'tts_start', turnId: ttsTurnId, actorName: 'Smoke Agent' }));
  const ttsStart = await wsMessage(wsB, (msg) => msg.type === 'tts_start' && msg.turnId === ttsTurnId, 'tts_start fanout');
  assert.strictEqual(ttsStart.synthesis, 'browser');

  agentWs.send(JSON.stringify({ type: 'tts_chunk', turnId: ttsTurnId, text: 'Speak this chunk.', actorName: 'Smoke Agent' }));
  const ttsChunk = await wsMessage(wsB, (msg) => msg.type === 'tts_chunk' && msg.turnId === ttsTurnId, 'tts_chunk fanout');
  assert.strictEqual(ttsChunk.text, 'Speak this chunk.');
  assert.strictEqual(ttsChunk.engine, 'kokoro-browser');

  agentWs.send(JSON.stringify({ type: 'tts_done', turnId: ttsTurnId, actorName: 'Smoke Agent' }));
  const ttsDone = await wsMessage(wsB, (msg) => msg.type === 'tts_done' && msg.turnId === ttsTurnId, 'tts_done fanout');
  assert.strictEqual(ttsDone.chunkCount, 1);

  const httpTtsTurnId = `http-tts-turn-${Date.now()}`;
  const httpTtsChunkPromise = wsMessage(wsB, (msg) => msg.type === 'tts_chunk' && msg.turnId === httpTtsTurnId, 'http tts_chunk fanout');
  await requestJson(`/api/rooms/${encodeURIComponent(room.id)}/tts/chunks?key=${encodeURIComponent(agentKey)}`, {
    method: 'POST',
    body: JSON.stringify({ event: 'start', turnId: httpTtsTurnId, actorName: 'HTTP TTS Agent' }),
  });
  await requestJson(`/api/rooms/${encodeURIComponent(room.id)}/tts/chunks?key=${encodeURIComponent(agentKey)}`, {
    method: 'POST',
    body: JSON.stringify({
      event: 'chunk',
      turnId: httpTtsTurnId,
      text: 'HTTP TTS chunk.',
      actorName: 'HTTP TTS Agent',
      voice_uri: 'HTTP Smoke Voice',
      voice_name: 'HTTP Smoke Voice',
      local_service: true,
    }),
  });
  const httpTtsChunk = await httpTtsChunkPromise;
  assert.strictEqual(httpTtsChunk.text, 'HTTP TTS chunk.');
  assert.strictEqual(httpTtsChunk.synthesis, 'browser');
  assert.strictEqual(httpTtsChunk.tts.voiceURI, 'HTTP Smoke Voice');
  assert.strictEqual(httpTtsChunk.tts.voiceName, 'HTTP Smoke Voice');
  assert.strictEqual(httpTtsChunk.tts.localService, true);
  const httpTtsDonePromise = wsMessage(wsB, (msg) => msg.type === 'tts_done' && msg.turnId === httpTtsTurnId, 'http tts_done fanout');
  const httpTtsDoneAck = await requestJson(`/api/rooms/${encodeURIComponent(room.id)}/tts/chunks?key=${encodeURIComponent(agentKey)}`, {
    method: 'POST',
    body: JSON.stringify({ event: 'done', turnId: httpTtsTurnId, actorName: 'HTTP TTS Agent' }),
  });
  assert.strictEqual(httpTtsDoneAck.chunkCount, 1);
  await httpTtsDonePromise;

  const voiceReplyTurnId = `voice-reply-turn-${Date.now()}`;
  const voiceReplyResponsePromise = wsMessage(wsB, (msg) => msg.type === 'response_done' && msg.turnId === voiceReplyTurnId, 'voice reply response fanout');
  const voiceReplyTtsStartPromise = wsMessage(wsB, (msg) => msg.type === 'tts_start' && msg.turnId === voiceReplyTurnId, 'voice reply tts_start fanout');
  const voiceReplyTtsChunkPromise = wsMessage(wsB, (msg) => msg.type === 'tts_chunk' && msg.turnId === voiceReplyTurnId, 'voice reply tts_chunk fanout');
  const voiceReplyTtsDonePromise = wsMessage(wsB, (msg) => msg.type === 'tts_done' && msg.turnId === voiceReplyTurnId, 'voice reply tts_done fanout');
  const voiceReplyAck = await requestJson(`/api/rooms/${encodeURIComponent(room.id)}/voice/replies?key=${encodeURIComponent(agentKey)}`, {
    method: 'POST',
    body: JSON.stringify({
      turnId: voiceReplyTurnId,
      text: 'Room-owned voice reply.',
      actorName: 'Voice Reply Agent',
      engine: 'kokoro-browser',
      synthesis: 'browser',
      language: 'en-US',
      voice: 'browser:Smoke Voice',
      voice_uri: 'Smoke Voice',
      voice_name: 'Smoke Voice',
      local_service: true,
    }),
  });
  assert.strictEqual(voiceReplyAck.ok, true);
  assert.strictEqual(voiceReplyAck.tts.chunkCount, 1);
  assert.strictEqual(voiceReplyAck.tts.tts.voiceURI, 'Smoke Voice');
  const voiceReplyResponse = await voiceReplyResponsePromise;
  assert.strictEqual(voiceReplyResponse.source, 'room_voice');
  assert.strictEqual(voiceReplyResponse.voice.voiceURI, 'Smoke Voice');
  const voiceReplyTtsStart = await voiceReplyTtsStartPromise;
  assert.strictEqual(voiceReplyTtsStart.source, 'room_voice');
  assert.strictEqual(voiceReplyTtsStart.voiceName, 'Smoke Voice');
  const voiceReplyTtsChunk = await voiceReplyTtsChunkPromise;
  assert.strictEqual(voiceReplyTtsChunk.text, 'Room-owned voice reply.');
  assert.strictEqual(voiceReplyTtsChunk.synthesis, 'browser');
  assert.strictEqual(voiceReplyTtsChunk.localService, true);
  const voiceReplyTtsDone = await voiceReplyTtsDonePromise;
  assert.strictEqual(voiceReplyTtsDone.tts.voiceURI, 'Smoke Voice');
  const afterVoiceReply = await requestJson(`/api/rooms/${encodeURIComponent(room.id)}/changes?key=${encodeURIComponent(browserKey)}&since=0`);
  assert.ok(afterVoiceReply.events.some((event) => (
    event.type === 'response'
    && event.payload.turnId === voiceReplyTurnId
    && event.payload.voice?.mode === 'browser_tts'
    && event.payload.voice?.voiceURI === 'Smoke Voice'
  )), 'voice reply missing from durable changes');

  // U07 AC3 + abuse boundaries: the room voice reply endpoint requires an agent key
  // and rejects oversized text.
  const voiceReplyInvalidKey = await request(`/api/rooms/${encodeURIComponent(room.id)}/voice/replies?key=not-a-real-key`, {
    method: 'POST',
    body: JSON.stringify({ turnId: `voice-reply-invalid-${Date.now()}`, text: 'should be rejected' }),
  });
  assert.strictEqual(voiceReplyInvalidKey.res.status, 401, 'voice reply with invalid key should be rejected');

  const voiceReplyBrowserKey = await request(`/api/rooms/${encodeURIComponent(room.id)}/voice/replies?key=${encodeURIComponent(browserKey)}`, {
    method: 'POST',
    body: JSON.stringify({ turnId: `voice-reply-browser-${Date.now()}`, text: 'browser keys may not voice reply' }),
  });
  assert.strictEqual(voiceReplyBrowserKey.res.status, 401, 'voice reply with browser key should require an agent key');

  const voiceReplyAdminKey = await request(`/api/rooms/${encodeURIComponent(room.id)}/voice/replies?key=${encodeURIComponent(adminKey)}`, {
    method: 'POST',
    body: JSON.stringify({ turnId: `voice-reply-admin-${Date.now()}`, text: 'admin keys may not voice reply' }),
  });
  assert.strictEqual(voiceReplyAdminKey.res.status, 401, 'voice reply with admin key should require an agent key');

  const oversizedVoiceReplyText = 'x'.repeat(Number(process.env.MAX_TTS_TEXT_CHUNK_CHARS || 600) + 1);
  const voiceReplyOversized = await request(`/api/rooms/${encodeURIComponent(room.id)}/voice/replies?key=${encodeURIComponent(agentKey)}`, {
    method: 'POST',
    body: JSON.stringify({ turnId: `voice-reply-oversized-${Date.now()}`, text: oversizedVoiceReplyText }),
  });
  assert.strictEqual(voiceReplyOversized.res.status, 400, 'oversized voice reply text should be rejected');
  assert.match(voiceReplyOversized.data.error || '', /too large/i, 'oversized voice reply should explain the size limit');

  const sttTurnId = `stt-turn-${Date.now()}`;
  const sttPartialPromise = wsMessage(wsB, (msg) => msg.type === 'stt_partial' && msg.turnId === sttTurnId, 'stt partial fanout');
  const chunkAck = await requestJson(`/api/rooms/${encodeURIComponent(room.id)}/stt/chunks?key=${encodeURIComponent(browserKey)}`, {
    method: 'POST',
    body: JSON.stringify({
      turnId: sttTurnId,
      actorName: 'Smoke Voice',
      format: 'webm',
      audio: Buffer.from('chunk-a').toString('base64'),
      partialText: 'chunked smoke',
      final: false,
    }),
  });
  assert.strictEqual(chunkAck.final, false);
  assert.ok(chunkAck.receivedBytes > 0, 'STT chunk bytes not acknowledged');
  const sttPartial = await sttPartialPromise;
  assert.strictEqual(sttPartial.text, 'chunked smoke');

  const sttTextPromise = wsMessage(wsB, (msg) => msg.type === 'text' && msg.turnId === sttTurnId && msg.source === 'stt', 'stt final text fanout');
  const sttDonePromise = wsMessage(wsB, (msg) => msg.type === 'stt_done' && msg.turnId === sttTurnId, 'stt done fanout');
  const sttFinal = await requestJson(`/api/rooms/${encodeURIComponent(room.id)}/stt/chunks?key=${encodeURIComponent(browserKey)}`, {
    method: 'POST',
    body: JSON.stringify({
      turnId: sttTurnId,
      actorName: 'Smoke Voice',
      format: 'webm',
      audio: Buffer.from('chunk-b').toString('base64'),
      final: true,
    }),
  });
  assert.strictEqual(sttFinal.text, 'chunked smoke transcript');
  const sttText = await sttTextPromise;
  assert.strictEqual(sttText.text, 'chunked smoke transcript');
  const sttDone = await sttDonePromise;
  assert.strictEqual(sttDone.stt.provider, 'fake');

  const afterStt = await requestJson(`/api/rooms/${encodeURIComponent(room.id)}/changes?key=${encodeURIComponent(browserKey)}&since=0`);
  assert.ok(afterStt.events.some((event) => (
    event.type === 'text'
    && event.payload.turnId === sttTurnId
    && event.payload.source === 'stt'
    && event.payload.text === 'chunked smoke transcript'
  )), 'final STT transcript missing from durable changes');

  const agentStatusPromise = wsMessage(wsB, (msg) => (
    msg.type === 'agent_status'
    && msg.bridgeStatus === 'thinking'
    && msg.queueLength === 2
  ), 'agent status fanout');
  await requestJson(`/api/rooms/${encodeURIComponent(room.id)}/agent-status?key=${encodeURIComponent(agentKey)}`, {
    method: 'POST',
    body: JSON.stringify({
      agentName: 'Smoke Agent',
      adapter: 'codex',
      status: 'thinking',
      busy: true,
      queueLength: 2,
      cursor: 42,
      eventId: 'evt-smoke-status',
    }),
  });
  await agentStatusPromise;
  const afterAgentStatus = await requestJson(`/api/rooms/${encodeURIComponent(room.id)}/changes?key=${encodeURIComponent(browserKey)}&since=0`);
  assert.ok(afterAgentStatus.events.some((event) => (
    event.type === 'agent_status'
    && event.payload.bridgeStatus === 'thinking'
    && event.payload.busy === true
    && event.payload.queueLength === 2
    && String(event.payload.participantName || '').startsWith('Smoke Agent')
  )), 'agent bridge status missing from durable changes');

  wsA.close();
  wsB.close();
  agentWs.close();
  return { room, browserKey, agentKey };
}

async function smokeObjectsLinksAndR2(room, browserKey, agentKey) {
  const link = await requestJson(`/api/rooms/${encodeURIComponent(room.id)}/objects?key=${encodeURIComponent(browserKey)}`, {
    method: 'POST',
    body: JSON.stringify({
      object: {
        type: 'link',
        content: {
          url: 'https://example.com/',
          title: 'Example',
          description: 'Smoke link',
          siteName: 'example.com',
          resolvedBy: 'smoke',
        },
        x: 10,
        y: 20,
        width: 360,
        height: 220,
      },
      actorName: 'smoke',
    }),
  });
  assert.strictEqual(link.object.type, 'link');
  assert.strictEqual(link.object.content.url, 'https://example.com/');
  assert.strictEqual(link.object.version, 1);
  assertDecoratedObject(link.object, /#\d{4} Example/);

  const privatePreview = await request(`/api/rooms/${encodeURIComponent(room.id)}/link-preview?key=${encodeURIComponent(browserKey)}&url=${encodeURIComponent('http://127.0.0.1:1/private')}`);
  assert.strictEqual(privatePreview.res.status, 400);
  assert.match(privatePreview.data.error || '', /private|local/i);

  const updatedLink = await requestJson(`/api/rooms/${encodeURIComponent(room.id)}/objects/${encodeURIComponent(link.object.id)}?key=${encodeURIComponent(browserKey)}`, {
    method: 'PATCH',
    body: JSON.stringify({
      expectedVersion: link.object.version,
      actorName: 'smoke',
      patch: {
        content: {
          ...link.object.content,
          title: 'Example updated',
        },
      },
    }),
  });
  assert.strictEqual(updatedLink.object.version, 2);
  assert.strictEqual(updatedLink.object.content.title, 'Example updated');
  assertDecoratedObject(updatedLink.object, /#\d{4} Example updated/);

  const linkHistory = await requestJson(`/api/rooms/${encodeURIComponent(room.id)}/objects/${encodeURIComponent(link.object.id)}/history?key=${encodeURIComponent(browserKey)}`);
  assert.strictEqual(linkHistory.objectId, link.object.id);
  assert.strictEqual(linkHistory.history.length, 2);
  assert.deepStrictEqual(linkHistory.history.map((entry) => entry.type), ['table_object_create', 'table_object_update']);
  assert.deepStrictEqual(linkHistory.history.map((entry) => entry.version), [1, 2]);
  assert.strictEqual(linkHistory.history[1].patch.content.title, 'Example updated');
  assertDecoratedObject(linkHistory.history[1].object, /#\d{4} Example updated/);

  const limitedLinkHistory = await requestJson(`/api/rooms/${encodeURIComponent(room.id)}/objects/${encodeURIComponent(link.object.id)}/history?key=${encodeURIComponent(browserKey)}&limit=1`);
  assert.strictEqual(limitedLinkHistory.history.length, 1);
  assert.strictEqual(limitedLinkHistory.history[0].version, 2);
  assertDecoratedObject(limitedLinkHistory.history[0].object, /#\d{4} Example updated/);

  const missingHistory = await request(`/api/rooms/${encodeURIComponent(room.id)}/objects/missing-object/history?key=${encodeURIComponent(browserKey)}`);
  assert.strictEqual(missingHistory.res.status, 404);

  const highlight = await requestJson(`/api/rooms/${encodeURIComponent(room.id)}/highlights?key=${encodeURIComponent(browserKey)}`, {
    method: 'POST',
    body: JSON.stringify({
      objectId: link.object.id,
      selection: { kind: 'title', text: 'Example updated' },
      color: 'amber',
      ttlMs: 5000,
      note: 'Smoke highlight',
      actorName: 'smoke-agent',
    }),
  });
  assert.strictEqual(highlight.highlight.objectId, link.object.id);
  assert.strictEqual(highlight.highlight.objectVersion, 2);
  assert.strictEqual(highlight.highlight.ttlMs, 5000);
  assert.strictEqual(highlight.highlight.selection.text, 'Example updated');
  const highlightEvents = await requestJson(`/api/rooms/${encodeURIComponent(room.id)}/events?key=${encodeURIComponent(browserKey)}&limit=20`);
  assert.ok(highlightEvents.events.some((event) => event.type === 'object_highlight' && event.payload.objectId === link.object.id), 'object highlight event missing');

  const missingHighlight = await request(`/api/rooms/${encodeURIComponent(room.id)}/highlights?key=${encodeURIComponent(browserKey)}`, {
    method: 'POST',
    body: JSON.stringify({ objectId: 'missing-object' }),
  });
  assert.strictEqual(missingHighlight.res.status, 404);

  const staleUpdate = await request(`/api/rooms/${encodeURIComponent(room.id)}/objects/${encodeURIComponent(link.object.id)}?key=${encodeURIComponent(browserKey)}`, {
    method: 'PATCH',
    body: JSON.stringify({
      expectedVersion: link.object.version,
      actorName: 'smoke',
      patch: {
        content: {
          ...updatedLink.object.content,
          title: 'stale overwrite',
        },
      },
    }),
  });
  assert.strictEqual(staleUpdate.res.status, 409);
  assert.strictEqual(staleUpdate.data.code, 'VERSION_CONFLICT');
  assert.strictEqual(staleUpdate.data.currentVersion, 2);

  const todo = await requestJson(`/api/rooms/${encodeURIComponent(room.id)}/objects?key=${encodeURIComponent(browserKey)}`, {
    method: 'POST',
    body: JSON.stringify({
      object: {
        type: 'todo',
        content: {
          items: [
            { text: 'Wire workspace framework', done: true },
            { text: 'Keep UI unchanged', done: true },
          ],
        },
      },
      actorName: 'smoke',
    }),
  });
  assert.strictEqual(todo.object.type, 'todo');
  assert.strictEqual(todo.object.version, 1);
  assert.match(todo.object.summary, /2\/2 done/);
  assertDecoratedObject(todo.object, /#\d{4} Wire workspace framework/);

  const alias = await requestJson(`/api/rooms/${encodeURIComponent(room.id)}/objects?key=${encodeURIComponent(browserKey)}`, {
    method: 'POST',
    body: JSON.stringify({
      object: {
        type: 'voice-clip',
        content: {
          transcript: 'Framework alias smoke',
          durationMs: 1200,
        },
      },
      actorName: 'smoke',
    }),
  });
  assert.strictEqual(alias.object.type, 'voice_clip');
  assert.match(alias.object.summary, /Framework alias smoke/);

  const unsupported = await request(`/api/rooms/${encodeURIComponent(room.id)}/objects?key=${encodeURIComponent(browserKey)}`, {
    method: 'POST',
    body: JSON.stringify({
      object: {
        type: 'spreadsheet',
        content: {},
      },
    }),
  });
  assert.strictEqual(unsupported.res.status, 400);
  assert.match(unsupported.data.error || '', /unsupported workspace object type/i);

  const inline = await request(`/api/rooms/${encodeURIComponent(room.id)}/objects?key=${encodeURIComponent(browserKey)}`, {
    method: 'POST',
    body: JSON.stringify({
      object: {
        type: 'image',
        content: {
          name: 'bad.png',
          dataUrl: 'data:image/png;base64,AA==',
        },
      },
    }),
  });
  assert.strictEqual(inline.res.status, 400);
  assert.match(inline.data.error || '', /inline file payloads/i);

  const upload = await requestJson(`/api/rooms/${encodeURIComponent(room.id)}/uploads?key=${encodeURIComponent(browserKey)}`, {
    method: 'POST',
    body: JSON.stringify({
      fileName: 'smoke image.png',
      contentType: 'image/png',
      size: 128,
      purpose: 'objects',
    }),
  });
  assert.strictEqual(upload.upload.method, 'PUT');
  assert.ok(upload.upload.url.includes('X-Amz-Signature='), 'presigned upload URL missing signature');
  assert.ok(upload.content.r2Key.startsWith(`smoke/users/local-user/rooms/${room.id}/objects/`), 'unexpected R2 key');

  const image = await requestJson(`/api/rooms/${encodeURIComponent(room.id)}/objects?key=${encodeURIComponent(browserKey)}`, {
    method: 'POST',
    body: JSON.stringify({
      object: {
        type: 'image',
        content: upload.content,
        width: 340,
        height: 260,
      },
      actorName: 'smoke',
    }),
  });
  assert.strictEqual(image.object.type, 'image');
  assert.ok(image.object.content.pixelUrl, 'pixelUrl missing');
  assertContentUrlKey(image.object.content.contentUrl, browserKey, agentKey, 'browser image create response');
  assertContentUrlKey(image.object.content.pixelUrl, browserKey, agentKey, 'browser image pixelUrl');
  assert.ok(!image.object.content.dataUrl, 'image object should not contain dataUrl');

  const read = await requestJson(`/api/rooms/${encodeURIComponent(room.id)}/objects/${encodeURIComponent(image.object.id)}/content-url?key=${encodeURIComponent(browserKey)}`);
  assert.ok(read.url.includes('X-Amz-Signature='), 'presigned read URL missing signature');

  const redirect = await fetch(`${BASE_URL}/api/rooms/${encodeURIComponent(room.id)}/objects/${encodeURIComponent(image.object.id)}/content?key=${encodeURIComponent(browserKey)}`, {
    redirect: 'manual',
  });
  assert.strictEqual(redirect.status, 302);
  assert.ok(redirect.headers.get('location')?.includes('X-Amz-Signature='), 'content endpoint did not redirect to signed R2 URL');

  const agentImageSnapshot = await requestJson(`/api/rooms/${encodeURIComponent(room.id)}?key=${encodeURIComponent(agentKey)}`);
  const agentSnapshotImage = agentImageSnapshot.objects.find((object) => object.id === image.object.id);
  assert.ok(agentSnapshotImage, 'agent snapshot missing image object');
  assertContentUrlKey(agentSnapshotImage.content.contentUrl, agentKey, browserKey, 'agent snapshot image');
  assertContentUrlKey(agentSnapshotImage.content.pixelUrl, agentKey, browserKey, 'agent snapshot image pixelUrl');
  await assertHubContentUrlFetches(agentSnapshotImage.content.contentUrl, 'agent snapshot image');
  const noKeyImageContent = await fetch(`${BASE_URL}/api/rooms/${encodeURIComponent(room.id)}/objects/${encodeURIComponent(image.object.id)}/content`, {
    redirect: 'manual',
  });
  assert.strictEqual(noKeyImageContent.status, 401, 'content fetch without a room key should fail');

  const agentImageChanges = await requestJson(`/api/rooms/${encodeURIComponent(room.id)}/changes?key=${encodeURIComponent(agentKey)}&since=0&snapshot=1`);
  const changedImage = agentImageChanges.events
    .map((event) => event.payload?.object)
    .find((object) => object?.id === image.object.id);
  assert.ok(changedImage, 'agent changes missing image object');
  assertContentUrlKey(changedImage.content.contentUrl, agentKey, browserKey, 'agent changes image');
  await assertHubContentUrlFetches(changedImage.content.contentUrl, 'agent changes image');
  const snapshotChangedImage = agentImageChanges.snapshot.objects.find((object) => object.id === image.object.id);
  assert.ok(snapshotChangedImage, 'agent changes snapshot missing image object');
  assertContentUrlKey(snapshotChangedImage.content.contentUrl, agentKey, browserKey, 'agent changes snapshot image');

  const browserImageChanges = await requestJson(`/api/rooms/${encodeURIComponent(room.id)}/changes?key=${encodeURIComponent(browserKey)}&since=0&snapshot=1`);
  const browserChangedImage = browserImageChanges.events
    .map((event) => event.payload?.object)
    .find((object) => object?.id === image.object.id);
  assert.ok(browserChangedImage, 'browser changes missing image object');
  assertContentUrlKey(browserChangedImage.content.contentUrl, browserKey, agentKey, 'browser changes image');
  const browserSnapshotChangedImage = browserImageChanges.snapshot.objects.find((object) => object.id === image.object.id);
  assert.ok(browserSnapshotChangedImage, 'browser changes snapshot missing image object');
  assertContentUrlKey(browserSnapshotChangedImage.content.contentUrl, browserKey, agentKey, 'browser changes snapshot image');

  const liveAgentWs = new WebSocket(`ws://127.0.0.1:${PORT}/ws/${encodeURIComponent(room.id)}?key=${encodeURIComponent(agentKey)}&kind=agent&agent=smoke-live-agent`);
  const liveAgentSnapshotPromise = wsMessage(liveAgentWs, (msg) => msg.type === 'room_snapshot', 'live agent room snapshot');
  const liveBrowserWs = new WebSocket(`ws://127.0.0.1:${PORT}/ws/${encodeURIComponent(room.id)}?key=${encodeURIComponent(browserKey)}&kind=browser`);
  const liveBrowserSnapshotPromise = wsMessage(liveBrowserWs, (msg) => msg.type === 'room_snapshot', 'live browser room snapshot');
  await new Promise((resolve, reject) => {
    liveAgentWs.once('open', resolve);
    liveAgentWs.once('error', reject);
  });
  await new Promise((resolve, reject) => {
    liveBrowserWs.once('open', resolve);
    liveBrowserWs.once('error', reject);
  });
  await liveAgentSnapshotPromise;
  await liveBrowserSnapshotPromise;

  const fileUpload = await requestJson(`/api/rooms/${encodeURIComponent(room.id)}/uploads?key=${encodeURIComponent(browserKey)}`, {
    method: 'POST',
    body: JSON.stringify({
      fileName: 'workspace smoke.csv',
      contentType: 'text/csv',
      size: 512,
      purpose: 'objects',
    }),
  });
  const liveFileEventPromise = wsMessage(
    liveAgentWs,
    (msg) => msg.type === 'table_object_create' && msg.object?.content?.name === 'workspace smoke.csv',
    'live agent file create',
  );
  const liveBrowserFileEventPromise = wsMessage(
    liveBrowserWs,
    (msg) => msg.type === 'table_object_create' && msg.object?.content?.name === 'workspace smoke.csv',
    'live browser file create',
  );
  const file = await requestJson(`/api/rooms/${encodeURIComponent(room.id)}/objects?key=${encodeURIComponent(browserKey)}`, {
    method: 'POST',
    body: JSON.stringify({
      object: {
        type: 'file',
        content: fileUpload.content,
      },
      actorName: 'smoke',
    }),
  });
  const liveFileEvent = await liveFileEventPromise;
  const liveBrowserFileEvent = await liveBrowserFileEventPromise;
  assert.strictEqual(liveFileEvent.object.id, file.object.id, 'live agent file event object mismatch');
  assert.strictEqual(liveBrowserFileEvent.object.id, file.object.id, 'live browser file event object mismatch');
  assertContentUrlKey(liveFileEvent.object.content.contentUrl, agentKey, browserKey, 'live agent file create');
  assertContentUrlKey(liveBrowserFileEvent.object.content.contentUrl, browserKey, agentKey, 'live browser file create');
  await assertHubContentUrlFetches(liveFileEvent.object.content.contentUrl, 'live agent file create');
  await assertHubContentUrlFetches(liveBrowserFileEvent.object.content.contentUrl, 'live browser file create');
  liveAgentWs.close();
  liveBrowserWs.close();
  assert.strictEqual(file.object.type, 'file');
  assert.ok(file.object.content.contentUrl, 'file contentUrl missing');
  assertContentUrlKey(file.object.content.contentUrl, browserKey, agentKey, 'browser file create response');
  assert.match(file.object.summary, /workspace smoke\.csv/);
  const fileRedirect = await fetch(`${BASE_URL}/api/rooms/${encodeURIComponent(room.id)}/objects/${encodeURIComponent(file.object.id)}/content?key=${encodeURIComponent(browserKey)}`, {
    redirect: 'manual',
  });
  assert.strictEqual(fileRedirect.status, 302);
  assert.ok(fileRedirect.headers.get('location')?.includes('X-Amz-Signature='), 'file content endpoint did not redirect to signed R2 URL');

  const pdfUpload = await requestJson(`/api/rooms/${encodeURIComponent(room.id)}/uploads?key=${encodeURIComponent(browserKey)}`, {
    method: 'POST',
    body: JSON.stringify({
      fileName: 'workspace smoke.pdf',
      contentType: 'application/pdf',
      size: 2048,
      purpose: 'objects',
    }),
  });
  const pdf = await requestJson(`/api/rooms/${encodeURIComponent(room.id)}/objects?key=${encodeURIComponent(browserKey)}`, {
    method: 'POST',
    body: JSON.stringify({
      object: {
        type: 'pdf',
        content: {
          ...pdfUpload.content,
          filename: 'workspace smoke.pdf',
          pages: 2,
        },
      },
      actorName: 'smoke',
    }),
  });
  assert.strictEqual(pdf.object.type, 'pdf');
  assert.ok(pdf.object.content.contentUrl, 'PDF contentUrl missing');
  assert.match(pdf.object.summary, /workspace smoke\.pdf/);
  const pdfRedirect = await fetch(`${BASE_URL}/api/rooms/${encodeURIComponent(room.id)}/objects/${encodeURIComponent(pdf.object.id)}/content?key=${encodeURIComponent(browserKey)}`, {
    redirect: 'manual',
  });
  assert.strictEqual(pdfRedirect.status, 302);
  assert.ok(pdfRedirect.headers.get('location')?.includes('X-Amz-Signature='), 'PDF content endpoint did not redirect to signed R2 URL');

  const voiceUpload = await requestJson(`/api/rooms/${encodeURIComponent(room.id)}/uploads?key=${encodeURIComponent(browserKey)}`, {
    method: 'POST',
    body: JSON.stringify({
      fileName: 'voice smoke.webm',
      contentType: 'audio/webm',
      size: 1024,
      purpose: 'objects',
    }),
  });
  const voiceClip = await requestJson(`/api/rooms/${encodeURIComponent(room.id)}/objects?key=${encodeURIComponent(browserKey)}`, {
    method: 'POST',
    body: JSON.stringify({
      object: {
        type: 'voice_clip',
        content: {
          ...voiceUpload.content,
          transcript: 'R2 voice clip smoke',
          durationMs: 900,
        },
      },
      actorName: 'smoke',
    }),
  });
  assert.strictEqual(voiceClip.object.type, 'voice_clip');
  assert.ok(voiceClip.object.content.contentUrl, 'voice clip contentUrl missing');
  assert.match(voiceClip.object.summary, /R2 voice clip smoke/);
  assertDecoratedObject(voiceClip.object, /#\d{4} voice smoke\.webm/);

  const objectList = await requestJson(`/api/rooms/${encodeURIComponent(room.id)}/objects?key=${encodeURIComponent(browserKey)}`);
  assert.ok(objectList.objects.every((object) => typeof object.summary === 'string' && object.summary.length > 0), 'decorated objects should include summaries');
  assert.ok(objectList.objects.every((object) => object.cardRef === cardReference(object.id)), 'decorated objects should include visible refs');
  const listedLink = objectList.objects.find((object) => object.id === link.object.id);
  assert.ok(listedLink, 'object list missing created link');
  assertDecoratedObject(listedLink, /#\d{4} Example updated/);
  const objectSnapshot = await requestJson(`/api/rooms/${encodeURIComponent(room.id)}?key=${encodeURIComponent(browserKey)}`);
  const snapshotLink = objectSnapshot.objects.find((object) => object.id === link.object.id);
  assert.ok(snapshotLink, 'room snapshot missing created link');
  assertDecoratedObject(snapshotLink, /#\d{4} Example updated/);
  const browserSnapshotImage = objectSnapshot.objects.find((object) => object.id === image.object.id);
  assert.ok(browserSnapshotImage, 'browser snapshot missing image object');
  assertContentUrlKey(browserSnapshotImage.content.contentUrl, browserKey, agentKey, 'browser snapshot image');
  const agentSnapshot = await requestJson(`/api/rooms/${encodeURIComponent(room.id)}?key=${encodeURIComponent(agentKey)}`);
  const agentVisibleLink = agentSnapshot.objects.find((object) => object.id === link.object.id);
  assert.ok(agentVisibleLink, 'agent snapshot missing created link');
  assertDecoratedObject(agentVisibleLink, /#\d{4} Example updated/);
  const objectChanges = await requestJson(`/api/rooms/${encodeURIComponent(room.id)}/changes?key=${encodeURIComponent(agentKey)}&since=0`);
  const changedLink = objectChanges.events
    .map((event) => event.payload?.object)
    .find((object) => object?.id === link.object.id && object.content?.title === 'Example updated');
  assert.ok(changedLink, 'agent changes missing decorated updated link');
  assertDecoratedObject(changedLink, /#\d{4} Example updated/);

  const canvas = await requestJson(`/api/rooms/${encodeURIComponent(room.id)}/objects?key=${encodeURIComponent(browserKey)}`, {
    method: 'POST',
    body: JSON.stringify({
      object: {
        type: 'canvas',
        content: {
          title: 'Smoke diagram',
          width: 320,
          height: 180,
          elements: [
            { type: 'rect', x: 20, y: 24, width: 120, height: 64, fill: '#fffdfa' },
            { type: 'line', x1: 140, y1: 56, x2: 220, y2: 56 },
            { type: 'text', x: 26, y: 60, text: 'Canvas smoke' },
          ],
        },
      },
      actorName: 'smoke',
    }),
  });
  assert.strictEqual(canvas.object.type, 'canvas');
  assert.match(canvas.object.summary, /Smoke diagram/);

  const exportIntent = await requestJson(`/api/rooms/${encodeURIComponent(room.id)}/exports?key=${encodeURIComponent(browserKey)}`, {
    method: 'POST',
    body: JSON.stringify({
      eventLimit: 50,
      fileName: 'smoke room snapshot.json',
    }),
  });
  assert.strictEqual(exportIntent.upload.method, 'PUT');
  assert.ok(exportIntent.key.startsWith(`smoke/users/local-user/rooms/${room.id}/exports/`), 'unexpected export R2 key');
  assert.ok(exportIntent.upload.url.includes('X-Amz-Signature='), 'presigned export upload URL missing signature');
  assert.strictEqual(exportIntent.manifest.schema, 'agent-workspace-room-snapshot/v1');
  assert.strictEqual(exportIntent.manifest.roomId, room.id);
  assert.ok(exportIntent.manifest.snapshot.objects.some((object) => object.id === pdf.object.id), 'export manifest missing PDF object');
  const browserExportImage = exportIntent.manifest.snapshot.objects.find((object) => object.id === image.object.id);
  assert.ok(browserExportImage, 'browser export manifest missing image object');
  assertContentUrlKey(browserExportImage.content.contentUrl, browserKey, agentKey, 'browser export image');
  assert.ok(exportIntent.manifest.snapshot.events.length > 0, 'export manifest missing events');

  const agentExportIntent = await requestJson(`/api/rooms/${encodeURIComponent(room.id)}/exports?key=${encodeURIComponent(agentKey)}`, {
    method: 'POST',
    body: JSON.stringify({
      eventLimit: 50,
      fileName: 'smoke agent room snapshot.json',
    }),
  });
  assert.strictEqual(agentExportIntent.manifest.roomId, room.id);
  const agentExportImage = agentExportIntent.manifest.snapshot.objects.find((object) => object.id === image.object.id);
  assert.ok(agentExportImage, 'agent export manifest missing image object');
  assertContentUrlKey(agentExportImage.content.contentUrl, agentKey, browserKey, 'agent export image');
  await assertHubContentUrlFetches(agentExportImage.content.contentUrl, 'agent export image');
}


function smokeAgentWorkspaceSummariesIncludeVisibleRefs() {
  for (const file of ['public/agent-bridge.js', 'public/agent-runner.js']) {
    const source = fs.readFileSync(path.join(ROOT, file), 'utf8');
    assert.ok(source.includes('function objectReferencePrefix'), `${file} should format workspace objects with visible refs`);
    assert.ok(source.includes('object.referenceLabel'), `${file} should include object.referenceLabel in agent-visible context`);
    assert.ok(source.includes('(id: ${object.id})'), `${file} should keep internal id alongside visible ref`);
    assert.ok(!source.includes('`- ${object.type} ${object.id}:'), `${file} should not expose only type + internal id in workspace summaries`);
    assert.ok(!source.includes('`- link ${object.id}:'), `${file} should not expose only link internal id in workspace summaries`);
    assert.ok(!source.includes('`- image ${object.id}:'), `${file} should not expose only image internal id in workspace summaries`);
  }
}

function smokeSttConfig() {
  const saved = {
    STT_PROVIDER: process.env.STT_PROVIDER,
    OPENAI_API_KEY: process.env.OPENAI_API_KEY,
    OPENAI_STT_MODEL: process.env.OPENAI_STT_MODEL,
    WISPR_STT_URL: process.env.WISPR_STT_URL,
    WISPR_STT_MODEL: process.env.WISPR_STT_MODEL,
  };
  process.env.STT_PROVIDER = 'openai';
  process.env.OPENAI_API_KEY = 'smoke-openai-key';
  process.env.OPENAI_STT_MODEL = 'whisper-1';
  delete require.cache[require.resolve('../../stt')];
  const { getSttConfig } = require('../../stt');
  const config = getSttConfig();
  assert.deepStrictEqual(config, {
    provider: 'openai',
    model: 'whisper-1',
    hasKey: true,
  });
  process.env.STT_PROVIDER = 'wispr';
  process.env.WISPR_STT_URL = 'https://wispr.example.test/v1/audio/transcriptions';
  process.env.WISPR_STT_MODEL = 'wispr-smoke';
  delete require.cache[require.resolve('../../stt')];
  const wisprConfig = require('../../stt').getSttConfig();
  assert.deepStrictEqual(wisprConfig, {
    provider: 'wispr',
    model: 'wispr-smoke',
    hasKey: true,
  });
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  delete require.cache[require.resolve('../../stt')];
}

async function main() {
  smokeAgentWorkspaceSummariesIncludeVisibleRefs();
  smokeSttConfig();
  await withServer(async () => {
    await smokeHealthDiagnostics();
    await smokeStaticUiServing();
    const { room, browserKey, agentKey } = await smokeRoomChatAndChanges();
    await smokeObjectsLinksAndR2(room, browserKey, agentKey);
  });
  console.log('Smoke tests passed');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
