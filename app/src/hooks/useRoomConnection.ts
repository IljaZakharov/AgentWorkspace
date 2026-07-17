import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  createAgentInvite,
  createObjectHighlight,
  createRoom,
  createUploadIntent,
  createWorkspaceObject,
  deleteRoom,
  fetchLinkPreview,
  forgetRoomAccess,
  deleteWorkspaceObject,
  emptyWorkspaceTrash,
  loadLastRoomAccess,
  loadRoomHistory,
  loadStoredRoomAccess,
  persistAccessInUrl,
  rememberRoomAccess,
  renameRoom,
  renameRoomHistoryItem,
  roomAccessFromLocation,
  roomWebSocketUrl,
  sendRoomMessage,
  sendSttChunk,
  storeRoomAccess,
  permanentlyDeleteWorkspaceObject,
  restoreWorkspaceObject,
  updateWorkspaceObject,
  uploadFileToIntent,
} from '@/lib/hubClient';
import {
  applyRealtimeEvent,
  cardTypeToHubObject,
  hubEventToVoiceActivity,
  hubEventsToMessages,
  hubObjectToCard,
  hubRoomToRoom,
  normalizeLinkUrl,
} from '@/lib/hubMapping';
import { normalizeVoiceInputLevel } from '@/types/domain';
import type {
  AgentConnector,
  Card,
  CardSelectionHighlight,
  CardType,
  Message,
  Point,
  Room,
  RoomConnectionStatus,
  Size,
  VoiceActivity,
  VoiceCaptureSession,
  VoiceMode,
  VoiceStatus,
} from '@/types/domain';
import type {
  HubAgentInvite,
  HubCreateObjectInput,
  HubParticipant,
  HubRoomAccess,
  HubRoomBookmark,
  HubRoomEvent,
  HubSnapshotMessage,
  HubWorkspaceObject,
} from '@/types/hub';

declare global {
  interface Window {
    webkitAudioContext?: typeof AudioContext;
    SpeechRecognition?: BrowserSpeechRecognitionConstructor;
    webkitSpeechRecognition?: BrowserSpeechRecognitionConstructor;
  }
}

const VOICE_SEGMENT_MS = 30_000;
const VOICE_FINAL_DATA_GRACE_MS = 75;
const VOICE_LATE_BROWSER_FINAL_MS = 2_000;
const VOICE_STT_MODE_STORAGE_KEY = 'voice-hub:stt-mode';
const COMMON_STT_HALLUCINATIONS = new Set([
  normalizeTranscriptSegment("I'm not sure if I'm going to be able to make it to the meeting today."),
]);

type VoiceSttMode = 'auto' | 'browser' | 'backend' | 'both';
type BrowserSpeechRecognitionAlternative = {
  transcript?: string;
};
type BrowserSpeechRecognitionResult = {
  isFinal: boolean;
  0?: BrowserSpeechRecognitionAlternative;
};
type BrowserSpeechRecognitionEvent = {
  resultIndex?: number;
  results: ArrayLike<BrowserSpeechRecognitionResult>;
};
type BrowserSpeechRecognitionErrorEvent = {
  error?: string;
  message?: string;
};
type BrowserSpeechRecognition = {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: BrowserSpeechRecognitionEvent) => void) | null;
  onerror: ((event: BrowserSpeechRecognitionErrorEvent) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort?: () => void;
};
type BrowserSpeechRecognitionConstructor = new () => BrowserSpeechRecognition;

type VoiceSession = VoiceCaptureSession & {
  recorder: MediaRecorder;
  stream: MediaStream;
  stopLevelMonitor?: () => void;
  pending: Promise<void>;
  sttMode: VoiceSttMode;
  backendSttEnabled: boolean;
  browserSttEnabled: boolean;
  browserRecognition?: BrowserSpeechRecognition;
  browserInterimTranscript: string;
  browserRecognitionDone: Promise<void>;
  resolveBrowserRecognitionDone?: () => void;
  finalized: boolean;
  finalizedTranscript: string;
  acceptLateBrowserFinalUntil: number;
};

function isSnapshot(message: HubRoomEvent | HubSnapshotMessage): message is HubSnapshotMessage {
  return message.type === 'room_snapshot';
}

function mapObjects(objects: HubWorkspaceObject[] = []) {
  return objects
    .filter((object) => !object.trashedAt)
    .map(hubObjectToCard)
    .filter((card): card is Card => Boolean(card));
}

function mapTrashedObjects(objects: HubWorkspaceObject[] = []) {
  return objects
    .filter((object) => Boolean(object.trashedAt))
    .map(hubObjectToCard)
    .filter((card): card is Card => Boolean(card));
}

function agentDisplayName(participant: HubParticipant) {
  const raw = participant.name || 'Agent';
  return raw.match(/^Agent\s+\[([^\]]+)\]$/i)?.[1] || raw;
}

function agentPresenceMessages(participants: HubParticipant[], ts = Date.now()) {
  return participants
    .filter((participant) => participant.kind === 'agent' && participant.connected)
    .map((participant) => ({
      id: `system-${participant.id}-connected`,
      authorId: 'system',
      text: `${agentDisplayName(participant)} connected`,
      ts,
      tags: ['system'],
    }));
}

function agentPresenceChanges(
  previous: Map<string, boolean>,
  participants: HubParticipant[],
  ts = Date.now(),
) {
  return participants
    .filter((participant) => participant.kind === 'agent')
    .flatMap((participant) => {
      const id = participant.id || `${participant.roomId || 'room'}:agent:${agentDisplayName(participant)}`;
      const connected = Boolean(participant.connected);
      if (previous.get(id) === connected) return [];
      return [{
        id: `system-${id}-${connected ? 'connected' : 'disconnected'}-${ts}`,
        authorId: 'system',
        text: `${agentDisplayName(participant)} ${connected ? 'connected' : 'disconnected'}`,
        ts,
        tags: ['system'],
      }];
    });
}


function agentStatusTimelineMessage(event: HubRoomEvent, ts = Date.now()): Message | null {
  if (event.type !== 'agent_status') return null;
  const participant = event.participant;
  const participantName = participant ? agentDisplayName(participant) : undefined;
  const name = participantName || event.actorName || 'Agent bridge';
  const bridgeStatus = String(event.bridgeStatus || event.status || 'status').toLowerCase();
  const queueLength = Number(event.queueLength);
  const details = [
    name + ' ' + bridgeStatus,
    event.busy ? 'busy' : '',
    Number.isFinite(queueLength) && queueLength > 0 ? 'queue ' + queueLength : '',
    event.error ? 'error: ' + String(event.error).slice(0, 120) : '',
  ].filter(Boolean);
  return {
    id: ['system-agent-status', participant?.id || name, bridgeStatus, event.reason || 'status', ts].join('-'),
    authorId: 'system',
    text: details.join(' · '),
    ts,
    tags: ['system', 'agent-status'],
  };
}

function presenceMap(participants: HubParticipant[]) {
  return new Map(
    participants
      .filter((participant) => participant.kind === 'agent')
      .map((participant) => [participant.id || agentDisplayName(participant), Boolean(participant.connected)]),
  );
}

