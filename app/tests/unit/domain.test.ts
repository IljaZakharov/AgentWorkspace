import { describe, expect, it } from 'vitest';
import {
  isSttStreamEventType,
  isTextSelectionAnchorType,
  isSttChunkEvent,
  isTtsChunkEvent,
  isTtsStreamEventType,
  isVoiceActivityType,
  normalizeRoomLifecycleState,
  normalizeVoiceInputLevel,
  normalizeVoiceMode,
  normalizeWorkspaceCardViewMode,
  normalizeWorkspaceObjectLifecycleState,
  FILE_BACKED_CARD_TYPES,
  ROOM_LIFECYCLE_STATES,
  STT_ACTIVITY_EVENT_TYPES,
  STT_CHUNK_EVENT_TYPES,
  STT_STREAM_EVENT_TYPES,
  TEXT_SELECTION_ANCHOR_TYPES,
  TTS_CHUNK_EVENT_TYPES,
  TTS_STREAM_EVENT_TYPES,
  VOICE_MODES,
  VOICE_REPLY_MODES,
  WORKSPACE_CARD_VIEW_MODES,
  WORKSPACE_OBJECT_LIFECYCLE_STATES,
  WORKSPACE_OBJECT_READ_TYPES,
} from '@/types/domain';
import type {
  BrowserSpeechSynthesisMetadata,
  Card,
  DocumentCitation,
  FileBackedCardMetadata,
  Room,
  SttActivityStreamEvent,
  SttTranscriptStreamEvent,
  TtsMetadata,
  VoiceCaptureSession,
  VoiceInputLevel,
  VoiceReplyMetadata,
} from '@/types/domain';

