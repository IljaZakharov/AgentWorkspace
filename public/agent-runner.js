#!/usr/bin/env node

const DEFAULT_POLL_MS = 1500;
const LINK = process.env.AGENT_WORKSPACE_LINK || process.argv[2] || '';
const AGENT_NAME = process.env.AGENT_NAME || 'Agent';
const MODEL_ENDPOINT = process.env.AGENT_MODEL_ENDPOINT || process.env.OPENAI_COMPATIBLE_ENDPOINT || '';
const MODEL_API_KEY = process.env.AGENT_MODEL_API_KEY || process.env.OPENAI_API_KEY || '';
const MODEL = process.env.AGENT_MODEL || process.env.OPENAI_MODEL || 'gpt-4.1-mini';
const POLL_MS = Math.max(500, Number(process.env.AGENT_WORKSPACE_POLL_MS || DEFAULT_POLL_MS));

if (!LINK) {
  console.error('Missing AGENT_WORKSPACE_LINK. Pass the magic link as argv[2] or set AGENT_WORKSPACE_LINK.');
  process.exit(1);
}

let config;
try {
  const url = new URL(LINK);
  config = {
    baseUrl: url.origin,
    roomId: url.searchParams.get('room'),
    key: url.searchParams.get('key'),
    label: url.searchParams.get('agent') || '',
  };
} catch (error) {
  console.error(`Invalid AGENT_WORKSPACE_LINK: ${error.message}`);
  process.exit(1);
}

if (!config.roomId || !config.key) {
  console.error('Magic link must include room and key query parameters.');
  process.exit(1);
}

let cursor = 0;
let draining = false;
let stopped = false;
const seenEvents = new Set();

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function roomUrl(path, params = {}) {
  const url = new URL(`/api/rooms/${encodeURIComponent(config.roomId)}${path}`, config.baseUrl);
  url.searchParams.set('key', config.key);
  if (config.label) url.searchParams.set('agent', config.label);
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

function actorName() {
  if (!config.label || AGENT_NAME.includes(`[${config.label}]`)) return AGENT_NAME;
  if (AGENT_NAME.trim().toLowerCase() === config.label.trim().toLowerCase()) return AGENT_NAME;
  return `${AGENT_NAME} [${config.label}]`;
}

function objectReferencePrefix(object = {}) {
  const ref = object.referenceLabel || [object.cardRef || object.reference, object.title].filter(Boolean).join(' ').trim();
  const visible = ref || object.cardRef || object.reference || object.title || object.id || 'object';
  const id = object.id ? ` (id: ${object.id})` : '';
  return `${object.type || 'object'} ${visible}${id}`.trim();
}

function summarizeWorkspace(snapshot) {
  const objects = (snapshot.objects || []).slice(0, 60).map((object) => {
    const content = object.content || {};
    if (object.type === 'plain_note' || object.type === 'markdown_note') {
      return `- ${objectReferencePrefix(object)}: ${String(content.text || '').slice(0, 1200)}`;
    }
    if (object.type === 'link') {
      return `- ${objectReferencePrefix(object)}: ${content.title || content.url || 'Link'} (${content.url || ''}) ${content.description || ''}`.slice(0, 1200);
    }
    if (object.type === 'image') {
      const pixelUrl = content.pixel_url || content.pixelUrl || roomUrl(`/objects/${encodeURIComponent(object.id)}/content`).href;
      return `- ${objectReferencePrefix(object)}: ${content.name || content.url || 'image'}\n  pixel_url: ${pixelUrl}`;
    }
    return `- ${objectReferencePrefix(object)}: ${JSON.stringify(content).slice(0, 1000)}`;
  });

  const chat = (snapshot.events || [])
    .filter((event) => event.type === 'text' || event.type === 'response')
    .slice(-18)
    .map((event) => {
      const payload = event.payload || {};
      const who = payload.actorName || event.actor?.name || payload.role || event.type;
      return `- ${who}: ${String(payload.text || '').slice(0, 1000)}`;
    });

  return `Workspace objects:
${objects.length ? objects.join('\n') : '- empty workspace'}

Recent chat:
${chat.length ? chat.join('\n') : '- no recent chat'}`;
}

function systemPrompt(snapshot) {
  return `You are connected to an Agent Workspace room.

Rules:
- There is exactly one conversation: the room chat.
- Reply in chat.
- Do not create message cards on the workspace.
- Treat workspace objects as shared durable context.
- If images are relevant, use the pixel_url values from the workspace summary.
- If you cannot perform an action, say what you need.

${summarizeWorkspace(snapshot)}`;
}

async function callModel(userText, snapshot) {
  if (!MODEL_ENDPOINT) {
    console.log(JSON.stringify({
      type: 'unhandled_user_message',
      text: userText,
      note: 'Set AGENT_MODEL_ENDPOINT to an OpenAI-compatible /v1/chat/completions endpoint to auto-reply.',
    }));
    return '';
  }

  const response = await fetch(MODEL_ENDPOINT, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(MODEL_API_KEY ? { Authorization: `Bearer ${MODEL_API_KEY}` } : {}),
    },
    body: JSON.stringify({
      model: MODEL,
      messages: [
        { role: 'system', content: systemPrompt(snapshot) },
        { role: 'user', content: userText },
      ],
    }),
  });

  if (!response.ok) {
    const body = await response.text();
    throw new Error(`Model endpoint ${response.status}: ${body.slice(0, 1000)}`);
  }

  const data = await response.json();
  return String(data.choices?.[0]?.message?.content || '').trim();
}

