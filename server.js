/**
 * Voice Chat Server — WebSocket bridge
 *
 * Flow: Browser mic → WebSocket → Groq STT → LLM → Piper TTS → WebSocket → Browser
 *
 * Supports two LLM backends:
 *   1. OpenClaw Gateway (preferred) — full Koa context, skills, memory
 *   2. Direct Anthropic API (fallback) — basic Claude, no Koa context
 *
 * Set LLM_BACKEND=gateway (default) or LLM_BACKEND=anthropic
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');
const { transcribe } = require('./stt');
const { synthesize } = require('./tts');

// --- Config ---
const PORT = process.env.PORT || 3456;
const LLM_BACKEND = process.env.LLM_BACKEND || 'gateway';

// Gateway config
const GATEWAY_URL = process.env.GATEWAY_URL || 'http://localhost:18789/v1/chat/completions';
const GATEWAY_TOKEN = process.env.GATEWAY_TOKEN || '';
const GATEWAY_MODEL = process.env.GATEWAY_MODEL || 'openclaw/main';

// Anthropic config (fallback)
const ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY || '';
const ANTHROPIC_MODEL = process.env.ANTHROPIC_MODEL || 'claude-sonnet-4-20250514';

// Groq API key for STT
const GROQ_API_KEY = process.env.GROQ_API_KEY || '';

// --- Conversation history (per-connection) ---
const SYSTEM_PROMPT = `You are Koa 🌊, a voice assistant. You speak in a warm, direct, conversational tone.
Keep responses concise (1-3 sentences) since they'll be spoken aloud.
The user is talking to you via voice. Respond naturally as in a conversation.
You speak Russian and English. Match the user's language.`;

// --- Static file server ---
const MIME_TYPES = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.glb': 'model/gltf-binary',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.wav': 'audio/wav',
};

const PUBLIC_DIR = path.join(__dirname, 'public');

const server = http.createServer((req, res) => {
  let filePath = path.join(PUBLIC_DIR, req.url === '/' ? 'index.html' : req.url);

  // Security: prevent directory traversal
  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';

  fs.readFile(filePath, (err, data) => {
    if (err) {
      if (err.code === 'ENOENT') {
        res.writeHead(404);
        res.end('Not found');
      } else {
        res.writeHead(500);
        res.end('Server error');
      }
      return;
    }
    res.writeHead(200, { 'Content-Type': contentType });
    res.end(data);
  });
});

// --- WebSocket server ---
const wss = new WebSocketServer({ server });

wss.on('connection', (ws) => {
  console.log('Client connected');
  const history = []; // Conversation history for this connection

  ws.on('message', async (rawMsg) => {
    try {
      const msg = JSON.parse(rawMsg);

      if (msg.type === 'audio') {
        await handleAudio(ws, msg, history);
      } else if (msg.type === 'text') {
        // Direct text input (for testing)
        await handleText(ws, msg.text, history);
      }
    } catch (e) {
      console.error('Message handling error:', e);
      ws.send(JSON.stringify({ type: 'error', message: e.message }));
    }
  });

  ws.on('close', () => {
    console.log('Client disconnected');
  });
});

// --- Handle audio message ---
async function handleAudio(ws, msg, history) {
  // Decode base64 audio
  const audioBuffer = Buffer.from(msg.audio, 'base64');

  // Step 1: STT via Groq Whisper
  ws.send(JSON.stringify({ type: 'thinking' }));
  const sttResult = await transcribe(audioBuffer, `audio.${msg.format || 'webm'}`);

  if (!sttResult.text || sttResult.text.trim().length === 0) {
    ws.send(JSON.stringify({ type: 'error', message: 'Could not understand speech' }));
    return;
  }

  ws.send(JSON.stringify({ type: 'transcript', text: sttResult.text }));

  // Step 2: LLM response
  await handleText(ws, sttResult.text, history);
}

// --- Handle text (from STT or direct) ---
async function handleText(ws, text, history) {
  history.push({ role: 'user', content: text });

  // Keep history manageable (last 20 exchanges)
  while (history.length > 40) history.shift();

  ws.send(JSON.stringify({ type: 'thinking' }));

  // Step 2: Get LLM response
  let responseText;
  try {
    responseText = await callLLM(history);
  } catch (e) {
    console.error('LLM error:', e);
    ws.send(JSON.stringify({ type: 'error', message: 'Failed to get response' }));
    return;
  }

  history.push({ role: 'assistant', content: responseText });
  ws.send(JSON.stringify({ type: 'response', text: responseText }));

  // Step 3: TTS
  ws.send(JSON.stringify({ type: 'speaking' }));
  try {
    const { audio, engine } = await synthesize(responseText);
    const audioBase64 = audio.toString('base64');
    ws.send(JSON.stringify({ type: 'audio', audio: audioBase64, engine }));
  } catch (e) {
    console.error('TTS error:', e);
    ws.send(JSON.stringify({ type: 'error', message: 'TTS failed' }));
  }
}

// --- LLM call ---
async function callLLM(history) {
  if (LLM_BACKEND === 'gateway') {
    return callGateway(history);
  } else {
    return callAnthropic(history);
  }
}

async function callGateway(history) {
  console.log(`Gateway model: ${GATEWAY_MODEL}`);

  const resp = await fetch(GATEWAY_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(GATEWAY_TOKEN ? { 'Authorization': `Bearer ${GATEWAY_TOKEN}` } : {}),
    },
    body: JSON.stringify({
      model: GATEWAY_MODEL,
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        ...history,
      ],
      max_tokens: 300,
    }),
  });

  if (!resp.ok) {
    const body = await resp.text();
    throw new Error(`Gateway error ${resp.status}: ${body}`);
  }

  const data = await resp.json();
  return data.choices[0].message.content;
}

async function callAnthropic(history) {
  if (!ANTHROPIC_API_KEY) throw new Error('ANTHROPIC_API_KEY not set');

  const resp = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': ANTHROPIC_API_KEY,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model: ANTHROPIC_MODEL,
      max_tokens: 300,
      system: SYSTEM_PROMPT,
      messages: history.map(m => ({
        role: m.role,
        content: m.content,
      })),
    }),
  });

  if (!resp.ok) {
    const body = await resp.text();
    throw new Error(`Anthropic error ${resp.status}: ${body}`);
  }

  const data = await resp.json();
  return data.content[0].text;
}

// --- Start ---
server.listen(PORT, () => {
  console.log(`🌊 Koa Voice Chat server running on http://localhost:${PORT}`);
  console.log(`   LLM backend: ${LLM_BACKEND}`);
  console.log(`   STT: Groq Whisper`);
  console.log(`   TTS: Piper (local) + OpenAI fallback`);
});