describe('domain voice input level', () => {
  it('normalizes room lifecycle states from shared room metadata', () => {
    expect(ROOM_LIFECYCLE_STATES).toEqual(['active', 'trashed', 'deleted']);
    expect(normalizeRoomLifecycleState('active')).toBe('active');
    expect(normalizeRoomLifecycleState('trashed')).toBe('trashed');
    expect(normalizeRoomLifecycleState('deleted')).toBe('deleted');
    expect(normalizeRoomLifecycleState('archived')).toBeUndefined();
    expect(normalizeRoomLifecycleState('archived', 'active')).toBe('active');
  });

  it('normalizes workspace object lifecycle states from shared object metadata', () => {
    expect(WORKSPACE_OBJECT_LIFECYCLE_STATES).toEqual(['active', 'archived', 'trashed', 'deleted']);
    expect(normalizeWorkspaceObjectLifecycleState('active')).toBe('active');
    expect(normalizeWorkspaceObjectLifecycleState('archived')).toBe('archived');
    expect(normalizeWorkspaceObjectLifecycleState('trashed')).toBe('trashed');
    expect(normalizeWorkspaceObjectLifecycleState('deleted')).toBe('deleted');
    expect(normalizeWorkspaceObjectLifecycleState('hidden')).toBeUndefined();
    expect(normalizeWorkspaceObjectLifecycleState('hidden', 'active')).toBe('active');
  });

  it('keeps room lifecycle timestamps explicit in the shared domain model', () => {
    const room = {
      id: 'room_trashed',
      title: 'Trashed room',
      state: 'trashed',
      createdAt: 1710000000000,
      updatedAt: 1710000001000,
      trashedAt: 1710000002000,
      deletedAt: null,
    } satisfies Room;

    expect(room).toEqual({
      id: 'room_trashed',
      title: 'Trashed room',
      state: 'trashed',
      createdAt: 1710000000000,
      updatedAt: 1710000001000,
      trashedAt: 1710000002000,
      deletedAt: null,
    });
  });

  it('keeps workspace object lifecycle timestamps explicit on card domain objects', () => {
    const card = {
      id: 'obj_deleted',
      type: 'note',
      position: { x: 0, y: 0 },
      size: { w: 220, h: 130 },
      state: 'trashed',
      content: 'Deleted cards are filtered from the active canvas.',
      createdBy: 'Ilia',
      createdAt: 1710000000000,
      updatedAt: 1710000001000,
      archivedAt: null,
      trashedAt: 1710000002000,
      deletedAt: 1710000003000,
    } satisfies Card;

    expect(card).toMatchObject({
      id: 'obj_deleted',
      type: 'note',
      state: 'trashed',
      createdBy: 'Ilia',
      createdAt: 1710000000000,
      updatedAt: 1710000001000,
      archivedAt: null,
      trashedAt: 1710000002000,
      deletedAt: 1710000003000,
    });
  });

  it('normalizes workspace card viewer modes from shared object metadata', () => {
    expect(WORKSPACE_CARD_VIEW_MODES).toEqual(['compact', 'open']);
    expect(normalizeWorkspaceCardViewMode('compact')).toBe('compact');
    expect(normalizeWorkspaceCardViewMode('open')).toBe('open');
    expect(normalizeWorkspaceCardViewMode('maximized')).toBeUndefined();
    expect(normalizeWorkspaceCardViewMode('maximized', 'compact')).toBe('compact');
  });

  it('normalizes shared voice modes without duplicating fallback logic', () => {
    expect(VOICE_MODES).toEqual(['dictation', 'hands-free']);
    expect(normalizeVoiceMode('hands-free')).toBe('hands-free');
    expect(normalizeVoiceMode('dictation')).toBe('dictation');
    expect(normalizeVoiceMode('walkie-talkie')).toBeUndefined();
    expect(normalizeVoiceMode('walkie-talkie', 'dictation')).toBe('dictation');
  });

  it('keeps STT and TTS room stream event sets explicit in the shared domain model', () => {
    expect(STT_CHUNK_EVENT_TYPES).toEqual(['start', 'stop']);
    expect(TTS_CHUNK_EVENT_TYPES).toEqual(['start', 'chunk', 'done']);
    expect(STT_ACTIVITY_EVENT_TYPES).toEqual(['stt_start', 'stt_stop']);
    expect(STT_STREAM_EVENT_TYPES).toEqual(['stt_start', 'stt_stop', 'stt_partial', 'stt_done']);
    expect(TTS_STREAM_EVENT_TYPES).toEqual(['tts_start', 'tts_chunk', 'tts_done']);
    expect(isSttChunkEvent('start')).toBe(true);
    expect(isSttChunkEvent('stt_start')).toBe(false);
    expect(isTtsChunkEvent('chunk')).toBe(true);
    expect(isTtsChunkEvent('tts_chunk')).toBe(false);
    expect(isVoiceActivityType('stt_start')).toBe(true);
    expect(isVoiceActivityType('stt_done')).toBe(false);
    expect(isSttStreamEventType('stt_partial')).toBe(true);
    expect(isSttStreamEventType('tts_chunk')).toBe(false);
    expect(isTtsStreamEventType('tts_done')).toBe(true);
    expect(isTtsStreamEventType('text')).toBe(false);
  });

  it('distinguishes STT activity stream events from transcript stream events', () => {
    const activity = {
      type: 'stt_start',
      turnId: 'voice_turn_1',
      actorName: 'Browser mic',
      mode: 'hands-free',
      reason: 'manual-start',
      source: 'stt',
    } satisfies SttActivityStreamEvent;
    const transcript = {
      type: 'stt_done',
      turnId: 'voice_turn_1',
      actorName: 'Browser mic',
      mode: 'hands-free',
      text: 'done transcript',
      final: true,
      source: 'stt',
    } satisfies SttTranscriptStreamEvent;

    expect(activity).toMatchObject({
      type: 'stt_start',
      actorName: 'Browser mic',
      mode: 'hands-free',
    });
    expect(transcript).toMatchObject({
      type: 'stt_done',
      text: 'done transcript',
      final: true,
    });
  });

  it('keeps file-backed cards and document citation anchors explicit in the shared domain model', () => {
    expect(FILE_BACKED_CARD_TYPES).toEqual(['image', 'voice-clip', 'pdf', 'file']);
    expect(WORKSPACE_OBJECT_READ_TYPES).toEqual([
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
    ]);
    expect(TEXT_SELECTION_ANCHOR_TYPES).toEqual([
      'text-range',
      'line-range',
      'markdown-block',
      'whole-document',
      'pdf-page',
    ]);
    expect(isTextSelectionAnchorType('pdf-page')).toBe(true);
    expect(isTextSelectionAnchorType('html-fragment')).toBe(false);

    const citation = {
      kind: 'document_citation',
      objectId: 'obj_pdf',
      cardRef: '#1234',
      excerpt: 'quoted source text',
      anchor: { type: 'pdf-page', page: 2 },
    } satisfies DocumentCitation;
    expect(citation.cardRef).toBe('#1234');
  });

  it('keeps raw hub file URL aliases out of canonical card metadata', () => {
    const metadata = {
      filename: 'brief.pdf',
      contentType: 'application/pdf',
      sizeBytes: 128,
      contentUrl: '/api/rooms/r/objects/obj_pdf/content',
      storage: 'r2',
    } satisfies FileBackedCardMetadata;

    expect(metadata.contentUrl).toBe('/api/rooms/r/objects/obj_pdf/content');

    ({
      filename: 'brief.pdf',
      // @ts-expect-error Raw snake_case/camelCase hub URL aliases are accepted at the hub boundary only.
      read_url: '/api/rooms/r/objects/obj_pdf/content',
    }) satisfies FileBackedCardMetadata;
  });

  it('normalizes microphone levels into the safe shared 0..1 range', () => {
    expect(normalizeVoiceInputLevel(-0.2)).toBe(0);
    expect(normalizeVoiceInputLevel(0.42)).toBe(0.42);
    expect(normalizeVoiceInputLevel('0.75')).toBe(0.75);
    expect(normalizeVoiceInputLevel(1.8)).toBe(1);
    expect(normalizeVoiceInputLevel(Number.NaN)).toBe(0);
    expect(normalizeVoiceInputLevel(Number.POSITIVE_INFINITY)).toBe(0);
  });

  it('keeps voice input level events explicit in the shared domain model', () => {
    const event = {
      source: 'microphone',
      level: normalizeVoiceInputLevel(2),
      ts: 1710000000000,
    } satisfies VoiceInputLevel;

    expect(event).toEqual({
      source: 'microphone',
      level: 1,
      ts: 1710000000000,
    });
  });

  it('keeps browser voice capture MIME metadata explicit in the shared session model', () => {
    const session = {
      turnId: 'voice_turn_1',
      mode: 'dictation',
      format: 'webm',
      mimeType: 'audio/webm;codecs=opus',
      timesliceMs: 30_000,
      stopping: false,
      chunks: 1,
      chunkBytes: 1024,
      transcript: 'hello',
      lastTranscript: 'hello',
    } satisfies VoiceCaptureSession;

    expect(session).toMatchObject({
      format: 'webm',
      mimeType: 'audio/webm;codecs=opus',
      timesliceMs: 30_000,
    });
  });

  it('keeps durable room-owned voice reply metadata explicit in the shared domain model', () => {
    expect(VOICE_REPLY_MODES).toEqual(['browser_tts']);
    const synthesis = {
      engine: 'kokoro-browser',
      synthesis: 'browser',
      language: 'en-US',
      voice: 'browser:Alex',
      voiceURI: 'Alex',
      voiceName: 'Alex',
      localService: true,
    } satisfies BrowserSpeechSynthesisMetadata;
    const tts = {
      ...synthesis,
      chunkIndex: 0,
      chunkCount: 1,
      chars: 13,
    } satisfies TtsMetadata;
    const voice = {
      mode: 'browser_tts',
      ...synthesis,
    } satisfies VoiceReplyMetadata;

    expect(tts).toEqual({
      engine: 'kokoro-browser',
      synthesis: 'browser',
      language: 'en-US',
      voice: 'browser:Alex',
      voiceURI: 'Alex',
      voiceName: 'Alex',
      localService: true,
      chunkIndex: 0,
      chunkCount: 1,
      chars: 13,
    });
    expect(voice).toEqual({
      mode: 'browser_tts',
      engine: 'kokoro-browser',
      synthesis: 'browser',
      language: 'en-US',
      voice: 'browser:Alex',
      voiceURI: 'Alex',
      voiceName: 'Alex',
      localService: true,
    });
  });
});
