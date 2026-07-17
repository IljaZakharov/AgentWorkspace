import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  deleteRoom,
  fetchLinkPreview,
  loadRoomHistory,
  rememberRoomAccess,
  roomLifecyclePatch,
  sendRoomMessage,
  sendSttChunk,
  sendTtsChunk,
  sendVoiceReply,
  splitRoomMessageText,
  updateRoom,
  updateWorkspaceObject,
  updateWorkspaceObjectLifecycle,
  workspaceObjectLifecyclePatch,
} from '@/lib/hubClient';
import type {
  HubRoomEvent,
  HubRoomDeletedEvent,
  HubSttChunkInput,
  HubSttChunkResponse,
  HubTtsChunkInput,
  HubTtsChunkResponse,
  HubTtsStreamAck,
  HubTtsStreamAckType,
  HubVoiceReplyInput,
  HubVoiceReplyResponse,
  HubWorkspaceObjectEvent,
  HubWorkspaceObjectLifecyclePatch,
} from '@/types/hub';
import type { HubRoom, HubRoomPatch } from '@/types/hub';

class MemoryStorage implements Storage {
  private values = new Map<string, string>();

  get length() {
    return this.values.size;
  }

  clear() {
    this.values.clear();
  }

  getItem(key: string) {
    return this.values.get(key) ?? null;
  }

  key(index: number) {
    return Array.from(this.values.keys())[index] ?? null;
  }

  removeItem(key: string) {
    this.values.delete(key);
  }

  setItem(key: string, value: string) {
    this.values.set(key, value);
  }
}

describe('hubClient message chunking', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('splits oversized room messages on readable boundaries', () => {
    const text = 'First sentence. Second sentence. Third sentence.';
    expect(splitRoomMessageText(text, 26)).toEqual([
      'First sentence.',
      'Second sentence.',
      'Third sentence.',
    ]);
  });

  it('hard-splits long unbroken text under the byte limit', () => {
    const chunks = splitRoomMessageText('x'.repeat(25), 10);
    expect(chunks).toEqual(['x'.repeat(10), 'x'.repeat(10), 'x'.repeat(5)]);
  });

  it('posts oversized room messages as multiple chat messages', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }));
    vi.stubGlobal('fetch', fetchMock);

    await sendRoomMessage({ roomId: 'room_test', key: 'key_test' }, 'A. B. C.');

    expect(fetchMock).toHaveBeenCalledTimes(1);

    await sendRoomMessage({ roomId: 'room_test', key: 'key_test' }, 'x'.repeat(100_001));

    expect(fetchMock).toHaveBeenCalledTimes(3);
    const calls = fetchMock.mock.calls as unknown as Array<[string, RequestInit]>;
    const bodies = calls.slice(1).map(([, options]) => JSON.parse(String(options.body)));
    expect(bodies.map((body) => body.text.length)).toEqual([100_000, 1]);
  });
});

