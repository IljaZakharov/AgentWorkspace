const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const {
  normalizeWorkspaceObjectInput,
  normalizeWorkspacePatch,
} = require('./workspace-framework');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const DB_PATH = process.env.LOCAL_DB_PATH || path.join(DATA_DIR, 'voice-hub-db.json');
const MAX_EVENTS_PER_ROOM = Number(process.env.MAX_EVENTS_PER_ROOM || 800);
const MAX_OBJECTS_PER_ROOM = Number(process.env.MAX_OBJECTS_PER_ROOM || 300);
const MAX_ROOMS = Number(process.env.MAX_ROOMS || 50);
const AGENT_TYPES = new Set(['mcp', 'https', 'openclaw', 'hermes', 'claude-code', 'codex', 'custom-http']);
const ROOM_LIFECYCLE_STATES = new Set(['active', 'trashed', 'deleted']);

function nowIso() {
  return new Date().toISOString();
}

function randomId(prefix) {
  return `${prefix}_${crypto.randomBytes(9).toString('base64url')}`;
}

function hashSecret(secret) {
  return crypto.createHash('sha256').update(String(secret || '')).digest('hex');
}

function randomAgentLabel() {
  const words = ['amber', 'blue', 'cedar', 'coral', 'delta', 'ember', 'green', 'iris', 'jade', 'nova', 'onyx', 'pixel', 'river', 'solar', 'violet', 'zinc'];
  const word = words[crypto.randomInt(words.length)];
  return `${word}-${crypto.randomInt(10, 99)}`;
}

function normalizeAgentType(value) {
  const type = String(value || '').trim().toLowerCase();
  return AGENT_TYPES.has(type) ? type : 'mcp';
}

