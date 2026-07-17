import type {
  AgentConnector,
  BrowserVoiceReplyMode,
  CardReference,
  CardStorageProvider,
  CardType,
  DocumentCitation,
  FileContentUrlAliases,
  LifecycleTimestamp,
  RoomLifecycleAction,
  RoomLifecycleState,
  SttEventType,
  SttChunkEvent,
  SttMetadata,
  TtsEventType,
  TtsChunkEvent,
  TtsMetadata,
  TtsSynthesisMode,
  VoiceActivityType,
  VoiceEventSource,
  VoiceMode,
  VoiceReplyMetadata,
  WorkspaceObjectMetadata,
  WorkspaceObjectReadType,
  WorkspaceObjectType,
  WorkspaceObjectLifecycleAction,
  WorkspaceObjectLifecycleState,
} from '@/types/domain';

export type HubRoomAccess = {
  roomId: string;
  key: string;
};

export type HubRoomBookmark = HubRoomAccess & {
  title?: string;
  state?: RoomLifecycleState;
  createdAt?: LifecycleTimestamp;
  updatedAt: LifecycleTimestamp;
  trashedAt?: LifecycleTimestamp;
  deletedAt?: LifecycleTimestamp;
};

export type HubRoomTimestamp = string | number | null;
export type HubWorkspaceObjectTimestamp = string | number | null;

export type HubRoom = {
  id: string;
  title?: string;
  version?: number;
  state?: RoomLifecycleState;
  createdAt?: HubRoomTimestamp;
  updatedAt?: HubRoomTimestamp;
  trashedAt?: HubRoomTimestamp;
  deletedAt?: HubRoomTimestamp;
};

export type HubRoomPatch = {
  title?: string;
  state?: RoomLifecycleState;
  trashedAt?: HubRoomTimestamp;
  deletedAt?: HubRoomTimestamp;
};

export type HubRoomLifecyclePatch = {
  state: RoomLifecycleState;
  trashedAt?: HubRoomTimestamp;
  deletedAt?: HubRoomTimestamp;
};

export type HubRoomLifecycleInput = {
  action: RoomLifecycleAction;
  at?: number;
};

export type HubParticipant = {
  id: string;
  roomId?: string;
  kind?: string;
  name?: string;
  role?: string;
  connected?: boolean;
  capabilities?: Record<string, unknown>;
};

export type HubAgentInvite = {
  agentKey: string;
  agentLabel: string | null;
  agentType: string;
  agentUrl: string;
  agentWsUrl?: string;
  agentEnv?: Record<string, string>;
};

export type HubAgentInviteInput = {
  agentName: string;
  connector: AgentConnector;
};

export type HubRoomEventType =
  | 'room_snapshot'
  | 'room_update'
  | 'room_deleted'
  | 'participants'
  | 'agent_status'
  | 'text'
  | 'response'
  | 'response_start'
  | 'response_delta'
  | 'response_done'
  | SttEventType
  | TtsEventType
  | 'table_object_create'
  | 'table_object_create_ack'
  | 'table_object_update'
  | 'table_object_delete'
  | 'object_highlight'
  | 'error';

export type HubObjectSelection = {
  text?: string;
  start?: number;
  end?: number;
  field?: string;
};

export type HubFileBackedObjectContent = FileContentUrlAliases & {
  filename?: string;
  fileName?: string;
  file_name?: string;
  name?: string;
  contentType?: string;
  content_type?: string;
  sizeBytes?: number;
  size_bytes?: number;
  size?: number;
  storage?: CardStorageProvider | string;
  storageKey?: string;
  storage_key?: string;
  r2Key?: string;
  r2_key?: string;
};

export type HubWorkspaceObjectContent = HubFileBackedObjectContent & {
  title?: string;
  text?: string;
  markdown?: string;
  items?: Array<{ text?: string; done?: boolean }>;
  alt?: string;
  description?: string;
  image?: string | null;
  favicon?: string | null;
  domain?: string;
  siteName?: string;
  site_name?: string;
  resolvedBy?: string;
  resolved_by?: string;
  durationMs?: number;
  duration_ms?: number;
  transcript?: string;
  pages?: number;
  citations?: Array<DocumentCitation | HubDocumentCitation | Record<string, unknown>>;
  widgetName?: string;
  builtBy?: string;
  built_by?: string;
  [key: string]: unknown;
};

