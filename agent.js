require('./env.js');
const WebSocket = require('ws');
const { transcribe } = require('./stt');
const { synthesize } = require('./tts');

// --- Config ---
const HUB_URL = process.env.HUB_URL || 'ws://127.0.0.1:3456/ws/default';
const AGENT_NAME = process.env.AGENT_NAME || 'Hermes connector';
const AGENT_INSTANCE_ID = process.env.AGENT_INSTANCE_ID || (() => {
  try {
    return new URL(HUB_URL).searchParams.get('agent') || '';
  } catch (_) {
    return '';
  }
})();
const AGENT_DISPLAY_NAME = AGENT_INSTANCE_ID && !AGENT_NAME.includes(`[${AGENT_INSTANCE_ID}]`)
  ? `${AGENT_NAME} [${AGENT_INSTANCE_ID}]`
  : AGENT_NAME;
const LLM_BACKEND = process.env.LLM_BACKEND || 'gateway';

// Gateway config
const GATEWAY_URL = process.env.GATEWAY_URL || 'http://localhost:18789/v1/chat/completions';
const GATEWAY_TOKEN = process.env.GATEWAY_TOKEN || '';
const GATEWAY_MODEL = process.env.GATEWAY_MODEL || 'hermes-agent';
const GATEWAY_MODEL_SMART = process.env.GATEWAY_MODEL_SMART || GATEWAY_MODEL;
const GATEWAY_MODEL_FAST = process.env.GATEWAY_MODEL_FAST || process.env.FAST_MODEL || GATEWAY_MODEL;
let voiceMode = (process.env.VOICE_MODE || 'smart').toLowerCase() === 'fast' ? 'fast' : 'smart';
function roomIdFromHubUrl(value) {
  try {
    const url = new URL(value);
    return decodeURIComponent(url.pathname.split('/').filter(Boolean)[1] || 'default');
  } catch (_) {
    return 'default';
  }
}
const HERMES_SESSION_ID = process.env.HERMES_SESSION_ID || `room:${roomIdFromHubUrl(HUB_URL)}`;
const HERMES_SESSION_KEY = process.env.HERMES_SESSION_KEY || '';
const STT_FAKE_TEXT = process.env.STT_FAKE_TEXT || '';
const LLM_FAKE_RESPONSE = process.env.LLM_FAKE_RESPONSE || '';
const TTS_FAKE_WAV = process.env.TTS_FAKE_WAV || '';
const DEBUG_ERRORS = process.env.DEBUG_ERRORS === '1';
const OPENAI_API_KEY = process.env.OPENAI_API_KEY || '';
const OPENAI_MODEL = process.env.OPENAI_MODEL || 'gpt-4o-mini';
const GEMINI_API_KEY = process.env.GEMINI_API_KEY || '';
const FAST_LLM_BACKEND_DEFAULT = (process.env.FAST_LLM_BACKEND || 'gateway').toLowerCase();
let fastBackend = ['gateway', 'gemini'].includes(FAST_LLM_BACKEND_DEFAULT) ? FAST_LLM_BACKEND_DEFAULT : 'gateway';
const FAST_GATEWAY_MODEL = process.env.FAST_GATEWAY_MODEL || process.env.DEFAULT_FAST_MODEL || process.env.GATEWAY_MODEL_FAST || 'default';
const GEMINI_FAST_MODEL = process.env.GEMINI_FAST_MODEL || 'gemini-2.5-flash';
const FAST_MODEL_CHOICES = (process.env.FAST_MODEL_CHOICES || 'gemini-2.5-flash-lite,gemini-2.5-flash,gemini-3-flash-preview,gemini-2.5-pro,gemini-3.1-pro-preview').split(',').map(s => s.trim()).filter(Boolean);
let fastGeminiModel = FAST_MODEL_CHOICES.includes(GEMINI_FAST_MODEL) ? GEMINI_FAST_MODEL : (FAST_MODEL_CHOICES[0] || GEMINI_FAST_MODEL);
const LLM_MAX_TOKENS = Number(process.env.LLM_MAX_TOKENS || 2048);
const LLM_MAX_TOKENS_FAST = Number(process.env.LLM_MAX_TOKENS_FAST || 2048);
const TTS_CHUNK_CHARS = Number(process.env.TTS_CHUNK_CHARS || 420);
const TTS_CONCURRENCY = Math.max(1, Number(process.env.TTS_CONCURRENCY || 2));
const LLM_TIMEOUT_MS = Number(process.env.LLM_TIMEOUT_MS || 0); // 0 disables timeout for Hermes/tool calls
const LLM_TIMEOUT_FAST_MS = Number(process.env.LLM_TIMEOUT_FAST_MS || 30000);
const LLM_TIMEOUT_SMART_MS = Number(process.env.LLM_TIMEOUT_SMART_MS || 120000);
const TTS_TIMEOUT_MS = Number(process.env.TTS_TIMEOUT_MS || 20000);
const STT_TIMEOUT_MS = Number(process.env.STT_TIMEOUT_MS || 15000);
const INTERRUPT_MODE = process.env.INTERRUPT_MODE !== '0';
const TEXT_ONLY_AGENT = process.env.TEXT_ONLY_AGENT === '1';

