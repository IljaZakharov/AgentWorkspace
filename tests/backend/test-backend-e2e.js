#!/usr/bin/env node
require('../../env.js');

const WebSocket = require('ws');
const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '..', '..');
const { spawn } = require('child_process');

const ROOM_ID = process.env.E2E_ROOM_ID || `e2e-${Date.now()}`;
const SERVER_URL = process.env.SERVER_URL || `ws://127.0.0.1:${process.env.PORT || 3456}/ws/${ROOM_ID}`;
const AUDIO_FIXTURE = process.env.AUDIO_FIXTURE || path.join(ROOT, 'test_tts_ru.wav');
const TIMEOUT_MS = Number(process.env.TIMEOUT_MS || 180000);
const SPAWN_AGENT = process.env.E2E_SPAWN_AGENT !== '0';
const MODE = (process.env.E2E_VOICE_MODE || 'fast').toLowerCase();
const FAST_MODEL = process.env.E2E_FAST_MODEL || 'gemini-2.5-flash';
const FAST_BACKEND = process.env.E2E_FAST_BACKEND || "gateway";
const TEXT_PROMPT = process.env.E2E_TEXT_PROMPT || '';
const EXPECT_CHUNKS = process.env.E2E_EXPECT_CHUNKS !== '0';

function wait(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }
function now() { return Date.now(); }

function startIsolatedAgent() {
  if (!SPAWN_AGENT) return null;
  const agentEnv = {
    ...process.env,
    HUB_URL: SERVER_URL,
    HERMES_SESSION_ID: process.env.E2E_HERMES_SESSION_ID || `avatar-e2e-${ROOM_ID}`,
    HERMES_SESSION_KEY: process.env.E2E_HERMES_SESSION_KEY || '',
  };
  const child = spawn(process.execPath, ['-r', './env.js', 'agent.js'], {
    cwd: ROOT,
    env: agentEnv,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (chunk) => process.stdout.write(`[agent:${ROOM_ID}] ${chunk}`));
  child.stderr.on('data', (chunk) => process.stderr.write(`[agent:${ROOM_ID}:err] ${chunk}`));
  return child;
}

async function main() {
  const audio = fs.existsSync(AUDIO_FIXTURE) ? fs.readFileSync(AUDIO_FIXTURE) : null;
  if (!TEXT_PROMPT && !audio) throw new Error(`No AUDIO_FIXTURE: ${AUDIO_FIXTURE}`);

  const state = {
    connected:false, transcript:null, response:null, responseChars:0,
    audioBytes:0, audioChunks:0, finalAudio:false, engine:null, errors:[], timings:[], phases:{},
  };
  const started = now();
  let agent = null;

  console.log('Backend E2E latency');
  console.log(JSON.stringify({ room: ROOM_ID, server: SERVER_URL, mode: MODE, fastBackend: FAST_BACKEND, fastModel: FAST_MODEL, textPrompt: TEXT_PROMPT || null, fixture: audio ? `${AUDIO_FIXTURE} ${audio.length} bytes` : null, spawnAgent: SPAWN_AGENT }, null, 2));

  try {
    agent = startIsolatedAgent();
    if (agent) await wait(1200);

    const ws = new WebSocket(SERVER_URL);
    await new Promise((resolve) => {
      const timer = setTimeout(() => {
        state.errors.push('timeout ' + TIMEOUT_MS + 'ms');
        try { ws.close(); } catch {}
        resolve();
      }, TIMEOUT_MS);

      ws.on('open', () => {
        state.connected = true;
        console.log('OK websocket connected');
        ws.send(JSON.stringify({ type:"config", voiceMode: MODE, fastBackend: FAST_BACKEND, fastModel: FAST_MODEL }));
        // Give the agent time to receive/apply the config before sending the turn.
        setTimeout(() => {
          if (TEXT_PROMPT) ws.send(JSON.stringify({ type:'text', text: TEXT_PROMPT }));
          else ws.send(JSON.stringify({ type:'audio', role:'user', source:'e2e', audio: audio.toString('base64'), format:'wav' }));
        }, Number(process.env.E2E_SEND_DELAY_MS || 900));
      });

      ws.on('message', (buf) => {
        const msg = JSON.parse(buf.toString());
        if (msg.type === 'mode') console.log('OK mode:', msg.voiceMode, msg.model || msg.fastModel || '');
        if (msg.type === 'thinking') {
          state.phases[msg.phase] = state.phases[msg.phase] || now() - started;
          console.log('.. thinking', msg.phase || '');
        }
        if (msg.type === 'timing') {
          state.timings.push(msg);
          console.log('OK timing:', JSON.stringify(msg));
        }
        if (msg.type === 'transcript') { state.transcript = msg.text; console.log('OK transcript:', msg.text); }
        if (msg.type === 'response') { state.response = msg.text; state.responseChars = msg.text.length; console.log('OK response:', msg.text); }
        if (msg.type === 'speaking') console.log('.. speaking');
        if (msg.type === 'audio') {
          if (msg.role && msg.role !== 'assistant') return;
          const bytes = Buffer.from(msg.audio, 'base64').length;
          state.audioBytes += bytes;
          state.audioChunks += 1;
          state.finalAudio = msg.final !== false;
          state.engine = msg.engine;
          fs.writeFileSync(path.join(ROOT, `backend-e2e-output-${ROOM_ID}-${state.audioChunks}.mp3`), Buffer.from(msg.audio, 'base64'));
          console.log('OK audio chunk:', JSON.stringify({ bytes, chunkIndex: msg.chunkIndex, chunkCount: msg.chunkCount, final: msg.final, engine: msg.engine }));
          if (msg.final !== false) { clearTimeout(timer); ws.close(); resolve(); }
        }
        if (msg.type === 'error') { state.errors.push(msg.message); console.log('ERROR:', msg.message); }
      });

      ws.on('error', (e) => { state.errors.push(e.message); clearTimeout(timer); resolve(); });
      ws.on('close', () => { clearTimeout(timer); resolve(); });
    });
  } finally {
    if (agent && agent.exitCode === null) {
      agent.kill('SIGTERM');
      setTimeout(() => { if (agent.exitCode === null) agent.kill('SIGKILL'); }, 2000).unref();
    }
  }

  const report = { ok: false, room: ROOM_ID, latencyMs: now()-started, ...state };
  report.ok = state.connected && state.response && state.audioBytes > 1000 && state.finalAudio && state.errors.length === 0;
  if (!TEXT_PROMPT) report.ok = report.ok && Boolean(state.transcript);
  if (EXPECT_CHUNKS) report.ok = report.ok && state.audioChunks >= 1;
  console.log('Report:', JSON.stringify(report, null, 2));
  process.exit(report.ok ? 0 : 1);
}

main().catch(e => { console.error(e); process.exit(1); });
