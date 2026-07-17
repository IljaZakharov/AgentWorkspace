#!/usr/bin/env node
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { S3Client, DeleteObjectCommand } = require('@aws-sdk/client-s3');

const ROOT = path.resolve(__dirname, '..');
const PORT = Number(process.env.R2_REAL_SMOKE_PORT || (5900 + Math.floor(Math.random() * 500)));
const BASE_URL = `http://127.0.0.1:${PORT}`;
const DB_PATH = path.join(os.tmpdir(), `voice-hub-r2-real-${process.pid}-${Date.now()}.json`);
const TIMEOUT_MS = Number(process.env.R2_REAL_TIMEOUT_MS || 30000);
const uploadedKeys = [];

function required(name) {
  assert.ok(process.env[name], `${name} is required`);
  return process.env[name];
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function request(pathname, options = {}) {
  const res = await fetch(`${BASE_URL}${pathname}`, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
  });
  const text = await res.text();
  let data = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch (_) {
    data = { raw: text };
  }
  if (!res.ok || data.ok === false) {
    throw new Error(`${options.method || 'GET'} ${pathname} failed ${res.status}: ${JSON.stringify(data).slice(0, 500)}`);
  }
  return data;
}

async function waitForHealth() {
  const started = Date.now();
  let last;
  while (Date.now() - started < TIMEOUT_MS) {
    try {
      const data = await request('/health');
      if (data.ok) return data;
    } catch (error) {
      last = error;
    }
    await sleep(200);
  }
  throw last || new Error('timed out waiting for health');
}

async function withServer(fn) {
  const child = spawn(process.execPath, ['-r', './env.js', 'hub.js'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT), LOCAL_DB_PATH: DB_PATH },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (chunk) => {
    stderr = (stderr + chunk.toString('utf8')).slice(-4000);
  });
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
    if (stderr && process.env.DEBUG_R2_SMOKE) console.error(stderr);
  }
}

async function cleanup() {
  if (!uploadedKeys.length) return;
  const client = new S3Client({
    region: process.env.R2_REGION || 'auto',
    endpoint: required('R2_ENDPOINT'),
    credentials: {
      accessKeyId: required('R2_ACCESS_KEY_ID'),
      secretAccessKey: required('R2_SECRET_ACCESS_KEY'),
    },
  });
  for (const key of uploadedKeys) {
    try {
      await client.send(new DeleteObjectCommand({ Bucket: required('R2_BUCKET'), Key: key }));
    } catch (_) {
      // Best-effort cleanup. The test key contains a timestamp and is safe to delete manually if needed.
    }
  }
}

async function main() {
  for (const key of ['R2_BUCKET', 'R2_ENDPOINT', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY']) required(key);
  await withServer(async () => {
    const health = await request('/health');
    assert.strictEqual(health.r2?.configured, true, 'health.r2.configured should be true');

    const created = await request('/api/rooms', { method: 'POST', body: JSON.stringify({ title: 'R2 real smoke' }) });
    const room = created.room;
    const browserKey = created.browserKey;
    const content = Buffer.from(`voice-hub-r2-real-smoke-${Date.now()}`, 'utf8');

    const intent = await request(`/api/rooms/${encodeURIComponent(room.id)}/uploads?key=${encodeURIComponent(browserKey)}`, {
      method: 'POST',
      body: JSON.stringify({ fileName: 'r2-real-smoke.txt', contentType: 'text/plain', size: content.length, purpose: 'smoke' }),
    });
    assert.strictEqual(intent.storage, 'r2');
    assert.ok(intent.key && intent.upload?.url, 'upload intent missing key/url');
    uploadedKeys.push(intent.key);

    const put = await fetch(intent.upload.url, { method: intent.upload.method, headers: intent.upload.headers, body: content });
    assert.ok(put.ok, `signed PUT failed: ${put.status} ${await put.text().catch(() => '')}`);

    const object = await request(`/api/rooms/${encodeURIComponent(room.id)}/objects?key=${encodeURIComponent(browserKey)}`, {
      method: 'POST',
      body: JSON.stringify({
        object: { type: 'file', content: { ...intent.content, filename: 'r2-real-smoke.txt' } },
        actorName: 'r2-real-smoke',
      }),
    });
    const objectId = object.object.id;
    const signed = await request(`/api/rooms/${encodeURIComponent(room.id)}/objects/${encodeURIComponent(objectId)}/content-url?key=${encodeURIComponent(browserKey)}`);
    assert.ok(signed.url && signed.url.includes('X-Amz-Signature='), 'signed read URL missing signature');
    const read = await fetch(signed.url);
    assert.ok(read.ok, `signed GET failed: ${read.status}`);
    const body = Buffer.from(await read.arrayBuffer()).toString('utf8');
    assert.strictEqual(body, content.toString('utf8'));

    const redirect = await fetch(`${BASE_URL}/api/rooms/${encodeURIComponent(room.id)}/objects/${encodeURIComponent(objectId)}/content?key=${encodeURIComponent(browserKey)}`, { redirect: 'manual' });
    assert.strictEqual(redirect.status, 302, 'content endpoint should redirect to signed R2 URL');
  });
  await cleanup();
  console.log(JSON.stringify({ ok: true, bucket: process.env.R2_BUCKET, endpointHost: new URL(process.env.R2_ENDPOINT).host, uploadedAndDeleted: uploadedKeys.length }));
}

main().catch(async (error) => {
  await cleanup();
  console.error(error.message || error);
  process.exit(1);
});