// --- Conversation history ---
const SYSTEM_PROMPT = `You are an agent connected to an Agent Workspace room. You speak in a warm, direct, conversational tone.
There is exactly one conversation: the room chat. Do not create conversation or message cards on the workspace table.
Use workspace objects as durable shared context. Add or update workspace objects only when they are useful artifacts such as notes, links, images, or plans.
You speak Russian and English. Match the user's language.`;

const history = [];

let ws;
let activeTurn = null;
let turnSeq = 0;
let workspaceSnapshot = null;

function logRuntimeMode() {
  const backend = voiceMode === 'fast' ? fastBackend : 'hermes';
  console.log(`🧠 Agent runtime: mode=${voiceMode}; backend=${backend}; model=${currentModelName()}; session=${HERMES_SESSION_ID}`);
  if (voiceMode === 'fast' && fastBackend === 'gemini') {
    console.warn('⚠️ Hermes tools are disabled in VOICE_MODE=fast with Gemini. Use VOICE_MODE=smart for Hermes/tool access.');
  }
}

function connect() {
  console.log(`Connecting to Agent Workspace at ${HUB_URL}...`);
  logRuntimeMode();
  ws = new WebSocket(HUB_URL);

  ws.on('open', () => {
    console.log('✅ Connected to Agent Workspace as Agent');
    ws.send(JSON.stringify({
      type: 'hello',
      kind: 'agent',
      source: 'agent',
      name: AGENT_DISPLAY_NAME,
      capabilities: { text: true, workspace: true, audio: !TEXT_ONLY_AGENT },
    }));
    ws.send(JSON.stringify({ type: 'system', text: 'Agent connected to room', source: 'agent', role: 'agent', actorName: AGENT_DISPLAY_NAME }));
    sendMode();
  });

  ws.on('message', async (data) => {
    try {
      const msg = JSON.parse(data);

      if (msg.type === 'audio') {
        console.log('🎤 Received audio chunk from room');
        await handleAudio(msg);
      } else if (msg.type === 'text') {
        console.log('💬 Received text message from room:', msg.text);
        await handleText(msg.text);
      } else if (msg.type === 'room_snapshot') {
        workspaceSnapshot = msg;
        console.log(`📋 Workspace snapshot received: ${(msg.objects || []).length} objects`);
      } else if ((msg.type === 'table_object_create' || msg.type === 'table_object_update') && msg.object) {
        if (!workspaceSnapshot) workspaceSnapshot = { objects: [] };
        const objects = workspaceSnapshot.objects || [];
        const idx = objects.findIndex((obj) => obj.id === msg.object.id);
        if (idx >= 0) objects[idx] = msg.object;
        else objects.push(msg.object);
        workspaceSnapshot.objects = objects;
      } else if (msg.type === 'table_object_delete' && workspaceSnapshot) {
        workspaceSnapshot.objects = (workspaceSnapshot.objects || []).filter((obj) => obj.id !== msg.objectId);
      } else if (msg.type === 'config') {
        if (msg.voiceMode || msg.fastModel || msg.fastBackend) setVoiceMode(msg.voiceMode || voiceMode, msg.fastModel, msg.fastBackend);
      }
    } catch (e) {
      console.error('❌ Error handling message:', e);
    }
  });

  ws.on('close', () => {
    console.log('🔌 Disconnected from Agent Workspace. Reconnecting in 3s...');
    setTimeout(connect, 3000);
  });

  ws.on('error', (err) => {
    console.error('WS Error:', err.message);
  });
}

