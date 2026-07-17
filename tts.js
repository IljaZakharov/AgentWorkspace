/**
 * TTS module — Piper TTS (local, free) with OpenAI TTS fallback
 *
 * Usage:
 *   const { synthesize } = require('./tts');
 *   const wavBuffer = await synthesize('Привет, как дела?');
 *   // Returns a Buffer of WAV audio
 */

const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');

const MINIMAX_TTS_URL = process.env.MINIMAX_TTS_URL || 'https://api.minimax.io/v1/t2a_v2';
const MINIMAX_TTS_MODEL = process.env.MINIMAX_TTS_MODEL || 'speech-2.8-hd';
const MINIMAX_TTS_VOICE_ID = process.env.MINIMAX_TTS_VOICE_ID || 'female-shaonv';

const MODELS_DIR = path.join(__dirname, 'models');
const PIPER_VENV = path.join(__dirname, 'venv');
const PIPER_BIN = path.join(PIPER_VENV, 'bin', 'piper');

// Language detection: simple heuristic — if text contains Cyrillic, use Russian model
const CYRILLIC_RE = /[\u0400-\u04FF]/;

const VOICE_MAP = {
  ru: {
    model: path.join(MODELS_DIR, 'ru_RU-irina-medium.onnx'),
    config: path.join(MODELS_DIR, 'ru_RU-irina-medium.onnx.json'),
    speaker: null,
  },
  en: {
    model: path.join(MODELS_DIR, 'en_US-amy-medium.onnx'),
    config: path.join(MODELS_DIR, 'en_US-amy-medium.onnx.json'),
    speaker: null,
  },
};

/**
 * Detect language from text (simple heuristic)
 */
function detectLang(text) {
  // Count Cyrillic vs Latin characters
  const cyrillic = (text.match(/[\u0400-\u04FF]/g) || []).length;
  const latin = (text.match(/[a-zA-Z]/g) || []).length;
  return cyrillic > latin ? 'ru' : 'en';
}

/**
 * Synthesize text to WAV audio using Piper TTS
 * @param {string} text - Text to synthesize
 * @param {object} opts - Options
 * @param {string} opts.lang - Force language ('ru' or 'en'), auto-detected if omitted
 * @param {number} opts.lengthScale - Speed (1.0 = normal, <1 = faster, >1 = slower)
 * @param {number} opts.sentenceSilence - Silence between sentences in seconds
 * @returns {Promise<Buffer>} WAV audio buffer
 */
async function synthesizePiper(text, opts = {}) {
  const lang = opts.lang || detectLang(text);
  const voice = VOICE_MAP[lang] || VOICE_MAP.en;
  const lengthScale = opts.lengthScale || 1.0;
  const sentenceSilence = opts.sentenceSilence ?? 0.2;

  // Use temp file for output (piper writes to stdout or file)
  const tmpFile = path.join(os.tmpdir(), `piper-${Date.now()}-${Math.random().toString(36).slice(2)}.wav`);

  return new Promise((resolve, reject) => {
    const args = [
      '--model', voice.model,
      '--output_file', tmpFile,
      '--length_scale', String(lengthScale),
      '--sentence_silence', String(sentenceSilence),
    ];

    if (voice.speaker !== null) {
      args.push('--speaker', String(voice.speaker));
    }

    const proc = spawn(PIPER_BIN, args, {
      env: { ...process.env, PATH: `${path.join(PIPER_VENV, 'bin')}:${process.env.PATH}` },
    });

    let stderr = '';
    proc.stderr.on('data', (d) => { stderr += d.toString(); });

    proc.on('error', (err) => {
      reject(new Error(`Piper spawn error: ${err.message}`));
    });

    proc.on('close', (code) => {
      if (code !== 0) {
        // Clean up temp file
        try { fs.unlinkSync(tmpFile); } catch {}
        reject(new Error(`Piper exited with code ${code}: ${stderr}`));
        return;
      }

      try {
        const wavData = fs.readFileSync(tmpFile);
        fs.unlinkSync(tmpFile);
        resolve(wavData);
      } catch (err) {
        reject(new Error(`Failed to read Piper output: ${err.message}`));
      }
    });

    // Send text via stdin
    proc.stdin.write(text);
    proc.stdin.end();
  });
}

