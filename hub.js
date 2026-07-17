const http = require('http');
const dns = require('dns').promises;
const fs = require('fs');
const net = require('net');
const path = require('path');
const { S3Client, PutObjectCommand, GetObjectCommand } = require('@aws-sdk/client-s3');
const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');
const { WebSocketServer } = require('ws');
const { LocalDb, DB_PATH, MAX_ROOMS, normalizeAgentLabel, normalizeAgentType, randomId } = require('./local-db');
const { summarizeWorkspaceObject, cardReference, workspaceObjectTitle, objectReferenceLabel } = require('./workspace-framework');

const PORT = process.env.PORT || 3456;
const PUBLIC_DIR = path.join(__dirname, 'public');
const APP_DIST_DIR = process.env.APP_DIST_DIR
  ? path.resolve(process.env.APP_DIST_DIR)
  : path.join(__dirname, 'app', 'dist');
const MAX_JSON_BODY = Number(process.env.MAX_JSON_BODY || 1_500_000);
const MAX_LINK_PREVIEW_BYTES = Number(process.env.MAX_LINK_PREVIEW_BYTES || 700_000);
const LINK_PREVIEW_TIMEOUT_MS = Number(process.env.LINK_PREVIEW_TIMEOUT_MS || 8000);
const LINK_PREVIEW_MAX_REDIRECTS = Number(process.env.LINK_PREVIEW_MAX_REDIRECTS || 5);
const LINK_PREVIEW_ALLOW_PRIVATE = process.env.LINK_PREVIEW_ALLOW_PRIVATE === '1';
const DEFAULT_ROOM_TITLE = process.env.DEFAULT_ROOM_TITLE || 'Agent Workspace';
const R2_BUCKET = process.env.R2_BUCKET || process.env.CLOUDFLARE_R2_BUCKET || '';
const R2_ACCOUNT_ID = process.env.R2_ACCOUNT_ID || process.env.CLOUDFLARE_ACCOUNT_ID || '';
const R2_ENDPOINT = process.env.R2_ENDPOINT || (R2_ACCOUNT_ID ? `https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com` : '');
const R2_ACCESS_KEY_ID = process.env.R2_ACCESS_KEY_ID || process.env.AWS_ACCESS_KEY_ID || '';
const R2_SECRET_ACCESS_KEY = process.env.R2_SECRET_ACCESS_KEY || process.env.AWS_SECRET_ACCESS_KEY || '';
const R2_REGION = process.env.R2_REGION || 'auto';
const R2_KEY_PREFIX = process.env.R2_KEY_PREFIX || 'agent-workspace';
const R2_UPLOAD_URL_TTL_SECONDS = Math.max(60, Math.min(3600, Number(process.env.R2_UPLOAD_URL_TTL_SECONDS || 900)));
const R2_READ_URL_TTL_SECONDS = Math.max(60, Math.min(86400, Number(process.env.R2_READ_URL_TTL_SECONDS || 900)));
const MAX_R2_UPLOAD_BYTES = Number(process.env.MAX_R2_UPLOAD_BYTES || 50 * 1024 * 1024);
const db = new LocalDb();
db.load();
db.disconnectAllParticipants();

const rooms = new Map();
const activeParticipantTokens = new Map();
const streams = new Map();
const activeStreamCounts = new Map();
const sttSessions = new Map();
const ttsSessions = new Map();
const changeWaiters = new Map();
let r2Client = null;

const MAX_STT_CHUNK_BYTES = Number(process.env.MAX_STT_CHUNK_BYTES || 768 * 1024);
const MAX_STT_SESSION_BYTES = Number(process.env.MAX_STT_SESSION_BYTES || 8 * 1024 * 1024);
const STT_SESSION_TTL_MS = Number(process.env.STT_SESSION_TTL_MS || 2 * 60 * 1000);
const STT_TRACE_ENABLED = process.env.VOICE_HUB_STT_TRACE === '1' || process.env.STT_TRACE === '1';
const STT_TRACE_TEXT = process.env.VOICE_HUB_STT_TRACE_TEXT === '1' || process.env.STT_TRACE_TEXT === '1';
const MAX_TTS_TEXT_CHUNK_CHARS = Number(process.env.MAX_TTS_TEXT_CHUNK_CHARS || 600);
const TTS_SESSION_TTL_MS = Number(process.env.TTS_SESSION_TTL_MS || 2 * 60 * 1000);
const REPLICA_ID = process.env.RAILWAY_REPLICA_ID || process.env.REPLICA_ID || '';
const ROOM_STATE_BACKEND = process.env.ROOM_STATE_BACKEND || 'local-json';
const SHARED_ROOM_STATE_READY = process.env.SHARED_ROOM_STATE_READY === '1';
const SINGLE_USER_DEV_MODE = process.env.VOICE_HUB_SINGLE_USER === '1';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
};

function sendJson(res, status, payload) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(payload));
}

function pathInside(root, filePath) {
  const relative = path.relative(root, filePath);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

function staticRoots() {
  const appIndex = path.join(APP_DIST_DIR, 'index.html');
  return fs.existsSync(appIndex) ? [APP_DIST_DIR, PUBLIC_DIR] : [PUBLIC_DIR];
}

function serveStatic(res, pathname) {
  const normalizedPathname = pathname === '/' ? '/index.html' : pathname;
  const roots = staticRoots();
  const candidates = [];

  for (const root of roots) {
    const filePath = path.resolve(root, `.${normalizedPathname}`);
    if (!pathInside(root, filePath)) {
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }
    candidates.push(filePath);
  }

  function tryCandidate(index) {
    const filePath = candidates[index];
    if (!filePath) {
      res.writeHead(404);
      res.end('Not found');
      return;
    }

    fs.stat(filePath, (err, stat) => {
      if (err) {
        if (err.code === 'ENOENT' && index + 1 < candidates.length) {
          tryCandidate(index + 1);
          return;
        }
        res.writeHead(err.code === 'ENOENT' ? 404 : 500);
        res.end(err.code === 'ENOENT' ? 'Not found' : 'Server error');
        return;
      }
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
        'Content-Length': stat.size,
        'Cache-Control': ['.html', '.js', '.css', '.json'].includes(ext)
          ? 'no-store'
          : 'public, max-age=3600',
      });
      fs.createReadStream(filePath).pipe(res);
    });
  }

  tryCandidate(0);
}

function readJsonBody(req, limit = MAX_JSON_BODY) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > limit) {
        reject(new Error('request body too large'));
        req.destroy();
      }
    });
    req.on('end', () => {
      if (!raw) return resolve({});
      try { resolve(JSON.parse(raw)); } catch (error) { reject(error); }
    });
    req.on('error', reject);
  });
}

