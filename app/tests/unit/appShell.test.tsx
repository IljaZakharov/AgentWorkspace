import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '@/App';
import { isLikelyAssistantEcho } from '@/components/shell/assistantEcho';
import { useUIStore } from '@/state/uiStore';


const DEFAULT_ROOM_OBJECTS = [
  { id: 'c1', type: 'plain_note', x: 80, y: 60, width: 160, height: 90, content: { text: 'Sprint goals\n· Voice MVP\n· Avatar pipeline' } },
  { id: 'c2', type: 'todo', x: 260, y: 80, width: 170, height: 130, content: { items: [{ text: 'Setup repo', done: true }, { text: 'Wire chat', done: false }, { text: 'Avatar widget', done: false }] } },
  { id: 'c3', type: 'markdown_note', x: 80, y: 200, width: 200, height: 110, content: { markdown: '## Voice MVP\n*Goal:* ship Friday.\nUse `piper` locally.' } },
  { id: 'c4', type: 'link', x: 460, y: 80, width: 220, height: 170, content: { url: 'https://anthropic.com', title: 'Claude Code · Build with Claude', description: 'Agentic coding in your terminal.', domain: 'anthropic.com' } },
  { id: 'c5', type: 'pdf', x: 300, y: 260, width: 220, height: 100, content: { filename: 'Voice-MVP-spec.pdf', pages: 12, sizeBytes: 1400000 } },
  { id: 'c6', type: 'image', x: 560, y: 280, width: 180, height: 130, content: { alt: 'sample' } },
  { id: 'c7', type: 'voice_clip', x: 80, y: 340, width: 190, height: 90, content: { durationMs: 12000, transcript: "Let's pin this thought…" } },
];

class MockWebSocket extends EventTarget {
  static instances: MockWebSocket[] = [];
  sent: string[] = [];
  url: string;

  constructor(url: string) {
    super();
    this.url = url;
    MockWebSocket.instances.push(this);
    queueMicrotask(() => {
      this.dispatchEvent(new Event('open'));
      this.dispatchEvent(
        new MessageEvent('message', {
          data: JSON.stringify({
            type: 'room_snapshot',
            roomId: 'room_test',
            room: { id: 'room_test', title: 'Voice Hub Test' },
            events: [],
            objects: DEFAULT_ROOM_OBJECTS,
          }),
        }),
      );
    });
  }

  send(payload: string) {
    this.sent.push(payload);
  }

  close() {
    this.dispatchEvent(new Event('close'));
  }
}

function sttRequestBodies() {
  return vi.mocked(fetch).mock.calls
    .filter(([url]) => String(url).includes('/stt/chunks'))
    .map(([, options]) => JSON.parse(String(options?.body || '{}')));
}

function hasTranscriptionSttRequest() {
  return sttRequestBodies().some((body) => Boolean(body.audio || body.final));
}