describe('hubClient typed room endpoints', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('returns typed link preview metadata from the hub preview endpoint', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      ok: true,
      preview: {
        url: 'https://example.com/article',
        title: 'Example',
        siteName: 'Example Site',
        contentType: 'text/html',
      },
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(fetchLinkPreview({ roomId: 'room_test', key: 'key_test' }, 'https://example.com/article'))
      .resolves.toMatchObject({
        url: 'https://example.com/article',
        title: 'Example',
        siteName: 'Example Site',
        contentType: 'text/html',
      });
  });

  it('returns typed STT chunk responses from the shared room voice endpoint', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      ok: true,
      turnId: 'voice_turn_1',
      text: 'parking level seven',
      final: true,
      stt: { provider: 'test', model: 'mock-stt' },
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(sendSttChunk({ roomId: 'room_test', key: 'key_test' }, {
      turnId: 'voice_turn_1',
      event: 'stop',
      final: true,
      mode: 'dictation',
    })).resolves.toMatchObject({
      turnId: 'voice_turn_1',
      text: 'parking level seven',
      final: true,
      stt: { provider: 'test', model: 'mock-stt' },
    });
  });

  it('keeps STT and TTS chunk endpoint contracts explicit in shared hub types', () => {
    const sttInput = {
      turnId: 'voice_turn_1',
      name: 'Browser mic',
      event: 'stt_start',
      activity: 'stop',
      voiceMode: 'hands-free',
      format: 'webm',
      mimeType: 'audio/webm',
      isFinal: false,
    } satisfies HubSttChunkInput;
    const sttResponse = {
      ok: true,
      turnId: 'voice_turn_1',
      event: 'stt_start',
      receivedBytes: 0,
      chunks: 0,
      final: false,
    } satisfies HubSttChunkResponse;
    const ttsInput = {
      turnId: 'turn_1',
      event: 'chunk',
      type: 'tts_chunk',
      text: 'hello',
      chunkIndex: 0,
      chunkCount: 1,
      final: true,
      engine: 'kokoro-browser',
      synthesis: 'browser',
      language: 'en-US',
      voice: 'browser:Alex',
      voiceURI: 'Alex',
      voiceName: 'Alex',
      localService: true,
      tts: {
        synthesis: 'browser',
        language: 'en-US',
        voice: 'browser:Alex',
        voiceURI: 'Alex',
        voiceName: 'Alex',
        localService: true,
      },
    } satisfies HubTtsChunkInput;
    const ttsResponse = {
      ok: true,
      turnId: 'turn_1',
      event: 'chunk',
      chunkIndex: 0,
      chunkCount: 1,
      tts: {
        synthesis: 'browser',
        language: 'en-US',
        voice: 'browser:Alex',
        voiceURI: 'Alex',
        voiceName: 'Alex',
        localService: true,
      },
    } satisfies HubTtsChunkResponse;

    expect(sttInput.event).toBe('stt_start');
    expect(sttInput.activity).toBe('stop');
    expect(sttInput.voiceMode).toBe('hands-free');
    expect(sttInput.mimeType).toBe('audio/webm');
    expect(sttResponse.event).toBe('stt_start');
    expect(ttsInput.event).toBe('chunk');
    expect(ttsInput.type).toBe('tts_chunk');
    expect(ttsInput.synthesis).toBe('browser');
    expect(ttsInput.voice).toBe('browser:Alex');
    expect(ttsInput.voiceURI).toBe('Alex');
    expect(ttsInput.tts?.localService).toBe(true);
    expect(ttsResponse.event).toBe('chunk');
    expect(ttsResponse.chunkCount).toBe(1);
    expect(ttsResponse.tts?.voiceName).toBe('Alex');
  });

  it('keeps HTTP TTS command responses distinct from WebSocket stream acknowledgement types', () => {
    const startResponse = {
      ok: true,
      turnId: 'turn_1',
      event: 'start',
      chunkCount: 0,
    } satisfies HubTtsChunkResponse;
    const doneResponse = {
      ok: true,
      turnId: 'turn_1',
      event: 'done',
      chunkCount: 1,
      chars: 5,
      tts: {
        synthesis: 'browser',
        voiceName: 'Alex',
      },
    } satisfies HubTtsChunkResponse;
    const streamAckType = 'tts_done_ack' satisfies HubTtsStreamAckType;

    expect(startResponse.event).toBe('start');
    expect(doneResponse.event).toBe('done');
    expect(streamAckType).toBe('tts_done_ack');
  });

  it('keeps raw hub TTS event metadata aliases distinct from normalized domain metadata', () => {
    const event = {
      type: 'tts_chunk',
      chunkIndex: '0',
      chunkCount: '1',
      chars: '5',
      payload: {
        turnId: 'turn_1',
        chunk: 'hello',
        source: 'room_voice',
        tts: {
          synthesis: 'browser',
          voiceURI: 'Alex',
          chunkIndex: '0',
          chunkCount: '1',
          chars: '5',
        },
      },
    } satisfies HubRoomEvent;

    expect(event.chunkIndex).toBe('0');
    expect(event.chunkCount).toBe('1');
    expect(event.payload?.tts?.chunkIndex).toBe('0');
    expect(event.payload?.tts?.chunkCount).toBe('1');
  });

  it('keeps WebSocket TTS stream acknowledgements explicit without conflating stream events', () => {
    const startAck = {
      type: 'tts_start_ack',
      roomId: 'room_test',
      turnId: 'turn_1',
      event: 'start',
      chunkCount: 0,
    } satisfies HubTtsStreamAck;
    const ack = {
      type: 'tts_chunk_ack',
      roomId: 'room_test',
      turnId: 'turn_1',
      event: 'chunk',
      chunkIndex: 0,
      chunkCount: 1,
      tts: {
        synthesis: 'browser',
        voiceName: 'Alex',
      },
    } satisfies HubTtsStreamAck;
    const doneAck = {
      type: 'tts_done_ack',
      roomId: 'room_test',
      turnId: 'turn_1',
      event: 'done',
      chunkCount: 1,
      chars: 5,
    } satisfies HubTtsStreamAck;

    expect(startAck).toMatchObject({
      type: 'tts_start_ack',
      turnId: 'turn_1',
      event: 'start',
    });
    expect(ack).toMatchObject({
      type: 'tts_chunk_ack',
      turnId: 'turn_1',
      event: 'chunk',
      tts: { synthesis: 'browser' },
    });
    expect(doneAck).toMatchObject({
      type: 'tts_done_ack',
      turnId: 'turn_1',
      event: 'done',
      chars: 5,
    });
  });

  it('sends typed TTS stream chunks through the shared room voice endpoint', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      ok: true,
      turnId: 'turn_1',
      event: 'chunk',
      chunkIndex: 0,
      chunkCount: 1,
    } satisfies HubTtsChunkResponse), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(sendTtsChunk({ roomId: 'room_test', key: 'agent_key' }, {
      turnId: 'turn_1',
      event: 'chunk',
      text: 'hello',
      chunkIndex: 0,
      chunkCount: 1,
      final: true,
      engine: 'kokoro-browser',
    })).resolves.toMatchObject({
      turnId: 'turn_1',
      event: 'chunk',
      chunkIndex: 0,
      chunkCount: 1,
    });

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/rooms/room_test/tts/chunks',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          turnId: 'turn_1',
          event: 'chunk',
          text: 'hello',
          chunkIndex: 0,
          chunkCount: 1,
          final: true,
          engine: 'kokoro-browser',
        }),
      }),
    );
  });

  it('sends typed room-owned voice replies through the agent voice endpoint', async () => {
    const responseBody = {
      ok: true,
      turnId: 'turn_voice_reply',
      text: 'hello by voice',
      tts: {
        turnId: 'turn_voice_reply',
        event: 'done',
        chunkCount: 1,
        chars: 14,
        tts: {
          engine: 'kokoro-browser',
          synthesis: 'browser',
        },
      },
    } satisfies HubVoiceReplyResponse;
    const input = {
      turnId: 'turn_voice_reply',
      actorName: 'Hermes',
      text: 'hello by voice',
      engine: 'kokoro-browser',
      synthesis: 'browser',
      language: 'en-US',
      voice: 'browser:Alex',
      voiceURI: 'Alex',
      voiceName: 'Alex',
      localService: true,
    } satisfies HubVoiceReplyInput;
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(responseBody), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(sendVoiceReply({ roomId: 'room_test', key: 'agent_key' }, input)).resolves.toMatchObject({
      turnId: 'turn_voice_reply',
      text: 'hello by voice',
      tts: {
        event: 'done',
        chunkCount: 1,
        tts: { synthesis: 'browser' },
      },
    });

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/rooms/room_test/voice/replies',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify(input),
      }),
    );
  });

  it('sends room title updates through the typed admin room PATCH endpoint', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      ok: true,
      room: {
        id: 'room_test',
        title: 'Renamed room',
        updatedAt: 20,
      },
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(updateRoom(
      { roomId: 'room_test', key: 'admin_key' },
      { title: 'Renamed room' },
    )).resolves.toMatchObject({
      id: 'room_test',
      title: 'Renamed room',
    });

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/rooms/room_test',
      expect.objectContaining({
        method: 'PATCH',
        body: JSON.stringify({ patch: { title: 'Renamed room' } }),
      }),
    );
  });

  it('keeps hub room timestamps and lifecycle patches explicit without conflating stored bookmarks', async () => {
    const room = {
      id: 'room_test',
      title: 'Room',
      state: 'trashed',
      createdAt: '2026-06-29T09:30:24.000Z',
      updatedAt: '2026-06-29T09:31:24.000Z',
      trashedAt: '2026-06-29T09:32:24.000Z',
      deletedAt: null,
    } satisfies HubRoom;
    const patch = {
      state: 'active',
      trashedAt: null,
      deletedAt: null,
    } satisfies HubRoomPatch;

    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      ok: true,
      room: { ...room, ...patch },
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(updateRoom({ roomId: 'room_test', key: 'admin_key' }, patch)).resolves.toMatchObject({
      id: 'room_test',
      state: 'active',
      trashedAt: null,
      deletedAt: null,
    });

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/rooms/room_test',
      expect.objectContaining({
        method: 'PATCH',
        body: JSON.stringify({ patch }),
      }),
    );
  });

  it('derives typed room lifecycle patches for trash, restore, and delete flows', () => {
    expect(roomLifecyclePatch({ action: 'trash', at: 20 })).toEqual({
      state: 'trashed',
      trashedAt: 20,
      deletedAt: null,
    });
    expect(roomLifecyclePatch({ action: 'restore', at: 30 })).toEqual({
      state: 'active',
      trashedAt: null,
      deletedAt: null,
    });
    expect(roomLifecyclePatch({ action: 'mark_deleted', at: 40 })).toEqual({
      state: 'deleted',
      trashedAt: null,
      deletedAt: 40,
    });
  });

  it('sends permanent room deletion through the typed admin room DELETE endpoint', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(deleteRoom({ roomId: 'room_test', key: 'admin_key' })).resolves.toBeUndefined();

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/rooms/room_test',
      expect.objectContaining({ method: 'DELETE' }),
    );
  });

  it('builds explicit workspace object lifecycle patches for archive, trash, restore, and mark_deleted', () => {
    expect(workspaceObjectLifecyclePatch({ action: 'archive', at: 10 })).toEqual({
      state: 'archived',
      archivedAt: 10,
      trashedAt: null,
      deletedAt: null,
    });
    expect(workspaceObjectLifecyclePatch({ action: 'trash', at: 20 })).toEqual({
      state: 'trashed',
      trashedAt: 20,
      deletedAt: null,
    });
    expect(workspaceObjectLifecyclePatch({ action: 'restore', at: 30 })).toEqual({
      state: 'active',
      archivedAt: null,
      trashedAt: null,
      deletedAt: null,
    });
    expect(workspaceObjectLifecyclePatch({ action: 'mark_deleted', at: 40 })).toEqual({
      state: 'deleted',
      archivedAt: null,
      trashedAt: null,
      deletedAt: 40,
    });
  });

  it('keeps workspace lifecycle patch timestamps compatible with raw hub timestamp aliases', () => {
    const patch = {
      state: 'trashed',
      archivedAt: null,
      trashedAt: '2026-06-29T09:32:24.000Z',
      deletedAt: null,
    } satisfies HubWorkspaceObjectLifecyclePatch;

    expect(patch).toEqual({
      state: 'trashed',
      archivedAt: null,
      trashedAt: '2026-06-29T09:32:24.000Z',
      deletedAt: null,
    });
  });

  it('sends workspace lifecycle changes through the typed object PATCH endpoint', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      ok: true,
      object: {
        id: 'obj_1',
        type: 'plain_note',
        state: 'trashed',
        trashedAt: 20,
        content: { text: 'Trashed note' },
      },
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(updateWorkspaceObjectLifecycle(
      { roomId: 'room_test', key: 'key_test' },
      'obj_1',
      { action: 'trash', at: 20 },
    )).resolves.toMatchObject({ id: 'obj_1', state: 'trashed', trashedAt: 20 });

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/rooms/room_test/objects/obj_1',
      expect.objectContaining({
        method: 'PATCH',
        body: JSON.stringify({
          patch: { state: 'trashed', trashedAt: 20, deletedAt: null },
          actorName: 'browser',
        }),
      }),
    );
  });

  it('keeps workspace object realtime lifecycle events aligned with hub object patches', () => {
    const event = {
      type: 'table_object_update',
      objectId: 'obj_1',
      patch: {
        state: 'trashed',
        trashedAt: 20,
        deletedAt: null,
      },
      object: {
        id: 'obj_1',
        type: 'plain_note',
        state: 'trashed',
        trashedAt: 20,
        deletedAt: null,
        content: { text: 'Trashed note' },
      },
    } satisfies HubWorkspaceObjectEvent;

    expect(event).toMatchObject({
      type: 'table_object_update',
      objectId: 'obj_1',
      patch: { state: 'trashed', trashedAt: 20, deletedAt: null },
      object: { id: 'obj_1', state: 'trashed', trashedAt: 20 },
    });
  });

  it('keeps raw workspace lifecycle patch timestamps compatible with hub event payloads', () => {
    const event = {
      type: 'table_object_update',
      objectId: 'obj_1',
      patch: {
        state: 'active',
        archivedAt: null,
        trashedAt: '2026-06-29T09:32:24.000Z',
        deletedAt: null,
      },
    } satisfies HubWorkspaceObjectEvent;

    expect(event.patch).toEqual({
      state: 'active',
      archivedAt: null,
      trashedAt: '2026-06-29T09:32:24.000Z',
      deletedAt: null,
    });
  });

  it('sends backend-supported workspace metadata patches through the typed object PATCH endpoint', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      ok: true,
      object: {
        id: 'obj_1',
        type: 'pdf',
        metadata: { viewerMode: 'open' },
        content: { filename: 'brief.pdf', sizeBytes: 128 },
      },
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(updateWorkspaceObject(
      { roomId: 'room_test', key: 'key_test' },
      'obj_1',
      { metadata: { viewerMode: 'open' } },
    )).resolves.toMatchObject({ id: 'obj_1', metadata: { viewerMode: 'open' } });

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/rooms/room_test/objects/obj_1',
      expect.objectContaining({
        method: 'PATCH',
        body: JSON.stringify({
          patch: { metadata: { viewerMode: 'open' } },
          actorName: 'browser',
        }),
      }),
    );
  });
});