export type HubTextSelectionAnchor = DocumentCitation['anchor'] & {
  start_line?: number;
  end_line?: number;
  block_id?: string;
  heading_path?: string[];
};

export type HubDocumentCitation = Omit<DocumentCitation, 'objectId' | 'cardRef' | 'contentType' | 'anchor'> & {
  objectId?: string;
  object_id?: string;
  cardRef?: CardReference;
  card_ref?: CardReference | string;
  contentType?: string;
  content_type?: string;
  anchor: HubTextSelectionAnchor;
};

export type HubSttMetadata = Omit<SttMetadata, 'duration'> & {
  provider?: string | null;
  model?: string | null;
  language?: string | null;
  duration?: number | string | null;
};

export type HubTtsMetadata = Omit<TtsMetadata, 'synthesis' | 'chunkIndex' | 'chunkCount' | 'chars'> & {
  synthesis?: TtsSynthesisMode | string;
  voice_uri?: string | null;
  voice_name?: string | null;
  local_service?: boolean;
  chunkIndex?: number | string;
  chunk_index?: number | string;
  chunkCount?: number | string;
  chunk_count?: number | string;
  chars?: number | string;
};

export type HubVoiceReplyMetadata = Omit<
  VoiceReplyMetadata,
  'mode' | 'synthesis' | 'voiceURI' | 'voiceName' | 'localService'
> & {
  mode: BrowserVoiceReplyMode | string;
  synthesis?: TtsSynthesisMode | string;
  voice_uri?: string | null;
  voice_name?: string | null;
  local_service?: boolean;
};

type HubTtsMetadataFields = Pick<
  HubTtsMetadata,
  | 'engine'
  | 'synthesis'
  | 'language'
  | 'voice'
  | 'voiceURI'
  | 'voice_uri'
  | 'voiceName'
  | 'voice_name'
  | 'localService'
  | 'local_service'
  | 'chunkIndex'
  | 'chunk_index'
  | 'chunkCount'
  | 'chunk_count'
  | 'chars'
>;

export type HubRoomEventPayload = Record<string, unknown> & {
  text?: string;
  actorName?: string;
  participantName?: string;
  createdAt?: string;
  status?: string;
  bridgeStatus?: string;
  busy?: boolean;
  queueLength?: number;
  error?: string;
  reason?: string;
  source?: VoiceEventSource | string;
  mode?: VoiceMode | string;
  voiceMode?: VoiceMode | string;
  turnId?: string;
  turn_id?: string;
  partialText?: string;
  partial?: string;
  finalText?: string;
  transcript?: string;
  final?: boolean;
  done?: boolean;
  isFinal?: boolean;
  stt?: HubSttMetadata;
  delta?: string;
  chunk?: string;
  engine?: HubTtsMetadataFields['engine'];
  synthesis?: HubTtsMetadataFields['synthesis'];
  language?: HubTtsMetadataFields['language'];
  voice?: HubTtsMetadataFields['voice'] | HubVoiceReplyMetadata | Record<string, unknown>;
  voiceURI?: HubTtsMetadataFields['voiceURI'];
  voice_uri?: HubTtsMetadataFields['voice_uri'];
  voiceName?: HubTtsMetadataFields['voiceName'];
  voice_name?: HubTtsMetadataFields['voice_name'];
  localService?: HubTtsMetadataFields['localService'];
  local_service?: HubTtsMetadataFields['local_service'];
  chunkIndex?: HubTtsMetadataFields['chunkIndex'];
  chunk_index?: HubTtsMetadataFields['chunk_index'];
  chunkCount?: HubTtsMetadataFields['chunkCount'];
  chunk_count?: HubTtsMetadataFields['chunk_count'];
  chars?: HubTtsMetadataFields['chars'];
  tts?: HubTtsMetadata;
};

