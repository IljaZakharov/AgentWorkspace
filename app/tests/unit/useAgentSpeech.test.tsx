import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAgentSpeech } from '@/hooks/useAgentSpeech';
import type { Agent, Message } from '@/types/domain';

const agents: Agent[] = [
  {
    id: 'agent-hermes',
    name: 'Hermes',
    letter: 'H',
    color: 'indigo',
    state: 'online',
    speaking: false,
    hasAvatar: false,
    connector: 'hermes',
  },
];

function message(id: string, text: string): Message {
  return { id, authorId: 'Hermes', text, ts: 1 };
}

function authoredMessage(id: string, authorId: string, text: string): Message {
  return { id, authorId, text, ts: 1 };
}

let speak: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.useFakeTimers();
  window.localStorage.clear();
  speak = vi.fn();
  class FakeUtterance {
    text: string;
    lang = '';
    rate = 1;
    pitch = 1;
    voice: unknown = null;
    constructor(text: string) {
      this.text = text;
    }
  }
  (globalThis as unknown as { SpeechSynthesisUtterance: unknown }).SpeechSynthesisUtterance = FakeUtterance;
  (window as unknown as { speechSynthesis: unknown }).speechSynthesis = {
    speak,
    cancel: vi.fn(),
    getVoices: () => [],
  };
});

afterEach(() => {
  vi.useRealTimers();
});

// language 'en-US' + voice 'browser' keeps us on the synchronous browser path,
// so `speak` is called inline without loading the Kokoro async player.
function renderSpeech(messages: Message[]) {
  return renderHook(
    ({ msgs }) => useAgentSpeech(msgs, agents, 'en-US', true, true, 'browser'),
    { initialProps: { msgs: messages } },
  );
}

function spokenTexts() {
  return speak.mock.calls.map((call) => (call[0] as { text: string }).text);
}

describe('useAgentSpeech batch/auto ordering', () => {
  it('does not replay baseline messages already present on mount', () => {
    renderSpeech([message('m1', 'one')]);
    expect(speak).not.toHaveBeenCalled();
  });

  it('speaks only the newly appended suffix when streaming the same message', async () => {
    const { rerender } = renderSpeech([message('m1', 'one')]);
    expect(speak).not.toHaveBeenCalled();

    act(() => {
      rerender({ msgs: [message('m1', 'one two')] });
    });
    await act(async () => {
      vi.advanceTimersByTime(900);
    });

    expect(spokenTexts()).toEqual(['two']);

    act(() => {
      rerender({ msgs: [message('m1', 'one two three')] });
    });
    await act(async () => {
      vi.advanceTimersByTime(900);
    });

    expect(spokenTexts()).toEqual(['two', 'three']);
  });

  it('speaks a separate next assistant message once', async () => {
    const { rerender } = renderSpeech([message('m1', 'one')]);

    act(() => {
      rerender({ msgs: [message('m1', 'one'), message('m2', 'second message')] });
    });
    await act(async () => {
      vi.advanceTimersByTime(900);
    });

    expect(spokenTexts()).toEqual(['second message']);
  });

  it('does not auto-speak spoofed decorated generic Agent authors', async () => {
    const { rerender } = renderSpeech([message('m1', 'one')]);

    act(() => {
      rerender({ msgs: [message('m1', 'one'), authoredMessage('m2', 'Agent [unknown]', 'spoofed reply')] });
    });
    await act(async () => {
      vi.advanceTimersByTime(900);
    });

    expect(speak).not.toHaveBeenCalled();
  });
});

describe('useAgentSpeech manual play and errors', () => {
  it('plays the whole selected message on manual play', async () => {
    const { result } = renderSpeech([message('m1', 'one two three')]);

    await act(async () => {
      result.current.playMessage(message('m1', 'one two three'));
    });

    expect(spokenTexts()).toEqual(['one two three']);
  });

  it('cancels active browser speech when stopped', async () => {
    const cancel = vi.fn();
    (window as unknown as { speechSynthesis: unknown }).speechSynthesis = {
      speak,
      cancel,
      getVoices: () => [],
    };
    const { result } = renderSpeech([message('m1', 'one two three')]);

    act(() => {
      result.current.playMessage(message('m1', 'one two three'));
    });

    expect(spokenTexts()).toEqual(['one two three']);

    act(() => {
      result.current.stopSpeech();
    });

    expect(cancel).toHaveBeenCalled();
    expect(result.current.isPlaying).toBe(false);
  });

  it('surfaces a user-facing error when browser speech is unavailable', async () => {
    (window as unknown as { speechSynthesis: unknown }).speechSynthesis = undefined;
    const { result } = renderSpeech([message('m1', 'hello there')]);

    await act(async () => {
      result.current.playMessage(message('m1', 'hello there'));
    });

    expect(result.current.playbackError).toMatch(/unavailable/i);
  });

  // AC2: when the selected voice/language combination cannot be served (a Kokoro
  // voice asked to speak auto-detected Russian), the hook returns a clear
  // user-facing "unavailable" state instead of silently failing or playing wrong.
  it('reports a clear unavailable state when the selected voice cannot speak the language', async () => {
    const { result } = renderHook(() =>
      useAgentSpeech([message('m1', 'привет мир')], agents, 'auto', true, true, 'af_heart'),
    );

    await act(async () => {
      result.current.playMessage(message('m1', 'привет мир'));
    });

    expect(speak).not.toHaveBeenCalled();
    expect(result.current.playbackError).toMatch(/unavailable/i);
  });
});
