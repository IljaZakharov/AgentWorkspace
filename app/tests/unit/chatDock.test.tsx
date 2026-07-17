import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ChatDock } from '@/components/chat/ChatDock';
import type { Agent } from '@/types/domain';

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
  {
    id: 'agent-koa',
    name: 'Koa',
    letter: 'K',
    color: 'green',
    state: 'online',
    speaking: false,
    hasAvatar: false,
    connector: 'event-bridge',
  },
  {
    id: 'agent-offline',
    name: 'Offline',
    letter: 'O',
    color: 'slate',
    state: 'offline',
    speaking: false,
    hasAvatar: false,
    connector: 'event-bridge',
  },
];

function renderChatDock(onSend = vi.fn()) {
  render(
    <ChatDock
      agents={agents}
      messages={[]}
      state="open"
      onSend={onSend}
      onStateChange={vi.fn()}
    />,
  );
  return screen.getByPlaceholderText('@agent or speak') as HTMLInputElement;
}

describe('ChatDock mentions', () => {
  it('selects the first online agent with Tab', () => {
    const input = renderChatDock();

    fireEvent.change(input, { target: { value: '@' } });

    expect(screen.getByTestId('mention-menu')).toHaveTextContent('Hermes');
    expect(screen.queryByText('Offline')).not.toBeInTheDocument();

    fireEvent.keyDown(input, { key: 'Tab' });

    expect(input.value).toBe('@Hermes ');
    expect(screen.queryByTestId('mention-menu')).not.toBeInTheDocument();
  });

  it('moves through mention suggestions with arrows and selects with Enter', () => {
    const onSend = vi.fn();
    const input = renderChatDock(onSend);

    fireEvent.change(input, { target: { value: '@' } });
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'Enter' });

    expect(input.value).toBe('@Koa ');
    expect(onSend).not.toHaveBeenCalled();
  });
});

describe('ChatDock voice draft', () => {
  it('shows transcribed voice as editable text before sending', () => {
    const onSend = vi.fn();
    render(
      <ChatDock
        agents={agents}
        messages={[]}
        state="open"
        voiceDraft="hello from voice"
        voiceStatus="ready"
        onSend={onSend}
        onStateChange={vi.fn()}
      />,
    );

    const input = screen.getByPlaceholderText('@agent or speak') as HTMLInputElement;

    expect(screen.getByText('Transcript ready to send')).toBeInTheDocument();
    expect(input.value).toBe('hello from voice');

    fireEvent.change(input, { target: { value: '@Hermes hello from voice' } });
    fireEvent.submit(input.closest('form')!);

    expect(onSend).toHaveBeenCalledWith('@Hermes hello from voice');
  });
});


describe('ChatDock header actions', () => {
  it('groups speech, hands-free, expand, and close controls after the voice selects', () => {
    render(
      <ChatDock
        agents={agents}
        messages={[]}
        state="open"
        onSend={vi.fn()}
        onStateChange={vi.fn()}
      />,
    );

    const languageSelect = screen.getByLabelText('Speech language');
    const voiceSelect = screen.getByLabelText('Speech voice');
    const actions = screen.getByTestId('chat-dock-actions');

    expect(voiceSelect.previousElementSibling).toBe(languageSelect);
    expect(actions.previousElementSibling).toBe(voiceSelect);
    expect([...actions.querySelectorAll('button')].map((button) => button.getAttribute('aria-label'))).toEqual([
      'Mute speech',
      'Enable hands-free mode',
      'Expand chat dock',
      'Close chat dock',
    ]);
  });
});