function send(type, payload = {}) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ type, ts: Date.now(), ...payload }));
  }
}

function startProgressTicker(phase, everyMs = 4000, turn = null) {
  const started = Date.now();
  return setInterval(() => {
    if (turn && isStaleTurn(turn)) return;
    send('thinking', { phase, elapsedMs: Date.now() - started, turnId: turn && turn.id });
  }, everyMs);
}

function beginTurn(kind) {
  if (INTERRUPT_MODE && activeTurn && !activeTurn.done) {
    console.log(`↩️ Interrupting turn ${activeTurn.id} for new ${kind}`);
    activeTurn.controller.abort();
    send('interrupted', { interruptedTurnId: activeTurn.id, reason: `new_${kind}` });
  }

  const turn = {
    id: `turn-${Date.now()}-${++turnSeq}`,
    controller: new AbortController(),
    done: false,
  };
  activeTurn = turn;
  return turn;
}

function isStaleTurn(turn) {
  return INTERRUPT_MODE && activeTurn !== turn;
}

function finishTurn(turn) {
  turn.done = true;
  if (activeTurn === turn) activeTurn = null;
}

function selectedGatewayModel() {
  if (voiceMode === 'fast') return FAST_GATEWAY_MODEL;
  return GATEWAY_MODEL_SMART;
}

function selectedMaxTokens() {
  return voiceMode === 'fast' ? LLM_MAX_TOKENS_FAST : LLM_MAX_TOKENS;
}

function selectedSystemPrompt() {
  const workspaceContext = workspacePrompt();
  if (voiceMode !== 'fast') return `${SYSTEM_PROMPT}${workspaceContext}`;
  return `${SYSTEM_PROMPT}
Fast mode: answer naturally and usefully. Be concise, but do not truncate thoughts or stop mid-sentence. Avoid tools unless absolutely necessary.${workspaceContext}`;
}

function workspacePrompt() {
  if (!workspaceSnapshot) return '';
  const objects = (workspaceSnapshot.objects || []).slice(0, 40).map((object) => {
    const content = object.content || {};
    if (object.summary) {
      return `- ${object.type} ${object.id}: ${String(object.summary).slice(0, 900)}`;
    }
    if (object.type === 'plain_note' || object.type === 'markdown_note') {
      return `- ${object.type} ${object.id}: ${String(content.text || '').slice(0, 800)}`;
    }
    if (object.type === 'link') {
      return `- link ${object.id}: ${content.title || content.url} (${content.url}) ${content.description || ''}`.slice(0, 900);
    }
    if (object.type === 'image') {
      return `- image ${object.id}: ${content.name || content.url || 'image on table'}`;
    }
    return `- ${object.type} ${object.id}: ${JSON.stringify(content).slice(0, 600)}`;
  });
  const recentChat = (workspaceSnapshot.events || [])
    .filter((event) => event.type === 'text' || event.type === 'response')
    .slice(-8)
    .map((event) => {
      const payload = event.payload || {};
      return `- ${payload.role || event.type}: ${String(payload.text || '').slice(0, 500)}`;
    });
  return `\n\nYou are connected to a shared Agent Workspace room. Treat table objects as durable shared context. Chat messages are not table objects; recent chat is separate.\nCurrent table objects:\n${objects.length ? objects.join('\n') : '- empty workspace'}\nRecent chat:\n${recentChat.length ? recentChat.join('\n') : '- no recent chat'}\nWhen the user asks what you see, answer from table objects, and use recent chat only as conversation context.`;
}