describe('hubClient room history', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('normalizes room lifecycle metadata and excludes deleted rooms from history', () => {
    const storage = new MemoryStorage();
    storage.setItem('voice-hub:room-history', JSON.stringify([
      {
        roomId: 'room_deleted',
        key: 'key_deleted',
        title: 'Deleted room',
        state: 'deleted',
        updatedAt: 3,
        deletedAt: 30,
      },
      {
        roomId: 'room_trashed',
        key: 'key_trashed',
        title: 'Trashed room',
        state: 'trashed',
        updatedAt: 2,
        trashedAt: 20,
        deletedAt: null,
      },
      {
        roomId: 'room_active',
        key: 'key_active',
        title: 'Active room',
        state: 'active',
        createdAt: 10,
        updatedAt: 1,
        deletedAt: null,
      },
    ]));

    expect(loadRoomHistory(storage)).toEqual([
      expect.objectContaining({
        roomId: 'room_trashed',
        title: 'Trashed room',
        state: 'trashed',
        trashedAt: 20,
        deletedAt: null,
      }),
      expect.objectContaining({
        roomId: 'room_active',
        title: 'Active room',
        state: 'active',
        createdAt: 10,
        deletedAt: null,
      }),
    ]);
  });

  it('remembers room snapshot title and lifecycle fields with the access bookmark', () => {
    vi.spyOn(Date, 'now').mockReturnValue(42);
    const storage = new MemoryStorage();

    rememberRoomAccess(storage, { roomId: 'room_1', key: 'key_1' }, {
      title: 'Renamed room',
      state: 'trashed',
      createdAt: '2026-06-29T09:30:24.000Z',
      trashedAt: '2026-06-29T09:31:24.000Z',
    });

    expect(loadRoomHistory(storage)).toEqual([
      {
        roomId: 'room_1',
        key: 'key_1',
        title: 'Renamed room',
        state: 'trashed',
        createdAt: Date.parse('2026-06-29T09:30:24.000Z'),
        updatedAt: 42,
        trashedAt: Date.parse('2026-06-29T09:31:24.000Z'),
        deletedAt: undefined,
      },
    ]);
  });

  it('preserves existing lifecycle metadata when remembering access without a fresh room snapshot', () => {
    vi.spyOn(Date, 'now').mockReturnValue(84);
    const storage = new MemoryStorage();

    rememberRoomAccess(storage, { roomId: 'room_trashed', key: 'key_trashed' }, {
      title: 'Trashed room',
      state: 'trashed',
      createdAt: 10,
      trashedAt: 20,
      deletedAt: null,
    });
    rememberRoomAccess(storage, { roomId: 'room_trashed', key: 'key_trashed' });

    expect(loadRoomHistory(storage)).toEqual([
      {
        roomId: 'room_trashed',
        key: 'key_trashed',
        title: 'Trashed room',
        state: 'trashed',
        createdAt: 10,
        updatedAt: 84,
        trashedAt: 20,
        deletedAt: null,
      },
    ]);
  });

  it('does not return a room after a deleted room snapshot is remembered', () => {
    vi.spyOn(Date, 'now').mockReturnValue(42);
    const storage = new MemoryStorage();

    rememberRoomAccess(storage, { roomId: 'room_deleted', key: 'key_deleted' }, {
      title: 'Deleted room',
      state: 'deleted',
      deletedAt: 30,
    });

    expect(loadRoomHistory(storage)).toEqual([]);
  });

  it('preserves null room lifecycle timestamps as explicit cleared markers', () => {
    const storage = new MemoryStorage();
    storage.setItem('voice-hub:room-history', JSON.stringify([
      {
        roomId: 'room_restored',
        key: 'key_restored',
        title: 'Restored room',
        state: 'active',
        createdAt: null,
        updatedAt: 4,
        trashedAt: null,
        deletedAt: null,
      },
    ]));

    expect(loadRoomHistory(storage)).toEqual([
      expect.objectContaining({
        roomId: 'room_restored',
        title: 'Restored room',
        state: 'active',
        createdAt: null,
        trashedAt: null,
        deletedAt: null,
      }),
    ]);
  });

  it('keeps realtime room deletion events typed separately from lifecycle patches', () => {
    const event = {
      type: 'room_deleted',
      roomId: 'room_deleted',
      deletedAt: 30,
    } satisfies HubRoomDeletedEvent;

    expect(event).toEqual({
      type: 'room_deleted',
      roomId: 'room_deleted',
      deletedAt: 30,
    });
  });
});