function mergeAgentStatusParticipant(
  participants: HubParticipant[],
  event: HubRoomEvent,
): HubParticipant[] {
  if (event.type !== 'agent_status' || !event.participant) return participants;
  const incoming = event.participant;
  const participantId = incoming.id || event.actorName || 'agent-bridge';
  const bridgeStatus = String(event.bridgeStatus || event.status || 'status').toLowerCase();
  const capabilities = {
    ...(incoming.capabilities || {}),
    status: bridgeStatus,
    busy: Boolean(event.busy),
    ...(Number.isFinite(Number(event.queueLength)) ? { queueLength: Number(event.queueLength) } : {}),
    ...(event.error ? { error: event.error } : {}),
  };
  const nextParticipant: HubParticipant = {
    ...incoming,
    id: participantId,
    kind: incoming.kind || 'agent',
    connected: event.status === 'disconnected' ? false : incoming.connected !== false,
    capabilities,
  };
  const existingIndex = participants.findIndex((participant) => {
    return participant.id === participantId || (incoming.name && participant.name === incoming.name);
  });
  if (existingIndex < 0) return [...participants, nextParticipant];
  return participants.map((participant, index) => (
    index === existingIndex
      ? {
          ...participant,
          ...nextParticipant,
          capabilities: { ...(participant.capabilities || {}), ...capabilities },
        }
      : participant
  ));
}

function describeMicError(err: unknown) {
  if (err instanceof Error) {
    const name = err.name;
    if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') {
      return 'Microphone permission denied. Allow mic access in your browser, then try again.';
    }
    if (name === 'NotFoundError' || name === 'DevicesNotFoundError' || name === 'OverconstrainedError') {
      return 'No microphone was found. Connect a mic and try again.';
    }
    if (name === 'NotReadableError' || name === 'TrackStartError') {
      return 'Microphone is busy or unavailable. Close other apps using it and try again.';
    }
    // Our own explicit guard messages are already user-safe; pass them through.
    if (err.message) return err.message;
  }
  return 'Microphone capture failed. Try again.';
}