type HubRoomEventBase = {
  id?: string;
  type: HubRoomEventType | string;
  roomId?: string;
  seq?: number;
  ts?: number;
  createdAt?: string;
  payload?: HubRoomEventPayload;
  actor?: {
    kind?: string | null;
    name?: string | null;
  };
  text?: string;
  role?: string;
  actorName?: string;
  mode?: VoiceMode | string;
  voiceMode?: VoiceMode | string;
  status?: string;
  bridgeStatus?: string;
  busy?: boolean;
  queueLength?: number;
  error?: string;
  reason?: string;
  source?: VoiceEventSource;
  engine?: string;
  synthesis?: HubTtsMetadataFields['synthesis'];
  language?: HubTtsMetadataFields['language'];
  voice?: HubTtsMetadataFields['voice'] | HubVoiceReplyMetadata | Record<string, unknown>;
  voiceURI?: HubTtsMetadataFields['voiceURI'];
  voice_uri?: HubTtsMetadataFields['voice_uri'];
  voiceName?: HubTtsMetadataFields['voiceName'];
  voice_name?: HubTtsMetadataFields['voice_name'];
  localService?: HubTtsMetadataFields['localService'];
  local_service?: HubTtsMetadataFields['local_service'];
  chunkIndex?: HubTtsMetadataFields['chunkIndex'];
  chunk_index?: HubTtsMetadataFields['chunk_index'];
  chunkCount?: HubTtsMetadataFields['chunkCount'];
  chunk_count?: HubTtsMetadataFields['chunk_count'];
  chars?: HubTtsMetadataFields['chars'];
  tts?: HubTtsMetadata;
  stt?: HubSttMetadata;
  participant?: HubParticipant;
  room?: HubRoom;
  patch?: HubWorkspaceObjectPatch;
  turnId?: string;
  turn_id?: string;
  delta?: string;
  chunk?: string;
  partialText?: string;
  partial?: string;
  finalText?: string;
  transcript?: string;
  final?: boolean;
  done?: boolean;
  isFinal?: boolean;
  participants?: HubParticipant[];
  object?: HubWorkspaceObject;
  objectId?: string;
  selection?: HubObjectSelection | null;
  color?: string;
  expiresAt?: string;
  note?: string;
};

export type HubRoomUpdateEvent = HubRoomEventBase & {
  type: 'room_update';
  room: HubRoom;
};

export type HubRoomDeletedEvent = HubRoomEventBase & {
  type: 'room_deleted';
  roomId: string;
  deletedAt?: HubRoomTimestamp;
};

export type HubRoomMessageEvent = HubRoomEventBase & {
  type: 'text' | 'response' | 'response_done';
  turnId?: string;
  turn_id?: string;
  text?: string;
  finalText?: string;
  role?: string;
  actorName?: string;
  source?: VoiceEventSource;
  voice?: HubVoiceReplyMetadata | Record<string, unknown>;
  payload?: HubRoomEventPayload & {
    text?: string;
    actorName?: string;
    source?: VoiceEventSource | string;
    voice?: HubVoiceReplyMetadata | Record<string, unknown>;
  };
};

export type HubSttEvent = HubRoomEventBase & {
  type: SttEventType;
  turnId?: string;
  turn_id?: string;
  text?: string;
  partialText?: string;
  partial?: string;
  finalText?: string;
  transcript?: string;
  final?: boolean;
  done?: boolean;
  isFinal?: boolean;
  mode?: VoiceMode | string;
  voiceMode?: VoiceMode | string;
  source?: VoiceEventSource;
  stt?: HubSttMetadata;
};

export type HubTtsEvent = HubRoomEventBase & {
  type: TtsEventType;
  turnId?: string;
  turn_id?: string;
  text?: string;
  delta?: string;
  chunk?: string;
  final?: boolean;
  done?: boolean;
  source?: VoiceEventSource;
  engine?: HubTtsMetadataFields['engine'];
  synthesis?: HubTtsMetadataFields['synthesis'];
  language?: HubTtsMetadataFields['language'];
  voice?: HubTtsMetadataFields['voice'];
  voiceURI?: HubTtsMetadataFields['voiceURI'];
  voice_uri?: HubTtsMetadataFields['voice_uri'];
  voiceName?: HubTtsMetadataFields['voiceName'];
  voice_name?: HubTtsMetadataFields['voice_name'];
  localService?: HubTtsMetadataFields['localService'];
  local_service?: HubTtsMetadataFields['local_service'];
  chunkIndex?: HubTtsMetadataFields['chunkIndex'];
  chunk_index?: HubTtsMetadataFields['chunk_index'];
  chunkCount?: HubTtsMetadataFields['chunkCount'];
  chunk_count?: HubTtsMetadataFields['chunk_count'];
  chars?: HubTtsMetadataFields['chars'];
  tts?: HubTtsMetadata;
};

