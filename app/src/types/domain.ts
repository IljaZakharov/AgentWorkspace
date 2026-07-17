import type { AgentColor } from '@/tokens/colors';

export type Point = { x: number; y: number };
export type Size = { w: number; h: number };
export type CardReference = `#${string}`;

export type AgentState = 'connecting' | 'online' | 'busy' | 'paused' | 'offline' | 'error';
export type AgentConnector =
  | 'claude'
  | 'codex'
  | 'openclaw'
  | 'hermes'
  | 'mcp'
  | 'https'
  | 'event-bridge';

export type { AgentColor };

export type Agent = {
  id: string;
  name: string;
  letter: string;
  color: AgentColor;
  state: AgentState;
  speaking: boolean;
  hasAvatar: boolean;
  muted?: boolean;
  connector: AgentConnector;
  inviteUrl?: string;
  inviteLabel?: string;
  keyId?: string;
  bridgeStatus?: string;
  bridgeBusy?: boolean;
  bridgeQueueLength?: number;
  bridgeLastHeartbeatAt?: string;
  error?: string;
};

export const ROOM_LIFECYCLE_STATES = ['active', 'trashed', 'deleted'] as const;
export type RoomLifecycleState = (typeof ROOM_LIFECYCLE_STATES)[number];
export type RoomLifecycleAction = 'trash' | 'restore' | 'mark_deleted';
export type RoomConnectionStatus = 'idle' | 'connecting' | 'connected' | 'error';
export type LifecycleTimestamp = number | null;
export type RoomLifecycleTimestamps = {
  createdAt?: LifecycleTimestamp;
  updatedAt?: LifecycleTimestamp;
  trashedAt?: LifecycleTimestamp;
  deletedAt?: LifecycleTimestamp;
};

export function normalizeRoomLifecycleState(value: unknown): RoomLifecycleState | undefined;
export function normalizeRoomLifecycleState(
  value: unknown,
  fallback: RoomLifecycleState,
): RoomLifecycleState;
export function normalizeRoomLifecycleState(
  value: unknown,
  fallback?: RoomLifecycleState,
): RoomLifecycleState | undefined {
  if (typeof value === 'string' && (ROOM_LIFECYCLE_STATES as readonly string[]).includes(value)) {
    return value as RoomLifecycleState;
  }
  return fallback;
}

export type Room = RoomLifecycleTimestamps & {
  id: string;
  title?: string;
  version?: number;
  state?: RoomLifecycleState;
};

export const VOICE_MODES = ['dictation', 'hands-free'] as const;
export type VoiceMode = (typeof VOICE_MODES)[number];
export type VoiceStatus = 'idle' | 'starting' | 'recording' | 'transcribing' | 'ready' | 'error';
export type HandsFreeState = 'off' | 'listening' | 'thinking' | 'speaking' | 'paused' | 'error';
export type SpeechLanguage = string;
export type SpeechVoice = string;
export const STT_CHUNK_EVENT_TYPES = ['start', 'stop'] as const;
export const TTS_CHUNK_EVENT_TYPES = ['start', 'chunk', 'done'] as const;
export const STT_ACTIVITY_EVENT_TYPES = ['stt_start', 'stt_stop'] as const;
export const STT_STREAM_EVENT_TYPES = [
  ...STT_ACTIVITY_EVENT_TYPES,
  'stt_partial',
  'stt_done',
] as const;
export const TTS_STREAM_EVENT_TYPES = ['tts_start', 'tts_chunk', 'tts_done'] as const;
export type SttChunkEvent = (typeof STT_CHUNK_EVENT_TYPES)[number];
export type TtsChunkEvent = (typeof TTS_CHUNK_EVENT_TYPES)[number];
export type VoiceActivityType = (typeof STT_ACTIVITY_EVENT_TYPES)[number];
export type SttEventType = (typeof STT_STREAM_EVENT_TYPES)[number];
export type TtsEventType = (typeof TTS_STREAM_EVENT_TYPES)[number];
export type VoiceStreamEventType = SttEventType | TtsEventType;
export type VoiceEventSource = 'stt' | 'agent' | 'room_voice' | (string & {});
export type TtsSynthesisMode = 'browser' | (string & {});
export const VOICE_REPLY_MODES = ['browser_tts'] as const;
export type BrowserVoiceReplyMode = (typeof VOICE_REPLY_MODES)[number];
export type VoiceReplyMode = BrowserVoiceReplyMode | (string & {});