function normalizeHighlightRequest(body = {}) {
  const objectId = String(body.objectId || body.object_id || '').trim().slice(0, 140);
  if (!objectId) throw new Error('objectId is required');
  const ttlMs = Math.max(1000, Math.min(60000, Number(body.ttlMs || body.ttl_ms || 12000) || 12000));
  const color = String(body.color || 'amber').trim().replace(/[^a-z0-9#_-]/gi, '').slice(0, 32) || 'amber';
  const selection = body.selection && typeof body.selection === 'object' && !Array.isArray(body.selection) ? body.selection : null;
  const note = String(body.note || body.text || '').trim().slice(0, 500);
  return {
    objectId,
    selection,
    color,
    ttlMs,
    expiresAt: new Date(Date.now() + ttlMs).toISOString(),
    ...(note ? { note } : {}),
  };
}

function routeParams(pathname, pattern) {
  const parts = pathname.split('/').filter(Boolean);
  const spec = pattern.split('/').filter(Boolean);
  if (parts.length !== spec.length) return null;
  const params = {};
  for (let i = 0; i < spec.length; i++) {
    if (spec[i].startsWith(':')) params[spec[i].slice(1)] = decodeURIComponent(parts[i]);
    else if (spec[i] !== parts[i]) return null;
  }
  return params;
}

function publicBaseUrl(req) {
  const proto = req.headers['x-forwarded-proto'] || (req.socket.encrypted ? 'https' : 'http');
  const host = req.headers.host || `localhost:${PORT}`;
  return `${proto}://${host}`;
}

function r2Configured() {
  return Boolean(R2_BUCKET && R2_ENDPOINT && R2_ACCESS_KEY_ID && R2_SECRET_ACCESS_KEY);
}

function multiReplicaReady() {
  return ROOM_STATE_BACKEND !== 'local-json' && SHARED_ROOM_STATE_READY;
}

function getR2Client() {
  if (!r2Configured()) throw new Error('R2 is not configured');
  if (!r2Client) {
    r2Client = new S3Client({
      region: R2_REGION,
      endpoint: R2_ENDPOINT,
      forcePathStyle: true,
      credentials: {
        accessKeyId: R2_ACCESS_KEY_ID,
        secretAccessKey: R2_SECRET_ACCESS_KEY,
      },
    });
  }
  return r2Client;
}

function safePathSegment(value, fallback = 'item', options = {}) {
  const { trimDashes = true } = options;
  let clean = String(value || '')
    .trim()
    .replace(/[/\\]+/g, '-')
    .replace(/[^a-z0-9._ -]+/gi, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .slice(0, 120);
  if (trimDashes) clean = clean.replace(/^-+|-+$/g, '');
  return clean || fallback;
}

function extensionForContentType(contentType) {
  const type = String(contentType || '').split(';')[0].trim().toLowerCase();
  if (type === 'image/jpeg') return '.jpg';
  if (type === 'image/png') return '.png';
  if (type === 'image/webp') return '.webp';
  if (type === 'image/gif') return '.gif';
  if (type === 'audio/mpeg') return '.mp3';
  if (type === 'audio/wav') return '.wav';
  if (type === 'audio/webm') return '.webm';
  if (type === 'application/pdf') return '.pdf';
  if (type === 'text/plain') return '.txt';
  return '';
}

function r2KeyForRoomObject(room, roomId, fileName, contentType, purpose = 'objects') {
  const owner = safePathSegment(room?.ownerAddress || 'local-user', 'local-user');
  const cleanRoom = safePathSegment(roomId, 'room', { trimDashes: false });
  const cleanPurpose = safePathSegment(purpose, 'objects');
  const baseName = safePathSegment(path.basename(String(fileName || 'upload')), 'upload');
  const ext = path.extname(baseName) || extensionForContentType(contentType);
  const stem = safePathSegment(baseName.replace(/\.[^.]*$/, ''), 'upload');
  const nonce = Math.random().toString(36).slice(2, 10);
  return `${safePathSegment(R2_KEY_PREFIX, 'agent-workspace')}/users/${owner}/rooms/${cleanRoom}/${cleanPurpose}/${Date.now()}-${nonce}-${stem}${ext}`;
}

function objectR2Key(object) {
  const content = object?.content || {};
  return content.r2Key || content.r2_key || content.storage?.key || '';
}

function objectContentType(object) {
  const content = object?.content || {};
  return content.contentType || content.content_type || content.storage?.contentType || 'application/octet-stream';
}

function objectFileName(object) {
  const content = object?.content || {};
  return safePathSegment(content.name || content.fileName || `${object?.id || 'object'}`, 'object');
}

async function signR2Upload({ key, contentType }) {
  const command = new PutObjectCommand({
    Bucket: R2_BUCKET,
    Key: key,
    ContentType: contentType || 'application/octet-stream',
  });
  return getSignedUrl(getR2Client(), command, { expiresIn: R2_UPLOAD_URL_TTL_SECONDS });
}

async function signR2Read({ key, contentType, fileName }) {
  const command = new GetObjectCommand({
    Bucket: R2_BUCKET,
    Key: key,
    ResponseContentType: contentType || undefined,
    ResponseContentDisposition: fileName ? `inline; filename="${String(fileName).replace(/"/g, '')}"` : undefined,
  });
  return getSignedUrl(getR2Client(), command, { expiresIn: R2_READ_URL_TTL_SECONDS });
}

function roomUrls(req, roomId, browserKey, agentKey) {
  const base = publicBaseUrl(req);
  const wsProto = base.startsWith('https:') ? 'wss:' : 'ws:';
  const host = new URL(base).host;
  const agentRecord = db.verifyRoomKeyRecord(roomId, agentKey, ['agent']);
  const agentLabel = agentRecord?.label || '';
  const agentType = normalizeAgentType(agentRecord?.agentType || 'mcp');
  const mode = agentType === 'mcp' ? 'mcp' : (agentType === 'https' ? 'https' : 'bridge');
  const labelParam = agentLabel ? `&agent=${encodeURIComponent(agentLabel)}` : '';
  const typeParam = `&type=${encodeURIComponent(agentType)}&mode=${encodeURIComponent(mode)}`;
  return {
    joinUrl: `${base}/?room=${encodeURIComponent(roomId)}&key=${encodeURIComponent(browserKey)}`,
    agentUrl: `${base}/agent-connect.html?room=${encodeURIComponent(roomId)}&key=${encodeURIComponent(agentKey)}${labelParam}${typeParam}`,
    wsUrl: `${wsProto}//${host}/ws/${encodeURIComponent(roomId)}?key=${encodeURIComponent(browserKey)}`,
    agentWsUrl: `${wsProto}//${host}/ws/${encodeURIComponent(roomId)}?key=${encodeURIComponent(agentKey)}&kind=agent${labelParam}`,
    agentEnv: `Open ${base}/agent-connect.html?room=${roomId}&key=${agentKey}${labelParam}${typeParam} for this ${agentType} connector key.`,
  };
}

function getKey(parsedUrl, req) {
  return parsedUrl.searchParams.get('key') || req.headers['x-room-key'] || '';
}

function authorizeRoom(req, parsedUrl, roomId, acceptedKinds = ['browser', 'agent']) {
  const key = getKey(parsedUrl, req);
  const expandedKinds = new Set(acceptedKinds);
  if (expandedKinds.has('browser')) {
    expandedKinds.add('admin');
    expandedKinds.add('guest');
  }
  if (expandedKinds.has('admin')) {
    expandedKinds.add('browser');
    if (SINGLE_USER_DEV_MODE) {
      // Dev prototype mode: there is only one human user, so old guest/browser links
      // can perform human/admin actions. Agent keys are intentionally NOT promoted.
      expandedKinds.add('guest');
    }
  }
  const record = db.verifyRoomKeyRecord(roomId, key, [...expandedKinds]);
  return record ? { kind: record.kind, key, keyId: record.id, label: record.label || null } : null;
}

function namedActor(name, label) {
  const base = String(name || '').trim() || 'Agent';
  const suffix = String(label || '').trim();
  if (!suffix || base.includes(`[${suffix}]`)) return base;
  if (base.toLowerCase() === suffix.toLowerCase()) return base;
  return `${base} [${suffix}]`;
}

function actorNameForMessage(ws, msg) {
  return ws.clientKind === 'agent'
    ? namedActor(msg.actorName || msg.name || 'Agent', ws.agentLabel)
    : (msg.actorName || msg.name || ws.clientKind);
}

function turnIdForMessage(msg) {
  const value = String(msg.turnId || msg.turn_id || '').trim();
  return value ? value.slice(0, 100) : randomId('turn');
}

function durableResponseExists(roomId, turnId) {
  if (!turnId) return false;
  return db.recentEvents(roomId, 200).some((event) => (
    event.type === 'response'
    && String(event.payload?.turnId || '') === String(turnId)
  ));
}

function sttSessionKey(roomId, turnId) {
  return `${roomId}:${turnId}`;
}

function sttTextSummary(text) {
  const value = String(text || '');
  return {
    textLength: value.length,
    ...(STT_TRACE_TEXT && value ? { transcript: value } : {}),
  };
}

function sttSessionSummary(session) {
  if (!session) return {};
  return {
    sessionBytes: Number(session.bytes || 0),
    sessionChunks: Array.isArray(session.chunks) ? session.chunks.length : 0,
    format: session.format || '',
    languageSet: Boolean(session.language),
    promptSet: Boolean(session.prompt),
    ageMs: Math.max(0, Date.now() - Number(session.createdAt || Date.now())),
  };
}

function sttTrace(event, data = {}) {
  if (!STT_TRACE_ENABLED) return;
  console.info(`[stt] ${JSON.stringify({
    ts: new Date().toISOString(),
    event,
    ...data,
  })}`);
}

function sttTraceError(event, error, data = {}) {
  if (!STT_TRACE_ENABLED) return;
  const message = error instanceof Error ? error.message : String(error || 'unknown error');
  console.error(`[stt] ${JSON.stringify({
    ts: new Date().toISOString(),
    event,
    error: message.slice(0, 500),
    ...data,
  })}`);
}

function ttsSessionKey(roomId, turnId) {
  return `${roomId}:${turnId}`;
}

function cleanupSttSessions() {
  const now = Date.now();
  for (const [key, session] of sttSessions.entries()) {
    if (now - Number(session.updatedAt || 0) > STT_SESSION_TTL_MS) {
      sttTrace('session_expired', {
        roomId: session.roomId,
        turnId: session.turnId,
        ...sttSessionSummary(session),
      });
      sttSessions.delete(key);
    }
  }
}

function cleanupTtsSessions() {
  const now = Date.now();
  for (const [key, session] of ttsSessions.entries()) {
    if (now - Number(session.updatedAt || 0) > TTS_SESSION_TTL_MS) ttsSessions.delete(key);
  }
}

function getSttSession(roomId, turnId, options = {}) {
  cleanupSttSessions();
  const key = sttSessionKey(roomId, turnId);
  const now = Date.now();
  let session = sttSessions.get(key);
  if (!session) {
    session = {
      roomId,
      turnId,
      format: String(options.format || 'webm').replace(/^\./, '').slice(0, 12) || 'webm',
      language: options.language || '',
      prompt: options.prompt || '',
      chunks: [],
      bytes: 0,
      createdAt: now,
      updatedAt: now,
    };
    sttSessions.set(key, session);
  }
  session.updatedAt = now;
  if (options.format) session.format = String(options.format).replace(/^\./, '').slice(0, 12) || session.format;
  if (options.language) session.language = options.language;
  if (options.prompt) session.prompt = options.prompt;
  return session;
}

function decodeAudioChunk(base64) {
  const raw = String(base64 || '').trim();
  if (!raw) return null;
  const buffer = Buffer.from(raw, 'base64');
  if (!buffer.length) return null;
  if (buffer.length > MAX_STT_CHUNK_BYTES) {
    throw new Error(`audio chunk too large; max ${MAX_STT_CHUNK_BYTES} bytes`);
  }
  return buffer;
}

function getTtsSession(roomId, turnId) {
  cleanupTtsSessions();
  const key = ttsSessionKey(roomId, turnId);
  const now = Date.now();
  let session = ttsSessions.get(key);
  if (!session) {
    session = {
      roomId,
      turnId,
      chunks: 0,
      chars: 0,
      createdAt: now,
      updatedAt: now,
    };
    ttsSessions.set(key, session);
  }
  session.updatedAt = now;
  return session;
}

function normalizeTtsEventName(body = {}) {
  const raw = String(body.event || body.type || (body.done || body.final ? 'done' : 'chunk'))
    .replace(/^tts_/, '')
    .toLowerCase();
  if (raw === 'delta') return 'chunk';
  return raw;
}

function ttsTextChunk(body = {}) {
  return String(body.text ?? body.delta ?? body.chunk ?? '').trim();
}

function ttsMetadata(body = {}) {
  const nested = body.tts && typeof body.tts === 'object' ? body.tts : {};
  const metadata = {
    engine: body.engine || nested.engine || 'kokoro-browser',
    synthesis: body.synthesis || nested.synthesis || 'browser',
    language: body.language || nested.language || undefined,
    voice: body.voice || nested.voice || undefined,
    voiceURI: body.voiceURI || body.voice_uri || nested.voiceURI || nested.voice_uri || undefined,
    voiceName: body.voiceName || body.voice_name || nested.voiceName || nested.voice_name || undefined,
    localService: typeof body.localService === 'boolean'
      ? body.localService
      : (typeof body.local_service === 'boolean'
        ? body.local_service
        : (typeof nested.localService === 'boolean'
          ? nested.localService
          : (typeof nested.local_service === 'boolean' ? nested.local_service : undefined))),
  };
  return Object.fromEntries(Object.entries(metadata).filter(([, value]) => value !== undefined && value !== ''));
}

function broadcastTtsEvent(roomId, body, actorName, source = 'agent', except = null) {
  const eventName = normalizeTtsEventName(body);
  if (!['start', 'chunk', 'done'].includes(eventName)) {
    throw new Error('event must be start, chunk, or done');
  }
  const turnId = eventName === 'start'
    ? turnIdForMessage(body)
    : String(body.turnId || body.turn_id || '').trim().slice(0, 100);
  if (!turnId) throw new Error('turnId is required');

  if (eventName === 'start') {
    const session = getTtsSession(roomId, turnId);
    const tts = ttsMetadata(body);
    broadcast(roomId, {
      type: 'tts_start',
      turnId,
      role: 'assistant',
      actorName,
      source,
      ...tts,
      tts,
      roomId,
    }, except);
    return { turnId, chunkCount: session.chunks, event: 'start' };
  }

  const session = getTtsSession(roomId, turnId);
  if (eventName === 'chunk') {
    const text = ttsTextChunk(body);
    if (!text) throw new Error('text is required');
    if (text.length > MAX_TTS_TEXT_CHUNK_CHARS) {
      throw new Error(`TTS text chunk too large; max ${MAX_TTS_TEXT_CHUNK_CHARS} chars`);
    }
    const chunkIndex = Number.isFinite(Number(body.chunkIndex)) ? Number(body.chunkIndex) : session.chunks;
    session.chunks += 1;
    session.chars += text.length;
    session.updatedAt = Date.now();
    const tts = ttsMetadata(body);
    broadcast(roomId, {
      type: 'tts_chunk',
      turnId,
      text,
      chunkIndex,
      chunkCount: Number.isFinite(Number(body.chunkCount)) ? Number(body.chunkCount) : undefined,
      final: Boolean(body.final || body.done),
      role: 'assistant',
      actorName,
      source,
      ...tts,
      tts,
      roomId,
    }, except);
    return { turnId, chunkIndex, chunkCount: session.chunks, event: 'chunk' };
  }

  const chunkCount = session.chunks;
  const chars = session.chars;
  ttsSessions.delete(ttsSessionKey(roomId, turnId));
  const tts = ttsMetadata(body);
  broadcast(roomId, {
    type: 'tts_done',
    turnId,
    chunkCount,
    chars,
    role: 'assistant',
    actorName,
    source,
    ...tts,
    tts,
    roomId,
  }, except);
  return { turnId, chunkCount, chars, event: 'done', tts };
}

function normalizeHttpUrl(value) {
  const raw = String(value || '').trim();
  if (!raw) throw new Error('url is required');
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(raw) ? raw : `https://${raw}`;
  const url = new URL(withScheme);
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('only http and https links are supported');
  return url;
}

function isPrivateIpv4(address) {
  const parts = String(address || '').split('.').map((part) => Number(part));
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return false;
  const [a, b] = parts;
  return a === 10
    || a === 127
    || (a === 169 && b === 254)
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168)
    || (a === 100 && b >= 64 && b <= 127)
    || a === 0;
}

function isPrivateIpv6(address) {
  const value = String(address || '').toLowerCase();
  return value === '::1'
    || value === '::'
    || value.startsWith('fc')
    || value.startsWith('fd')
    || value.startsWith('fe80:')
    || value.startsWith('::ffff:127.')
    || value.startsWith('::ffff:10.')
    || value.startsWith('::ffff:192.168.');
}

function isPrivateAddress(address) {
  const family = net.isIP(address);
  if (family === 4) return isPrivateIpv4(address);
  if (family === 6) return isPrivateIpv6(address);
  return false;
}

async function assertPublicPreviewTarget(url) {
  if (LINK_PREVIEW_ALLOW_PRIVATE) return;
  const hostname = url.hostname.toLowerCase();
  if (hostname === 'localhost' || hostname.endsWith('.localhost')) {
    throw new Error('link preview blocked for private/local host');
  }
  if (net.isIP(hostname)) {
    if (isPrivateAddress(hostname)) throw new Error('link preview blocked for private/local address');
    return;
  }
  const records = await dns.lookup(hostname, { all: true, verbatim: true });
  if (!records.length) throw new Error('link preview host did not resolve');
  if (records.some((record) => isPrivateAddress(record.address))) {
    throw new Error('link preview blocked for private/local address');
  }
}

function decodeHtmlEntities(value) {
  return String(value || '')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#(x?[0-9a-f]+);/gi, (_, raw) => {
      const code = raw.toLowerCase().startsWith('x') ? parseInt(raw.slice(1), 16) : parseInt(raw, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : _;
    })
    .trim();
}

function parseTagAttributes(tag) {
  const attrs = {};
  const attrPattern = /([^\s=<>"']+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g;
  let match;
  while ((match = attrPattern.exec(tag))) attrs[match[1].toLowerCase()] = decodeHtmlEntities(match[2] || match[3] || match[4] || '');
  return attrs;
}

function metaContent(html, keys) {
  for (const tag of html.match(/<meta\b[^>]*>/gi) || []) {
    const attrs = parseTagAttributes(tag);
    const key = String(attrs.property || attrs.name || attrs.itemprop || '').toLowerCase();
    if (keys.includes(key) && attrs.content) return attrs.content;
  }
  return '';
}

function linkHref(html, relName) {
  for (const tag of html.match(/<link\b[^>]*>/gi) || []) {
    const attrs = parseTagAttributes(tag);
    const rel = String(attrs.rel || '').toLowerCase().split(/\s+/);
    if (rel.includes(relName) && attrs.href) return attrs.href;
  }
  return '';
}

function titleTag(html) {
  const match = html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  return match ? decodeHtmlEntities(match[1].replace(/\s+/g, ' ')) : '';
}

function absoluteMaybe(baseUrl, value) {
  if (!value) return null;
  try { return new URL(value, baseUrl).href; } catch (_) { return null; }
}

async function fetchLinkPreview(inputUrl) {
  let requested = normalizeHttpUrl(inputUrl);
  const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
    ? AbortSignal.timeout(LINK_PREVIEW_TIMEOUT_MS)
    : undefined;
  let response = null;
  for (let redirect = 0; redirect <= LINK_PREVIEW_MAX_REDIRECTS; redirect += 1) {
    await assertPublicPreviewTarget(requested);
    response = await fetch(requested.href, {
      redirect: 'manual',
      signal,
      headers: {
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/*;q=0.8,*/*;q=0.5',
        'User-Agent': 'AgentWorkspacePreview/0.1 (+https://agent-workspace.local)',
      },
    });
    if (![301, 302, 303, 307, 308].includes(response.status)) break;
    const location = response.headers.get('location');
    if (!location) break;
    requested = normalizeHttpUrl(new URL(location, requested.href).href);
    if (redirect === LINK_PREVIEW_MAX_REDIRECTS) throw new Error('preview fetch exceeded redirect limit');
  }
  if (!response.ok) throw new Error(`preview fetch failed: HTTP ${response.status}`);

  const finalUrl = response.url || requested.href;
  const final = new URL(finalUrl);
  const contentType = response.headers.get('content-type') || '';
  if (contentType.startsWith('image/')) {
    return {
      url: final.href,
      title: path.basename(final.pathname) || final.hostname,
      description: final.hostname,
      image: final.href,
      favicon: `${final.origin}/favicon.ico`,
      siteName: final.hostname,
      resolvedBy: 'server',
      contentType,
    };
  }

  const html = (await response.text()).slice(0, MAX_LINK_PREVIEW_BYTES);
  const title = metaContent(html, ['og:title', 'twitter:title']) || titleTag(html) || final.hostname;
  const description = metaContent(html, ['og:description', 'twitter:description', 'description']) || '';
  const image = absoluteMaybe(final.href, metaContent(html, ['og:image', 'og:image:url', 'twitter:image', 'twitter:image:src']));
  const favicon = absoluteMaybe(final.href, linkHref(html, 'icon') || linkHref(html, 'shortcut') || '/favicon.ico');
  const siteName = metaContent(html, ['og:site_name', 'application-name']) || final.hostname;
  return {
    url: final.href,
    title,
    description,
    image,
    favicon,
    siteName,
    resolvedBy: 'server',
    contentType,
  };
}

function contextBaseUrl(context) {
  if (typeof context === 'string') return context;
  if (context?.baseUrl) return context.baseUrl;
  if (context?.headers) return publicBaseUrl(context);
  return `http://localhost:${PORT}`;
}

function objectContentUrl(context, roomId, objectId, key) {
  return `${contextBaseUrl(context)}/api/rooms/${encodeURIComponent(roomId)}/objects/${encodeURIComponent(objectId)}/content?key=${encodeURIComponent(key)}`;
}

function decorateObjectForClient(context, roomId, key, object) {
  if (!object) return object;
  const contentUrl = objectContentUrl(context, roomId, object.id, key);
  const hasR2Content = Boolean(objectR2Key(object));
  const reference = cardReference(object.id);
  const base = {
    ...object,
    cardRef: reference,
    reference,
    referenceLabel: objectReferenceLabel(object),
    title: workspaceObjectTitle(object),
    summary: summarizeWorkspaceObject(object),
  };
  if (!hasR2Content && object.type !== 'image') return base;
  if (object.type !== 'image') {
    return {
      ...base,
      content: {
        ...(object.content || {}),
        contentUrl,
        content_url: contentUrl,
      },
    };
  }
  return {
    ...base,
    content: {
      ...(object.content || {}),
      ...(hasR2Content ? { url: contentUrl } : {}),
      contentUrl,
      content_url: contentUrl,
      pixelUrl: contentUrl,
      pixel_url: contentUrl,
    },
  };
}

function decorateEventForClient(req, roomId, key, event) {
  if (!event) return event;
  const payload = event.payload || {};
  if (!payload.object) return event;
  return {
    ...event,
    payload: {
      ...payload,
      object: decorateObjectForClient(req, roomId, key, payload.object),
    },
  };
}

function decorateChangesForClient(req, roomId, key, changes) {
  return {
    ...changes,
    events: (changes.events || []).map((event) => decorateEventForClient(req, roomId, key, event)),
  };
}

function decorateSnapshotForClient(req, roomId, key, snapshot) {
  if (!snapshot) return snapshot;
  return {
    ...snapshot,
    objects: (snapshot.objects || []).map((object) => decorateObjectForClient(req, roomId, key, object)),
    events: (snapshot.events || []).map((event) => decorateEventForClient(req, roomId, key, event)),
  };
}

function decorateRealtimePayloadForClient(context, roomId, key, payload) {
  if (!payload?.object || !key) return payload;
  return {
    ...payload,
    object: decorateObjectForClient(context, roomId, key, payload.object),
  };
}

function sendWs(ws, payload) {
  if (ws.readyState === 1) {
    ws.send(JSON.stringify({ ts: Date.now(), ...payload }), { binary: false });
  }
}

function roomSet(roomId) {
  if (!rooms.has(roomId)) rooms.set(roomId, new Set());
  return rooms.get(roomId);
}

function streamSet(roomId) {
  if (!streams.has(roomId)) streams.set(roomId, new Set());
  return streams.get(roomId);
}

function sendSse(res, event, payload) {
  res.write(`event: ${event}\n`);
  res.write(`data: ${JSON.stringify({ ts: Date.now(), ...payload })}\n\n`);
}

function broadcastStream(roomId, payload) {
  const clients = streams.get(roomId);
  if (!clients) return 0;
  let delivered = 0;
  for (const res of clients) {
    if (res.destroyed || res.writableEnded) continue;
    sendSse(
      res,
      payload.type || 'room_event',
      decorateRealtimePayloadForClient({ baseUrl: res.roomBaseUrl }, roomId, res.roomKey, payload),
    );
    delivered += 1;
  }
  return delivered;
}

function notifyChangeWaiters(roomId) {
  const waiters = changeWaiters.get(roomId);
  if (!waiters) return;
  changeWaiters.delete(roomId);
  for (const waiter of waiters) waiter();
}

function waitForRoomChange(roomId, timeoutMs) {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      const waiters = changeWaiters.get(roomId);
      if (waiters) {
        waiters.delete(done);
        if (!waiters.size) changeWaiters.delete(roomId);
      }
      resolve();
    };
    const timer = setTimeout(done, Math.max(1, timeoutMs));
    if (typeof timer.unref === 'function') timer.unref();
    if (!changeWaiters.has(roomId)) changeWaiters.set(roomId, new Set());
    changeWaiters.get(roomId).add(done);
  });
}

