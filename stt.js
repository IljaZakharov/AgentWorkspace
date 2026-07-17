/**
 * STT module — provider switcher.
 *
 * Providers:
 *   STT_PROVIDER=openai  -> OpenAI audio transcription
 *   STT_PROVIDER=wispr   -> Wispr/cloud OpenAI-compatible transcription endpoint
 *   STT_PROVIDER=gemini  -> Gemini AI Studio multimodal transcription
 *   STT_PROVIDER=groq    -> Groq Whisper (legacy/default fallback)
 *
 * Usage:
 *   const { transcribe } = require('./stt');
 *   const result = await transcribe(audioBuffer, 'audio.wav');
 */

const path = require('path');

const GROQ_API_URL = 'https://api.groq.com/openai/v1/audio/transcriptions';
const OPENAI_API_URL = 'https://api.openai.com/v1/audio/transcriptions';
const GROQ_MODEL = process.env.GROQ_STT_MODEL || 'whisper-large-v3';
const OPENAI_MODEL = process.env.OPENAI_STT_MODEL || 'gpt-4o-mini-transcribe';
const WISPR_MODEL = process.env.WISPR_STT_MODEL || process.env.WISPR_MODEL || 'whisper-1';
const GEMINI_MODEL = process.env.GEMINI_STT_MODEL || 'gemini-2.5-flash';

/**
 * Transcribe audio using the configured provider.
 * @param {Buffer} audioBuffer - Audio data (WAV, MP3, WEBM/Opus, etc.)
 * @param {string} filename - Original filename (for MIME type detection)
 * @param {object} opts
 * @param {string} opts.language - Language hint ('ru', 'en', etc.)
 * @param {string} opts.prompt - Prompt hint for better accuracy
 * @returns {Promise<{text: string, language: string, duration?: number, segments?: object[]}>}
 */
async function transcribe(audioBuffer, filename = 'audio.wav', opts = {}) {
  const provider = (process.env.STT_PROVIDER || (process.env.OPENAI_API_KEY ? 'openai' : (process.env.GEMINI_API_KEY ? 'gemini' : 'groq'))).toLowerCase();

  if (provider === 'openai' || provider === 'whisper') return transcribeOpenAI(audioBuffer, filename, opts);
  if (provider === 'wispr' || provider === 'wispr-cloud') return transcribeWispr(audioBuffer, filename, opts);
  if (provider === 'gemini') return transcribeGemini(audioBuffer, filename, opts);
  if (provider === 'groq') return transcribeGroq(audioBuffer, filename, opts);

  throw new Error(`Unsupported STT_PROVIDER: ${provider}`);
}