export type BrowserSpeechSynthesisMetadata = {
  engine?: string;
  synthesis?: TtsSynthesisMode;
  language?: SpeechLanguage | null;
  voice?: SpeechVoice | null;
  voiceURI?: string | null;
  voiceName?: string | null;
  localService?: boolean;
};

export function isVoiceActivityType(value: unknown): value is VoiceActivityType {
  return (
    typeof value === 'string' && (STT_ACTIVITY_EVENT_TYPES as readonly string[]).includes(value)
  );
}

export function isSttChunkEvent(value: unknown): value is SttChunkEvent {
  return typeof value === 'string' && (STT_CHUNK_EVENT_TYPES as readonly string[]).includes(value);
}

export function isTtsChunkEvent(value: unknown): value is TtsChunkEvent {
  return typeof value === 'string' && (TTS_CHUNK_EVENT_TYPES as readonly string[]).includes(value);
}

export function isSttStreamEventType(value: unknown): value is SttEventType {
  return typeof value === 'string' && (STT_STREAM_EVENT_TYPES as readonly string[]).includes(value);
}

export function isTtsStreamEventType(value: unknown): value is TtsEventType {
  return typeof value === 'string' && (TTS_STREAM_EVENT_TYPES as readonly string[]).includes(value);
}

export type SttMetadata = {
  provider?: string;
  model?: string | null;
  language?: string | null;
  duration?: number | null;
  [key: string]: unknown;
};

export type TtsMetadata = BrowserSpeechSynthesisMetadata & {
  chunkIndex?: number;
  chunkCount?: number;
  chars?: number;
  [key: string]: unknown;
};

export type VoiceReplyMetadata = BrowserSpeechSynthesisMetadata & {
  mode: VoiceReplyMode;
  [key: string]: unknown;
};

export type SttActivityStreamEvent = {
  type: VoiceActivityType;
  turnId: string;
  actorName: string;
  mode: VoiceMode;
  reason?: string;
  final?: boolean;
  source?: VoiceEventSource;
  stt?: SttMetadata;
};

export type SttTranscriptEventType = Exclude<SttEventType, VoiceActivityType>;
export type SttTranscriptStreamEvent = {
  type: SttTranscriptEventType;
  turnId: string;
  actorName?: string;
  mode?: VoiceMode;
  text?: string;
  final?: boolean;
  source?: VoiceEventSource;
  stt?: SttMetadata;
};

export type TtsStreamEvent = {
  type: TtsEventType;
  turnId: string;
  actorName?: string;
  text?: string;
  final?: boolean;
  source?: VoiceEventSource;
  tts?: TtsMetadata;
};

export type SttStreamEvent = SttActivityStreamEvent | SttTranscriptStreamEvent;
export type VoiceStreamEvent = SttStreamEvent | TtsStreamEvent;

export function normalizeVoiceMode(value: unknown): VoiceMode | undefined;
export function normalizeVoiceMode(value: unknown, fallback: VoiceMode): VoiceMode;
export function normalizeVoiceMode(value: unknown, fallback?: VoiceMode): VoiceMode | undefined {
  if (typeof value === 'string' && (VOICE_MODES as readonly string[]).includes(value))
    return value as VoiceMode;
  return fallback;
}

export type VoiceActivity = {
  type: VoiceActivityType;
  turnId: string;
  actorName: string;
  mode: VoiceMode;
  reason?: string;
  ts: number;
};

export type SafeVoiceLevel = number;

export function normalizeVoiceInputLevel(level: unknown): SafeVoiceLevel {
  const parsed = Number(level);
  if (!Number.isFinite(parsed)) return 0;
  return Math.min(1, Math.max(0, parsed));
}

