#!/usr/bin/env node
/**
 * End-to-end test for Voice Chat pipeline:
 * 1. Generate test audio via Piper TTS ("Привет, как дела?")
 * 2. Connect via WebSocket
 * 3. Send audio → server does STT → LLM → TTS → returns audio
 * 4. Verify each step works
 */

const WebSocket = require('ws');
const { synthesizePiper } = require('../../tts');
const fs = require('fs');
const path = require('path');

const SERVER_URL = process.env.SERVER_URL || 'ws://127.0.0.1:3456/ws/default';
const TEST_PHRASES = [
  { text: 'Привет, как дела?', lang: 'ru', desc: 'Russian greeting' },
  { text: 'Hello, how are you?', lang: 'en', desc: 'English greeting' },
];

async function runTest() {
  console.log('🧪 Voice Chat E2E Test\n');

  // Step 0: Prepare test audio
  console.log('📢 Step 0: Preparing test audio...');
  let testAudio;
  const samplePath = path.join(ROOT, 'test_tts_ru.wav');
  if (fs.existsSync(samplePath)) {
    testAudio = fs.readFileSync(samplePath);
    console.log(`   ✅ Loaded fixture ${samplePath} (${testAudio.length} bytes)\n`);
  } else {
    try {
      testAudio = await synthesizePiper('Привет, как дела?');
      console.log(`   ✅ Generated ${testAudio.length} bytes of WAV audio\n`);
    } catch (e) {
      console.error(`   ❌ No fixture and Piper TTS failed: ${e.message}`);
      process.exit(1);
    }
  }

  // Step 1: Connect WebSocket
  console.log('🔌 Step 1: Connecting to server...');
  const ws = new WebSocket(SERVER_URL);

  const results = {
    connected: false,
    transcript: null,
    response: null,
    audioReceived: false,
    audioSize: 0,
    engine: null,
    errors: [],
    latencyMs: 0,
  };

  const startTime = Date.now();

  return new Promise((resolve) => {
    const timeout = setTimeout(() => {
      console.error('   ❌ Test timed out after 60s');
      ws.close();
      resolve(results);
    }, 60000);

    ws.on('open', () => {
      results.connected = true;
      console.log('   ✅ Connected\n');

      // Step 2: Send audio
      console.log('🎤 Step 2: Sending audio for STT → LLM → TTS...');
      ws.send(JSON.stringify({
        type: 'audio',
        audio: testAudio.toString('base64'),
        format: 'wav',
      }));
    });

    ws.on('message', (data) => {
      const msg = JSON.parse(data.toString());

      switch (msg.type) {
        case 'thinking':
          console.log('   🔄 Server processing...');
          break;

        case 'transcript':
          results.transcript = msg.text;
          console.log(`   📝 STT transcript: "${msg.text}"`);
          break;

        case 'response':
          results.response = msg.text;
          console.log(`   💬 LLM response: "${msg.text}"`);
          break;

        case 'speaking':
          console.log('   🔊 TTS generating...');
          break;

        case 'audio':
          results.audioReceived = true;
          results.audioSize = Buffer.from(msg.audio, 'base64').length;
          results.engine = msg.engine;
          results.latencyMs = Date.now() - startTime;
          console.log(`   🎵 Audio received: ${results.audioSize} bytes (${msg.engine} engine)`);

          // Save output for manual inspection
          const outPath = path.join(ROOT, 'test-output.wav');
          fs.writeFileSync(outPath, Buffer.from(msg.audio, 'base64'));
          console.log(`   💾 Saved to ${outPath}\n`);

          // Test complete!
          clearTimeout(timeout);
          printReport(results);
          ws.close();
          resolve(results);
          break;

        case 'error':
          results.errors.push(msg.message);
          console.error(`   ❌ Error: ${msg.message}`);
          break;
      }
    });

    ws.on('error', (err) => {
      console.error(`   ❌ WebSocket error: ${err.message}`);
      results.errors.push(err.message);
      clearTimeout(timeout);
      resolve(results);
    });

    ws.on('close', () => {
      clearTimeout(timeout);
      resolve(results);
    });
  });
}

function printReport(r) {
  console.log('═══════════════════════════════════════');
  console.log('📊 E2E Test Report');
  console.log('═══════════════════════════════════════');
  console.log(`  WebSocket:  ${r.connected ? '✅' : '❌'}`);
  console.log(`  STT:        ${r.transcript ? '✅ ' + r.transcript : '❌'}`);
  console.log(`  LLM:        ${r.response ? '✅ (got response)' : '❌'}`);
  console.log(`  TTS:        ${r.audioReceived ? `✅ ${r.audioSize} bytes (${r.engine})` : '❌'}`);
  console.log(`  Latency:    ${r.latencyMs}ms total`);
  console.log(`  Errors:     ${r.errors.length === 0 ? 'none' : r.errors.join(', ')}`);
  console.log('═══════════════════════════════════════');

  const allPass = r.connected && r.transcript && r.response && r.audioReceived && r.errors.length === 0;
  console.log(`\n${allPass ? '🎉 ALL TESTS PASSED!' : '⚠️  SOME TESTS FAILED'}\n`);
}

// Also test direct text input
async function testTextInput() {
  console.log('\n🧪 Bonus: Direct text input test...');
  const ws = new WebSocket(SERVER_URL);

  return new Promise((resolve) => {
    const timeout = setTimeout(() => { ws.close(); resolve(false); }, 30000);

    ws.on('open', () => {
      ws.send(JSON.stringify({ type: 'text', text: 'Hello Koa! Say one word.' }));
    });

    let gotAudio = false;
    ws.on('message', (data) => {
      const msg = JSON.parse(data.toString());
      if (msg.type === 'response') console.log(`   💬 Text response: "${msg.text}"`);
      if (msg.type === 'audio') {
        gotAudio = true;
        const size = Buffer.from(msg.audio, 'base64').length;
        console.log(`   🎵 Text→TTS audio: ${size} bytes (${msg.engine})`);
        clearTimeout(timeout);
        ws.close();
        resolve(true);
      }
      if (msg.type === 'error') {
        console.error(`   ❌ ${msg.message}`);
        clearTimeout(timeout);
        ws.close();
        resolve(false);
      }
    });
  });
}

(async () => {
  const results = await runTest();
  await testTextInput();

  process.exit(results.audioReceived && results.errors.length === 0 ? 0 : 1);
})();