function setVoiceMode(mode, fastModel = null, requestedFastBackend = null) {
  const next = String(mode || '').toLowerCase() === 'fast' ? 'fast' : 'smart';
  voiceMode = next;
  const backend = String(requestedFastBackend || '').toLowerCase();
  if (['gateway', 'gemini'].includes(backend)) fastBackend = backend;
  if (fastBackend === 'gemini' && fastModel && FAST_MODEL_CHOICES.includes(fastModel)) {
    fastGeminiModel = fastModel;
  }
  const model = currentModelName();
  console.log(`⚙️ Voice mode set to ${voiceMode}; backend=${voiceMode === 'fast' ? fastBackend : 'hermes'}; model=${model}`);
  sendMode();
}

function currentModelName() {
  if (voiceMode === 'fast' && fastBackend === 'gemini') return fastGeminiModel;
  return selectedGatewayModel();
}

function sendMode() {
  send('mode', {
    voiceMode,
    fastBackend,
    fastBackendChoices: ['gateway', 'gemini'],
    model: currentModelName(),
    fastModel: fastGeminiModel,
    fastModelChoices: FAST_MODEL_CHOICES,
    fastGatewayModel: FAST_GATEWAY_MODEL,
  });
}

function isAbortError(err) {
  return err && (err.name === 'AbortError' || /aborted/i.test(String(err.message || err)));
}

