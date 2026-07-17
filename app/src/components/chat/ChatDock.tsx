import { Expand, Headphones, Mic, Play, Send, Search, Volume2, VolumeX, X } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { Waveform } from '@/components/common/Waveform';
import { normalizeVoiceInputLevel } from '@/types/domain';
import type { Agent, HandsFreeState, Message, SpeechLanguage, SpeechVoice, VoiceStatus } from '@/types/domain';
import { agentAuthorKeys, isAgentAuthorId } from '@/lib/agentIdentity';
import {
  buildLanguageOptions,
  buildVoiceOptions,
  firstCompatibleVoice,
  isVoiceCompatible,
  useBrowserVoices,
} from '@/lib/voices';
import type { ChatState } from '@/state/uiStore';
import { extractAvatarCues, sanitizeAssistantVisibleText } from '@/lib/assistantText';

const CHAT_DOCK_MIN_HEIGHT = 260;
const CHAT_DOCK_MIN_TOP = 32;
const CHAT_DOCK_BOTTOM_GUTTER = 16;

function appendComposerText(current: string, next: string) {
  const base = current.trim();
  const addition = next.trim();
  if (!addition) return current;
  if (!base) return addition;
  return `${base} ${addition}`;
}

function agentResultReview(message: Message) {
  if (!(message.tags || []).includes('agent-result')) return null;
  const lines = message.text.split('\n').map((line) => line.trim()).filter(Boolean);
  const summary = lines.find((line) => /^summary:/i.test(line))?.replace(/^summary:\s*/i, '') || lines[0] || 'Agent result ready for review';
  const files = lines
    .filter((line) => /^[-*]\s+/.test(line) || /^file:/i.test(line))
    .map((line) => line.replace(/^[-*]\s+/, '').replace(/^file:\s*/i, ''))
    .slice(0, 6);
  const checks = lines
    .filter((line) => /^(check|test|npm|pnpm|yarn|make)[:\s]/i.test(line))
    .map((line) => line.replace(/^(check|test):\s*/i, ''))
    .slice(0, 4);
  return { summary, files, checks };
}

function agentActivitySummary(agents: Agent[]) {
  const live = agents.filter((agent) => agent.state !== 'offline');
  const errors = agents.filter((agent) => agent.state === 'error' || agent.error || agent.bridgeStatus === 'error');
  const busy = agents.filter((agent) => agent.bridgeBusy || agent.state === 'busy' || ['busy', 'thinking'].includes(String(agent.bridgeStatus || '')));
  const connecting = agents.filter((agent) => agent.state === 'connecting' || ['starting', 'connecting'].includes(String(agent.bridgeStatus || '')));
  const latestHeartbeat = agents
    .map((agent) => agent.bridgeLastHeartbeatAt)
    .filter((value): value is string => Boolean(value))
    .sort()
    .at(-1);

  if (errors.length) {
    return {
      state: 'error',
      label: `${errors.length} bridge issue${errors.length === 1 ? '' : 's'}`,
      detail: errors.map((agent) => `${agent.name}: ${agent.error || agent.bridgeStatus || 'error'}`).join(' · '),
      latestHeartbeat,
    };
  }
  if (busy.length) {
    return {
      state: 'busy',
      label: `${busy.map((agent) => agent.name).join(', ')} thinking`,
      detail: busy
        .map((agent) => `${agent.name}: ${agent.bridgeStatus || 'busy'}${agent.bridgeQueueLength ? ` · queue ${agent.bridgeQueueLength}` : ''}`)
        .join(' · '),
      latestHeartbeat,
    };
  }
  if (connecting.length) {
    return {
      state: 'connecting',
      label: `${connecting.map((agent) => agent.name).join(', ')} connecting`,
      detail: 'Bridge is starting; answers may take a moment.',
      latestHeartbeat,
    };
  }
  if (live.length) {
    return {
      state: 'idle',
      label: `${live.length} agent${live.length === 1 ? '' : 's'} idle`,
      detail: live.map((agent) => `${agent.name}: ${agent.bridgeStatus || agent.state}`).join(' · '),
      latestHeartbeat,
    };
  }
  return {
    state: 'disconnected',
    label: 'No agent bridge connected',
    detail: 'Add or connect an agent to answer in this room.',
    latestHeartbeat: undefined,
  };
}

