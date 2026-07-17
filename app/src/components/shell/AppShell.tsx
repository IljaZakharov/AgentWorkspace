import { Check, Pencil, Trash2, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AddAgentPanel } from '@/components/agents/AddAgentPanel';
import { AgentRail } from '@/components/agents/AgentRail';
import { AgentSettingsPanel } from '@/components/agents/AgentSettingsPanel';
import { ArchivePanel } from '@/components/archive/ArchivePanel';
import { AvatarFullscreen } from '@/components/avatar/AvatarFullscreen';
import { BackgroundPicker } from '@/components/background/BackgroundPicker';
import { Canvas } from '@/components/canvas/Canvas';
import { ChatDock } from '@/components/chat/ChatDock';
import { loadDebugSettings } from '@/components/settings/debugSettings';
import { SettingsPanel } from '@/components/settings/SettingsPanel';
import { Background } from '@/components/shell/Background';
import { isLikelyAssistantEcho } from '@/components/shell/assistantEcho';
import { UtilityRow } from '@/components/utility/UtilityRow';
import { mockCards } from '@/data/mockState';
import { agentAuthorKeys, isAgentAuthorId, mergeAgents } from '@/lib/agentIdentity';
import { chromeModeForBackground } from '@/lib/luminance';
import { useAgentSpeech } from '@/hooks/useAgentSpeech';
import { useRoomConnection } from '@/hooks/useRoomConnection';
import { useUIStore } from '@/state/uiStore';
import type { Agent, HandsFreeState, SpeechLanguage, SpeechVoice } from '@/types/domain';

const SPEECH_LANGUAGE_STORAGE_KEY = 'voice-hub:speech-language';
const SPEECH_ENABLED_STORAGE_KEY = 'voice-hub:speech-enabled';
const SPEECH_VOICE_STORAGE_KEY = 'voice-hub:speech-voice';
const HANDS_FREE_LISTEN_MS = 6_500;
const HANDS_FREE_RESUME_AFTER_AGENT_MS = 2_500;
const HANDS_FREE_AGENT_TIMEOUT_MS = 45_000;

function normalizeId(value: string) {
  return value.toLowerCase().replace(/[^a-z0-9_-]+/g, '-') || 'agent';
}

function loadSpeechLanguage(): SpeechLanguage {
  if (typeof window === 'undefined') return 'auto';
  const stored = window.localStorage.getItem(SPEECH_LANGUAGE_STORAGE_KEY);
  return stored || 'auto';
}

function loadSpeechEnabled() {
  if (typeof window === 'undefined') return true;
  return window.localStorage.getItem(SPEECH_ENABLED_STORAGE_KEY) !== '0';
}

function loadSpeechVoice(): SpeechVoice {
  if (typeof window === 'undefined') return 'af_heart';
  const stored = window.localStorage.getItem(SPEECH_VOICE_STORAGE_KEY);
  return stored || 'af_heart';
}

function isStandaloneDisplayMode() {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(display-mode: standalone)').matches ||
    window.matchMedia('(display-mode: fullscreen)').matches ||
    window.matchMedia('(display-mode: minimal-ui)').matches;
}

function isTouchBrowserViewport() {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(max-width: 1180px)').matches &&
    window.matchMedia('(pointer: coarse)').matches;
}

function getVisualViewportBottomReserve() {
  if (typeof window === 'undefined' || !window.visualViewport) return 0;
  const viewport = window.visualViewport;
  return Math.max(0, Math.round(window.innerHeight - viewport.height - viewport.offsetTop));
}

