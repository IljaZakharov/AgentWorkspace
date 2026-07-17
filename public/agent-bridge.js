#!/usr/bin/env node

const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { randomUUID } = require('crypto');

const LINK = process.env.AGENT_WORKSPACE_LINK || process.argv[2] || '';
const AGENT_NAME = process.env.AGENT_NAME || 'Agent';
const ADAPTER = (process.env.BRIDGE_ADAPTER || process.env.AGENT_TYPE || '').trim().toLowerCase();
const HTTP_ENDPOINT = process.env.BRIDGE_HTTP_ENDPOINT || process.env.AGENT_BRIDGE_ENDPOINT || '';
const HTTP_AUTH = process.env.BRIDGE_HTTP_AUTH || process.env.AGENT_BRIDGE_AUTH || '';
const CLI_COMMAND = process.env.BRIDGE_CLI_COMMAND || '';
const CLI_ARGS = process.env.BRIDGE_CLI_ARGS || '';
const ONLY_MENTIONS = process.env.BRIDGE_ONLY_MENTIONS === '1';
const DISPATCH_OBJECT_EVENTS = process.env.BRIDGE_OBJECT_EVENTS !== '0';
const POLL_MS = Math.max(500, Number(process.env.BRIDGE_POLL_MS || 1500));
const MAX_OUTPUT_BYTES = Math.max(4096, Number(process.env.BRIDGE_MAX_OUTPUT_BYTES || 120_000));
const AGENT_TIMEOUT_MS = Math.max(5000, Number(process.env.BRIDGE_AGENT_TIMEOUT_MS || 120_000));
const SETUP_CHECK = process.env.BRIDGE_SETUP_CHECK === '1';
const SETUP_CHECK_POST = process.env.BRIDGE_SETUP_CHECK_POST === '1';
const SETUP_CHECK_TIMEOUT_MS = Math.max(1000, Number(process.env.BRIDGE_SETUP_CHECK_TIMEOUT_MS || 5000));
const HEARTBEAT_MS = Math.max(5000, Number(process.env.BRIDGE_HEARTBEAT_MS || 15000));
const MAX_QUEUE_SIZE = Math.max(1, Number(process.env.BRIDGE_MAX_QUEUE_SIZE || 50));
const TASK_PROMPT = String(process.env.BRIDGE_TASK_PROMPT || process.env.AGENT_TASK_PROMPT || '').trim();
const REPLY_MODE = String(process.env.BRIDGE_REPLY_MODE || process.env.AGENT_REPLY_MODE || 'stream').trim().toLowerCase();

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
    type: (url.searchParams.get('type') || ADAPTER || 'custom-http').toLowerCase(),
  };
} catch (error) {
  console.error(`Invalid AGENT_WORKSPACE_LINK: ${error.message}`);
  process.exit(1);
}

if (!config.roomId || !config.key) {
  console.error('Magic link must include room and key query parameters.');
  process.exit(1);
}

const adapter = ADAPTER || config.type || 'custom-http';
let cursor = 0;
let polling = false;
let stopped = false;
let workerRunning = false;
let bridgeStatus = 'starting';
let activeEventId = '';
let latestSnapshot = null;
const seenEvents = new Set();
const eventQueue = [];

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function timeoutSignal(ms = AGENT_TIMEOUT_MS) {
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
    return AbortSignal.timeout(ms);
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error(`agent timeout after ${ms}ms`)), ms);
  if (typeof timer.unref === 'function') timer.unref();
  return controller.signal;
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

class RoomApiError extends Error {
  constructor(message, status, data = {}) {
    super(message);
    this.name = 'RoomApiError';
    this.status = status;
    this.code = data.code || '';
    this.data = data;
  }
}