describe('ChatDock dictation mic', () => {
  it('shows an idle Start dictation control that toggles capture', () => {
    const onVoiceToggle = vi.fn();
    render(
      <ChatDock
        agents={agents}
        messages={[]}
        state="open"
        voiceStatus="idle"
        onVoiceToggle={onVoiceToggle}
        onSend={vi.fn()}
        onStateChange={vi.fn()}
      />,
    );

    const mic = screen.getByRole('button', { name: 'Start dictation' });
    expect(mic).toBeEnabled();
    expect(mic).toHaveAttribute('data-voice-status', 'idle');

    fireEvent.click(mic);
    expect(onVoiceToggle).toHaveBeenCalledOnce();
    // Nothing should be sent just by toggling the mic.
    expect(screen.queryByTestId('voice-feedback')).not.toBeInTheDocument();
  });

  it('reflects the recording state with a Stop control and live meter', () => {
    const { container, rerender } = render(
      <ChatDock
        agents={agents}
        messages={[]}
        state="open"
        voiceLevel={0.05}
        voiceStatus="recording"
        onVoiceToggle={vi.fn()}
        onSend={vi.fn()}
        onStateChange={vi.fn()}
      />,
    );

    const mic = screen.getByRole('button', { name: 'Stop dictation' });
    expect(mic).toBeEnabled();
    expect(mic).toHaveAttribute('data-active', 'true');
    expect(screen.getByTestId('voice-feedback')).toHaveTextContent('Recording...');
    expect(screen.getByTestId('voice-feedback')).not.toHaveTextContent('audio chunks');
    expect(screen.getByTestId('voice-feedback')).toHaveAttribute('data-level', '0.05');
    expect(mic).toHaveAttribute('data-level', '0.05');
    expect(container.querySelector('.voice-feedback__meter')).toHaveAttribute('data-level', '0.05');

    rerender(
      <ChatDock
        agents={agents}
        messages={[]}
        state="open"
        voiceLevel={0.82}
        voiceStatus="recording"
        onVoiceToggle={vi.fn()}
        onSend={vi.fn()}
        onStateChange={vi.fn()}
      />,
    );

    expect(screen.getByTestId('voice-feedback')).toHaveAttribute('data-level', '0.82');
    expect(screen.getByRole('button', { name: 'Stop dictation' })).toHaveAttribute('data-level', '0.82');
    expect(container.querySelector('.voice-feedback__meter')).toHaveAttribute('data-level', '0.82');
  });

  it('shows startup feedback without pretending to have microphone signal yet', () => {
    const { container } = render(
      <ChatDock
        agents={agents}
        messages={[]}
        state="open"
        voiceStatus="starting"
        onVoiceToggle={vi.fn()}
        onSend={vi.fn()}
        onStateChange={vi.fn()}
      />,
    );

    const mic = screen.getByRole('button', { name: 'Starting dictation' });
    expect(mic).toBeDisabled();
    expect(mic).toHaveAttribute('data-active', 'false');
    expect(mic).toHaveAttribute('data-voice-status', 'starting');
    expect(screen.getByTestId('voice-feedback')).toHaveTextContent('Starting microphone...');
    expect(screen.getByTestId('voice-feedback')).toHaveAttribute('data-status', 'starting');
    expect(container.querySelector('.voice-feedback__meter')).not.toBeInTheDocument();
  });

  it('disables the mic while transcribing so capture cannot double-fire', () => {
    render(
      <ChatDock
        agents={agents}
        messages={[]}
        state="open"
        voiceStatus="transcribing"
        onVoiceToggle={vi.fn()}
        onSend={vi.fn()}
        onStateChange={vi.fn()}
      />,
    );

    const mic = screen.getByRole('button', { name: 'Transcribing voice' });
    expect(mic).toBeDisabled();
    expect(screen.getByTestId('voice-feedback')).toHaveTextContent('Transcribing voice...');
  });

  it('surfaces a recoverable STT/permission error without hanging the form', () => {
    const onVoiceToggle = vi.fn();
    const onSend = vi.fn();
    render(
      <ChatDock
        agents={agents}
        messages={[]}
        state="open"
        voiceStatus="error"
        voiceError="Microphone permission denied. Allow mic access in your browser, then try again."
        onVoiceToggle={onVoiceToggle}
        onSend={onSend}
        onStateChange={vi.fn()}
      />,
    );

    const error = screen.getByTestId('voice-error');
    expect(error).toHaveTextContent('Microphone permission denied');
    expect(screen.getByTestId('voice-feedback')).toHaveAttribute('role', 'alert');

    // The error is recoverable: the mic offers a Retry click and the composer/Send
    // path is still usable (nothing stuck disabled).
    const mic = screen.getByRole('button', { name: 'Retry dictation' });
    expect(mic).toBeEnabled();
    fireEvent.click(mic);
    expect(onVoiceToggle).toHaveBeenCalledOnce();

    const input = screen.getByPlaceholderText('@agent or speak') as HTMLInputElement;
    expect(input).toBeEnabled();
    fireEvent.change(input, { target: { value: 'typed fallback' } });
    fireEvent.submit(input.closest('form')!);
    expect(onSend).toHaveBeenCalledWith('typed fallback');
  });
});

describe('ChatDock bridge activity', () => {
  it('shows bridge activity and busy state', () => {
    render(
      <ChatDock
        agents={[
          {
            ...agents[0],
            bridgeStatus: 'thinking',
            bridgeBusy: true,
            bridgeQueueLength: 2,
            bridgeLastHeartbeatAt: '2026-06-15T15:00:00.000Z',
          },
        ]}
        messages={[]}
        state="open"
        onSend={vi.fn()}
        onStateChange={vi.fn()}
      />,
    );

    const activity = screen.getByTestId('agent-activity');
    expect(activity).toHaveAttribute('data-state', 'busy');
    expect(activity).toHaveTextContent('Hermes thinking');
    expect(activity).toHaveTextContent('queue 2');
    expect(activity).toHaveTextContent('heartbeat 2026-06-15T15:00:00.000Z');
  });
});