export type HubVoiceStreamEvent = HubSttEvent | HubTtsEvent;

export type HubWorkspaceObject = {
  id: string;
  roomId?: string;
  type: WorkspaceObjectReadType | (string & {});
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  zIndex?: number;
  content?: HubWorkspaceObjectContent;
  cardRef?: CardReference;
  reference?: CardReference;
  referenceLabel?: string;
  title?: string;
  summary?: string;
  version?: number;
  createdBy?: string;
  createdAt?: HubWorkspaceObjectTimestamp;
  updatedAt?: HubWorkspaceObjectTimestamp;
  metadata?: WorkspaceObjectMetadata;
  state?: WorkspaceObjectLifecycleState;
  archivedAt?: HubWorkspaceObjectTimestamp;
  trashedAt?: HubWorkspaceObjectTimestamp;
  deletedAt?: HubWorkspaceObjectTimestamp;
};

export type HubWorkspaceObjectCreateEvent = HubRoomEventBase & {
  type: 'table_object_create' | 'table_object_create_ack';
  object: HubWorkspaceObject;
};

export type HubWorkspaceObjectUpdateEvent = HubRoomEventBase & {
  type: 'table_object_update';
  objectId: string;
  patch?: HubWorkspaceObjectPatch;
  object?: HubWorkspaceObject;
};

export type HubWorkspaceObjectDeleteEvent = HubRoomEventBase & {
  type: 'table_object_delete';
  objectId: string;
};

export type HubWorkspaceObjectHighlightEvent = HubRoomEventBase & {
  type: 'object_highlight';
  objectId: string;
  selection?: HubObjectSelection | null;
  color?: string;
  expiresAt?: string;
  note?: string;
};

export type HubWorkspaceObjectEvent =
  | HubWorkspaceObjectCreateEvent
  | HubWorkspaceObjectUpdateEvent
  | HubWorkspaceObjectDeleteEvent
  | HubWorkspaceObjectHighlightEvent;

export type HubWorkspaceObjectPatch = Partial<
  Pick<HubWorkspaceObject, 'type' | 'x' | 'y' | 'width' | 'height' | 'content' | 'metadata' | 'version'>
> & {
  zIndex?: number;
  state?: WorkspaceObjectLifecycleState;
  archivedAt?: HubWorkspaceObjectTimestamp;
  trashedAt?: HubWorkspaceObjectTimestamp;
  deletedAt?: HubWorkspaceObjectTimestamp;
};

export type HubWorkspaceObjectLifecyclePatch = {
  state: WorkspaceObjectLifecycleState;
  archivedAt?: HubWorkspaceObjectTimestamp;
  trashedAt?: HubWorkspaceObjectTimestamp;
  deletedAt?: HubWorkspaceObjectTimestamp;
};

export type HubWorkspaceObjectLifecycleInput = {
  action: WorkspaceObjectLifecycleAction;
  at?: number;
};

export type HubSnapshotMessage = {
  type: 'room_snapshot';
  roomId: string;
  room?: HubRoom;
  events?: HubRoomEvent[];
  objects?: HubWorkspaceObject[];
  participants?: HubParticipant[];
};

export type HubCreateObjectInput = {
  type: WorkspaceObjectType;
  x: number;
  y: number;
  width?: number;
  height?: number;
  content: HubWorkspaceObjectContent;
};

export type HubUploadIntent = {
  storage: 'r2';
  key: string;
  bucket?: string;
  upload: {
    method: 'PUT';
    url: string;
    headers?: Record<string, string>;
    expiresIn?: number;
  };
  content: HubWorkspaceObjectContent;
};

export type HubLinkPreview = {
  url: string;
  title?: string;
  description?: string;
  image?: string | null;
  favicon?: string | null;
  siteName?: string;
  contentType?: string;
};