/**
 * MiniMax TTS — paid/cloud, good quality voices.
 * Defaults to female-shaonv (soft female voice).
 */
async function synthesizeMiniMax(text, opts = {}) {
  const apiKey = process.env.MINIMAX_API_KEY;
  if (!apiKey) throw new Error('MINIMAX_API_KEY not set');

  const resp = await fetch(MINIMAX_TTS_URL, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: opts.model || MINIMAX_TTS_MODEL,
      text,
      stream: false,
      language_boost: opts.language_boost || 'auto',
      output_format: 'hex',
      voice_setting: {
        voice_id: opts.voice_id || MINIMAX_TTS_VOICE_ID,
        speed: opts.speed || 1.05,
        vol: opts.vol || 1,
        pitch: opts.pitch || 0,
      },
      audio_setting: {
        sample_rate: 32000,
        bitrate: 128000,
        format: 'mp3',
        channel: 1,
      },
    }),
  });

  const contentType = resp.headers.get('content-type') || '';
  const data = Buffer.from(await resp.arrayBuffer());

  if (!resp.ok) {
    throw new Error(`MiniMax TTS HTTP ${resp.status}: ${data.toString('utf8').slice(0, 500)}`);
  }

  if (contentType.includes('audio/')) {
    return data;
  }

  let json;
  try {
    json = JSON.parse(data.toString('utf8'));
  } catch (e) {
    throw new Error(`MiniMax TTS returned unexpected content-type ${contentType}`);
  }

  const statusCode = json?.base_resp?.status_code;
  if (statusCode !== undefined && statusCode !== 0) {
    throw new Error(`MiniMax TTS API error ${statusCode}: ${json?.base_resp?.status_msg || 'unknown'}`);
  }

  const hexAudio = json?.data?.audio;
  if (!hexAudio) throw new Error('MiniMax TTS returned no audio');
  return Buffer.from(hexAudio, 'hex');
}

/**
 * OpenAI TTS fallback (requires OPENAI_API_KEY env var)
 * Uses tts-1 model, alloy voice
 */
async function synthesizeOpenAI(text, opts = {}) {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) throw new Error('OPENAI_API_KEY not set — cannot use OpenAI TTS fallback');

  const voice = opts.voice || 'alloy';
  const model = opts.model || 'tts-1';
  const speed = opts.speed || 1.0;

  const resp = await fetch('https://api.openai.com/v1/audio/speech', {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model,
      input: text,
      voice,
      response_format: 'wav',
      speed,
    }),
  });

  if (!resp.ok) {
    const body = await resp.text();
    throw new Error(`OpenAI TTS error ${resp.status}: ${body}`);
  }

  return Buffer.from(await resp.arrayBuffer());
}

/**
 * Main synthesize function — tries Piper first, falls back to OpenAI
 * @param {string} text - Text to synthesize
 * @param {object} opts - Options (passed to both engines)
 * @returns {Promise<{audio: Buffer, engine: string}>}
 */
async function synthesize(text, opts = {}) {
  const provider = process.env.TTS_PROVIDER || 'minimax';

  if (provider === 'minimax') {
    try {
      const audio = await synthesizeMiniMax(text, opts);
      return { audio, engine: 'minimax' };
    } catch (err) {
      console.warn(`MiniMax TTS failed: ${err.message}, trying Piper/OpenAI fallback...`);
    }
  }

  let piperError;

  // Try Piper first
  try {
    const audio = await synthesizePiper(text, opts);
    return { audio, engine: 'piper' };
  } catch (err) {
    piperError = err;
    console.warn(`Piper TTS failed: ${err.message}, trying OpenAI fallback...`);
  }

  // Fallback to OpenAI
  try {
    const audio = await synthesizeOpenAI(text, opts);
    return { audio, engine: 'openai' };
  } catch (openaiErr) {
    throw new Error(`All TTS engines failed. MiniMax/Piper/OpenAI. Piper: ${piperError.message}. OpenAI: ${openaiErr.message}`);
  }
}

module.exports = { synthesize, synthesizePiper, synthesizeOpenAI, synthesizeMiniMax, detectLang };
