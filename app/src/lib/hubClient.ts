import type {
  HubAgentInvite,
  HubAgentInviteInput,
  HubCreateObjectInput,
  HubLinkPreview,
  HubRoom,
  HubUploadIntent,
  HubRoomBookmark,
  HubRoomLifecycleInput,
  HubRoomLifecyclePatch,
  HubRoomAccess,
  HubRoomPatch,
  HubSttChunkInput,
  HubSttChunkResponse,
  HubTtsChunkInput,
  HubTtsChunkResponse,
  HubVoiceReplyInput,
  HubVoiceReplyResponse,
  HubWorkspaceObjectLifecycleInput,
  HubWorkspaceObjectLifecyclePatch,
  HubWorkspaceObjectPatch,
  HubWorkspaceObject,
} from '@/types/hub';
import { normalizeRoomLifecycleState } from '@/types/domain';

const ACCESS_STORAGE_KEY = 'voice-hub:room-access';
const ROOM_HISTORY_STORAGE_KEY = 'voice-hub:room-history';
const MAX_MESSAGE_CHUNK_BYTES = 100_000;
const textEncoder = new TextEncoder();

function jsonHeaders(key?: string) {
  return {
    'Content-Type': 'application/json',
    ...(key ? { 'X-Room-Key': key } : {}),
  };
}

export function roomAccessFromLocation(location: Location): HubRoomAccess | null {
  const params = new URLSearchParams(location.search);
  const roomId = params.get('room');
  const key = params.get('key');
  if (roomId && key) return { roomId, key };
  return null;
}