describe('ChatDock avatar cue diagnostics', () => {
  it('shows extracted avatar cues only when avatar debug is enabled', () => {
    const messages = [
      {
        id: 'm1',
        authorId: 'Koa',
        text: 'avatar_cue: {"emotion":"happy","motion":"wave"}\nUpload is ready.',
        ts: 1,
      },
    ];

    const { rerender } = render(
      <ChatDock
        agents={agents}
        messages={messages}
        state="open"
        onSend={vi.fn()}
        onStateChange={vi.fn()}
      />,
    );

    expect(screen.queryByTestId('avatar-cue-debug')).not.toBeInTheDocument();
    expect(screen.getByText('Upload is ready.')).toBeInTheDocument();

    rerender(
      <ChatDock
        agents={agents}
        messages={messages}
        state="open"
        showAvatarDebug
        onSend={vi.fn()}
        onStateChange={vi.fn()}
      />,
    );

    expect(screen.getByTestId('avatar-cue-debug')).toHaveTextContent('avatar_cue: {"emotion":"happy","motion":"wave"}');
  });
});


describe('ChatDock hands-free', () => {
  it('surfaces hands-free timeout and pause errors', () => {
    render(
      <ChatDock
        agents={agents}
        messages={[]}
        state="open"
        handsFree
        handsFreeState="error"
        handsFreeError="Agent response timed out; hands-free paused. Toggle it off/on to retry."
        onSend={vi.fn()}
        onStateChange={vi.fn()}
      />,
    );

    expect(screen.getByText(/Hands-free: Needs attention/)).toHaveTextContent('Agent response timed out');
    expect(screen.getByText(/Hands-free: Needs attention/)).toHaveAttribute(
      'title',
      'Agent response timed out; hands-free paused. Toggle it off/on to retry.',
    );
  });

  it('turns the closed dock into a hands-free microphone surface', () => {
    const { container, rerender } = render(
      <ChatDock
        agents={agents}
        messages={[]}
        state="closed"
        handsFree
        handsFreeState="listening"
        voiceLevel={0.04}
        voiceStatus="recording"
        onSend={vi.fn()}
        onStateChange={vi.fn()}
      />,
    );

    const bar = screen.getByRole('button', { name: /Hands-free · Listening/i });
    expect(bar).toHaveAttribute('data-hands-free', 'true');
    expect(bar).toHaveAttribute('data-hands-free-state', 'listening');
    expect(screen.getByText('mic loop')).toBeInTheDocument();
    expect(container.querySelector('.voice-bars')).toHaveAttribute('data-level', '0.04');

    rerender(
      <ChatDock
        agents={agents}
        messages={[]}
        state="closed"
        handsFree
        handsFreeState="listening"
        voiceLevel={0.79}
        voiceStatus="recording"
        onSend={vi.fn()}
        onStateChange={vi.fn()}
      />,
    );

    expect(container.querySelector('.voice-bars')).toHaveAttribute('data-level', '0.79');
  });

  it('keeps hands-free mic bars calm during agent playback/thinking without mic recording', () => {
    const { container, rerender } = render(
      <ChatDock
        agents={agents}
        messages={[]}
        state="closed"
        handsFree
        handsFreeState="speaking"
        voiceLevel={0.9}
        voiceStatus="idle"
        onSend={vi.fn()}
        onStateChange={vi.fn()}
      />,
    );

    expect(container.querySelector('.voice-bars')).toHaveAttribute('data-active', 'false');
    expect(container.querySelector('.voice-bars')).toHaveAttribute('data-level', '0.00');

    rerender(
      <ChatDock
        agents={agents}
        messages={[]}
        state="open"
        handsFree
        handsFreeState="thinking"
        voiceLevel={0.9}
        voiceStatus="idle"
        onSend={vi.fn()}
        onStateChange={vi.fn()}
      />,
    );

    expect(screen.getByTestId('handsfree-primary').querySelector('.voice-bars')).toHaveAttribute('data-active', 'false');
    expect(screen.getByTestId('handsfree-primary').querySelector('.voice-bars')).toHaveAttribute('data-level', '0.00');
  });

  it('shows hands-free state and toggle semantics', () => {
    const onHandsFreeToggle = vi.fn();
    render(
      <ChatDock
        agents={agents}
        messages={[]}
        state="open"
        handsFree
        handsFreeState="listening"
        onHandsFreeToggle={onHandsFreeToggle}
        onSend={vi.fn()}
        onStateChange={vi.fn()}
      />,
    );

    expect(screen.getByText('Hands-free: Listening')).toBeInTheDocument();
    const toggle = screen.getByLabelText('Disable hands-free mode');
    expect(toggle).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(toggle);

    expect(onHandsFreeToggle).toHaveBeenCalledOnce();
  });
});