function normalizeAgentLabel(value) {
  const label = String(value || '').trim().replace(/\s+/g, ' ').slice(0, 48);
  if (!label) return '';
  if (!/^[a-z0-9][a-z0-9 _.-]{1,47}$/i.test(label)) return '';
  return label;
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function parseExpectedVersion(value) {
  if (value === undefined || value === null || value === '') return null;
  const version = Number(value);
  return Number.isInteger(version) && version > 0 ? version : null;
}

function normalizeLifecycleTimestamp(value) {
  if (value === null) return null;
  if (value === undefined || value === '') return undefined;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return undefined;
    const parsed = Date.parse(trimmed);
    if (Number.isFinite(parsed)) return trimmed;
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function normalizeRoomPatch(patch = {}) {
  const next = {};
  if (Object.prototype.hasOwnProperty.call(patch, 'title')) {
    next.title = String(patch.title || 'Untitled room').slice(0, 140);
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'state')) {
    const state = String(patch.state || '').trim().toLowerCase();
    if (ROOM_LIFECYCLE_STATES.has(state)) next.state = state;
  }
  for (const key of ['trashedAt', 'deletedAt']) {
    if (Object.prototype.hasOwnProperty.call(patch, key)) {
      const timestamp = normalizeLifecycleTimestamp(patch[key]);
      if (timestamp !== undefined) next[key] = timestamp;
    }
  }
  return next;
}

function emptyState() {
  return {
    version: 1,
    users: {},
    rooms: {},
    roomKeys: {},
    participants: {},
    workspaceObjects: {},
    roomEvents: {},
  };
}

function normalizeRoomVersion(value) {
  const version = Number(value);
  return Number.isInteger(version) && version > 0 ? version : 1;
}

function isDeletedRoom(room) {
  return room?.state === 'deleted' || room?.deletedAt != null;
}

function nextEntityVersion(value) {
  return normalizeRoomVersion(value) + 1;
}

class LocalDb {
  constructor(filePath = DB_PATH) {
    this.filePath = filePath;
    this.state = emptyState();
    this.loaded = false;
  }

  load() {
    if (this.loaded) return;
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    if (fs.existsSync(this.filePath)) {
      const raw = fs.readFileSync(this.filePath, 'utf8');
      this.state = raw.trim() ? { ...emptyState(), ...JSON.parse(raw) } : emptyState();
    }
    this.migrateRooms();
    this.purgeMessageObjects();
    this.loaded = true;
    this.save();
  }

  save() {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2));
    fs.renameSync(tmp, this.filePath);
  }

  purgeMessageObjects() {
    for (const [roomId, objects] of Object.entries(this.state.workspaceObjects || {})) {
      if (!Array.isArray(objects)) {
        this.state.workspaceObjects[roomId] = [];
        continue;
      }
      this.state.workspaceObjects[roomId] = objects
        .filter((object) => object && object.type !== 'message')
        .map((object) => ({
          ...object,
          version: Number.isInteger(Number(object.version)) && Number(object.version) > 0 ? Number(object.version) : 1,
        }));
      const room = this.state.rooms[roomId];
      if (room) room.objectCount = this.state.workspaceObjects[roomId].length;
    }
  }

  migrateRooms() {
    for (const [roomId, room] of Object.entries(this.state.rooms || {})) {
      if (!room || typeof room !== 'object') {
        delete this.state.rooms[roomId];
        continue;
      }
      const now = nowIso();
      room.id = room.id || roomId;
      room.title = String(room.title || 'Untitled room').slice(0, 140);
      room.createdAt = room.createdAt || room.updatedAt || now;
      room.updatedAt = room.updatedAt || room.createdAt || now;
      room.version = normalizeRoomVersion(room.version);
      const state = String(room.state || '').trim().toLowerCase();
      room.state = ROOM_LIFECYCLE_STATES.has(state) ? state : (room.deletedAt ? 'deleted' : 'active');
      if (room.state === 'active') {
        room.trashedAt = null;
        room.deletedAt = null;
      } else if (room.state === 'trashed') {
        room.trashedAt = normalizeLifecycleTimestamp(room.trashedAt) || room.updatedAt;
        room.deletedAt = null;
      } else if (room.state === 'deleted') {
        room.trashedAt = null;
        room.deletedAt = normalizeLifecycleTimestamp(room.deletedAt) || room.updatedAt;
      }
    }
  }

  createRoom({ title = 'Untitled room', ownerAddress = null } = {}) {
    this.load();
    const activeRoomCount = Object.values(this.state.rooms).filter((room) => !isDeletedRoom(room)).length;
    if (activeRoomCount >= MAX_ROOMS) {
      throw new Error(`room limit reached (${MAX_ROOMS})`);
    }
    const roomId = randomId('room');
    const adminKey = crypto.randomBytes(18).toString('base64url');
    const agentKey = crypto.randomBytes(18).toString('base64url');
    const now = nowIso();

    if (ownerAddress) this.ensureUser(ownerAddress);
    this.state.rooms[roomId] = {
      id: roomId,
      title: String(title || 'Untitled room').slice(0, 140),
      ownerAddress: ownerAddress || null,
      createdAt: now,
      updatedAt: now,
      version: 1,
      state: 'active',
      trashedAt: null,
      deletedAt: null,
      objectCount: 0,
      eventCount: 0,
      nextEventSeq: 1,
    };
    this.state.roomKeys[`${roomId}:admin`] = {
      id: `${roomId}:admin`,
      roomId,
      kind: 'admin',
      keyHash: hashSecret(adminKey),
      createdAt: now,
      revokedAt: null,
    };
    this.state.roomKeys[`${roomId}:agent`] = {
      id: `${roomId}:agent`,
      roomId,
      kind: 'agent',
      label: randomAgentLabel(),
      agentType: 'mcp',
      keyHash: hashSecret(agentKey),
      createdAt: now,
      revokedAt: null,
    };
    this.state.workspaceObjects[roomId] = [];
    this.state.roomEvents[roomId] = [];
    this.save();
    return { room: clone(this.state.rooms[roomId]), adminKey, browserKey: adminKey, agentKey };
  }

  createRoomKey(roomId, kind = 'agent', options = {}) {
    this.load();
    if (!this.state.rooms[roomId]) return null;
    const key = crypto.randomBytes(18).toString('base64url');
    const now = nowIso();
    const keyId = `${roomId}:${kind}:${randomId('key')}`;
    const label = kind === 'agent' ? (normalizeAgentLabel(options.label) || randomAgentLabel()) : null;
    if (kind === 'agent') {
      const wanted = label.toLowerCase();
      const conflict = Object.values(this.state.roomKeys).some((record) => (
        record
        && record.roomId === roomId
        && record.kind === 'agent'
        && !record.revokedAt
        && String(record.label || '').trim().toLowerCase() === wanted
      ));
      if (conflict) throw new Error(`agent name already invited: ${label}`);
    }
    this.state.roomKeys[keyId] = {
      id: keyId,
      roomId,
      kind,
      label,
      agentType: kind === 'agent' ? normalizeAgentType(options.agentType) : null,
      keyHash: hashSecret(key),
      createdAt: now,
      revokedAt: null,
    };
    this.save();
    return key;
  }

  listRoomKeys(roomId, kind = null) {
    this.load();
    return Object.entries(this.state.roomKeys)
      .filter(([, record]) => record.roomId === roomId && (!kind || record.kind === kind))
      .map(([id, record]) => ({
        id: record.id || id,
        roomId: record.roomId,
        kind: record.kind,
        label: record.label || null,
        agentType: record.agentType || (record.kind === 'agent' ? 'mcp' : null),
        createdAt: record.createdAt,
        revokedAt: record.revokedAt || null,
      }))
      .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  }

  revokeRoomKey(roomId, keyId, kind = null) {
    this.load();
    const record = this.state.roomKeys[keyId];
    if (!record || record.roomId !== roomId || (kind && record.kind !== kind)) return null;
    if (!record.revokedAt) record.revokedAt = nowIso();
    record.id = record.id || keyId;
    this.save();
    return clone({
      id: record.id,
      roomId: record.roomId,
      kind: record.kind,
      label: record.label || null,
      agentType: record.agentType || (record.kind === 'agent' ? 'mcp' : null),
      createdAt: record.createdAt,
      revokedAt: record.revokedAt,
    });
  }

  ensureUser(address) {
    const id = String(address || '').trim();
    if (!id) return null;
    if (!this.state.users[id]) {
      this.state.users[id] = {
        id,
        walletAddress: id,
        role: 'user',
        createdAt: nowIso(),
      };
    }
    return this.state.users[id];
  }

  getRoom(roomId) {
    this.load();
    const room = this.state.rooms[roomId];
    return room ? clone(room) : null;
  }

  listRooms(limit = 40, options = {}) {
    this.load();
    const max = Math.max(1, Math.min(MAX_ROOMS, Number(limit) || MAX_ROOMS));
    const includeDeleted = Boolean(options.includeDeleted);
    const includeTrashed = Boolean(options.includeTrashed);
    return Object.values(this.state.rooms)
      .filter((room) => includeDeleted || !isDeletedRoom(room))
      .filter((room) => includeTrashed || room.state !== 'trashed')
      .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))
      .slice(0, max)
      .map(clone);
  }

  deleteRoom(roomId, actor = {}, options = {}) {
    this.load();
    const room = this.state.rooms[roomId];
    if (!room) return null;
    if (options.permanent) return this.deleteRoomPermanently(roomId);
    if (room.state === 'deleted' && room.deletedAt) return clone(room);
    const now = nowIso();
    room.state = 'deleted';
    room.trashedAt = null;
    room.deletedAt = now;
    room.version = nextEntityVersion(room.version);
    this.touchRoom(roomId);
    this.addEvent(roomId, 'room_deleted', { room: clone(room) }, actor, { save: false });
    this.save();
    return clone(room);
  }

  deleteRoomPermanently(roomId) {
    if (!this.state.rooms[roomId]) return null;
    delete this.state.rooms[roomId];
    delete this.state.workspaceObjects[roomId];
    delete this.state.roomEvents[roomId];
    for (const key of Object.keys(this.state.roomKeys)) {
      if (this.state.roomKeys[key]?.roomId === roomId) delete this.state.roomKeys[key];
    }
    for (const key of Object.keys(this.state.participants)) {
      if (this.state.participants[key]?.roomId === roomId) delete this.state.participants[key];
    }
    this.save();
    return { id: roomId };
  }

  updateRoom(roomId, patch = {}) {
    this.load();
    const room = this.state.rooms[roomId];
    if (!room) return null;
    const normalized = normalizeRoomPatch(patch);
    if (!Object.keys(normalized).length) return clone(room);
    Object.assign(room, normalized);
    room.version = nextEntityVersion(room.version);
    this.touchRoom(roomId);
    this.save();
    return clone(room);
  }

  verifyRoomKeyRecord(roomId, key, acceptedKinds = ['browser', 'agent']) {
    this.load();
    if (!this.state.rooms[roomId]) return null;
    const keyHash = hashSecret(key);
    for (const kind of acceptedKinds) {
      const legacyId = `${roomId}:${kind}`;
      const legacyRecord = this.state.roomKeys[legacyId];
      if (legacyRecord && !legacyRecord.revokedAt && legacyRecord.keyHash === keyHash) {
        return { ...clone(legacyRecord), id: legacyRecord.id || legacyId };
      }
      for (const [id, record] of Object.entries(this.state.roomKeys)) {
        if (record.roomId === roomId && record.kind === kind && !record.revokedAt && record.keyHash === keyHash) {
          return { ...clone(record), id: record.id || id };
        }
      }
    }
    return null;
  }

  verifyRoomKey(roomId, key, acceptedKinds = ['browser', 'agent']) {
    const record = this.verifyRoomKeyRecord(roomId, key, acceptedKinds);
    return record?.kind || null;
  }

  touchParticipant(roomId, participant) {
    this.load();
    const participantId = participant.id || `${roomId}:${participant.kind}:${participant.name || randomId('client')}`;
    const now = nowIso();
    const existing = this.state.participants[participantId] || {};
    this.state.participants[participantId] = {
      id: participantId,
      roomId,
      kind: participant.kind || 'browser',
      name: participant.name || participant.kind || 'client',
      role: participant.role || existing.role || participant.kind || 'client',
      capabilities: { ...(existing.capabilities || {}), ...(participant.capabilities || {}) },
      connected: Boolean(participant.connected),
      lastSeenAt: now,
      createdAt: existing.createdAt || now,
    };
    this.save();
    return clone(this.state.participants[participantId]);
  }

  setParticipantConnected(roomId, participantId, connected) {
    this.load();
    const participant = this.state.participants[participantId];
    if (!participant || participant.roomId !== roomId) return null;
    participant.connected = Boolean(connected);
    participant.lastSeenAt = nowIso();
    this.save();
    return clone(participant);
  }

  roomParticipants(roomId) {
    this.load();
    return Object.values(this.state.participants)
      .filter((p) => p.roomId === roomId)
      .map(clone);
  }

  disconnectAllParticipants() {
    this.load();
    const now = nowIso();
    for (const participant of Object.values(this.state.participants)) {
      participant.connected = false;
      participant.lastSeenAt = now;
    }
    this.save();
  }

  listObjects(roomId) {
    this.load();
    return clone((this.state.workspaceObjects[roomId] || []).filter((object) => object.type !== 'message'));
  }

  getObject(roomId, objectId) {
    this.load();
    const object = (this.state.workspaceObjects[roomId] || []).find((item) => item.id === objectId && item.type !== 'message');
    return object ? clone(object) : null;
  }

  createObject(roomId, input, actor = {}) {
    this.load();
    const normalized = normalizeWorkspaceObjectInput(input);
    const objects = this.state.workspaceObjects[roomId] || [];
    if (objects.length >= MAX_OBJECTS_PER_ROOM) {
      throw new Error(`room object limit reached (${MAX_OBJECTS_PER_ROOM})`);
    }
    const now = nowIso();
    const object = {
      id: input.id || randomId('obj'),
      roomId,
      type: normalized.type,
      x: normalized.x,
      y: normalized.y,
      width: normalized.width,
      height: normalized.height,
      zIndex: normalized.zIndex,
      content: normalized.content,
      metadata: normalized.metadata,
      version: 1,
      createdBy: actor.name || actor.kind || 'unknown',
      createdAt: now,
      updatedAt: now,
    };
    objects.push(object);
    this.state.workspaceObjects[roomId] = objects;
    this.touchRoom(roomId, { objectCount: objects.length });
    this.addEvent(roomId, 'table_object_create', { object: clone(object) }, actor, { save: false });
    this.save();
    return clone(object);
  }

  updateObject(roomId, objectId, patch, actor = {}, options = {}) {
    this.load();
    const normalizedPatch = normalizeWorkspacePatch(patch);
    const objects = this.state.workspaceObjects[roomId] || [];
    const object = objects.find((item) => item.id === objectId);
    if (!object) return null;
    const currentVersion = Number.isInteger(Number(object.version)) && Number(object.version) > 0
      ? Number(object.version)
      : 1;
    const expectedVersion = parseExpectedVersion(options.expectedVersion);
    if (expectedVersion !== null && expectedVersion !== currentVersion) {
      const error = new Error(`object version conflict: expected ${expectedVersion}, current ${currentVersion}`);
      error.code = 'VERSION_CONFLICT';
      error.currentVersion = currentVersion;
      throw error;
    }
    for (const [key, value] of Object.entries(normalizedPatch)) {
      object[key] = value;
    }
    object.version = currentVersion + 1;
    object.updatedAt = nowIso();
    this.touchRoom(roomId, { objectCount: objects.length });
    this.addEvent(roomId, 'table_object_update', { objectId, patch: clone(patch), object: clone(object) }, actor, { save: false });
    this.save();
    return clone(object);
  }

  deleteObject(roomId, objectId, actor = {}) {
    this.load();
    const objects = this.state.workspaceObjects[roomId] || [];
    const next = objects.filter((item) => item.id !== objectId);
    if (next.length === objects.length) return false;
    this.state.workspaceObjects[roomId] = next;
    this.touchRoom(roomId, { objectCount: next.length });
    this.addEvent(roomId, 'table_object_delete', { objectId }, actor, { save: false });
    this.save();
    return true;
  }

  trashObject(roomId, objectId, actor = {}) {
    this.load();
    const objects = this.state.workspaceObjects[roomId] || [];
    const object = objects.find((item) => item.id === objectId && item.type !== 'message');
    if (!object) return null;
    const now = nowIso();
    const currentVersion = Number.isInteger(Number(object.version)) && Number(object.version) > 0
      ? Number(object.version)
      : 1;
    object.state = 'trashed';
    object.archivedAt = null;
    object.trashedAt = object.trashedAt || now;
    object.deletedAt = null;
    object.version = currentVersion + 1;
    object.updatedAt = now;
    this.touchRoom(roomId, { objectCount: objects.length });
    this.addEvent(roomId, 'table_object_update', {
      objectId,
      patch: { state: 'trashed', archivedAt: null, trashedAt: object.trashedAt, deletedAt: null },
      object: clone(object),
    }, actor, { save: false });
    this.save();
    return clone(object);
  }

  restoreObject(roomId, objectId, actor = {}) {
    this.load();
    const objects = this.state.workspaceObjects[roomId] || [];
    const object = objects.find((item) => item.id === objectId && item.type !== 'message');
    if (!object) return null;
    const currentVersion = Number.isInteger(Number(object.version)) && Number(object.version) > 0
      ? Number(object.version)
      : 1;
    object.state = 'active';
    object.archivedAt = null;
    object.trashedAt = null;
    object.deletedAt = null;
    object.version = currentVersion + 1;
    object.updatedAt = nowIso();
    this.touchRoom(roomId, { objectCount: objects.length });
    this.addEvent(roomId, 'table_object_update', {
      objectId,
      patch: { state: 'active', archivedAt: null, trashedAt: null, deletedAt: null },
      object: clone(object),
    }, actor, { save: false });
    this.save();
    return clone(object);
  }

  emptyTrash(roomId, actor = {}) {
    this.load();
    const objects = this.state.workspaceObjects[roomId] || [];
    const deleted = objects.filter((object) => (
      object
      && object.type !== 'message'
      && (object.state === 'trashed' || object.trashedAt != null)
    ));
    if (!deleted.length) return [];
    const deletedIds = new Set(deleted.map((object) => object.id));
    this.state.workspaceObjects[roomId] = objects.filter((object) => !deletedIds.has(object.id));
    this.touchRoom(roomId, { objectCount: this.state.workspaceObjects[roomId].length });
    for (const object of deleted) {
      this.addEvent(roomId, 'table_object_delete', { objectId: object.id, object: clone(object) }, actor, { save: false });
    }
    this.save();
    return clone(deleted);
  }

  addEvent(roomId, type, payload = {}, actor = {}, options = {}) {
    this.load();
    const events = this.state.roomEvents[roomId] || [];
    const room = this.state.rooms[roomId];
    const existingMaxSeq = events.reduce((max, event) => Math.max(max, Number(event.seq || 0)), 0);
    const seq = room ? Math.max(Number(room.nextEventSeq || 1), existingMaxSeq + 1) : existingMaxSeq + 1;
    const event = {
      id: randomId('evt'),
      roomId,
      seq,
      type,
      payload,
      actor: {
        kind: actor.kind || null,
        name: actor.name || null,
      },
      createdAt: nowIso(),
    };
    events.push(event);
    while (events.length > MAX_EVENTS_PER_ROOM) events.shift();
    this.state.roomEvents[roomId] = events;
    this.touchRoom(roomId, { eventCount: events.length, nextEventSeq: seq + 1 });
    if (options.save !== false) this.save();
    return clone(event);
  }

  recentEvents(roomId, limit = 80) {
    this.load();
    const events = this.state.roomEvents[roomId] || [];
    return clone(events.slice(-Math.max(1, Math.min(200, Number(limit) || 80))));
  }

  objectHistory(roomId, objectId, limit = 50) {
    this.load();
    const max = Math.max(1, Math.min(100, Number(limit) || 50));
    const events = (this.state.roomEvents[roomId] || [])
      .filter((event) => {
        if (event.type === 'table_object_create') return event.payload?.object?.id === objectId;
        if (event.type === 'table_object_update') return event.payload?.objectId === objectId || event.payload?.object?.id === objectId;
        if (event.type === 'table_object_delete') return event.payload?.objectId === objectId;
        return false;
      })
      .slice(-max)
      .map((event) => ({
        id: event.id,
        seq: event.seq,
        type: event.type,
        actor: event.actor,
        createdAt: event.createdAt,
        objectId,
        version: event.payload?.object?.version || null,
        patch: event.payload?.patch || null,
        object: event.payload?.object || null,
      }));
    return clone(events);
  }

  changesSince(roomId, since = 0, limit = 100) {
    this.load();
    const cursor = Math.max(0, Number(since) || 0);
    const max = Math.max(1, Math.min(250, Number(limit) || 100));
    const events = (this.state.roomEvents[roomId] || [])
      .filter((event) => Number(event.seq || 0) > cursor)
      .slice(0, max);
    const room = this.state.rooms[roomId] || {};
    return {
      events: clone(events),
      cursor: events.length ? Number(events[events.length - 1].seq || cursor) : cursor,
      latestCursor: Math.max(0, Number(room.nextEventSeq || 1) - 1),
      hasMore: events.length === max,
    };
  }

  snapshot(roomId, limitEvents = 80) {
    const room = this.getRoom(roomId);
    if (!room) return null;
    return {
      room,
      objects: this.listObjects(roomId),
      events: this.recentEvents(roomId, limitEvents),
      participants: this.roomParticipants(roomId),
      cursor: Math.max(0, Number(room.nextEventSeq || 1) - 1),
    };
  }

  touchRoom(roomId, patch = {}) {
    const room = this.state.rooms[roomId];
    if (!room) return;
    Object.assign(room, patch, { updatedAt: nowIso() });
  }
}

module.exports = {
  LocalDb,
  DB_PATH,
  MAX_EVENTS_PER_ROOM,
  MAX_OBJECTS_PER_ROOM,
  MAX_ROOMS,
  normalizeRoomPatch,
  normalizeAgentLabel,
  normalizeAgentType,
  randomId,
};