function broadcast(roomId, payload, except = null) {
  let delivered = broadcastStream(roomId, payload);
  notifyChangeWaiters(roomId);
  const room = rooms.get(roomId);
  if (!room) return delivered;
  for (const client of room) {
    if (client !== except && client.readyState === 1) {
      const clientPayload = decorateRealtimePayloadForClient(
        { baseUrl: client.roomBaseUrl },
        roomId,
        client.roomKey,
        payload,
      );
      client.send(JSON.stringify({ ts: Date.now(), ...clientPayload }), { binary: false });
      delivered += 1;
    }
  }
  return delivered;
}

function roomHasAgent(roomId) {
  const room = rooms.get(roomId);
  if (room) {
    for (const client of room) {
      if (client.clientKind === 'agent' && client.readyState === 1) return true;
    }
  }
  return db.roomParticipants(roomId).some((participant) => participant.kind === 'agent' && participant.connected);
}

function broadcastAgentStatus(roomId, reason = 'status') {
  broadcast(roomId, {
    type: 'agent_status',
    status: roomHasAgent(roomId) ? 'connected' : 'disconnected',
    reason,
    roomId,
  });
}

function broadcastParticipants(roomId, reason = 'participants') {
  broadcast(roomId, {
    type: 'participants',
    roomId,
    reason,
    participants: db.roomParticipants(roomId),
  });
}

function touchAgentParticipant(roomId, name = 'agent', capabilities = {}) {
  return db.touchParticipant(roomId, {
    id: `${roomId}:agent:${String(name || 'agent').toLowerCase().replace(/[^a-z0-9_-]+/g, '-') || 'agent'}`,
    kind: 'agent',
    name,
    role: 'agent',
    capabilities,
    connected: true,
  });
}

function participantIdFor(roomId, clientKind, auth) {
  const shortId = auth.label || String(auth.keyId || '').split(':').pop() || Math.random().toString(36).slice(2, 8);
  if (clientKind === 'agent') return `${roomId}:agent:${shortId}`;
  if (clientKind === 'guest') return `${roomId}:guest:${shortId}`;
  if (auth.kind === 'admin' || auth.kind === 'browser') return `${roomId}:browser:${shortId || 'admin'}`;
  return `${roomId}:${clientKind}:${shortId}`;
}

function participantKindForAuth(auth) {
  if (auth.kind === 'agent') return 'agent';
  if (auth.kind === 'guest') return 'guest';
  return 'browser';
}

function participantNameForAuth(kind, auth, fallback = '') {
  if (kind === 'agent') return namedActor(fallback || 'Agent', auth.label);
  if (kind === 'guest') return fallback || 'Guest';
  return fallback || (auth.kind === 'admin' ? 'Admin' : 'Browser');
}

function touchKeyParticipant(roomId, auth, capabilities = {}, fallbackName = '') {
  const kind = participantKindForAuth(auth);
  const id = participantIdFor(roomId, kind, auth);
  const before = db.roomParticipants(roomId).find((participant) => participant.id === id);
  const name = participantNameForAuth(kind, auth, fallbackName);
  const participant = db.touchParticipant(roomId, {
    id,
    kind,
    name,
    role: auth.kind,
    capabilities,
    connected: true,
  });
  return { id, kind, name, participant, wasConnected: Boolean(before?.connected) };
}