export function loadStoredRoomAccess(storage: Storage): HubRoomAccess | null {
  try {
    const raw = storage.getItem(ACCESS_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<HubRoomAccess>;
    if (parsed.roomId && parsed.key) return { roomId: parsed.roomId, key: parsed.key };
  } catch {
    return null;
  }
  return null;
}

export function storeRoomAccess(storage: Storage, access: HubRoomAccess) {
  storage.setItem(ACCESS_STORAGE_KEY, JSON.stringify(access));
}

export function loadRoomHistory(storage: Storage): HubRoomBookmark[] {
  try {
    const raw = storage.getItem(ROOM_HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as Partial<HubRoomBookmark>[];
    return parsed
      .filter((item): item is Partial<HubRoomBookmark> & HubRoomAccess => Boolean(item?.roomId && item.key))
      .filter((item) => item.state !== 'deleted' && item.deletedAt == null)
      .map((item) => ({
        roomId: item.roomId,
        key: item.key,
        title: item.title,
        state: normalizeRoomLifecycleState(item.state),
        createdAt: lifecycleTimestampOrUndefined(item.createdAt),
        updatedAt: numberOrUndefined(item.updatedAt) || 0,
        trashedAt: lifecycleTimestampOrUndefined(item.trashedAt),
        deletedAt: lifecycleTimestampOrUndefined(item.deletedAt),
      }))
      .sort((a, b) => Number(b.updatedAt || 0) - Number(a.updatedAt || 0))
      .slice(0, 12);
  } catch {
    return [];
  }
}

function numberOrUndefined(value: unknown) {
  if (value === null || value === undefined || value === '') return undefined;
  if (typeof value === 'string') {
    const parsedNumber = Number(value);
    if (Number.isFinite(parsedNumber)) return parsedNumber;
    const parsedDate = Date.parse(value);
    return Number.isFinite(parsedDate) ? parsedDate : undefined;
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function lifecycleTimestampOrUndefined(value: unknown) {
  if (value === null) return null;
  return numberOrUndefined(value);
}

function hasOwn(value: object, key: string) {
  return Object.prototype.hasOwnProperty.call(value, key);
}

export function loadLastRoomAccess(storage: Storage): HubRoomAccess | null {
  const [latest] = loadRoomHistory(storage);
  return latest ? { roomId: latest.roomId, key: latest.key } : null;
}

export function rememberRoomAccess(
  storage: Storage,
  access: HubRoomAccess,
  room?: string | Partial<HubRoomBookmark> | Partial<HubRoom>,
) {
  const current = loadRoomHistory(storage);
  const previous = current.find((item) => item.roomId === access.roomId);
  const roomPatch = typeof room === 'string' ? { title: room } : room || {};
  const next: HubRoomBookmark = {
    ...access,
    title: roomPatch.title || previous?.title,
    state: normalizeRoomLifecycleState(roomPatch.state, previous?.state || 'active'),
    createdAt: hasOwn(roomPatch, 'createdAt') ? lifecycleTimestampOrUndefined(roomPatch.createdAt) : previous?.createdAt,
    updatedAt: Date.now(),
    trashedAt: hasOwn(roomPatch, 'trashedAt') ? lifecycleTimestampOrUndefined(roomPatch.trashedAt) : previous?.trashedAt,
    deletedAt: hasOwn(roomPatch, 'deletedAt') ? lifecycleTimestampOrUndefined(roomPatch.deletedAt) : previous?.deletedAt,
  };
  storage.setItem(
    ROOM_HISTORY_STORAGE_KEY,
    JSON.stringify([next, ...current.filter((item) => item.roomId !== access.roomId)].slice(0, 12)),
  );
}

export function renameRoomHistoryItem(storage: Storage, roomId: string, title: string) {
  const current = loadRoomHistory(storage);
  storage.setItem(
    ROOM_HISTORY_STORAGE_KEY,
    JSON.stringify(current.map((item) => (item.roomId === roomId ? { ...item, title, updatedAt: Date.now() } : item))),
  );
}

export function forgetRoomAccess(storage: Storage, roomId: string) {
  const current = loadRoomHistory(storage);
  storage.setItem(ROOM_HISTORY_STORAGE_KEY, JSON.stringify(current.filter((item) => item.roomId !== roomId)));
}

export async function createRoom(): Promise<HubRoomAccess> {
  const response = await fetch('/api/rooms', {
    method: 'POST',
    headers: jsonHeaders(),
    body: JSON.stringify({ title: 'Voice Hub' }),
  });
  const data = await response.json();
  if (!response.ok || data.ok === false) {
    throw new Error(data.error || `create room failed: ${response.status}`);
  }
  return { roomId: data.room.id, key: data.browserKey };
}

export async function renameRoom(access: HubRoomAccess, title: string): Promise<HubRoom> {
  return updateRoom(access, { title });
}

export async function updateRoom(
  access: HubRoomAccess,
  patch: HubRoomPatch,
): Promise<HubRoom> {
  const response = await fetch(`/api/rooms/${encodeURIComponent(access.roomId)}`, {
    method: 'PATCH',
    headers: jsonHeaders(access.key),
    body: JSON.stringify({ patch }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.ok === false) {
    throw new Error(data.error || `update room failed: ${response.status}`);
  }
  return data.room as HubRoom;
}

export function roomLifecyclePatch(input: HubRoomLifecycleInput): HubRoomLifecyclePatch {
  const at = input.at ?? Date.now();
  if (input.action === 'trash') {
    return { state: 'trashed', trashedAt: at, deletedAt: null };
  }
  if (input.action === 'restore') {
    return { state: 'active', trashedAt: null, deletedAt: null };
  }
  return { state: 'deleted', trashedAt: null, deletedAt: at };
}

export async function deleteRoom(access: HubRoomAccess) {
  const response = await fetch(`/api/rooms/${encodeURIComponent(access.roomId)}`, {
    method: 'DELETE',
    headers: jsonHeaders(access.key),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.ok === false) {
    throw new Error(data.error || `delete room failed: ${response.status}`);
  }
}

function byteLength(value: string) {
  return textEncoder.encode(value).byteLength;
}

function maxPrefixUnderByteLimit(value: string, limit: number) {
  let low = 0;
  let high = value.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (byteLength(value.slice(0, mid)) <= limit) low = mid;
    else high = mid - 1;
  }
  return Math.max(1, low);
}

function preferredChunkBoundary(value: string) {
  const minBoundary = Math.min(1000, value.length * 0.4);
  for (const marker of ['\n\n', '\n', '. ', '? ', '! ', '; ', ', ', ' ']) {
    const index = value.lastIndexOf(marker);
    if (index > minBoundary) return index + marker.length;
  }
  return value.length;
}

export function splitRoomMessageText(text: string, limit = MAX_MESSAGE_CHUNK_BYTES) {
  const chunks: string[] = [];
  let remaining = text.trim();
  while (remaining) {
    if (byteLength(remaining) <= limit) {
      chunks.push(remaining);
      break;
    }
    const hardEnd = maxPrefixUnderByteLimit(remaining, limit);
    const boundaryEnd = preferredChunkBoundary(remaining.slice(0, hardEnd));
    const chunk = remaining.slice(0, boundaryEnd).trim();
    if (chunk) chunks.push(chunk);
    remaining = remaining.slice(boundaryEnd).trimStart();
  }
  return chunks;
}

export async function sendRoomMessage(access: HubRoomAccess, text: string) {
  const chunks = splitRoomMessageText(text);
  for (const chunk of chunks.length ? chunks : [text]) {
    const response = await fetch(`/api/rooms/${encodeURIComponent(access.roomId)}/messages`, {
      method: 'POST',
      headers: jsonHeaders(access.key),
      body: JSON.stringify({ text: chunk, role: 'user', actorName: 'me' }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.ok === false) {
      throw new Error(data.error || `send message failed: ${response.status}`);
    }
  }
}

export async function createObjectHighlight(
  access: HubRoomAccess,
  input: { objectId: string; selection?: Record<string, unknown>; color?: string; ttlMs?: number; note?: string },
) {
  const response = await fetch(`/api/rooms/${encodeURIComponent(access.roomId)}/highlights`, {
    method: 'POST',
    headers: jsonHeaders(access.key),
    body: JSON.stringify({ ...input, actorName: 'browser' }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.ok === false) {
    throw new Error(data.error || `create highlight failed: ${response.status}`);
  }
  return data.highlight;
}


export async function fetchLinkPreview(access: HubRoomAccess, url: string): Promise<HubLinkPreview> {
  const params = new URLSearchParams({ key: access.key, url });
  const response = await fetch(`/api/rooms/${encodeURIComponent(access.roomId)}/link-preview?${params.toString()}`);
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.ok === false) {
    throw new Error(data.error || `link preview failed: ${response.status}`);
  }
  return data.preview as HubLinkPreview;
}

export async function createWorkspaceObject(access: HubRoomAccess, object: HubCreateObjectInput) {
  const response = await fetch(`/api/rooms/${encodeURIComponent(access.roomId)}/objects`, {
    method: 'POST',
    headers: jsonHeaders(access.key),
    body: JSON.stringify({ object, actorName: 'browser' }),
  });
  const data = await response.json();
  if (!response.ok || data.ok === false) {
    throw new Error(data.error || `create object failed: ${response.status}`);
  }
  return data.object;
}

export async function updateWorkspaceObject(
  access: HubRoomAccess,
  objectId: string,
  patch: HubWorkspaceObjectPatch,
) {
  const response = await fetch(
    `/api/rooms/${encodeURIComponent(access.roomId)}/objects/${encodeURIComponent(objectId)}`,
    {
      method: 'PATCH',
      headers: jsonHeaders(access.key),
      body: JSON.stringify({ patch, actorName: 'browser' }),
    },
  );
  const data = await response.json();
  if (!response.ok || data.ok === false) {
    throw new Error(data.error || `update object failed: ${response.status}`);
  }
  return data.object;
}

export function workspaceObjectLifecyclePatch(
  input: HubWorkspaceObjectLifecycleInput,
): HubWorkspaceObjectLifecyclePatch {
  const at = input.at ?? Date.now();
  if (input.action === 'archive') {
    return { state: 'archived', archivedAt: at, trashedAt: null, deletedAt: null };
  }
  if (input.action === 'trash') {
    return { state: 'trashed', trashedAt: at, deletedAt: null };
  }
  if (input.action === 'restore') {
    return { state: 'active', archivedAt: null, trashedAt: null, deletedAt: null };
  }
  return { state: 'deleted', archivedAt: null, trashedAt: null, deletedAt: at };
}

export async function updateWorkspaceObjectLifecycle(
  access: HubRoomAccess,
  objectId: string,
  input: HubWorkspaceObjectLifecycleInput,
) {
  return updateWorkspaceObject(access, objectId, workspaceObjectLifecyclePatch(input));
}

export async function deleteWorkspaceObject(access: HubRoomAccess, objectId: string) {
  const response = await fetch(
    `/api/rooms/${encodeURIComponent(access.roomId)}/objects/${encodeURIComponent(objectId)}`,
    {
      method: 'DELETE',
      headers: jsonHeaders(access.key),
    },
  );
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.ok === false) {
    throw new Error(data.error || `delete object failed: ${response.status}`);
  }
  return data.object as HubWorkspaceObject | undefined;
}

export async function restoreWorkspaceObject(access: HubRoomAccess, objectId: string) {
  const response = await fetch(
    `/api/rooms/${encodeURIComponent(access.roomId)}/objects/${encodeURIComponent(objectId)}/restore`,
    {
      method: 'POST',
      headers: jsonHeaders(access.key),
    },
  );
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.ok === false) {
    throw new Error(data.error || `restore object failed: ${response.status}`);
  }
  return data.object as HubWorkspaceObject;
}

export async function permanentlyDeleteWorkspaceObject(access: HubRoomAccess, objectId: string) {
  const response = await fetch(
    `/api/rooms/${encodeURIComponent(access.roomId)}/objects/${encodeURIComponent(objectId)}?permanent=1`,
    {
      method: 'DELETE',
      headers: jsonHeaders(access.key),
    },
  );
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.ok === false) {
    throw new Error(data.error || `delete object permanently failed: ${response.status}`);
  }
}

export async function emptyWorkspaceTrash(access: HubRoomAccess) {
  const response = await fetch(`/api/rooms/${encodeURIComponent(access.roomId)}/objects?trash=empty`, {
    method: 'DELETE',
    headers: jsonHeaders(access.key),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.ok === false) {
    throw new Error(data.error || `empty trash failed: ${response.status}`);
  }
  return Number(data.deleted || 0);
}

export async function createUploadIntent(
  access: HubRoomAccess,
  file: Pick<File, 'name' | 'type' | 'size'>,
  purpose = 'objects',
): Promise<HubUploadIntent> {
  const response = await fetch(`/api/rooms/${encodeURIComponent(access.roomId)}/uploads`, {
    method: 'POST',
    headers: jsonHeaders(access.key),
    body: JSON.stringify({
      fileName: file.name || 'upload',
      contentType: file.type || 'application/octet-stream',
      size: file.size,
      purpose,
    }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.ok === false) {
    throw new Error(data.error || `create upload intent failed: ${response.status}`);
  }
  return data as HubUploadIntent;
}

export async function uploadFileToIntent(file: File, intent: HubUploadIntent) {
  const response = await fetch(intent.upload.url, {
    method: intent.upload.method || 'PUT',
    headers: intent.upload.headers || { 'Content-Type': file.type || 'application/octet-stream' },
    body: file,
  });
  if (!response.ok) throw new Error(`direct R2 upload failed: ${response.status}`);
}

function connectorToAgentType(connector: HubAgentInviteInput['connector']) {
  if (connector === 'claude') return 'claude-code';
  if (connector === 'event-bridge') return 'custom-http';
  return connector;
}

export async function createAgentInvite(
  access: HubRoomAccess,
  input: HubAgentInviteInput,
): Promise<HubAgentInvite> {
  const response = await fetch(`/api/rooms/${encodeURIComponent(access.roomId)}/agent-links`, {
    method: 'POST',
    headers: jsonHeaders(access.key),
    body: JSON.stringify({
      agentName: input.agentName,
      agentType: connectorToAgentType(input.connector),
    }),
  });
  const data = await response.json();
  if (!response.ok || data.ok === false) {
    if (response.status === 401 && data.error === 'admin room key required') {
      throw new Error(
        'Only the room admin link can add agents. Open this room with its admin/browser link, or create a new room from an admin session.',
      );
    }
    throw new Error(data.error || `create agent invite failed: ${response.status}`);
  }
  return {
    agentKey: data.agentKey,
    agentLabel: data.agentLabel,
    agentType: data.agentType,
    agentUrl: data.agentUrl,
    agentWsUrl: data.agentWsUrl,
    agentEnv: data.agentEnv,
  };
}

export async function sendSttChunk(
  access: HubRoomAccess,
  payload: HubSttChunkInput,
): Promise<HubSttChunkResponse> {
  const response = await fetch(`/api/rooms/${encodeURIComponent(access.roomId)}/stt/chunks`, {
    method: 'POST',
    headers: jsonHeaders(access.key),
    body: JSON.stringify(payload),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.ok === false) {
    throw new Error(data.error || `voice transcription failed: ${response.status}`);
  }
  return data as HubSttChunkResponse;
}

export async function sendTtsChunk(
  access: HubRoomAccess,
  payload: HubTtsChunkInput,
): Promise<HubTtsChunkResponse> {
  const response = await fetch(`/api/rooms/${encodeURIComponent(access.roomId)}/tts/chunks`, {
    method: 'POST',
    headers: jsonHeaders(access.key),
    body: JSON.stringify(payload),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.ok === false) {
    throw new Error(data.error || `voice synthesis stream failed: ${response.status}`);
  }
  return data as HubTtsChunkResponse;
}

export async function sendVoiceReply(
  access: HubRoomAccess,
  payload: HubVoiceReplyInput,
): Promise<HubVoiceReplyResponse> {
  const response = await fetch(`/api/rooms/${encodeURIComponent(access.roomId)}/voice/replies`, {
    method: 'POST',
    headers: jsonHeaders(access.key),
    body: JSON.stringify(payload),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.ok === false) {
    throw new Error(data.error || `voice reply failed: ${response.status}`);
  }
  return data as HubVoiceReplyResponse;
}

export function roomWebSocketUrl(access: HubRoomAccess, location: Location) {
  const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${location.host}/ws/${encodeURIComponent(access.roomId)}?key=${encodeURIComponent(access.key)}`;
}

export function persistAccessInUrl(access: HubRoomAccess, history: History, location: Location) {
  const params = new URLSearchParams(location.search);
  if (params.get('room') === access.roomId && params.get('key') === access.key) return;
  params.set('room', access.roomId);
  params.set('key', access.key);
  history.replaceState(null, '', `${location.pathname}?${params.toString()}`);
}
