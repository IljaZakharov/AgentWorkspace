const assert = require('assert');
const http = require('http');
const path = require('path');
const ROOT = path.resolve(__dirname, '..', '..');
const { spawn } = require('child_process');

async function main() {
  let changesCalls = 0;
  let streamResponses = 0;
  const statusBodies = [];
  const requests = [];
  const duplicateEvent = {
    id: 'evt-duplicate-1',
    seq: 1,
    type: 'text',
    actor: { kind: 'user', name: 'Tester' },
    payload: { role: 'user', text: 'hello once' },
  };

  const server = http.createServer((req, res) => {
    requests.push(`${req.method} ${req.url}`);
    const url = new URL(req.url, 'http://127.0.0.1');

    if (req.method === 'GET' && url.pathname === '/api/rooms/room-1') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, room: { id: 'room-1' }, cursor: 0, events: [], objects: [] }));
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/rooms/room-1/agent-status') {
      let body = '';
      req.on('data', (chunk) => { body += chunk.toString('utf8'); });
      req.on('end', () => {
        try { statusBodies.push(JSON.parse(body)); } catch (_) {}
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
      });
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/rooms/room-1/changes') {
      changesCalls += 1;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (changesCalls === 1) {
        res.end(JSON.stringify({
          ok: true,
          cursor: 2,
          hasMore: false,
          snapshot: { objects: [], events: [duplicateEvent, duplicateEvent] },
          events: [duplicateEvent, duplicateEvent],
        }));
      } else {
        res.end(JSON.stringify({ ok: true, cursor: 2, hasMore: false, snapshot: { objects: [], events: [] }, events: [] }));
      }
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/rooms/room-1/stream') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
      res.write('data: {"type":"ready"}\n\n');
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/rooms/room-1/responses/stream') {
      let body = '';
      req.on('data', (chunk) => { body += chunk.toString('utf8'); });
      req.on('end', () => {
        const data = JSON.parse(body || '{}');
        if (data.event === 'done') streamResponses += 1;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
      });
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: false, error: 'not found' }));
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const link = `http://127.0.0.1:${port}/?room=room-1&key=test-agent-key&type=echo&agent=Smoke`;
  const child = spawn(process.execPath, ['public/agent-bridge.js', link], {
    cwd: ROOT,
    env: { ...process.env, BRIDGE_POLL_MS: '200', BRIDGE_HEARTBEAT_MS: '5000' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => { stdout += chunk.toString('utf8'); });
  child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });

  try {
    await new Promise((resolve, reject) => {
      const deadline = setTimeout(() => reject(new Error('agent bridge did not process duplicate event in time')), 3000);
      const tick = setInterval(() => {
        if (streamResponses >= 1) {
          clearTimeout(deadline);
          clearInterval(tick);
          resolve();
        }
      }, 50);
    });
    await new Promise((resolve) => setTimeout(resolve, 350));
    assert.strictEqual(streamResponses, 1, `duplicate event id should be dispatched once, responses=${streamResponses}, stdout=${stdout}, stderr=${stderr}`);
    assert.ok(statusBodies.some((body) => body.status === 'busy'), 'bridge should publish busy status while dispatching');
    assert.ok(statusBodies.some((body) => body.status === 'idle'), 'bridge should publish idle status after queue drains');
    assert.ok(requests.some((entry) => entry.includes('/changes')), 'bridge should poll room changes as SSE fallback/drain path');
  } finally {
    child.kill('SIGTERM');
    await Promise.race([
      new Promise((resolve) => child.once('close', resolve)),
      new Promise((resolve) => setTimeout(() => {
        child.kill('SIGKILL');
        resolve();
      }, 500)),
    ]);
    server.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
