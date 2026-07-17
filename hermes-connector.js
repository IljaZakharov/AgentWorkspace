#!/usr/bin/env node
require('./env.js');

const DEFAULT_POLL_MS = 1000;

const AGENT_WORKSPACE_LINK = process.env.AGENT_WORKSPACE_LINK || process.env.HERMES_ROOM_LINK || '';
const WORKSPACE_URL = process.env.AGENT_WORKSPACE_URL || process.env.WORKSPACE_URL || '';
const ROOM_ID = process.env.ROOM_ID || '';
const ROOM_KEY = process.env.ROOM_KEY || process.env.AGENT_KEY || '';
const AGENT_NAME = process.env.AGENT_NAME || 'Hermes';
const AGENT_INSTANCE_ID = process.env.AGENT_INSTANCE_ID || '';
const ACTOR_NAME = AGENT_INSTANCE_ID && !AGENT_NAME.includes(`[${AGENT_INSTANCE_ID}]`)
  ? `${AGENT_NAME} [${AGENT_INSTANCE_ID}]`
  : AGENT_NAME;

const GATEWAY_URL = process.env.GATEWAY_URL || 'http://localhost:18789/v1/chat/completions';
const GATEWAY_TOKEN = process.env.GATEWAY_TOKEN || '';
const GATEWAY_MODEL = process.env.GATEWAY_MODEL || 'hermes-agent';
const HERMES_SESSION_ID = process.env.HERMES_SESSION_ID || '';
const HERMES_SESSION_KEY = process.env.HERMES_SESSION_KEY || '';
const HERMES_FAKE_RESPONSE = process.env.HERMES_FAKE_RESPONSE || '';
const HERMES_STREAMING = process.env.HERMES_STREAMING !== '0';
const POLL_MS = Math.max(500, Number(process.env.HERMES_POLL_MS || DEFAULT_POLL_MS));
const MAX_TOKENS = Number(process.env.LLM_MAX_TOKENS || 2048);

function configFromEnv() {
  if (AGENT_WORKSPACE_LINK) {
    const url = new URL(AGENT_WORKSPACE_LINK);
    return {
      baseUrl: url.origin,
      roomId: url.searchParams.get('room'),
      roomKey: url.searchParams.get('key'),
      agentLabel: url.searchParams.get('agent') || AGENT_INSTANCE_ID,
    };
  }
  return {
    baseUrl: WORKSPACE_URL,
    roomId: ROOM_ID,
    roomKey: ROOM_KEY,
    agentLabel: AGENT_INSTANCE_ID,
  };
}

const config = configFromEnv();
if (!config.baseUrl || !config.roomId || !config.roomKey) {
  console.error('Missing room config. Set AGENT_WORKSPACE_LINK, or WORKSPACE_URL + ROOM_ID + ROOM_KEY.');
  process.exit(1);
}

const sessionId = HERMES_SESSION_ID || `room:${config.roomId}`;
let cursor = 0;
let running = false;
let stopped = false;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function roomUrl(path, params = {}) {
  const url = new URL(`/api/rooms/${encodeURIComponent(config.roomId)}${path}`, config.baseUrl);
  url.searchParams.set('key', config.roomKey);
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') url.searchParams.set(key, String(value));
  }
  return url;
}

async function roomApi(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.ok === false) throw new Error(data.error || `Room API ${response.status}`);
  return data;
}

function summarizeSnapshot(snapshot) {
  const objects = (snapshot.objects || []).slice(0, 50).map((object) => {
    const content = object.content || {};
    if (object.summary) {
      const contentUrl = content.contentUrl || content.content_url || content.pixelUrl || content.pixel_url || '';
      return `- ${object.type} ${object.id}: ${String(object.summary).slice(0, 1000)}${contentUrl ? `\n  content_url: ${contentUrl}` : ''}`;
    }
    if (object.type === 'plain_note' || object.type === 'markdown_note') {
      return `- ${object.type} ${object.id}: ${String(content.text || '').slice(0, 1000)}`;
    }
    if (object.type === 'link') {
      return `- link ${object.id}: ${content.title || content.url} (${content.url || ''}) ${content.description || ''}`.slice(0, 1000);
    }
    if (object.type === 'image') {
      const pixelUrl = roomUrl(`/objects/${encodeURIComponent(object.id)}/content`).href;
      return `- image ${object.id}: ${content.name || content.url || 'image on table'}\n  pixel_url: ${pixelUrl}\n  Use pixel_url if you need to inspect the actual image.`;
    }
    if (object.type === 'file') {
      return `- file ${object.id}: ${content.name || content.fileName || 'file'} ${content.contentType || ''} ${content.contentUrl || content.content_url || content.r2Key ? 'r2-backed' : ''}`;
    }
    return `- ${object.type} ${object.id}: ${JSON.stringify(content).slice(0, 800)}`;
  });

  const recentChat = (snapshot.events || [])
    .filter((event) => event.type === 'text' || event.type === 'response')
    .slice(-12)
    .map((event) => {
      const payload = event.payload || {};
      const who = payload.actorName || event.actor?.name || payload.role || event.type;
      return `- ${who}: ${String(payload.text || '').slice(0, 800)}`;
    });

  return `Workspace objects:
${objects.length ? objects.join('\n') : '- empty workspace'}

Recent room chat:
${recentChat.length ? recentChat.join('\n') : '- no recent chat'}`;
}

