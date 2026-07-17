const assert = require('assert');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = process.env.VOICE_HUB_ROOT || path.resolve(__dirname, '..', '..');
const PORT = 6500 + Math.floor(Math.random() * 900);
const BASE_URL = `http://127.0.0.1:${PORT}`;
const DB_PATH = path.join(os.tmpdir(), `voice-hub-room-retention-${process.pid}-${Date.now()}.json`);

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

async function startHub() {
  const child = spawn(process.execPath, ['-r', './env.js', 'hub.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(PORT),
      LOCAL_DB_PATH: DB_PATH,
      MAX_ROOMS: '5',
      R2_BUCKET: '',
      R2_ACCOUNT_ID: '',
      R2_ACCESS_KEY_ID: '',
      R2_SECRET_ACCESS_KEY: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
  child.once('close', (code) => {
    if (code && stderr) process.stderr.write(stderr);
  });
  await waitForHealth();
  return child;
}

async function stopHub(child) {
  child.kill('SIGTERM');
  await new Promise((resolve) => child.once('close', resolve));
}

async function main() {
  let child = await startHub();
  let browserKey;
  let roomId;
  let objectId;

  try {
    const created = await requestJson('/api/rooms', {
      method: 'POST',
      body: JSON.stringify({ title: 'retained workspace' }),
    });
    roomId = created.room.id;
    browserKey = created.browserKey;
    assert.strictEqual(created.room.version, 1);
    assert.strictEqual(created.room.state, 'active');

    const renamed = await requestJson(`/api/rooms/${encodeURIComponent(roomId)}?key=${encodeURIComponent(browserKey)}`, {
      method: 'PATCH',
      body: JSON.stringify({ patch: { title: 'retained workspace renamed' } }),
    });
    assert.strictEqual(renamed.room.title, 'retained workspace renamed');
    assert.strictEqual(renamed.room.version, 2);

    const object = await requestJson(`/api/rooms/${encodeURIComponent(roomId)}/objects?key=${encodeURIComponent(browserKey)}`, {
      method: 'POST',
      body: JSON.stringify({
        object: {
          type: 'note',
          content: { text: 'Persistent note' },
        },
      }),
    });
    objectId = object.object.id;
    assert.strictEqual(object.object.version, 1);

    const trashed = await requestJson(`/api/rooms/${encodeURIComponent(roomId)}/objects/${encodeURIComponent(objectId)}?key=${encodeURIComponent(browserKey)}`, {
      method: 'DELETE',
    });
    assert.strictEqual(trashed.object.state, 'trashed');
    assert.ok(trashed.object.trashedAt, 'trashed object timestamp missing');
    assert.strictEqual(trashed.object.version, 2);

    const withTrashedObject = await requestJson(`/api/rooms/${encodeURIComponent(roomId)}?key=${encodeURIComponent(browserKey)}`);
    const retainedObject = withTrashedObject.objects.find((item) => item.id === objectId);
    assert.ok(retainedObject, 'soft-deleted object should remain in the room snapshot');
    assert.strictEqual(retainedObject.state, 'trashed');

    const restored = await requestJson(`/api/rooms/${encodeURIComponent(roomId)}/objects/${encodeURIComponent(objectId)}/restore?key=${encodeURIComponent(browserKey)}`, {
      method: 'POST',
    });
    assert.strictEqual(restored.object.state, 'active');
    assert.strictEqual(restored.object.trashedAt, null);
    assert.strictEqual(restored.object.version, 3);

    const softDeleted = await requestJson(`/api/rooms/${encodeURIComponent(roomId)}?key=${encodeURIComponent(browserKey)}`, {
      method: 'DELETE',
    });
    assert.strictEqual(softDeleted.permanent, false);
    assert.strictEqual(softDeleted.room.id, roomId);
    assert.strictEqual(softDeleted.room.state, 'deleted');
    assert.ok(softDeleted.room.deletedAt, 'deleted room timestamp missing');
    assert.strictEqual(softDeleted.room.version, 3);

    const defaultRooms = await requestJson('/api/rooms');
    assert.ok(!defaultRooms.rooms.some((room) => room.id === roomId), 'soft-deleted room should be hidden from default room list');

    const retainedRooms = await requestJson('/api/rooms?includeDeleted=1');
    assert.ok(retainedRooms.rooms.some((room) => room.id === roomId && room.state === 'deleted'), 'soft-deleted room should be visible with includeDeleted=1');

    const retainedSnapshot = await requestJson(`/api/rooms/${encodeURIComponent(roomId)}?key=${encodeURIComponent(browserKey)}`);
    assert.strictEqual(retainedSnapshot.room.id, roomId);
    assert.strictEqual(retainedSnapshot.room.state, 'deleted');
    assert.ok(retainedSnapshot.objects.some((item) => item.id === objectId), 'deleted room snapshot should retain objects');
  } finally {
    await stopHub(child);
  }

  child = await startHub();
  try {
    const afterRestart = await requestJson(`/api/rooms/${encodeURIComponent(roomId)}?key=${encodeURIComponent(browserKey)}`);
    assert.strictEqual(afterRestart.room.state, 'deleted');
    assert.ok(afterRestart.objects.some((item) => item.id === objectId), 'retained room objects should survive restart');

    const hardDeleted = await requestJson(`/api/rooms/${encodeURIComponent(roomId)}?key=${encodeURIComponent(browserKey)}&permanent=1`, {
      method: 'DELETE',
    });
    assert.strictEqual(hardDeleted.permanent, true);
    assert.strictEqual(hardDeleted.room, null);

    const missingSnapshot = await request(`/api/rooms/${encodeURIComponent(roomId)}?key=${encodeURIComponent(browserKey)}`);
    assert.strictEqual(missingSnapshot.res.status, 401, 'permanently deleted room key should no longer authorize');
  } finally {
    await stopHub(child);
  }

  console.log('room retention smoke passed');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