async function transcribeOpenAI(audioBuffer, filename = 'audio.wav', opts = {}) {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) throw new Error('OPENAI_API_KEY not set');

  const formData = new FormData();
  const blob = new Blob([audioBuffer], { type: getMimeType(filename) });
  formData.append('file', blob, filename);
  formData.append('model', OPENAI_MODEL);
  formData.append('response_format', 'json');

  if (opts.language) formData.append('language', opts.language);
  if (opts.prompt) formData.append('prompt', opts.prompt);

  const resp = await fetch(OPENAI_API_URL, {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${apiKey}` },
    body: formData,
  });

  const bodyText = await resp.text();
  if (!resp.ok) {
    throw new Error(`OpenAI STT error ${resp.status}: ${bodyText.slice(0, 800)}`);
  }

  let result;
  try {
    result = JSON.parse(bodyText);
  } catch (_) {
    result = { text: bodyText };
  }

  return {
    text: result.text || '',
    language: opts.language || result.language || 'auto',
    duration: result.duration,
    segments: result.segments,
    provider: 'openai',
    model: OPENAI_MODEL,
  };
}

async function transcribeWispr(audioBuffer, filename = 'audio.wav', opts = {}) {
  const apiUrl = process.env.WISPR_STT_URL || process.env.WISPR_API_URL || '';
  if (!apiUrl) throw new Error('WISPR_STT_URL not set');

  const formData = new FormData();
  const blob = new Blob([audioBuffer], { type: getMimeType(filename) });
  formData.append('file', blob, filename);
  formData.append('model', WISPR_MODEL);
  formData.append('response_format', 'json');

  if (opts.language) formData.append('language', opts.language);
  if (opts.prompt) formData.append('prompt', opts.prompt);

  const apiKey = process.env.WISPR_API_KEY || process.env.WISPR_STT_KEY || '';
  const resp = await fetch(apiUrl, {
    method: 'POST',
    headers: {
      ...(apiKey ? { Authorization: /^bearer\s+/i.test(apiKey) ? apiKey : `Bearer ${apiKey}` } : {}),
    },
    body: formData,
  });

  const bodyText = await resp.text();
  if (!resp.ok) {
    throw new Error(`Wispr STT error ${resp.status}: ${bodyText.slice(0, 800)}`);
  }

  let result;
  try {
    result = JSON.parse(bodyText);
  } catch (_) {
    result = { text: bodyText };
  }

  return {
    text: result.text || result.transcript || '',
    language: opts.language || result.language || 'auto',
    duration: result.duration,
    segments: result.segments,
    provider: 'wispr',
    model: WISPR_MODEL,
  };
}

async function transcribeGemini(audioBuffer, filename = 'audio.wav', opts = {}) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) throw new Error('GEMINI_API_KEY not set');

  const mimeType = getMimeType(filename);
  const langHint = opts.language ? ` The expected language is ${opts.language}.` : '';
  const promptHint = opts.prompt ? ` Context/hints: ${opts.prompt}` : '';
  const instruction = [
    'Transcribe the attached audio exactly.',
    'Return only the spoken text, with no markdown, no commentary, and no translation.',
    'If there is no clear speech, return an empty string.',
    langHint,
    promptHint,
  ].join(' ');

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(GEMINI_MODEL)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const resp = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{
        role: 'user',
        parts: [
          { text: instruction },
          {
            inline_data: {
              mime_type: mimeType,
              data: audioBuffer.toString('base64'),
            },
          },
        ],
      }],
      generationConfig: {
        temperature: 0,
        maxOutputTokens: 2048,
      },
    }),
  });

  const bodyText = await resp.text();
  if (!resp.ok) {
    throw new Error(`Gemini STT error ${resp.status}: ${bodyText.slice(0, 800)}`);
  }

  let json;
  try {
    json = JSON.parse(bodyText);
  } catch (e) {
    throw new Error(`Gemini STT returned non-JSON response: ${bodyText.slice(0, 300)}`);
  }

  const text = (json?.candidates?.[0]?.content?.parts || [])
    .map((p) => p.text || '')
    .join('')
    .trim();

  return {
    text,
    language: opts.language || 'auto',
    provider: 'gemini',
    model: GEMINI_MODEL,
  };
}

async function transcribeGroq(audioBuffer, filename = 'audio.wav', opts = {}) {
  const apiKey = process.env.GROQ_API_KEY;
  if (!apiKey) throw new Error('GROQ_API_KEY not set');

  const formData = new FormData();
  const blob = new Blob([audioBuffer], { type: getMimeType(filename) });
  formData.append('file', blob, filename);
  formData.append('model', GROQ_MODEL);
  formData.append('response_format', 'verbose_json');

  if (opts.language) formData.append('language', opts.language);
  if (opts.prompt) formData.append('prompt', opts.prompt);

  const resp = await fetch(GROQ_API_URL, {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${apiKey}` },
    body: formData,
  });

  if (!resp.ok) {
    const body = await resp.text();
    throw new Error(`Groq STT error ${resp.status}: ${body}`);
  }

  const result = await resp.json();
  return {
    text: result.text || '',
    language: result.language || 'unknown',
    duration: result.duration,
    segments: result.segments,
    provider: 'groq',
    model: GROQ_MODEL,
  };
}

function getMimeType(filename) {
  const ext = path.extname(filename).toLowerCase();
  const map = {
    '.wav': 'audio/wav',
    '.mp3': 'audio/mpeg',
    '.ogg': 'audio/ogg',
    '.webm': 'audio/webm',
    '.m4a': 'audio/mp4',
    '.flac': 'audio/flac',
  };
  return map[ext] || 'audio/wav';
}

function getSttConfig() {
  const provider = (process.env.STT_PROVIDER || (process.env.OPENAI_API_KEY ? 'openai' : (process.env.GEMINI_API_KEY ? 'gemini' : 'groq'))).toLowerCase();
  const isOpenAI = provider === 'openai' || provider === 'whisper';
  const isWispr = provider === 'wispr' || provider === 'wispr-cloud';
  return {
    provider,
    model: isOpenAI
      ? OPENAI_MODEL
      : (isWispr ? WISPR_MODEL : (provider === 'gemini' ? GEMINI_MODEL : GROQ_MODEL)),
    hasKey: isOpenAI
      ? Boolean(process.env.OPENAI_API_KEY)
      : (isWispr
        ? Boolean(process.env.WISPR_STT_URL || process.env.WISPR_API_URL)
        : (provider === 'gemini' ? Boolean(process.env.GEMINI_API_KEY) : Boolean(process.env.GROQ_API_KEY))),
  };
}

module.exports = { transcribe, transcribeOpenAI, transcribeWispr, transcribeGemini, transcribeGroq, getSttConfig };