function randomTurnId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `voice-${crypto.randomUUID()}`;
  }
  return `voice-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function preferredMimeType() {
  const candidates = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'];
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') return '';
  return candidates.find((type) => MediaRecorder.isTypeSupported(type)) || '';
}

function extensionForMimeType(mimeType: string) {
  const type = mimeType.split(';')[0]?.trim().toLowerCase();
  if (type === 'audio/mp4') return 'm4a';
  if (type === 'audio/ogg') return 'ogg';
  if (type === 'audio/wav') return 'wav';
  return 'webm';
}

function createVoiceLevelMonitor(stream: MediaStream, onLevel: (level: number) => void) {
  const AudioContextCtor = window.AudioContext || window.webkitAudioContext;
  if (!AudioContextCtor) return undefined;

  const audioContext = new AudioContextCtor();
  const analyser = audioContext.createAnalyser();
  analyser.fftSize = 256;
  analyser.smoothingTimeConstant = 0.72;
  const source = audioContext.createMediaStreamSource(stream);
  const samples = new Uint8Array(analyser.fftSize);
  let frameId = 0;
  let stopped = false;
  let smoothedLevel = 0;

  source.connect(analyser);
  audioContext.resume?.().catch(() => undefined);

  const tick = () => {
    if (stopped) return;
    analyser.getByteTimeDomainData(samples);
    let sumSquares = 0;
    for (const sample of samples) {
      const centered = (sample - 128) / 128;
      sumSquares += centered * centered;
    }
    const rms = Math.sqrt(sumSquares / samples.length);
    const normalized = rms < 0.012 ? 0 : normalizeVoiceInputLevel((rms - 0.012) * 7.5);
    smoothedLevel = smoothedLevel * 0.62 + normalized * 0.38;
    onLevel(normalizeVoiceInputLevel(smoothedLevel));
    frameId = window.requestAnimationFrame(tick);
  };

  frameId = window.requestAnimationFrame(tick);

  return () => {
    stopped = true;
    if (frameId) window.cancelAnimationFrame(frameId);
    try {
      source.disconnect();
      analyser.disconnect();
    } catch {
      // Disconnect can throw if the browser has already torn the graph down.
    }
    audioContext.close().catch(() => undefined);
    onLevel(0);
  };
}

function normalizeTranscriptSegment(value: string) {
  return value.toLowerCase().replace(/\s+/g, ' ').replace(/[^\p{L}\p{N}\s]+/gu, '').trim();
}

function shouldDropTranscriptSegment(transcript: string, previousTranscript: string, mode: VoiceMode) {
  const normalizedTranscript = normalizeTranscriptSegment(transcript);
  if (!normalizedTranscript) return true;
  const normalizedPrevious = normalizeTranscriptSegment(previousTranscript);
  if (mode === 'hands-free' && normalizedTranscript === normalizedPrevious) return true;
  return Boolean(normalizedPrevious) && COMMON_STT_HALLUCINATIONS.has(normalizedTranscript);
}

function parseVoiceSttMode(value: unknown): VoiceSttMode | null {
  const normalized = String(value || '').trim().toLowerCase();
  if (normalized === 'auto' || normalized === 'browser' || normalized === 'backend' || normalized === 'both') {
    return normalized;
  }
  return null;
}

function configuredVoiceSttMode(): VoiceSttMode {
  const params = new URLSearchParams(window.location.search);
  const viteEnv = (import.meta as { env?: Record<string, string | undefined> }).env;
  return parseVoiceSttMode(params.get('stt') || params.get('voiceStt')) ||
    parseVoiceSttMode(window.localStorage.getItem(VOICE_STT_MODE_STORAGE_KEY)) ||
    parseVoiceSttMode(viteEnv?.VITE_VOICE_STT_MODE) ||
    'auto';
}

function getBrowserSpeechRecognitionCtor() {
  return window.SpeechRecognition || window.webkitSpeechRecognition;
}

function isLikelyMobileBrowser() {
  if (navigator.maxTouchPoints > 1) return true;
  if (window.matchMedia?.('(pointer: coarse)').matches) return true;
  return /\b(Android|iPhone|iPad|iPod|Mobile)\b/i.test(navigator.userAgent || '');
}

function shouldUseBrowserSpeechRecognition(sttMode: VoiceSttMode, browserSttAvailable: boolean) {
  if (!browserSttAvailable) return false;
  if (sttMode === 'browser' || sttMode === 'both') return true;
  if (sttMode === 'auto') return isLikelyMobileBrowser();
  return false;
}

function languageForBrowserSpeechRecognition() {
  return navigator.language || 'en-US';
}

function browserSpeechErrorMessage(event: BrowserSpeechRecognitionErrorEvent) {
  const detail = event.message || event.error || 'speech recognition failed';
  return `Browser speech recognition failed: ${detail}`;
}

function transcriptFromBrowserResult(result: BrowserSpeechRecognitionResult) {
  return String(result[0]?.transcript || '').replace(/\s+/g, ' ').trim();
}

function startBrowserSpeechRecognition(
  session: VoiceSession,
  onDraft: (draft: string) => void,
  onLateFinalDraft: (draft: string) => void,
  onError: (message: string) => void,
) {
  const SpeechRecognitionCtor = getBrowserSpeechRecognitionCtor();
  if (!SpeechRecognitionCtor) return false;

  const recognition = new SpeechRecognitionCtor();
  session.browserRecognitionDone = new Promise((resolve) => {
    session.resolveBrowserRecognitionDone = resolve;
  });
  recognition.continuous = true;
  recognition.interimResults = true;
  recognition.lang = languageForBrowserSpeechRecognition();
  recognition.onresult = (event) => {
    const finalSegments: string[] = [];
    const interimSegments: string[] = [];
    const startIndex = Math.max(0, Number(event.resultIndex || 0));
    for (let index = startIndex; index < event.results.length; index += 1) {
      const result = event.results[index];
      if (!result) continue;
      const transcript = transcriptFromBrowserResult(result);
      if (!transcript) continue;
      if (result.isFinal) finalSegments.push(transcript);
      else interimSegments.push(transcript);
    }
    const finalTranscript = finalSegments.join(' ').trim();
    if (session.finalized) {
      if (!finalTranscript || Date.now() > session.acceptLateBrowserFinalUntil) return;
      if (shouldDropTranscriptSegment(finalTranscript, session.finalizedTranscript, session.mode)) return;
      session.finalizedTranscript = [session.finalizedTranscript, finalTranscript].filter(Boolean).join(' ');
      onLateFinalDraft(session.finalizedTranscript);
      return;
    }
    if (finalTranscript && !shouldDropTranscriptSegment(finalTranscript, session.transcript, session.mode)) {
      session.transcript = [session.transcript, finalTranscript].filter(Boolean).join(' ');
      session.lastTranscript = finalTranscript;
    }
    session.browserInterimTranscript = interimSegments.join(' ').trim();
    const draft = [session.transcript, session.browserInterimTranscript].filter(Boolean).join(' ').trim();
    if (draft) onDraft(draft);
  };
  recognition.onerror = (event) => {
    session.resolveBrowserRecognitionDone?.();
    session.browserSttEnabled = false;
    if (session.sttMode === 'auto') session.backendSttEnabled = true;
    if (!session.backendSttEnabled) onError(browserSpeechErrorMessage(event));
  };
  recognition.onend = () => {
    session.browserSttEnabled = false;
    session.resolveBrowserRecognitionDone?.();
  };
  recognition.start();
  session.browserRecognition = recognition;
  session.browserSttEnabled = true;
  return true;
}

function stopBrowserSpeechRecognition(session: VoiceSession) {
  const recognition = session.browserRecognition;
  if (!recognition) return session.browserRecognitionDone;
  session.browserRecognition = undefined;
  try {
    recognition.stop();
  } catch {
    try {
      recognition.abort?.();
    } catch {
      // The browser can already have stopped recognition when MediaRecorder ends.
    }
  }
  return session.browserRecognitionDone;
}

function waitForBrowserSpeechFinal(session: VoiceSession, timeoutMs: number) {
  if (!session.browserSttEnabled && !session.browserRecognition) return Promise.resolve();
  const recognition = session.browserRecognition;
  return Promise.race([
    stopBrowserSpeechRecognition(session),
    new Promise<void>((resolve) => window.setTimeout(() => {
      if (recognition) {
        try {
          recognition.abort?.();
        } catch {
          // The browser may already have released the recognizer; finalization
          // should continue so the next dictation attempt is not blocked.
        }
      }
      session.resolveBrowserRecognitionDone?.();
      resolve();
    }, timeoutMs)),
  ]);
}

async function blobToBase64(blob: Blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  for (let index = 0; index < bytes.length; index += 1) binary += String.fromCharCode(bytes[index]);
  return btoa(binary);
}

function objectTypeForFile(file: File) {
  const type = file.type.toLowerCase();
  const name = file.name.toLowerCase();
  if (type === 'application/pdf' || name.endsWith('.pdf')) return 'pdf';
  if (type.startsWith('image/')) return 'image';
  if (type.startsWith('audio/')) return 'voice_clip';
  return 'file';
}

function documentObjectForFile(
  file: File,
  point: Point,
  storedContent: Record<string, unknown>,
): HubCreateObjectInput {
  const type = objectTypeForFile(file);
  return {
    type,
    x: Math.round(point.x),
    y: Math.round(point.y),
    width: type === 'pdf' ? 420 : type === 'image' ? 300 : 340,
    height: type === 'pdf' ? 170 : type === 'image' ? 220 : 140,
    content: {
      ...storedContent,
      name: file.name || 'Document',
      filename: file.name || 'Document',
      contentType: file.type || 'application/octet-stream',
      sizeBytes: file.size,
      pages: 1,
    },
  };
}


function cardContentPatch(card: Card, content: Record<string, unknown>) {
  return card.title ? { title: card.title, ...content } : content;
}

function replaceCard(cards: Card[], cardId: string, nextCard: Card) {
  return cards.map((card) => (card.id === cardId ? nextCard : card));
}

export function useRoomConnection() {
  const [access, setAccess] = useState<HubRoomAccess | null>(null);
  const [room, setRoom] = useState<Room | null>(null);
  const [status, setStatus] = useState<RoomConnectionStatus>('idle');
  const [error, setError] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [cards, setCards] = useState<Card[]>([]);
  const [trashedCards, setTrashedCards] = useState<Card[]>([]);
  const [selectionHighlights, setSelectionHighlights] = useState<Record<string, CardSelectionHighlight[]>>({});
  const [participants, setParticipants] = useState<HubParticipant[]>([]);
  const [agentStatus, setAgentStatus] = useState<'connected' | 'disconnected'>('disconnected');
  const [voiceStatus, setVoiceStatus] = useState<VoiceStatus>('idle');
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [voiceDraft, setVoiceDraft] = useState('');
  const [voiceChunkCount, setVoiceChunkCount] = useState(0);
  const [voiceLevel, setVoiceLevel] = useState(0);
  const [voiceActivity, setVoiceActivity] = useState<VoiceActivity | null>(null);
  const [roomHistory, setRoomHistory] = useState<HubRoomBookmark[]>([]);
  const [roomSnapshotReady, setRoomSnapshotReady] = useState(false);
  const socketRef = useRef<WebSocket | null>(null);
  const voiceRef = useRef<VoiceSession | null>(null);
  const voiceStartPendingRef = useRef(false);
  const agentPresenceRef = useRef<Map<string, boolean>>(new Map());
  const agentStatusTimelineRef = useRef<Map<string, string>>(new Map());

  useEffect(() => {
    let cancelled = false;

    async function resolveAccess() {
      setStatus('connecting');
      setError(null);
      try {
        const existing =
          roomAccessFromLocation(window.location) ||
          loadStoredRoomAccess(window.sessionStorage) ||
          loadLastRoomAccess(window.localStorage);
        if (!existing) {
          if (cancelled) return;
          setRoomHistory(loadRoomHistory(window.localStorage));
          setStatus('idle');
          setAccess(null);
          return;
        }
        const next = existing;
        if (cancelled) return;
        storeRoomAccess(window.sessionStorage, next);
        rememberRoomAccess(window.localStorage, next);
        setRoomHistory(loadRoomHistory(window.localStorage));
        persistAccessInUrl(next, window.history, window.location);
        setAccess(next);
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'room connection failed');
          setStatus('error');
        }
      }
    }

    resolveAccess();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!access) return undefined;

    const socket = new WebSocket(roomWebSocketUrl(access, window.location));
    socketRef.current = socket;

    socket.addEventListener('open', () => {
      setStatus('connected');
      socket.send(JSON.stringify({ type: 'hello', kind: 'browser' }));
    });

    socket.addEventListener('message', (message) => {
      let parsed: HubRoomEvent | HubSnapshotMessage | null = null;
      try {
        parsed = JSON.parse(String(message.data));
      } catch {
        return;
      }
      if (!parsed) return;

      if (isSnapshot(parsed)) {
        const nextParticipants = parsed.participants || [];
        setRoomSnapshotReady(true);
        setRoom(hubRoomToRoom(parsed.room || { id: parsed.roomId }));
        if (access) {
          rememberRoomAccess(window.localStorage, access, parsed.room || { title: parsed.roomId });
          setRoomHistory(loadRoomHistory(window.localStorage));
        }
        setMessages([
          ...hubEventsToMessages(parsed.events || []),
          ...agentPresenceMessages(nextParticipants),
        ]);
        setCards(mapObjects(parsed.objects));
        setTrashedCards(mapTrashedObjects(parsed.objects));
        setParticipants(nextParticipants);
        agentPresenceRef.current = presenceMap(nextParticipants);
        return;
      }

      if (parsed.type === 'participants') {
        const next = 'participants' in parsed && Array.isArray(parsed.participants)
          ? (parsed.participants as HubParticipant[])
          : [];
        const changes = agentPresenceChanges(agentPresenceRef.current, next);
        setParticipants(next);
        agentPresenceRef.current = presenceMap(next);
        if (changes.length) {
          setMessages((current) => [
            ...current,
            ...changes.filter((change) => !current.some((message) => message.id === change.id)),
          ]);
        }
        return;
      }
      if (parsed.type === 'agent_status') {
        setAgentStatus(parsed.status === 'connected' ? 'connected' : 'disconnected');
        setParticipants((current) => mergeAgentStatusParticipant(current, parsed));
        const timelineMessage = agentStatusTimelineMessage(parsed);
        if (timelineMessage) {
          const participantId = parsed.participant?.id || parsed.actorName || 'agent-bridge';
          const signature = [parsed.bridgeStatus || parsed.status || 'status', parsed.busy ? 'busy' : 'idle', parsed.queueLength || 0, parsed.error || ''].join(':');
          if (agentStatusTimelineRef.current.get(participantId) !== signature) {
            agentStatusTimelineRef.current.set(participantId, signature);
            setMessages((current) => [
              ...current,
              timelineMessage,
            ].slice(-80));
          }
        }
        return;
      }
      if (parsed.type === 'room_update' && parsed.room) {
        setRoom(hubRoomToRoom(parsed.room));
        if (access) {
          rememberRoomAccess(window.localStorage, access, parsed.room);
          setRoomHistory(loadRoomHistory(window.localStorage));
        }
        return;
      }
      const voiceActivityEvent = hubEventToVoiceActivity(parsed);
      if (voiceActivityEvent) {
        setVoiceActivity(voiceActivityEvent);
        return;
      }

      if (parsed.type === 'table_object_create' && parsed.object) {
        const next = hubObjectToCard(parsed.object as HubWorkspaceObject);
        if (next) {
          if (next.trashedAt) {
            setTrashedCards((current) => [...current.filter((card) => card.id !== next.id), next]);
          } else {
            setCards((current) => [...current.filter((card) => card.id !== next.id), next]);
          }
        }
        return;
      }
      if (parsed.type === 'table_object_update' && parsed.object) {
        const next = hubObjectToCard(parsed.object as HubWorkspaceObject);
        if (next) {
          if (next.trashedAt) {
            setCards((current) => current.filter((card) => card.id !== next.id));
            setTrashedCards((current) => [...current.filter((card) => card.id !== next.id), next]);
          } else {
            setTrashedCards((current) => current.filter((card) => card.id !== next.id));
            setCards((current) => {
              const exists = current.some((card) => card.id === next.id);
              return exists
                ? current.map((card) => (card.id === next.id ? next : card))
                : [...current, next];
            });
          }
        }
        return;
      }
      if (parsed.type === 'table_object_delete' && parsed.objectId) {
        setCards((current) => current.filter((card) => card.id !== parsed.objectId));
        setTrashedCards((current) => current.filter((card) => card.id !== parsed.objectId));
        return;
      }
      if (parsed.type === 'table_object_empty_trash' && Array.isArray((parsed as { objectIds?: unknown[] }).objectIds)) {
        const deleted = new Set(((parsed as unknown as { objectIds: unknown[] }).objectIds).map(String));
        setTrashedCards((current) => current.filter((card) => !deleted.has(card.id)));
        return;
      }

      if (parsed.type === 'object_highlight' && parsed.objectId) {
        const expiresAt = parsed.expiresAt || new Date(Date.now() + 12_000).toISOString();
        const selection = parsed.selection || {};
        const text = typeof selection.text === 'string' ? selection.text : parsed.note;
        const highlight: CardSelectionHighlight = {
          id: `${parsed.objectId}-${parsed.actorName || 'browser'}-${expiresAt}`,
          actorName: parsed.actorName || 'browser',
          text: typeof text === 'string' ? text : undefined,
          color: parsed.color,
          expiresAt,
        };
        setSelectionHighlights((current) => ({
          ...current,
          [String(parsed.objectId)]: [
            highlight,
            ...(current[String(parsed.objectId)] || []).filter((item) => Date.parse(item.expiresAt) > Date.now()),
          ].slice(0, 3),
        }));
        return;
      }

      setMessages((current) => applyRealtimeEvent(current, parsed));
    });

    socket.addEventListener('close', () => {
      if (socketRef.current === socket) setStatus('idle');
    });

    socket.addEventListener('error', () => {
      setError('live room socket failed');
      setStatus('error');
    });

    return () => {
      socketRef.current = null;
      socket.close();
    };
  }, [access]);

  const sendMessage = useCallback(
    async (text: string) => {
      if (!access) {
        setMessages((current) => [
          ...current,
          { id: `local-${Date.now()}`, authorId: 'me', text, ts: Date.now() },
        ]);
        return;
      }
      await sendRoomMessage(access, text);
      setVoiceDraft('');
      setVoiceStatus('idle');
    },
    [access],
  );

  const createNewRoom = useCallback(async () => {
    setStatus('connecting');
    setError(null);
    const next = await createRoom();
    storeRoomAccess(window.sessionStorage, next);
    rememberRoomAccess(window.localStorage, next, 'Voice Hub');
    setRoomHistory(loadRoomHistory(window.localStorage));
    persistAccessInUrl(next, window.history, window.location);
    setAccess(next);
  }, []);

  const renameSavedRoom = useCallback(async (roomAccess: HubRoomAccess, title: string) => {
    const nextTitle = title.trim();
    if (!nextTitle) throw new Error('room title is required');
    setError(null);
    const nextRoom = await renameRoom(roomAccess, nextTitle);
    renameRoomHistoryItem(window.localStorage, roomAccess.roomId, nextRoom.title || nextTitle);
    setRoomHistory(loadRoomHistory(window.localStorage));
    if (roomAccess.roomId === access?.roomId) {
      setRoom((current) => ({ ...(current || { id: roomAccess.roomId }), title: nextRoom.title || nextTitle }));
    }
  }, [access?.roomId]);

  const deleteSavedRoom = useCallback(async (roomAccess: HubRoomAccess) => {
    setError(null);
    await deleteRoom(roomAccess);
    const wasCurrent = roomAccess.roomId === access?.roomId;
    forgetRoomAccess(window.localStorage, roomAccess.roomId);
    const nextHistory = loadRoomHistory(window.localStorage);
    setRoomHistory(nextHistory);
    if (wasCurrent) {
      const [next] = nextHistory;
      if (next) {
        storeRoomAccess(window.sessionStorage, next);
        persistAccessInUrl(next, window.history, window.location);
        setAccess({ roomId: next.roomId, key: next.key });
      } else {
        window.sessionStorage.removeItem('voice-hub:room-access');
        setAccess(null);
        setRoom(null);
        setCards([]);
        setTrashedCards([]);
        setRoomSnapshotReady(false);
        window.history.replaceState({}, '', window.location.pathname);
      }
    }
  }, [access?.roomId]);

  const createAgent = useCallback(
    async (input: { name: string; connector: AgentConnector }): Promise<HubAgentInvite> => {
      if (!access) throw new Error('room is not connected yet');
      return createAgentInvite(access, { agentName: input.name, connector: input.connector });
    },
    [access],
  );

  const publishSelectionHighlight = useCallback(
    async (cardId: string, selection: { text: string; start: number; end: number; field: string }) => {
      if (!access || !selection.text.trim()) return;
      // Publish the selection so agents/other participants get presence, but do
      // not echo the local user's own selection back into the visible card body.
      await createObjectHighlight(access, {
        objectId: cardId,
        selection: { ...selection, text: selection.text.trim().slice(0, 240) },
        color: 'blue',
        ttlMs: 12_000,
        note: selection.text.trim().slice(0, 120),
      });
    },
    [access],
  );

  const stopVoice = useCallback((options: { reason?: string } = {}) => {
    const session = voiceRef.current;
    if (!session || session.stopping) return null;
    session.stopping = true;
    session.stopReason = options.reason || 'user_stop';
    setVoiceStatus('transcribing');
    if (session.recorder.state !== 'inactive') {
      try {
        session.recorder.requestData?.();
      } catch {
        // Some browsers throw if a flush races with recorder shutdown; stop still
        // triggers the normal dataavailable/finalization path below.
      }
      session.recorder.stop();
    }
    return session.turnId;
  }, []);

  const startVoice = useCallback(async (options: { mode?: VoiceMode } = {}) => {
    if (voiceRef.current) return voiceRef.current.turnId;
    if (voiceStartPendingRef.current) return null;
    voiceStartPendingRef.current = true;
    let stream: MediaStream | null = null;
    try {
      if (!access) throw new Error('Room is not connected yet. Reconnect, then try again.');
      if (!navigator.mediaDevices?.getUserMedia) throw new Error('Microphone capture is not available in this browser.');
      if (typeof MediaRecorder === 'undefined') throw new Error('Audio recording is not supported in this browser.');
      const sttMode = configuredVoiceSttMode();
      const browserSttAvailable = Boolean(getBrowserSpeechRecognitionCtor());
      const useBrowserStt = shouldUseBrowserSpeechRecognition(sttMode, browserSttAvailable);
      if (sttMode === 'browser' && !browserSttAvailable) {
        throw new Error('Browser speech recognition is not available in this browser. Switch voice-hub:stt-mode to backend or auto.');
      }

      setVoiceError(null);
      setVoiceDraft('');
      setVoiceChunkCount(0);
      setVoiceStatus('starting');
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mimeType = preferredMimeType();
      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      const recorderMimeType = recorder.mimeType || mimeType || 'audio/webm';
      const mode = options.mode || 'dictation';
      const session: VoiceSession = {
        turnId: randomTurnId(),
        recorder,
        stream,
        format: extensionForMimeType(recorderMimeType),
        mimeType: recorderMimeType,
        timesliceMs: VOICE_SEGMENT_MS,
        mode,
        pending: Promise.resolve(),
        stopping: false,
        chunks: 0,
        chunkBytes: 0,
        transcript: '',
        lastTranscript: '',
        sttMode,
        backendSttEnabled: sttMode === 'backend' || sttMode === 'both' || !useBrowserStt,
        browserSttEnabled: false,
        browserInterimTranscript: '',
        browserRecognitionDone: Promise.resolve(),
        finalized: false,
        finalizedTranscript: '',
        acceptLateBrowserFinalUntil: 0,
      };
      session.stopLevelMonitor = createVoiceLevelMonitor(stream, setVoiceLevel);
      voiceRef.current = session;
      if (useBrowserStt) {
        try {
          startBrowserSpeechRecognition(session, setVoiceDraft, (draft) => {
            if (voiceRef.current && voiceRef.current !== session) return;
            setVoiceDraft(draft);
            setVoiceError(null);
            setVoiceStatus('ready');
          }, (message) => {
            setVoiceError(message);
            setVoiceStatus('error');
          });
          if (sttMode === 'auto' && session.browserSttEnabled) session.backendSttEnabled = false;
        } catch (err) {
          session.browserSttEnabled = false;
          if (sttMode === 'browser') throw err;
          session.backendSttEnabled = true;
        }
      }
      voiceStartPendingRef.current = false;
      session.pending = session.pending
        .then(() => sendSttChunk(access, {
          turnId: session.turnId,
          actorName: 'me',
          event: 'start',
          mode,
          format: session.format,
          mimeType: session.mimeType,
          contentType: session.mimeType,
          client: {
            sttMode,
            browserSttAvailable,
            browserSttEnabled: session.browserSttEnabled,
            backendSttEnabled: session.backendSttEnabled,
            mobileLike: isLikelyMobileBrowser(),
          },
        }))
        .then(() => undefined)
        .catch((err) => {
          const message = err instanceof Error ? err.message : 'voice start event failed';
          setVoiceError(message);
          setVoiceStatus('error');
        });

      recorder.ondataavailable = (event) => {
        if (!event.data || Number(event.data.size || 0) <= 0) return;
        const chunkBytes = Number(event.data.size || 0);
        session.chunks += 1;
        session.chunkBytes += chunkBytes;
        const chunkIndex = session.chunks;
        setVoiceChunkCount(session.chunks);
        if (!session.backendSttEnabled) return;
        session.pending = session.pending
          .then(async () => {
            const audio = await blobToBase64(event.data);
            const result = await sendSttChunk(access, {
              turnId: `${session.turnId}-segment-${chunkIndex}`,
              actorName: 'me',
              format: session.format,
              mimeType: session.mimeType,
              contentType: session.mimeType,
              audio,
              final: true,
              mode: session.mode,
              publish: false,
            }).catch((err) => {
              const message = err instanceof Error ? err.message : String(err);
              if (/empty transcript/i.test(message)) return null;
              throw err;
            });
            const transcript = String(result?.text || '').trim();
            if (transcript && !shouldDropTranscriptSegment(transcript, session.transcript, session.mode)) {
              session.transcript = [session.transcript, transcript].filter(Boolean).join(' ');
              session.lastTranscript = transcript;
              setVoiceDraft(session.transcript);
            }
          })
          .catch((err) => {
            const message = err instanceof Error ? err.message : 'voice chunk failed';
            setVoiceError(message);
            setVoiceStatus('error');
          });
      };

      recorder.onstop = () => {
        const stoppedByUser = session.stopping;
        window.setTimeout(() => {
          session.pending = session.pending
            .then(async () => {
              await waitForBrowserSpeechFinal(session, VOICE_FINAL_DATA_GRACE_MS);
              if (!stoppedByUser) {
                await sendSttChunk(access, {
                  turnId: session.turnId,
                  actorName: 'me',
                  event: 'stop',
                  mode: session.mode,
                  format: session.format,
                  mimeType: session.mimeType,
                  contentType: session.mimeType,
                  reason: 'recorder_stopped',
                  client: {
                    sttMode: session.sttMode,
                    browserSttEnabled: session.browserSttEnabled,
                    backendSttEnabled: session.backendSttEnabled,
                    chunks: session.chunks,
                    chunkBytes: session.chunkBytes,
                    transcriptLength: session.transcript.trim().length,
                    interimTranscriptLength: session.browserInterimTranscript.trim().length,
                    stoppedByUser,
                  },
                });
                setVoiceError('Microphone recording stopped before you finished. Tap the mic and try again.');
                setVoiceStatus('error');
                return;
              }
              await sendSttChunk(access, {
                turnId: session.turnId,
                actorName: 'me',
                event: 'stop',
                mode: session.mode,
                format: session.format,
                mimeType: session.mimeType,
                contentType: session.mimeType,
                reason: session.stopReason || 'user_stop',
                client: {
                  sttMode: session.sttMode,
                  browserSttEnabled: session.browserSttEnabled,
                  backendSttEnabled: session.backendSttEnabled,
                  chunks: session.chunks,
                  chunkBytes: session.chunkBytes,
                  transcriptLength: session.transcript.trim().length,
                  interimTranscriptLength: session.browserInterimTranscript.trim().length,
                  stoppedByUser,
                },
              });
              const transcript = (session.transcript.trim() || session.browserInterimTranscript.trim());
              if (session.chunks <= 0 || session.chunkBytes <= 0) {
                if (transcript) {
                  setVoiceDraft(transcript);
                  setVoiceStatus('ready');
                  return;
                }
                setVoiceError('No microphone audio was captured. Keep the mic on while speaking, then tap it again to transcribe.');
                setVoiceStatus('error');
                return;
              }
              if (transcript) {
                setVoiceDraft(transcript);
                setVoiceStatus('ready');
              } else {
                setVoiceError('No speech was transcribed. Try again or type the message.');
                setVoiceStatus('error');
              }
            })
            .catch((err) => {
              const message = err instanceof Error ? err.message : 'voice transcription failed';
              setVoiceError(message);
              setVoiceStatus('error');
            })
            .finally(() => {
              session.finalizedTranscript = (session.transcript.trim() || session.browserInterimTranscript.trim());
              session.acceptLateBrowserFinalUntil = Date.now() + VOICE_LATE_BROWSER_FINAL_MS;
              session.finalized = true;
              session.transcript = '';
              session.browserInterimTranscript = '';
              session.stopLevelMonitor?.();
              for (const track of session.stream.getTracks()) track.stop();
              if (voiceRef.current === session) voiceRef.current = null;
              setVoiceLevel(0);
            });
        }, VOICE_FINAL_DATA_GRACE_MS);
      };

      recorder.start(session.timesliceMs);
      setVoiceStatus('recording');
      return session.turnId;
    } catch (err) {
      // Recoverable failure (permission denied, no mic, unsupported browser, or a
      // backend hiccup before recording started): surface a clear, actionable error
      // for the dictation UI and reset so the next click can retry. Still rethrow so
      // the hands-free loop's own `.catch` can pause itself.
      if (stream) {
        for (const track of stream.getTracks()) track.stop();
      }
      if (voiceRef.current && voiceRef.current.stream === stream) {
        voiceRef.current.stopLevelMonitor?.();
        voiceRef.current = null;
      }
      voiceStartPendingRef.current = false;
      setVoiceLevel(0);
      setVoiceError(describeMicError(err));
      setVoiceStatus('error');
      throw err;
    }
  }, [access]);

  const toggleVoice = useCallback(async () => {
    if (voiceRef.current) return stopVoice();
    return startVoice({ mode: 'dictation' });
  }, [startVoice, stopVoice]);

  const clearVoiceError = useCallback(() => {
    // Clear a recoverable voice error (mic permission, no device, backend hiccup)
    // so a user-initiated retry/resume can attempt capture again. The hands-free
    // loop otherwise reads a stuck voiceStatus==='error' and re-fails before it
    // can call startVoice(). No-op while a recorder session is live so an
    // in-flight capture is never disturbed.
    if (voiceRef.current) return;
    setVoiceError(null);
    setVoiceStatus((current) => (current === 'error' ? 'idle' : current));
  }, []);

  const clearVoiceDraft = useCallback(() => {
    if (voiceRef.current) return;
    setVoiceDraft('');
    setVoiceStatus((current) => (current === 'ready' ? 'idle' : current));
  }, []);

  const addCard = useCallback(
    async (type: CardType, point: Point) => {
      if (!access) return;
      const object = await createWorkspaceObject(access, cardTypeToHubObject(type, point));
      const card = hubObjectToCard(object);
      if (card) setCards((current) => [...current.filter((item) => item.id !== card.id), card]);
    },
    [access],
  );

  const attachDocument = useCallback(
    async (file: File, point: Point) => {
      if (!access) return;
      const intent = await createUploadIntent(access, file, 'objects');
      await uploadFileToIntent(file, intent);
      const object = await createWorkspaceObject(access, documentObjectForFile(file, point, intent.content));
      const card = hubObjectToCard(object);
      if (card) setCards((current) => [...current.filter((item) => item.id !== card.id), card]);
    },
    [access],
  );

  const attachLink = useCallback(
    async (url: string, point: Point) => {
      if (!access) return;
      const preview = await fetchLinkPreview(access, url);
      const previewUrl = preview.url || url;
      let domain = preview.siteName || '';
      if (!domain) {
        try { domain = new URL(previewUrl).hostname; } catch { domain = ''; }
      }
      const object = await createWorkspaceObject(access, {
        type: 'link',
        x: Math.round(point.x),
        y: Math.round(point.y),
        width: 260,
        height: 170,
        content: {
          url: previewUrl,
          title: preview.title || previewUrl,
          description: preview.description || '',
          image: preview.image || undefined,
          favicon: preview.favicon || undefined,
          domain,
          resolvedBy: 'server',
          contentType: preview.contentType,
        },
      });
      const card = hubObjectToCard(object);
      if (card) setCards((current) => [...current.filter((item) => item.id !== card.id), card]);
    },
    [access],
  );

  const attachText = useCallback(
    async (markdown: string, point: Point) => {
      if (!access) return;
      const trimmed = markdown.trim();
      if (!trimmed) return;
      const object = await createWorkspaceObject(access, {
        type: 'markdown_note',
        x: Math.round(point.x),
        y: Math.round(point.y),
        width: 280,
        height: 180,
        content: { markdown: trimmed },
      });
      const card = hubObjectToCard(object);
      if (card) setCards((current) => [...current.filter((item) => item.id !== card.id), card]);
    },
    [access],
  );

  const patchCardContent = useCallback(
    async (cardId: string, nextCard: Card, content: Record<string, unknown>) => {
      if (!access) return;
      const previous = cards.find((card) => card.id === cardId);
      if (!previous) return;
      setCards((current) => replaceCard(current, cardId, nextCard));
      try {
        const object = await updateWorkspaceObject(access, cardId, { content });
        const savedCard = hubObjectToCard(object);
        if (savedCard) setCards((current) => replaceCard(current, cardId, savedCard));
      } catch (err) {
        setCards((current) => replaceCard(current, cardId, previous));
        throw err;
      }
    },
    [access, cards],
  );

  const toggleTodoItem = useCallback(
    async (cardId: string, itemIndex: number) => {
      const card = cards.find((item) => item.id === cardId);
      if (!card || card.type !== 'todo') return;
      const nextItems = card.items.map((item, index) =>
        index === itemIndex ? { ...item, done: !item.done } : item,
      );
      await patchCardContent(cardId, { ...card, items: nextItems }, cardContentPatch(card, { items: nextItems }));
    },
    [cards, patchCardContent],
  );

  const updateNoteCard = useCallback(
    async (cardId: string, content: string) => {
      const card = cards.find((item) => item.id === cardId);
      if (!card || card.type !== 'note') return;
      await patchCardContent(cardId, { ...card, content }, cardContentPatch(card, { text: content }));
    },
    [cards, patchCardContent],
  );

  const updateMarkdownCard = useCallback(
    async (cardId: string, markdown: string) => {
      const card = cards.find((item) => item.id === cardId);
      if (!card || card.type !== 'markdown') return;
      await patchCardContent(cardId, { ...card, markdown }, cardContentPatch(card, { markdown }));
    },
    [cards, patchCardContent],
  );

  const updateCardTitle = useCallback(
    async (cardId: string, title: string) => {
      const card = cards.find((item) => item.id === cardId);
      if (!card) return;
      const nextTitle = title.trim().slice(0, 80);
      const nextCard = { ...card, title: nextTitle || undefined } as Card;
      const content = cardContentPatch(nextCard, {});
      if (!nextTitle) delete content.title;
      await patchCardContent(cardId, nextCard, content);
    },
    [cards, patchCardContent],
  );

  const updateTodoItemText = useCallback(
    async (cardId: string, itemIndex: number, text: string) => {
      const card = cards.find((item) => item.id === cardId);
      if (!card || card.type !== 'todo') return;
      const nextItems = card.items.map((item, index) => (index === itemIndex ? { ...item, text } : item));
      await patchCardContent(cardId, { ...card, items: nextItems }, cardContentPatch(card, { items: nextItems }));
    },
    [cards, patchCardContent],
  );

  const addTodoItem = useCallback(
    async (cardId: string) => {
      const card = cards.find((item) => item.id === cardId);
      if (!card || card.type !== 'todo') return;
      const nextItems = [...card.items, { text: 'New task', done: false }];
      await patchCardContent(cardId, { ...card, items: nextItems }, cardContentPatch(card, { items: nextItems }));
    },
    [cards, patchCardContent],
  );

  const removeTodoItem = useCallback(
    async (cardId: string, itemIndex: number) => {
      const card = cards.find((item) => item.id === cardId);
      if (!card || card.type !== 'todo') return;
      const nextItems = card.items.filter((_, index) => index !== itemIndex);
      await patchCardContent(cardId, { ...card, items: nextItems }, cardContentPatch(card, { items: nextItems }));
    },
    [cards, patchCardContent],
  );

  const refreshLinkCard = useCallback(
    async (cardId: string) => {
      if (!access) return;
      const card = cards.find((item) => item.id === cardId);
      if (!card || card.type !== 'link') return;
      const preview = await fetchLinkPreview(access, card.url);
      const previewUrl = preview.url || card.url;
      let domain = preview.siteName || card.domain || '';
      if (!domain) {
        try { domain = new URL(previewUrl).hostname; } catch { domain = ''; }
      }
      await patchCardContent(
        cardId,
        {
          ...card,
          url: previewUrl,
          title: preview.title || card.title || previewUrl,
          description: preview.description || card.description || '',
          image: preview.image || undefined,
          favicon: preview.favicon || undefined,
          domain,
          siteName: preview.siteName || domain,
          resolvedBy: 'server',
        },
        {
          url: previewUrl,
          title: preview.title || card.title || previewUrl,
          description: preview.description || card.description || '',
          image: preview.image || undefined,
          favicon: preview.favicon || undefined,
          domain,
          siteName: preview.siteName || domain,
          resolvedBy: 'server',
          contentType: preview.contentType,
          refreshedAt: new Date().toISOString(),
        },
      );
    },
    [access, cards, patchCardContent],
  );

  const updateLinkUrl = useCallback(
    async (cardId: string, rawUrl: string) => {
      if (!access) return;
      const card = cards.find((item) => item.id === cardId);
      if (!card || card.type !== 'link') return;
      // Validate here too: the UI guards input, but never persist a non-http(s)
      // or unparseable URL even if a caller skips the inline check.
      const url = normalizeLinkUrl(rawUrl);
      if (!url) throw new Error('Enter a valid http:// or https:// link');
      if (url === card.url) return;

      // Best-effort server preview: a failed/blocked fetch must still let the
      // edited URL persist with a clear fallback derived from the URL itself.
      let preview: Awaited<ReturnType<typeof fetchLinkPreview>> | null = null;
      try {
        preview = await fetchLinkPreview(access, url);
      } catch {
        preview = null;
      }
      const previewUrl = preview?.url || url;
      let hostname = '';
      try { hostname = new URL(previewUrl).hostname; } catch { hostname = ''; }
      const domain = preview?.siteName || hostname;
      // A fresh URL means fresh identity: drop the previous card's stale title /
      // description / image rather than carrying them onto the new link.
      const content = {
        url: previewUrl,
        title: preview?.title || hostname || previewUrl,
        description: preview?.description || '',
        image: preview?.image || undefined,
        favicon: preview?.favicon || undefined,
        domain,
        siteName: preview?.siteName || domain,
        resolvedBy: preview ? 'server' : 'client',
        contentType: preview?.contentType,
        editedAt: new Date().toISOString(),
      };
      await patchCardContent(
        cardId,
        {
          ...card,
          url: previewUrl,
          title: content.title,
          description: content.description,
          image: content.image,
          favicon: content.favicon,
          domain,
          siteName: content.siteName,
          resolvedBy: content.resolvedBy,
        },
        content,
      );
    },
    [access, cards, patchCardContent],
  );

  const moveCard = useCallback(
    async (cardId: string, point: Point) => {
      if (!access) return;
      const previous = cards.find((card) => card.id === cardId);
      if (!previous) return;
      const nextPoint = { x: Math.round(point.x), y: Math.round(point.y) };
      setCards((current) =>
        current.map((card) => (card.id === cardId ? { ...card, position: nextPoint } : card)),
      );
      try {
        const object = await updateWorkspaceObject(access, cardId, { x: nextPoint.x, y: nextPoint.y });
        const nextCard = hubObjectToCard(object);
        if (nextCard) setCards((current) => replaceCard(current, cardId, nextCard));
      } catch (err) {
        setCards((current) => replaceCard(current, cardId, previous));
        throw err;
      }
    },
    [access, cards],
  );

  const resizeCard = useCallback(
    async (cardId: string, size: Size) => {
      if (!access) return;
      const previous = cards.find((card) => card.id === cardId);
      if (!previous) return;
      const nextSize = { w: Math.round(size.w), h: Math.round(size.h) };
      setCards((current) =>
        current.map((card) => (card.id === cardId ? { ...card, size: nextSize } : card)),
      );
      try {
        const object = await updateWorkspaceObject(access, cardId, {
          width: nextSize.w,
          height: nextSize.h,
        });
        const nextCard = hubObjectToCard(object);
        if (nextCard) setCards((current) => replaceCard(current, cardId, nextCard));
      } catch (err) {
        setCards((current) => replaceCard(current, cardId, previous));
        throw err;
      }
    },
    [access, cards],
  );

  const deleteCard = useCallback(
    async (cardId: string) => {
      if (!access) return;
      const previousIndex = cards.findIndex((card) => card.id === cardId);
      const previous = cards[previousIndex];
      if (!previous) return;
      setCards((current) => current.filter((card) => card.id !== cardId));
      const trashed = { ...previous, trashedAt: Date.now() };
      setTrashedCards((current) => [...current.filter((card) => card.id !== cardId), trashed]);
      try {
        const object = await deleteWorkspaceObject(access, cardId);
        const next = object ? hubObjectToCard(object) : null;
        if (next) setTrashedCards((current) => [...current.filter((card) => card.id !== cardId), next]);
      } catch (err) {
        setTrashedCards((current) => current.filter((card) => card.id !== cardId));
        setCards((current) => [
          ...current.slice(0, previousIndex),
          previous,
          ...current.slice(previousIndex),
        ]);
        throw err;
      }
    },
    [access, cards],
  );

  const restoreCard = useCallback(
    async (cardId: string) => {
      if (!access) return;
      const previousIndex = trashedCards.findIndex((card) => card.id === cardId);
      const previous = trashedCards[previousIndex];
      if (!previous) return;
      const restored = { ...previous, trashedAt: undefined };
      setTrashedCards((current) => current.filter((card) => card.id !== cardId));
      setCards((current) => [...current.filter((card) => card.id !== cardId), restored]);
      try {
        const object = await restoreWorkspaceObject(access, cardId);
        const next = hubObjectToCard(object);
        if (next) setCards((current) => current.map((card) => (card.id === cardId ? next : card)));
      } catch (err) {
        setCards((current) => current.filter((card) => card.id !== cardId));
        setTrashedCards((current) => [
          ...current.slice(0, previousIndex),
          previous,
          ...current.slice(previousIndex),
        ]);
        throw err;
      }
    },
    [access, trashedCards],
  );

  const permanentlyDeleteCard = useCallback(
    async (cardId: string) => {
      if (!access) return;
      const previousIndex = trashedCards.findIndex((card) => card.id === cardId);
      const previous = trashedCards[previousIndex];
      if (!previous) return;
      setTrashedCards((current) => current.filter((card) => card.id !== cardId));
      try {
        await permanentlyDeleteWorkspaceObject(access, cardId);
      } catch (err) {
        setTrashedCards((current) => [
          ...current.slice(0, previousIndex),
          previous,
          ...current.slice(previousIndex),
        ]);
        throw err;
      }
    },
    [access, trashedCards],
  );

  const emptyTrash = useCallback(async () => {
    if (!access || !trashedCards.length) return;
    const previous = trashedCards;
    setTrashedCards([]);
    try {
      await emptyWorkspaceTrash(access);
    } catch (err) {
      setTrashedCards(previous);
      throw err;
    }
  }, [access, trashedCards]);

  return useMemo(
    () => ({
      access,
      room,
      status,
      error,
      messages,
      cards,
      trashedCards,
      selectionHighlights,
      sendMessage,
      addCard,
      attachDocument,
      attachLink,
      attachText,
      addTodoItem,
      deleteCard,
      emptyTrash,
      moveCard,
      permanentlyDeleteCard,
      resizeCard,
      refreshLinkCard,
      updateLinkUrl,
      removeTodoItem,
      restoreCard,
      toggleTodoItem,
      updateMarkdownCard,
      updateCardTitle,
      updateNoteCard,
      updateTodoItemText,
      createAgent,
      createNewRoom,
      renameSavedRoom,
      deleteSavedRoom,
    publishSelectionHighlight,
      participants,
      agentStatus,
      voiceStatus,
      voiceError,
      voiceDraft,
      voiceChunkCount,
      voiceLevel,
      voiceActivity,
      roomHistory,
      roomSnapshotReady,
      startVoice,
      stopVoice,
      toggleVoice,
      clearVoiceError,
      clearVoiceDraft,
    }),
    [
      access,
      addCard,
      attachDocument,
      attachLink,
      attachText,
      addTodoItem,
      agentStatus,
      cards,
      trashedCards,
      selectionHighlights,
      createAgent,
      createNewRoom,
      renameSavedRoom,
      deleteSavedRoom,
    publishSelectionHighlight,
      deleteCard,
      emptyTrash,
      error,
      moveCard,
      permanentlyDeleteCard,
      resizeCard,
      messages,
      participants,
      refreshLinkCard,
      updateLinkUrl,
      removeTodoItem,
      restoreCard,
      roomHistory,
      roomSnapshotReady,
      room,
      sendMessage,
      startVoice,
      status,
      stopVoice,
      toggleVoice,
      clearVoiceError,
      clearVoiceDraft,
      toggleTodoItem,
      updateMarkdownCard,
      updateCardTitle,
      updateNoteCard,
      updateTodoItemText,
      voiceError,
      voiceDraft,
      voiceChunkCount,
      voiceLevel,
      voiceActivity,
      voiceStatus,
    ],
  );
}
