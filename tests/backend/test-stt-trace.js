const assert = require('assert');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = process.env.VOICE_HUB_ROOT || path.resolve(__dirname, '..', '..');

function sleep(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }

async function waitForHealth(baseUrl) {
  let lastError;
  for (let i = 0; i < 80; i += 1) {
    try {
      const res = await fetch(`${baseUrl}/health`);
      const data = await res.json();
      if (res.ok && data.ok) return data;
    } catch (error) { lastError = error; }
    await sleep(100);
  }
  throw lastError || new Error('health timeout');
}

async function request(baseUrl, pathname, options = {}) {
  const res = await fetch(`${baseUrl}${pathname}`, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
  });
  const text = await res.text();
  let data = {};
  try { data = text ? JSON.parse(text) : {}; } catch { data = { raw: text }; }
  return { res, data };
}

async function requestJson(baseUrl, pathname, options = {}) {
  const { res, data } = await request(baseUrl, pathname, options);
  assert.ok(res.ok, `${options.method || 'GET'} ${pathname} failed ${res.status}: ${JSON.stringify(data)}`);
  assert.notStrictEqual(data.ok, false, `${options.method || 'GET'} ${pathname} ok=false: ${JSON.stringify(data)}`);
  return data;
}

async function runTraceScenario({ traceText }) {
  const port = 6500 + Math.floor(Math.random() * 900);
  const baseUrl = `http://127.0.0.1:${port}`;
  const dbPath = path.join(os.tmpdir(), `voice-hub-stt-trace-${process.pid}-${Date.now()}-${traceText ? 'text' : 'meta'}.json`);
  const child = spawn(process.execPath, ['-r', './env.js', 'hub.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      LOCAL_DB_PATH: dbPath,
      STT_FAKE_TEXT: 'trace transcript full text',
      VOICE_HUB_STT_TRACE: '1',
      VOICE_HUB_STT_TRACE_TEXT: traceText ? '1' : '0',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => { stdout += chunk.toString('utf8'); });
  child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });

  try {
    await waitForHealth(baseUrl);
    const created = await requestJson(baseUrl, '/api/rooms', {
      method: 'POST',
      body: JSON.stringify({ title: 'stt trace smoke' }),
    });
    const roomId = created.room.id;
    const key = created.browserKey;
    const sttPath = `/api/rooms/${encodeURIComponent(roomId)}/stt/chunks?key=${encodeURIComponent(key)}`;
    const audio = Buffer.from('trace audio bytes').toString('base64');

    await requestJson(baseUrl, sttPath, {
      method: 'POST',
      body: JSON.stringify({ turnId: 'trace-turn', event: 'start', mode: 'dictation' }),
    });
    await requestJson(baseUrl, sttPath, {
      method: 'POST',
      body: JSON.stringify({ turnId: 'trace-turn', audio, final: false, mode: 'dictation' }),
    });
    await requestJson(baseUrl, sttPath, {
      method: 'POST',
      body: JSON.stringify({ turnId: 'trace-turn', final: true, publish: false, mode: 'dictation' }),
    });
    await requestJson(baseUrl, sttPath, {
      method: 'POST',
      body: JSON.stringify({ turnId: 'trace-turn', event: 'stop', mode: 'dictation', reason: 'test_stop' }),
    });

    await sleep(100);
    assert.match(stdout, /\[stt\].*"event":"request"/, 'request trace missing');
    assert.match(stdout, /\[stt\].*"event":"activity".*"eventType":"stt_start"/, 'start activity trace missing');
    assert.match(stdout, /\[stt\].*"event":"chunk_decoded".*"chunkBytes":17/, 'chunk trace missing');
    assert.match(stdout, /\[stt\].*"event":"finalize".*"source":"fake".*"textLength":26/, 'fake finalize trace missing');
    assert.match(stdout, /\[stt\].*"event":"publish_skipped"/, 'publish skipped trace missing');
    if (traceText) {
      assert.match(stdout, /"transcript":"trace transcript full text"/, 'full transcript trace missing');
    } else {
      assert.doesNotMatch(stdout, /"transcript":"trace transcript full text"/, 'full transcript must require opt-in');
    }
    return { stdout, stderr };
  } finally {
    child.kill('SIGTERM');
    await new Promise((resolve) => child.once('close', resolve));
    if (stderr) process.stderr.write(stderr);
  }
}

async function runProviderErrorTraceScenario() {
  const port = 7400 + Math.floor(Math.random() * 900);
  const baseUrl = `http://127.0.0.1:${port}`;
  const dbPath = path.join(os.tmpdir(), `voice-hub-stt-trace-provider-${process.pid}-${Date.now()}.json`);
  const child = spawn(process.execPath, ['-r', './env.js', 'hub.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      LOCAL_DB_PATH: dbPath,
      STT_PROVIDER: 'groq',
      STT_FAKE_TEXT: '',
      GROQ_API_KEY: '',
      OPENAI_API_KEY: '',
      GEMINI_API_KEY: '',
      VOICE_HUB_STT_TRACE: '1',
      VOICE_HUB_STT_TRACE_TEXT: '0',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => { stdout += chunk.toString('utf8'); });
  child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });

  try {
    await waitForHealth(baseUrl);
    const created = await requestJson(baseUrl, '/api/rooms', {
      method: 'POST',
      body: JSON.stringify({ title: 'stt trace provider smoke' }),
    });
    const roomId = created.room.id;
    const key = created.browserKey;
    const sttPath = `/api/rooms/${encodeURIComponent(roomId)}/stt/chunks?key=${encodeURIComponent(key)}`;
    const audio = Buffer.from('provider trace audio').toString('base64');

    await requestJson(baseUrl, sttPath, {
      method: 'POST',
      body: JSON.stringify({ turnId: 'provider-trace-turn', audio, final: false, mode: 'dictation' }),
    });
    const finalAttempt = await request(baseUrl, sttPath, {
      method: 'POST',
      body: JSON.stringify({ turnId: 'provider-trace-turn', final: true, publish: false, mode: 'dictation' }),
    });
    assert.strictEqual(finalAttempt.res.status, 400, 'provider error scenario should fail finalization');

    await sleep(100);
    assert.match(stdout, /\[stt\].*"event":"transcribe_start".*"provider":"groq".*"hasKey":false/, 'provider transcribe start trace missing');
    assert.match(stderr, /\[stt\].*"event":"request_error".*"GROQ_API_KEY not set"/, 'provider error trace missing');
    return { stdout, stderr };
  } finally {
    child.kill('SIGTERM');
    await new Promise((resolve) => child.once('close', resolve));
    if (stderr) process.stderr.write(stderr);
  }
}

async function main() {
  await runTraceScenario({ traceText: false });
  await runTraceScenario({ traceText: true });
  await runProviderErrorTraceScenario();
  console.log('STT trace smoke passed');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