function withTimeout(promise, ms, label) {
  if (!ms || ms <= 0) return promise;
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timeout after ${ms}ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

// --- Logic ---
async function handleAudio(msg) {
  const turn = beginTurn('audio');
  const audioBuffer = Buffer.from(msg.audio, 'base64');
  const t0 = Date.now();

  send('thinking', { phase: 'stt_start', turnId: turn.id });
  console.log('Processing STT...');

  let sttResult;
  try {
    sttResult = STT_FAKE_TEXT
      ? { text: STT_FAKE_TEXT, language: 'fake' }
      : await withTimeout(transcribe(audioBuffer, `audio.${msg.format || 'webm'}`), STT_TIMEOUT_MS, 'STT');
    if (isStaleTurn(turn)) return;
    send('timing', { phase: 'stt_done', ms: Date.now() - t0, turnId: turn.id });
    console.log(`⏱️ STT ${(Date.now() - t0)}ms`);
  } catch (e) {
    if (!isStaleTurn(turn)) {
      console.error('STT error:', e);
      send('error', { message: DEBUG_ERRORS ? `STT failed: ${e.message}` : 'STT failed', turnId: turn.id });
      finishTurn(turn);
    }
    return;
  }

  if (!sttResult.text || sttResult.text.trim().length === 0) {
    console.log('STT returned empty.');
    send('error', { message: 'STT returned empty transcript', turnId: turn.id });
    finishTurn(turn);
    return;
  }

  console.log('📝 STT:', sttResult.text);
  send('transcript', { text: sttResult.text, role: 'user', turnId: turn.id });

  await handleText(sttResult.text, t0, turn);
}

async function handleText(text, turnStart = Date.now(), turn = null) {
  if (!turn) turn = beginTurn('text');
  history.push({ role: 'user', content: text });
  while (history.length > 40) history.shift();

  send('thinking', { phase: 'llm_start', turnId: turn.id });

  let responseText;
  try {
    const llmStart = Date.now();
    console.log('Processing LLM...');
    const llmTicker = startProgressTicker('llm_waiting', 4000, turn);
    try {
      const llmTimeoutMs = LLM_TIMEOUT_MS || (voiceMode === 'fast' ? LLM_TIMEOUT_FAST_MS : LLM_TIMEOUT_SMART_MS);
    responseText = await withTimeout(callLLM(history, turn.controller.signal), llmTimeoutMs, 'LLM');
    } finally {
      clearInterval(llmTicker);
    }
    if (isStaleTurn(turn)) return;
    send('timing', { phase: 'llm_done', ms: Date.now() - llmStart, totalMs: Date.now() - turnStart, turnId: turn.id });
    console.log(`⏱️ LLM ${(Date.now() - llmStart)}ms`);
  } catch (e) {
    if (isAbortError(e) || isStaleTurn(turn)) {
      console.log(`↩️ LLM aborted for interrupted turn ${turn.id}`);
      return;
    }
    console.error('LLM error:', e);
    send('error', { message: DEBUG_ERRORS ? `LLM failed: ${e.message}` : 'LLM failed', turnId: turn.id });
    finishTurn(turn);
    return;
  }

  history.push({ role: 'assistant', content: responseText });
  console.log('🌊 LLM:', responseText);
  const turnId = turn.id;
  send('response', { id: turnId, text: responseText, role: 'assistant', source: 'agent', actorName: AGENT_DISPLAY_NAME });

  if (TEXT_ONLY_AGENT) {
    send('timing', { phase: 'text_done', totalMs: Date.now() - turnStart, turnId });
    finishTurn(turn);
    return;
  }

  send('speaking', { id: turnId, role: 'assistant', source: 'agent' });
  send('thinking', { phase: 'tts_start', id: turnId, turnId });
  try {
    const ttsStart = Date.now();
    console.log('Processing chunked TTS...');
    const chunks = splitForSpeech(responseText, TTS_CHUNK_CHARS);
    const ttsTicker = startProgressTicker('tts_waiting', 4000, turn);
    try {
      const results = new Array(chunks.length);
      let nextToStart = 0;
      let nextToSend = 0;
      const inFlight = new Set();
      const startChunk = (i) => {
        const chunkStart = Date.now();
        const chunkText = chunks[i];
        const promise = (async () => {
          try {
            const ttsResult = TTS_FAKE_WAV
              ? { audio: require('fs').readFileSync(TTS_FAKE_WAV), engine: 'fixture' }
              : await withTimeout(synthesize(chunkText), TTS_TIMEOUT_MS, `TTS chunk ${i + 1}/${chunks.length}`);
            return { i, chunkStart, chunkText, ttsResult, ms: Date.now() - chunkStart };
          } catch (error) {
            return { i, chunkStart, chunkText, error, ms: Date.now() - chunkStart };
          }
        })();
        inFlight.add(promise);
        promise.finally(() => inFlight.delete(promise));
        promise.then((result) => { results[i] = result; });
      };
      while (nextToStart < Math.min(TTS_CONCURRENCY, chunks.length)) startChunk(nextToStart++);
      while (nextToSend < chunks.length) {
        if (isStaleTurn(turn)) return;
        while (!results[nextToSend]) {
          if (!inFlight.size) throw new Error('TTS pipeline stalled');
          await Promise.race(Array.from(inFlight));
          if (isStaleTurn(turn)) return;
        }
        const { i, chunkStart, chunkText, ttsResult, error, ms } = results[nextToSend];
        if (error) throw error;
        while (nextToStart < chunks.length && inFlight.size < TTS_CONCURRENCY) startChunk(nextToStart++);
        if (isStaleTurn(turn)) return;
        const audioBase64 = ttsResult.audio.toString('base64');
        send('audio', {
          id: `${turnId}:${i + 1}`,
          turnId,
          chunkIndex: i,
          chunkCount: chunks.length,
          final: i === chunks.length - 1,
          role: 'assistant',
          source: 'agent',
          audio: audioBase64,
          engine: ttsResult.engine,
        });
        send('timing', { phase: 'tts_chunk_done', ms, totalMs: Date.now() - turnStart, turnId: turn.id, chunkIndex: i, chunkCount: chunks.length });
        console.log(`🔊 TTS chunk ${i + 1}/${chunks.length} sent; synth ${ms}ms; chars ${chunkText.length}`);
        nextToSend++;
      }
    } finally {
      clearInterval(ttsTicker);
    }
    if (isStaleTurn(turn)) return;
    send('timing', { phase: 'tts_done', ms: Date.now() - ttsStart, totalMs: Date.now() - turnStart, turnId: turn.id, chunkCount: chunks.length });
    console.log(`⏱️ TTS total ${(Date.now() - ttsStart)}ms; chunks ${chunks.length}`);
    console.log(`🔊 Audio chunks sent back to room; total ${(Date.now() - turnStart)}ms; chars ${responseText.length}`);
    finishTurn(turn);
  } catch (e) {
    if (isAbortError(e) || isStaleTurn(turn)) {
      console.log(`↩️ TTS aborted for interrupted turn ${turn.id}`);
      return;
    }
    console.error('TTS error:', e);
    send('error', { message: DEBUG_ERRORS ? `TTS failed: ${e.message}` : 'TTS failed', turnId: turn.id });
    finishTurn(turn);
  }
}

function splitForSpeech(text, maxChars = 180) {
  const normalized = String(text || '').replace(/\s+/g, ' ').trim();
  if (!normalized) return [];
  const sentences = normalized.match(/[^.!?…]+[.!?…]+(?:[\"»”])?|[^.!?…]+$/g) || [normalized];
  const chunks = [];
  let current = '';
  for (const raw of sentences) {
    const sentence = raw.trim();
    if (!sentence) continue;
    const joined = (current + ' ' + sentence).trim();
    if (joined.length <= maxChars) {
      current = joined;
      continue;
    }
    if (current) chunks.push(current);
    if (sentence.length <= maxChars) {
      current = sentence;
      continue;
    }
    const words = sentence.split(/\s+/);
    current = '';
    for (const word of words) {
      const next = (current + ' ' + word).trim();
      if (next.length <= maxChars) current = next;
      else {
        if (current) chunks.push(current);
        current = word;
      }
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

async function callLLM(history, signal) {
  if (LLM_FAKE_RESPONSE) return LLM_FAKE_RESPONSE;
  if (voiceMode === 'fast' && fastBackend === 'gemini') {
    return callGeminiFast(history, signal);
  }
  return callGateway(history, signal);
}

function geminiPartsFromHistory(history) {
  return history.slice(-12).map((m) => ({
    role: m.role === 'assistant' ? 'model' : 'user',
    parts: [{ text: String(m.content || '') }],
  }));
}

async function callGeminiFast(history, signal) {
  if (!GEMINI_API_KEY) throw new Error('GEMINI_API_KEY not set for Fast mode');
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(fastGeminiModel)}:generateContent?key=${encodeURIComponent(GEMINI_API_KEY)}`;
  const resp = await fetch(url, {
    method: 'POST',
    signal,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: selectedSystemPrompt() }] },
      contents: geminiPartsFromHistory(history),
      generationConfig: {
        maxOutputTokens: selectedMaxTokens(),
        temperature: 0.4,
      },
    }),
  });
  if (!resp.ok) {
    const body = await resp.text();
    throw new Error(`Gemini fast error ${resp.status}: ${body.slice(0, 500)}`);
  }
  const data = await resp.json();
  const candidate = data.candidates?.[0];
  if (candidate?.finishReason) console.log(`Gemini fast finishReason=${candidate.finishReason}; model=${fastGeminiModel}`);
  const text = candidate?.content?.parts?.map((p) => p.text || '').join('').trim();
  if (!text) throw new Error('Gemini fast returned empty response');
  return text;
}

async function callGateway(history, signal) {
  const resp = await fetch(GATEWAY_URL, {
    method: 'POST',
    signal,
    headers: {
      'Content-Type': 'application/json',
      ...(GATEWAY_TOKEN ? { 'Authorization': `Bearer ${GATEWAY_TOKEN}` } : {}),
      ...(HERMES_SESSION_ID ? { 'X-Hermes-Session-Id': HERMES_SESSION_ID } : {}),
      ...(HERMES_SESSION_KEY ? { 'X-Hermes-Session-Key': HERMES_SESSION_KEY } : {}),
    },
    body: JSON.stringify({
      model: selectedGatewayModel(),
      messages: [
        { role: 'system', content: selectedSystemPrompt() },
        ...history,
      ],
      max_tokens: selectedMaxTokens(),
    }),
  });

  if (!resp.ok) {
    const body = await resp.text();
    throw new Error(`Gateway error ${resp.status}: ${body}`);
  }

  const data = await resp.json();
  return data.choices[0].message.content;
}

// Start
connect();
