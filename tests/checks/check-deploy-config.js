#!/usr/bin/env node
require('../../env.js');

function numberEnv(...names) {
  for (const name of names) {
    const value = Number(process.env[name]);
    if (Number.isFinite(value) && value > 0) return value;
  }
  return 1;
}

function present(name) {
  return Boolean(String(process.env[name] || '').trim());
}

function main() {
  const errors = [];
  const warnings = [];
  const replicas = numberEnv('RAILWAY_REPLICA_COUNT', 'RAILWAY_REPLICAS', 'EXPECTED_REPLICAS');
  const roomStateBackend = process.env.ROOM_STATE_BACKEND || 'local-json';
  const sharedRoomStateReady = process.env.SHARED_ROOM_STATE_READY === '1';
  const production = process.env.NODE_ENV === 'production' || process.env.RAILWAY_ENVIRONMENT_NAME === 'production';

  if (replicas > 1 && (!sharedRoomStateReady || roomStateBackend === 'local-json')) {
    errors.push(`replicas=${replicas} requires shared room state; current ROOM_STATE_BACKEND=${roomStateBackend}, SHARED_ROOM_STATE_READY=${sharedRoomStateReady ? '1' : '0'}`);
  }

  if (production) {
    for (const name of ['R2_BUCKET', 'R2_ENDPOINT', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY']) {
      if (!present(name)) errors.push(`production requires ${name} for direct object storage`);
    }
    if (process.env.LINK_PREVIEW_ALLOW_PRIVATE === '1') {
      errors.push('production must not set LINK_PREVIEW_ALLOW_PRIVATE=1');
    }
    if (roomStateBackend === 'local-json') {
      warnings.push('production with ROOM_STATE_BACKEND=local-json is single-replica only');
    }
  }

  const result = {
    ok: errors.length === 0,
    replicas,
    production,
    roomStateBackend,
    sharedRoomStateReady,
    r2Configured: ['R2_BUCKET', 'R2_ENDPOINT', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY'].every(present),
    errors,
    warnings,
  };
  console.log(JSON.stringify(result, null, 2));
  if (errors.length) process.exit(1);
}

main();