export type VoiceInputLevel = {
  source: 'microphone';
  level: SafeVoiceLevel;
  ts?: number;
};

export type VoiceCaptureSession = {
  turnId: string;
  mode: VoiceMode;
  format: string;
  mimeType: string;
  timesliceMs: number;
  stopping: boolean;
  stopReason?: string;
  chunks: number;
  chunkBytes: number;
  transcript: string;
  lastTranscript: string;
};

export type CardType =
  | 'note'
  | 'markdown'
  | 'todo'
  | 'link'
  | 'image'
  | 'voice-clip'
  | 'pdf'
  | 'file'
  | 'widget';

export type CardState = 'idle' | 'selected' | 'editing' | 'dragging' | 'archived' | 'trashed';

export const FILE_BACKED_CARD_TYPES = ['image', 'voice-clip', 'pdf', 'file'] as const;
export type FileBackedCardType = (typeof FILE_BACKED_CARD_TYPES)[number];
export type CardStorageProvider = 'r2' | 'inline' | 'external';
export type WorkspaceObjectType =
  | 'plain_note'
  | 'markdown_note'
  | 'link'
  | 'image'
  | 'file'
  | 'todo'
  | 'voice_clip'
  | 'pdf'
  | 'widget'
  | 'canvas';
export type WorkspaceObjectReadType = WorkspaceObjectType | 'audio';
export const WORKSPACE_OBJECT_READ_TYPES = [
  'plain_note',
  'markdown_note',
  'link',
  'image',
  'file',
  'todo',
  'voice_clip',
  'pdf',
  'widget',
  'canvas',
  'audio',
] as const satisfies readonly WorkspaceObjectReadType[];
export const WORKSPACE_OBJECT_LIFECYCLE_STATES = [
  'active',
  'archived',
  'trashed',
  'deleted',
] as const;
export type WorkspaceObjectLifecycleState = (typeof WORKSPACE_OBJECT_LIFECYCLE_STATES)[number];
export type WorkspaceObjectLifecycleAction = 'archive' | 'trash' | 'restore' | 'mark_deleted';
export const WORKSPACE_CARD_VIEW_MODES = ['compact', 'open'] as const;
export type WorkspaceCardViewMode = (typeof WORKSPACE_CARD_VIEW_MODES)[number];
export type WorkspaceObjectLifecycleTimestamps = {
  createdAt?: LifecycleTimestamp;
  updatedAt?: LifecycleTimestamp;
  archivedAt?: LifecycleTimestamp;
  trashedAt?: LifecycleTimestamp;
  deletedAt?: LifecycleTimestamp;
};

export function normalizeWorkspaceCardViewMode(value: unknown): WorkspaceCardViewMode | undefined;
export function normalizeWorkspaceCardViewMode(
  value: unknown,
  fallback: WorkspaceCardViewMode,
): WorkspaceCardViewMode;
export function normalizeWorkspaceCardViewMode(
  value: unknown,
  fallback?: WorkspaceCardViewMode,
): WorkspaceCardViewMode | undefined {
  if (
    typeof value === 'string' &&
    (WORKSPACE_CARD_VIEW_MODES as readonly string[]).includes(value)
  ) {
    return value as WorkspaceCardViewMode;
  }
  return fallback;
}

export function normalizeWorkspaceObjectLifecycleState(
  value: unknown,
): WorkspaceObjectLifecycleState | undefined;
export function normalizeWorkspaceObjectLifecycleState(
  value: unknown,
  fallback: WorkspaceObjectLifecycleState,
): WorkspaceObjectLifecycleState;
export function normalizeWorkspaceObjectLifecycleState(
  value: unknown,
  fallback?: WorkspaceObjectLifecycleState,
): WorkspaceObjectLifecycleState | undefined {
  if (
    typeof value === 'string' &&
    (WORKSPACE_OBJECT_LIFECYCLE_STATES as readonly string[]).includes(value)
  ) {
    return value as WorkspaceObjectLifecycleState;
  }
  return fallback;
}