function systemPrompt(snapshot) {
  return `You are Hermes connected as a real agent participant in an Agent Workspace room.
You are not a generic model adapter. Use your normal Hermes tools when useful, including search/tools available in your Hermes session.

Room rules:
- There is exactly one conversation: the room chat.
- Reply to the user in chat.
- Do not create separate conversation/message cards.
- Treat workspace objects as durable shared context.
- If you use external tools, summarize the result back into the room chat.
- If you need to modify workspace objects, say what should change unless your Hermes tools can call the workspace API directly.

${summarizeSnapshot(snapshot)}`;
}

async function sendResponseStream(event, payload = {}) {
  return roomApi(roomUrl('/responses/stream'), {
    method: 'POST',
    body: JSON.stringify({
      event,
      actorName: ACTOR_NAME,
      ...payload,
    }),
  });
}

function extractOpenAiDelta(data) {
  const choice = data?.choices?.[0] || {};
  const delta = choice.delta || {};
  return String(delta.content || delta.text || choice.text || '');
}

async function streamOpenAiCompatibleResponse(response, turnId) {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let reply = '';
  let started = false;

  async function ensureStarted() {
    if (started) return;
    await sendResponseStream('start', { turnId });
    started = true;
  }

  async function handleData(raw) {
    const data = raw.trim();
    if (!data || data === '[DONE]') return;
    let parsed;
    try { parsed = JSON.parse(data); } catch (_) { return; }
    const delta = extractOpenAiDelta(parsed);
    if (!delta) return;
    await ensureStarted();
    reply += delta;
    await sendResponseStream('delta', { turnId, delta });
  }

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const frames = buffer.split(/\r?\n\r?\n/);
    buffer = frames.pop() || '';
    for (const frame of frames) {
      for (const line of frame.split(/\r?\n/)) {
        if (line.startsWith('data:')) await handleData(line.slice(5));
      }
    }
  }
  buffer += decoder.decode();
  for (const line of buffer.split(/\r?\n/)) {
    if (line.startsWith('data:')) await handleData(line.slice(5));
  }
  if (reply.trim()) {
    await ensureStarted();
    await sendResponseStream('done', { turnId, text: reply.trim() });
  }
  return reply.trim();
}

async function callHermes(userText, snapshot, turnId) {
  if (HERMES_FAKE_RESPONSE) return { text: HERMES_FAKE_RESPONSE, sent: false };
  const response = await fetch(GATEWAY_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(GATEWAY_TOKEN ? { Authorization: `Bearer ${GATEWAY_TOKEN}` } : {}),
      'X-Hermes-Session-Id': sessionId,
      ...(HERMES_SESSION_KEY ? { 'X-Hermes-Session-Key': HERMES_SESSION_KEY } : {}),
    },
    body: JSON.stringify({
      model: GATEWAY_MODEL,
      messages: [
        { role: 'system', content: systemPrompt(snapshot) },
        { role: 'user', content: userText },
      ],
      max_tokens: MAX_TOKENS,
      stream: HERMES_STREAMING,
    }),
  });

  const contentType = response.headers.get('content-type') || '';
  if (HERMES_STREAMING && response.ok && /\btext\/event-stream\b/i.test(contentType)) {
    const text = await streamOpenAiCompatibleResponse(response, turnId);
    return { text, sent: Boolean(text) };
  }

  if (!response.ok) {
    const body = await response.text();
    throw new Error(`Hermes gateway ${response.status}: ${body.slice(0, 1000)}`);
  }

  const data = await response.json();
  return { text: String(data.choices?.[0]?.message?.content || '').trim(), sent: false };
}

async function sendChat(text) {
  if (!text) return;
  await roomApi(roomUrl('/messages'), {
    method: 'POST',
    body: JSON.stringify({ role: 'assistant', text, actorName: ACTOR_NAME }),
  });
}

async function handleChanges(events, snapshot) {
  for (const event of events) {
    if (event.type !== 'text') continue;
    const payload = event.payload || {};
    if (payload.role && payload.role !== 'user') continue;
    if (event.actor?.kind === 'agent') continue;
    const text = String(payload.text || '').trim();
    if (!text) continue;
    console.log(`💬 Room user: ${text}`);
    const reply = await callHermes(text, snapshot, event.id);
    console.log(`🌊 Hermes: ${reply.text}`);
    if (!reply.sent) await sendChat(reply.text);
  }
}

async function pollLoop() {
  const initial = await roomApi(roomUrl('', { limit: 80 }));
  cursor = Number(initial.cursor || 0);
  console.log(`✅ Hermes room connector active: room=${config.roomId}; cursor=${cursor}; session=${sessionId}; actor=${ACTOR_NAME}`);

  while (!stopped) {
    if (running) {
      await sleep(POLL_MS);
      continue;
    }
    try {
      running = true;
      const data = await roomApi(roomUrl('/changes', { since: cursor, limit: 100, snapshot: '1' }));
      if (Number.isFinite(Number(data.cursor))) cursor = Number(data.cursor);
      if ((data.events || []).length) await handleChanges(data.events, data.snapshot || initial);
    } catch (error) {
      console.error('❌ Hermes connector poll error:', error.message || error);
      await sleep(Math.max(2000, POLL_MS));
    } finally {
      running = false;
    }
    await sleep(POLL_MS);
  }
}

process.on('SIGINT', () => { stopped = true; });
process.on('SIGTERM', () => { stopped = true; });

pollLoop().catch((error) => {
  console.error(error);
  process.exit(1);
});