describe('App shell', () => {
  beforeEach(() => {
    vi.useRealTimers();
    useUIStore.setState(useUIStore.getInitialState(), true);
    window.sessionStorage.clear();
    window.localStorage.clear();
    window.history.replaceState(null, '', '/?room=room_test&key=key_test');
    MockWebSocket.instances = [];
    vi.stubGlobal('WebSocket', MockWebSocket);
    vi.stubGlobal('SpeechRecognition', undefined);
    vi.stubGlobal('webkitSpeechRecognition', undefined);
    Object.defineProperty(navigator, 'maxTouchPoints', {
      configurable: true,
      value: 0,
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, options?: RequestInit) => {
        if (url === '/api/rooms') {
          return new Response(
            JSON.stringify({ ok: true, room: { id: 'room_test' }, browserKey: 'key_test' }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url === '/api/rooms/room_test' && options?.method === 'PATCH') {
          const body = JSON.parse(String(options.body || '{}'));
          return new Response(
            JSON.stringify({ ok: true, room: { id: 'room_test', title: body.patch?.title || 'Voice Hub Test' } }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url === '/api/rooms/room_old' && options?.method === 'DELETE') {
          return new Response(JSON.stringify({ ok: true }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.includes('/stt/chunks')) {
          const body = JSON.parse(String(options?.body || '{}'));
          return new Response(
            JSON.stringify({
              ok: true,
              turnId: body.turnId || 'voice-turn',
              event: body.event ? `stt_${body.event}` : undefined,
              text: body.final ? 'transcribed voice' : '',
              final: Boolean(body.final),
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.includes('/messages')) {
          return new Response(JSON.stringify({ ok: true }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.includes('/agent-links')) {
          return new Response(
            JSON.stringify({
              ok: true,
              agentKey: 'agent_key_test',
              agentLabel: 'new-agent',
              agentType: 'claude-code',
              agentUrl: 'http://localhost:3000/agent?room=room_test&key=agent_key_test&type=claude-code',
              agentWsUrl: 'ws://localhost:3000/api/rooms/room_test/ws?key=agent_key_test',
            }),
            { status: 201, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.includes('/highlights')) {
          return new Response(
            JSON.stringify({ ok: true, highlight: { objectId: 'c1', actorName: 'browser' } }),
            { status: 201, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.includes('/link-preview')) {
          return new Response(
            JSON.stringify({
              ok: true,
              preview: {
                url: 'https://example.com/article',
                title: 'Example article',
                description: 'Resolved server-side metadata',
                image: 'https://example.com/og.png',
                favicon: 'https://example.com/favicon.ico',
                siteName: 'example.com',
                resolvedBy: 'server',
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.includes('/uploads')) {
          return new Response(
            JSON.stringify({
              ok: true,
              storage: 'r2',
              key: 'agent-workspace/users/test/rooms/room_test/objects/file.pdf',
              upload: {
                method: 'PUT',
                url: 'https://r2.example/upload/file.pdf',
                headers: { 'Content-Type': 'application/pdf' },
              },
              content: {
                storage: 'r2',
                r2Key: 'agent-workspace/users/test/rooms/room_test/objects/file.pdf',
                name: 'brief.pdf',
                contentType: 'application/pdf',
                size: 128,
              },
            }),
            { status: 201, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url === 'https://r2.example/upload/file.pdf') {
          return new Response(null, { status: 200 });
        }
        if (url.includes('/objects')) {
          const objectId = String(url).match(/\/objects\/([^/?]+)/)?.[1];
          const existing = DEFAULT_ROOM_OBJECTS.find((object) => object.id === objectId);
          if (String(url).includes('/restore')) {
            return new Response(
              JSON.stringify({ ok: true, object: existing || DEFAULT_ROOM_OBJECTS[0] }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            );
          }
          if (String(url).includes('trash=empty')) {
            return new Response(JSON.stringify({ ok: true, deleted: 1 }), {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            });
          }
          if (options?.method === 'DELETE') {
            if (String(url).includes('permanent=1')) {
              return new Response(JSON.stringify({ ok: true }), {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
              });
            }
            return new Response(
              JSON.stringify({
                ok: true,
                object: {
                  ...(existing || DEFAULT_ROOM_OBJECTS[0]),
                  trashedAt: new Date().toISOString(),
                },
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            );
          }
          const body = JSON.parse(String(options?.body || '{}'));
          const object = body.object || { type: 'link', x: 120, y: 120, content: body.patch?.content || {} };
          return new Response(
            JSON.stringify({
              ok: true,
              object: {
                id: url.includes('/objects/') ? 'link-card' : 'object_test',
                type: object.type,
                x: object.x,
                y: object.y,
                width: 220,
                height: 130,
                content: object.content,
              },
            }),
            { status: options?.method === 'PATCH' ? 200 : 201, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response(JSON.stringify({ ok: false }), { status: 404 });
      }),
    );
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('shows the room chooser until the user picks a room and does not auto-create rooms', async () => {
    window.history.replaceState(null, '', '/');
    render(<App />);
    expect(screen.getByTestId('room-start')).toBeInTheDocument();
    expect(screen.getByText('Choose a room')).toBeInTheDocument();
    expect(screen.queryByTestId('canvas')).not.toBeInTheDocument();
    await waitFor(() => {
      expect(fetch).not.toHaveBeenCalledWith('/api/rooms', expect.anything());
    });
  });

  it('renders the major redesigned workspace regions', async () => {
    render(<App />);
    expect(screen.getByTestId('app-shell')).toBeInTheDocument();
    expect(screen.getByTestId('background')).toBeInTheDocument();
    expect(await screen.findByTestId('canvas')).toBeInTheDocument();
    expect(screen.getByTestId('agent-rail')).toBeInTheDocument();
    expect(screen.getByTestId('chat-dock')).toHaveAttribute('data-state', 'closed');
    expect(screen.getByTestId('utility-row')).toBeInTheDocument();
    expect(screen.queryByTestId('avatar-widget')).not.toBeInTheDocument();
    expect(screen.getAllByTestId('card').length).toBeGreaterThanOrEqual(7);
  });

  it('does not show demo cards after a real empty room snapshot', async () => {
    const original = DEFAULT_ROOM_OBJECTS.splice(0, DEFAULT_ROOM_OBJECTS.length);
    try {
      render(<App />);
      expect(await screen.findByTestId('canvas')).toBeInTheDocument();
      expect(screen.queryAllByTestId('card')).toHaveLength(0);
    } finally {
      DEFAULT_ROOM_OBJECTS.push(...original);
    }
  });

  it('moves a deleted card to trash and restores it from the trash panel', async () => {
    const { container } = render(<App />);
    await screen.findByText('Voice Hub Test');
    expect(screen.getAllByTestId('card')).toHaveLength(7);

    const firstCard = screen.getAllByTestId('card')[0];
    fireEvent.click(within(firstCard).getByTitle('Delete card'));

    await waitFor(() => expect(screen.getAllByTestId('card')).toHaveLength(6));
    const trashButton = screen.getByRole('button', { name: /trash: 1 item/i });
    fireEvent.click(trashButton);

    expect(screen.getByTestId('archive-panel')).toBeInTheDocument();
    expect(screen.getByTestId('trash-summary')).toHaveTextContent('1 item in trash');
    expect(screen.queryByText(/archive 3/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/removed agents/i)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /restore/i }));

    await waitFor(() => expect(screen.getAllByTestId('card')).toHaveLength(7));
    expect(screen.getByTestId('trash-summary')).toHaveTextContent('Trash is empty');
    expect(container.querySelector('[aria-label="Trash: 0 items"]')).toBeTruthy();
    expect(fetch).toHaveBeenCalledWith(
      '/api/rooms/room_test/objects/c1',
      expect.objectContaining({ method: 'DELETE' }),
    );
    expect(fetch).toHaveBeenCalledWith(
      '/api/rooms/room_test/objects/c1/restore',
      expect.objectContaining({ method: 'POST' }),
    );
  });

  it('permanently deletes individual trash items and empties trash after confirmation', async () => {
    render(<App />);
    await screen.findByText('Voice Hub Test');

    const firstCard = screen.getAllByTestId('card')[0];
    fireEvent.click(within(firstCard).getByTitle('Delete card'));
    await waitFor(() => expect(screen.getByRole('button', { name: /trash: 1 item/i })).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: /trash: 1 item/i }));
    fireEvent.click(screen.getByRole('button', { name: /delete now/i }));

    await waitFor(() => expect(screen.getByTestId('trash-summary')).toHaveTextContent('Trash is empty'));
    expect(fetch).toHaveBeenCalledWith(
      '/api/rooms/room_test/objects/c1?permanent=1',
      expect.objectContaining({ method: 'DELETE' }),
    );

    fireEvent.click(screen.getAllByTestId('card')[0].querySelector('[title="Delete card"]') as HTMLElement);
    await waitFor(() => expect(screen.getByTestId('trash-summary')).toHaveTextContent('1 item in trash'));
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    fireEvent.click(screen.getByTestId('empty-trash'));

    await waitFor(() => expect(screen.getByTestId('trash-summary')).toHaveTextContent('Trash is empty'));
    expect(confirm).toHaveBeenCalled();
    confirm.mockRestore();
    expect(fetch).toHaveBeenCalledWith(
      '/api/rooms/room_test/objects?trash=empty',
      expect.objectContaining({ method: 'DELETE' }),
    );
  });

  it('retries hands-free voice capture after a mic error instead of looping back to Error', async () => {
    // First capture attempt is denied (mic permission). startVoice() sets the room
    // voiceStatus to 'error', which the hands-free loop surfaces as Error. The
    // user-driven retry must clear that recoverable error and actually attempt
    // capture again — previously it looped back to Error without calling startVoice.
    const denied = Object.assign(new Error('denied'), { name: 'NotAllowedError' });
    const getUserMedia = vi.fn().mockRejectedValue(denied);
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia },
    });
    vi.stubGlobal(
      'MediaRecorder',
      class {
        static isTypeSupported() {
          return false;
        }
      },
    );

    render(<App />);
    await screen.findByTestId('canvas');
    fireEvent.click(screen.getByText('Say something...'));

    // Enable hands-free; the loop attempts capture once and lands in Error.
    fireEvent.click(screen.getByLabelText('Enable hands-free mode'));
    const retry = await screen.findByRole('button', { name: 'Retry hands-free' });
    await waitFor(() => expect(getUserMedia).toHaveBeenCalledTimes(1));

    // Retry must re-attempt capture (a second startVoice/getUserMedia call), not
    // sit stuck on the already-'error' voiceStatus.
    fireEvent.click(retry);
    await waitFor(() => expect(getUserMedia).toHaveBeenCalledTimes(2));
  });

  it('does not send normal dictation to STT when the recorder stops unexpectedly', async () => {
    const stream = {
      getTracks: () => [{ stop: vi.fn() }],
    } as unknown as MediaStream;
    const getUserMedia = vi.fn().mockResolvedValue(stream);
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia },
    });

    class EmptyMediaRecorder {
      static isTypeSupported() {
        return false;
      }

      mimeType = 'audio/webm';
      state: RecordingState = 'inactive';
      ondataavailable: ((event: BlobEvent) => void) | null = null;
      onstop: (() => void) | null = null;

      start() {
        this.state = 'recording';
        queueMicrotask(() => {
          this.state = 'inactive';
          this.onstop?.();
        });
      }

      requestData() {}

      stop() {
        this.state = 'inactive';
        this.onstop?.();
      }
    }
    vi.stubGlobal('MediaRecorder', EmptyMediaRecorder);

    render(<App />);
    await screen.findByTestId('canvas');
    fireEvent.click(screen.getByText('Say something...'));
    fireEvent.click(screen.getByRole('button', { name: 'Start dictation' }));

    expect(await screen.findByText(/Microphone recording stopped before you finished/i)).toBeInTheDocument();
    expect(hasTranscriptionSttRequest()).toBe(false);
    expect(sttRequestBodies().map((body) => body.event)).toEqual(['start', 'stop']);
  });

  it('does not send normal dictation to STT after an explicit stop with no audio', async () => {
    const stream = {
      getTracks: () => [{ stop: vi.fn() }],
    } as unknown as MediaStream;
    const getUserMedia = vi.fn().mockResolvedValue(stream);
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia },
    });

    class SilentMediaRecorder {
      static isTypeSupported() {
        return false;
      }

      mimeType = 'audio/webm';
      state: RecordingState = 'inactive';
      ondataavailable: ((event: BlobEvent) => void) | null = null;
      onstop: (() => void) | null = null;

      start() {
        this.state = 'recording';
      }

      requestData() {}

      stop() {
        this.state = 'inactive';
        this.onstop?.();
      }
    }
    vi.stubGlobal('MediaRecorder', SilentMediaRecorder);

    render(<App />);
    await screen.findByTestId('canvas');
    fireEvent.click(screen.getByText('Say something...'));
    fireEvent.click(screen.getByRole('button', { name: 'Start dictation' }));
    expect(await screen.findByRole('button', { name: 'Stop dictation' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Stop dictation' }));

    expect(await screen.findByText(/No microphone audio was captured/i)).toBeInTheDocument();
    expect(hasTranscriptionSttRequest()).toBe(false);
    expect(sttRequestBodies().map((body) => body.event)).toEqual(['start', 'stop']);
  });

  it('shows microphone startup feedback while browser permission is still pending', async () => {
    const getUserMedia = vi.fn().mockReturnValue(new Promise<MediaStream>(() => undefined));
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia },
    });

    class PendingMediaRecorder {
      static isTypeSupported() {
        return false;
      }
    }
    vi.stubGlobal('MediaRecorder', PendingMediaRecorder);

    render(<App />);
    await screen.findByTestId('canvas');
    fireEvent.click(screen.getByText('Say something...'));
    fireEvent.click(screen.getByRole('button', { name: 'Start dictation' }));

    expect(await screen.findByRole('button', { name: 'Starting dictation' })).toBeDisabled();
    expect(screen.getByTestId('voice-feedback')).toHaveTextContent('Starting microphone...');
    expect(screen.getByTestId('voice-feedback')).toHaveAttribute('data-status', 'starting');
    expect(getUserMedia).toHaveBeenCalledTimes(1);
  });

  it('uses a final dataavailable event that arrives just after recorder stop', async () => {
    const stream = {
      getTracks: () => [{ stop: vi.fn() }],
    } as unknown as MediaStream;
    const getUserMedia = vi.fn().mockResolvedValue(stream);
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia },
    });

    class LateFinalMediaRecorder {
      static isTypeSupported() {
        return false;
      }

      mimeType = 'audio/webm';
      state: RecordingState = 'inactive';
      ondataavailable: ((event: BlobEvent) => void) | null = null;
      onstop: (() => void) | null = null;

      start() {
        this.state = 'recording';
      }

      requestData() {}

      stop() {
        this.state = 'inactive';
        this.onstop?.();
        window.setTimeout(() => {
          const bytes = new Uint8Array([109, 111, 98, 105, 108, 101]);
          this.ondataavailable?.({
            data: {
              size: bytes.byteLength,
              arrayBuffer: async () => bytes.buffer,
            },
          } as BlobEvent);
        }, 0);
      }
    }
    vi.stubGlobal('MediaRecorder', LateFinalMediaRecorder);

    render(<App />);
    await screen.findByTestId('canvas');
    fireEvent.click(screen.getByText('Say something...'));
    fireEvent.click(screen.getByRole('button', { name: 'Start dictation' }));
    expect(await screen.findByRole('button', { name: 'Stop dictation' })).toBeInTheDocument();

    vi.useFakeTimers();
    fireEvent.click(screen.getByRole('button', { name: 'Stop dictation' }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(75);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(screen.getByText('Transcript ready to send')).toBeInTheDocument();
    expect(screen.queryByText(/No microphone audio was captured/i)).not.toBeInTheDocument();
    expect(sttRequestBodies()).toEqual([
      expect.objectContaining({ event: 'start', mode: 'dictation' }),
      expect.objectContaining({ audio: expect.any(String), final: true, mode: 'dictation' }),
      expect.objectContaining({ event: 'stop', mode: 'dictation' }),
    ]);
  });

  it('keeps desktop auto-mode dictation on backend audio chunks even when browser speech recognition exists', async () => {
    const stream = {
      getTracks: () => [{ stop: vi.fn() }],
    } as unknown as MediaStream;
    const getUserMedia = vi.fn().mockResolvedValue(stream);
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia },
    });

    class BrowserFirstMediaRecorder {
      static isTypeSupported() {
        return false;
      }

      mimeType = 'audio/webm';
      state: RecordingState = 'inactive';
      ondataavailable: ((event: BlobEvent) => void) | null = null;
      onstop: (() => void) | null = null;

      start() {
        this.state = 'recording';
      }

      requestData() {
        const bytes = new Uint8Array([98, 114, 111, 119, 115, 101, 114]);
        this.ondataavailable?.({
          data: {
            size: bytes.byteLength,
            arrayBuffer: async () => bytes.buffer,
          },
        } as BlobEvent);
      }

      stop() {
        this.state = 'inactive';
        this.onstop?.();
      }
    }
    vi.stubGlobal('MediaRecorder', BrowserFirstMediaRecorder);

    class MockSpeechRecognition {
      static instances: MockSpeechRecognition[] = [];

      continuous = false;
      interimResults = false;
      lang = '';
      onresult: ((event: { resultIndex: number; results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null = null;
      onerror: ((event: { error?: string; message?: string }) => void) | null = null;
      onend: (() => void) | null = null;

      constructor() {
        MockSpeechRecognition.instances.push(this);
      }

      start() {}

      stop() {
        this.onend?.();
      }

      emitFinal(transcript: string) {
        this.onresult?.({
          resultIndex: 0,
          results: [{ isFinal: true, 0: { transcript } }],
        });
      }
    }
    vi.stubGlobal('webkitSpeechRecognition', MockSpeechRecognition);

    render(<App />);
    await screen.findByTestId('canvas');
    fireEvent.click(screen.getByText('Say something...'));
    fireEvent.click(screen.getByRole('button', { name: 'Start dictation' }));
    expect(await screen.findByRole('button', { name: 'Stop dictation' })).toBeInTheDocument();

    expect(MockSpeechRecognition.instances).toHaveLength(0);
    expect(screen.queryByDisplayValue('browser chunk text')).not.toBeInTheDocument();

    vi.useFakeTimers();
    fireEvent.click(screen.getByRole('button', { name: 'Stop dictation' }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(75);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(screen.getByText('Transcript ready to send')).toBeInTheDocument();
    expect(sttRequestBodies()).toEqual([
      expect.objectContaining({
        event: 'start',
        mode: 'dictation',
        client: expect.objectContaining({
          sttMode: 'auto',
          browserSttAvailable: true,
          browserSttEnabled: false,
          backendSttEnabled: true,
          mobileLike: false,
        }),
      }),
      expect.objectContaining({ audio: expect.any(String), final: true, mode: 'dictation' }),
      expect.objectContaining({ event: 'stop', mode: 'dictation' }),
    ]);
  });

  it('accepts browser speech recognition text when mobile MediaRecorder yields no chunks', async () => {
    const stream = {
      getTracks: () => [{ stop: vi.fn() }],
    } as unknown as MediaStream;
    const getUserMedia = vi.fn().mockResolvedValue(stream);
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia },
    });
    Object.defineProperty(navigator, 'maxTouchPoints', {
      configurable: true,
      value: 5,
    });

    class EmptyMobileMediaRecorder {
      static isTypeSupported() {
        return false;
      }

      mimeType = 'audio/webm';
      state: RecordingState = 'inactive';
      ondataavailable: ((event: BlobEvent) => void) | null = null;
      onstop: (() => void) | null = null;

      start() {
        this.state = 'recording';
      }

      requestData() {}

      stop() {
        this.state = 'inactive';
        this.onstop?.();
      }
    }
    vi.stubGlobal('MediaRecorder', EmptyMobileMediaRecorder);

    class MobileSpeechRecognition {
      static instances: MobileSpeechRecognition[] = [];

      continuous = false;
      interimResults = false;
      lang = '';
      onresult: ((event: { resultIndex: number; results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null = null;
      onerror: ((event: { error?: string; message?: string }) => void) | null = null;
      onend: (() => void) | null = null;

      constructor() {
        MobileSpeechRecognition.instances.push(this);
      }

      start() {}

      stop() {
        this.onend?.();
      }

      emitFinal(transcript: string) {
        this.onresult?.({
          resultIndex: 0,
          results: [{ isFinal: true, 0: { transcript } }],
        });
      }
    }
    vi.stubGlobal('webkitSpeechRecognition', MobileSpeechRecognition);

    render(<App />);
    await screen.findByTestId('canvas');
    fireEvent.click(screen.getByText('Say something...'));
    fireEvent.click(screen.getByRole('button', { name: 'Start dictation' }));
    expect(await screen.findByRole('button', { name: 'Stop dictation' })).toBeInTheDocument();

    act(() => {
      MobileSpeechRecognition.instances.at(-1)?.emitFinal('mobile browser transcript');
    });
    expect(screen.getByDisplayValue('mobile browser transcript')).toBeInTheDocument();

    vi.useFakeTimers();
    fireEvent.click(screen.getByRole('button', { name: 'Stop dictation' }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(75);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(screen.getByText('Transcript ready to send')).toBeInTheDocument();
    expect(screen.queryByText(/No microphone audio was captured/i)).not.toBeInTheDocument();
    expect(sttRequestBodies()).toEqual([
      expect.objectContaining({
        event: 'start',
        mode: 'dictation',
        client: expect.objectContaining({
          sttMode: 'auto',
          browserSttAvailable: true,
          browserSttEnabled: true,
          backendSttEnabled: false,
          mobileLike: true,
        }),
      }),
      expect.objectContaining({
        event: 'stop',
        mode: 'dictation',
        client: expect.objectContaining({
          sttMode: 'auto',
          browserSttEnabled: false,
          backendSttEnabled: false,
          chunks: 0,
          chunkBytes: 0,
          transcriptLength: 'mobile browser transcript'.length,
          stoppedByUser: true,
        }),
      }),
    ]);
    expect(sttRequestBodies().some((body) => body.audio || body.final)).toBe(false);
  });

  it('finalizes multiple mobile browser dictation turns into one composer value in order', async () => {
    const stream = {
      getTracks: () => [{ stop: vi.fn() }],
    } as unknown as MediaStream;
    const getUserMedia = vi.fn().mockResolvedValue(stream);
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia },
    });
    Object.defineProperty(navigator, 'maxTouchPoints', {
      configurable: true,
      value: 5,
    });

    class EmptyChunkMediaRecorder {
      static isTypeSupported() {
        return false;
      }

      mimeType = 'audio/webm';
      state: RecordingState = 'inactive';
      ondataavailable: ((event: BlobEvent) => void) | null = null;
      onstop: (() => void) | null = null;

      start() {
        this.state = 'recording';
      }

      requestData() {
        this.ondataavailable?.({
          data: {
            size: 0,
            arrayBuffer: async () => new ArrayBuffer(0),
          },
        } as BlobEvent);
      }

      stop() {
        this.state = 'inactive';
        this.onstop?.();
      }
    }
    vi.stubGlobal('MediaRecorder', EmptyChunkMediaRecorder);

    type SpeechScenario = { duringStop?: string; afterStop?: string };
    const speechScenarios: SpeechScenario[] = [];
    class OrderedSpeechRecognition {
      static instances: OrderedSpeechRecognition[] = [];

      continuous = false;
      interimResults = false;
      lang = '';
      onresult: ((event: { resultIndex: number; results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null = null;
      onerror: ((event: { error?: string; message?: string }) => void) | null = null;
      onend: (() => void) | null = null;
      scenario: SpeechScenario;

      constructor() {
        this.scenario = speechScenarios.shift() || {};
        OrderedSpeechRecognition.instances.push(this);
      }

      start() {}

      stop() {
        if (this.scenario.duringStop) this.emitFinal(this.scenario.duringStop);
        if (this.scenario.afterStop) {
          window.setTimeout(() => this.emitFinal(this.scenario.afterStop || ''), 25);
          window.setTimeout(() => this.onend?.(), 30);
          return;
        }
        this.onend?.();
      }

      emitFinal(transcript: string) {
        this.onresult?.({
          resultIndex: 0,
          results: [{ isFinal: true, 0: { transcript } }],
        });
      }
    }
    vi.stubGlobal('webkitSpeechRecognition', OrderedSpeechRecognition);

    render(<App />);
    await screen.findByTestId('canvas');
    fireEvent.click(screen.getByText('Say something...'));

    fireEvent.click(screen.getByRole('button', { name: 'Start dictation' }));
    let stopDictation = await screen.findByRole('button', { name: 'Stop dictation' });
    expect(stopDictation).toBeInTheDocument();
    act(() => {
      OrderedSpeechRecognition.instances.at(-1)?.emitFinal('first phrase');
    });
    expect(screen.getByPlaceholderText('@agent or speak')).toHaveValue('first phrase');
    fireEvent.click(stopDictation);
    expect(await screen.findByText('Transcript ready to send')).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Start dictation' })).toBeInTheDocument();

    speechScenarios.push({ duringStop: 'second phrase' });
    fireEvent.click(screen.getByRole('button', { name: 'Start dictation' }));
    stopDictation = await screen.findByRole('button', { name: 'Stop dictation' });
    expect(stopDictation).toBeInTheDocument();
    fireEvent.click(stopDictation);
    await waitFor(() => expect(screen.getByPlaceholderText('@agent or speak')).toHaveValue('first phrase second phrase'));
    expect(await screen.findByRole('button', { name: 'Start dictation' })).toBeInTheDocument();

    speechScenarios.push({ afterStop: 'third phrase' });
    fireEvent.click(screen.getByRole('button', { name: 'Start dictation' }));
    stopDictation = await screen.findByRole('button', { name: 'Stop dictation' });
    expect(stopDictation).toBeInTheDocument();
    fireEvent.click(stopDictation);
    await waitFor(() => expect(screen.getByPlaceholderText('@agent or speak')).toHaveValue('first phrase second phrase third phrase'));
    expect(screen.queryByText(/No microphone audio was captured/i)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    expect(screen.getByPlaceholderText('@agent or speak')).toHaveValue('');

    const sentMessages = vi.mocked(fetch).mock.calls
      .filter(([url]) => String(url).includes('/messages'))
      .map(([, options]) => JSON.parse(String(options?.body || '{}')).text);
    expect(sentMessages).toEqual(['first phrase second phrase third phrase']);
    expect(sttRequestBodies().filter((body) => body.event === 'stop')).toHaveLength(3);
    expect(sttRequestBodies().some((body) => body.audio || body.final)).toBe(false);
  });

  it('releases a hung mobile browser speech recognizer after sending so the next dictation can start', async () => {
    const stream = {
      getTracks: () => [{ stop: vi.fn() }],
    } as unknown as MediaStream;
    const getUserMedia = vi.fn().mockResolvedValue(stream);
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia },
    });
    Object.defineProperty(navigator, 'maxTouchPoints', {
      configurable: true,
      value: 5,
    });

    class EmptyChunkMediaRecorder {
      static isTypeSupported() {
        return false;
      }

      mimeType = 'audio/webm';
      state: RecordingState = 'inactive';
      ondataavailable: ((event: BlobEvent) => void) | null = null;
      onstop: (() => void) | null = null;

      start() {
        this.state = 'recording';
      }

      requestData() {}

      stop() {
        this.state = 'inactive';
        this.onstop?.();
      }
    }
    vi.stubGlobal('MediaRecorder', EmptyChunkMediaRecorder);

    class HungSpeechRecognition {
      static active: HungSpeechRecognition | null = null;
      static instances: HungSpeechRecognition[] = [];

      continuous = false;
      interimResults = false;
      lang = '';
      onresult: ((event: { resultIndex: number; results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null = null;
      onerror: ((event: { error?: string; message?: string }) => void) | null = null;
      onend: (() => void) | null = null;

      constructor() {
        HungSpeechRecognition.instances.push(this);
      }

      start() {
        if (HungSpeechRecognition.active) throw new Error('recognition already active');
        HungSpeechRecognition.active = this;
      }

      stop() {
        // Chrome on mobile can delay or omit `end` after stop. The app must not
        // leave that recognizer blocking all future dictation attempts.
      }

      abort() {
        if (HungSpeechRecognition.active === this) HungSpeechRecognition.active = null;
        this.onend?.();
      }

      emitFinal(transcript: string) {
        this.onresult?.({
          resultIndex: 0,
          results: [{ isFinal: true, 0: { transcript } }],
        });
      }
    }
    vi.stubGlobal('webkitSpeechRecognition', HungSpeechRecognition);

    render(<App />);
    await screen.findByTestId('canvas');
    fireEvent.click(screen.getByText('Say something...'));

    fireEvent.click(screen.getByRole('button', { name: 'Start dictation' }));
    expect(await screen.findByRole('button', { name: 'Stop dictation' })).toBeInTheDocument();
    act(() => {
      HungSpeechRecognition.instances.at(-1)?.emitFinal('first mobile phrase');
    });
    expect(screen.getByPlaceholderText('@agent or speak')).toHaveValue('first mobile phrase');

    vi.useFakeTimers();
    fireEvent.click(screen.getByRole('button', { name: 'Stop dictation' }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(85);
      await Promise.resolve();
      await vi.advanceTimersByTimeAsync(85);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(screen.getByText('Transcript ready to send')).toBeInTheDocument();
    vi.useRealTimers();
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    expect(screen.getByPlaceholderText('@agent or speak')).toHaveValue('');

    fireEvent.click(screen.getByRole('button', { name: 'Start dictation' }));
    expect(await screen.findByRole('button', { name: 'Stop dictation' })).toBeInTheDocument();
    expect(getUserMedia).toHaveBeenCalledTimes(2);
    expect(screen.queryByText(/recognition already active|No microphone audio was captured/i)).not.toBeInTheDocument();
  });

  it('isolates empty mobile dictation failures so the next browser transcript still finalizes', async () => {
    const stream = {
      getTracks: () => [{ stop: vi.fn() }],
    } as unknown as MediaStream;
    const getUserMedia = vi.fn().mockResolvedValue(stream);
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia },
    });
    Object.defineProperty(navigator, 'maxTouchPoints', {
      configurable: true,
      value: 5,
    });

    class ZeroByteMediaRecorder {
      static isTypeSupported() {
        return false;
      }

      mimeType = 'audio/webm';
      state: RecordingState = 'inactive';
      ondataavailable: ((event: BlobEvent) => void) | null = null;
      onstop: (() => void) | null = null;

      start() {
        this.state = 'recording';
      }

      requestData() {
        this.ondataavailable?.({
          data: {
            size: 0,
            arrayBuffer: async () => new ArrayBuffer(0),
          },
        } as BlobEvent);
      }

      stop() {
        this.state = 'inactive';
        this.onstop?.();
      }
    }
    vi.stubGlobal('MediaRecorder', ZeroByteMediaRecorder);

    const transcripts: string[] = ['', 'recovered phrase'];
    class RecoveringSpeechRecognition {
      continuous = false;
      interimResults = false;
      lang = '';
      onresult: ((event: { resultIndex: number; results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null = null;
      onerror: ((event: { error?: string; message?: string }) => void) | null = null;
      onend: (() => void) | null = null;

      start() {}

      stop() {
        const transcript = transcripts.shift();
        if (transcript) {
          this.onresult?.({
            resultIndex: 0,
            results: [{ isFinal: true, 0: { transcript } }],
          });
        }
        this.onend?.();
      }
    }
    vi.stubGlobal('webkitSpeechRecognition', RecoveringSpeechRecognition);

    render(<App />);
    await screen.findByTestId('canvas');
    fireEvent.click(screen.getByText('Say something...'));

    fireEvent.click(screen.getByRole('button', { name: 'Start dictation' }));
    expect(await screen.findByRole('button', { name: 'Stop dictation' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Stop dictation' }));
    expect(await screen.findByText(/No microphone audio was captured/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Retry dictation' }));
    expect(await screen.findByRole('button', { name: 'Stop dictation' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Stop dictation' }));

    await waitFor(() => expect(screen.getByPlaceholderText('@agent or speak')).toHaveValue('recovered phrase'));
    expect(screen.getByText('Transcript ready to send')).toBeInTheDocument();
  });

  it('recovers when mobile browser speech final text arrives after empty recorder finalization', async () => {
    const stream = {
      getTracks: () => [{ stop: vi.fn() }],
    } as unknown as MediaStream;
    const getUserMedia = vi.fn().mockResolvedValue(stream);
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia },
    });
    Object.defineProperty(navigator, 'maxTouchPoints', {
      configurable: true,
      value: 5,
    });

    class EmptyRecorder {
      static isTypeSupported() {
        return false;
      }

      mimeType = 'audio/webm';
      state: RecordingState = 'inactive';
      ondataavailable: ((event: BlobEvent) => void) | null = null;
      onstop: (() => void) | null = null;

      start() {
        this.state = 'recording';
      }

      requestData() {
        this.ondataavailable?.({
          data: {
            size: 0,
            arrayBuffer: async () => new ArrayBuffer(0),
          },
        } as BlobEvent);
      }

      stop() {
        this.state = 'inactive';
        this.onstop?.();
      }
    }
    vi.stubGlobal('MediaRecorder', EmptyRecorder);

    class LateFinalSpeechRecognition {
      continuous = false;
      interimResults = false;
      lang = '';
      onresult: ((event: { resultIndex: number; results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null = null;
      onerror: ((event: { error?: string; message?: string }) => void) | null = null;
      onend: (() => void) | null = null;

      start() {}

      stop() {
        window.setTimeout(() => {
          this.onresult?.({
            resultIndex: 0,
            results: [{ isFinal: true, 0: { transcript: 'late final phrase' } }],
          });
        }, 180);
        window.setTimeout(() => this.onend?.(), 185);
      }
    }
    vi.stubGlobal('webkitSpeechRecognition', LateFinalSpeechRecognition);

    render(<App />);
    await screen.findByTestId('canvas');
    fireEvent.click(screen.getByText('Say something...'));

    fireEvent.click(screen.getByRole('button', { name: 'Start dictation' }));
    expect(await screen.findByRole('button', { name: 'Stop dictation' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Stop dictation' }));

    expect(await screen.findByText(/No microphone audio was captured/i)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByPlaceholderText('@agent or speak')).toHaveValue('late final phrase'));
    expect(screen.getByText('Transcript ready to send')).toBeInTheDocument();
    expect(screen.queryByText(/No microphone audio was captured/i)).not.toBeInTheDocument();
  });

  it('keeps normal dictation recording while hands-free is off', async () => {
    const stream = {
      getTracks: () => [{ stop: vi.fn() }],
    } as unknown as MediaStream;
    const getUserMedia = vi.fn().mockResolvedValue(stream);
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia },
    });

    class ListeningMediaRecorder {
      static isTypeSupported() {
        return false;
      }

      mimeType = 'audio/webm';
      state: RecordingState = 'inactive';
      ondataavailable: ((event: BlobEvent) => void) | null = null;
      onstop: (() => void) | null = null;

      start() {
        this.state = 'recording';
      }

      requestData() {
        const bytes = new Uint8Array([118, 111, 105, 99, 101]);
        this.ondataavailable?.({
          data: {
            size: bytes.byteLength,
            arrayBuffer: async () => bytes.buffer,
          },
        } as BlobEvent);
      }

      stop() {
        this.state = 'inactive';
        this.onstop?.();
      }
    }
    vi.stubGlobal('MediaRecorder', ListeningMediaRecorder);

    render(<App />);
    await screen.findByTestId('canvas');
    fireEvent.click(screen.getByText('Say something...'));
    fireEvent.click(screen.getByRole('button', { name: 'Start dictation' }));

    expect(await screen.findByRole('button', { name: 'Stop dictation' })).toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.getByRole('button', { name: 'Stop dictation' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Retry dictation' })).not.toBeInTheDocument();
    expect(sttRequestBodies()).toEqual([
      expect.objectContaining({
        event: 'start',
        mode: 'dictation',
        format: 'webm',
        mimeType: 'audio/webm',
        contentType: 'audio/webm',
      }),
    ]);
  });

  it('drives visible recording indicators from the microphone analyser level', async () => {
    let analyserAmplitude = 0;
    const rafCallbacks: FrameRequestCallback[] = [];
    const requestAnimationFrameSpy = vi
      .spyOn(window, 'requestAnimationFrame')
      .mockImplementation((callback: FrameRequestCallback) => {
        rafCallbacks.push(callback);
        return rafCallbacks.length;
      });
    const cancelAnimationFrameSpy = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => undefined);
    const stream = {
      getTracks: () => [{ stop: vi.fn() }],
    } as unknown as MediaStream;
    const getUserMedia = vi.fn().mockResolvedValue(stream);
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia },
    });

    class AnalyserMediaRecorder {
      static isTypeSupported() {
        return false;
      }

      mimeType = 'audio/webm';
      state: RecordingState = 'inactive';
      ondataavailable: ((event: BlobEvent) => void) | null = null;
      onstop: (() => void) | null = null;

      start() {
        this.state = 'recording';
      }

      requestData() {}

      stop() {
        this.state = 'inactive';
        this.onstop?.();
      }
    }
    vi.stubGlobal('MediaRecorder', AnalyserMediaRecorder);

    const resumeSpy = vi.fn().mockResolvedValue(undefined);
    class MockAudioContext {
      createAnalyser() {
        return {
          fftSize: 256,
          smoothingTimeConstant: 0,
          connect: vi.fn(),
          disconnect: vi.fn(),
          getByteTimeDomainData: (samples: Uint8Array) => {
            for (let index = 0; index < samples.length; index += 1) {
              samples[index] = 128 + (index % 2 === 0 ? analyserAmplitude : -analyserAmplitude);
            }
          },
        };
      }

      createMediaStreamSource() {
        return { connect: vi.fn(), disconnect: vi.fn() };
      }

      close() {
        return Promise.resolve();
      }

      resume = resumeSpy;
    }
    vi.stubGlobal('AudioContext', MockAudioContext);

    try {
      render(<App />);
      await screen.findByTestId('canvas');
      fireEvent.click(screen.getByText('Say something...'));
      fireEvent.click(screen.getByRole('button', { name: 'Start dictation' }));
      expect(await screen.findByRole('button', { name: 'Stop dictation' })).toBeInTheDocument();
      expect(resumeSpy).toHaveBeenCalledOnce();

      await act(async () => {
        rafCallbacks.shift()?.(0);
      });
      expect(screen.getByTestId('voice-feedback')).toHaveAttribute('data-level', '0.00');

      analyserAmplitude = 82;
      await act(async () => {
        rafCallbacks.shift()?.(16);
        rafCallbacks.shift()?.(32);
        rafCallbacks.shift()?.(48);
      });
      await waitFor(() => {
        const level = Number(screen.getByTestId('voice-feedback').getAttribute('data-level'));
        expect(level).toBeGreaterThan(0.2);
      });
      expect(screen.getByRole('button', { name: 'Stop dictation' }).getAttribute('data-level')).toBe(
        screen.getByTestId('voice-feedback').getAttribute('data-level'),
      );
    } finally {
      requestAnimationFrameSpy.mockRestore();
      cancelAnimationFrameSpy.mockRestore();
    }
  });

  it('does not auto-stop long-running normal dictation', async () => {
    const stream = {
      getTracks: () => [{ stop: vi.fn() }],
    } as unknown as MediaStream;
    const getUserMedia = vi.fn().mockResolvedValue(stream);
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia },
    });

    class LongRunningMediaRecorder {
      static isTypeSupported() {
        return false;
      }

      mimeType = 'audio/webm';
      state: RecordingState = 'inactive';
      ondataavailable: ((event: BlobEvent) => void) | null = null;
      onstop: (() => void) | null = null;

      start() {
        this.state = 'recording';
      }

      requestData() {
        const bytes = new Uint8Array([118, 111, 105, 99, 101]);
        this.ondataavailable?.({
          data: {
            size: bytes.byteLength,
            arrayBuffer: async () => bytes.buffer,
          },
        } as BlobEvent);
      }

      stop() {
        this.state = 'inactive';
        this.onstop?.();
      }
    }
    vi.stubGlobal('MediaRecorder', LongRunningMediaRecorder);

    render(<App />);
    await screen.findByTestId('canvas');
    fireEvent.click(screen.getByText('Say something...'));
    vi.useFakeTimers();
    fireEvent.click(screen.getByRole('button', { name: 'Start dictation' }));
    await act(async () => {
      await Promise.resolve();
      await vi.advanceTimersByTimeAsync(20 * 60 * 1000);
    });

    expect(screen.getByRole('button', { name: 'Stop dictation' })).toBeInTheDocument();
    expect(sttRequestBodies()).toEqual([
      expect.objectContaining({ event: 'start', mode: 'dictation' }),
    ]);
  });

  it('resumes hands-free after a decorated room-owned agent reply', async () => {
    const fetchMock = vi.mocked(fetch);
    const baseFetch = fetchMock.getMockImplementation();
    fetchMock.mockImplementation(async (input: URL | RequestInfo, options?: RequestInit) => {
      const url = String(input);
      if (url.includes('/stt/chunks')) {
        const body = JSON.parse(String(options?.body || '{}'));
        return new Response(
          JSON.stringify({
            ok: true,
            turnId: body.turnId || 'voice-turn',
            text: body.final ? 'What changed?' : '',
            final: Boolean(body.final),
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return baseFetch ? baseFetch(input, options) : new Response(JSON.stringify({ ok: false }), { status: 404 });
    });

    const stream = {
      getTracks: () => [{ stop: vi.fn() }],
    } as unknown as MediaStream;
    const getUserMedia = vi.fn().mockResolvedValue(stream);
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia },
    });

    class RecordingMediaRecorder {
      static instances: RecordingMediaRecorder[] = [];
      static isTypeSupported() {
        return false;
      }

      mimeType = 'audio/webm';
      state: RecordingState = 'inactive';
      ondataavailable: ((event: BlobEvent) => void) | null = null;
      onstop: (() => void) | null = null;

      constructor() {
        RecordingMediaRecorder.instances.push(this);
      }

      start(timeslice?: number) {
        this.state = 'recording';
        if (timeslice) {
          window.setTimeout(() => {
            if (this.state === 'recording') this.requestData();
          }, timeslice);
        }
      }

      requestData() {
        const bytes = new Uint8Array([118, 111, 105, 99, 101]);
        this.ondataavailable?.({
          data: {
            size: bytes.byteLength,
            arrayBuffer: async () => bytes.buffer,
          },
        } as BlobEvent);
      }

      stop() {
        this.state = 'inactive';
        this.onstop?.();
      }
    }
    vi.stubGlobal('MediaRecorder', RecordingMediaRecorder);

    render(<App />);
    await screen.findByTestId('canvas');
    await waitFor(() => expect(MockWebSocket.instances.length).toBeGreaterThan(0));
    const socket = MockWebSocket.instances.at(-1)!;

    await act(async () => {
      socket.dispatchEvent(
        new MessageEvent('message', {
          data: JSON.stringify({
            type: 'agent_status',
            status: 'connected',
            bridgeStatus: 'connected',
            busy: false,
            participant: { id: 'agent_e2e_voice', kind: 'agent', name: 'Agent [E2E Voice]', connected: true },
          }),
        }),
      );
    });

    fireEvent.click(screen.getByText('Say something...'));
    vi.useFakeTimers();
    fireEvent.click(screen.getByLabelText('Enable hands-free mode'));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    expect(RecordingMediaRecorder.instances.at(-1)?.ondataavailable).toBeTruthy();

    await act(async () => {
      RecordingMediaRecorder.instances.at(-1)!.requestData();
      await vi.advanceTimersByTimeAsync(20_000);
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/messages'),
      expect.objectContaining({ method: 'POST' }),
    );

    await act(async () => {
      socket.dispatchEvent(
        new MessageEvent('message', {
          data: JSON.stringify({
            type: 'response',
            id: 'agent-response-1',
            turnId: 'agent-response-1',
            actorName: 'Agent [E2E Voice]',
            text: 'Here is the update.',
          }),
        }),
      );
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_500);
    });

    expect(getUserMedia).toHaveBeenCalledTimes(2);
  });

  it('detects likely assistant TTS echoes before hands-free sends them back', () => {
    expect(isLikelyAssistantEcho('The upload is ready now', 'The upload is ready now. You can open it from the card.')).toBe(true);
    expect(isLikelyAssistantEcho('please create a new summary card', 'The upload is ready now. You can open it from the card.')).toBe(false);
  });

  it('opens chat from the voice-first dock', async () => {
    render(<App />);
    await screen.findByTestId('canvas');
    fireEvent.click(screen.getByText('Say something...'));
    expect(screen.getByTestId('chat-dock')).toHaveAttribute('data-state', 'open');
  });

  it('renders markdown cards as readable preview with an explicit edit mode', async () => {
    render(<App />);
    await screen.findByTestId('canvas');
    expect(screen.getByTestId('markdown-preview')).toHaveTextContent('Voice MVP');
    expect(screen.getByTestId('markdown-preview')).toHaveTextContent('Goal: ship Friday.');
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    expect(document.querySelector('textarea.card__textarea--markdown')).toBeTruthy();
  });


  it('shows future add-menu items as disabled coming-later and drops active voice clip', async () => {
    render(<App />);
    await screen.findByTestId('canvas');
    fireEvent.contextMenu(screen.getByTestId('canvas'), { clientX: 160, clientY: 140 });
    const popover = screen.getByTestId('add-popover');

    // Voice clip is not an active add element for now; neither label nor icon button is offered.
    expect(within(popover).queryByText('Voice clip')).not.toBeInTheDocument();
    expect(within(popover).queryByText(/voice/i)).not.toBeInTheDocument();
    const media = within(popover).getByText('Media file').closest('button');
    const widget = within(popover).getByText('Ask agent for widget').closest('button');
    expect(media).toBeDisabled();
    expect(widget).toBeDisabled();
    // Future items stay visible but read as muted/italic coming-later promo items.
    expect(media).toHaveClass('popover-item--future');
    expect(widget).toHaveClass('popover-item--future');
    expect(media).toHaveAttribute('aria-disabled', 'true');
    expect(widget).toHaveAttribute('aria-disabled', 'true');
    expect(within(popover).getAllByText('Coming later')).toHaveLength(2);
  });

  it('does not create a broken object when a disabled future add-menu item is clicked', async () => {
    render(<App />);
    await screen.findByTestId('canvas');
    fireEvent.contextMenu(screen.getByTestId('canvas'), { clientX: 160, clientY: 140 });
    const popover = screen.getByTestId('add-popover');

    fireEvent.click(within(popover).getByText('Media file'));
    fireEvent.click(within(popover).getByText('Ask agent for widget'));

    // Disabled future items must never POST an object nor close into a placeholder card.
    const createCall = vi.mocked(fetch).mock.calls.find(([url, options]) =>
      String(url) === '/api/rooms/room_test/objects' && options?.method === 'POST',
    );
    expect(createCall).toBeUndefined();
    // The menu stays open because nothing was actually selected.
    expect(screen.getByTestId('add-popover')).toBeInTheDocument();
  });

  it('creates plain notes without the technical Fresh note placeholder text', async () => {
    render(<App />);
    await screen.findByTestId('canvas');
    fireEvent.contextMenu(screen.getByTestId('canvas'), { clientX: 160, clientY: 140 });
    fireEvent.click(within(screen.getByTestId('add-popover')).getByText('Note'));

    await waitFor(() => {
      const noteCall = vi.mocked(fetch).mock.calls.find(([url, options]) =>
        String(url) === '/api/rooms/room_test/objects' &&
        options?.method === 'POST' &&
        String(options?.body).includes('"plain_note"'),
      );
      expect(noteCall).toBeTruthy();
      expect(String(noteCall?.[1]?.body)).not.toContain('Fresh note');
    });
  });

  it('shows editable human titles and stable short references on every card', async () => {
    const { container } = render(<App />);
    await screen.findByTestId('canvas');

    const titles = Array.from(container.querySelectorAll('[data-testid="card-title-input"]')).map(
      (node) => (node as HTMLInputElement).value,
    );
    expect(titles).toContain('Sprint goals');
    expect(titles).toContain('Voice-MVP-spec.pdf');
    // Derived titles must not collapse to the bare raw type fallback when content exists.
    expect(titles.some((text) => text === 'plain_note' || text === 'pdf')).toBe(false);

    const references = Array.from(container.querySelectorAll('[data-testid="card-reference"]')).map(
      (node) => node.textContent || '',
    );
    expect(references.length).toBeGreaterThanOrEqual(7);
    expect(references.every((ref) => /^#\d{4}$/.test(ref))).toBe(true);
  });

  it('copies a stable, non-sensitive reference for a card', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });

    const { container } = render(<App />);
    await screen.findByTestId('canvas');

    const titleInput = Array.from(container.querySelectorAll('[data-testid="card-title-input"]')).find(
      (node) => (node as HTMLInputElement).value === 'Sprint goals',
    ) as HTMLInputElement | undefined;
    const card = titleInput?.closest('[data-testid="card"]') as HTMLElement;
    expect(card).toBeTruthy();
    const refButton = within(card).getByTestId('card-reference');
    expect(refButton.getAttribute('aria-label')).toMatch(/^Copy reference #\d{4}$/);

    fireEvent.click(refButton);

    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    const copied = String(writeText.mock.calls[0][0]);
    expect(copied).toMatch(/^#\d{4} Sprint goals$/);
    expect(refButton.textContent).toBe('Copied');
    // Never leak the room id, room/auth key, or the full internal object id.
    expect(copied).not.toContain('room_test');
    expect(copied).not.toContain('key_test');
    expect(copied).not.toContain('c1');
  });

  it('persists edited card titles without touching the note body', async () => {
    const { container } = render(<App />);
    await screen.findByTestId('canvas');

    const titleInput = Array.from(container.querySelectorAll('[data-testid="card-title-input"]')).find(
      (node) => (node as HTMLInputElement).value === 'Sprint goals',
    ) as HTMLInputElement;
    fireEvent.change(titleInput, { target: { value: 'Planning note' } });
    fireEvent.blur(titleInput);

    await waitFor(() => {
      expect(fetch).toHaveBeenCalledWith(
        '/api/rooms/room_test/objects/c1',
        expect.objectContaining({
          method: 'PATCH',
          body: expect.stringContaining('"title":"Planning note"'),
        }),
      );
    });
    const patch = vi.mocked(fetch).mock.calls.find(([url, options]) =>
      String(url).includes('/api/rooms/room_test/objects/c1') &&
      options?.method === 'PATCH' &&
      String(options?.body).includes('Planning note'),
    );
    expect(String(patch?.[1]?.body)).not.toContain('browser:');
  });

  it('opens the add agent panel from the rail', async () => {
    render(<App />);
    await screen.findByTestId('canvas');
    fireEvent.click(screen.getByTestId('add-agent-button'));
    expect(screen.getByTestId('add-agent-panel')).toBeInTheDocument();
  });

  it('uploads an attached PDF directly to R2 before creating the canvas card', async () => {
    const { container } = render(<App />);
    await screen.findByText('Voice Hub Test');
    fireEvent.contextMenu(screen.getByTestId('canvas'), { clientX: 160, clientY: 140 });
    fireEvent.click(screen.getByText('PDF / document'));

    const fileInput = container.querySelector('input[type="file"]');
    expect(fileInput).toBeTruthy();
    const file = new File(['%PDF'], 'brief.pdf', { type: 'application/pdf' });
    fireEvent.change(fileInput as HTMLInputElement, { target: { files: [file] } });

    await waitFor(() => {
      expect(fetch).toHaveBeenCalledWith(
        '/api/rooms/room_test/uploads',
        expect.objectContaining({ method: 'POST' }),
      );
      expect(fetch).toHaveBeenCalledWith(
        'https://r2.example/upload/file.pdf',
        expect.objectContaining({ method: 'PUT', body: file }),
      );
      expect(fetch).toHaveBeenCalledWith(
        '/api/rooms/room_test/objects',
        expect.objectContaining({
          method: 'POST',
          body: expect.stringContaining('"storage":"r2"'),
        }),
      );
    });
  });


  it('imports dropped links through the server-side preview endpoint', async () => {
    render(<App />);
    await screen.findByText('Voice Hub Test');
    const canvas = screen.getByTestId('canvas');
    const dataTransfer = {
      files: [],
      types: ['text/uri-list'],
      getData: (type: string) => (type === 'text/uri-list' ? 'https://example.com/article' : ''),
      dropEffect: 'copy',
    };

    fireEvent.dragEnter(canvas, { dataTransfer });
    expect(screen.getByText('Drop files, links, or text to create cards here')).toBeInTheDocument();

    fireEvent.drop(canvas, {
      clientX: 240,
      clientY: 190,
      dataTransfer,
    });

    await waitFor(() => {
      expect(fetch).toHaveBeenCalledWith(expect.stringContaining('/api/rooms/room_test/link-preview?'));
      expect(fetch).toHaveBeenCalledWith(
        '/api/rooms/room_test/objects',
        expect.objectContaining({
          method: 'POST',
          body: expect.stringContaining('Example article'),
        }),
      );
      expect(fetch).toHaveBeenCalledWith(
        '/api/rooms/room_test/objects',
        expect.objectContaining({
          method: 'POST',
          body: expect.stringContaining('https://example.com/og.png'),
        }),
      );
    });
  });

  it('refreshes existing link card metadata through preview plus object update', async () => {
    render(<App />);
    await screen.findByTestId('canvas');
    const socket = MockWebSocket.instances[0];
    act(() => {
      socket.dispatchEvent(
        new MessageEvent('message', {
          data: JSON.stringify({
            type: 'table_object_create',
            object: {
              id: 'link-card',
              type: 'link',
              x: 90,
              y: 90,
              width: 260,
              height: 170,
              content: {
                url: 'https://example.com/article',
                title: 'Old title',
                description: 'Old description',
              },
            },
          }),
        }),
      );
    });

    const refreshButtons = await screen.findAllByRole('button', { name: 'Refresh metadata' });
    fireEvent.click(refreshButtons[refreshButtons.length - 1]);

    await waitFor(() => {
      expect(fetch).toHaveBeenCalledWith(expect.stringContaining('/api/rooms/room_test/link-preview?'));
      expect(fetch).toHaveBeenCalledWith(
        '/api/rooms/room_test/objects/link-card',
        expect.objectContaining({
          method: 'PATCH',
          body: expect.stringContaining('Example article'),
        }),
      );
      expect(fetch).toHaveBeenCalledWith(
        '/api/rooms/room_test/objects/link-card',
        expect.objectContaining({
          body: expect.stringContaining('refreshedAt'),
        }),
      );
    });
  });


  it('edits a link card URL through the preview endpoint and persists new metadata', async () => {
    render(<App />);
    await screen.findByTestId('canvas');
    const socket = MockWebSocket.instances[0];
    act(() => {
      socket.dispatchEvent(
        new MessageEvent('message', {
          data: JSON.stringify({
            type: 'table_object_create',
            object: {
              id: 'link-card',
              type: 'link',
              x: 90,
              y: 90,
              width: 260,
              height: 170,
              content: { url: 'https://anthropic.com', title: 'Old title' },
            },
          }),
        }),
      );
    });

    const editButtons = await screen.findAllByRole('button', { name: 'Edit URL' });
    fireEvent.click(editButtons[editButtons.length - 1]);

    const input = screen.getByTestId('link-url-input') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'https://newsite.dev/post' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    await waitFor(() => {
      // The server preview is requested for the freshly entered URL.
      expect(fetch).toHaveBeenCalledWith(
        expect.stringContaining('/api/rooms/room_test/link-preview?'),
      );
      const previewCall = vi.mocked(fetch).mock.calls.find(([url]) =>
        String(url).includes('/link-preview') && String(url).includes('newsite.dev'),
      );
      expect(previewCall).toBeTruthy();
      // The object PATCH carries the resolved title/url metadata away from the old value.
      expect(fetch).toHaveBeenCalledWith(
        '/api/rooms/room_test/objects/link-card',
        expect.objectContaining({
          method: 'PATCH',
          body: expect.stringContaining('Example article'),
        }),
      );
    });
  });

  it('rejects an unsafe link URL with inline feedback and no object update', async () => {
    render(<App />);
    await screen.findByTestId('canvas');
    const socket = MockWebSocket.instances[0];
    act(() => {
      socket.dispatchEvent(
        new MessageEvent('message', {
          data: JSON.stringify({
            type: 'table_object_create',
            object: {
              id: 'link-card',
              type: 'link',
              x: 90,
              y: 90,
              width: 260,
              height: 170,
              content: { url: 'https://anthropic.com', title: 'Old title' },
            },
          }),
        }),
      );
    });

    const editButtons = await screen.findAllByRole('button', { name: 'Edit URL' });
    fireEvent.click(editButtons[editButtons.length - 1]);

    const input = screen.getByTestId('link-url-input') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'javascript:alert(document.cookie)' } });
    fireEvent.click(screen.getByTestId('link-url-save'));

    expect(screen.getByTestId('link-url-error')).toBeInTheDocument();
    // The unsafe scheme is never sent to the preview endpoint nor persisted.
    const previewCall = vi.mocked(fetch).mock.calls.find(([url]) =>
      String(url).includes('/link-preview') && String(url).includes('javascript'),
    );
    expect(previewCall).toBeUndefined();
    const patchCall = vi.mocked(fetch).mock.calls.find(([url, options]) =>
      String(url).includes('/api/rooms/room_test/objects/link-card') && options?.method === 'PATCH',
    );
    expect(patchCall).toBeUndefined();
  });

  it('imports dropped plain text as a markdown card at the drop point', async () => {
    render(<App />);
    await screen.findByText('Voice Hub Test');
    const canvas = screen.getByTestId('canvas');
    const dataTransfer = {
      files: [],
      types: ['text/plain'],
      getData: (type: string) => (type === 'text/plain' ? '## Meeting notes\n- follow up with Koa' : ''),
      dropEffect: 'copy',
    };

    fireEvent.drop(canvas, {
      clientX: 260,
      clientY: 210,
      dataTransfer,
    });

    await waitFor(() => {
      expect(fetch).toHaveBeenCalledWith(
        '/api/rooms/room_test/objects',
        expect.objectContaining({
          method: 'POST',
          body: expect.stringContaining('"type":"markdown_note"'),
        }),
      );
      expect(fetch).toHaveBeenCalledWith(
        '/api/rooms/room_test/objects',
        expect.objectContaining({
          method: 'POST',
          body: expect.stringContaining('follow up with Koa'),
        }),
      );
    });
  });

  it('imports dropped images as image cards instead of generic documents', async () => {
    render(<App />);
    await screen.findByText('Voice Hub Test');
    const canvas = screen.getByTestId('canvas');
    const file = new File(['png-bytes'], 'sketch.png', { type: 'image/png' });

    fireEvent.drop(canvas, {
      clientX: 220,
      clientY: 180,
      dataTransfer: { files: [file], types: ['Files'] },
    });

    await waitFor(() => {
      expect(fetch).toHaveBeenCalledWith(
        '/api/rooms/room_test/objects',
        expect.objectContaining({
          method: 'POST',
          body: expect.stringContaining('"type":"image"'),
        }),
      );
      expect(fetch).toHaveBeenCalledWith(
        '/api/rooms/room_test/objects',
        expect.objectContaining({
          method: 'POST',
          body: expect.stringContaining('sketch.png'),
        }),
      );
    });
  });

  it('imports dropped files onto the canvas through the R2 upload flow', async () => {
    render(<App />);
    await screen.findByText('Voice Hub Test');
    const canvas = screen.getByTestId('canvas');
    const file = new File(['%PDF'], 'drop.pdf', { type: 'application/pdf' });

    fireEvent.dragEnter(canvas, {
      dataTransfer: { files: [file], types: ['Files'] },
    });
    expect(screen.getByText('Drop files, links, or text to create cards here')).toBeInTheDocument();

    fireEvent.drop(canvas, {
      clientX: 220,
      clientY: 180,
      dataTransfer: { files: [file], types: ['Files'] },
    });

    await waitFor(() => {
      expect(fetch).toHaveBeenCalledWith(
        'https://r2.example/upload/file.pdf',
        expect.objectContaining({ method: 'PUT', body: file }),
      );
      expect(fetch).toHaveBeenCalledWith(
        '/api/rooms/room_test/objects',
        expect.objectContaining({
          method: 'POST',
          body: expect.stringContaining('"storage":"r2"'),
        }),
      );
    });
  });


  it('opens the native picker for the Image add-menu entry and uploads it as an image card', async () => {
    const clickSpy = vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => undefined);
    const { container } = render(<App />);
    await screen.findByText('Voice Hub Test');
    fireEvent.contextMenu(screen.getByTestId('canvas'), { clientX: 160, clientY: 140 });
    fireEvent.click(screen.getByText('Image'));

    // The Image entry opens a picker constrained to images instead of creating an
    // empty placeholder image card.
    expect(clickSpy).toHaveBeenCalled();
    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;
    expect(fileInput.accept).toBe('image/*');

    const file = new File(['png-bytes'], 'sketch.png', { type: 'image/png' });
    fireEvent.change(fileInput, { target: { files: [file] } });

    await waitFor(() => {
      expect(fetch).toHaveBeenCalledWith(
        '/api/rooms/room_test/uploads',
        expect.objectContaining({ method: 'POST' }),
      );
      expect(fetch).toHaveBeenCalledWith(
        '/api/rooms/room_test/objects',
        expect.objectContaining({ method: 'POST', body: expect.stringContaining('"type":"image"') }),
      );
    });
    clickSpy.mockRestore();
  });

  it('shows a clear error and skips upload for an oversized dropped file', async () => {
    render(<App />);
    await screen.findByText('Voice Hub Test');
    const canvas = screen.getByTestId('canvas');
    const big = new File(['x'], 'huge.png', { type: 'image/png' });
    Object.defineProperty(big, 'size', { configurable: true, value: 26 * 1024 * 1024 });

    fireEvent.drop(canvas, {
      clientX: 200,
      clientY: 160,
      dataTransfer: { files: [big], types: ['Files'] },
    });

    expect(await screen.findByTestId('canvas-import-error')).toHaveTextContent(/import limit/i);
    const uploadCall = vi.mocked(fetch).mock.calls.find(([url]) => String(url).includes('/uploads'));
    expect(uploadCall).toBeUndefined();
  });

  it('shows a clear error for an unsupported dropped file kind without uploading', async () => {
    render(<App />);
    await screen.findByText('Voice Hub Test');
    const canvas = screen.getByTestId('canvas');
    const file = new File(['<html></html>'], 'page.html', { type: 'text/html' });

    fireEvent.drop(canvas, {
      clientX: 200,
      clientY: 160,
      dataTransfer: { files: [file], types: ['Files'] },
    });

    expect(await screen.findByTestId('canvas-import-error')).toHaveTextContent(/supported file type/i);
    const uploadCall = vi.mocked(fetch).mock.calls.find(([url]) => String(url).includes('/uploads'));
    expect(uploadCall).toBeUndefined();
  });

  it('surfaces a user-facing error when the upload backend is unavailable', async () => {
    const fetchMock = vi.mocked(fetch);
    const original = fetchMock.getMockImplementation();
    fetchMock.mockImplementation(async (input: URL | RequestInfo, options?: RequestInit) => {
      const url = String(input);
      if (url.includes('/uploads')) {
        return new Response(JSON.stringify({ ok: false, error: 'storage disabled' }), {
          status: 503,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return original!(url as string, options);
    });

    render(<App />);
    await screen.findByText('Voice Hub Test');
    const canvas = screen.getByTestId('canvas');
    const file = new File(['%PDF'], 'drop.pdf', { type: 'application/pdf' });

    fireEvent.drop(canvas, {
      clientX: 200,
      clientY: 160,
      dataTransfer: { files: [file], types: ['Files'] },
    });

    expect(await screen.findByTestId('canvas-import-error')).toHaveTextContent(/storage may be unavailable/i);
  });

  it('does not open the add menu when a card drag handle is pressed and moved', async () => {
    const { container } = render(<App />);
    await screen.findByText('Voice Hub Test');
    const handle = container.querySelector('.card__drag-handle') as HTMLElement;
    expect(handle).toBeTruthy();

    fireEvent.pointerDown(handle, { clientX: 100, clientY: 80, button: 0 });
    fireEvent.pointerMove(window, { clientX: 260, clientY: 220, button: 0 });
    fireEvent.pointerUp(window, { clientX: 260, clientY: 220, button: 0 });

    expect(screen.queryByTestId('add-popover')).not.toBeInTheDocument();
  });

  it('does not persist coordinates when a card drag handle is pressed without movement', async () => {
    const { container } = render(<App />);
    await screen.findByText('Voice Hub Test');
    const handle = container.querySelector('.card__drag-handle') as HTMLElement;
    expect(handle).toBeTruthy();

    fireEvent.pointerDown(handle, { clientX: 100, clientY: 80, button: 0 });
    fireEvent.pointerUp(window, { clientX: 100, clientY: 80, button: 0 });

    await waitFor(() => {
      expect(screen.getByTestId('canvas')).toBeInTheDocument();
    });
    const patchCall = vi.mocked(fetch).mock.calls.find(([url, options]) =>
      String(url).includes('/api/rooms/room_test/objects/c1') && options?.method === 'PATCH',
    );
    expect(patchCall).toBeUndefined();
  });


  // jsdom ships no PointerEvent constructor and testing-library's fireEvent.pointer*
  // helpers drop button/clientX, which the drag handlers gate on. Dispatch a real
  // MouseEvent under the pointer event name so button + coordinates survive.
  const firePointer = (
    target: Window | Element,
    type: 'pointerdown' | 'pointermove' | 'pointerup' | 'pointercancel',
    init: { clientX?: number; clientY?: number; button?: number } = {},
  ) => fireEvent(target, new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, ...init }));

  it('raises the active card above overlapping cards while dragging', async () => {
    const { container } = render(<App />);
    await screen.findByText('Voice Hub Test');
    const cards = container.querySelectorAll('[data-testid="card"]');
    const handles = container.querySelectorAll('.card__drag-handle');
    // c1 is selected by default, so it stacks above idle cards but below an active drag.
    expect((cards[0] as HTMLElement).style.zIndex).toBe('20');
    expect((cards[1] as HTMLElement).style.zIndex).toBe('10');

    firePointer(handles[1], 'pointerdown', { clientX: 270, clientY: 90 });
    firePointer(window, 'pointermove', { clientX: 320, clientY: 200 });

    // The dragged card now stacks in the active band (40), above the previously
    // selected card which drops back to the idle band.
    expect((cards[1] as HTMLElement).style.zIndex).toBe('40');
    expect((cards[0] as HTMLElement).style.zIndex).toBe('10');

    firePointer(window, 'pointerup', { clientX: 320, clientY: 200 });
    // After release the moved card remains selected and elevated above idle cards.
    expect((cards[1] as HTMLElement).style.zIndex).toBe('20');
  });

  it('releases a dragged card when the pointer stream is cancelled instead of freezing', async () => {
    const { container } = render(<App />);
    await screen.findByText('Voice Hub Test');
    const cards = container.querySelectorAll('[data-testid="card"]');
    const handles = container.querySelectorAll('.card__drag-handle');

    firePointer(handles[1], 'pointerdown', { clientX: 270, clientY: 90 });
    firePointer(window, 'pointermove', { clientX: 360, clientY: 240 });
    expect((cards[1] as HTMLElement).style.zIndex).toBe('40');
    const draggedLeft = (cards[1] as HTMLElement).style.left;

    // A browser-issued pointercancel (touch interruption / gesture takeover) must end
    // the drag; otherwise the card stays glued to the cursor and the canvas freezes.
    firePointer(window, 'pointercancel', { clientX: 360, clientY: 240 });
    expect((cards[1] as HTMLElement).style.zIndex).toBe('20');
    expect((cards[1] as HTMLElement).getAttribute('data-state')).toBe('selected');

    // Further pointer movement no longer drags the released card.
    firePointer(window, 'pointermove', { clientX: 600, clientY: 500 });
    expect((cards[1] as HTMLElement).style.left).toBe(draggedLeft);
  });

  it('publishes selected text as a highlight without echoing self/system presence noise', async () => {
    const { container } = render(<App />);
    await screen.findByText('Voice Hub Test');
    const note = container.querySelector('textarea.card__textarea--note') as HTMLTextAreaElement;
    expect(note).toBeTruthy();
    note.focus();
    note.setSelectionRange(0, 5);
    fireEvent.select(note);

    // The selection is still published so agents/other participants get presence.
    await waitFor(() => {
      expect(fetch).toHaveBeenCalledWith(
        '/api/rooms/room_test/highlights',
        expect.objectContaining({
          method: 'POST',
          body: expect.stringContaining('"objectId":"c1"'),
        }),
      );
    });
    // ...but the local user's own `me:`/`browser:` selection must not appear in the visible card body.
    expect(screen.queryByTestId('selection-presence')).toBeNull();
  });

  it('shows a deliberate room chooser instead of a debug-looking room label', async () => {
    render(<App />);
    await screen.findByText('Voice Hub Test');
    fireEvent.click(screen.getByLabelText(/choose your workspace/i));
    expect(screen.getByTestId('room-switcher')).toBeInTheDocument();
    expect(screen.getAllByText(/choose your workspace/i).length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('Saved rooms')).toBeInTheDocument();
    expect(screen.getByLabelText('New room')).toBeInTheDocument();
    const switcher = screen.getByTestId('room-switcher');
    expect(within(switcher).queryByPlaceholderText('Paste room link')).not.toBeInTheDocument();
    expect(within(switcher).queryByText('Open')).not.toBeInTheDocument();
  });

  it('renames a saved room from the room chooser and keeps the new title in history', async () => {
    render(<App />);
    await screen.findByText('Voice Hub Test');
    fireEvent.click(screen.getByLabelText(/choose your workspace/i));
    fireEvent.click(screen.getByLabelText('Rename Voice Hub Test'));
    fireEvent.change(screen.getByLabelText('Rename Voice Hub Test'), { target: { value: 'Planning room' } });
    fireEvent.click(screen.getByLabelText('Save room name'));

    await waitFor(() => {
      expect(fetch).toHaveBeenCalledWith(
        '/api/rooms/room_test',
        expect.objectContaining({
          method: 'PATCH',
          body: JSON.stringify({ patch: { title: 'Planning room' } }),
        }),
      );
    });
    await waitFor(() => {
      expect(screen.getAllByText('Planning room').length).toBeGreaterThanOrEqual(1);
    });
    expect(JSON.parse(window.localStorage.getItem('voice-hub:room-history') || '[]')[0].title).toBe('Planning room');
  });

  it('deletes a saved room only after confirmation and removes it from the chooser', async () => {
    window.localStorage.setItem('voice-hub:room-history', JSON.stringify([
      { roomId: 'room_old', key: 'key_old', title: 'Old room', updatedAt: Date.now() - 1000 },
    ]));

    render(<App />);
    await screen.findByText('Voice Hub Test');
    fireEvent.click(screen.getByLabelText(/choose your workspace/i));
    expect(screen.getByText('Old room')).toBeInTheDocument();

    fireEvent.click(screen.getByLabelText('Delete Old room'));
    expect(screen.getByText('Old room')).toBeInTheDocument();
    fireEvent.click(screen.getByText('Delete'));

    await waitFor(() => {
      expect(fetch).toHaveBeenCalledWith('/api/rooms/room_old', expect.objectContaining({ method: 'DELETE' }));
    });
    expect(screen.queryByText('Old room')).not.toBeInTheDocument();
  });

  it('applies live room title and lifecycle updates from the hub', async () => {
    render(<App />);
    await screen.findByText('Voice Hub Test');
    await waitFor(() => expect(MockWebSocket.instances.length).toBeGreaterThan(0));
    const socket = MockWebSocket.instances.at(-1)!;

    await act(async () => {
      socket.dispatchEvent(
        new MessageEvent('message', {
          data: JSON.stringify({
            type: 'room_update',
            room: {
              id: 'room_test',
              title: 'Renamed Voice Hub',
              state: 'trashed',
              updatedAt: 1710000001000,
              trashedAt: 1710000002000,
              deletedAt: null,
            },
          }),
        }),
      );
    });

    expect(await screen.findByText('Renamed Voice Hub')).toBeInTheDocument();
    const history = JSON.parse(window.localStorage.getItem('voice-hub:room-history') || '[]');
    expect(history[0]).toMatchObject({
      roomId: 'room_test',
      title: 'Renamed Voice Hub',
      state: 'trashed',
      trashedAt: 1710000002000,
      deletedAt: null,
    });
  });

  it('shows long-press progress before opening the add menu', async () => {
    render(<App />);
    await screen.findByText('Voice Hub Test');
    vi.useFakeTimers();
    const canvas = screen.getByTestId('canvas');
    fireEvent.pointerDown(canvas, { clientX: 190, clientY: 170, pointerType: 'touch', button: 0 });
    expect(screen.getByTestId('long-press-cue')).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(560);
    });
    expect(screen.getByTestId('add-popover')).toBeInTheDocument();
  });

  it('dismisses the add menu when clicking elsewhere on the canvas', async () => {
    render(<App />);
    await screen.findByText('Voice Hub Test');
    vi.useFakeTimers();
    const canvas = screen.getByTestId('canvas');
    fireEvent.pointerDown(canvas, { clientX: 190, clientY: 170, pointerType: 'touch', button: 0 });
    act(() => {
      vi.advanceTimersByTime(560);
    });
    expect(screen.getByTestId('add-popover')).toBeInTheDocument();

    fireEvent.pointerDown(canvas, { clientX: 40, clientY: 40, pointerType: 'mouse', button: 0 });

    expect(screen.queryByTestId('add-popover')).not.toBeInTheDocument();
    expect(screen.queryByTestId('long-press-cue')).not.toBeInTheDocument();
  });

  it('labels the chat shortcut as cross-platform', async () => {
    render(<App />);
    await screen.findByTestId('canvas');
    expect(screen.getByText('Ctrl/⌘ K')).toBeInTheDocument();
  });

  it('opens a settings debug sheet with persisted diagnostic toggles', async () => {
    render(<App />);
    await screen.findByTestId('canvas');
    fireEvent.click(screen.getByLabelText('Settings'));
    expect(screen.getByTestId('settings-panel')).toBeInTheDocument();
    expect(screen.getByText('Service messages')).toBeInTheDocument();
    expect(screen.getByText('Avatar debug')).toBeInTheDocument();
    expect(screen.getByText('Bridge diagnostics')).toBeInTheDocument();

    fireEvent.click(screen.getByText('Service messages'));
    await waitFor(() => {
      expect(window.localStorage.getItem('voice-hub:debug-settings')).toContain('serviceMessages');
      expect(document.documentElement.dataset.showServiceMessages).toBe('true');
    });
  });

  it('keeps agent invite UI compact with copy-only connection actions', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(window, 'isSecureContext', { configurable: true, value: true });
    Object.assign(navigator, { clipboard: { writeText } });

    render(<App />);
    await screen.findByTestId('canvas');
    fireEvent.click(screen.getByTestId('add-agent-button'));

    expect(screen.queryByLabelText('Agent task prompt')).not.toBeInTheDocument();
    expect(screen.queryByText('Advanced')).not.toBeInTheDocument();
    fireEvent.click(screen.getByText('Add'));

    expect(await screen.findByText('Claude Code · claude-code')).toBeInTheDocument();
    expect(screen.queryByTestId('agent-runbook')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Agent invite link')).not.toBeInTheDocument();
    expect(screen.queryByText('Open connector guide')).not.toBeInTheDocument();
    expect(screen.queryByText('Setup check')).not.toBeInTheDocument();

    expect(screen.queryByText('Create another')).not.toBeInTheDocument();
    expect(screen.getByText('Cancel')).toBeInTheDocument();

    fireEvent.click(screen.getByText('Copy command'));
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith(expect.stringContaining('BRIDGE_ADAPTER=claude-code'));
    });
    expect(writeText).toHaveBeenCalledWith(expect.not.stringContaining('BRIDGE_TASK_PROMPT'));
  });

  it('cancels an unconnected invited agent placeholder from the rail', async () => {
    render(<App />);
    await screen.findByTestId('canvas');
    fireEvent.click(screen.getByTestId('add-agent-button'));
    fireEvent.click(screen.getByText('Add'));

    expect(await screen.findByText('Claude Code · claude-code')).toBeInTheDocument();
    expect(screen.getAllByTestId('agent-bubble').some((bubble) => bubble.textContent?.includes('N'))).toBe(true);

    fireEvent.click(screen.getByText('Cancel'));

    await waitFor(() => {
      expect(screen.queryByTestId('add-agent-panel')).not.toBeInTheDocument();
    });
    expect(screen.queryAllByTestId('agent-bubble').some((bubble) => bubble.textContent?.includes('N'))).toBe(false);
  });


  it('explains that adding agents requires an admin room link', async () => {
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockImplementation(async (input: URL | RequestInfo, _options?: RequestInit) => {
      const url = String(input);
      if (url === '/api/rooms') {
        return new Response(
          JSON.stringify({ ok: true, room: { id: 'room_test' }, browserKey: 'guest_key_test' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/agent-links')) {
        return new Response(JSON.stringify({ ok: false, error: 'admin room key required' }), {
          status: 401,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('/messages') || url.includes('/highlights')) {
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    render(<App />);
    fireEvent.click(await screen.findByTestId('add-agent-button'));
    fireEvent.click(screen.getByText('Add'));

    expect(await screen.findByText(/Only the room admin link can add agents/i)).toBeInTheDocument();
  });


  it('surfaces live setup-needed bridge checks in the agent rail', async () => {
    render(<App />);
    await screen.findByTestId('canvas');
    await waitFor(() => expect(MockWebSocket.instances.length).toBeGreaterThan(0));
    const socket = MockWebSocket.instances.at(-1)!;

    await act(async () => {
      socket.dispatchEvent(
        new MessageEvent('message', {
          data: JSON.stringify({
            type: 'agent_status',
            status: 'connected',
            bridgeStatus: 'setup-needed',
            busy: false,
            error: 'Codex CLI missing or not authenticated',
            reason: 'setup_check',
            participant: { id: 'agent_codex', kind: 'agent', name: 'Agent [Codex]', connected: true },
          }),
        }),
      );
    });

    const agent = await screen.findByLabelText(/Codex: setup-needed .* Codex CLI missing/i);
    expect(agent).toHaveAttribute('data-state', 'error');
    expect(agent).toHaveAttribute('data-bridge-status', 'setup-needed');
  });

  it('adds bridge status changes to the room timeline when service messages are enabled', async () => {
    render(<App />);
    await screen.findByTestId('canvas');
    await screen.findByText('Voice Hub Test');
    fireEvent.click(screen.getByLabelText('Settings'));
    fireEvent.click(screen.getByText('Service messages'));
    await waitFor(() => expect(document.documentElement.dataset.showServiceMessages).toBe('true'));
    fireEvent.click(screen.getByText('Close'));
    fireEvent.click(screen.getByText('Say something...'));
    await waitFor(() => expect(MockWebSocket.instances.length).toBeGreaterThan(0));
    const socket = MockWebSocket.instances.at(-1)!;

    await act(async () => {
      socket.dispatchEvent(
        new MessageEvent('message', {
          data: JSON.stringify({
            type: 'agent_status',
            status: 'connected',
            bridgeStatus: 'thinking',
            busy: true,
            queueLength: 2,
            reason: 'agent_bridge_status',
            participant: { id: 'agent_koa', kind: 'agent', name: 'Agent [Koa]', connected: true },
          }),
        }),
      );
    });

    expect(await screen.findByText(/Koa thinking · busy · queue 2/)).toBeInTheDocument();
  });

  it('hides service timeline messages until the debug toggle is enabled', async () => {
    render(<App />);
    await screen.findByTestId('canvas');
    await screen.findByText('Voice Hub Test');
    fireEvent.click(screen.getByText('Say something...'));
    await waitFor(() => expect(MockWebSocket.instances.length).toBeGreaterThan(0));
    const socket = MockWebSocket.instances.at(-1)!;

    await act(async () => {
      socket.dispatchEvent(
        new MessageEvent('message', {
          data: JSON.stringify({
            type: 'agent_status',
            status: 'connected',
            bridgeStatus: 'thinking',
            busy: true,
            queueLength: 2,
            reason: 'agent_bridge_status',
            participant: { id: 'agent_koa', kind: 'agent', name: 'Agent [Koa]', connected: true },
          }),
        }),
      );
    });

    expect(screen.queryByText(/Koa thinking · busy · queue 2/)).not.toBeInTheDocument();

    fireEvent.click(screen.getByLabelText('Settings'));
    fireEvent.click(screen.getByText('Service messages'));
    await waitFor(() => expect(document.documentElement.dataset.showServiceMessages).toBe('true'));

    expect(await screen.findByText(/Koa thinking · busy · queue 2/)).toBeInTheDocument();
  });

  it('opens a visible agent settings panel from the rail without leaking secrets', async () => {
    render(<App />);
    await screen.findByTestId('canvas');
    await waitFor(() => expect(MockWebSocket.instances.length).toBeGreaterThan(0));
    const socket = MockWebSocket.instances.at(-1)!;

    await act(async () => {
      socket.dispatchEvent(
        new MessageEvent('message', {
          data: JSON.stringify({
            type: 'agent_status',
            status: 'connected',
            bridgeStatus: 'connected',
            busy: false,
            participant: { id: 'agent_koa', kind: 'agent', name: 'Agent [Koa]', connected: true },
          }),
        }),
      );
    });

    // Regression: clicking the rail settings button previously set openPanel
    // to 'agentSettings' but nothing rendered, so the menu never appeared.
    fireEvent.click(await screen.findByLabelText('Koa settings'));

    const panel = screen.getByTestId('agent-settings-panel');
    expect(panel).toBeInTheDocument();
    expect(within(panel).getByRole('heading', { name: 'Koa' })).toBeInTheDocument();
    expect(within(panel).getByTestId('agent-settings-status')).toHaveTextContent('connected');

    // The settings menu must not expose room/agent keys or invite links.
    expect(panel.textContent).not.toMatch(/agent_key|key_test|room_test/);
    expect(panel.querySelector('a[href]')).toBeNull();

    fireEvent.click(within(panel).getByLabelText('Close agent settings'));
    expect(screen.queryByTestId('agent-settings-panel')).not.toBeInTheDocument();
  });

});
