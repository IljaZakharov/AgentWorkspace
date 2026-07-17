import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Agent, Message, SpeechLanguage, SpeechVoice } from '@/types/domain';
import { agentAuthorKeys, isAgentAuthorId } from '@/lib/agentIdentity';
import { sanitizeAssistantVisibleText } from '@/lib/assistantText';

const NON_AGENT_AUTHORS = new Set(['admin', 'browser', 'me', 'system', 'user']);
const CYRILLIC_RE = /[\u0400-\u04FF]/;
const SPEECH_LOCK_KEY = 'voice-hub:speech-lock';
const SPEECH_LOCK_TTL_MS = 30_000;

type KokoroPlayer = {
  enqueue: (payload: {
    text: string;
    turnId?: string;
    actorName?: string;
    source?: string;
    lang?: string;
  }) => Promise<unknown> | unknown;
  stop?: () => void;
};

declare global {
  interface Window {
    createKokoroPlayer?: (options?: {
      voice?: string;
      setStatus?: (message: string, level?: string) => void;
    }) => KokoroPlayer;
    voiceHubKokoro?: KokoroPlayer;
    voiceHubKokoroVoice?: SpeechVoice;
  }
}

let kokoroScriptPromise: Promise<void> | null = null;
const speechOwnerId = `speech-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

function normalize(value: string) {
  return value.trim().toLowerCase();
}

function isAgentAuthor(authorId: string, agentNames: Set<string>) {
  const author = normalize(authorId);
  if (!author || NON_AGENT_AUTHORS.has(author)) return false;
  // Recognizes bare names, the generic "agent" sender, and the bridge-style
  // decorated "Agent [label]" / "Name [label]" form (the default actorName a
  // room-owned voice reply arrives with).
  return isAgentAuthorId(authorId, agentNames);
}

function resolveSpeechLanguage(text: string, language: SpeechLanguage) {
  if (language !== 'auto') return language;
  if (CYRILLIC_RE.test(text)) return 'ru-RU';
  return navigator.language || 'en-US';
}

function claimSpeechLock() {
  if (typeof window === 'undefined') return false;
  const now = Date.now();
  try {
    const current = JSON.parse(window.localStorage.getItem(SPEECH_LOCK_KEY) || '{}') as {
      owner?: string;
      expiresAt?: number;
    };
    if (current.owner && current.owner !== speechOwnerId && Number(current.expiresAt || 0) > now) {
      return false;
    }
    window.localStorage.setItem(
      SPEECH_LOCK_KEY,
      JSON.stringify({ owner: speechOwnerId, expiresAt: now + SPEECH_LOCK_TTL_MS }),
    );
    const next = JSON.parse(window.localStorage.getItem(SPEECH_LOCK_KEY) || '{}') as {
      owner?: string;
    };
    return next.owner === speechOwnerId;
  } catch {
    return true;
  }
}

export function stopAgentSpeech() {
  if (typeof window === 'undefined') return;
  window.speechSynthesis?.cancel();
  window.voiceHubKokoro?.stop?.();
}

function loadKokoroPlayerScript() {
  if (typeof window === 'undefined') return Promise.resolve();
  if (window.createKokoroPlayer) return Promise.resolve();
  if (!kokoroScriptPromise) {
    kokoroScriptPromise = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = '/kokoro-player.js';
      script.async = true;
      script.onload = () => resolve();
      script.onerror = () => reject(new Error('Kokoro player failed to load'));
      document.head.append(script);
    });
  }
  return kokoroScriptPromise;
}

// Resolves to a user-facing "unavailable" message when playback could not run,
// or `null` when audio was started/queued successfully. Real failures throw.
async function speakAgentText(
  text: string,
  message: Message,
  language: SpeechLanguage,
  voice: SpeechVoice,
  isCancelled: () => boolean,
): Promise<string | null> {
  if (!text || typeof window === 'undefined') return null;
  if (isCancelled()) return null;
  if (!claimSpeechLock()) return null;
  const lang = resolveSpeechLanguage(text, language);
  stopAgentSpeech();
  if (isCancelled()) return null;

  const useBrowserVoice = voice === 'browser' || voice.startsWith('browser:');
  if (useBrowserVoice) {
    if (window.speechSynthesis && typeof SpeechSynthesisUtterance !== 'undefined') {
      if (isCancelled()) return null;
      const utterance = new SpeechSynthesisUtterance(text);
      let utteranceLang = lang;
      if (voice.startsWith('browser:')) {
        const voiceURI = voice.slice('browser:'.length);
        const match = window.speechSynthesis.getVoices().find((item) => item.voiceURI === voiceURI);
        if (match) {
          utterance.voice = match;
          utteranceLang = match.lang || lang;
        }
      }
      utterance.lang = utteranceLang;
      utterance.rate = 1;
      utterance.pitch = 1;
      window.speechSynthesis.speak(utterance);
      return null;
    }
    return 'Browser speech synthesis is unavailable on this device.';
  }

  if (lang.toLowerCase().startsWith('ru')) {
    return 'Russian playback is unavailable for the current voice. Pick a Russian-capable browser voice.';
  }

  await loadKokoroPlayerScript();
  if (isCancelled()) return null;
  if (window.voiceHubKokoro && window.voiceHubKokoroVoice !== voice) {
    window.voiceHubKokoro.stop?.();
    window.voiceHubKokoro = undefined;
  }
  if (!window.voiceHubKokoro && window.createKokoroPlayer) {
    window.voiceHubKokoro = window.createKokoroPlayer({
      voice,
      setStatus: (status, level) => {
        console.info(`[agent speech:${level || 'info'}] ${status}`);
      },
    });
    window.voiceHubKokoroVoice = voice;
  }
  if (!window.voiceHubKokoro) {
    return 'Speech voice could not be loaded. Try another voice or reload the room.';
  }
  if (isCancelled()) return null;
  await window.voiceHubKokoro.enqueue({
    text,
    turnId: message.id,
    actorName: message.authorId,
    source: 'agent_response',
    lang,
  });
  return null;
}

export function useAgentSpeech(
  messages: Message[],
  agents: Agent[],
  language: SpeechLanguage = 'auto',
  ready = true,
  enabled = true,
  voice: SpeechVoice = 'af_heart',
) {
  const [playingMessageId, setPlayingMessageId] = useState<string | null>(null);
  const [playbackError, setPlaybackError] = useState<string | null>(null);
  const baselineRef = useRef(false);
  const currentMessageRef = useRef<Message | null>(null);
  const enabledRef = useRef(enabled);
  const languageRef = useRef(language);
  const playTokenRef = useRef(0);
  const spokenTextRef = useRef(new Map<string, string>());
  const timersRef = useRef(new Map<string, number>());
  const lastQueuedIdRef = useRef<string | null>(null);
  const speechSettingsRef = useRef({ language, voice });
  const voiceRef = useRef(voice);
  const agentNames = useMemo(() => agentAuthorKeys(agents), [agents]);

  useEffect(() => {
    enabledRef.current = enabled;
  }, [enabled]);

  useEffect(() => {
    languageRef.current = language;
  }, [language]);

  useEffect(() => {
    voiceRef.current = voice;
  }, [voice]);

  const stopSpeech = useCallback(() => {
    playTokenRef.current += 1;
    for (const timer of timersRef.current.values()) window.clearTimeout(timer);
    timersRef.current.clear();
    currentMessageRef.current = null;
    stopAgentSpeech();
    setPlayingMessageId(null);
    setPlaybackError(null);
  }, []);

  // Manual play (`auto` omitted) speaks the whole selected message. Auto play of
  // streaming updates on the same message id speaks only the newly appended
  // sanitized suffix when the previous spoken text is a prefix — this prevents
  // the cumulative "1, then 1+2, then 1+2+3" batch replay. A non-prefix rewrite
  // is treated as a single replacement (spoken once), never cumulatively.
  const playMessage = useCallback((message: Message, options?: { auto?: boolean }) => {
    const fullText = sanitizeAssistantVisibleText(message.text);
    if (!enabledRef.current || !fullText) return;

    let speakText = fullText;
    if (options?.auto) {
      const previous = spokenTextRef.current.get(message.id);
      if (previous === fullText) return;
      if (previous && fullText.startsWith(previous)) {
        speakText = fullText.slice(previous.length).trim();
      }
      if (!speakText) {
        spokenTextRef.current.set(message.id, fullText);
        return;
      }
    }

    for (const timer of timersRef.current.values()) window.clearTimeout(timer);
    timersRef.current.clear();
    const token = playTokenRef.current + 1;
    playTokenRef.current = token;
    currentMessageRef.current = message;
    setPlaybackError(null);
    setPlayingMessageId(message.id);
    speakAgentText(speakText, message, languageRef.current, voiceRef.current, () => playTokenRef.current !== token)
      .then((unavailable) => {
        if (unavailable && playTokenRef.current === token) setPlaybackError(unavailable);
      })
      .catch((error) => {
        console.warn('agent speech failed', error);
        if (playTokenRef.current === token) {
          setPlaybackError('Audio playback failed. Check your audio output and try again.');
        }
      })
      .finally(() => {
        if (playTokenRef.current === token) setPlayingMessageId(null);
      });
    spokenTextRef.current.set(message.id, fullText);
  }, []);

  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      for (const timer of timers.values()) window.clearTimeout(timer);
      timers.clear();
      stopAgentSpeech();
    };
  }, []);

  useEffect(() => {
    const changed = speechSettingsRef.current.language !== language || speechSettingsRef.current.voice !== voice;
    speechSettingsRef.current = { language, voice };
    if (!changed || !playingMessageId || !currentMessageRef.current || !enabled) return;
    playMessage(currentMessageRef.current);
  }, [enabled, language, playMessage, playingMessageId, voice]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (!ready) return;
    if (!enabled) {
      window.setTimeout(stopSpeech, 0);
      return;
    }

    if (!baselineRef.current) {
      for (const message of messages) {
        const text = sanitizeAssistantVisibleText(message.text);
        if (text) spokenTextRef.current.set(message.id, text);
      }
      baselineRef.current = true;
      return;
    }

    const latestAgentMessage = [...messages]
      .reverse()
      .find((message) => sanitizeAssistantVisibleText(message.text) && isAgentAuthor(message.authorId, agentNames));

    if (!latestAgentMessage) return;

    for (const [messageId, timer] of timersRef.current.entries()) {
      if (messageId !== latestAgentMessage.id) {
        window.clearTimeout(timer);
        timersRef.current.delete(messageId);
      }
    }

    for (const message of [latestAgentMessage]) {
      const text = sanitizeAssistantVisibleText(message.text);
      if (!text || !isAgentAuthor(message.authorId, agentNames)) continue;
      if (spokenTextRef.current.get(message.id) === text) continue;
      if (lastQueuedIdRef.current && lastQueuedIdRef.current !== message.id) stopAgentSpeech();
      lastQueuedIdRef.current = message.id;

      const existingTimer = timersRef.current.get(message.id);
      if (existingTimer) window.clearTimeout(existingTimer);

      const timer = window.setTimeout(() => {
        if (spokenTextRef.current.get(message.id) === text) return;
        playMessage(message, { auto: true });
        timersRef.current.delete(message.id);
      }, 900);
      timersRef.current.set(message.id, timer);
    }
  }, [agentNames, enabled, messages, playMessage, ready, stopSpeech]);

  return {
    isPlaying: Boolean(playingMessageId),
    playbackError,
    playMessage,
    playingMessageId,
    stopSpeech,
  };
}
