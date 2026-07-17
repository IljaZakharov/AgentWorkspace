import {
  isTextSelectionAnchorType,
  isVoiceActivityType,
  isSttStreamEventType,
  isTtsStreamEventType,
  normalizeRoomLifecycleState,
  normalizeVoiceMode,
  normalizeWorkspaceCardViewMode,
  normalizeWorkspaceObjectLifecycleState,
} from '@/types/domain';
import type {
  Card,
  CardCitation,
  CardReference,
  CardState,
  CardType,
  DocumentCitation,
  FileBackedCardMetadata,
  Message,
  Point,
  Room,
  SttStreamEvent,
  TtsMetadata,
  TtsStreamEvent,
  VoiceActivity,
  VoiceReplyMetadata,
  VoiceStreamEvent,
} from '@/types/domain';
import type { HubCreateObjectInput, HubRoom, HubRoomEvent, HubWorkspaceObject } from '@/types/hub';

function text(value: unknown, fallback = '') {
  return typeof value === 'string' && value.trim() ? value : fallback;
}

function number(value: unknown, fallback: number) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function optionalNumber(value: unknown) {
  if (value === null || value === undefined || value === '') return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function optionalTimestamp(value: unknown) {
  if (value === null) return null;
  if (value === undefined || value === '') return undefined;
  const numeric = optionalNumber(value);
  if (numeric !== undefined) return numeric;
  if (typeof value !== 'string') return undefined;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function optionalBoolean(...values: unknown[]) {
  const value = values.find((item) => typeof item === 'boolean');
  return typeof value === 'boolean' ? value : undefined;
}

function optionalText(value: unknown) {
  return typeof value === 'string' && value.trim() ? value : undefined;
}

function firstOptionalText(...values: unknown[]) {
  return values.map(optionalText).find(Boolean);
}

function firstOptionalNumber(...values: unknown[]) {
  return values.map(optionalNumber).find((value) => value !== undefined);
}

function hasOwn(value: object, key: string) {
  return Object.prototype.hasOwnProperty.call(value, key);
}

function lifecycleTimestampForActiveObject(object: HubWorkspaceObject, key: 'archivedAt' | 'trashedAt') {
  return hasOwn(object, key) && object[key] === null ? null : undefined;
}

const KNOWN_TTS_METADATA_KEYS = new Set([
  'engine',
  'synthesis',
  'language',
  'voice',
  'voiceURI',
  'voice_uri',
  'voiceName',
  'voice_name',
  'localService',
  'local_service',
  'chunkIndex',
  'chunk_index',
  'chunkCount',
  'chunk_count',
  'chars',
]);

const KNOWN_VOICE_REPLY_METADATA_KEYS = new Set([
  'mode',
  'engine',
  'synthesis',
  'language',
  'voice',
  'voiceURI',
  'voice_uri',
  'voiceName',
  'voice_name',
  'localService',
  'local_service',
]);

const KNOWN_STT_METADATA_KEYS = new Set(['provider', 'model', 'language', 'duration']);

function content(object: HubWorkspaceObject) {
  return object.content || {};
}

function lifecycleState(
  object: HubWorkspaceObject,
): Extract<CardState, 'archived' | 'trashed'> | undefined {
  const state = normalizeWorkspaceObjectLifecycleState(object.state);
  if (state === 'active' || state === 'deleted') return undefined;
  if (state === 'trashed' || object.trashedAt != null) return 'trashed';
  if (state === 'archived' || object.archivedAt != null) return 'archived';
  return undefined;
}

function isDeleted(object: HubWorkspaceObject) {
  return (
    normalizeWorkspaceObjectLifecycleState(object.state) === 'deleted' || object.deletedAt != null
  );
}

function fileMetadata(
  body: ReturnType<typeof content>,
  fallbackFilename = '',
): FileBackedCardMetadata {
  const contentUrl = text(
    body.contentUrl ||
      body.content_url ||
      body.readUrl ||
      body.read_url ||
      body.downloadUrl ||
      body.download_url ||
      body.pixelUrl ||
      body.pixel_url ||
      body.url,
  );
  return {
    filename: text(body.filename || body.name || body.fileName || body.file_name, fallbackFilename),
    contentType: text(body.contentType || body.content_type),
    sizeBytes: number(body.sizeBytes || body.size_bytes || body.size, 0),
    contentUrl,
    storage: text(body.storage),
  };
}

function cardRefFromObject(object: HubWorkspaceObject): CardReference {
  const value = text(object.cardRef || object.reference);
  return value.startsWith('#') ? (value as CardReference) : cardReference(object.id);
}

function optionalCardReference(value: unknown): CardReference | undefined {
  const reference = text(value);
  return reference.startsWith('#') ? (reference as CardReference) : undefined;
}

function citationHeadingPath(anchor: Record<string, unknown>) {
  const value = Array.isArray(anchor.headingPath) ? anchor.headingPath : anchor.heading_path;
  return Array.isArray(value) ? value.map((item) => text(item)).filter(Boolean) : undefined;
}

function documentCitation(value: unknown): DocumentCitation | null {
  if (!value || typeof value !== 'object') return null;
  const citation = value as Record<string, unknown>;
  const anchor = citation.anchor;
  if (citation.kind !== 'document_citation' || typeof anchor !== 'object' || anchor === null)
    return null;
  const anchorRecord = anchor as Record<string, unknown>;
  const anchorType = text(anchorRecord.type);
  if (!isTextSelectionAnchorType(anchorType)) return null;
  const objectId = text(citation.objectId || citation.object_id);
  const excerpt = text(citation.excerpt);
  if (!objectId || !excerpt) return null;
  return {
    kind: 'document_citation',
    objectId,
    cardRef: optionalCardReference(citation.cardRef || citation.card_ref),
    title: text(citation.title) || undefined,
    filename: text(citation.filename) || undefined,
    contentType: text(citation.contentType || citation.content_type) || undefined,
    excerpt,
    anchor: {
      type: anchorType,
      start: optionalNumber(anchorRecord.start),
      end: optionalNumber(anchorRecord.end),
      startLine: optionalNumber(anchorRecord.startLine || anchorRecord.start_line),
      endLine: optionalNumber(anchorRecord.endLine || anchorRecord.end_line),
      page: optionalNumber(anchorRecord.page),
      blockId: text(anchorRecord.blockId || anchorRecord.block_id) || undefined,
      headingPath: citationHeadingPath(anchorRecord),
    },
  };
}

function cardCitations(value: unknown): CardCitation[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap<CardCitation>((item) => {
    const structured = documentCitation(item);
    if (structured) return [structured];
    if (!item || typeof item !== 'object') return [];
    const citation = item as Record<string, unknown>;
    const page = optionalNumber(citation.page);
    const byAgent = text(citation.byAgent);
    if (!page || !byAgent) return [];
    return [{ page, byAgent, quote: text(citation.quote) || undefined }];
  });
}

function ttsMetadataFromEvent(event: HubRoomEvent): TtsMetadata | undefined {
  const payload = event.payload || {};
  const payloadTts =
    payload.tts && typeof payload.tts === 'object' ? (payload.tts as Record<string, unknown>) : {};
  const eventTts =
    event.tts && typeof event.tts === 'object' ? (event.tts as Record<string, unknown>) : {};
  const providerMetadata = Object.fromEntries(
    [...Object.entries(payloadTts), ...Object.entries(eventTts)].filter(
      ([key]) => !KNOWN_TTS_METADATA_KEYS.has(key),
    ),
  );
  const localService = optionalBoolean(
    event.localService,
    event.local_service,
    payload.localService,
    payload.local_service,
    eventTts.localService,
    eventTts.local_service,
    payloadTts.localService,
    payloadTts.local_service,
  );
  const voiceURI = firstOptionalText(
    event.voiceURI,
    event.voice_uri,
    payload.voiceURI,
    payload.voice_uri,
    eventTts.voiceURI,
    eventTts.voice_uri,
    payloadTts.voiceURI,
    payloadTts.voice_uri,
  );
  const voiceName = firstOptionalText(
    event.voiceName,
    event.voice_name,
    payload.voiceName,
    payload.voice_name,
    eventTts.voiceName,
    eventTts.voice_name,
    payloadTts.voiceName,
    payloadTts.voice_name,
  );
  const chunkIndex = firstOptionalNumber(
    event.chunkIndex,
    event.chunk_index,
    payload.chunkIndex,
    payload.chunk_index,
    eventTts.chunkIndex,
    eventTts.chunk_index,
    payloadTts.chunkIndex,
    payloadTts.chunk_index,
  );
  const chunkCount = firstOptionalNumber(
    event.chunkCount,
    event.chunk_count,
    payload.chunkCount,
    payload.chunk_count,
    eventTts.chunkCount,
    eventTts.chunk_count,
    payloadTts.chunkCount,
    payloadTts.chunk_count,
  );
  const tts: TtsMetadata = {
    ...providerMetadata,
    ...(optionalText(payloadTts.engine) ? { engine: optionalText(payloadTts.engine) } : {}),
    ...(optionalText(eventTts.engine) ? { engine: optionalText(eventTts.engine) } : {}),
    ...(optionalText(payload.engine) ? { engine: optionalText(payload.engine) } : {}),
    ...(optionalText(event.engine) ? { engine: optionalText(event.engine) } : {}),
    ...(optionalText(payloadTts.synthesis)
      ? { synthesis: optionalText(payloadTts.synthesis) }
      : {}),
    ...(optionalText(eventTts.synthesis) ? { synthesis: optionalText(eventTts.synthesis) } : {}),
    ...(optionalText(payload.synthesis) ? { synthesis: optionalText(payload.synthesis) } : {}),
    ...(optionalText(event.synthesis) ? { synthesis: optionalText(event.synthesis) } : {}),
    ...(optionalText(payloadTts.language) ? { language: optionalText(payloadTts.language) } : {}),
    ...(optionalText(eventTts.language) ? { language: optionalText(eventTts.language) } : {}),
    ...(optionalText(payload.language) ? { language: optionalText(payload.language) } : {}),
    ...(optionalText(event.language) ? { language: optionalText(event.language) } : {}),
    ...(optionalText(payloadTts.voice) ? { voice: optionalText(payloadTts.voice) } : {}),
    ...(optionalText(eventTts.voice) ? { voice: optionalText(eventTts.voice) } : {}),
    ...(optionalText(payload.voice) ? { voice: optionalText(payload.voice) } : {}),
    ...(optionalText(event.voice) ? { voice: optionalText(event.voice) } : {}),
    ...(voiceURI ? { voiceURI } : {}),
    ...(voiceName ? { voiceName } : {}),
    ...(localService !== undefined ? { localService } : {}),
    ...(chunkIndex !== undefined ? { chunkIndex } : {}),
    ...(chunkCount !== undefined ? { chunkCount } : {}),
    ...(optionalNumber(payloadTts.chars) !== undefined
      ? { chars: optionalNumber(payloadTts.chars) }
      : {}),
    ...(optionalNumber(eventTts.chars) !== undefined
      ? { chars: optionalNumber(eventTts.chars) }
      : {}),
    ...(optionalNumber(payload.chars) !== undefined
      ? { chars: optionalNumber(payload.chars) }
      : {}),
    ...(optionalNumber(event.chars) !== undefined ? { chars: optionalNumber(event.chars) } : {}),
  };
  return Object.keys(tts).length ? tts : undefined;
}

function sttMetadataFromEvent(event: HubRoomEvent): SttStreamEvent['stt'] | undefined {
  const payload = event.payload || {};
  const payloadStt =
    payload.stt && typeof payload.stt === 'object' ? (payload.stt as Record<string, unknown>) : {};
  const eventStt =
    event.stt && typeof event.stt === 'object' ? (event.stt as Record<string, unknown>) : {};
  const providerMetadata = Object.fromEntries(
    [...Object.entries(payloadStt), ...Object.entries(eventStt)].filter(
      ([key]) => !KNOWN_STT_METADATA_KEYS.has(key),
    ),
  );
  const duration = firstOptionalNumber(eventStt.duration, payloadStt.duration);
  const stt: SttStreamEvent['stt'] = {
    ...providerMetadata,
    ...(optionalText(payloadStt.provider) ? { provider: optionalText(payloadStt.provider) } : {}),
    ...(optionalText(eventStt.provider) ? { provider: optionalText(eventStt.provider) } : {}),
    ...(optionalText(payloadStt.model) ? { model: optionalText(payloadStt.model) } : {}),
    ...(optionalText(eventStt.model) ? { model: optionalText(eventStt.model) } : {}),
    ...(optionalText(payloadStt.language) ? { language: optionalText(payloadStt.language) } : {}),
    ...(optionalText(eventStt.language) ? { language: optionalText(eventStt.language) } : {}),
    ...(duration !== undefined ? { duration } : {}),
  };
  return Object.keys(stt).length ? stt : undefined;
}

function voiceReplyMetadataFromEvent(event: HubRoomEvent): VoiceReplyMetadata | undefined {
  const payload = event.payload || {};
  const rawVoice =
    payload.voice && typeof payload.voice === 'object'
      ? (payload.voice as Record<string, unknown>)
      : event.voice && typeof event.voice === 'object'
        ? (event.voice as Record<string, unknown>)
        : null;
  if (!rawVoice) return undefined;
  const mode = optionalText(rawVoice.mode);
  if (!mode) return undefined;
  const localService = optionalBoolean(rawVoice.localService, rawVoice.local_service);
  const voiceURI = firstOptionalText(rawVoice.voiceURI, rawVoice.voice_uri);
  const voiceName = firstOptionalText(rawVoice.voiceName, rawVoice.voice_name);
  const providerMetadata = Object.fromEntries(
    Object.entries(rawVoice).filter(([key]) => !KNOWN_VOICE_REPLY_METADATA_KEYS.has(key)),
  );
  return {
    ...providerMetadata,
    mode,
    ...(optionalText(rawVoice.engine) ? { engine: optionalText(rawVoice.engine) } : {}),
    ...(optionalText(rawVoice.synthesis) ? { synthesis: optionalText(rawVoice.synthesis) } : {}),
    ...(optionalText(rawVoice.language) ? { language: optionalText(rawVoice.language) } : {}),
    ...(optionalText(rawVoice.voice) ? { voice: optionalText(rawVoice.voice) } : {}),
    ...(voiceURI ? { voiceURI } : {}),
    ...(voiceName ? { voiceName } : {}),
    ...(localService !== undefined ? { localService } : {}),
  };
}

function sttFinalFromEvent(event: HubRoomEvent) {
  const payload = event.payload || {};
  return optionalBoolean(
    event.final,
    event.done,
    event.isFinal,
    payload.final,
    payload.done,
    payload.isFinal,
  ) ?? (event.type === 'stt_done' ? true : undefined);
}

function ttsFinalFromEvent(event: HubRoomEvent) {
  const payload = event.payload || {};
  return optionalBoolean(event.final, event.done, payload.final, payload.done) ??
    (event.type === 'tts_done' ? true : undefined);
}

export function hubObjectToCard(object: HubWorkspaceObject): Card | null {
  if (isDeleted(object)) return null;
  const body = content(object);
  const lifecycle = normalizeWorkspaceObjectLifecycleState(object.state);
  const archivedAt =
    lifecycle === 'active'
      ? lifecycleTimestampForActiveObject(object, 'archivedAt')
      : optionalTimestamp(object.archivedAt);
  const trashedAt =
    lifecycle === 'active'
      ? lifecycleTimestampForActiveObject(object, 'trashedAt')
      : optionalTimestamp(object.trashedAt);
  const base = {
    id: object.id,
    cardRef: cardRefFromObject(object),
    referenceLabel: text(object.referenceLabel) || undefined,
    title: text(body.title || object.title),
    position: { x: number(object.x, 80), y: number(object.y, 80) },
    size: { w: number(object.width, 220), h: number(object.height, 130) },
    state: lifecycleState(object),
    viewMode: normalizeWorkspaceCardViewMode(object.metadata?.viewerMode),
    createdBy: text(object.createdBy) || undefined,
    metadata: object.metadata,
    createdAt: optionalTimestamp(object.createdAt),
    updatedAt: optionalTimestamp(object.updatedAt),
    archivedAt,
    trashedAt,
    deletedAt: hasOwn(object, 'deletedAt') && object.deletedAt === null ? null : undefined,
  };

  if (object.type === 'plain_note') {
    return { ...base, type: 'note', content: text(body.text, object.summary || '') };
  }
  if (object.type === 'markdown_note') {
    return {
      ...base,
      type: 'markdown',
      markdown: text(body.markdown || body.text, object.summary || '## Note'),
    };
  }
  if (object.type === 'todo') {
    const items = Array.isArray(body.items) ? body.items : [];
    return {
      ...base,
      type: 'todo',
      items: items.map((item) => {
        const value = item && typeof item === 'object' ? (item as Record<string, unknown>) : {};
        return { text: text(value.text, 'Task'), done: Boolean(value.done) };
      }),
    };
  }
  if (object.type === 'link') {
    return {
      ...base,
      type: 'link',
      url: text(body.url, 'https://example.com'),
      title: text(body.title, object.summary || 'Link'),
      description: text(body.description),
      image: text(body.image),
      favicon: text(body.favicon),
      domain: text(body.domain || body.siteName),
      siteName: text(body.siteName || body.site_name),
      resolvedBy: text(body.resolvedBy || body.resolved_by),
    };
  }
  if (object.type === 'image') {
    const metadata = fileMetadata(body);
    return {
      ...base,
      type: 'image',
      src: text(metadata.contentUrl || body.pixelUrl || body.pixel_url),
      alt: text(body.alt || metadata.filename, object.summary || 'Image'),
      ...metadata,
    };
  }
  if (object.type === 'voice_clip' || object.type === 'audio') {
    const metadata = fileMetadata(body);
    return {
      ...base,
      type: 'voice-clip',
      durationMs: number(body.durationMs || body.duration_ms, 0),
      transcript: text(body.transcript || body.text, object.summary || 'Voice clip'),
      src: text(metadata.contentUrl),
      ...metadata,
    };
  }
  if (object.type === 'pdf') {
    const metadata = fileMetadata(body, object.summary || 'Document.pdf');
    return {
      ...base,
      type: 'pdf',
      pages: number(body.pages, 1),
      citations: cardCitations(body.citations),
      ...metadata,
      filename: metadata.filename || 'Document.pdf',
      sizeBytes: metadata.sizeBytes || 0,
    };
  }
  if (object.type === 'file') {
    // Generic uploaded file: upload-only for now (no dedicated UI render yet).
    // Preserve safe metadata only; never copy storage credentials/keys.
    const metadata = fileMetadata(body, object.summary || 'File');
    return {
      ...base,
      type: 'file',
      ...metadata,
      filename: metadata.filename || 'File',
      contentType: metadata.contentType || 'application/octet-stream',
      sizeBytes: metadata.sizeBytes || 0,
    };
  }
  if (object.type === 'widget' || object.type === 'canvas') {
    return {
      ...base,
      type: 'widget',
      widgetName: text(
        body.widgetName || body.title || body.name,
        object.summary || 'Agent widget',
      ),
      version: number(object.version, 1),
      builtBy: text(body.builtBy || body.built_by, 'agent'),
    };
  }
  return null;
}

export function hubRoomToRoom(room: HubRoom): Room {
  return {
    id: room.id,
    title: text(room.title) || undefined,
    version: optionalNumber(room.version),
    state: normalizeRoomLifecycleState(room.state),
    createdAt: optionalTimestamp(room.createdAt),
    updatedAt: optionalTimestamp(room.updatedAt),
    trashedAt: optionalTimestamp(room.trashedAt),
    deletedAt: optionalTimestamp(room.deletedAt),
  };
}

// U28 Slice 2: human-readable titles and stable, non-sensitive short references.
// Titles are derived from existing object/content data with calm fallbacks;
// references are derived deterministically from the stable machine object id so
// agents and future code can map a displayed `#1234` back to the real id without
// ever exposing the full object id, room key, or auth key.

const CARD_TITLE_FALLBACKS: Record<CardType, string> = {
  note: 'Note',
  markdown: 'Markdown note',
  todo: 'Todo list',
  link: 'Link',
  image: 'Image',
  'voice-clip': 'Voice clip',
  pdf: 'Document',
  file: 'File',
  widget: 'Widget',
};

function firstMeaningfulLine(value: string, stripMarkdown = false) {
  return (
    value
      .split(/\r?\n/)
      .map((line) => (stripMarkdown ? line.replace(/^\s*#+\s*|^\s*[-*]\s+/, '') : line).trim())
      .find(Boolean) || ''
  );
}

export function cardTitle(card: Card): string {
  const fallback = CARD_TITLE_FALLBACKS[card.type] || 'Card';
  const clip = (value: string) => value.trim().slice(0, 80);
  if (card.title) return clip(card.title) || fallback;
  if (card.type === 'note') return clip(firstMeaningfulLine(card.content)) || fallback;
  if (card.type === 'markdown') return clip(firstMeaningfulLine(card.markdown, true)) || fallback;
  if (card.type === 'todo') {
    const first = card.items.find((item) => item.text.trim());
    return first ? clip(first.text) : fallback;
  }
  if (card.type === 'link')
    return clip(card.title || card.siteName || card.domain || card.url || '') || fallback;
  if (card.type === 'image') return clip(card.filename || card.alt || '') || fallback;
  if (card.type === 'voice-clip') return clip(card.filename || card.transcript || '') || fallback;
  if (card.type === 'pdf') return clip(card.filename) || fallback;
  if (card.type === 'file') return clip(card.filename || '') || fallback;
  return clip(card.widgetName) || fallback;
}

// U28 Slice (link edit UX): validate/normalize a user-entered link URL so cards
// can move off the seeded `example.com` placeholder. Returns a canonical http(s)
// URL string, or null when the input is empty, unparseable, or uses an unsafe
// scheme (javascript:, data:, mailto:, …). A bare host like `example.com` is
// upgraded to `https://example.com`; an explicit non-http(s) scheme is rejected
// rather than silently rewritten, so it never persists.
export function normalizeLinkUrl(input: string): string | null {
  const trimmed = (input || '').trim();
  if (!trimmed) return null;
  const hasHttpScheme = /^https?:\/\//i.test(trimmed);
  // Any other explicit scheme (`scheme:`) is treated as opaque and rejected.
  const hasOpaqueScheme = !hasHttpScheme && /^[a-z][a-z0-9+.-]*:/i.test(trimmed);
  const candidate = hasHttpScheme || hasOpaqueScheme ? trimmed : `https://${trimmed}`;
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  if (!parsed.hostname) return null;
  return parsed.toString();
}

// FNV-1a hash folded into a stable 4-digit code. Deterministic for a given id,
// short enough to read aloud/type, and never reveals the underlying id.
export function shortReferenceId(id: string): string {
  let hash = 2166136261;
  for (let index = 0; index < id.length; index += 1) {
    hash ^= id.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return ((hash >>> 0) % 10000).toString().padStart(4, '0');
}

export function cardReference(id: string): CardReference {
  return `#${shortReferenceId(id)}`;
}

// The human/agent-facing reference string: short id + title, machine-resolvable
// via resolveCardReference. The full object id stays out of the string.
export function cardReferenceLabel(card: Card): string {
  return `${card.cardRef || cardReference(card.id)} ${cardTitle(card)}`.trim();
}

// Map a displayed reference (e.g. `#1234`, `#card-1234`, or a full label) back to
// the real object id by re-deriving the short code from the known cards.
export function resolveCardReference(
  reference: string,
  cards: Array<{ id: string }>,
): string | null {
  const match = reference.match(/#?(?:card-)?(\d{4})\b/);
  if (!match) return null;
  const short = match[1];
  const found = cards.find((card) => shortReferenceId(card.id) === short);
  return found ? found.id : null;
}

export function hubEventsToMessages(events: HubRoomEvent[]): Message[] {
  return events
    .map((event): Message | null => {
      const payload = event.payload || {};
      if (event.type === 'agent_status') {
        const bridgeStatus = text(
          payload.bridgeStatus || event.bridgeStatus || payload.status || event.status,
          'status',
        ).toLowerCase();
        const name = text(
          payload.participantName || event.actorName || event.actor?.name,
          'Agent bridge',
        );
        const queueLength = Number(payload.queueLength || event.queueLength);
        const details = [
          `${name} ${bridgeStatus}`,
          payload.busy || event.busy ? 'busy' : '',
          Number.isFinite(queueLength) && queueLength > 0 ? `queue ${queueLength}` : '',
          payload.error || event.error
            ? `error: ${String(payload.error || event.error).slice(0, 120)}`
            : '',
        ].filter(Boolean);
        return {
          id: event.id || `${event.type}-${event.seq || event.ts || Math.random()}`,
          authorId: 'system',
          text: details.join(' · '),
          ts:
            Number(
              event.ts ||
                Date.parse(String(event.createdAt || (payload.createdAt as string) || '')),
            ) || Date.now(),
          tags: ['system', 'agent-status'],
        };
      }
      if (!['text', 'response'].includes(event.type)) return null;
      const eventText = text(event.text || payload.text);
      if (!eventText) return null;
      const voice = event.type === 'response' ? voiceReplyMetadataFromEvent(event) : undefined;
      const source =
        event.source ||
        (typeof payload.source === 'string' ? payload.source : undefined) ||
        (voice?.mode === 'browser_tts' ? 'room_voice' : undefined);
      return {
        id: event.id || `${event.type}-${event.seq || event.ts || Math.random()}`,
        authorId: text(
          event.actorName || payload.actorName || event.actor?.name,
          event.type === 'response' ? 'agent' : 'me',
        ),
        text: eventText,
        ts:
          Number(event.ts || Date.parse(String((payload.createdAt as string) || ''))) || Date.now(),
        ...(source ? { source } : {}),
        ...(voice ? { voice } : {}),
      };
    })
    .filter((message): message is Message => Boolean(message));
}

export function hubEventToVoiceStreamEvent(event: HubRoomEvent): VoiceStreamEvent | null {
  const payload = event.payload || {};
  if (isSttStreamEventType(event.type)) {
    const turnId = text(event.turnId || event.turn_id || payload.turnId || payload.turn_id);
    if (!turnId) return null;
    if (isVoiceActivityType(event.type)) {
      const next: SttStreamEvent = {
        type: event.type,
        turnId,
        actorName: text(event.actorName || payload.actorName || event.actor?.name, 'Voice User'),
        mode:
          normalizeVoiceMode(event.mode) ||
          normalizeVoiceMode(event.voiceMode) ||
          normalizeVoiceMode(payload.mode) ||
          normalizeVoiceMode(payload.voiceMode, 'dictation'),
        reason: text(event.reason || payload.reason) || undefined,
        final: sttFinalFromEvent(event),
        source: event.source || (typeof payload.source === 'string' ? payload.source : undefined),
        stt: sttMetadataFromEvent(event),
      };
      return next;
    }
    const next: SttStreamEvent = {
      type: event.type,
      turnId,
      actorName: text(event.actorName || payload.actorName || event.actor?.name) || undefined,
      mode:
        normalizeVoiceMode(event.mode) ||
        normalizeVoiceMode(event.voiceMode) ||
        normalizeVoiceMode(payload.mode) ||
        normalizeVoiceMode(payload.voiceMode),
      text:
        text(
          event.text ||
            event.partialText ||
            event.partial ||
            event.finalText ||
            event.transcript ||
            payload.text ||
            payload.partialText ||
            payload.partial ||
            payload.finalText ||
            payload.transcript,
        ) || undefined,
      final: sttFinalFromEvent(event),
      source: event.source || (typeof payload.source === 'string' ? payload.source : undefined),
      stt: sttMetadataFromEvent(event),
    };
    return next;
  }

  if (isTtsStreamEventType(event.type)) {
    const turnId = text(event.turnId || event.turn_id || payload.turnId || payload.turn_id);
    if (!turnId) return null;
    const next: TtsStreamEvent = {
      type: event.type,
      turnId,
      actorName: text(event.actorName || payload.actorName || event.actor?.name) || undefined,
      text:
        text(
          event.text ||
            event.delta ||
            event.chunk ||
            payload.text ||
            payload.delta ||
            payload.chunk,
        ) || undefined,
      final: ttsFinalFromEvent(event),
      source: event.source || (typeof payload.source === 'string' ? payload.source : undefined),
      tts: ttsMetadataFromEvent(event),
    };
    return next;
  }

  return null;
}

export function hubEventToVoiceActivity(
  event: HubRoomEvent,
  now = Date.now(),
): VoiceActivity | null {
  if (!isVoiceActivityType(event.type)) return null;
  const payload = event.payload || {};
  const turnId = text(event.turnId || event.turn_id || payload.turnId || payload.turn_id);
  if (!turnId) return null;
  return {
    type: event.type,
    turnId,
    actorName: text(event.actorName || payload.actorName || event.actor?.name, 'Voice User'),
    mode:
      normalizeVoiceMode(event.mode) ||
      normalizeVoiceMode(event.voiceMode) ||
      normalizeVoiceMode(payload.mode) ||
      normalizeVoiceMode(payload.voiceMode, 'dictation'),
    reason: text(event.reason || payload.reason) || undefined,
    ts: now,
  };
}

export function applyRealtimeEvent(messages: Message[], event: HubRoomEvent): Message[] {
  if (event.type === 'stt_partial') {
    const payload = event.payload || {};
    const turnId = text(
      event.turnId || event.turn_id || payload.turnId || payload.turn_id,
      `stt-${Date.now()}`,
    );
    const eventText = text(
      event.text ||
        event.partialText ||
        event.partial ||
        payload.text ||
        payload.partialText ||
        payload.partial,
    );
    if (!eventText) return messages;
    const next = {
      id: turnId,
      authorId: text(event.actorName || payload.actorName || event.actor?.name, 'me'),
      text: `${eventText}...`,
      ts: Date.now(),
    };
    const exists = messages.some((message) => message.id === turnId);
    return exists
      ? messages.map((message) => (message.id === turnId ? next : message))
      : [...messages, next];
  }

  if (event.type === 'response_start') {
    const turnId = text(event.turnId || event.turn_id, `turn-${Date.now()}`);
    if (messages.some((message) => message.id === turnId)) return messages;
    return [
      ...messages,
      {
        id: turnId,
        authorId: text(event.actorName || event.actor?.name, 'agent'),
        text: '',
        ts: Date.now(),
      },
    ];
  }

  if (event.type === 'response_delta') {
    const turnId = text(event.turnId || event.turn_id);
    const delta = text(event.delta || event.text);
    if (!turnId || !delta) return messages;
    return messages.map((message) =>
      message.id === turnId ? { ...message, text: `${message.text}${delta}` } : message,
    );
  }

  if (event.type === 'text' || event.type === 'response' || event.type === 'response_done') {
    const payload = event.payload || {};
    const eventText = text(event.text || payload.text);
    if (!eventText) return messages;
    const id = text(event.id || event.turnId || event.turn_id, `${event.type}-${Date.now()}`);
    const voice =
      event.type === 'response' || event.type === 'response_done'
        ? voiceReplyMetadataFromEvent(event)
        : undefined;
    const source =
      event.source ||
      (typeof payload.source === 'string' ? payload.source : undefined) ||
      (voice?.mode === 'browser_tts' ? 'room_voice' : undefined);
    const next = {
      id,
      authorId: text(
        event.actorName || payload.actorName || event.actor?.name,
        event.type === 'text' ? 'me' : 'agent',
      ),
      text: eventText,
      ts: Date.now(),
      ...(source ? { source } : {}),
      ...(voice ? { voice } : {}),
    };
    const exists = messages.some((message) => message.id === id);
    return exists
      ? messages.map((message) => (message.id === id ? next : message))
      : [...messages, next];
  }

  return messages;
}

export function cardTypeToHubObject(type: CardType, point: Point): HubCreateObjectInput {
  const x = Math.round(point.x);
  const y = Math.round(point.y);
  if (type === 'note') {
    return { type: 'plain_note', x, y, content: { text: '' } };
  }
  if (type === 'markdown') {
    return { type: 'markdown_note', x, y, content: { markdown: '## Draft\nStart writing here.' } };
  }
  if (type === 'todo') {
    return {
      type: 'todo',
      x,
      y,
      content: { items: [{ text: 'New task', done: false }] },
    };
  }
  if (type === 'link') {
    return {
      type: 'link',
      x,
      y,
      content: {
        url: 'https://example.com',
        title: 'New link',
        description: 'Link metadata will resolve on the backend.',
      },
    };
  }
  // Image/PDF are normally created via the file picker/drop flow (which carries
  // real filename/type/size); these bare fallbacks must not seed technical
  // placeholder strings as user-visible content.
  if (type === 'image') return { type: 'image', x, y, content: {} };
  if (type === 'voice-clip') {
    return { type: 'voice_clip', x, y, content: { durationMs: 0 } };
  }
  if (type === 'pdf') {
    return { type: 'pdf', x, y, content: { pages: 1, sizeBytes: 0 } };
  }
  if (type === 'file') {
    return {
      type: 'file',
      x,
      y,
      content: {
        filename: 'generic-upload.bin',
        contentType: 'application/octet-stream',
        sizeBytes: 0,
      },
    };
  }
  return {
    type: 'widget',
    x,
    y,
    content: { widgetName: 'Agent widget', version: 1, builtBy: 'agent' },
  };
}