async function handleApi(req, res, parsedUrl) {
  if (parsedUrl.pathname === '/health') {
    sendJson(res, 200, {
      ok: true,
      service: 'agent-workspace',
      version: 'workspace-v0.1',
      port: PORT,
      replicaId: REPLICA_ID || null,
      roomStateBackend: ROOM_STATE_BACKEND,
      multiReplicaReady: multiReplicaReady(),
      sharedRoomStateReady: SHARED_ROOM_STATE_READY,
      dbPath: DB_PATH,
      maxRooms: MAX_ROOMS,
      r2: {
        configured: r2Configured(),
        bucket: R2_BUCKET || null,
        endpointConfigured: Boolean(R2_ENDPOINT),
      },
      liveTransports: {
        websocketRooms: rooms.size,
        sseRooms: streams.size,
        sttSessions: sttSessions.size,
        ttsSessions: ttsSessions.size,
      },
    });
    return true;
  }

  if (req.method === 'POST' && parsedUrl.pathname === '/api/rooms') {
    try {
      const body = await readJsonBody(req);
      const created = db.createRoom({
        title: body.title || DEFAULT_ROOM_TITLE,
        ownerAddress: body.ownerAddress || null,
      });
      const agentRecord = db.verifyRoomKeyRecord(created.room.id, created.agentKey, ['agent']);
      sendJson(res, 201, {
        ok: true,
        room: created.room,
        adminKey: created.adminKey,
        browserKey: created.browserKey,
        agentKey: created.agentKey,
        agentLabel: agentRecord?.label || null,
        agentType: agentRecord?.agentType || 'mcp',
        ...roomUrls(req, created.room.id, created.browserKey, created.agentKey),
      });
    } catch (error) {
      sendJson(res, 400, { ok: false, error: error.message });
    }
    return true;
  }

  if (req.method === 'GET' && parsedUrl.pathname === '/api/rooms') {
    sendJson(res, 200, {
      ok: true,
      rooms: db.listRooms(parsedUrl.searchParams.get('limit') || MAX_ROOMS, {
        includeDeleted: parsedUrl.searchParams.get('includeDeleted') === '1',
        includeTrashed: parsedUrl.searchParams.get('includeTrashed') === '1',
      }),
      maxRooms: MAX_ROOMS,
    });
    return true;
  }

  let params = routeParams(parsedUrl.pathname, '/api/rooms/:roomId');
  if (req.method === 'GET' && params) {
    const auth = authorizeRoom(req, parsedUrl, params.roomId);
    if (!auth) return sendJson(res, 401, { ok: false, error: 'invalid room key' }), true;
    if (auth.kind === 'agent') {
      const touched = touchKeyParticipant(params.roomId, auth, { http: true, state: true }, parsedUrl.searchParams.get('agent') || 'Agent');
      if (!touched.wasConnected) {
        broadcastAgentStatus(params.roomId, 'agent_state_fetch');
        broadcastParticipants(params.roomId, 'agent_state_fetch');
      }
    }
    const snapshot = db.snapshot(params.roomId);
    if (!snapshot) return sendJson(res, 404, { ok: false, error: 'room not found' }), true;
    sendJson(res, 200, { ok: true, ...decorateSnapshotForClient(req, params.roomId, getKey(parsedUrl, req), snapshot) });
    return true;
  }
  if (req.method === 'PATCH' && params) {
    const auth = authorizeRoom(req, parsedUrl, params.roomId, ['admin']);
    if (!auth) return sendJson(res, 401, { ok: false, error: 'admin room key required' }), true;
    try {
      const body = await readJsonBody(req);
      const room = db.updateRoom(params.roomId, body.patch || body);
      if (!room) return sendJson(res, 404, { ok: false, error: 'room not found' }), true;
      db.addEvent(params.roomId, 'room_update', { room }, { kind: 'browser', name: 'browser' });
      broadcast(params.roomId, { type: 'room_update', room });
      sendJson(res, 200, { ok: true, room });
    } catch (error) {
      sendJson(res, 400, { ok: false, error: error.message });
    }
    return true;
  }
  if (req.method === 'DELETE' && params) {
    const auth = authorizeRoom(req, parsedUrl, params.roomId, ['admin']);
    if (!auth) return sendJson(res, 401, { ok: false, error: 'admin room key required' }), true;
    const permanent = parsedUrl.searchParams.get('permanent') === '1';
    const room = rooms.get(params.roomId);
    if (room) {
      for (const client of room) {
        sendWs(client, { type: 'room_deleted', roomId: params.roomId, permanent });
        client.close(4002, permanent ? 'room permanently deleted' : 'room deleted');
      }
      rooms.delete(params.roomId);
    }
    const deleted = db.deleteRoom(params.roomId, { kind: auth.kind, name: auth.kind }, { permanent });
    sendJson(
      res,
      deleted ? 200 : 404,
      deleted
        ? { ok: true, permanent, room: permanent ? null : deleted, roomId: params.roomId }
        : { ok: false, error: 'room not found' },
    );
    return true;
  }

  params = routeParams(parsedUrl.pathname, '/api/rooms/:roomId/participants');
  if (req.method === 'GET' && params) {
    const auth = authorizeRoom(req, parsedUrl, params.roomId);
    if (!auth) return sendJson(res, 401, { ok: false, error: 'invalid room key' }), true;
    sendJson(res, 200, { ok: true, participants: db.roomParticipants(params.roomId) });
    return true;
  }

  params = routeParams(parsedUrl.pathname, '/api/rooms/:roomId/agent-status');
  if (req.method === 'POST' && params) {
    const auth = authorizeRoom(req, parsedUrl, params.roomId, ['agent']);
    if (!auth) return sendJson(res, 401, { ok: false, error: 'agent room key required' }), true;
    try {
      const body = await readJsonBody(req);
      const status = String(body.status || 'idle').slice(0, 40);
      const errorMessage = body.error ? String(body.error).slice(0, 240) : undefined;
      const agentStatusPayload = {
        status: 'connected',
        bridgeStatus: status,
        busy: Boolean(body.busy),
        cursor: Number.isFinite(Number(body.cursor)) ? Number(body.cursor) : undefined,
        queueLength: Number.isFinite(Number(body.queueLength)) ? Number(body.queueLength) : undefined,
        error: errorMessage,
        reason: 'agent_bridge_status',
      };
      const touched = touchKeyParticipant(params.roomId, auth, {
        http: true,
        bridge: true,
        adapter: String(body.adapter || '').slice(0, 40),
        status,
        busy: Boolean(body.busy),
        cursor: agentStatusPayload.cursor,
        queueLength: agentStatusPayload.queueLength,
        lastEventId: body.eventId ? String(body.eventId).slice(0, 80) : undefined,
        error: errorMessage,
        lastHeartbeatAt: new Date().toISOString(),
      }, body.agentName || parsedUrl.searchParams.get('agent') || 'Agent');
      db.addEvent(params.roomId, 'agent_status', {
        ...agentStatusPayload,
        participantId: touched.participant.id,
        participantName: touched.participant.name,
        adapter: touched.participant.capabilities?.adapter || null,
      }, { kind: 'agent', name: touched.participant.name });
      broadcast(params.roomId, {
        type: 'agent_status',
        ...agentStatusPayload,
        participant: touched.participant,
        roomId: params.roomId,
      });
      broadcastParticipants(params.roomId, 'agent_bridge_status');
      sendJson(res, 200, { ok: true, participant: touched.participant });
    } catch (error) {
      sendJson(res, 400, { ok: false, error: error.message });
    }
    return true;
  }

  params = routeParams(parsedUrl.pathname, '/api/rooms/:roomId/agent-links');
  if (req.method === 'GET' && params) {
    const auth = authorizeRoom(req, parsedUrl, params.roomId, ['admin']);
    if (!auth) return sendJson(res, 401, { ok: false, error: 'admin room key required' }), true;
    sendJson(res, 200, { ok: true, agentLinks: db.listRoomKeys(params.roomId, 'agent') });
    return true;
  }
  if (req.method === 'POST' && params) {
    const auth = authorizeRoom(req, parsedUrl, params.roomId, ['admin']);
    if (!auth) return sendJson(res, 401, { ok: false, error: 'admin room key required' }), true;
    try {
      const body = await readJsonBody(req);
      const agentType = normalizeAgentType(body.agentType || body.type || 'mcp');
      const agentLabel = normalizeAgentLabel(body.agentName || body.label || body.agentLabel);
      if (!agentLabel) return sendJson(res, 400, { ok: false, error: 'agent name is required' }), true;
      const agentKey = db.createRoomKey(params.roomId, 'agent', { agentType, label: agentLabel });
      if (!agentKey) return sendJson(res, 404, { ok: false, error: 'room not found' }), true;
      const room = db.getRoom(params.roomId);
      const urls = roomUrls(req, params.roomId, getKey(parsedUrl, req), agentKey);
      const agentRecord = db.verifyRoomKeyRecord(params.roomId, agentKey, ['agent']);
      db.addEvent(params.roomId, 'agent_link_created', {
        roomId: params.roomId,
        agentLabel: agentRecord?.label || null,
        agentType: agentRecord?.agentType || agentType,
      }, { kind: 'browser', name: 'browser' });
      sendJson(res, 201, {
        ok: true,
        room,
        agentKey,
        agentLabel: agentRecord?.label || null,
        agentType: agentRecord?.agentType || agentType,
        agentUrl: urls.agentUrl,
        agentWsUrl: urls.agentWsUrl,
        agentEnv: urls.agentEnv,
      });
    } catch (error) {
      sendJson(res, 400, { ok: false, error: error.message });
    }
    return true;
  }

  params = routeParams(parsedUrl.pathname, '/api/rooms/:roomId/agent-links/:keyId');
  if (req.method === 'DELETE' && params) {
    const auth = authorizeRoom(req, parsedUrl, params.roomId, ['admin']);
    if (!auth) return sendJson(res, 401, { ok: false, error: 'admin room key required' }), true;
    const revoked = db.revokeRoomKey(params.roomId, params.keyId, 'agent');
    if (!revoked) return sendJson(res, 404, { ok: false, error: 'agent link not found' }), true;
    let disconnected = 0;
    const room = rooms.get(params.roomId);
    if (room) {
      for (const client of room) {
        if (client.clientKind === 'agent' && client.keyId === params.keyId) {
          sendWs(client, { type: 'kicked', reason: 'agent link revoked' });
          client.close(4003, 'agent link revoked');
          disconnected += 1;
        }
      }
    }
    db.addEvent(params.roomId, 'agent_link_revoked', { keyId: params.keyId, disconnected }, { kind: 'admin', name: 'admin' });
    broadcastParticipants(params.roomId, 'agent_link_revoked');
    broadcastAgentStatus(params.roomId, 'agent_link_revoked');
    sendJson(res, 200, { ok: true, agentLink: revoked, disconnected });
    return true;
  }

  params = routeParams(parsedUrl.pathname, '/api/rooms/:roomId/user-links');
  if (req.method === 'POST' && params) {
    const auth = authorizeRoom(req, parsedUrl, params.roomId, ['admin']);
    if (!auth) return sendJson(res, 401, { ok: false, error: 'admin room key required' }), true;
    const guestKey = db.createRoomKey(params.roomId, 'guest');
    if (!guestKey) return sendJson(res, 404, { ok: false, error: 'room not found' }), true;
    const joinUrl = `${publicBaseUrl(req)}/?room=${encodeURIComponent(params.roomId)}&key=${encodeURIComponent(guestKey)}&role=guest`;
    db.addEvent(params.roomId, 'user_link_created', { roomId: params.roomId }, { kind: 'admin', name: 'admin' });
    sendJson(res, 201, { ok: true, guestKey, joinUrl });
    return true;
  }

  params = routeParams(parsedUrl.pathname, '/api/rooms/:roomId/participants/:participantId/kick');
  if (req.method === 'POST' && params) {
    const auth = authorizeRoom(req, parsedUrl, params.roomId, ['admin']);
    if (!auth) return sendJson(res, 401, { ok: false, error: 'admin room key required' }), true;
    let kicked = false;
    const room = rooms.get(params.roomId);
    if (room) {
      for (const client of room) {
        if (client.participantId === params.participantId && (client.clientKind === 'agent' || client.clientKind === 'guest')) {
          sendWs(client, { type: 'kicked', reason: 'removed by room user' });
          client.close(4001, 'kicked');
          kicked = true;
        }
      }
    }
    db.setParticipantConnected(params.roomId, params.participantId, false);
    broadcastParticipants(params.roomId, 'participant_kicked');
    broadcastAgentStatus(params.roomId, 'participant_kicked');
    sendJson(res, 200, { ok: true, kicked });
    return true;
  }

  params = routeParams(parsedUrl.pathname, '/api/rooms/:roomId/link-preview');
  if (req.method === 'GET' && params) {
    const auth = authorizeRoom(req, parsedUrl, params.roomId);
    if (!auth) return sendJson(res, 401, { ok: false, error: 'invalid room key' }), true;
    try {
      const preview = await fetchLinkPreview(parsedUrl.searchParams.get('url') || '');
      sendJson(res, 200, { ok: true, preview });
    } catch (error) {
      sendJson(res, 400, { ok: false, error: error.message });
    }
    return true;
  }

  params = routeParams(parsedUrl.pathname, '/api/rooms/:roomId/events');
  if (req.method === 'GET' && params) {
    const auth = authorizeRoom(req, parsedUrl, params.roomId);
    if (!auth) return sendJson(res, 401, { ok: false, error: 'invalid room key' }), true;
    sendJson(res, 200, {
      ok: true,
      events: db.recentEvents(params.roomId, parsedUrl.searchParams.get('limit') || 80)
        .map((event) => decorateEventForClient(req, params.roomId, getKey(parsedUrl, req), event)),
    });
    return true;
  }

  params = routeParams(parsedUrl.pathname, '/api/rooms/:roomId/highlights');
  if (req.method === 'POST' && params) {
    const auth = authorizeRoom(req, parsedUrl, params.roomId);
    if (!auth) return sendJson(res, 401, { ok: false, error: 'invalid room key' }), true;
    try {
      const body = await readJsonBody(req, 64_000);
      const highlight = normalizeHighlightRequest(body);
      const object = db.getObject(params.roomId, highlight.objectId);
      if (!object) return sendJson(res, 404, { ok: false, error: 'object not found' }), true;
      const actorName = auth.kind === 'agent' ? namedActor(body.actorName || 'Agent', auth.label) : (body.actorName || auth.kind);
      const payload = {
        ...highlight,
        actorName,
        objectVersion: object.version || null,
      };
      db.addEvent(params.roomId, 'object_highlight', payload, { kind: auth.kind, name: actorName });
      broadcast(params.roomId, { type: 'object_highlight', ...payload, source: auth.kind });
      sendJson(res, 201, { ok: true, highlight: payload });
    } catch (error) {
      sendJson(res, 400, { ok: false, error: error.message });
    }
    return true;
  }

  params = routeParams(parsedUrl.pathname, '/api/rooms/:roomId/changes');
  if (req.method === 'GET' && params) {
    const auth = authorizeRoom(req, parsedUrl, params.roomId);
    if (!auth) return sendJson(res, 401, { ok: false, error: 'invalid room key' }), true;
    if (auth.kind === 'agent') {
      const touched = touchKeyParticipant(params.roomId, auth, { http: true, polling: true }, parsedUrl.searchParams.get('agent') || 'Agent');
      if (!touched.wasConnected) {
        broadcastAgentStatus(params.roomId, 'agent_polling');
        broadcastParticipants(params.roomId, 'agent_polling');
      }
    }
    const since = parsedUrl.searchParams.get('since') || 0;
    const limit = parsedUrl.searchParams.get('limit') || 100;
    const includeSnapshot = parsedUrl.searchParams.get('snapshot') === '1';
    const changes = decorateChangesForClient(req, params.roomId, getKey(parsedUrl, req), db.changesSince(params.roomId, since, limit));
    sendJson(res, 200, {
      ok: true,
      roomId: params.roomId,
      ...changes,
      ...(includeSnapshot ? { snapshot: decorateSnapshotForClient(req, params.roomId, getKey(parsedUrl, req), db.snapshot(params.roomId)) } : {}),
    });
    return true;
  }

  params = routeParams(parsedUrl.pathname, '/api/rooms/:roomId/changes/wait');
  if (req.method === 'GET' && params) {
    const auth = authorizeRoom(req, parsedUrl, params.roomId);
    if (!auth) return sendJson(res, 401, { ok: false, error: 'invalid room key' }), true;
    if (auth.kind === 'agent') {
      const touched = touchKeyParticipant(params.roomId, auth, { http: true, longPolling: true }, parsedUrl.searchParams.get('agent') || 'Agent');
      if (!touched.wasConnected) {
        broadcastAgentStatus(params.roomId, 'agent_waiting');
        broadcastParticipants(params.roomId, 'agent_waiting');
      }
    }
    const since = parsedUrl.searchParams.get('since') || 0;
    const limit = parsedUrl.searchParams.get('limit') || 100;
    const includeSnapshot = parsedUrl.searchParams.get('snapshot') === '1';
    const timeoutMs = Math.max(250, Math.min(60000, Number(parsedUrl.searchParams.get('timeoutMs') || 25000)));
    const started = Date.now();
    let changes = decorateChangesForClient(req, params.roomId, getKey(parsedUrl, req), db.changesSince(params.roomId, since, limit));
    while (!changes.events.length && Date.now() - started < timeoutMs) {
      await waitForRoomChange(params.roomId, timeoutMs - (Date.now() - started));
      changes = decorateChangesForClient(req, params.roomId, getKey(parsedUrl, req), db.changesSince(params.roomId, since, limit));
    }
    sendJson(res, 200, {
      ok: true,
      roomId: params.roomId,
      ...changes,
      waitedMs: Date.now() - started,
      timedOut: !changes.events.length,
      ...(includeSnapshot ? { snapshot: decorateSnapshotForClient(req, params.roomId, getKey(parsedUrl, req), db.snapshot(params.roomId)) } : {}),
    });
    return true;
  }

  params = routeParams(parsedUrl.pathname, '/api/rooms/:roomId/stream');
  if (req.method === 'GET' && params) {
    const auth = authorizeRoom(req, parsedUrl, params.roomId);
    if (!auth) return sendJson(res, 401, { ok: false, error: 'invalid room key' }), true;
    const snapshot = db.snapshot(params.roomId, 1);
    if (!snapshot) return sendJson(res, 404, { ok: false, error: 'room not found' }), true;
    const streamParticipant = touchKeyParticipant(params.roomId, auth, { http: true, sse: true }, parsedUrl.searchParams.get('agent') || 'Agent');
    res.roomKey = auth.key;
    res.roomBaseUrl = publicBaseUrl(req);
    activeStreamCounts.set(streamParticipant.id, (activeStreamCounts.get(streamParticipant.id) || 0) + 1);
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write(': connected\n\n');
    streamSet(params.roomId).add(res);
    sendSse(res, 'connected', {
      type: 'connected',
      roomId: params.roomId,
      cursor: snapshot.cursor,
      actorKind: auth.kind,
      participant: streamParticipant.participant,
    });
    if (streamParticipant.kind === 'agent') broadcastAgentStatus(params.roomId, 'agent_stream_connected');
    broadcastParticipants(params.roomId, 'stream_connected');
    const ping = setInterval(() => {
      if (res.destroyed || res.writableEnded) return;
      sendSse(res, 'ping', { type: 'ping', roomId: params.roomId });
    }, 25000);
    req.on('close', () => {
      clearInterval(ping);
      const set = streams.get(params.roomId);
      if (set) {
        set.delete(res);
        if (set.size === 0) streams.delete(params.roomId);
      }
      const nextCount = Math.max(0, (activeStreamCounts.get(streamParticipant.id) || 1) - 1);
      if (nextCount) activeStreamCounts.set(streamParticipant.id, nextCount);
      else {
        activeStreamCounts.delete(streamParticipant.id);
        if (!activeParticipantTokens.has(streamParticipant.id)) {
          db.touchParticipant(params.roomId, {
            id: streamParticipant.id,
            kind: streamParticipant.kind,
            name: streamParticipant.name,
            role: auth.kind,
            capabilities: { http: true, sse: true },
            connected: false,
          });
          if (streamParticipant.kind === 'agent') broadcastAgentStatus(params.roomId, 'agent_stream_disconnected');
          broadcastParticipants(params.roomId, 'stream_disconnected');
        }
      }
    });
    return true;
  }

  params = routeParams(parsedUrl.pathname, '/api/rooms/:roomId/objects');
  if (req.method === 'GET' && params) {
    const auth = authorizeRoom(req, parsedUrl, params.roomId);
    if (!auth) return sendJson(res, 401, { ok: false, error: 'invalid room key' }), true;
    sendJson(res, 200, {
      ok: true,
      objects: db.listObjects(params.roomId).map((object) => decorateObjectForClient(req, params.roomId, getKey(parsedUrl, req), object)),
    });
    return true;
  }
  if (req.method === 'POST' && params) {
    const auth = authorizeRoom(req, parsedUrl, params.roomId);
    if (!auth) return sendJson(res, 401, { ok: false, error: 'invalid room key' }), true;
    try {
      const body = await readJsonBody(req);
      const object = db.createObject(params.roomId, body.object || body, { kind: auth.kind, name: body.actorName || auth.kind });
      const clientObject = decorateObjectForClient(req, params.roomId, getKey(parsedUrl, req), object);
      broadcast(params.roomId, { type: 'table_object_create', object });
      sendJson(res, 201, { ok: true, object: clientObject });
    } catch (error) {
      sendJson(res, 400, { ok: false, error: error.message });
    }
    return true;
  }
  if (req.method === 'DELETE' && params && parsedUrl.searchParams.get('trash') === 'empty') {
    const auth = authorizeRoom(req, parsedUrl, params.roomId);
    if (!auth) return sendJson(res, 401, { ok: false, error: 'invalid room key' }), true;
    const deleted = db.emptyTrash(params.roomId, { kind: auth.kind, name: auth.kind });
    if (deleted.length) {
      broadcast(params.roomId, { type: 'table_object_empty_trash', objectIds: deleted.map((object) => object.id) });
    }
    sendJson(res, 200, { ok: true, deleted: deleted.length });
    return true;
  }

  params = routeParams(parsedUrl.pathname, '/api/rooms/:roomId/exports');
  if (req.method === 'POST' && params) {
    const auth = authorizeRoom(req, parsedUrl, params.roomId);
    if (!auth) return sendJson(res, 401, { ok: false, error: 'invalid room key' }), true;
    try {
      if (!r2Configured()) return sendJson(res, 503, { ok: false, error: 'R2 is not configured' }), true;
      const body = await readJsonBody(req, 64_000);
      const room = db.getRoom(params.roomId);
      if (!room) return sendJson(res, 404, { ok: false, error: 'room not found' }), true;
      const eventLimit = Math.max(1, Math.min(500, Number(body.eventLimit || 200)));
      const snapshot = decorateSnapshotForClient(req, params.roomId, auth.key, db.snapshot(params.roomId, eventLimit));
      const manifest = {
        schema: 'agent-workspace-room-snapshot/v1',
        exportedAt: new Date().toISOString(),
        roomId: params.roomId,
        source: {
          service: 'agent-workspace',
          version: 'workspace-v0.1',
        },
        snapshot,
      };
      const fileName = safePathSegment(body.fileName || `room-${params.roomId}-snapshot.json`, 'room-snapshot.json');
      const contentType = 'application/json';
      const key = r2KeyForRoomObject(room, params.roomId, fileName, contentType, 'exports');
      const uploadUrl = await signR2Upload({ key, contentType });
      sendJson(res, 201, {
        ok: true,
        storage: 'r2',
        key,
        bucket: R2_BUCKET,
        upload: {
          method: 'PUT',
          url: uploadUrl,
          headers: {
            'Content-Type': contentType,
          },
          expiresIn: R2_UPLOAD_URL_TTL_SECONDS,
        },
        manifest,
      });
    } catch (error) {
      sendJson(res, 400, { ok: false, error: error.message });
    }
    return true;
  }

  params = routeParams(parsedUrl.pathname, '/api/rooms/:roomId/uploads');
  if (req.method === 'POST' && params) {
    const auth = authorizeRoom(req, parsedUrl, params.roomId);
    if (!auth) return sendJson(res, 401, { ok: false, error: 'invalid room key' }), true;
    try {
      if (!r2Configured()) return sendJson(res, 503, { ok: false, error: 'R2 is not configured' }), true;
      const body = await readJsonBody(req, 64_000);
      const fileName = String(body.fileName || body.name || 'upload').slice(0, 240);
      const contentType = String(body.contentType || body.type || 'application/octet-stream').slice(0, 160);
      const size = Number(body.size || 0);
      if (!fileName.trim()) return sendJson(res, 400, { ok: false, error: 'fileName is required' }), true;
      if (Number.isFinite(size) && size > MAX_R2_UPLOAD_BYTES) {
        return sendJson(res, 413, { ok: false, error: `file is too large; max ${MAX_R2_UPLOAD_BYTES} bytes` }), true;
      }
      const room = db.getRoom(params.roomId);
      if (!room) return sendJson(res, 404, { ok: false, error: 'room not found' }), true;
      const purpose = String(body.purpose || 'objects').slice(0, 40);
      const key = r2KeyForRoomObject(room, params.roomId, fileName, contentType, purpose);
      const uploadUrl = await signR2Upload({ key, contentType });
      sendJson(res, 201, {
        ok: true,
        storage: 'r2',
        key,
        bucket: R2_BUCKET,
        upload: {
          method: 'PUT',
          url: uploadUrl,
          headers: {
            'Content-Type': contentType,
          },
          expiresIn: R2_UPLOAD_URL_TTL_SECONDS,
        },
        content: {
          storage: 'r2',
          r2Key: key,
          name: fileName,
          contentType,
          size: Number.isFinite(size) ? size : null,
        },
      });
    } catch (error) {
      sendJson(res, 400, { ok: false, error: error.message });
    }
    return true;
  }

  params = routeParams(parsedUrl.pathname, '/api/rooms/:roomId/objects/:objectId/content-url');
  if (req.method === 'GET' && params) {
    const auth = authorizeRoom(req, parsedUrl, params.roomId);
    if (!auth) return sendJson(res, 401, { ok: false, error: 'invalid room key' }), true;
    try {
      if (!r2Configured()) return sendJson(res, 503, { ok: false, error: 'R2 is not configured' }), true;
      const object = db.getObject(params.roomId, params.objectId);
      if (!object) return sendJson(res, 404, { ok: false, error: 'object not found' }), true;
      const key = objectR2Key(object);
      if (!key) return sendJson(res, 404, { ok: false, error: 'object has no R2 content' }), true;
      const readUrl = await signR2Read({
        key,
        contentType: objectContentType(object),
        fileName: objectFileName(object),
      });
      sendJson(res, 200, {
        ok: true,
        storage: 'r2',
        key,
        url: readUrl,
        expiresIn: R2_READ_URL_TTL_SECONDS,
      });
    } catch (error) {
      sendJson(res, 400, { ok: false, error: error.message });
    }
    return true;
  }

  params = routeParams(parsedUrl.pathname, '/api/rooms/:roomId/objects/:objectId/content');
  if (req.method === 'GET' && params) {
    const auth = authorizeRoom(req, parsedUrl, params.roomId);
    if (!auth) return sendJson(res, 401, { ok: false, error: 'invalid room key' }), true;
    const object = db.getObject(params.roomId, params.objectId);
    if (!object) return sendJson(res, 404, { ok: false, error: 'object not found' }), true;
    const content = object.content || {};
    const key = objectR2Key(object);
    if (key) {
      try {
        const readUrl = await signR2Read({
          key,
          contentType: objectContentType(object),
          fileName: objectFileName(object),
        });
        res.writeHead(302, {
          Location: readUrl,
          'Cache-Control': 'no-store',
        });
        res.end();
      } catch (error) {
        sendJson(res, 400, { ok: false, error: error.message });
      }
      return true;
    }
    if (content.dataUrl) {
      return sendJson(res, 410, {
        ok: false,
        error: 'legacy inline file content cannot be served; upload files directly to R2',
      }), true;
    }
    if (content.url) {
      res.writeHead(302, {
        Location: content.url,
        'Cache-Control': 'no-store',
      });
      res.end();
      return true;
    }
    sendJson(res, 404, { ok: false, error: 'object has no retrievable content' });
    return true;
  }

  params = routeParams(parsedUrl.pathname, '/api/rooms/:roomId/objects/:objectId/history');
  if (req.method === 'GET' && params) {
    const auth = authorizeRoom(req, parsedUrl, params.roomId);
    if (!auth) return sendJson(res, 401, { ok: false, error: 'invalid room key' }), true;
    const object = db.getObject(params.roomId, params.objectId);
    const history = db.objectHistory(params.roomId, params.objectId, parsedUrl.searchParams.get('limit') || 50)
      .map((entry) => ({
        ...entry,
        object: entry.object ? decorateObjectForClient(req, params.roomId, getKey(parsedUrl, req), entry.object) : entry.object,
      }));
    if (!object && !history.length) return sendJson(res, 404, { ok: false, error: 'object not found' }), true;
    sendJson(res, 200, { ok: true, objectId: params.objectId, history });
    return true;
  }

  params = routeParams(parsedUrl.pathname, '/api/rooms/:roomId/objects/:objectId/restore');
  if (req.method === 'POST' && params) {
    const auth = authorizeRoom(req, parsedUrl, params.roomId);
    if (!auth) return sendJson(res, 401, { ok: false, error: 'invalid room key' }), true;
    const object = db.restoreObject(params.roomId, params.objectId, { kind: auth.kind, name: auth.kind });
    if (!object) return sendJson(res, 404, { ok: false, error: 'object not found' }), true;
    const clientObject = decorateObjectForClient(req, params.roomId, getKey(parsedUrl, req), object);
    broadcast(params.roomId, { type: 'table_object_update', objectId: params.objectId, patch: { trashedAt: null }, object: clientObject });
    sendJson(res, 200, { ok: true, object: clientObject });
    return true;
  }

  params = routeParams(parsedUrl.pathname, '/api/rooms/:roomId/objects/:objectId');
  if (req.method === 'PATCH' && params) {
    const auth = authorizeRoom(req, parsedUrl, params.roomId);
    if (!auth) return sendJson(res, 401, { ok: false, error: 'invalid room key' }), true;
    try {
      const body = await readJsonBody(req);
      const expectedVersion = body.expectedVersion ?? body.ifVersion ?? body.objectVersion ?? null;
      const object = db.updateObject(
        params.roomId,
        params.objectId,
        body.patch || body,
        { kind: auth.kind, name: body.actorName || auth.kind },
        { expectedVersion },
      );
      if (!object) return sendJson(res, 404, { ok: false, error: 'object not found' }), true;
      const clientObject = decorateObjectForClient(req, params.roomId, getKey(parsedUrl, req), object);
      broadcast(params.roomId, { type: 'table_object_update', objectId: params.objectId, patch: body.patch || body, object });
      sendJson(res, 200, { ok: true, object: clientObject });
    } catch (error) {
      if (error.code === 'VERSION_CONFLICT') {
        sendJson(res, 409, {
          ok: false,
          error: error.message,
          code: error.code,
          currentVersion: error.currentVersion,
        });
        return true;
      }
      sendJson(res, 400, { ok: false, error: error.message });
    }
    return true;
  }
  if (req.method === 'DELETE' && params) {
    const auth = authorizeRoom(req, parsedUrl, params.roomId);
    if (!auth) return sendJson(res, 401, { ok: false, error: 'invalid room key' }), true;
    if (parsedUrl.searchParams.get('permanent') === '1') {
      const deleted = db.deleteObject(params.roomId, params.objectId, { kind: auth.kind, name: auth.kind });
      if (!deleted) return sendJson(res, 404, { ok: false, error: 'object not found' }), true;
      broadcast(params.roomId, { type: 'table_object_delete', objectId: params.objectId });
      sendJson(res, 200, { ok: true });
      return true;
    }
    const object = db.trashObject(params.roomId, params.objectId, { kind: auth.kind, name: auth.kind });
    if (!object) return sendJson(res, 404, { ok: false, error: 'object not found' }), true;
    const clientObject = decorateObjectForClient(req, params.roomId, getKey(parsedUrl, req), object);
    broadcast(params.roomId, { type: 'table_object_update', objectId: params.objectId, patch: { trashedAt: clientObject.trashedAt }, object: clientObject });
    sendJson(res, 200, { ok: true, object: clientObject });
    return true;
  }

  params = routeParams(parsedUrl.pathname, '/api/rooms/:roomId/responses/stream');
  if (req.method === 'POST' && params) {
    const auth = authorizeRoom(req, parsedUrl, params.roomId, ['agent']);
    if (!auth) return sendJson(res, 401, { ok: false, error: 'agent room key required' }), true;
    try {
      const body = await readJsonBody(req, 128_000);
      const eventName = String(body.event || body.type || '').replace(/^response_/, '').toLowerCase();
      const turnId = eventName === 'start'
        ? turnIdForMessage(body)
        : String(body.turnId || body.turn_id || '').trim().slice(0, 100);
      if (!['start', 'delta', 'done'].includes(eventName)) {
        return sendJson(res, 400, { ok: false, error: 'event must be start, delta, or done' }), true;
      }
      if (!turnId) return sendJson(res, 400, { ok: false, error: 'turnId is required' }), true;

      const actorName = namedActor(body.actorName || body.name || 'Agent', auth.label);
      touchAgentParticipant(params.roomId, actorName, { text: true, http: true, streaming: true });
      broadcastParticipants(params.roomId, 'agent_http_stream');
      broadcastAgentStatus(params.roomId, 'agent_http_stream');

      if (eventName === 'start') {
        broadcast(params.roomId, {
          type: 'response_start',
          turnId,
          role: 'assistant',
          actorName,
          source: 'agent',
          roomId: params.roomId,
        });
        sendJson(res, 200, { ok: true, turnId });
        return true;
      }

      if (eventName === 'delta') {
        const delta = String(body.delta ?? body.text ?? '');
        if (!delta) return sendJson(res, 400, { ok: false, error: 'delta is required' }), true;
        broadcast(params.roomId, {
          type: 'response_delta',
          turnId,
          delta,
          role: 'assistant',
          actorName,
          source: 'agent',
          roomId: params.roomId,
        });
        sendJson(res, 200, { ok: true, turnId });
        return true;
      }

      const text = String(body.text || body.finalText || '').trim();
      if (!text) return sendJson(res, 400, { ok: false, error: 'text is required' }), true;
      if (!durableResponseExists(params.roomId, turnId)) {
        db.addEvent(params.roomId, 'response', {
          text,
          role: 'assistant',
          actorName,
          turnId,
        }, { kind: 'agent', name: actorName });
      }
      broadcast(params.roomId, {
        type: 'response_done',
        turnId,
        text,
        role: 'assistant',
        actorName,
        source: 'agent',
        roomId: params.roomId,
      });
      sendJson(res, 200, { ok: true, turnId });
    } catch (error) {
      sendJson(res, 400, { ok: false, error: error.message });
    }
    return true;
  }

  params = routeParams(parsedUrl.pathname, '/api/rooms/:roomId/stt/chunks');
  if (req.method === 'POST' && params) {
    const auth = authorizeRoom(req, parsedUrl, params.roomId, ['browser']);
    if (!auth) {
      sttTrace('auth_failed', { roomId: params.roomId });
      return sendJson(res, 401, { ok: false, error: 'invalid room key' }), true;
    }
    let sttTraceContext = { roomId: params.roomId, authKind: auth.kind };
    try {
      const body = await readJsonBody(req);
      const turnId = turnIdForMessage(body);
      const actorName = String(body.actorName || body.name || 'Voice User').trim().slice(0, 80) || 'Voice User';
      const final = Boolean(body.final || body.isFinal || body.done);
      const activityEvent = String(body.event || body.activity || '').replace(/^stt_/, '').toLowerCase();
      const voiceMode = String(body.mode || body.voiceMode || 'dictation').trim().slice(0, 40) || 'dictation';
      const requestedFormat = body.format || body.mimeType || body.contentType || 'webm';
      const session = getSttSession(params.roomId, turnId, {
        format: requestedFormat,
        language: body.language || '',
        prompt: body.prompt || '',
      });
      sttTraceContext = { roomId: params.roomId, turnId, mode: voiceMode, authKind: auth.kind };
      sttTrace('request', {
        ...sttTraceContext,
        activityEvent: activityEvent || null,
        final,
        publish: body.publish !== false && body.draft !== true,
        draft: body.draft === true,
        hasAudio: Boolean(body.audio || body.audioBase64 || body.chunk),
        audioBase64Chars: String(body.audio || body.audioBase64 || body.chunk || '').length,
        hasClientText: Boolean(body.text || body.finalText || body.transcript),
        partialTextLength: String(body.partialText || body.partial || '').trim().length,
        requestedFormat: String(requestedFormat || '').slice(0, 80),
        mimeType: body.mimeType ? String(body.mimeType).slice(0, 80) : '',
        contentType: body.contentType ? String(body.contentType).slice(0, 80) : '',
        client: body.client && typeof body.client === 'object' ? {
          sttMode: String(body.client.sttMode || '').slice(0, 40),
          browserSttAvailable: Boolean(body.client.browserSttAvailable),
          browserSttEnabled: Boolean(body.client.browserSttEnabled),
          backendSttEnabled: Boolean(body.client.backendSttEnabled),
          mobileLike: Boolean(body.client.mobileLike),
          chunks: Number.isFinite(Number(body.client.chunks)) ? Number(body.client.chunks) : undefined,
          chunkBytes: Number.isFinite(Number(body.client.chunkBytes)) ? Number(body.client.chunkBytes) : undefined,
          transcriptLength: Number.isFinite(Number(body.client.transcriptLength)) ? Number(body.client.transcriptLength) : undefined,
          interimTranscriptLength: Number.isFinite(Number(body.client.interimTranscriptLength)) ? Number(body.client.interimTranscriptLength) : undefined,
          stoppedByUser: typeof body.client.stoppedByUser === 'boolean' ? body.client.stoppedByUser : undefined,
        } : undefined,
        ...sttSessionSummary(session),
      });

      if (activityEvent === 'start' || activityEvent === 'stop') {
        const eventType = activityEvent === 'start' ? 'stt_start' : 'stt_stop';
        const payload = {
          type: eventType,
          turnId,
          role: 'user',
          actorName,
          source: 'stt',
          mode: voiceMode,
          reason: body.reason ? String(body.reason).slice(0, 120) : undefined,
          roomId: params.roomId,
        };
        db.addEvent(params.roomId, eventType, payload, { kind: auth.kind, name: actorName });
        broadcast(params.roomId, payload);
        sttTrace('activity', {
          ...sttTraceContext,
          eventType,
          reason: payload.reason || '',
          ...sttSessionSummary(session),
        });
        sendJson(res, 200, { ok: true, turnId, event: eventType });
        return true;
      }

      const chunk = decodeAudioChunk(body.audio || body.audioBase64 || body.chunk);
      if (chunk) {
        if (session.bytes + chunk.length > MAX_STT_SESSION_BYTES) {
          throw new Error(`STT session too large; max ${MAX_STT_SESSION_BYTES} bytes`);
        }
        session.chunks.push(chunk);
        session.bytes += chunk.length;
        sttTrace('chunk_decoded', {
          ...sttTraceContext,
          chunkBytes: chunk.length,
          ...sttSessionSummary(session),
        });
      } else if (body.audio || body.audioBase64 || body.chunk) {
        sttTrace('chunk_empty_after_decode', sttTraceContext);
      }

      const partialText = String(body.partialText || body.partial || '').trim();
      if (partialText) {
        broadcast(params.roomId, {
          type: 'stt_partial',
          turnId,
          text: partialText,
          role: 'user',
          actorName,
          source: 'stt',
          final: false,
          roomId: params.roomId,
        });
        sttTrace('partial_broadcast', {
          ...sttTraceContext,
          ...sttTextSummary(partialText),
        });
      }

      if (!final) {
        sttTrace('chunk_ack', {
          ...sttTraceContext,
          ...sttSessionSummary(session),
        });
        sendJson(res, 200, {
          ok: true,
          turnId,
          receivedBytes: session.bytes,
          chunks: session.chunks.length,
          final: false,
        });
        return true;
      }

      let transcript = String(body.text || body.finalText || body.transcript || process.env.STT_FAKE_TEXT || '').trim();
      let sttMeta = { provider: transcript && process.env.STT_FAKE_TEXT ? 'fake' : 'client' };
      sttTrace('finalize', {
        ...sttTraceContext,
        source: transcript ? sttMeta.provider : 'provider',
        ...sttTextSummary(transcript),
        ...sttSessionSummary(session),
      });
      if (!transcript && session.bytes > 0) {
        const { transcribe, getSttConfig } = require('./stt');
        const audioBuffer = Buffer.concat(session.chunks, session.bytes);
        const sttConfig = getSttConfig();
        const transcribeStartedAt = Date.now();
        sttTrace('transcribe_start', {
          ...sttTraceContext,
          provider: sttConfig.provider,
          model: sttConfig.model,
          hasKey: sttConfig.hasKey,
          filename: `audio.${session.format || 'webm'}`,
          audioBytes: audioBuffer.length,
          ...sttSessionSummary(session),
        });
        const result = await transcribe(audioBuffer, `audio.${session.format || 'webm'}`, {
          language: session.language || body.language || undefined,
          prompt: session.prompt || body.prompt || undefined,
        });
        transcript = String(result.text || '').trim();
        sttMeta = {
          provider: result.provider || 'unknown',
          model: result.model || null,
          language: result.language || null,
          duration: result.duration || null,
        };
        sttTrace('transcribe_done', {
          ...sttTraceContext,
          provider: sttMeta.provider,
          model: sttMeta.model,
          language: sttMeta.language,
          duration: sttMeta.duration,
          latencyMs: Date.now() - transcribeStartedAt,
          ...sttTextSummary(transcript),
        });
      } else if (!transcript) {
        sttTrace('no_audio_to_transcribe', {
          ...sttTraceContext,
          ...sttSessionSummary(session),
        });
      }
      sttSessions.delete(sttSessionKey(params.roomId, turnId));
      sttTrace('session_deleted', sttTraceContext);

      if (!transcript) {
        sttTrace('empty_transcript', {
          ...sttTraceContext,
          provider: sttMeta.provider,
          model: sttMeta.model || null,
        });
        return sendJson(res, 400, { ok: false, error: 'STT returned empty transcript', turnId }), true;
      }

      const publishTranscript = body.publish !== false && body.draft !== true;
      if (!publishTranscript) {
        sttTrace('publish_skipped', {
          ...sttTraceContext,
          provider: sttMeta.provider,
          model: sttMeta.model || null,
          ...sttTextSummary(transcript),
        });
        sendJson(res, 200, { ok: true, turnId, text: transcript, final: true, stt: sttMeta, published: false });
        return true;
      }

      db.addEvent(params.roomId, 'text', {
        text: transcript,
        role: 'user',
        actorName,
        turnId,
        source: 'stt',
        stt: sttMeta,
      }, { kind: auth.kind, name: actorName });
      broadcast(params.roomId, {
        type: 'text',
        text: transcript,
        role: 'user',
        actorName,
        turnId,
        source: 'stt',
        stt: sttMeta,
        roomId: params.roomId,
      });
      broadcast(params.roomId, {
        type: 'stt_done',
        turnId,
        text: transcript,
        role: 'user',
        actorName,
        source: 'stt',
        stt: sttMeta,
        roomId: params.roomId,
      });
      sttTrace('published', {
        ...sttTraceContext,
        provider: sttMeta.provider,
        model: sttMeta.model || null,
        ...sttTextSummary(transcript),
      });
      sendJson(res, 200, { ok: true, turnId, text: transcript, final: true, stt: sttMeta });
    } catch (error) {
      sttTraceError('request_error', error, sttTraceContext);
      sendJson(res, 400, { ok: false, error: error.message });
    }
    return true;
  }

  params = routeParams(parsedUrl.pathname, '/api/rooms/:roomId/tts/chunks');
  if (req.method === 'POST' && params) {
    const auth = authorizeRoom(req, parsedUrl, params.roomId, ['agent']);
    if (!auth) return sendJson(res, 401, { ok: false, error: 'agent room key required' }), true;
    try {
      const body = await readJsonBody(req, 128_000);
      const actorName = namedActor(body.actorName || body.name || 'Agent', auth.label);
      touchAgentParticipant(params.roomId, actorName, { text: true, http: true, tts: true, streaming: true });
      broadcastParticipants(params.roomId, 'agent_http_tts');
      broadcastAgentStatus(params.roomId, 'agent_http_tts');
      const result = broadcastTtsEvent(params.roomId, body, actorName, 'agent');
      sendJson(res, 200, { ok: true, ...result });
    } catch (error) {
      sendJson(res, 400, { ok: false, error: error.message });
    }
    return true;
  }

  params = routeParams(parsedUrl.pathname, '/api/rooms/:roomId/voice/replies');
  if (req.method === 'POST' && params) {
    const auth = authorizeRoom(req, parsedUrl, params.roomId, ['agent']);
    if (!auth) return sendJson(res, 401, { ok: false, error: 'agent room key required' }), true;
    try {
      const body = await readJsonBody(req, 128_000);
      const text = String(body.text || body.message || '').trim();
      if (!text) return sendJson(res, 400, { ok: false, error: 'text is required' }), true;
      if (text.length > MAX_TTS_TEXT_CHUNK_CHARS) {
        return sendJson(res, 400, { ok: false, error: `text too large; max ${MAX_TTS_TEXT_CHUNK_CHARS} chars` }), true;
      }
      const turnId = turnIdForMessage(body);
      const actorName = namedActor(body.actorName || body.name || 'Agent', auth.label);
      const voiceTts = ttsMetadata(body);
      touchAgentParticipant(params.roomId, actorName, { text: true, http: true, tts: true, streaming: true });
      broadcastParticipants(params.roomId, 'agent_http_voice_reply');
      broadcastAgentStatus(params.roomId, 'agent_http_voice_reply');
      db.addEvent(params.roomId, 'response', {
        text,
        role: 'assistant',
        actorName,
        turnId,
        source: 'room_voice',
        voice: {
          mode: 'browser_tts',
          ...voiceTts,
        },
      }, { kind: auth.kind, name: actorName });
      const voice = { mode: 'browser_tts', ...voiceTts };
      broadcast(params.roomId, {
        type: 'response_done',
        turnId,
        text,
        role: 'assistant',
        actorName,
        source: 'room_voice',
        voice,
        roomId: params.roomId,
      });
      broadcastTtsEvent(params.roomId, { event: 'start', turnId, ...voiceTts }, actorName, 'room_voice');
      broadcastTtsEvent(
        params.roomId,
        { event: 'chunk', turnId, text, chunkIndex: 0, chunkCount: 1, final: true, ...voiceTts },
        actorName,
        'room_voice',
      );
      const tts = broadcastTtsEvent(params.roomId, { event: 'done', turnId, ...voiceTts }, actorName, 'room_voice');
      sendJson(res, 200, { ok: true, turnId, text, tts });
    } catch (error) {
      sendJson(res, 400, { ok: false, error: error.message });
    }
    return true;
  }

  params = routeParams(parsedUrl.pathname, '/api/rooms/:roomId/messages');
  if (req.method === 'POST' && params) {
    const auth = authorizeRoom(req, parsedUrl, params.roomId);
    if (!auth) return sendJson(res, 401, { ok: false, error: 'invalid room key' }), true;
    try {
      const body = await readJsonBody(req);
      const text = String(body.text || '').trim();
      if (!text) return sendJson(res, 400, { ok: false, error: 'text is required' }), true;
      const role = body.role || (auth.kind === 'agent' ? 'assistant' : 'user');
      const actorName = auth.kind === 'agent' ? namedActor(body.actorName || 'Agent', auth.label) : (body.actorName || auth.kind);
      if (auth.kind === 'agent') {
        touchAgentParticipant(params.roomId, actorName, { text: true, http: true });
        broadcastParticipants(params.roomId, 'agent_http_message');
        broadcastAgentStatus(params.roomId, 'agent_http_message');
      }
      const eventType = role === 'assistant' ? 'response' : 'text';
      db.addEvent(params.roomId, eventType, { text, role, actorName }, { kind: auth.kind, name: actorName });
      broadcast(params.roomId, { type: eventType, text, role, actorName, source: auth.kind });
      sendJson(res, 200, { ok: true });
    } catch (error) {
      sendJson(res, 400, { ok: false, error: error.message });
    }
    return true;
  }

  return false;
}