type ChatDockProps = {
  agents?: Agent[];
  isSpeechPlaying?: boolean;
  messages: Message[];
  speechEnabled?: boolean;
  speechLanguage?: SpeechLanguage;
  speechPlaybackError?: string | null;
  speechPlayingMessageId?: string | null;
  speechVoice?: SpeechVoice;
  state: ChatState;
  handsFree?: boolean;
  handsFreeState?: HandsFreeState;
  handsFreeError?: string | null;
  voiceDraft?: string;
  voiceError?: string | null;
  voiceLevel?: number;
  voiceStatus?: VoiceStatus;
  onStateChange: (state: ChatState) => void;
  onSpeechEnabledChange?: (enabled: boolean) => void;
  onSpeechLanguageChange?: (language: SpeechLanguage) => void;
  onSpeechPlayMessage?: (message: Message) => void;
  onSpeechStop?: () => void;
  onSpeechVoiceChange?: (voice: SpeechVoice) => void;
  onHandsFreeToggle?: () => void;
  onHandsFreePause?: () => void;
  onHandsFreeResume?: () => void;
  onSend: (text: string) => void;
  onVoiceToggle?: () => void;
  showAvatarDebug?: boolean;
  showBridgeDiagnostics?: boolean;
  showServiceMessages?: boolean;
};