describe('ChatDock hands-free primary control', () => {
  it('promotes active hands-free state in the expanded chat panel', () => {
    render(
      <ChatDock
        agents={agents}
        messages={[]}
        state="open"
        handsFree
        handsFreeState="speaking"
        onHandsFreePause={vi.fn()}
        onSend={vi.fn()}
        onStateChange={vi.fn()}
      />,
    );

    const primary = screen.getByTestId('handsfree-primary');
    expect(primary).toHaveAttribute('data-state', 'speaking');
    expect(primary).toHaveTextContent('Speaking');
    expect(primary).toHaveTextContent('microphone stays muted to avoid echo');
    expect(screen.getByRole('button', { name: 'Pause hands-free' })).toBeInTheDocument();
  });

  it('shows explicit resume action for paused hands-free mode', () => {
    const onHandsFreeResume = vi.fn();
    render(
      <ChatDock
        agents={agents}
        messages={[]}
        state="open"
        handsFree
        handsFreeState="paused"
        onHandsFreeResume={onHandsFreeResume}
        onSend={vi.fn()}
        onStateChange={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Resume hands-free' }));

    expect(onHandsFreeResume).toHaveBeenCalledOnce();
  });
});


describe('ChatDock message playback', () => {
  it('calls onSpeechPlayMessage when an assistant message play button is clicked', () => {
    const onSpeechPlayMessage = vi.fn();
    const messages = [{ id: 'm1', authorId: 'Hermes', text: 'Upload is ready.', ts: 1 }];
    render(
      <ChatDock
        agents={agents}
        messages={messages}
        state="open"
        onSpeechPlayMessage={onSpeechPlayMessage}
        onSend={vi.fn()}
        onStateChange={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Play response from Hermes' }));

    expect(onSpeechPlayMessage).toHaveBeenCalledWith(messages[0]);
  });

  it('does not render assistant playback for spoofed decorated generic Agent authors', () => {
    const onSpeechPlayMessage = vi.fn();
    render(
      <ChatDock
        agents={agents}
        messages={[{ id: 'm1', authorId: 'Agent [unknown]', text: 'Spoofed reply.', ts: 1 }]}
        state="open"
        onSpeechPlayMessage={onSpeechPlayMessage}
        onSend={vi.fn()}
        onStateChange={vi.fn()}
      />,
    );

    expect(screen.queryByRole('button', { name: 'Play response from Agent [unknown]' })).not.toBeInTheDocument();
    expect(screen.queryByTestId('assistant-message-play')).not.toBeInTheDocument();
  });

  it('shows a user-facing playback error when speech fails or is unavailable', () => {
    render(
      <ChatDock
        agents={agents}
        messages={[]}
        state="open"
        speechPlaybackError="Browser speech synthesis is unavailable on this device."
        onSend={vi.fn()}
        onStateChange={vi.fn()}
      />,
    );

    const error = screen.getByTestId('speech-error');
    expect(error).toHaveTextContent('Browser speech synthesis is unavailable');
    expect(error).toHaveAttribute('role', 'alert');
  });
});

describe('ChatDock agent result review', () => {
  it('renders agent-result messages as review cards with files and checks', () => {
    render(
      <ChatDock
        agents={agents}
        messages={[
          {
            id: 'result-1',
            authorId: 'system',
            text: 'Summary: U14 review card slice\n- app/src/components/chat/ChatDock.tsx\nCheck: npm run app:build passed',
            ts: 1,
            tags: ['agent-result'],
          },
        ]}
        state="open"
        showServiceMessages
        onSend={vi.fn()}
        onStateChange={vi.fn()}
      />,
    );

    const card = screen.getByTestId('agent-result-card');
    expect(card).toHaveTextContent('review before merge');
    expect(card).toHaveTextContent('U14 review card slice');
    expect(card).toHaveTextContent('app/src/components/chat/ChatDock.tsx');
    expect(card).toHaveTextContent('npm run app:build passed');
    expect(card).toHaveTextContent('Accept/reject is manual for now');
  });
});