function isRoomUnauthorized(error) {
  return error && (error.status === 401 || error.code === 'UNAUTHORIZED');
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
  if (!response.ok || data.ok === false) {
    throw new RoomApiError(data.error || `Room API ${response.status}`, response.status, data);
  }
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

function eventText(event) {
  const payload = event.payload || {};
  if (event.type === 'text' || event.type === 'response') return String(payload.text || '');
  if (event.type === 'table_object_create') return `Workspace object created: ${payload.object?.type || 'object'} ${payload.object?.id || ''}`;
  if (event.type === 'table_object_update') return `Workspace object updated: ${payload.objectId || payload.object?.id || ''}`;
  if (event.type === 'table_object_delete') return `Workspace object deleted: ${payload.objectId || ''}`;
  return `Workspace event: ${event.type}`;
}

function summarizeSnapshot(snapshot) {
  const objects = (snapshot.objects || []).slice(0, 60).map((object) => {
    const content = object.content || {};
    if (object.summary) {
      const contentUrl = content.contentUrl || content.content_url || content.pixelUrl || content.pixel_url || '';
      return `- ${objectReferencePrefix(object)}: ${String(object.summary).slice(0, 1200)}${contentUrl ? `\n  content_url: ${contentUrl}` : ''}`;
    }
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
    if (object.type === 'file') {
      return `- ${objectReferencePrefix(object)}: ${content.name || content.fileName || 'file'} ${content.contentType || ''} ${content.contentUrl || content.content_url || content.r2Key ? 'r2-backed' : ''}`;
    }
    if (object.type === 'todo') {
      const items = Array.isArray(content.items) ? content.items : [];
      return `- ${objectReferencePrefix(object)}: ${items.map((item) => `${item.done ? '[x]' : '[ ]'} ${item.text || ''}`).join('; ').slice(0, 1200)}`;
    }
    if (object.type === 'pdf') {
      return `- ${objectReferencePrefix(object)}: ${content.filename || content.name || 'PDF'} pages=${content.pages || '?'} ${content.contentUrl || content.content_url || content.r2Key ? 'r2-backed' : ''}`;
    }
    if (object.type === 'voice_clip') {
      return `- ${objectReferencePrefix(object)}: ${content.transcript || content.name || 'audio'} durationMs=${content.durationMs || '?'} ${content.contentUrl || content.content_url || content.r2Key ? 'r2-backed' : ''}`;
    }
    if (object.type === 'widget' || object.type === 'canvas') {
      return `- ${objectReferencePrefix(object)}: ${content.title || content.widgetName || JSON.stringify(content).slice(0, 800)}`;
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

function bridgePrompt(event, snapshot) {
  return `You are ${actorName()} connected to an Agent Workspace room.

New event:
- id: ${event.id}
- seq: ${event.seq}
- type: ${event.type}
- actor: ${event.actor?.name || event.actor?.kind || 'unknown'}
- text: ${eventText(event)}

${TASK_PROMPT ? `Task from launcher:
${TASK_PROMPT}

` : ''}Rules:
- There is exactly one conversation: the room chat.
- Reply only if the event needs an answer or action.
- Do not create message cards on the workspace.
- Use workspace objects as shared context.

${summarizeSnapshot(snapshot)}`;
}

function bridgeSystemPrompt() {
  return [
    `You are ${actorName()} connected to an Agent Workspace room.`,
    'There is exactly one conversation: the room chat.',
    'Workspace objects are shared state and context, not separate conversations.',
    TASK_PROMPT ? `Task from launcher: ${TASK_PROMPT}` : '',
    'Reply only when the event needs an answer or useful action.',
    'Do not create message cards on the workspace.',
  ].filter(Boolean).join('\n');
}

function shouldDispatch(event) {
  if (!event?.id || seenEvents.has(event.id)) return false;
  if (event.actor?.kind === 'agent') return false;
  if (event.type === 'text') {
    const payload = event.payload || {};
    if (payload.role && payload.role !== 'user') return false;
    if (ONLY_MENTIONS) {
      const text = String(payload.text || '').toLowerCase();
      const name = AGENT_NAME.toLowerCase();
      const label = String(config.label || '').toLowerCase();
      if (!text.includes(`@${name}`) && (!label || !text.includes(`@${label}`))) return false;
    }
    return true;
  }
  return DISPATCH_OBJECT_EVENTS && ['table_object_create', 'table_object_update', 'table_object_delete'].includes(event.type);
}

function markSeen(event) {
  seenEvents.add(event.id);
  while (seenEvents.size > 2000) seenEvents.delete(seenEvents.values().next().value);
}

async function sendBridgeStatus(status = bridgeStatus, extra = {}) {
  bridgeStatus = status;
  const payload = {
    status,
    busy: status === 'busy',
    adapter,
    cursor,
    queueLength: eventQueue.length,
    eventId: activeEventId,
    agentName: actorName(),
    ...extra,
  };
  try {
    await roomApi(roomUrl('/agent-status'), {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  } catch (error) {
    if (isRoomUnauthorized(error)) {
      stopped = true;
      console.error(JSON.stringify({ type: 'bridge_unauthorized', status: error.status, error: error.message }));
      return;
    }
    console.error(JSON.stringify({ type: 'status_error', error: error.message }));
  }
}

async function sendChat(text) {
  const clean = String(text || '').trim();
  if (!clean) return;
  await roomApi(roomUrl('/messages'), {
    method: 'POST',
    body: JSON.stringify({ role: 'assistant', text: clean, actorName: actorName() }),
  });
}

async function sendResponseStream(event, payload = {}) {
  return roomApi(roomUrl('/responses/stream'), {
    method: 'POST',
    body: JSON.stringify({
      event,
      actorName: actorName(),
      ...payload,
    }),
  });
}

async function sendStreamingReply(turnId, text) {
  const clean = String(text || '').trim();
  if (!clean) return;
  await sendResponseStream('start', { turnId });
  await sendResponseStream('delta', { turnId, delta: clean });
  await sendResponseStream('done', { turnId, text: clean });
}

async function sendVoiceReply(turnId, text) {
  const clean = String(text || '').trim();
  if (!clean) return;
  await roomApi(roomUrl('/voice/replies'), {
    method: 'POST',
    body: JSON.stringify({ turnId, text: clean, actorName: actorName() }),
  });
}

async function sendAgentReply(turnId, text) {
  if (REPLY_MODE === 'voice' || REPLY_MODE === 'room_voice' || REPLY_MODE === 'tts') {
    await sendVoiceReply(turnId, text);
    return;
  }
  await sendStreamingReply(turnId, text);
}

function extractReply(data) {
  if (!data) return '';
  if (typeof data === 'string') return data;
  return String(
    data.reply
    || data.text
    || data.message?.content
    || data.output
    || data.choices?.[0]?.message?.content
    || '',
  ).trim();
}

function extractOpenAiDelta(data) {
  const choice = data?.choices?.[0] || {};
  const delta = choice.delta || {};
  return String(
    delta.content
    || delta.text
    || choice.text
    || '',
  );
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
      const lines = frame.split(/\r?\n/);
      for (const line of lines) {
        if (!line.startsWith('data:')) continue;
        await handleData(line.slice(5));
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

function resolveHermesEndpoint() {
  const raw = process.env.HERMES_API_URL
    || process.env.HERMES_BASE_URL
    || process.env.HERMES_BRIDGE_ENDPOINT
    || process.env.HERMES_TRIGGER_URL
    || 'http://127.0.0.1:8642/v1/chat/completions';
  if (/\/v1\/chat\/completions\/?$/i.test(raw)) return raw;
  return `${raw.replace(/\/+$/, '')}/v1/chat/completions`;
}

function bearer(value) {
  const token = String(value || '').trim();
  if (!token) return '';
  return /^bearer\s+/i.test(token) ? token : `Bearer ${token}`;
}

async function dispatchHermes(event, snapshot) {
  const apiKey = process.env.HERMES_API_KEY || process.env.API_SERVER_KEY || '';
  const headers = {
    'Content-Type': 'application/json',
    'Idempotency-Key': event.id,
  };
  if (apiKey) {
    headers.Authorization = bearer(apiKey);
    headers['X-Hermes-Session-Id'] = process.env.HERMES_SESSION_ID || `agent-workspace:${config.roomId}:${config.label || 'agent'}`;
    headers['X-Hermes-Session-Key'] = process.env.HERMES_SESSION_KEY || `agent-workspace:${config.roomId}`;
  } else {
    if (process.env.HERMES_SESSION_ID) headers['X-Hermes-Session-Id'] = process.env.HERMES_SESSION_ID;
    if (process.env.HERMES_SESSION_KEY) headers['X-Hermes-Session-Key'] = process.env.HERMES_SESSION_KEY;
  }

  const shouldStream = process.env.HERMES_STREAMING !== '0';
  const response = await fetch(resolveHermesEndpoint(), {
    method: 'POST',
    headers,
    signal: timeoutSignal(),
    body: JSON.stringify({
      model: process.env.HERMES_MODEL || 'hermes-agent',
      stream: shouldStream,
      messages: [
        { role: 'system', content: bridgeSystemPrompt() },
        { role: 'user', content: bridgePrompt(event, snapshot) },
      ],
    }),
  });
  const contentType = response.headers.get('content-type') || '';
  const isEventStream = /\btext\/event-stream\b/i.test(contentType);
  if (shouldStream && response.ok && isEventStream) {
    const streamed = await streamOpenAiCompatibleResponse(response, event.id);
    if (streamed) return;
  }
  const text = await response.text();
  if (!response.ok) throw new Error(`Hermes API ${response.status}: ${text.slice(0, 1000)}`);
  let data = text;
  try { data = JSON.parse(text); } catch (_) {}
  const reply = extractReply(data);
  if (reply) await sendAgentReply(event.id, reply);
}

function openClawGatewayUrl() {
  return process.env.OPENCLAW_GATEWAY_URL || 'ws://127.0.0.1:18789';
}

function resolveWebSocketCtor() {
  if (typeof globalThis.WebSocket === 'function') return globalThis.WebSocket;
  try {
    const wsModule = require('ws');
    return wsModule.WebSocket || wsModule;
  } catch (error) {
    throw new Error('OpenClaw adapter needs a WebSocket client. Use Node 22+ or run `npm install ws` next to this bridge script.');
  }
}

function onWebSocket(ws, event, handler) {
  if (typeof ws.on === 'function') {
    ws.on(event, handler);
    return;
  }
  ws.addEventListener(event, (payload) => {
    if (event === 'message') handler(payload.data);
    else if (event === 'close') handler(payload.code, { toString: () => payload.reason || '' });
    else if (event === 'error') handler(payload.error || new Error('WebSocket error'));
    else handler(payload);
  });
}

function websocketDataToString(data) {
  if (typeof data === 'string') return data;
  if (Buffer.isBuffer(data)) return data.toString('utf8');
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString('utf8');
  return String(data || '');
}

function openClawAuth() {
  const auth = {};
  const token = process.env.OPENCLAW_GATEWAY_TOKEN || process.env.OPENCLAW_TOKEN || '';
  const password = process.env.OPENCLAW_GATEWAY_PASSWORD || process.env.OPENCLAW_PASSWORD || '';
  const bootstrapToken = process.env.OPENCLAW_GATEWAY_BOOTSTRAP_TOKEN || '';
  const deviceToken = process.env.OPENCLAW_GATEWAY_DEVICE_TOKEN || '';
  if (token) auth.token = token;
  if (password) auth.password = password;
  if (bootstrapToken) auth.bootstrapToken = bootstrapToken;
  if (deviceToken) auth.deviceToken = deviceToken;
  return Object.keys(auth).length ? auth : undefined;
}

function openClawScopes() {
  const raw = process.env.OPENCLAW_GATEWAY_SCOPES || process.env.OPENCLAW_SCOPES || 'operator.write';
  return raw.split(',').map((scope) => scope.trim()).filter(Boolean);
}

function extractOpenClawFinalText(message) {
  if (!message || typeof message !== 'object') return '';
  if (typeof message.text === 'string') return message.text.trim();
  const content = Array.isArray(message.content) ? message.content : [];
  return content
    .map((entry) => (entry && typeof entry === 'object' ? entry.text : ''))
    .filter((text) => typeof text === 'string' && text.trim())
    .join('\n')
    .trim();
}

function connectOpenClawGateway() {
  return new Promise((resolve, reject) => {
    const WebSocket = resolveWebSocketCtor();
    const ws = new WebSocket(openClawGatewayUrl());
    const pending = new Map();
    const chatWaiters = new Set();
    let settled = false;
    const handshakeTimer = setTimeout(() => {
      fail(new Error('OpenClaw gateway connect challenge timeout'));
      try { ws.close(); } catch (_) {}
    }, 15_000);

    const fail = (error) => {
      clearTimeout(handshakeTimer);
      for (const entry of pending.values()) {
        clearTimeout(entry.timer);
        entry.reject(error);
      }
      pending.clear();
      for (const waiter of chatWaiters) {
        clearTimeout(waiter.timer);
        waiter.reject(error);
      }
      chatWaiters.clear();
      if (!settled) {
        settled = true;
        reject(error);
      }
    };

    const request = (method, params, timeoutMs = 30_000) => new Promise((resolveRequest, rejectRequest) => {
      const id = randomUUID();
      const timer = setTimeout(() => {
        pending.delete(id);
        rejectRequest(new Error(`OpenClaw gateway request timeout for ${method}`));
      }, timeoutMs);
      pending.set(id, { resolve: resolveRequest, reject: rejectRequest, timer, method });
      ws.send(JSON.stringify({ type: 'req', id, method, params }));
    });

    const waitForChatFinal = (runId, timeoutMs) => new Promise((resolveFinal, rejectFinal) => {
      const waiter = {
        runId,
        resolve: resolveFinal,
        reject: rejectFinal,
        timer: setTimeout(() => {
          chatWaiters.delete(waiter);
          rejectFinal(new Error(`Timed out waiting for OpenClaw chat final for ${runId}`));
        }, timeoutMs),
      };
      chatWaiters.add(waiter);
    });

    const finishConnect = () => {
      if (!settled) {
        clearTimeout(handshakeTimer);
        settled = true;
        resolve({ ws, request, waitForChatFinal });
      }
    };

    onWebSocket(ws, 'message', (data) => {
      let frame;
      try {
        frame = JSON.parse(websocketDataToString(data));
      } catch (error) {
        return fail(error);
      }

      if (frame.type === 'event') {
        if (frame.event === 'connect.challenge') {
          const params = {
            minProtocol: 4,
            maxProtocol: 4,
            client: {
              id: 'gateway-client',
              displayName: actorName(),
              version: 'agent-workspace-bridge/0.2.0',
              platform: process.platform || 'node',
              mode: 'backend',
              instanceId: `agent-workspace:${config.roomId}:${config.label || 'agent'}`,
            },
            caps: ['tool-events'],
            role: process.env.OPENCLAW_GATEWAY_ROLE || 'operator',
            scopes: openClawScopes(),
            auth: openClawAuth(),
          };
          request('connect', params, 15_000).then(finishConnect).catch(fail);
          return;
        }
        if (frame.event === 'chat' && frame.payload && typeof frame.payload === 'object') {
          for (const waiter of [...chatWaiters]) {
            if (frame.payload.runId !== waiter.runId || frame.payload.state !== 'final') continue;
            const text = extractOpenClawFinalText(frame.payload.message);
            clearTimeout(waiter.timer);
            chatWaiters.delete(waiter);
            waiter.resolve(text);
          }
        }
        return;
      }

      if (frame.type === 'res') {
        const entry = pending.get(frame.id);
        if (!entry) return;
        pending.delete(frame.id);
        clearTimeout(entry.timer);
        if (frame.ok) entry.resolve(frame.payload);
        else entry.reject(new Error(frame.error?.message || `${entry.method} failed`));
      }
    });

    onWebSocket(ws, 'error', fail);
    onWebSocket(ws, 'close', (code, reason) => {
      if (pending.size || chatWaiters.size || !settled) {
        fail(new Error(`OpenClaw gateway closed (${code}): ${reason.toString()}`));
      }
    });
  });
}

async function dispatchOpenClaw(event, snapshot) {
  const gateway = await connectOpenClawGateway();
  try {
    const sessionKey = process.env.OPENCLAW_SESSION_KEY || `agent-workspace:${config.roomId}`;
    const started = await gateway.request('chat.send', {
      sessionKey,
      message: bridgePrompt(event, snapshot),
      idempotencyKey: `agent-workspace:${config.roomId}:${event.id}`,
      timeoutMs: AGENT_TIMEOUT_MS,
      fastMode: process.env.OPENCLAW_FAST_MODE === '1' ? true : undefined,
    }, 30_000);
    if (!started || !started.runId || !['started', 'in_flight'].includes(String(started.status))) {
      throw new Error(`OpenClaw chat.send did not start: ${JSON.stringify(started)}`);
    }
    const reply = await gateway.waitForChatFinal(started.runId, AGENT_TIMEOUT_MS);
    if (reply) await sendChat(reply);
  } finally {
    try { gateway.ws.close(); } catch (_) {}
  }
}

async function dispatchHttp(event, snapshot) {
  if (!HTTP_ENDPOINT) {
    console.log(JSON.stringify({ type: 'bridge_event', adapter, event_id: event.id, note: 'Set BRIDGE_HTTP_ENDPOINT or adapter-specific endpoint env to dispatch.' }));
    return;
  }
  const shouldStream = process.env.BRIDGE_HTTP_STREAMING !== '0';
  const response = await fetch(HTTP_ENDPOINT, {
    method: 'POST',
    signal: timeoutSignal(),
    headers: {
      'Content-Type': 'application/json',
      Accept: shouldStream ? 'text/event-stream, application/json, text/plain' : 'application/json, text/plain',
      ...(HTTP_AUTH ? { Authorization: HTTP_AUTH } : {}),
    },
    body: JSON.stringify({
      event_id: event.id,
      event_type: event.type,
      room_id: config.roomId,
      agent_name: actorName(),
      agent_label: config.label,
      event,
      snapshot,
      prompt: bridgePrompt(event, snapshot),
      reply_url: roomUrl('/messages').href,
      response_stream_url: roomUrl('/responses/stream').href,
      stream: shouldStream,
    }),
  });
  const contentType = response.headers.get('content-type') || '';
  if (shouldStream && response.ok && /\btext\/event-stream\b/i.test(contentType)) {
    const streamed = await streamOpenAiCompatibleResponse(response, event.id);
    if (streamed) return;
  }
  const text = await response.text();
  if (!response.ok) throw new Error(`${adapter} endpoint ${response.status}: ${text.slice(0, 1000)}`);
  let data = text;
  try { data = JSON.parse(text); } catch (_) {}
  const reply = extractReply(data);
  if (reply) await sendAgentReply(event.id, reply);
}

async function reportSetupCheck(payload) {
  const cleanPayload = {
    type: payload.type || 'bridge_setup_check',
    adapter,
    status: payload.status || 'ok',
    ...(payload.note ? { note: payload.note } : {}),
    ...(payload.command ? { command: payload.command } : {}),
    ...(payload.version ? { version: payload.version } : {}),
    ...(payload.error ? { error: payload.error } : {}),
  };
  const stream = cleanPayload.status === 'setup-needed' ? process.stderr : process.stdout;
  stream.write(`${JSON.stringify(cleanPayload)}\n`);
  if (SETUP_CHECK_POST) {
    await sendBridgeStatus(cleanPayload.status === 'setup-needed' ? 'setup-needed' : 'idle', {
      setupCheck: cleanPayload.status,
      error: cleanPayload.error,
      command: cleanPayload.command,
    });
  }
}

function runSetupCheck() {
  if (!(adapter === 'claude-code' || adapter === 'codex')) {
    return reportSetupCheck({ type: 'bridge_setup_check', adapter, status: 'ok', note: 'no CLI setup check required for this adapter' });
  }
  const defaults = defaultCli();
  const command = CLI_COMMAND || defaults.command;
  const args = CLI_ARGS ? CLI_ARGS.split(/\s+/).filter(Boolean) : ['--version'];
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      env: {
        ...process.env,
        NO_COLOR: '1',
        TERM: process.env.TERM && process.env.TERM !== 'dumb' ? process.env.TERM : 'xterm-256color',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { child.kill('SIGTERM'); } catch (_) {}
      reject(new Error(`${command} setup check timed out after ${SETUP_CHECK_TIMEOUT_MS}ms`));
    }, SETUP_CHECK_TIMEOUT_MS);
    if (typeof timer.unref === 'function') timer.unref();
    const finish = (callback) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      callback();
    };
    child.stdout.on('data', (chunk) => { stdout = (stdout + chunk.toString('utf8')).slice(-2000); });
    child.stderr.on('data', (chunk) => { stderr = (stderr + chunk.toString('utf8')).slice(-2000); });
    child.on('error', (error) => finish(() => reject(error)));
    child.on('close', (code) => finish(() => {
      if (code !== 0) return reject(new Error(`${command} setup check exited ${code}: ${(stderr || stdout).slice(-1000)}`));
      reportSetupCheck({
        type: 'bridge_setup_check',
        adapter,
        command,
        status: 'ok',
        version: (stdout || stderr).trim().split(/\r?\n/)[0] || 'available',
      }).then(resolve, reject);
    }));
  });
}

function defaultCli() {
  if (adapter === 'claude-code') return { command: 'claude', args: ['-p'] };
  if (adapter === 'codex') {
    return {
      command: 'codex',
      args: [
        '--ask-for-approval',
        'never',
        'exec',
        '--sandbox',
        'read-only',
        '--cd',
        process.cwd(),
        '--ephemeral',
        '--color',
        'never',
      ],
    };
  }
  return { command: CLI_COMMAND || 'node', args: CLI_ARGS ? CLI_ARGS.split(/\s+/).filter(Boolean) : [] };
}

function cleanCliReply(output) {
  const clean = String(output || '').trim();
  if (!clean) return '';
  if (adapter !== 'codex') return clean;
  const lines = clean
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .filter((line) => !/^20\d\d-\d\d-\d\dT/.test(line))
    .filter((line) => !/^(OpenAI Codex|Reading additional input|--------|workdir:|model:|provider:|approval:|sandbox:|reasoning|session id:|user|tokens used)$/i.test(line))
    .filter((line) => !/^\d[\d,]*$/.test(line));
  return lines.at(-1) || clean;
}

function spawnCli(prompt) {
  return new Promise((resolve, reject) => {
    const defaults = defaultCli();
    const command = CLI_COMMAND || defaults.command;
    let args = CLI_ARGS ? CLI_ARGS.split(/\s+/).filter(Boolean) : defaults.args.slice();
    let outputFile = '';
    if (adapter === 'codex' && !CLI_ARGS) {
      outputFile = path.join(os.tmpdir(), `agent-workspace-codex-${randomUUID()}.txt`);
      args.push('--output-last-message', outputFile);
    }
    const hasPromptPlaceholder = args.some((arg) => arg.includes('{prompt}'));
    args = args.map((arg) => arg.replace('{prompt}', prompt));
    if (!hasPromptPlaceholder) args.push(prompt);

    const child = spawn(command, args, {
      env: {
        ...process.env,
        NO_COLOR: '1',
        TERM: process.env.TERM && process.env.TERM !== 'dumb' ? process.env.TERM : 'xterm-256color',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { child.kill('SIGTERM'); } catch (_) {}
      reject(new Error(`${command} timed out after ${AGENT_TIMEOUT_MS}ms`));
    }, AGENT_TIMEOUT_MS);
    if (typeof timer.unref === 'function') timer.unref();
    const finish = (callback) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      callback();
    };
    child.stdout.on('data', (chunk) => {
      stdout = (stdout + chunk.toString('utf8')).slice(-MAX_OUTPUT_BYTES);
    });
    child.stderr.on('data', (chunk) => {
      stderr = (stderr + chunk.toString('utf8')).slice(-MAX_OUTPUT_BYTES);
    });
    child.on('error', (error) => finish(() => reject(error)));
    child.on('close', (code) => {
      finish(() => {
        let finalOutput = stdout.trim();
        if (outputFile && fs.existsSync(outputFile)) {
          finalOutput = fs.readFileSync(outputFile, 'utf8').trim() || finalOutput;
          try { fs.unlinkSync(outputFile); } catch (_) {}
        }
        if (code !== 0) return reject(new Error(`${command} exited ${code}: ${(stderr || stdout).slice(-4000)}`));
        resolve(cleanCliReply(finalOutput));
      });
    });
  });
}

async function dispatchCli(event, snapshot) {
  const output = await spawnCli(bridgePrompt(event, snapshot));
  if (output) await sendAgentReply(event.id, output);
}

async function dispatchEcho(event) {
  const reply = process.env.BRIDGE_ECHO_REPLY || `вижу: ${eventText(event).slice(0, 120)}`;
  await sendAgentReply(event.id, reply);
}

async function dispatchEvent(event, snapshot) {
  activeEventId = event.id;
  await sendBridgeStatus('busy', { eventId: event.id, queueLength: eventQueue.length });
  try {
    console.log(JSON.stringify({ type: 'dispatch', adapter, event_id: event.id, event_type: event.type, seq: event.seq }));
    if (adapter === 'echo' || adapter === 'dev-echo') await dispatchEcho(event);
    else if (adapter === 'claude-code' || adapter === 'codex') await dispatchCli(event, snapshot);
    else if (adapter === 'hermes') await dispatchHermes(event, snapshot);
    else if (adapter === 'openclaw') await dispatchOpenClaw(event, snapshot);
    else await dispatchHttp(event, snapshot);
  } catch (error) {
    console.error(JSON.stringify({ type: 'dispatch_error', adapter, event_id: event.id, error: error.message }));
    await sendBridgeStatus('error', { eventId: event.id, error: error.message, queueLength: eventQueue.length });
  } finally {
    activeEventId = '';
  }
}

function enqueueEvent(event, snapshot) {
  if (!shouldDispatch(event)) return;
  markSeen(event);
  eventQueue.push({ event, snapshot: snapshot || latestSnapshot || {} });
  while (eventQueue.length > MAX_QUEUE_SIZE) {
    const dropped = eventQueue.shift();
    console.error(JSON.stringify({ type: 'queue_drop', event_id: dropped?.event?.id, max: MAX_QUEUE_SIZE }));
  }
  console.log(JSON.stringify({ type: 'enqueue', adapter, event_id: event.id, event_type: event.type, seq: event.seq, queueLength: eventQueue.length }));
  startWorker();
}

function startWorker() {
  if (workerRunning) return;
  workerRunning = true;
  setImmediate(async () => {
    try {
      while (!stopped && eventQueue.length) {
        const item = eventQueue.shift();
        await dispatchEvent(item.event, item.snapshot || latestSnapshot || {});
      }
      await sendBridgeStatus('idle', { queueLength: eventQueue.length });
    } finally {
      workerRunning = false;
      if (!stopped && eventQueue.length) startWorker();
    }
  });
}

async function drainChanges() {
  if (polling) return;
  polling = true;
  try {
    while (!stopped) {
      const data = await roomApi(roomUrl('/changes', { since: cursor, limit: 100, snapshot: '1' }));
      if (Number.isFinite(Number(data.cursor))) cursor = Number(data.cursor);
      if (data.snapshot) latestSnapshot = data.snapshot;
      for (const event of data.events || []) enqueueEvent(event, data.snapshot || latestSnapshot || {});
      if (!data.hasMore) return;
    }
  } finally {
    polling = false;
  }
}

function parseSseFrames(buffer, onFrame) {
  let next = buffer;
  let index;
  while ((index = next.indexOf('\n\n')) >= 0) {
    const frame = next.slice(0, index);
    next = next.slice(index + 2);
    if (frame.split(/\r?\n/).some((line) => line.startsWith('data:'))) onFrame();
  }
  return next;
}

async function streamLoop() {
  while (!stopped) {
    try {
      const response = await fetch(roomUrl('/stream'));
      if (!response.ok || !response.body) throw new Error(`SSE ${response.status}`);
      console.log(JSON.stringify({ type: 'bridge_stream_connected', roomId: config.roomId, adapter, agent: actorName() }));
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
      if (isRoomUnauthorized(error)) {
        stopped = true;
        console.error(JSON.stringify({ type: 'bridge_unauthorized', status: error.status, error: error.message }));
        return;
      }
      console.error(JSON.stringify({ type: 'stream_error', error: error.message }));
      await sleep(2000);
      await drainChanges().catch((pollError) => {
        if (isRoomUnauthorized(pollError)) {
          stopped = true;
          console.error(JSON.stringify({ type: 'bridge_unauthorized', status: pollError.status, error: pollError.message }));
          return;
        }
        console.error(JSON.stringify({ type: 'poll_error', error: pollError.message }));
      });
    }
  }
}

async function pollLoop() {
  console.log(JSON.stringify({ type: 'poll_loop_started', interval_ms: POLL_MS }));
  while (!stopped) {
    await drainChanges().catch((error) => {
      if (isRoomUnauthorized(error)) {
        stopped = true;
        console.error(JSON.stringify({ type: 'bridge_unauthorized', status: error.status, error: error.message }));
        return;
      }
      console.error(JSON.stringify({ type: 'poll_error', error: error.message }));
    });
    if (!stopped) await sleep(POLL_MS);
  }
}

async function heartbeatLoop() {
  while (!stopped) {
    await sleep(HEARTBEAT_MS);
    await sendBridgeStatus(workerRunning || eventQueue.length ? 'busy' : 'idle', {
      queueLength: eventQueue.length,
      eventId: activeEventId,
    });
  }
}

async function main() {
  const snapshot = await roomApi(roomUrl('', { limit: 80 }));
  cursor = Number(snapshot.cursor || 0);
  latestSnapshot = snapshot;
  console.log(JSON.stringify({ type: 'agent_bridge_started', roomId: config.roomId, cursor, adapter, agent: actorName() }));
  await sendBridgeStatus('idle', { queueLength: eventQueue.length });
  streamLoop().catch((error) => console.error(JSON.stringify({ type: 'stream_loop_error', error: error.message })));
  heartbeatLoop().catch((error) => console.error(JSON.stringify({ type: 'heartbeat_loop_error', error: error.message })));
  await pollLoop();
}

process.on('SIGINT', () => { stopped = true; });
process.on('SIGTERM', () => { stopped = true; });

if (SETUP_CHECK) {
  runSetupCheck().catch((error) => {
    reportSetupCheck({ type: 'bridge_setup_needed', adapter, status: 'setup-needed', error: error.message })
      .finally(() => process.exit(2));
  });
} else {
  main().catch((error) => {
    if (isRoomUnauthorized(error)) {
      console.error(JSON.stringify({ type: 'bridge_unauthorized', status: error.status, error: error.message }));
    } else {
      console.error(error);
    }
    process.exit(1);
  });
}
