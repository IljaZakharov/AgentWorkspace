const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const http = require('node:http');
const path = require('node:path');
const ROOT = path.resolve(__dirname, '..', '..');

const bridge = path.join(ROOT, 'public', 'agent-bridge.js');

function run(env) {
  return spawnSync(process.execPath, [bridge], {
    cwd: ROOT,
    env: { ...process.env, ...env, AGENT_WORKSPACE_LINK: 'http://127.0.0.1:9/agent?room=test&key=test-key&agent=check' },
    encoding: 'utf8',
  });
}

function runAsync(env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [bridge], {
      cwd: ROOT,
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk.toString('utf8'); });
    child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
    child.on('close', (status) => resolve({ status, stdout, stderr }));
  });
}

{
  const result = run({ BRIDGE_ADAPTER: 'codex', BRIDGE_SETUP_CHECK: '1', BRIDGE_CLI_COMMAND: process.execPath, BRIDGE_CLI_ARGS: '--version' });
  assert.equal(result.status, 0, result.stderr);
  const payload = JSON.parse(result.stdout.trim());
  assert.equal(payload.type, 'bridge_setup_check');
  assert.equal(payload.status, 'ok');
  assert.equal(payload.adapter, 'codex');
}

{
  const result = run({ BRIDGE_ADAPTER: 'claude-code', BRIDGE_SETUP_CHECK: '1', BRIDGE_CLI_COMMAND: 'definitely-missing-voice-hub-cli' });
  assert.equal(result.status, 2);
  const payload = JSON.parse(result.stderr.trim());
  assert.equal(payload.type, 'bridge_setup_needed');
  assert.equal(payload.status, 'setup-needed');
  assert.equal(payload.adapter, 'claude-code');
}

(async () => {
  const posts = [];
  const server = http.createServer((req, res) => {
    if (req.method === 'POST' && req.url.startsWith('/api/rooms/test/agent-status')) {
      let body = '';
      req.on('data', (chunk) => { body += chunk.toString('utf8'); });
      req.on('end', () => {
        posts.push(JSON.parse(body));
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, participant: { id: 'agent-check' } }));
      });
      return;
    }
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: false }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    const result = await runAsync({
      AGENT_WORKSPACE_LINK: `http://127.0.0.1:${port}/agent?room=test&key=test-key&agent=check`,
      BRIDGE_ADAPTER: 'codex',
      BRIDGE_SETUP_CHECK: '1',
      BRIDGE_SETUP_CHECK_POST: '1',
      BRIDGE_CLI_COMMAND: 'definitely-missing-voice-hub-cli',
    });
    assert.equal(result.status, 2);
    const payload = JSON.parse(result.stderr.trim().split(/\r?\n/).pop());
    assert.equal(payload.type, 'bridge_setup_needed');
    assert.equal(posts.length, 1);
    assert.equal(posts[0].status, 'setup-needed');
    assert.equal(posts[0].setupCheck, 'setup-needed');
    assert.equal(posts[0].adapter, 'codex');
    assert.match(posts[0].error, /definitely-missing-voice-hub-cli/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