export type HubSttChunkInput = {
  turnId: string;
  name?: string;
  actorName?: string;
  format?: string;
  mimeType?: string;
  contentType?: string;
  audio?: string;
  audioBase64?: string;
  chunk?: string;
  event?: SttChunkEvent | VoiceActivityType;
  activity?: SttChunkEvent | VoiceActivityType;
  final?: boolean;
  done?: boolean;
  isFinal?: boolean;
  partialText?: string;
  partial?: string;
  text?: string;
  finalText?: string;
  transcript?: string;
  mode?: VoiceMode;
  voiceMode?: VoiceMode;
  language?: string;
  prompt?: string;
  publish?: boolean;
  draft?: boolean;
  reason?: string;
  client?: Record<string, unknown>;
};

export type HubSttChunkResponse = {
  ok?: boolean;
  turnId?: string;
  event?: SttEventType;
  text?: string;
  final?: boolean;
  receivedBytes?: number;
  chunks?: number;
  published?: boolean;
  stt?: HubSttMetadata;
};

export type HubTtsChunkInput = {
  event: TtsChunkEvent | TtsEventType;
  type?: TtsChunkEvent | TtsEventType;
  turnId: string;
  turn_id?: string;
  name?: string;
  actorName?: string;
  text?: string;
  delta?: string;
  chunk?: string;
  chunkIndex?: HubTtsMetadataFields['chunkIndex'];
  chunk_index?: HubTtsMetadataFields['chunk_index'];
  chunkCount?: HubTtsMetadataFields['chunkCount'];
  chunk_count?: HubTtsMetadataFields['chunk_count'];
  final?: boolean;
  done?: boolean;
  engine?: string;
  synthesis?: HubTtsMetadataFields['synthesis'];
  language?: HubTtsMetadataFields['language'];
  voice?: HubTtsMetadataFields['voice'];
  voiceURI?: HubTtsMetadataFields['voiceURI'];
  voice_uri?: HubTtsMetadataFields['voice_uri'];
  voiceName?: HubTtsMetadataFields['voiceName'];
  voice_name?: HubTtsMetadataFields['voice_name'];
  localService?: HubTtsMetadataFields['localService'];
  local_service?: HubTtsMetadataFields['local_service'];
  tts?: HubTtsMetadata;
};

export type HubTtsChunkResponse = {
  ok?: boolean;
  turnId: string;
  event: TtsChunkEvent;
  chunkIndex?: number;
  chunkCount?: number;
  chars?: number;
  tts?: HubTtsMetadata;
};

export type HubTtsStreamAck =
  | (HubTtsChunkResponse & {
      type: 'tts_start_ack';
      event: 'start';
      roomId?: string;
    })
  | (HubTtsChunkResponse & {
      type: 'tts_chunk_ack';
      event: 'chunk';
      roomId?: string;
    })
  | (HubTtsChunkResponse & {
      type: 'tts_done_ack';
      event: 'done';
      roomId?: string;
    });

export type HubTtsStreamAckType = HubTtsStreamAck['type'];

export type HubVoiceReplyInput = {
  turnId?: string;
  turn_id?: string;
  name?: string;
  actorName?: string;
  text: string;
  message?: string;
  engine?: HubTtsMetadataFields['engine'];
  synthesis?: HubTtsMetadataFields['synthesis'];
  language?: HubTtsMetadataFields['language'];
  voice?: HubTtsMetadataFields['voice'];
  voiceURI?: HubTtsMetadataFields['voiceURI'];
  voice_uri?: HubTtsMetadataFields['voice_uri'];
  voiceName?: HubTtsMetadataFields['voiceName'];
  voice_name?: HubTtsMetadataFields['voice_name'];
  localService?: HubTtsMetadataFields['localService'];
  local_service?: HubTtsMetadataFields['local_service'];
  tts?: HubTtsMetadata;
};

export type HubVoiceReplyResponse = {
  ok?: boolean;
  turnId: string;
  text: string;
  tts: HubTtsChunkResponse;
};

export type HubRoomEvent =
  | HubRoomEventBase
  | HubRoomUpdateEvent
  | HubRoomDeletedEvent
  | HubRoomMessageEvent
  | HubVoiceStreamEvent
  | HubWorkspaceObjectEvent;

export type ClientCardDraft = {
  type: CardType;
  x: number;
  y: number;
};