export type WorkspaceObjectMetadata = {
  viewerMode?: WorkspaceCardViewMode;
  [key: string]: unknown;
};

export type FileContentUrlAliases = {
  url?: string;
  contentUrl?: string;
  content_url?: string;
  readUrl?: string;
  read_url?: string;
  downloadUrl?: string;
  download_url?: string;
  pixelUrl?: string;
  pixel_url?: string;
};

export type FileBackedCardMetadata = Pick<FileContentUrlAliases, 'contentUrl'> & {
  filename?: string;
  contentType?: string;
  sizeBytes?: number;
  storage?: CardStorageProvider | string;
};

export type CardSelectionHighlight = {
  id: string;
  actorName: string;
  text?: string;
  color?: string;
  expiresAt: string;
};

export interface BaseCard extends WorkspaceObjectLifecycleTimestamps {
  id: string;
  type: CardType;
  cardRef?: CardReference;
  referenceLabel?: string;
  position: Point;
  size: Size;
  state?: CardState;
  viewMode?: WorkspaceCardViewMode;
  createdBy?: string;
  title?: string;
  metadata?: WorkspaceObjectMetadata;
}

export const TEXT_SELECTION_ANCHOR_TYPES = [
  'text-range',
  'line-range',
  'markdown-block',
  'whole-document',
  'pdf-page',
] as const;
export type TextSelectionAnchorType = (typeof TEXT_SELECTION_ANCHOR_TYPES)[number];

export function isTextSelectionAnchorType(value: unknown): value is TextSelectionAnchorType {
  return (
    typeof value === 'string' && (TEXT_SELECTION_ANCHOR_TYPES as readonly string[]).includes(value)
  );
}

export type TextSelectionAnchor = {
  type: TextSelectionAnchorType;
  start?: number;
  end?: number;
  startLine?: number;
  endLine?: number;
  page?: number;
  blockId?: string;
  headingPath?: string[];
};

export type DocumentCitation = {
  kind: 'document_citation';
  objectId: string;
  cardRef?: CardReference;
  title?: string;
  filename?: string;
  contentType?: string;
  excerpt: string;
  anchor: TextSelectionAnchor;
};

export type PdfCitation = { page: number; quote?: string; byAgent: string };
export type CardCitation = PdfCitation | DocumentCitation;

export type Card =
  | (BaseCard & { type: 'note'; content: string })
  | (BaseCard & { type: 'markdown'; markdown: string })
  | (BaseCard & { type: 'todo'; items: { text: string; done: boolean }[] })
  | (BaseCard & {
      type: 'link';
      url: string;
      title?: string;
      description?: string;
      image?: string;
      favicon?: string;
      domain?: string;
      siteName?: string;
      resolvedBy?: string;
    })
  | (BaseCard & {
      type: 'image';
      src: string;
      alt?: string;
    } & FileBackedCardMetadata)
  | (BaseCard & {
      type: 'voice-clip';
      durationMs: number;
      transcript?: string;
      src?: string;
    } & FileBackedCardMetadata)
  | (BaseCard & {
      type: 'pdf';
      pages: number;
      citations?: CardCitation[];
    } & FileBackedCardMetadata & { filename: string; sizeBytes: number })
  | (BaseCard & {
      type: 'file';
      filename: string;
    } & FileBackedCardMetadata)
  | (BaseCard & { type: 'widget'; widgetName: string; version: number; builtBy: string });

export type Message = {
  id: string;
  authorId: string;
  text: string;
  ts: number;
  source?: VoiceEventSource;
  voice?: VoiceReplyMetadata;
  tags?: string[];
};

export type BackgroundCategory = 'textures' | 'gradients' | 'photos' | 'solids';
export type BackgroundDescriptor = {
  id: string;
  name: string;
  category: BackgroundCategory;
  css: string;
  scope: 'room' | 'me';
  dim?: number;
  blur?: number;
};

export type ChromeMode = 'light' | 'dark' | 'auto';

export type OpenPanel =
  | 'none'
  | 'addAgent'
  | 'agentSettings'
  | 'archive'
  | 'permission'
  | 'settings'
  | 'background';
