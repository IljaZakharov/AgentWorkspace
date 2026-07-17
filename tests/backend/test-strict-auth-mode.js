const assert = require('assert');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = process.env.VOICE_HUB_ROOT || path.resolve(__dirname, '..', '..');
const PORT = 5600 + Math.floor(Math.random() * 900);
const BASE_URL = `http://127.0.0.1:${PORT}`;
const DB_PATH = path.join(os.tmpdir(), `voice-hub-strict-auth-${process.pid}-${Date.now()}.json`);

function sleep(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }

async function waitForHealth() {
  let lastError;
  for (let i = 0; i < 80; i += 1) {
    try {
      const res = await fetch(`${BASE_URL}/health`);
      const data = await res.json();
      if (res.ok && data.ok) return data;
    } catch (error) { lastError = error; }
    await sleep(100);
  }
  throw lastError || new Error('health timeout');
}

async function request(pathname, options = {}) {
  const res = await fetch(`${BASE_URL}${pathname}`, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
  });
  const text = await res.text();
  let data = {};
  try { data = text ? JSON.parse(text) : {}; } catch { data = { raw: text }; }
  return { res, data };
}

async function requestJson(pathname, options = {}) {
  const { res, data } = await request(pathname, options);
  assert.ok(res.ok, `${options.method || 'GET'} ${pathname} failed ${res.status}: ${JSON.stringify(data)}`);
  assert.notStrictEqual(data.ok, false, `${options.method || 'GET'} ${pathname} ok=false: ${JSON.stringify(data)}`);
  return data;
}

async function main() {
  const child = spawn(process.execPath, ['-r', './env.js', 'hub.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(PORT),
      LOCAL_DB_PATH: DB_PATH,
      MAX_ROOMS: '5',
      VOICE_HUB_SINGLE_USER: '0',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });

  try {
    await waitForHealth();
    const created = await requestJson('/api/rooms', {
      method: 'POST',
      body: JSON.stringify({ title: 'strict auth smoke' }),
    });
    const { room, browserKey, agentKey } = created;
    assert.ok(room.id && browserKey && agentKey, 'created room keys missing');

    const guest = await requestJson(`/api/rooms/${encodeURIComponent(room.id)}/user-links?key=${encodeURIComponent(browserKey)}`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
    assert.ok(guest.guestKey, 'guest key missing');

    const inviteFromAdmin = await requestJson(`/api/rooms/${encodeURIComponent(room.id)}/agent-links?key=${encodeURIComponent(browserKey)}`, {
      method: 'POST',
      body: JSON.stringify({ agentName: 'Admin Codex', agentType: 'codex' }),
    });
    assert.strictEqual(inviteFromAdmin.agentType, 'codex');

    const guestAttempt = await request(`/api/rooms/${encodeURIComponent(room.id)}/agent-links?key=${encodeURIComponent(guest.guestKey)}`, {
      method: 'POST',
      body: JSON.stringify({ agentName: 'Guest Codex', agentType: 'codex' }),
    });
    assert.strictEqual(guestAttempt.res.status, 401, 'guest key must not create agent links in strict mode');
    assert.strictEqual(guestAttempt.data.error, 'admin room key required');

    const agentAttempt = await request(`/api/rooms/${encodeURIComponent(room.id)}/agent-links?key=${encodeURIComponent(agentKey)}`, {
      method: 'POST',
      body: JSON.stringify({ agentName: 'Bad Recursive Agent', agentType: 'codex' }),
    });
    assert.strictEqual(agentAttempt.res.status, 401, 'agent key must not create agent links in strict mode');
    assert.strictEqual(agentAttempt.data.error, 'admin room key required');

    console.log('strict auth smoke passed');
  } finally {
    child.kill('SIGTERM');
    await new Promise((resolve) => child.once('close', resolve));
    if (stderr) process.stderr.write(stderr);
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