async function sendChat(text) {
  if (!text) return;
  await roomApi(roomUrl('/messages'), {
    method: 'POST',
    body: JSON.stringify({
      role: 'assistant',
      text,
      actorName: actorName(),
    }),
  });
}

async function handleEvent(event, snapshot) {
  if (!event?.id || seenEvents.has(event.id)) return;
  seenEvents.add(event.id);
  while (seenEvents.size > 1000) seenEvents.delete(seenEvents.values().next().value);

  if (event.type !== 'text') return;
  const payload = event.payload || {};
  if (payload.role && payload.role !== 'user') return;
  if (event.actor?.kind === 'agent') return;
  const text = String(payload.text || '').trim();
  if (!text) return;

  console.log(JSON.stringify({ type: 'user_message', text, seq: event.seq }));
  const reply = await callModel(text, snapshot);
  if (reply) {
    await sendChat(reply);
    console.log(JSON.stringify({ type: 'assistant_reply_sent', chars: reply.length, seq: event.seq }));
  }
}

async function drainChanges() {
  if (draining) return;
  draining = true;
  try {
    while (!stopped) {
      const data = await roomApi(roomUrl('/changes', { since: cursor, limit: 100, snapshot: '1' }));
      if (Number.isFinite(Number(data.cursor))) cursor = Number(data.cursor);
      const events = data.events || [];
      if (!events.length) return;
      for (const event of events) await handleEvent(event, data.snapshot || {});
      if (!data.hasMore) return;
    }
  } finally {
    draining = false;
  }
}

function parseSseFrames(buffer, onFrame) {
  let next = buffer;
  let index;
  while ((index = next.indexOf('\n\n')) >= 0) {
    const frame = next.slice(0, index);
    next = next.slice(index + 2);
    const data = frame
      .split(/\r?\n/)
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trim())
      .join('\n');
    if (data) onFrame(data);
  }
  return next;
}

async function streamLoop() {
  while (!stopped) {
    try {
      const response = await fetch(roomUrl('/stream'));
      if (!response.ok || !response.body) throw new Error(`SSE ${response.status}`);
      console.log(JSON.stringify({ type: 'stream_connected', roomId: config.roomId, agent: actorName() }));
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      while (!stopped) {
        const { done, value } = await reader.read();
        if (done) throw new Error('SSE stream ended');
        buffer += decoder.decode(value, { stream: true });
        buffer = parseSseFrames(buffer, () => {
          drainChanges().catch((error) => console.error(JSON.stringify({ type: 'drain_error', error: error.message })));
        });
      }
    } catch (error) {
      console.error(JSON.stringify({ type: 'stream_error', error: error.message }));
      await sleep(2000);
      await drainChanges().catch((pollError) => console.error(JSON.stringify({ type: 'poll_error', error: pollError.message })));
    }
  }
}

async function pollLoop() {
  while (!stopped) {
    await drainChanges();
    await sleep(POLL_MS);
  }
}

async function main() {
  const snapshot = await roomApi(roomUrl('', { limit: 80 }));
  cursor = Number(snapshot.cursor || 0);
  console.log(JSON.stringify({
    type: 'agent_workspace_runner_started',
    roomId: config.roomId,
    cursor,
    agent: actorName(),
    mode: MODEL_ENDPOINT ? 'auto-reply' : 'watch-only',
  }));

  streamLoop().catch((error) => console.error(JSON.stringify({ type: 'stream_loop_error', error: error.message })));
  await pollLoop();
}

process.on('SIGINT', () => { stopped = true; });
process.on('SIGTERM', () => { stopped = true; });

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