const server = http.createServer(async (req, res) => {
  const parsedUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);

  try {
    if (parsedUrl.pathname.startsWith('/api/') || parsedUrl.pathname === '/health') {
      if (await handleApi(req, res, parsedUrl)) return;
    }
  } catch (error) {
    sendJson(res, 500, { ok: false, error: error.message });
    return;
  }

  serveStatic(res, parsedUrl.pathname);
});

const wss = new WebSocketServer({ server });

wss.on('connection', (ws, req) => {
  const parsed = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const roomId = decodeURIComponent(parsed.pathname.split('/').filter(Boolean)[1] || '');
  const requestedKind = parsed.searchParams.get('kind') === 'agent' ? 'agent' : null;
  const auth = authorizeRoom(req, parsed, roomId, requestedKind === 'agent' ? ['agent'] : ['browser']);

  if (!auth) {
    sendWs(ws, { type: 'error', message: 'Room key is missing or invalid', roomId });
    ws.close(1008, 'invalid room key');
    return;
  }

  ws.roomId = roomId;
  ws.roomRole = auth.kind;
  ws.roomKey = auth.key;
  ws.roomBaseUrl = publicBaseUrl(req);
  ws.keyId = auth.keyId;
  ws.agentLabel = auth.label || parsed.searchParams.get('agent') || '';
  ws.clientKind = requestedKind || (auth.kind === 'admin' ? 'browser' : auth.kind);
  ws.participantId = participantIdFor(roomId, ws.clientKind, auth);
  ws.connectionToken = Math.random().toString(36).slice(2, 12);
  const existingRoom = rooms.get(roomId);
  if (existingRoom && ws.clientKind === 'agent') {
    for (const client of existingRoom) {
      if (client !== ws && client.clientKind === 'agent' && client.participantId === ws.participantId && client.readyState === 1) {
        sendWs(client, { type: 'kicked', reason: 'agent reconnected with same token' });
        client.close(4004, 'agent reconnected');
      }
    }
  }
  roomSet(roomId).add(ws);
  activeParticipantTokens.set(ws.participantId, ws.connectionToken);
  db.touchParticipant(roomId, {
    id: ws.participantId,
    kind: ws.clientKind,
    name: ws.clientKind === 'agent' ? namedActor('Agent', ws.agentLabel) : (ws.roomRole === 'admin' ? 'Admin' : ws.clientKind),
    role: ws.roomRole,
    connected: true,
  });

  console.log(`Client connected to room: ${roomId} as ${ws.clientKind}. Total clients: ${rooms.get(roomId).size}`);
  sendWs(ws, { type: 'room_snapshot', roomId, ...decorateSnapshotForClient(req, roomId, auth.key, db.snapshot(roomId)) });
  sendWs(ws, { type: 'agent_status', status: roomHasAgent(roomId) ? 'connected' : 'disconnected', reason: 'client_connected', roomId });
  broadcastAgentStatus(roomId, `${ws.clientKind}_connected`);
  broadcastParticipants(roomId, `${ws.clientKind}_connected`);

  ws.on('message', (message, isBinary) => {
    const payload = isBinary ? message : message.toString('utf8');
    let msg = null;
    if (!isBinary) {
      try { msg = JSON.parse(payload); } catch (_) {}
    }

    if (msg?.type === 'hello') {
      if (ws.roomRole === 'agent' && (msg.kind === 'agent' || msg.source === 'agent')) ws.clientKind = 'agent';
      db.touchParticipant(roomId, {
        id: ws.participantId,
        kind: ws.clientKind,
        name: ws.clientKind === 'agent' ? namedActor(msg.name || 'Agent', ws.agentLabel) : (msg.name || ws.clientKind),
        role: ws.roomRole,
        capabilities: msg.capabilities || {},
        connected: true,
      });
      if (ws.clientKind === 'agent') broadcastAgentStatus(roomId, 'agent_hello');
      broadcastParticipants(roomId, 'participant_hello');
      return;
    }

    if (msg?.type === 'system' && /agent connected/i.test(msg.text || '')) {
      if (ws.clientKind === 'agent') {
        db.touchParticipant(roomId, {
          id: ws.participantId,
          kind: 'agent',
          name: namedActor(msg.actorName || msg.name || 'Agent', ws.agentLabel),
          role: ws.roomRole,
          capabilities: { websocket: true },
          connected: true,
        });
      }
      broadcastAgentStatus(roomId, 'agent_connected');
      broadcastParticipants(roomId, 'agent_connected');
    }

    if (msg?.type === 'table_object_create') {
      try {
        const object = db.createObject(roomId, msg.object || {}, { kind: ws.clientKind, name: msg.actorName || ws.clientKind });
        const clientObject = decorateObjectForClient(req, roomId, auth.key, object);
        broadcast(roomId, { type: 'table_object_create', object }, ws);
        sendWs(ws, { type: 'table_object_create_ack', object: clientObject });
      } catch (error) {
        sendWs(ws, { type: 'error', message: error.message });
      }
      return;
    }

    if (msg?.type === 'table_object_update' || msg?.type === 'table_object_move') {
      const patch = msg.patch || {
        ...(Number.isFinite(msg.x) ? { x: msg.x } : {}),
        ...(Number.isFinite(msg.y) ? { y: msg.y } : {}),
        ...(Number.isFinite(msg.width) ? { width: msg.width } : {}),
        ...(Number.isFinite(msg.height) ? { height: msg.height } : {}),
        ...(Number.isFinite(msg.zIndex) ? { zIndex: msg.zIndex } : {}),
      };
      let object;
      try {
        object = db.updateObject(
          roomId,
          msg.objectId,
          patch,
          { kind: ws.clientKind, name: msg.actorName || ws.clientKind },
          { expectedVersion: msg.expectedVersion ?? msg.ifVersion ?? msg.objectVersion ?? null },
        );
      } catch (error) {
        if (error.code === 'VERSION_CONFLICT') {
          sendWs(ws, {
            type: 'object_conflict',
            objectId: msg.objectId,
            message: error.message,
            currentVersion: error.currentVersion,
          });
          return;
        }
        sendWs(ws, { type: 'error', message: error.message, objectId: msg.objectId });
        return;
      }
      if (object) {
        const clientObject = decorateObjectForClient(req, roomId, auth.key, object);
        broadcast(roomId, { type: 'table_object_update', objectId: msg.objectId, patch, object }, ws);
      }
      else sendWs(ws, { type: 'error', message: 'object not found', objectId: msg.objectId });
      return;
    }

    if (msg?.type === 'table_object_delete') {
      const object = db.trashObject(roomId, msg.objectId, { kind: ws.clientKind, name: msg.actorName || ws.clientKind });
      if (object) {
        const clientObject = decorateObjectForClient(req, roomId, auth.key, object);
        broadcast(roomId, { type: 'table_object_update', objectId: msg.objectId, patch: { trashedAt: clientObject.trashedAt }, object: clientObject }, ws);
      }
      else sendWs(ws, { type: 'error', message: 'object not found', objectId: msg.objectId });
      return;
    }

    if (msg?.type === 'response_start') {
      const turnId = turnIdForMessage(msg);
      const actorName = actorNameForMessage(ws, msg);
      broadcast(roomId, {
        type: 'response_start',
        turnId,
        role: 'assistant',
        actorName,
        source: ws.clientKind,
        roomId,
      }, ws);
      sendWs(ws, { type: 'response_start_ack', turnId, roomId });
      return;
    }

    if (msg?.type === 'response_delta') {
      const turnId = turnIdForMessage(msg);
      const actorName = actorNameForMessage(ws, msg);
      const delta = String(msg.delta ?? msg.text ?? '');
      if (!delta) return;
      broadcast(roomId, {
        type: 'response_delta',
        turnId,
        delta,
        role: 'assistant',
        actorName,
        source: ws.clientKind,
        roomId,
      }, ws);
      return;
    }

    if (msg?.type === 'response_done') {
      const turnId = turnIdForMessage(msg);
      const actorName = actorNameForMessage(ws, msg);
      const text = String(msg.text || msg.finalText || '').trim();
      if (!text) {
        sendWs(ws, { type: 'error', message: 'response_done text is required', turnId });
        return;
      }
      db.addEvent(roomId, 'response', {
        text,
        role: 'assistant',
        actorName,
        turnId,
      }, { kind: ws.clientKind, name: actorName });
      broadcast(roomId, {
        type: 'response_done',
        turnId,
        text,
        role: 'assistant',
        actorName,
        source: ws.clientKind,
        roomId,
      }, ws);
      sendWs(ws, { type: 'response_done_ack', turnId, roomId });
      return;
    }

    if (msg?.type === 'tts_start' || msg?.type === 'tts_chunk' || msg?.type === 'tts_done') {
      try {
        const actorName = actorNameForMessage(ws, msg);
        const result = broadcastTtsEvent(roomId, msg, actorName, ws.clientKind, ws);
        sendWs(ws, { type: `${msg.type}_ack`, roomId, ...result });
      } catch (error) {
        sendWs(ws, { type: 'error', message: error.message, turnId: msg.turnId || msg.turn_id || null });
      }
      return;
    }

    if (msg?.type === 'text' || msg?.type === 'response') {
      const role = msg.role || (msg.type === 'response' ? 'assistant' : 'user');
      const actorName = actorNameForMessage(ws, msg);
      db.addEvent(roomId, msg.type, { ...msg, role, actorName, audio: undefined }, { kind: ws.clientKind, name: actorName });
      broadcast(roomId, { ...msg, role, actorName, roomId }, ws);
      return;
    }

    if (msg?.type === 'audio') {
      db.addEvent(roomId, 'audio', { role: msg.role || 'user', source: msg.source || ws.clientKind, format: msg.format || null }, { kind: ws.clientKind, name: ws.clientKind });
    }

    const isAudio = msg?.type === 'audio';
    const isAssistantAudio = isAudio && (msg.role === 'assistant' || msg.source === 'agent');
    const routeOnlyToAgent = isAudio && !isAssistantAudio;
    let delivered = 0;
    const room = rooms.get(roomId) || new Set();
    for (const client of room) {
      if (client !== ws && client.readyState === 1) {
        if (routeOnlyToAgent && client.clientKind !== 'agent') continue;
        if (isAssistantAudio && client.clientKind === 'agent') continue;
        client.send(payload, { binary: isBinary });
        delivered += 1;
      }
    }
    if (routeOnlyToAgent && delivered === 0) {
      sendWs(ws, { type: 'error', message: 'Agent is not connected', roomId });
    }
  });

  ws.on('close', () => {
    const room = rooms.get(roomId);
    if (room) {
      room.delete(ws);
      if (room.size === 0) rooms.delete(roomId);
    }
    if (activeParticipantTokens.get(ws.participantId) === ws.connectionToken) {
      activeParticipantTokens.delete(ws.participantId);
      db.touchParticipant(roomId, {
        id: ws.participantId,
        kind: ws.clientKind,
        name: ws.clientKind === 'agent' ? namedActor('Agent', ws.agentLabel) : ws.clientKind,
        connected: false,
      });
    }
    console.log(`Client disconnected from room: ${roomId}`);
    broadcastAgentStatus(roomId, `${ws.clientKind}_disconnected`);
    broadcastParticipants(roomId, `${ws.clientKind}_disconnected`);
  });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Agent Workspace running on http://0.0.0.0:${PORT}`);
  console.log(`Local DB: ${DB_PATH}`);
});