export function AppShell() {
  const [agents, setAgents] = useState<Agent[]>([]);
  const [roomSwitcherOpen, setRoomSwitcherOpen] = useState(false);
  const [roomLinkDraft, setRoomLinkDraft] = useState('');
  const [editingRoomId, setEditingRoomId] = useState<string | null>(null);
  const [pendingDeleteRoomId, setPendingDeleteRoomId] = useState<string | null>(null);
  const [roomTitleDraft, setRoomTitleDraft] = useState('');
  const [roomActionError, setRoomActionError] = useState<string | null>(null);
  const [speechEnabled, setSpeechEnabled] = useState(loadSpeechEnabled);
  const [speechLanguage, setSpeechLanguage] = useState<SpeechLanguage>(loadSpeechLanguage);
  const [speechVoice, setSpeechVoice] = useState<SpeechVoice>(loadSpeechVoice);
  const [handsFree, setHandsFree] = useState(false);
  const [handsFreePaused, setHandsFreePaused] = useState(false);
  const [handsFreeState, setHandsFreeState] = useState<HandsFreeState>('off');
  const [handsFreeError, setHandsFreeError] = useState<string | null>(null);
  const [debugSettings, setDebugSettings] = useState(loadDebugSettings);
  const handsFreeListenTimerRef = useRef<number | null>(null);
  const handsFreeRestartTimerRef = useRef<number | null>(null);
  const speechPlayingRef = useRef(false);
  const handsFreeAgentTimeoutTimerRef = useRef<number | null>(null);
  const handsFreePendingResponseRef = useRef(false);
  const handsFreeSentMessageCountRef = useRef(0);
  const handsFreeLastSentDraftRef = useRef('');
  const handsFreeFatalErrorRef = useRef<string | null>(null);
  const failHandsFree = useCallback((fallback: string, err?: unknown) => {
    const message = err instanceof Error ? err.message : typeof err === 'string' ? err : fallback;
    handsFreeFatalErrorRef.current = message;
    setHandsFreeError(message);
    setHandsFreeState('error');
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    const updateMobileBrowserBottom = () => {
      if (!isTouchBrowserViewport() || isStandaloneDisplayMode()) {
        root.style.setProperty('--mobile-browser-bottom', '0px');
        return;
      }
      const reserve = Math.max(getVisualViewportBottomReserve(), 84);
      root.style.setProperty('--mobile-browser-bottom', `${reserve}px`);
    };

    updateMobileBrowserBottom();
    window.visualViewport?.addEventListener('resize', updateMobileBrowserBottom);
    window.visualViewport?.addEventListener('scroll', updateMobileBrowserBottom);
    window.addEventListener('resize', updateMobileBrowserBottom);
    window.addEventListener('orientationchange', updateMobileBrowserBottom);
    return () => {
      window.visualViewport?.removeEventListener('resize', updateMobileBrowserBottom);
      window.visualViewport?.removeEventListener('scroll', updateMobileBrowserBottom);
      window.removeEventListener('resize', updateMobileBrowserBottom);
      window.removeEventListener('orientationchange', updateMobileBrowserBottom);
      root.style.removeProperty('--mobile-browser-bottom');
    };
  }, []);

  const roomConnection = useRoomConnection();
  const {
    activeAgentId,
    background,
    chatState,
    chromeMode,
    fullscreenAgentId,
    openPanel,
    openPdfId,
    setActiveAgent,
    setBackground,
    setChatState,
    setChromeMode,
    setFullscreenAgent,
    setOpenPanel,
    setOpenPdf,
  } = useUIStore();

  const effectiveChrome = useMemo(() => {
    if (chromeMode !== 'auto') return chromeMode;
    return chromeModeForBackground(background.css);
  }, [background.css, chromeMode]);

  useEffect(() => {
    document.documentElement.dataset.chrome = effectiveChrome;
  }, [effectiveChrome]);

  useEffect(() => {
    window.localStorage.setItem(SPEECH_LANGUAGE_STORAGE_KEY, speechLanguage);
  }, [speechLanguage]);

  useEffect(() => {
    window.localStorage.setItem(SPEECH_ENABLED_STORAGE_KEY, speechEnabled ? '1' : '0');
  }, [speechEnabled]);

  useEffect(() => {
    window.localStorage.setItem(SPEECH_VOICE_STORAGE_KEY, speechVoice);
  }, [speechVoice]);

  const cards = roomConnection.roomSnapshotReady ? roomConnection.cards : mockCards;
  const messages = roomConnection.messages;
  const realAgents = useMemo(
    () => mergeAgents(agents, roomConnection.participants),
    [agents, roomConnection.participants],
  );
  const visibleAgents = realAgents;
  const speakingAgents = useMemo(
    () => visibleAgents.filter((agent) => !agent.muted),
    [visibleAgents],
  );
  const speechControls = useAgentSpeech(
    messages,
    speakingAgents,
    speechLanguage,
    roomConnection.roomSnapshotReady,
    speechEnabled,
    speechVoice,
  );
  const stopSpeech = speechControls.stopSpeech;
  useEffect(() => {
    speechPlayingRef.current = speechControls.isPlaying;
  }, [speechControls.isPlaying]);

  useEffect(() => {
    if (roomConnection.voiceActivity?.type === 'stt_start') {
      stopSpeech();
    }
  }, [roomConnection.voiceActivity, stopSpeech]);
  const toggleAgentMute = (id: string) => {
    speechControls.stopSpeech();
    setAgents((current) => {
      if (current.some((agent) => agent.id === id)) {
        return current.map((agent) =>
          agent.id === id ? { ...agent, muted: !agent.muted, speaking: false } : agent,
        );
      }
      const liveAgent = visibleAgents.find((agent) => agent.id === id);
      return liveAgent ? [...current, { ...liveAgent, muted: true, speaking: false }] : current;
    });
  };
  const agentSettingsTarget = visibleAgents.find((agent) => agent.id === activeAgentId) || null;
  const roomTitle = roomConnection.room?.title || 'Voice Hub';
  const currentRoomLabel = roomConnection.access?.roomId || roomConnection.status;
  const currentRoomUrl = roomConnection.access
    ? `${window.location.origin}${window.location.pathname}?room=${encodeURIComponent(roomConnection.access.roomId)}&key=${encodeURIComponent(roomConnection.access.key)}`
    : window.location.href;
  const roomReady = roomConnection.roomSnapshotReady;

  const selectSavedRoom = (item: { roomId: string; key: string }) => {
    if (item.roomId === roomConnection.access?.roomId) return;
    window.location.assign(`${window.location.pathname}?room=${encodeURIComponent(item.roomId)}&key=${encodeURIComponent(item.key)}`);
  };

  const beginRenameRoom = (item: { roomId: string; title?: string }) => {
    setPendingDeleteRoomId(null);
    setRoomActionError(null);
    setEditingRoomId(item.roomId);
    setRoomTitleDraft(item.title || 'Voice Hub room');
  };

  const submitRenameRoom = (item: { roomId: string; key: string }) => {
    const nextTitle = roomTitleDraft.trim();
    if (!nextTitle) return;
    roomConnection.renameSavedRoom({ roomId: item.roomId, key: item.key }, nextTitle)
      .then(() => {
        setEditingRoomId(null);
        setRoomActionError(null);
      })
      .catch((err) => setRoomActionError(err instanceof Error ? err.message : 'Rename failed'));
  };

  const submitDeleteRoom = (item: { roomId: string; key: string }) => {
    roomConnection.deleteSavedRoom({ roomId: item.roomId, key: item.key })
      .then(() => {
        setPendingDeleteRoomId(null);
        setEditingRoomId(null);
        setRoomActionError(null);
      })
      .catch((err) => setRoomActionError(err instanceof Error ? err.message : 'Delete failed'));
  };

  const renderRoomList = (emptyText: string) => (
    <div className="room-switcher__list">
      {roomConnection.roomHistory.length ? (
        roomConnection.roomHistory.map((item) => {
          const active = item.roomId === roomConnection.access?.roomId;
          const editing = editingRoomId === item.roomId;
          const confirmingDelete = pendingDeleteRoomId === item.roomId;
          const updated = item.updatedAt ? new Date(item.updatedAt).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' }) : 'saved';
          const title = item.title || 'Voice Hub room';
          return (
            <div className="room-switcher__item" data-active={String(active)} key={item.roomId}>
              {editing ? (
                <form className="room-switcher__rename" onSubmit={(event) => { event.preventDefault(); submitRenameRoom(item); }}>
                  <input className="input room-switcher__rename-input" aria-label={`Rename ${title}`} autoFocus value={roomTitleDraft} onChange={(event) => setRoomTitleDraft(event.target.value)} />
                  <button className="room-switcher__icon-button" type="submit" aria-label="Save room name"><Check size={15} /></button>
                  <button className="room-switcher__icon-button" type="button" aria-label="Cancel rename" onClick={() => setEditingRoomId(null)}><X size={15} /></button>
                </form>
              ) : (
                <>
                  <button className="room-switcher__select" type="button" onClick={() => selectSavedRoom(item)}>
                    <span>{title}</span>
                    <small>{active ? 'current room' : updated} · {item.roomId}</small>
                  </button>
                  <div className="room-switcher__actions">
                    <button className="room-switcher__icon-button" type="button" aria-label={`Rename ${title}`} onClick={() => beginRenameRoom(item)}><Pencil size={15} /></button>
                    {confirmingDelete ? (
                      <>
                        <button className="room-switcher__confirm-delete" type="button" onClick={() => submitDeleteRoom(item)}>Delete</button>
                        <button className="room-switcher__icon-button" type="button" aria-label="Cancel delete" onClick={() => setPendingDeleteRoomId(null)}><X size={15} /></button>
                      </>
                    ) : (
                      <button className="room-switcher__icon-button room-switcher__icon-button--danger" type="button" aria-label={`Delete ${title}`} onClick={() => { setEditingRoomId(null); setPendingDeleteRoomId(item.roomId); }}><Trash2 size={15} /></button>
                    )}
                  </div>
                </>
              )}
            </div>
          );
        })
      ) : (
        <div className="room-switcher__empty">{emptyText}</div>
      )}
      {roomActionError ? <div className="room-switcher__error">{roomActionError}</div> : null}
    </div>
  );

  const latestHandsFreeAgentMessageIndex = useMemo(() => {
    const agentNames = agentAuthorKeys(visibleAgents);
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const message = messages[index];
      if (isAgentAuthorId(message.authorId, agentNames)) {
        return index;
      }
    }
    return -1;
  }, [messages, visibleAgents]);

  const latestHandsFreeAgentMessageText = useMemo(() => {
    return latestHandsFreeAgentMessageIndex >= 0 ? messages[latestHandsFreeAgentMessageIndex]?.text || '' : '';
  }, [latestHandsFreeAgentMessageIndex, messages]);

  useEffect(() => {
    return () => {
      if (handsFreeListenTimerRef.current) window.clearTimeout(handsFreeListenTimerRef.current);
      if (handsFreeRestartTimerRef.current) window.clearTimeout(handsFreeRestartTimerRef.current);
      if (handsFreeAgentTimeoutTimerRef.current) window.clearTimeout(handsFreeAgentTimeoutTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!handsFree || roomConnection.voiceStatus !== 'recording') {
      if (handsFreeListenTimerRef.current) {
        window.clearTimeout(handsFreeListenTimerRef.current);
        handsFreeListenTimerRef.current = null;
      }
      return;
    }
    handsFreeListenTimerRef.current = window.setTimeout(() => {
      roomConnection.stopVoice();
    }, HANDS_FREE_LISTEN_MS);
  }, [handsFree, roomConnection]);

  /* eslint-disable react-hooks/set-state-in-effect -- Hands-free is an imperative voice-loop state machine: it reacts to recorder, playback, and room connection state and must update the visible state from those external signals. Keep the effect centralized so timers/refs stay in sync. */
  useEffect(() => {
    if (!handsFree) {
      setHandsFreeState('off');
      handsFreePendingResponseRef.current = false;
      handsFreeLastSentDraftRef.current = '';
      handsFreeFatalErrorRef.current = null;
      setHandsFreePaused(false);
      setHandsFreeError(null);
      if (handsFreeRestartTimerRef.current) window.clearTimeout(handsFreeRestartTimerRef.current);
      if (handsFreeAgentTimeoutTimerRef.current) window.clearTimeout(handsFreeAgentTimeoutTimerRef.current);
      return;
    }

    if (handsFreePaused) {
      if (handsFreeListenTimerRef.current) window.clearTimeout(handsFreeListenTimerRef.current);
      if (handsFreeRestartTimerRef.current) window.clearTimeout(handsFreeRestartTimerRef.current);
      if (handsFreeAgentTimeoutTimerRef.current) window.clearTimeout(handsFreeAgentTimeoutTimerRef.current);
      handsFreePendingResponseRef.current = false;
      if (roomConnection.voiceStatus === 'recording') roomConnection.stopVoice();
      setHandsFreeState('paused');
      return;
    }

    if (handsFreeFatalErrorRef.current) {
      setHandsFreeState('error');
      setHandsFreeError(handsFreeFatalErrorRef.current);
      return;
    }

    if (roomConnection.voiceStatus === 'error') {
      failHandsFree(roomConnection.voiceError || 'Voice capture failed; hands-free paused. Toggle it off/on to retry.');
      return;
    }
    if (roomConnection.status !== 'connected') {
      setHandsFreeState('paused');
      return;
    }
    if (speechControls.isPlaying) {
      setHandsFreeState('speaking');
      return;
    }
    if (roomConnection.voiceStatus === 'starting' || roomConnection.voiceStatus === 'recording') {
      setHandsFreeState('listening');
      return;
    }
    if (roomConnection.voiceStatus === 'transcribing') {
      setHandsFreeState('thinking');
      return;
    }
    if (handsFreePendingResponseRef.current) {
      if (latestHandsFreeAgentMessageIndex >= handsFreeSentMessageCountRef.current) {
        handsFreePendingResponseRef.current = false;
        setHandsFreeError(null);
        if (handsFreeAgentTimeoutTimerRef.current) window.clearTimeout(handsFreeAgentTimeoutTimerRef.current);
        handsFreeAgentTimeoutTimerRef.current = null;
        setHandsFreeState('speaking');
        if (handsFreeRestartTimerRef.current) window.clearTimeout(handsFreeRestartTimerRef.current);
        handsFreeRestartTimerRef.current = window.setTimeout(() => {
          if (!speechPlayingRef.current) {
            roomConnection.startVoice({ mode: 'hands-free' }).catch((err) => {
              console.error('hands-free resume failed', err);
              failHandsFree('Hands-free resume failed; toggle it off/on to retry.', err);
            });
          }
        }, HANDS_FREE_RESUME_AFTER_AGENT_MS);
      } else {
        setHandsFreeState('thinking');
        if (!handsFreeAgentTimeoutTimerRef.current) {
          handsFreeAgentTimeoutTimerRef.current = window.setTimeout(() => {
            if (!handsFreePendingResponseRef.current) return;
            const message = 'Agent response timed out; hands-free paused. Toggle it off/on to retry.';
            handsFreePendingResponseRef.current = false;
            handsFreeFatalErrorRef.current = message;
            setHandsFreeError(message);
            setHandsFreeState('error');
          }, HANDS_FREE_AGENT_TIMEOUT_MS);
        }
      }
      return;
    }

    if (roomConnection.voiceStatus === 'ready') {
      const text = roomConnection.voiceDraft.trim();
      if (text && isLikelyAssistantEcho(text, latestHandsFreeAgentMessageText)) {
        handsFreeLastSentDraftRef.current = text;
        handsFreePendingResponseRef.current = false;
        setHandsFreeError('Ignored likely assistant echo; microphone will resume.');
        setHandsFreeState('speaking');
        if (handsFreeRestartTimerRef.current) window.clearTimeout(handsFreeRestartTimerRef.current);
        handsFreeRestartTimerRef.current = window.setTimeout(() => {
          roomConnection.startVoice({ mode: 'hands-free' }).catch((err) => {
            console.error('hands-free echo-guard resume failed', err);
            failHandsFree('Hands-free resume failed; toggle it off/on to retry.', err);
          });
        }, HANDS_FREE_RESUME_AFTER_AGENT_MS);
      } else if (text && handsFreeLastSentDraftRef.current !== text) {
        handsFreeLastSentDraftRef.current = text;
        handsFreePendingResponseRef.current = true;
        handsFreeSentMessageCountRef.current = messages.length;
        setHandsFreeError(null);
        if (handsFreeAgentTimeoutTimerRef.current) window.clearTimeout(handsFreeAgentTimeoutTimerRef.current);
        handsFreeAgentTimeoutTimerRef.current = null;
        setHandsFreeState('thinking');
        roomConnection.sendMessage(text).catch((err) => {
          console.error('hands-free send failed', err);
          failHandsFree('hands-free send failed', err);
        });
      } else if (!text) {
        roomConnection.startVoice({ mode: 'hands-free' }).catch((err) => {
          console.error('hands-free restart failed', err);
          failHandsFree('Hands-free restart failed; toggle it off/on to retry.', err);
        });
      }
      return;
    }

    setHandsFreeState('listening');
    roomConnection.startVoice({ mode: 'hands-free' }).catch((err) => {
      console.error('hands-free start failed', err);
      failHandsFree('Hands-free start failed; toggle it off/on to retry.', err);
    });
  }, [
    failHandsFree,
    handsFree,
    handsFreePaused,
    latestHandsFreeAgentMessageIndex,
    latestHandsFreeAgentMessageText,
    messages.length,
    roomConnection,
    speechControls.isPlaying,
  ]);
  /* eslint-enable react-hooks/set-state-in-effect */

  if (!roomReady) {
    return (
      <div className="app-shell app-shell--room-gate" data-testid="app-shell">
        <Background background={background} />
        <section className="room-start" data-testid="room-start">
          <div className="room-switcher room-switcher--start">
            <div className="room-switcher__header">
              <div>
                <div className="room-switcher__eyebrow">Voice Hub</div>
                <div className="room-switcher__title">Choose a room</div>
                <div className="room-switcher__meta">
                  Connecting to a room first. The desktop and agents will appear once you're in.
                </div>
              </div>
              <span className="room-switcher__live" data-status={roomConnection.status}>
                {roomConnection.status}
              </span>
            </div>
            {roomConnection.error ? <div className="room-start__error">{roomConnection.error}</div> : null}
            <form
              className="room-switcher__join"
              onSubmit={(event) => {
                event.preventDefault();
                try {
                  const url = new URL(roomLinkDraft.trim(), window.location.origin);
                  const roomId = url.searchParams.get('room');
                  const key = url.searchParams.get('key');
                  if (!roomId || !key) return;
                  window.location.href = `${window.location.pathname}?room=${encodeURIComponent(roomId)}&key=${encodeURIComponent(key)}`;
                } catch {
                  // Keep the user's text intact so they can fix the link.
                }
              }}
            >
              <input
                className="input room-switcher__input"
                aria-label="Room link"
                placeholder="Paste room link"
                value={roomLinkDraft}
                onChange={(event) => setRoomLinkDraft(event.target.value)}
              />
              <button className="text-button text-button--primary" type="submit">
                Open
              </button>
            </form>
            <div className="room-switcher__section-head">
              <div>
                <div className="room-switcher__name">Saved rooms</div>
                <div className="room-switcher__meta">Or create a new dev room.</div>
              </div>
              <button
                className="text-button"
                type="button"
                aria-label="New room"
                onClick={() => {
                  roomConnection.createNewRoom().catch((err) => {
                    console.error('create room failed', err);
                  });
                }}
              >
                New room
              </button>
            </div>
{renderRoomList('No saved rooms yet. Paste a room link or create a new room.')}
          </div>
        </section>
      </div>
    );
  }

  return (
    <div className="app-shell" data-testid="app-shell">
      <Background background={background} />
      <div className="top-room">
        <button
          className="top-room__button"
          type="button"
          aria-expanded={roomSwitcherOpen}
          aria-label="Choose your workspace"
          onClick={() => setRoomSwitcherOpen((open) => !open)}
        >
          <span className="top-room__eyebrow">Choose your workspace</span>
          <span className="top-room__title">{roomTitle}</span>
          <span className="top-room__key">
            {roomConnection.status === 'connected' ? currentRoomLabel : roomConnection.status}
          </span>
        </button>
        {roomSwitcherOpen ? (
          <div className="room-switcher" data-testid="room-switcher">
            <div className="room-switcher__header">
              <div>
                <div className="room-switcher__eyebrow">Workspace</div>
                <div className="room-switcher__title">Choose your workspace</div>
                <div className="room-switcher__meta">Choose your workspace without accidentally creating a new one.</div>
              </div>
              <span className="room-switcher__live" data-status={roomConnection.status}>
                {roomConnection.status === 'connected' ? 'live' : roomConnection.status}
              </span>
            </div>
            <div className="room-switcher__current">
              <div>
                <div className="room-switcher__name">{roomTitle}</div>
                <div className="room-switcher__meta">{currentRoomLabel}</div>
              </div>
              <button
                className="text-button"
                type="button"
                onClick={() => {
                  navigator.clipboard?.writeText(currentRoomUrl).catch(() => {});
                }}
              >
                Copy link
              </button>
            </div>
            <div className="room-switcher__section-head">
              <div>
                <div className="room-switcher__name">Saved rooms</div>
                <div className="room-switcher__meta">New room — explicit only, via the button below.</div>
              </div>
              <button
                className="text-button"
                type="button"
                aria-label="New room"
                onClick={() => {
                  roomConnection.createNewRoom().catch((err) => {
                    console.error('create room failed', err);
                  });
                  setRoomSwitcherOpen(false);
                }}
              >
                New room
              </button>
            </div>
{renderRoomList('No saved rooms yet. Current room will appear here after it opens.')}
          </div>
        ) : null}
      </div>
      <Canvas
        activeAvatarAgentId={visibleAgents.find((agent) => agent.hasAvatar)?.id || null}
        cards={cards}
        selectionHighlights={roomConnection.selectionHighlights}
        onAddCard={(type, point) => {
          roomConnection.addCard(type, point).catch((err) => {
            console.error('create workspace object failed', err);
          });
        }}
        onAttachDocument={(file, point) =>
          roomConnection.attachDocument(file, point).catch((err) => {
            // Re-throw so the canvas can surface a user-facing import error; the
            // log keeps the underlying cause available for diagnostics.
            console.error('attach document failed', err);
            throw err;
          })
        }
        onAttachLink={(url, point) => {
          roomConnection.attachLink(url, point).catch((err) => {
            console.error('attach link failed', err);
          });
        }}
        onAttachText={(text, point) => {
          roomConnection.attachText(text, point).catch((err) => {
            console.error('attach text failed', err);
          });
        }}
        onAddTodoItem={(cardId) => {
          roomConnection.addTodoItem(cardId).catch((err) => {
            console.error('add todo item failed', err);
          });
        }}
        onDeleteCard={(cardId) => {
          roomConnection.deleteCard(cardId).catch((err) => {
            console.error('delete card failed', err);
          });
        }}
        onMoveCard={(cardId, point) => {
          roomConnection.moveCard(cardId, point).catch((err) => {
            console.error('move card failed', err);
          });
        }}
        onResizeCard={(cardId, size) => {
          roomConnection.resizeCard(cardId, size).catch((err) => {
            console.error('resize card failed', err);
          });
        }}
        onRemoveTodoItem={(cardId, itemIndex) => {
          roomConnection.removeTodoItem(cardId, itemIndex).catch((err) => {
            console.error('remove todo item failed', err);
          });
        }}
        onToggleTodoItem={(cardId, itemIndex) => {
          roomConnection.toggleTodoItem(cardId, itemIndex).catch((err) => {
            console.error('toggle todo item failed', err);
          });
        }}
        openPdfId={openPdfId}
        onUpdateMarkdownCard={(cardId, markdown) => {
          roomConnection.updateMarkdownCard(cardId, markdown).catch((err) => {
            console.error('update markdown card failed', err);
          });
        }}
        onUpdateNoteCard={(cardId, content) => {
          roomConnection.updateNoteCard(cardId, content).catch((err) => {
            console.error('update note card failed', err);
          });
        }}
        onUpdateCardTitle={(cardId, title) => {
          roomConnection.updateCardTitle(cardId, title).catch((err) => {
            console.error('update card title failed', err);
          });
        }}
        onUpdateTodoItemText={(cardId, itemIndex, text) => {
          roomConnection.updateTodoItemText(cardId, itemIndex, text).catch((err) => {
            console.error('update todo item failed', err);
          });
        }}
        onOpenPdf={setOpenPdf}
        onClosePdf={() => setOpenPdf(null)}
        onRefreshLink={(cardId) => {
          roomConnection.refreshLinkCard(cardId).catch((err) => {
            console.error('refresh link metadata failed', err);
          });
        }}
        onUpdateLinkUrl={(cardId, url) => {
          roomConnection.updateLinkUrl(cardId, url).catch((err) => {
            console.error('update link url failed', err);
          });
        }}
        onTextSelection={(cardId, selection) => {
          roomConnection.publishSelectionHighlight(cardId, selection).catch((err) => {
            console.error('publish selection failed', err);
          });
        }}
      />
      <AgentRail
        activeId={activeAgentId}
        agents={visibleAgents}
        onActivate={setActiveAgent}
        onAdd={() => setOpenPanel('addAgent')}
        onSettings={(id) => {
          setActiveAgent(id);
          setOpenPanel('agentSettings');
        }}
        showBridgeDiagnostics={debugSettings.bridgeDiagnostics}
        onToggleMute={toggleAgentMute}
      />
      <UtilityRow
        background={background}
        onArchive={() => setOpenPanel(openPanel === 'archive' ? 'none' : 'archive')}
        onBackground={() => setOpenPanel(openPanel === 'background' ? 'none' : 'background')}
        onChrome={() => setChromeMode(effectiveChrome === 'dark' ? 'light' : 'dark')}
        onSettings={() => setOpenPanel(openPanel === 'settings' ? 'none' : 'settings')}
        trashCount={(roomConnection.trashedCards ?? []).length}
      />
      <ChatDock
        agents={visibleAgents}
        isSpeechPlaying={speechControls.isPlaying}
        messages={messages}
        speechEnabled={speechEnabled}
        speechLanguage={speechLanguage}
        speechPlaybackError={speechControls.playbackError}
        speechPlayingMessageId={speechControls.playingMessageId}
        speechVoice={speechVoice}
        state={chatState}
        handsFree={handsFree}
        handsFreeState={handsFreeState}
        handsFreeError={handsFreeError}
        voiceDraft={roomConnection.voiceDraft}
        voiceError={roomConnection.voiceError}
        voiceLevel={roomConnection.voiceLevel}
        voiceStatus={roomConnection.voiceStatus}
        onStateChange={setChatState}
        onSpeechEnabledChange={(enabled) => {
          setSpeechEnabled(enabled);
          if (!enabled) speechControls.stopSpeech();
        }}
        onSpeechLanguageChange={setSpeechLanguage}
        onSpeechPlayMessage={speechControls.playMessage}
        onSpeechStop={speechControls.stopSpeech}
        onSpeechVoiceChange={setSpeechVoice}
        onHandsFreeToggle={() => {
          if (handsFree) {
            speechControls.stopSpeech();
            setHandsFreePaused(false);
            if (roomConnection.voiceStatus === 'recording') roomConnection.stopVoice();
          } else {
            setHandsFreePaused(false);
            handsFreeFatalErrorRef.current = null;
            setHandsFreeError(null);
            // Re-enabling after a prior voice error must also clear the stuck
            // room voiceStatus so the loop can start capture instead of failing.
            roomConnection.clearVoiceError();
          }
          setHandsFree((enabled) => !enabled);
        }}
        onHandsFreePause={() => {
          speechControls.stopSpeech();
          if (handsFreeListenTimerRef.current) window.clearTimeout(handsFreeListenTimerRef.current);
          if (handsFreeRestartTimerRef.current) window.clearTimeout(handsFreeRestartTimerRef.current);
          if (handsFreeAgentTimeoutTimerRef.current) window.clearTimeout(handsFreeAgentTimeoutTimerRef.current);
          handsFreePendingResponseRef.current = false;
          setHandsFreePaused(true);
          setHandsFree(true);
          if (roomConnection.voiceStatus === 'recording') roomConnection.stopVoice();
          setHandsFreeState('paused');
        }}
        onHandsFreeResume={() => {
          handsFreeFatalErrorRef.current = null;
          handsFreePendingResponseRef.current = false;
          handsFreeLastSentDraftRef.current = '';
          // Clear any recoverable room voice error first: otherwise the hands-free
          // effect reads voiceStatus==='error' and re-fails before it can retry
          // startVoice(), so the user-driven retry would loop straight back to Error.
          roomConnection.clearVoiceError();
          setHandsFreeError(null);
          setHandsFreePaused(false);
          setHandsFree(true);
        }}
        showAvatarDebug={debugSettings.avatarDebug}
        showBridgeDiagnostics={debugSettings.bridgeDiagnostics}
        showServiceMessages={debugSettings.serviceMessages}
        onSend={(text) => {
          roomConnection.clearVoiceDraft();
          roomConnection.sendMessage(text).catch((err) => {
            console.error('send room message failed', err);
          });
        }}
        onVoiceToggle={() => {
          roomConnection.toggleVoice().catch((err) => {
            console.error('voice capture failed', err);
          });
        }}
      />
      {openPanel === 'addAgent' ? (
        <AddAgentPanel
          onCancel={(invite) => {
            if (invite?.agentLabel || invite?.agentUrl) {
              const id = `${roomConnection.access?.roomId || 'room'}:agent:${normalizeId(invite.agentLabel || '')}`;
              setAgents((current) => current.filter((agent) => agent.id !== id || agent.state !== 'connecting'));
            }
            setOpenPanel('none');
          }}
          onCreate={async (draft) => {
            const invite = await roomConnection.createAgent({
              name: draft.name,
              connector: draft.connector,
            });
            const id = `${roomConnection.access?.roomId || 'room'}:agent:${normalizeId(invite.agentLabel || draft.name)}`;
            setAgents((current) => [
              ...current.filter((agent) => agent.id !== id),
              {
                id,
                name: draft.name,
                letter: draft.letter,
                color: draft.color,
                state: 'connecting',
                speaking: false,
                hasAvatar: draft.hasAvatar,
                connector: draft.connector,
                inviteUrl: invite.agentUrl,
                inviteLabel: invite.agentLabel || draft.name,
              },
            ]);
            return invite;
          }}
        />
      ) : null}
      {openPanel === 'background' ? (
        <BackgroundPicker
          activeId={background.id}
          onSelect={(next) => {
            setBackground(next);
            setOpenPanel('none');
          }}
        />
      ) : null}
      {openPanel === 'agentSettings' && agentSettingsTarget ? (
        <AgentSettingsPanel
          agent={agentSettingsTarget}
          onClose={() => setOpenPanel('none')}
          onToggleMute={toggleAgentMute}
        />
      ) : null}
      {openPanel === 'archive' ? (
        <ArchivePanel
          trashedCards={roomConnection.trashedCards ?? []}
          onClose={() => setOpenPanel('none')}
          onEmptyTrash={() => {
            roomConnection.emptyTrash().catch((err) => {
              console.error('empty trash failed', err);
            });
          }}
          onPermanentDelete={(cardId) => {
            roomConnection.permanentlyDeleteCard(cardId).catch((err) => {
              console.error('permanent delete failed', err);
            });
          }}
          onRestore={(cardId) => {
            roomConnection.restoreCard(cardId).catch((err) => {
              console.error('restore card failed', err);
            });
          }}
        />
      ) : null}
      {openPanel === 'settings' ? <SettingsPanel onChange={setDebugSettings} onClose={() => setOpenPanel('none')} /> : null}
      {fullscreenAgentId ? <AvatarFullscreen onClose={() => setFullscreenAgent(null)} /> : null}
    </div>
  );
}