export function ChatDock({
  agents = [],
  isSpeechPlaying = false,
  messages,
  speechEnabled = true,
  speechLanguage = 'auto',
  speechPlaybackError = null,
  speechPlayingMessageId = null,
  speechVoice = 'af_heart',
  state,
  handsFree = false,
  handsFreeState = 'off',
  handsFreeError = null,
  voiceDraft = '',
  voiceError,
  voiceLevel = 0,
  voiceStatus = 'idle',
  onStateChange,
  onSpeechEnabledChange,
  onSpeechLanguageChange,
  onSpeechPlayMessage,
  onSpeechStop,
  onSpeechVoiceChange,
  onHandsFreeToggle,
  onHandsFreePause,
  onHandsFreeResume,
  onSend,
  onVoiceToggle,
  showAvatarDebug = false,
  showBridgeDiagnostics = true,
  showServiceMessages = false,
}: ChatDockProps) {
  const browserVoices = useBrowserVoices();
  const languageOptions = useMemo(() => buildLanguageOptions(browserVoices), [browserVoices]);
  const voiceOptions = useMemo(
    () => buildVoiceOptions(speechLanguage, browserVoices),
    [speechLanguage, browserVoices],
  );

  // F02: when the language changes (or voices load), drop any voice that cannot
  // speak the selected language so invalid combinations stay impossible.
  useEffect(() => {
    if (!onSpeechVoiceChange) return;
    if (isVoiceCompatible(speechVoice, speechLanguage, browserVoices)) return;
    // A stored `browser:<uri>` voice can't be validated until voices load; wait.
    if (speechVoice.startsWith('browser:') && browserVoices.length === 0) return;
    const fallback = firstCompatibleVoice(speechLanguage, browserVoices);
    if (fallback !== speechVoice) onSpeechVoiceChange(fallback);
  }, [speechLanguage, speechVoice, browserVoices, onSpeechVoiceChange]);
  const [value, setValue] = useState('');
  const [suppressedVoiceDraft, setSuppressedVoiceDraft] = useState('');
  const [activeMentionIndex, setActiveMentionIndex] = useState(0);
  const [manualHeight, setManualHeight] = useState<number | null>(null);
  const [isResizing, setIsResizing] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const messagesRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const resizeRef = useRef<{
    pointerId: number;
    startY: number;
    startHeight: number;
    bottomOffset: number;
  } | null>(null);
  const isVoiceStarting = voiceStatus === 'starting';
  const isVoiceRecording = voiceStatus === 'recording';
  const isVoiceActive = isVoiceRecording || voiceStatus === 'transcribing';
  const normalizedVoiceLevel = isVoiceRecording ? normalizeVoiceInputLevel(voiceLevel) : 0;
  const micLevelStyle = {
    '--voice-level': normalizedVoiceLevel.toFixed(3),
  } as CSSProperties;
  // Dictation mic near Send: explicit start/stop with clear per-state affordances.
  // Independent of Hands-Free; only the in-flight transcription disables the button
  // so a permission/STT error always leaves a usable Retry click (form never hangs).
  const micLabel =
    isVoiceRecording
      ? 'Stop dictation'
      : isVoiceStarting
        ? 'Starting dictation'
        : voiceStatus === 'transcribing'
          ? 'Transcribing voice'
          : voiceStatus === 'error'
            ? 'Retry dictation'
            : 'Start dictation';
  const micDisabled = !onVoiceToggle || isVoiceStarting || voiceStatus === 'transcribing';
  const closedHandsFreeActive = handsFree || handsFreeState !== 'off';
  const normalizedHandsFreeState = handsFreeState;
  const handsFreeStageCopy: Record<string, { title: string; detail: string }> = {
    listening: { title: 'Listening', detail: 'Speak normally — the mic window will send the transcript automatically.' },
    thinking: { title: 'Thinking', detail: 'Waiting for the agent answer; microphone is paused.' },
    speaking: { title: 'Speaking', detail: 'Assistant audio is playing; microphone stays muted to avoid echo.' },
    paused: { title: 'Paused', detail: 'Hands-free loop is paused. Press the headset button to resume.' },
    error: { title: 'Needs attention', detail: handsFreeError || 'Hands-free loop hit an error. Pause or retry from the headset button.' },
    off: { title: 'Ready', detail: 'Turn on hands-free to listen → answer → resume.' },
  };
  const handsFreeStage = handsFreeStageCopy[normalizedHandsFreeState] || {
    title: handsFreeState || 'Hands-free',
    detail: 'Hands-free loop is active.',
  };
  const handsFreePrimaryAction = normalizedHandsFreeState === 'paused' || normalizedHandsFreeState === 'error'
    ? { label: normalizedHandsFreeState === 'error' ? 'Retry hands-free' : 'Resume hands-free', onClick: onHandsFreeResume }
    : { label: 'Pause hands-free', onClick: onHandsFreePause };
  const closedHandsFreeLabel = closedHandsFreeActive
    ? `Hands-free · ${handsFreeStage.title}${handsFreeError ? ' · paused' : ''}`
    : 'Say something...';
  const agentNames = useMemo(() => agentAuthorKeys(agents), [agents]);
  const agentActivity = useMemo(() => agentActivitySummary(agents), [agents]);
  const composerValue = useMemo(() => {
    const draft = voiceDraft.trim();
    if (!value) return draft;
    if (suppressedVoiceDraft === draft) return value;
    if (!draft) return value;
    return appendComposerText(value, draft);
  }, [suppressedVoiceDraft, value, voiceDraft]);
  const displayMessages = useMemo(
    () => showServiceMessages
      ? messages
      : messages.filter((message) => !(message.tags || []).includes('system')),
    [messages, showServiceMessages],
  );
  const visibleMessages = useMemo(
    () => (state === 'full' ? displayMessages : displayMessages.slice(-5)),
    [displayMessages, state],
  );
  const messageScrollKey = useMemo(
    () => visibleMessages.map((message) => `${message.id}:${message.text.length}`).join('|'),
    [visibleMessages],
  );
  const mentionMatch = composerValue.match(/(^|\s)@([^\s@]*)$/);
  const mentionPrefix = mentionMatch?.[1] || '';
  const mentionQuery = mentionMatch?.[2]?.toLowerCase() || '';
  const mentionStart = mentionMatch ? composerValue.length - mentionMatch[0].length + mentionPrefix.length : -1;
  const mentionSuggestions = useMemo(() => {
    if (!mentionMatch) return [];
    return agents
      .filter((agent) => agent.state === 'online')
      .filter((agent) => agent.name.toLowerCase().includes(mentionQuery))
      .slice(0, 5);
  }, [agents, mentionMatch, mentionQuery]);
  const activeMention = mentionSuggestions.length
    ? Math.min(activeMentionIndex, mentionSuggestions.length - 1)
    : 0;
  const isAgentMessage = useCallback(
    (message: Message) => isAgentAuthorId(message.authorId, agentNames),
    [agentNames],
  );
  const avatarCueDiagnostics = useMemo(
    () => visibleMessages
      .filter(isAgentMessage)
      .flatMap((message) => extractAvatarCues(message.text).map((cue) => ({ ...cue, messageId: message.id })))
      .slice(-4),
    [visibleMessages, isAgentMessage],
  );
  const panelStyle = useMemo(() => {
    if (!manualHeight) return undefined;
    return { '--chat-dock-height': `${manualHeight}px` } as CSSProperties;
  }, [manualHeight]);

  const startPanelResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    const panel = panelRef.current;
    if (!panel) return;
    const rect = panel.getBoundingClientRect();
    resizeRef.current = {
      pointerId: event.pointerId,
      startY: event.clientY,
      startHeight: rect.height,
      bottomOffset: Math.max(0, window.innerHeight - rect.bottom),
    };
    setIsResizing(true);
    panel.setPointerCapture(event.pointerId);
    event.preventDefault();
  };

  const applyMention = (agent: Agent) => {
    if (mentionStart < 0) return;
    setValue(`${composerValue.slice(0, mentionStart)}@${agent.name} `);
    requestAnimationFrame(() => inputRef.current?.focus());
  };

  const expandDock = useCallback(() => {
    setManualHeight(null);
    onStateChange('full');
  }, [onStateChange]);

  const selectActiveMention = () => {
    const agent = mentionSuggestions[activeMention] || mentionSuggestions[0];
    if (agent) applyMention(agent);
  };

  const onComposerKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (!mentionSuggestions.length) return;
    if (event.key === 'Tab' || event.key === 'Enter') {
      event.preventDefault();
      selectActiveMention();
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActiveMentionIndex((index) => (index + 1) % mentionSuggestions.length);
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActiveMentionIndex((index) => (index - 1 + mentionSuggestions.length) % mentionSuggestions.length);
    }
  };

  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        if (event.shiftKey) {
          expandDock();
          return;
        }
        onStateChange(state === 'closed' ? 'open' : 'closed');
      }
      if (event.key === 'Escape' && state !== 'closed') onStateChange('closed');
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [expandDock, onStateChange, state]);

  useEffect(() => {
    if (state === 'closed') return;
    const node = messagesRef.current;
    if (!node) return;
    const frame = requestAnimationFrame(() => {
      if (typeof node.scrollTo === 'function') {
        node.scrollTo({ top: node.scrollHeight, behavior: 'smooth' });
        return;
      }
      node.scrollTop = node.scrollHeight;
    });
    return () => cancelAnimationFrame(frame);
  }, [messageScrollKey, state]);

  useEffect(() => {
    if (!isResizing) return undefined;
    const onPointerMove = (event: PointerEvent) => {
      const resize = resizeRef.current;
      if (!resize || event.pointerId !== resize.pointerId) return;
      const viewportMax = window.innerHeight - resize.bottomOffset - CHAT_DOCK_MIN_TOP;
      const contentMax = window.innerHeight - CHAT_DOCK_BOTTOM_GUTTER - CHAT_DOCK_MIN_TOP;
      const maxHeight = Math.max(CHAT_DOCK_MIN_HEIGHT, Math.min(viewportMax, contentMax));
      const nextHeight = resize.startHeight + (resize.startY - event.clientY);
      setManualHeight(Math.round(Math.min(maxHeight, Math.max(CHAT_DOCK_MIN_HEIGHT, nextHeight))));
    };
    const endResize = (event: PointerEvent) => {
      const resize = resizeRef.current;
      if (resize && event.pointerId !== resize.pointerId) return;
      resizeRef.current = null;
      setIsResizing(false);
    };
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', endResize);
    window.addEventListener('pointercancel', endResize);
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', endResize);
      window.removeEventListener('pointercancel', endResize);
    };
  }, [isResizing]);

  return (
    <section className="chat-dock" data-testid="chat-dock" data-state={state}>
      {state === 'closed' ? (
        <button
          className="chat-dock__bar"
          type="button"
          data-hands-free={String(closedHandsFreeActive)}
          data-hands-free-state={normalizedHandsFreeState}
          title={
            closedHandsFreeActive
              ? handsFreeError || 'Hands-free is ready: listen → send → speak → resume. Mic pauses while assistant speaks.'
              : 'Open room chat'
          }
          onClick={() => onStateChange('open')}
        >
          <span className="chat-dock__bar-main">
            <Mic size={16} color={closedHandsFreeActive ? '#34d399' : 'var(--indigo)'} />
            <Waveform
              active={voiceStatus === 'recording' && closedHandsFreeActive}
              bars={7}
              level={normalizedVoiceLevel}
            />
            <span>{closedHandsFreeLabel}</span>
          </span>
          <span className="chat-dock__bar-meta">
            {closedHandsFreeActive ? <span className="chat-dock__bar-pill">mic loop</span> : null}
            <span className="kbd">Ctrl/⌘ K</span>
          </span>
        </button>
      ) : (
        <div
          className="chat-dock__panel"
          data-resizing={String(isResizing)}
          data-resized={String(Boolean(manualHeight))}
          data-size={state}
          ref={panelRef}
          style={panelStyle}
        >
          <div
            className="chat-dock__resize-handle"
            data-testid="chat-dock-resize-handle"
            role="separator"
            aria-label="Resize chat dock"
            aria-orientation="horizontal"
            onPointerDown={startPanelResize}
          />
          <div className="chat-input-row chat-dock__header">
            {state === 'full' ? (
              <div className="chat-input-row" style={{ gridTemplateColumns: 'auto 1fr' }}>
                <Search size={15} />
                <input className="chat-input" placeholder="Search room history" />
              </div>
            ) : (
              <strong>Room chat</strong>
            )}
            <select
              className="chat-voice-select chat-lang-select"
              aria-label="Speech language"
              value={speechLanguage}
              onChange={(event) => onSpeechLanguageChange?.(event.target.value as SpeechLanguage)}
            >
              {languageOptions.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
            <select
              className="chat-voice-select"
              aria-label="Speech voice"
              value={speechVoice}
              onChange={(event) => onSpeechVoiceChange?.(event.target.value as SpeechVoice)}
            >
              {voiceOptions.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
            <div className="chat-dock__actions" data-testid="chat-dock-actions">
              <button
                className="round-button"
                type="button"
                aria-label={speechEnabled ? 'Mute speech' : 'Unmute speech'}
                data-active={String(!speechEnabled)}
                onClick={() => onSpeechEnabledChange?.(!speechEnabled)}
              >
                {speechEnabled ? <Volume2 size={14} /> : <VolumeX size={14} />}
              </button>
              <button
                className="round-button handsfree-toggle"
                type="button"
                data-active={String(handsFree)}
                aria-pressed={handsFree}
                aria-label={handsFree ? 'Disable hands-free mode' : 'Enable hands-free mode'}
                title="Hands-free conversation (preview): listen → send → speak → resume"
                onClick={onHandsFreeToggle}
              >
                <Headphones size={14} />
              </button>
              <button className="round-button" type="button" aria-label="Expand chat dock" onClick={expandDock}>
                <Expand size={14} />
              </button>
              <button className="round-button" type="button" aria-label="Close chat dock" onClick={() => onStateChange('closed')}>
                <X size={14} />
              </button>
            </div>
            {handsFree || handsFreeState !== 'off' || isSpeechPlaying || speechPlaybackError ? (
              <div className="chat-dock__header-status">
                {handsFree || handsFreeState !== 'off' ? (
                  <span
                    className="handsfree-state"
                    data-state={normalizedHandsFreeState}
                    aria-live="polite"
                    title={handsFreeError || 'Barge-in policy: microphone is paused while the assistant is speaking.'}
                  >
                    Hands-free: {handsFreeStage.title}{handsFreeError ? ` · ${handsFreeError}` : ''}
                  </span>
                ) : null}
                {isSpeechPlaying ? (
                  <button className="speech-stop-all" type="button" onClick={onSpeechStop}>
                    Остановить всё это
                  </button>
                ) : null}
                {speechPlaybackError ? (
                  <span
                    className="speech-error"
                    data-testid="speech-error"
                    role="alert"
                    title={speechPlaybackError}
                  >
                    {speechPlaybackError}
                  </span>
                ) : null}
              </div>
            ) : null}
          </div>
          {showBridgeDiagnostics ? (
          <div
            className="agent-activity"
            data-testid="agent-activity"
            data-state={agentActivity.state}
            title={agentActivity.detail}
          >
            <span className="agent-activity__dot" />
            <span className="agent-activity__label">{agentActivity.label}</span>
            <span className="agent-activity__detail">{agentActivity.detail}</span>
            {agentActivity.latestHeartbeat ? (
              <span className="agent-activity__heartbeat">heartbeat {agentActivity.latestHeartbeat}</span>
            ) : null}
          </div>
          ) : null}
          {showAvatarDebug && avatarCueDiagnostics.length ? (
            <div className="avatar-cue-debug" data-testid="avatar-cue-debug" aria-label="Avatar cue diagnostics">
              <span className="avatar-cue-debug__title">Avatar cues</span>
              {avatarCueDiagnostics.map((cue, index) => (
                <code key={`${cue.messageId}-${cue.kind}-${index}`}>{cue.kind}: {cue.payload}</code>
              ))}
            </div>
          ) : null}
          {closedHandsFreeActive ? (
            <div
              className="handsfree-primary"
              data-testid="handsfree-primary"
              data-state={normalizedHandsFreeState}
              aria-live="polite"
            >
              <span className="handsfree-primary__icon" aria-hidden="true">
                <Mic size={16} />
              </span>
              <span className="handsfree-primary__copy">
                <strong>{handsFreeStage.title}</strong>
                <small>{handsFreeError || handsFreeStage.detail}</small>
              </span>
              <Waveform
                active={voiceStatus === 'recording' && normalizedHandsFreeState === 'listening'}
                bars={9}
                level={normalizedVoiceLevel}
              />
              <button
                className="handsfree-primary__action"
                type="button"
                onClick={handsFreePrimaryAction.onClick}
              >
                {handsFreePrimaryAction.label}
              </button>
            </div>
          ) : null}
          <div className="chat-messages" ref={messagesRef}>
            {visibleMessages.map((message) => (
              <div className="chat-message" key={message.id}>
                <div className="chat-message__author">{message.authorId}</div>
                <div className="chat-message__body">
                  {agentResultReview(message) ? (
                    <div className="agent-result-card" data-testid="agent-result-card">
                      <div className="agent-result-card__eyebrow">Agent result · review before merge</div>
                      <strong>{agentResultReview(message)?.summary}</strong>
                      {agentResultReview(message)?.files.length ? (
                        <ul aria-label="Changed files">
                          {agentResultReview(message)?.files.map((file) => <li key={file}>{file}</li>)}
                        </ul>
                      ) : null}
                      {agentResultReview(message)?.checks.length ? (
                        <div className="agent-result-card__checks">
                          {agentResultReview(message)?.checks.map((check) => <span key={check}>{check}</span>)}
                        </div>
                      ) : null}
                      <small>Accept/reject is manual for now: inspect diff, verify checks, then commit or revert.</small>
                    </div>
                  ) : (
                    <div className="chat-message__text">{isAgentMessage(message) ? sanitizeAssistantVisibleText(message.text) : message.text}</div>
                  )}
                  {isAgentMessage(message) ? (
                    <button
                      className="chat-message__play"
                      aria-label={`Play response from ${message.authorId}`}
                      data-active={String(speechPlayingMessageId === message.id)}
                      data-testid="assistant-message-play"
                      type="button"
                      onClick={() => onSpeechPlayMessage?.(message)}
                    >
                      <Play size={11} />
                      <span>Проиграть</span>
                    </button>
                  ) : null}
                </div>
              </div>
            ))}
          </div>
          <form
            className="chat-input-row"
            onSubmit={(event) => {
              event.preventDefault();
              const text = composerValue.trim();
              if (text) {
                onSend(text);
                setSuppressedVoiceDraft('');
                setValue('');
              }
            }}
          >
            {voiceStatus !== 'idle' || voiceDraft || voiceError ? (
              <div
                className="voice-feedback"
                data-testid="voice-feedback"
                data-status={voiceStatus}
                data-level={normalizedVoiceLevel.toFixed(2)}
                style={micLevelStyle}
                role={voiceStatus === 'error' ? 'alert' : 'status'}
                aria-live={voiceStatus === 'error' ? 'assertive' : 'polite'}
              >
                {isVoiceRecording ? (
                  <>
                    <span className="voice-feedback__meter" data-level={normalizedVoiceLevel.toFixed(2)} aria-hidden="true">
                      {[0.72, 1, 0.86, 0.94].map((weight, index) => (
                        <span
                          key={index}
                          style={{
                            '--voice-meter-level': Math.max(0.08, normalizedVoiceLevel * weight).toFixed(3),
                          } as CSSProperties}
                        />
                      ))}
                    </span>
                    <span>Recording...</span>
                  </>
                ) : null}
                {isVoiceStarting ? 'Starting microphone...' : null}
                {voiceStatus === 'transcribing' ? 'Transcribing voice...' : null}
                {voiceStatus === 'ready' && voiceDraft ? 'Transcript ready to send' : null}
                {voiceStatus === 'error' ? (
                  <span data-testid="voice-error">{voiceError || 'Voice input failed. Tap the mic to try again.'}</span>
                ) : null}
              </div>
            ) : null}
            <input
              ref={inputRef}
              className="chat-input"
              placeholder="@agent or speak"
              value={composerValue}
              aria-controls={mentionSuggestions.length ? 'mention-menu' : undefined}
              aria-expanded={Boolean(mentionSuggestions.length)}
              onChange={(event) => {
                setActiveMentionIndex(0);
                const draft = voiceDraft.trim();
                setSuppressedVoiceDraft(draft && event.target.value.includes(draft) ? draft : '');
                setValue(event.target.value);
              }}
              onKeyDown={onComposerKeyDown}
            />
            {mentionSuggestions.length ? (
              <div className="mention-menu" data-testid="mention-menu" id="mention-menu" role="listbox">
                {mentionSuggestions.map((agent, index) => (
                  <button
                    className="mention-menu__item"
                    data-active={String(index === activeMention)}
                    key={agent.id}
                    role="option"
                    type="button"
                    aria-selected={index === activeMention}
                    onClick={() => applyMention(agent)}
                  >
                    <span>{agent.name}</span>
                    <small>{agent.state}</small>
                  </button>
                ))}
              </div>
            ) : null}
            <button
              className="round-button"
              type="button"
              aria-label={micLabel}
              title={micLabel}
              data-active={String(isVoiceActive)}
              data-voice-status={voiceStatus}
              data-level={normalizedVoiceLevel.toFixed(2)}
              style={micLevelStyle}
              disabled={micDisabled}
              onClick={() => {
                const draft = voiceDraft.trim();
                setSuppressedVoiceDraft('');
                if (!isVoiceActive && draft) setValue((current) => appendComposerText(current, draft));
                onVoiceToggle?.();
              }}
            >
              <Mic size={14} color={isVoiceActive ? '#34d399' : voiceStatus === 'error' ? '#f87171' : 'var(--indigo)'} />
            </button>
            <button className="round-button" type="submit" aria-label="Send message">
              <Send size={14} />
            </button>
          </form>
        </div>
      )}
    </section>
  );
}
