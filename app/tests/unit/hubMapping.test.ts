import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import {
  applyRealtimeEvent,
  cardReference,
  cardReferenceLabel,
  cardTypeToHubObject,
  hubEventToVoiceActivity,
  hubEventToVoiceStreamEvent,
  hubEventsToMessages,
  hubObjectToCard,
  hubRoomToRoom,
  normalizeLinkUrl,
  shortReferenceId,
} from '@/lib/hubMapping';
import type {
  HubRoomEvent,
  HubRoomMessageEvent,
  HubVoiceStreamEvent,
  HubWorkspaceObject,
  HubWorkspaceObjectLifecyclePatch,
} from '@/types/hub';

const require = createRequire(import.meta.url);
const {
  cardReference: sharedCardReference,
  normalizeWorkspacePatch,
  shortReferenceId: sharedShortReferenceId,
} = require('../../../workspace-framework.js') as {
  cardReference: (id: string) => string;
  normalizeWorkspacePatch: (patch: Record<string, unknown>) => Record<string, unknown>;
  shortReferenceId: (id: string) => string;
};

describe('hubMapping', () => {
  it('matches the shared visible card reference algorithm', () => {
    const ids = ['u27-card-alpha', 'u27-card-beta', 'obj_pdf', ''];
    for (const id of ids) {
      expect(shortReferenceId(id)).toBe(sharedShortReferenceId(id));
      expect(cardReference(id)).toBe(sharedCardReference(id));
    }
  });

  it('keeps backend workspace lifecycle patch normalization aligned with app types', () => {
    const lifecyclePatch = {
      state: 'trashed',
      trashedAt: 20,
      deletedAt: null,
    } satisfies HubWorkspaceObjectLifecyclePatch;

    expect(lifecyclePatch).toEqual({
      state: 'trashed',
      trashedAt: 20,
      deletedAt: null,
    });
    expect(normalizeWorkspacePatch({
      state: 'trashed',
      trashedAt: 20,
      deletedAt: null,
      metadata: { opened: true },
      ignored: 'field',
    })).toEqual({
      state: 'trashed',
      trashedAt: 20,
      deletedAt: null,
      metadata: { opened: true },
    });
    expect(normalizeWorkspacePatch({
      state: 'active',
      archivedAt: null,
      trashedAt: null,
      deletedAt: null,
    })).toEqual({
      state: 'active',
      archivedAt: null,
      trashedAt: null,
      deletedAt: null,
    });
  });

  it('maps backend notes into canonical canvas cards', () => {
    const card = hubObjectToCard({
      id: 'obj_1',
      type: 'plain_note',
      x: 120,
      y: 90,
      width: 300,
      height: 190,
      content: { text: 'Backend note' },
    });
    expect(card).toMatchObject({
      id: 'obj_1',
      type: 'note',
      content: 'Backend note',
      position: { x: 120, y: 90 },
    });
  });

  it('preserves server-decorated card identity fields on mapped cards', () => {
    const card = hubObjectToCard({
      id: 'obj_reference',
      type: 'plain_note',
      cardRef: '#4321',
      reference: '#4321',
      referenceLabel: '#4321 Server title',
      title: 'Server title',
      content: { text: 'Backend note' },
    });

    expect(card).toMatchObject({
      id: 'obj_reference',
      type: 'note',
      cardRef: '#4321',
      referenceLabel: '#4321 Server title',
      title: 'Server title',
    });
  });

  it('derives visible labels from current card content while reusing the canonical card ref', () => {
    const card = hubObjectToCard({
      id: 'obj_reference_current',
      type: 'plain_note',
      cardRef: '#9876',
      referenceLabel: '#9876 Old title',
      title: 'Old title',
      content: { title: 'Current title', text: 'Backend note' },
    });

    expect(card?.type).toBe('note');
    if (card?.type !== 'note') return;
    expect(cardReference(card.id)).toBe(sharedCardReference(card.id));
    expect(card.cardRef).toBe('#9876');
    expect(cardReferenceLabel(card)).toBe('#9876 Current title');
  });

  it('preserves backend archive and trash lifecycle on canvas cards', () => {
    expect(
      hubObjectToCard({
        id: 'obj_archived',
        type: 'plain_note',
        createdBy: 'Ilia',
        createdAt: '2026-06-29T09:29:24.000Z',
        updatedAt: '2026-06-29T09:30:24.000Z',
        archivedAt: 1710000000000,
        content: { text: 'Archived note' },
      }),
    ).toMatchObject({
      id: 'obj_archived',
      type: 'note',
      state: 'archived',
      createdBy: 'Ilia',
      createdAt: Date.parse('2026-06-29T09:29:24.000Z'),
      updatedAt: Date.parse('2026-06-29T09:30:24.000Z'),
      archivedAt: 1710000000000,
    });

    expect(
      hubObjectToCard({
        id: 'obj_trashed',
        type: 'plain_note',
        archivedAt: 1710000000000,
        trashedAt: 1710000001000,
        content: { text: 'Trashed note' },
      }),
    ).toMatchObject({
      id: 'obj_trashed',
      type: 'note',
      state: 'trashed',
      archivedAt: 1710000000000,
      trashedAt: 1710000001000,
    });
  });

  it('maps raw hub room lifecycle timestamps into the shared room domain model', () => {
    expect(hubRoomToRoom({
      id: 'room_trashed',
      title: 'Trashed room',
      version: 4,
      state: 'trashed',
      createdAt: '2026-06-29T09:30:24.000Z',
      updatedAt: '2026-06-29T09:31:24.000Z',
      trashedAt: '2026-06-29T09:32:24.000Z',
      deletedAt: null,
    })).toEqual({
      id: 'room_trashed',
      title: 'Trashed room',
      version: 4,
      state: 'trashed',
      createdAt: Date.parse('2026-06-29T09:30:24.000Z'),
      updatedAt: Date.parse('2026-06-29T09:31:24.000Z'),
      trashedAt: Date.parse('2026-06-29T09:32:24.000Z'),
      deletedAt: null,
    });
  });

  it('preserves nullable room lifecycle timestamps from restore/delete hub responses', () => {
    expect(hubRoomToRoom({
      id: 'room_restored',
      title: 'Restored room',
      state: 'active',
      trashedAt: null,
      deletedAt: null,
    })).toEqual({
      id: 'room_restored',
      title: 'Restored room',
      state: 'active',
      createdAt: undefined,
      updatedAt: undefined,
      trashedAt: null,
      deletedAt: null,
    });
  });

  it('normalizes string workspace lifecycle timestamps from raw hub objects', () => {
    expect(
      hubObjectToCard({
        id: 'obj_string_timestamps',
        type: 'plain_note',
        state: 'trashed',
        archivedAt: '1710000000000',
        trashedAt: '1710000001000',
        deletedAt: null,
        content: { text: 'Trashed note with string timestamps' },
      }),
    ).toMatchObject({
      id: 'obj_string_timestamps',
      type: 'note',
      state: 'trashed',
      archivedAt: 1710000000000,
      trashedAt: 1710000001000,
    });
  });

  it('normalizes ISO workspace lifecycle timestamps from raw hub objects', () => {
    expect(
      hubObjectToCard({
        id: 'obj_iso_timestamps',
        type: 'plain_note',
        state: 'trashed',
        archivedAt: '2026-06-29T09:30:24.000Z',
        trashedAt: '2026-06-29T09:32:24.000Z',
        deletedAt: null,
        content: { text: 'Trashed note with ISO timestamps' },
      }),
    ).toMatchObject({
      id: 'obj_iso_timestamps',
      type: 'note',
      state: 'trashed',
      archivedAt: Date.parse('2026-06-29T09:30:24.000Z'),
      trashedAt: Date.parse('2026-06-29T09:32:24.000Z'),
    });
  });

  it('maps explicit backend lifecycle state when timestamp fields are not present', () => {
    expect(
      hubObjectToCard({
        id: 'obj_state_archived',
        type: 'plain_note',
        state: 'archived',
        content: { text: 'Archived by state' },
      }),
    ).toMatchObject({
      id: 'obj_state_archived',
      type: 'note',
      state: 'archived',
    });

    expect(
      hubObjectToCard({
        id: 'obj_state_trashed',
        type: 'plain_note',
        state: 'trashed',
        archivedAt: 1710000000000,
        content: { text: 'Trashed by state' },
      }),
    ).toMatchObject({
      id: 'obj_state_trashed',
      type: 'note',
      state: 'trashed',
      archivedAt: 1710000000000,
    });
  });

  it('treats active lifecycle state and null timestamps as restored cards', () => {
    expect(
      hubObjectToCard({
        id: 'obj_restored',
        type: 'plain_note',
        state: 'active',
        archivedAt: 1710000000000,
        trashedAt: 1710000001000,
        content: { text: 'Restored note' },
      }),
    ).toEqual(expect.objectContaining({
      id: 'obj_restored',
      type: 'note',
      content: 'Restored note',
      state: undefined,
      archivedAt: undefined,
      trashedAt: undefined,
      deletedAt: undefined,
    }));

    expect(hubObjectToCard({
      id: 'obj_cleared',
      type: 'plain_note',
      archivedAt: null,
      trashedAt: null,
      deletedAt: null,
      content: { text: 'Cleared note' },
    })).toMatchObject({
      id: 'obj_cleared',
      type: 'note',
      state: undefined,
      archivedAt: null,
      trashedAt: null,
      deletedAt: null,
    });
  });

  it('preserves explicit nullable card lifecycle timestamps on restored hub objects', () => {
    expect(hubObjectToCard({
      id: 'obj_restored_with_nulls',
      type: 'plain_note',
      state: 'active',
      archivedAt: null,
      trashedAt: null,
      deletedAt: null,
      content: { text: 'Restored note with cleared timestamps' },
    })).toMatchObject({
      id: 'obj_restored_with_nulls',
      type: 'note',
      state: undefined,
      archivedAt: null,
      trashedAt: null,
      deletedAt: null,
    });
  });

  it('does not map permanently deleted backend objects into active canvas cards', () => {
    expect(
      hubObjectToCard({
        id: 'obj_deleted',
        type: 'plain_note',
        state: 'deleted',
        content: { text: 'Deleted note' },
      }),
    ).toBeNull();

    expect(
      hubObjectToCard({
        id: 'obj_deleted_at',
        type: 'plain_note',
        deletedAt: 1710000002000,
        content: { text: 'Deleted by timestamp' },
      }),
    ).toBeNull();
  });

  it('maps durable room events into chat messages', () => {
    expect(
      hubEventsToMessages([
        { id: 'evt_1', type: 'text', payload: { text: 'hello', actorName: 'me' } },
        { id: 'evt_2', type: 'response', payload: { text: 'hi', actorName: 'Koa' } },
      ]),
    ).toEqual([
      expect.objectContaining({ id: 'evt_1', authorId: 'me', text: 'hello' }),
      expect.objectContaining({ id: 'evt_2', authorId: 'Koa', text: 'hi' }),
    ]);
  });

  it('maps durable agent status events into system timeline messages', () => {
    expect(
      hubEventsToMessages([
        {
          id: 'evt_status',
          type: 'agent_status',
          payload: {
            participantName: 'Codex',
            bridgeStatus: 'thinking',
            busy: true,
            queueLength: 2,
          },
        },
      ]),
    ).toEqual([
      expect.objectContaining({
        id: 'evt_status',
        authorId: 'system',
        text: 'Codex thinking · busy · queue 2',
        tags: ['system', 'agent-status'],
      }),
    ]);
  });

  it('maps durable room-owned voice replies as assistant messages with typed voice metadata', () => {
    const event = {
      id: 'evt_voice_response',
      type: 'response',
      payload: {
        text: 'spoken reply',
        actorName: 'Hermes',
        source: 'room_voice',
        voice: {
          mode: 'browser_tts',
          engine: 'kokoro-browser',
          synthesis: 'browser',
          language: 'en-US',
          voice: 'browser:Alex',
          voiceURI: 'Alex',
          voiceName: 'Alex',
          localService: true,
          providerLatencyMs: 12,
        },
      },
    } satisfies HubRoomEvent;

    expect(hubEventsToMessages([event])).toEqual([
      expect.objectContaining({
        id: 'evt_voice_response',
        authorId: 'Hermes',
        text: 'spoken reply',
        source: 'room_voice',
        voice: {
          mode: 'browser_tts',
          engine: 'kokoro-browser',
          synthesis: 'browser',
          language: 'en-US',
          voice: 'browser:Alex',
          voiceURI: 'Alex',
          voiceName: 'Alex',
          localService: true,
          providerLatencyMs: 12,
        },
      }),
    ]);
  });

  it('infers room-owned voice source for durable browser TTS replies without legacy source metadata', () => {
    const event = {
      id: 'evt_voice_response_legacy',
      type: 'response',
      payload: {
        text: 'spoken reply',
        actorName: 'Hermes',
        voice: {
          mode: 'browser_tts',
          engine: 'kokoro-browser',
          synthesis: 'browser',
        },
      },
    } satisfies HubRoomEvent;

    expect(hubEventsToMessages([event])).toEqual([
      expect.objectContaining({
        id: 'evt_voice_response_legacy',
        authorId: 'Hermes',
        text: 'spoken reply',
        source: 'room_voice',
        voice: {
          mode: 'browser_tts',
          engine: 'kokoro-browser',
          synthesis: 'browser',
        },
      }),
    ]);
  });

  it('folds streaming response deltas into one visible message', () => {
    const started = applyRealtimeEvent([], { type: 'response_start', turnId: 'turn_1', actorName: 'Koa' });
    const first = applyRealtimeEvent(started, { type: 'response_delta', turnId: 'turn_1', delta: 'hel' });
    const second = applyRealtimeEvent(first, { type: 'response_delta', turnId: 'turn_1', delta: 'lo' });
    expect(second).toEqual([expect.objectContaining({ id: 'turn_1', text: 'hello' })]);
  });

  it('preserves realtime room-owned browser TTS metadata on response_done messages', () => {
    expect(applyRealtimeEvent([], {
      type: 'response_done',
      turnId: 'turn_voice_reply',
      text: 'spoken reply',
      actorName: 'Hermes',
      source: 'room_voice',
      voice: {
        mode: 'browser_tts',
        engine: 'kokoro-browser',
        synthesis: 'browser',
        voiceURI: 'Alex',
        voiceName: 'Alex Browser',
        localService: true,
      },
      roomId: 'room_test',
    })).toEqual([
      expect.objectContaining({
        id: 'turn_voice_reply',
        authorId: 'Hermes',
        text: 'spoken reply',
        source: 'room_voice',
        voice: {
          mode: 'browser_tts',
          engine: 'kokoro-browser',
          synthesis: 'browser',
          voiceURI: 'Alex',
          voiceName: 'Alex Browser',
          localService: true,
        },
      }),
    ]);
  });

  it('maps live STT partials from the backend voice stream into one draft message', () => {
    const partial = applyRealtimeEvent([], {
      type: 'stt_partial',
      turnId: 'voice_turn_1',
      partialText: 'parking level',
      role: 'user',
      actorName: 'me',
      source: 'stt',
      final: false,
      roomId: 'room_test',
    });
    const updated = applyRealtimeEvent(partial, {
      type: 'stt_partial',
      payload: {
        turn_id: 'voice_turn_1',
        partial: 'parking level seven',
        actorName: 'me',
      },
      role: 'user',
      source: 'stt',
      final: false,
      roomId: 'room_test',
    });

    expect(updated).toEqual([
      expect.objectContaining({
        id: 'voice_turn_1',
        authorId: 'me',
        text: 'parking level seven...',
      }),
    ]);
  });

  it('keeps backend TTS stream events typed and out of the text timeline', () => {
    const existing = [{ id: 'm1', authorId: 'Hermes', text: 'hello', ts: 1 }];
    expect(applyRealtimeEvent(existing, {
      type: 'tts_chunk',
      turnId: 'turn_1',
      text: 'hello',
      chunkIndex: 0,
      chunkCount: 1,
      final: true,
      role: 'assistant',
      actorName: 'Hermes',
      source: 'room_voice',
      engine: 'kokoro-browser',
      synthesis: 'browser',
      roomId: 'room_test',
    })).toBe(existing);
  });

  it('normalizes shared STT hub events into voice stream events', () => {
    expect(hubEventToVoiceStreamEvent({
      type: 'stt_done',
      turnId: 'voice_turn_1',
      text: 'parking level seven',
      actorName: 'me',
      mode: 'dictation',
      source: 'stt',
      stt: { provider: 'test', model: 'mock-stt' },
    })).toEqual({
      type: 'stt_done',
      turnId: 'voice_turn_1',
      actorName: 'me',
      mode: 'dictation',
      text: 'parking level seven',
      final: true,
      source: 'stt',
      stt: { provider: 'test', model: 'mock-stt' },
    });
  });

  it('normalizes STT start and stop activity aliases into the shared voice activity model', () => {
    expect(hubEventToVoiceActivity({
      type: 'stt_start',
      turnId: 'voice_turn_1',
      actorName: 'me',
      voiceMode: 'hands-free',
      reason: 'manual-start',
    }, 1710000000000)).toEqual({
      type: 'stt_start',
      turnId: 'voice_turn_1',
      actorName: 'me',
      mode: 'hands-free',
      reason: 'manual-start',
      ts: 1710000000000,
    });

    expect(hubEventToVoiceActivity({
      type: 'stt_stop',
      payload: {
        turn_id: 'voice_turn_payload',
        actorName: 'Browser mic',
        mode: 'dictation',
        reason: 'manual-stop',
      },
    }, 1710000000100)).toEqual({
      type: 'stt_stop',
      turnId: 'voice_turn_payload',
      actorName: 'Browser mic',
      mode: 'dictation',
      reason: 'manual-stop',
      ts: 1710000000100,
    });
  });

  it('does not normalize incomplete or non-activity events into voice activity', () => {
    expect(hubEventToVoiceActivity({
      type: 'stt_start',
      actorName: 'me',
    })).toBeNull();
    expect(hubEventToVoiceActivity({
      type: 'stt_done',
      turnId: 'voice_turn_1',
      text: 'done',
    })).toBeNull();
  });

  it('does not normalize non-voice hub events into voice stream events', () => {
    expect(hubEventToVoiceStreamEvent({
      type: 'text',
      turnId: 'turn_text',
      text: 'hello',
      actorName: 'me',
    })).toBeNull();
    expect(hubEventToVoiceStreamEvent({
      type: 'response_delta',
      turnId: 'turn_response',
      delta: 'hello',
      actorName: 'Hermes',
    })).toBeNull();
  });

  it('normalizes persisted STT event payload aliases into voice stream events', () => {
    expect(hubEventToVoiceStreamEvent({
      type: 'stt_start',
      payload: {
        turn_id: 'voice_turn_payload',
        actorName: 'me',
        mode: 'hands-free',
        source: 'stt',
        reason: 'manual-start',
        stt: { provider: 'client' },
      },
    })).toEqual({
      type: 'stt_start',
      turnId: 'voice_turn_payload',
      actorName: 'me',
      mode: 'hands-free',
      reason: 'manual-start',
      final: undefined,
      source: 'stt',
      stt: { provider: 'client' },
    });
  });

  it('normalizes STT activity stream events with shared activity defaults', () => {
    expect(hubEventToVoiceStreamEvent({
      type: 'stt_stop',
      payload: {
        turn_id: 'voice_turn_stop',
        reason: 'silence-timeout',
      },
    })).toEqual({
      type: 'stt_stop',
      turnId: 'voice_turn_stop',
      actorName: 'Voice User',
      mode: 'dictation',
      reason: 'silence-timeout',
      final: undefined,
      source: undefined,
      stt: undefined,
    });
  });

  it('normalizes STT text and final aliases from live and persisted hub events', () => {
    expect(hubEventToVoiceStreamEvent({
      type: 'stt_done',
      turn_id: 'voice_turn_aliases',
      actorName: 'me',
      voiceMode: 'hands-free',
      finalText: 'hands free transcript',
      done: true,
      source: 'stt',
    })).toEqual({
      type: 'stt_done',
      turnId: 'voice_turn_aliases',
      actorName: 'me',
      mode: 'hands-free',
      text: 'hands free transcript',
      final: true,
      source: 'stt',
      stt: undefined,
    });

    expect(hubEventToVoiceStreamEvent({
      type: 'stt_partial',
      payload: {
        turnId: 'voice_turn_payload_aliases',
        actorName: 'me',
        voiceMode: 'dictation',
        partialText: 'draft transcript',
        isFinal: false,
        source: 'stt',
      },
    })).toEqual({
      type: 'stt_partial',
      turnId: 'voice_turn_payload_aliases',
      actorName: 'me',
      mode: 'dictation',
      text: 'draft transcript',
      final: false,
      source: 'stt',
      stt: undefined,
    });
  });

  it('normalizes raw STT provider metadata into the shared domain model', () => {
    expect(hubEventToVoiceStreamEvent({
      type: 'stt_done',
      turnId: 'voice_turn_stt_metadata',
      text: 'metadata transcript',
      source: 'stt',
      payload: {
        stt: {
          provider: 'payload-provider',
          model: 'payload-model',
          language: 'en',
          duration: '1.2',
          confidence: 0.85,
        },
      },
      stt: {
        provider: 'client',
        model: 'browser-speech',
        language: 'en-US',
        duration: '1.75',
        vad: 'complete',
      },
    })).toEqual({
      type: 'stt_done',
      turnId: 'voice_turn_stt_metadata',
      actorName: undefined,
      mode: undefined,
      text: 'metadata transcript',
      final: true,
      source: 'stt',
      stt: {
        provider: 'client',
        model: 'browser-speech',
        language: 'en-US',
        duration: 1.75,
        confidence: 0.85,
        vad: 'complete',
      },
    });
  });

  it('drops invalid known STT metadata while preserving provider-specific fields', () => {
    expect(hubEventToVoiceStreamEvent({
      type: 'stt_partial',
      turnId: 'voice_turn_invalid_stt_metadata',
      partialText: 'partial transcript',
      stt: {
        provider: '',
        model: '',
        language: '',
        duration: 'not-a-number',
        clientSampleRate: 48000,
      },
    })).toEqual({
      type: 'stt_partial',
      turnId: 'voice_turn_invalid_stt_metadata',
      actorName: undefined,
      mode: undefined,
      text: 'partial transcript',
      final: undefined,
      source: undefined,
      stt: {
        clientSampleRate: 48000,
      },
    });
  });

  it('normalizes shared TTS hub events into voice stream metadata', () => {
    const event = {
      type: 'tts_chunk',
      turnId: 'turn_1',
      text: 'hello',
      actorName: 'Hermes',
      source: 'room_voice',
      engine: 'kokoro-browser',
      synthesis: 'browser',
      language: 'en-US',
      voice: 'browser:Alex',
      chunkIndex: 1,
      chunkCount: 3,
      final: false,
    } satisfies HubVoiceStreamEvent;

    expect(hubEventToVoiceStreamEvent(event)).toEqual({
      type: 'tts_chunk',
      turnId: 'turn_1',
      actorName: 'Hermes',
      text: 'hello',
      final: false,
      source: 'room_voice',
      tts: {
        engine: 'kokoro-browser',
        synthesis: 'browser',
        language: 'en-US',
        voice: 'browser:Alex',
        chunkIndex: 1,
        chunkCount: 3,
      },
    });
  });

  it('keeps raw hub voice stream aliases distinct from normalized domain stream events', () => {
    const event = {
      type: 'tts_chunk',
      payload: {
        turn_id: 'turn_raw_aliases',
        actorName: 'Hermes',
        chunk: 'raw alias chunk',
        source: 'room_voice',
        tts: {
          synthesis: 'browser',
          chunkIndex: '2',
          chunkCount: '4',
          chars: '18',
        },
      },
    } satisfies HubVoiceStreamEvent;

    expect(event.payload?.tts?.chunkIndex).toBe('2');
    expect(hubEventToVoiceStreamEvent(event)).toEqual({
      type: 'tts_chunk',
      turnId: 'turn_raw_aliases',
      actorName: 'Hermes',
      text: 'raw alias chunk',
      final: undefined,
      source: 'room_voice',
      tts: {
        synthesis: 'browser',
        chunkIndex: 2,
        chunkCount: 4,
        chars: 18,
      },
    });
  });

  it('normalizes snake_case browser TTS aliases from raw hub stream events', () => {
    expect(hubEventToVoiceStreamEvent({
      type: 'tts_chunk',
      payload: {
        turn_id: 'turn_snake_tts',
        actorName: 'Hermes',
        chunk: 'snake alias chunk',
        source: 'room_voice',
        voice_uri: 'Alex',
        voice_name: 'Alex Browser',
        local_service: true,
        chunk_index: '1',
        chunk_count: '2',
        tts: {
          engine: 'kokoro-browser',
          synthesis: 'browser',
          voice_uri: 'Nested Alex',
          voice_name: 'Nested Alex Browser',
          local_service: false,
          chunk_index: '3',
          chunk_count: '4',
        },
      },
    })).toEqual({
      type: 'tts_chunk',
      turnId: 'turn_snake_tts',
      actorName: 'Hermes',
      text: 'snake alias chunk',
      final: undefined,
      source: 'room_voice',
      tts: {
        engine: 'kokoro-browser',
        synthesis: 'browser',
        voiceURI: 'Alex',
        voiceName: 'Alex Browser',
        localService: true,
        chunkIndex: 1,
        chunkCount: 2,
      },
    });
  });

  it('normalizes snake_case browser TTS aliases on durable room-owned voice replies', () => {
    const event = {
      id: 'evt_voice_response_snake',
      type: 'response',
      payload: {
        text: 'spoken reply',
        actorName: 'Hermes',
        voice: {
          mode: 'browser_tts',
          engine: 'kokoro-browser',
          synthesis: 'browser',
          voice_uri: 'Alex',
          voice_name: 'Alex Browser',
          local_service: true,
        },
      },
    } satisfies HubRoomEvent;

    expect(hubEventsToMessages([event])).toEqual([
      expect.objectContaining({
        id: 'evt_voice_response_snake',
        authorId: 'Hermes',
        source: 'room_voice',
        voice: {
          mode: 'browser_tts',
          engine: 'kokoro-browser',
          synthesis: 'browser',
          voiceURI: 'Alex',
          voiceName: 'Alex Browser',
          localService: true,
        },
      }),
    ]);
  });

  it('normalizes typed durable and realtime browser voice reply events consistently', () => {
    const durable = {
      id: 'evt_voice_response_typed',
      type: 'response',
      payload: {
        text: 'typed spoken reply',
        actorName: 'Hermes',
        voice: {
          mode: 'browser_tts',
          engine: 'kokoro-browser',
          synthesis: 'browser',
          voice_uri: 'Alex',
          voice_name: 'Alex Browser',
          local_service: true,
        },
      },
    } satisfies HubRoomMessageEvent;
    const realtime = {
      type: 'response_done',
      turnId: 'turn_voice_response_typed',
      text: 'typed spoken reply',
      actorName: 'Hermes',
      voice: {
        mode: 'browser_tts',
        engine: 'kokoro-browser',
        synthesis: 'browser',
        voice_uri: 'Alex',
        voice_name: 'Alex Browser',
        local_service: true,
      },
    } satisfies HubRoomMessageEvent;

    expect(hubEventsToMessages([durable])).toEqual([
      expect.objectContaining({
        id: 'evt_voice_response_typed',
        authorId: 'Hermes',
        source: 'room_voice',
        voice: {
          mode: 'browser_tts',
          engine: 'kokoro-browser',
          synthesis: 'browser',
          voiceURI: 'Alex',
          voiceName: 'Alex Browser',
          localService: true,
        },
      }),
    ]);
    expect(applyRealtimeEvent([], realtime)).toEqual([
      expect.objectContaining({
        id: 'turn_voice_response_typed',
        authorId: 'Hermes',
        source: 'room_voice',
        voice: {
          mode: 'browser_tts',
          engine: 'kokoro-browser',
          synthesis: 'browser',
          voiceURI: 'Alex',
          voiceName: 'Alex Browser',
          localService: true,
        },
      }),
    ]);
  });

  it('normalizes persisted TTS payload metadata into voice stream events', () => {
    expect(hubEventToVoiceStreamEvent({
      type: 'tts_done',
      payload: {
        turnId: 'turn_payload',
        actorName: 'Hermes',
        delta: 'done',
        source: 'room_voice',
        engine: 'kokoro-browser',
        synthesis: 'browser',
        language: 'ru',
        voice: 'browser:Milena',
        chunkCount: '2',
        chars: '9',
      },
    })).toEqual({
      type: 'tts_done',
      turnId: 'turn_payload',
      actorName: 'Hermes',
      text: 'done',
      final: true,
      source: 'room_voice',
      tts: {
        engine: 'kokoro-browser',
        synthesis: 'browser',
        language: 'ru',
        voice: 'browser:Milena',
        chunkCount: 2,
        chars: 9,
      },
    });
  });

  it('normalizes top-level browser TTS synthesis metadata into voice stream events', () => {
    expect(hubEventToVoiceStreamEvent({
      type: 'tts_start',
      turnId: 'turn_browser_top_level',
      actorName: 'Hermes',
      source: 'room_voice',
      engine: 'kokoro-browser',
      synthesis: 'browser',
      language: 'en-US',
      voice: 'browser:Alex',
      voiceURI: 'Alex',
      voiceName: 'Alex',
      localService: false,
    })).toEqual({
      type: 'tts_start',
      turnId: 'turn_browser_top_level',
      actorName: 'Hermes',
      text: undefined,
      final: undefined,
      source: 'room_voice',
      tts: {
        engine: 'kokoro-browser',
        synthesis: 'browser',
        language: 'en-US',
        voice: 'browser:Alex',
        voiceURI: 'Alex',
        voiceName: 'Alex',
        localService: false,
      },
    });
  });

  it('preserves browser synthesis metadata from nested TTS payloads', () => {
    expect(hubEventToVoiceStreamEvent({
      type: 'tts_start',
      payload: {
        turnId: 'turn_browser_voice',
        actorName: 'Hermes',
        source: 'room_voice',
        tts: {
          engine: 'kokoro-browser',
          synthesis: 'browser',
          language: 'en-US',
          voice: 'browser:Alex',
          voiceURI: 'Alex',
          voiceName: 'Alex',
          localService: true,
        },
      },
    })).toEqual({
      type: 'tts_start',
      turnId: 'turn_browser_voice',
      actorName: 'Hermes',
      text: undefined,
      final: undefined,
      source: 'room_voice',
      tts: {
        engine: 'kokoro-browser',
        synthesis: 'browser',
        language: 'en-US',
        voice: 'browser:Alex',
        voiceURI: 'Alex',
        voiceName: 'Alex',
        localService: true,
      },
    });
  });

  it('normalizes nested TTS metadata numbers into the shared domain model', () => {
    const event = {
      type: 'tts_chunk',
      payload: {
        turnId: 'turn_nested_numbers',
        actorName: 'Hermes',
        chunk: 'nested chunk',
        source: 'room_voice',
        tts: {
          engine: 'kokoro-browser',
          synthesis: 'browser',
          language: 'en-US',
          voice: 'browser:Alex',
          chunkIndex: '1',
          chunkCount: '3',
          chars: '12',
        },
      },
    } as unknown as HubRoomEvent;

    expect(hubEventToVoiceStreamEvent(event)).toEqual({
      type: 'tts_chunk',
      turnId: 'turn_nested_numbers',
      actorName: 'Hermes',
      text: 'nested chunk',
      final: undefined,
      source: 'room_voice',
      tts: {
        engine: 'kokoro-browser',
        synthesis: 'browser',
        language: 'en-US',
        voice: 'browser:Alex',
        chunkIndex: 1,
        chunkCount: 3,
        chars: 12,
      },
    });
  });

  it('preserves provider-specific nested TTS metadata while normalizing known fields', () => {
    expect(hubEventToVoiceStreamEvent({
      type: 'tts_chunk',
      turnId: 'turn_provider_metadata',
      actorName: 'Hermes',
      text: 'provider chunk',
      source: 'room_voice',
      tts: {
        engine: 'kokoro-browser',
        synthesis: 'browser',
        chunkIndex: '2',
        chunkCount: '5',
        speed: 1.1,
        providerLatencyMs: 42,
      },
    })).toEqual({
      type: 'tts_chunk',
      turnId: 'turn_provider_metadata',
      actorName: 'Hermes',
      text: 'provider chunk',
      final: undefined,
      source: 'room_voice',
      tts: {
        engine: 'kokoro-browser',
        synthesis: 'browser',
        chunkIndex: 2,
        chunkCount: 5,
        speed: 1.1,
        providerLatencyMs: 42,
      },
    });
  });

  it('does not leak invalid known nested TTS aliases into typed metadata', () => {
    expect(hubEventToVoiceStreamEvent({
      type: 'tts_chunk',
      turnId: 'turn_invalid_known_metadata',
      text: 'provider chunk',
      tts: {
        chunkIndex: 'not-a-number',
        chunkCount: 'also-not-a-number',
        speed: 0.9,
      },
    })).toEqual({
      type: 'tts_chunk',
      turnId: 'turn_invalid_known_metadata',
      actorName: undefined,
      text: 'provider chunk',
      final: undefined,
      source: undefined,
      tts: {
        speed: 0.9,
      },
    });
  });

  it('lets top-level hub TTS fields override nested metadata aliases', () => {
    expect(hubEventToVoiceStreamEvent({
      type: 'tts_done',
      turnId: 'turn_override',
      actorName: 'Hermes',
      source: 'room_voice',
      chunkCount: 4,
      chars: 44,
      tts: {
        chunkCount: 2,
        chars: 22,
        voiceName: 'Nested Voice',
      },
      voiceName: 'Top Level Voice',
    })).toEqual({
      type: 'tts_done',
      turnId: 'turn_override',
      actorName: 'Hermes',
      text: undefined,
      final: true,
      source: 'room_voice',
      tts: {
        chunkCount: 4,
        chars: 44,
        voiceName: 'Top Level Voice',
      },
    });
  });

  it('normalizes TTS chunk text and completion aliases from hub events', () => {
    expect(hubEventToVoiceStreamEvent({
      type: 'tts_chunk',
      turnId: 'turn_aliases',
      chunk: 'hello from chunk alias',
      done: true,
      actorName: 'Hermes',
      source: 'room_voice',
      engine: 'kokoro-browser',
      synthesis: 'browser',
      chars: 22,
    })).toEqual({
      type: 'tts_chunk',
      turnId: 'turn_aliases',
      actorName: 'Hermes',
      text: 'hello from chunk alias',
      final: true,
      source: 'room_voice',
      tts: {
        engine: 'kokoro-browser',
        synthesis: 'browser',
        chars: 22,
      },
    });

    expect(hubEventToVoiceStreamEvent({
      type: 'tts_done',
      payload: {
        turn_id: 'turn_payload_aliases',
        actorName: 'Hermes',
        chunk: 'done from payload chunk',
        done: true,
        source: 'room_voice',
        engine: 'kokoro-browser',
        synthesis: 'browser',
        chars: '23',
      },
    })).toEqual({
      type: 'tts_done',
      turnId: 'turn_payload_aliases',
      actorName: 'Hermes',
      text: 'done from payload chunk',
      final: true,
      source: 'room_voice',
      tts: {
        engine: 'kokoro-browser',
        synthesis: 'browser',
        chars: 23,
      },
    });
  });

  it('maps R2-backed documents into PDF cards with a retrievable content URL', () => {
    const card = hubObjectToCard({
      id: 'obj_pdf',
      type: 'pdf',
      metadata: { viewerMode: 'open', refreshedAt: '2026-06-29T00:00:00.000Z' },
      content: {
        storage: 'r2',
        r2Key: 'agent-workspace/users/u/rooms/r/objects/brief.pdf',
        filename: 'brief.pdf',
        contentUrl: '/api/rooms/r/objects/obj_pdf/content',
        sizeBytes: 128,
      },
    });
    expect(card).toMatchObject({
      id: 'obj_pdf',
      type: 'pdf',
      filename: 'brief.pdf',
      storage: 'r2',
      contentUrl: '/api/rooms/r/objects/obj_pdf/content',
      sizeBytes: 128,
      viewMode: 'open',
      metadata: { viewerMode: 'open', refreshedAt: '2026-06-29T00:00:00.000Z' },
    });
  });

  it('ignores unknown card viewer modes while preserving workspace metadata', () => {
    const card = hubObjectToCard({
      id: 'obj_pdf_invalid_viewer',
      type: 'pdf',
      metadata: { viewerMode: 'maximized' } as unknown as HubWorkspaceObject['metadata'],
      content: {
        filename: 'brief.pdf',
        sizeBytes: 128,
      },
    });

    expect(card).toMatchObject({
      id: 'obj_pdf_invalid_viewer',
      type: 'pdf',
      metadata: { viewerMode: 'maximized' },
    });
    expect(card?.viewMode).toBeUndefined();
  });

  it('preserves shared document citation anchors from backend PDF objects', () => {
    const card = hubObjectToCard({
      id: 'obj_pdf_cited',
      type: 'pdf',
      content: {
        filename: 'brief.pdf',
        sizeBytes: 128,
        citations: [
          {
            kind: 'document_citation',
            objectId: 'obj_pdf_cited',
            cardRef: '#1234',
            filename: 'brief.pdf',
            excerpt: 'important paragraph',
            anchor: { type: 'pdf-page', page: 3 },
          },
          {
            kind: 'document_citation',
            object_id: 'obj_pdf_cited',
            card_ref: '#1234',
            content_type: 'application/pdf',
            excerpt: 'line citation',
            anchor: {
              type: 'line-range',
              start_line: 10,
              end_line: 12,
              block_id: 'section-1',
              heading_path: ['Overview'],
            },
            storage_key: 'must-not-map',
          },
          {
            kind: 'document_citation',
            objectId: 'obj_pdf_cited',
            card_ref: '1234',
            excerpt: 'unresolvable reference',
            anchor: { type: 'pdf-page', page: 4 },
          },
          { page: 7, byAgent: 'Koa', quote: 'legacy citation' },
          { kind: 'document_citation', objectId: '', excerpt: '', anchor: { type: 'pdf-page' } },
        ],
      },
    });

    expect(card).toMatchObject({
      id: 'obj_pdf_cited',
      type: 'pdf',
      citations: [
        {
          kind: 'document_citation',
          objectId: 'obj_pdf_cited',
          cardRef: '#1234',
          excerpt: 'important paragraph',
          anchor: { type: 'pdf-page', page: 3 },
        },
        {
          kind: 'document_citation',
          objectId: 'obj_pdf_cited',
          cardRef: '#1234',
          contentType: 'application/pdf',
          excerpt: 'line citation',
          anchor: {
            type: 'line-range',
            startLine: 10,
            endLine: 12,
            blockId: 'section-1',
            headingPath: ['Overview'],
          },
        },
        {
          kind: 'document_citation',
          objectId: 'obj_pdf_cited',
          excerpt: 'unresolvable reference',
          anchor: { type: 'pdf-page', page: 4 },
        },
        { page: 7, byAgent: 'Koa', quote: 'legacy citation' },
      ],
    });
    expect(card?.type).toBe('pdf');
    if (card?.type !== 'pdf') return;
    expect(card.citations?.some((citation) => 'storage_key' in citation)).toBe(false);
  });

  it('maps generic file objects into file cards, not pdf cards, preserving safe metadata', () => {
    const card = hubObjectToCard({
      id: 'obj_file',
      type: 'file',
      content: {
        storage: 'r2',
        r2Key: 'agent-workspace/users/u/rooms/r/objects/data.csv',
        filename: 'data.csv',
        contentType: 'text/csv',
        contentUrl: '/api/rooms/r/objects/obj_file/content',
        sizeBytes: 2048,
      },
    });
    expect(card).toMatchObject({
      id: 'obj_file',
      type: 'file',
      filename: 'data.csv',
      contentType: 'text/csv',
      sizeBytes: 2048,
      contentUrl: '/api/rooms/r/objects/obj_file/content',
      storage: 'r2',
    });
    expect(card?.type).toBe('file');
  });

  it('maps snake_case room-owned file metadata aliases into the shared card model', () => {
    const card = hubObjectToCard({
      id: 'obj_file_aliases',
      type: 'file',
      content: {
        storage: 'r2',
        storage_key: 'agent-workspace/users/u/rooms/r/objects/report.txt',
        file_name: 'report.txt',
        content_type: 'text/plain',
        content_url: '/api/rooms/r/objects/obj_file_aliases/content',
        size_bytes: 99,
      },
    });
    expect(card).toMatchObject({
      id: 'obj_file_aliases',
      type: 'file',
      filename: 'report.txt',
      contentType: 'text/plain',
      sizeBytes: 99,
      contentUrl: '/api/rooms/r/objects/obj_file_aliases/content',
      storage: 'r2',
    });
    expect(card).not.toHaveProperty('storage_key');
  });

  it('normalizes file content read/download URL aliases into the canonical card content URL', () => {
    expect(hubObjectToCard({
      id: 'obj_file_read_url',
      type: 'file',
      content: {
        filename: 'signed-read.txt',
        read_url: '/api/rooms/r/objects/obj_file_read_url/content',
        sizeBytes: 42,
      },
    })).toMatchObject({
      id: 'obj_file_read_url',
      type: 'file',
      filename: 'signed-read.txt',
      contentUrl: '/api/rooms/r/objects/obj_file_read_url/content',
      sizeBytes: 42,
    });

    expect(hubObjectToCard({
      id: 'obj_image_download_url',
      type: 'image',
      content: {
        filename: 'preview.png',
        downloadUrl: '/api/rooms/r/objects/obj_image_download_url/content',
        contentType: 'image/png',
      },
    })).toMatchObject({
      id: 'obj_image_download_url',
      type: 'image',
      filename: 'preview.png',
      src: '/api/rooms/r/objects/obj_image_download_url/content',
      contentUrl: '/api/rooms/r/objects/obj_image_download_url/content',
      contentType: 'image/png',
    });
  });

  it('falls back to safe defaults for file objects with sparse metadata', () => {
    const card = hubObjectToCard({
      id: 'obj_file_min',
      type: 'file',
      summary: 'Quarterly export',
      content: {},
    });
    expect(card).toMatchObject({
      id: 'obj_file_min',
      type: 'file',
      filename: 'Quarterly export',
      contentType: 'application/octet-stream',
      sizeBytes: 0,
    });
  });

  it('maps R2-backed image objects into image cards with retrievable previews', () => {
    const card = hubObjectToCard({
      id: 'obj_image',
      type: 'image',
      content: {
        storage: 'r2',
        filename: 'sketch.png',
        contentType: 'image/png',
        pixel_url: '/api/rooms/r/objects/obj_image/content',
        sizeBytes: 512000,
        alt: 'Whiteboard sketch',
      },
    });
    expect(card).toMatchObject({
      id: 'obj_image',
      type: 'image',
      src: '/api/rooms/r/objects/obj_image/content',
      contentUrl: '/api/rooms/r/objects/obj_image/content',
      filename: 'sketch.png',
      contentType: 'image/png',
      storage: 'r2',
      sizeBytes: 512000,
      alt: 'Whiteboard sketch',
    });
  });

  it('maps R2-backed audio objects into playable voice clip cards', () => {
    const card = hubObjectToCard({
      id: 'obj_voice',
      type: 'voice_clip',
      content: {
        storage: 'r2',
        filename: 'walk-note.webm',
        contentType: 'audio/webm',
        contentUrl: '/api/rooms/r/objects/obj_voice/content',
        durationMs: 73500,
        transcript: 'remember the parking level',
      },
    });
    expect(card).toMatchObject({
      id: 'obj_voice',
      type: 'voice-clip',
      filename: 'walk-note.webm',
      storage: 'r2',
      contentType: 'audio/webm',
      src: '/api/rooms/r/objects/obj_voice/content',
      durationMs: 73500,
      transcript: 'remember the parking level',
    });
  });

  it('maps legacy audio backend objects into the shared voice clip card model', () => {
    const card = hubObjectToCard({
      id: 'obj_audio_alias',
      type: 'audio',
      content: {
        storage: 'r2',
        filename: 'voice-note.ogg',
        content_type: 'audio/ogg',
        content_url: '/api/rooms/r/objects/obj_audio_alias/content',
        duration_ms: 1200,
        transcript: 'legacy audio alias',
      },
    } satisfies HubWorkspaceObject);

    expect(card).toMatchObject({
      id: 'obj_audio_alias',
      type: 'voice-clip',
      filename: 'voice-note.ogg',
      contentType: 'audio/ogg',
      contentUrl: '/api/rooms/r/objects/obj_audio_alias/content',
      src: '/api/rooms/r/objects/obj_audio_alias/content',
      durationMs: 1200,
      transcript: 'legacy audio alias',
    });
  });

  it('preserves rich server-side link preview metadata for cards', () => {
    const card = hubObjectToCard({
      id: 'obj_link',
      type: 'link',
      content: {
        url: 'https://example.com/article',
        title: 'Example article',
        description: 'Resolved metadata',
        image: 'https://example.com/og.png',
        favicon: 'https://example.com/favicon.ico',
        siteName: 'Example',
        resolvedBy: 'server',
      },
    });
    expect(card).toMatchObject({
      id: 'obj_link',
      type: 'link',
      title: 'Example article',
      image: 'https://example.com/og.png',
      favicon: 'https://example.com/favicon.ico',
      siteName: 'Example',
      domain: 'Example',
      resolvedBy: 'server',
    });
  });

  it('normalizes editable link URLs and rejects unsafe schemes', () => {
    expect(normalizeLinkUrl('https://example.com/article')).toBe('https://example.com/article');
    // A bare host is upgraded to https rather than rejected.
    expect(normalizeLinkUrl('news.ycombinator.com')).toBe('https://news.ycombinator.com/');
    expect(normalizeLinkUrl('  http://localhost:3000/path  ')).toBe('http://localhost:3000/path');
    // Empty and unsafe/non-http(s) schemes never persist.
    expect(normalizeLinkUrl('')).toBeNull();
    expect(normalizeLinkUrl('   ')).toBeNull();
    expect(normalizeLinkUrl('javascript:alert(1)')).toBeNull();
    expect(normalizeLinkUrl('data:text/html,<script>x</script>')).toBeNull();
    expect(normalizeLinkUrl('mailto:nobody@example.com')).toBeNull();
  });

  it('creates backend object inputs without inline file bytes', () => {
    expect(cardTypeToHubObject('pdf', { x: 10, y: 20 })).toEqual(
      expect.objectContaining({
        type: 'pdf',
        x: 10,
        y: 20,
        content: expect.not.objectContaining({ dataUrl: expect.anything() }),
      }),
    );
  });

  it('creates generic file backend object inputs instead of falling through to widgets', () => {
    expect(cardTypeToHubObject('file', { x: 11.4, y: 20.6 })).toEqual(
      expect.objectContaining({
        type: 'file',
        x: 11,
        y: 21,
        content: expect.objectContaining({
          filename: 'generic-upload.bin',
          contentType: 'application/octet-stream',
          sizeBytes: 0,
        }),
      }),
    );
  });
});
