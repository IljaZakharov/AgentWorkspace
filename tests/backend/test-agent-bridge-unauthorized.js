const assert = require('assert');
const http = require('http');
const path = require('path');
const ROOT = path.resolve(__dirname, '..', '..');
const { spawn } = require('child_process');

async function main() {
  const requests = [];
  const server = http.createServer((req, res) => {
    requests.push(req.url);
    res.writeHead(401, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: false, error: 'agent room key required', code: 'UNAUTHORIZED' }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const link = `http://127.0.0.1:${port}/?room=room-1&key=bad-agent-key&type=echo&agent=Smoke`;
  const child = spawn(process.execPath, ['public/agent-bridge.js', link], {
    cwd: ROOT,
    env: { ...process.env, BRIDGE_POLL_MS: '200' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => { stdout += chunk.toString('utf8'); });
  child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });

  const result = await Promise.race([
    new Promise((resolve) => child.on('close', (code) => resolve({ code }))),
    new Promise((_, reject) => setTimeout(() => reject(new Error('agent bridge did not stop after unauthorized room API response')), 2500)),
  ]).finally(() => server.close());

  assert.strictEqual(result.code, 1, `expected unauthorized bridge to exit 1, stdout=${stdout}, stderr=${stderr}`);
  assert.match(stderr, /"type":"bridge_unauthorized"/, 'bridge should log explicit bridge_unauthorized status');
  assert.ok(requests.length <= 2, `unauthorized bridge should not poll forever; requests=${requests.length}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
