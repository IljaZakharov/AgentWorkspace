const assert = require('assert');
const http = require('http');
const path = require('path');
const ROOT = path.resolve(__dirname, '..', '..');
const { spawn } = require('child_process');

async function main() {
  let changesCalls = 0;
  let voiceReplies = 0;
  let streamResponses = 0;
  const voiceBodies = [];
  const sttEvent = {
    id: 'evt-stt-voice-1',
    seq: 1,
    type: 'text',
    actor: { kind: 'browser', name: 'Voice User' },
    payload: { role: 'user', source: 'stt', text: 'hands free question' },
  };

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');

    if (req.method === 'GET' && url.pathname === '/api/rooms/room-voice') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, room: { id: 'room-voice' }, cursor: 0, events: [], objects: [] }));
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/rooms/room-voice/agent-status') {
      req.resume();
      req.on('end', () => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
      });
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/rooms/room-voice/changes') {
      changesCalls += 1;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (changesCalls === 1) {
        res.end(JSON.stringify({
          ok: true,
          cursor: 1,
          hasMore: false,
          snapshot: { objects: [], events: [sttEvent] },
          events: [sttEvent],
        }));
      } else {
        res.end(JSON.stringify({ ok: true, cursor: 1, hasMore: false, snapshot: { objects: [], events: [] }, events: [] }));
      }
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/rooms/room-voice/stream') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
      res.write('data: {"type":"ready"}\n\n');
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/rooms/room-voice/responses/stream') {
      streamResponses += 1;
      req.resume();
      req.on('end', () => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
      });
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/rooms/room-voice/voice/replies') {
      let body = '';
      req.on('data', (chunk) => { body += chunk.toString('utf8'); });
      req.on('end', () => {
        voiceReplies += 1;
        voiceBodies.push(JSON.parse(body || '{}'));
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, turnId: voiceBodies[voiceBodies.length - 1].turnId }));
      });
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: false, error: 'not found' }));
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const link = `http://127.0.0.1:${port}/?room=room-voice&key=test-agent-key&type=echo&agent=Voice`;
  const child = spawn(process.execPath, ['public/agent-bridge.js', link], {
    cwd: ROOT,
    env: {
      ...process.env,
      BRIDGE_POLL_MS: '200',
      BRIDGE_HEARTBEAT_MS: '5000',
      BRIDGE_REPLY_MODE: 'room_voice',
      BRIDGE_ECHO_REPLY: 'spoken room-owned answer',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => { stdout += chunk.toString('utf8'); });
  child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });

  try {
    await new Promise((resolve, reject) => {
      const deadline = setTimeout(() => reject(new Error(`agent bridge did not post voice reply in time; stdout=${stdout}; stderr=${stderr}`)), 3000);
      const tick = setInterval(() => {
        if (voiceReplies >= 1) {
          clearTimeout(deadline);
          clearInterval(tick);
          resolve();
        }
      }, 50);
    });
    assert.strictEqual(voiceReplies, 1);
    assert.strictEqual(streamResponses, 0, 'room_voice mode should not use response stream');
    assert.strictEqual(voiceBodies[0].turnId, sttEvent.id);
    assert.strictEqual(voiceBodies[0].text, 'spoken room-owned answer');
    assert.ok(/Voice/.test(voiceBodies[0].actorName), 'voice reply should preserve agent actor name');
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
