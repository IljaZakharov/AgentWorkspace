#!/usr/bin/env node
require('../../env.js');

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { synthesize, synthesizeMiniMax } = require('../../tts');
const { transcribe, getSttConfig } = require('../../stt');

const TEXT = process.env.STT_SMOKE_TEXT || 'Smoke test. The blue canvas opens quickly.';
const EXPECT = (process.env.STT_SMOKE_EXPECT || 'smoke,blue,canvas')
  .split(',')
  .map((part) => part.trim().toLowerCase())
  .filter(Boolean);
const FIXTURE = process.env.STT_SMOKE_FIXTURE || '';
const REQUIRE_GENERATED = process.env.STT_SMOKE_REQUIRE_GENERATED === '1';
const OUT_DIR = process.env.STT_SMOKE_OUT_DIR || os.tmpdir();

function normalize(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-zа-яё0-9\s]+/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extensionForEngine(engine) {
  if (engine === 'minimax') return 'mp3';
  return 'wav';
}

async function generateAudio() {
  if (FIXTURE) {
    return {
      audio: fs.readFileSync(FIXTURE),
      filename: FIXTURE,
      engine: 'fixture',
    };
  }

  if (process.env.MINIMAX_API_KEY) {
    const audio = await synthesizeMiniMax(TEXT);
    const filename = path.join(OUT_DIR, `voice-hub-stt-smoke-${Date.now()}.mp3`);
    fs.writeFileSync(filename, audio);
    return { audio, filename, engine: 'minimax' };
  }

  if (REQUIRE_GENERATED) throw new Error('MINIMAX_API_KEY is required for generated STT smoke audio');

  const fallback = path.join(ROOT, 'test_tts_en.wav');
  if (!fs.existsSync(fallback)) {
    const { audio, engine } = await synthesize(TEXT);
    const filename = path.join(OUT_DIR, `voice-hub-stt-smoke-${Date.now()}.${extensionForEngine(engine)}`);
    fs.writeFileSync(filename, audio);
    return { audio, filename, engine };
  }
  return {
    audio: fs.readFileSync(fallback),
    filename: fallback,
    engine: 'fixture',
  };
}

async function main() {
  const config = getSttConfig();
  console.log('STT config:', JSON.stringify(config));
  assert.ok(config.hasKey, `${config.provider} STT key is not configured`);

  let generated;
  try {
    generated = await generateAudio();
  } catch (error) {
    if (process.env.MINIMAX_API_KEY && !REQUIRE_GENERATED) {
      console.warn(`MiniMax generation failed, trying generic synthesize fallback: ${error.message}`);
      const { audio, engine } = await synthesize(TEXT);
      const filename = path.join(OUT_DIR, `voice-hub-stt-smoke-${Date.now()}.${extensionForEngine(engine)}`);
      fs.writeFileSync(filename, audio);
      generated = { audio, filename, engine };
    } else {
      throw error;
    }
  }

  console.log('Audio:', JSON.stringify({
    engine: generated.engine,
    bytes: generated.audio.length,
    filename: generated.filename,
  }));

  const started = Date.now();
  const result = await transcribe(generated.audio, generated.filename, {
    language: process.env.STT_SMOKE_LANGUAGE || 'en',
    prompt: process.env.STT_SMOKE_PROMPT || 'This is a short smoke test for an agent workspace voice feature.',
  });

  const elapsedMs = Date.now() - started;
  console.log('Transcript:', JSON.stringify({
    provider: result.provider,
    model: result.model,
    language: result.language,
    elapsedMs,
    text: result.text,
  }, null, 2));

  const normalized = normalize(result.text);
  const missing = EXPECT.filter((term) => !normalized.includes(normalize(term)));
  assert.strictEqual(missing.length, 0, `transcript missing expected term(s): ${missing.join(', ')}`);

  console.log('STT smoke passed');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
