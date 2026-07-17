#!/usr/bin/env node
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const PORT = Number(process.env.R2_LOCAL_SMOKE_PORT || (5600 + Math.floor(Math.random() * 600)));
const BASE_URL = `http://127.0.0.1:${PORT}`;
const DB_PATH = path.join(os.tmpdir(), `voice-hub-r2-local-${process.pid}-${Date.now()}.json`);
const TIMEOUT_MS = Number(process.env.R2_LOCAL_TIMEOUT_MS || 20000);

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
  throw lastError || new Error('timed out waiting for hub health');
}

async function assertMinioReady() {
  const endpoint = process.env.R2_ENDPOINT || '';
  if (!endpoint) throw new Error('R2_ENDPOINT is required. For local MinIO run `npm run r2:local:up` and use `.env.local-r2.example`.');
  const healthUrl = new URL('/minio/health/ready', endpoint).href;
  const res = await fetch(healthUrl).catch((error) => {
    throw new Error(`local R2 endpoint is not reachable at ${endpoint}: ${error.message}`);
  });
  if (!res.ok) throw new Error(`local R2 endpoint is not ready at ${endpoint}: HTTP ${res.status}`);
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

async function withServer(fn) {
  const required = ['R2_BUCKET', 'R2_ENDPOINT', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY'];
  for (const key of required) {
    if (!process.env[key]) throw new Error(`${key} is required for local R2 smoke`);
  }
  const env = {
    ...process.env,
    PORT: String(PORT),
    LOCAL_DB_PATH: DB_PATH,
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
  }
}

async function main() {
  await assertMinioReady();
  await withServer(async () => {
    const health = await requestJson('/health');
    assert.strictEqual(health.r2.configured, true);

    const created = await requestJson('/api/rooms', {
      method: 'POST',
      body: JSON.stringify({ title: 'Local R2 smoke' }),
    });
    const { room, browserKey } = created;
    const content = Buffer.from(`local-r2-smoke-${Date.now()}`, 'utf8');

    const intent = await requestJson(`/api/rooms/${encodeURIComponent(room.id)}/uploads?key=${encodeURIComponent(browserKey)}`, {
      method: 'POST',
      body: JSON.stringify({
        fileName: 'local-r2-smoke.txt',
        contentType: 'text/plain',
        size: content.length,
        purpose: 'objects',
      }),
    });

    const put = await fetch(intent.upload.url, {
      method: intent.upload.method,
      headers: intent.upload.headers,
      body: content,
    });
    assert.ok(put.ok, `direct MinIO upload failed: HTTP ${put.status} ${await put.text().catch(() => '')}`);

    const object = await requestJson(`/api/rooms/${encodeURIComponent(room.id)}/objects?key=${encodeURIComponent(browserKey)}`, {
      method: 'POST',
      body: JSON.stringify({
        object: {
          type: 'pdf',
          content: {
            ...intent.content,
            filename: 'local-r2-smoke.txt',
            pages: 1,
          },
        },
        actorName: 'local-r2-smoke',
      }),
    });

    const signedRead = await requestJson(`/api/rooms/${encodeURIComponent(room.id)}/objects/${encodeURIComponent(object.object.id)}/content-url?key=${encodeURIComponent(browserKey)}`);
    const directRead = await fetch(signedRead.url);
    assert.ok(directRead.ok, `direct MinIO read failed: HTTP ${directRead.status}`);
    assert.strictEqual(Buffer.from(await directRead.arrayBuffer()).toString('utf8'), content.toString('utf8'));

    const redirect = await fetch(`${BASE_URL}/api/rooms/${encodeURIComponent(room.id)}/objects/${encodeURIComponent(object.object.id)}/content?key=${encodeURIComponent(browserKey)}`, {
      redirect: 'manual',
    });
    assert.strictEqual(redirect.status, 302);
    assert.ok(redirect.headers.get('location')?.includes('X-Amz-Signature='), 'content endpoint did not redirect to a signed MinIO URL');

    const exportIntent = await requestJson(`/api/rooms/${encodeURIComponent(room.id)}/exports?key=${encodeURIComponent(browserKey)}`, {
      method: 'POST',
      body: JSON.stringify({
        fileName: 'local-r2-export.json',
        eventLimit: 20,
      }),
    });
    assert.strictEqual(exportIntent.storage, 'r2');
    assert.strictEqual(exportIntent.manifest.roomId, room.id);
    assert.strictEqual(exportIntent.manifest.snapshot.room.id, room.id);

    const manifestBody = Buffer.from(JSON.stringify(exportIntent.manifest), 'utf8');
    const exportPut = await fetch(exportIntent.upload.url, {
      method: exportIntent.upload.method,
      headers: exportIntent.upload.headers,
      body: manifestBody,
    });
    assert.ok(exportPut.ok, `direct MinIO export upload failed: HTTP ${exportPut.status} ${await exportPut.text().catch(() => '')}`);

    const exportObject = await requestJson(`/api/rooms/${encodeURIComponent(room.id)}/objects?key=${encodeURIComponent(browserKey)}`, {
      method: 'POST',
      body: JSON.stringify({
        object: {
          type: 'widget',
          content: {
            storage: 'r2',
            r2Key: exportIntent.key,
            name: 'local-r2-export.json',
            contentType: 'application/json',
            size: manifestBody.length,
          },
        },
        actorName: 'local-r2-smoke',
      }),
    });
    const signedExportRead = await requestJson(`/api/rooms/${encodeURIComponent(room.id)}/objects/${encodeURIComponent(exportObject.object.id)}/content-url?key=${encodeURIComponent(browserKey)}`);
    const exportRead = await fetch(signedExportRead.url);
    assert.ok(exportRead.ok, `direct MinIO export read failed: HTTP ${exportRead.status}`);
    const storedManifest = await exportRead.json();
    assert.strictEqual(storedManifest.roomId, room.id);
    assert.strictEqual(storedManifest.snapshot.objects.length, 1);
  });
  console.log('Local R2 smoke passed');
}

main().catch((error) => {
  console.error(error.message || error);
  process.exit(1);
});
