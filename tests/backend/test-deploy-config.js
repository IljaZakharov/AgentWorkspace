#!/usr/bin/env node
const assert = require('assert');
const { spawnSync } = require('child_process');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const SCRIPT = path.join(ROOT, 'tests', 'checks', 'check-deploy-config.js');

function run(env) {
  return spawnSync(process.execPath, [SCRIPT], {
    cwd: ROOT,
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      ...env,
    },
    encoding: 'utf8',
  });
}

function parse(stdout) {
  return JSON.parse(stdout);
}

const single = run({
  NODE_ENV: 'development',
  ROOM_STATE_BACKEND: 'local-json',
  EXPECTED_REPLICAS: '1',
});
assert.strictEqual(single.status, 0, single.stderr || single.stdout);
assert.strictEqual(parse(single.stdout).ok, true);

const unsafeReplica = run({
  NODE_ENV: 'development',
  ROOM_STATE_BACKEND: 'local-json',
  EXPECTED_REPLICAS: '2',
});
assert.notStrictEqual(unsafeReplica.status, 0);
assert.match(parse(unsafeReplica.stdout).errors.join('\n'), /shared room state/i);

const sharedReplica = run({
  NODE_ENV: 'development',
  ROOM_STATE_BACKEND: 'postgres',
  SHARED_ROOM_STATE_READY: '1',
  EXPECTED_REPLICAS: '3',
});
assert.strictEqual(sharedReplica.status, 0, sharedReplica.stderr || sharedReplica.stdout);
assert.strictEqual(parse(sharedReplica.stdout).sharedRoomStateReady, true);

const productionMissingR2 = run({
  NODE_ENV: 'production',
  ROOM_STATE_BACKEND: 'local-json',
  EXPECTED_REPLICAS: '1',
});
assert.notStrictEqual(productionMissingR2.status, 0);
assert.match(parse(productionMissingR2.stdout).errors.join('\n'), /R2_BUCKET/);

console.log('Deploy config smoke passed');
