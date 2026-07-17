(function initVoiceCaptureModule(root) {
  function randomTurnId() {
    if (root.crypto && typeof root.crypto.randomUUID === 'function') return `voice-${root.crypto.randomUUID()}`;
    return `voice-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  }

  function preferredMimeType() {
    const recorder = root.MediaRecorder;
    const candidates = [
      'audio/webm;codecs=opus',
      'audio/webm',
      'audio/mp4',
      'audio/ogg;codecs=opus',
    ];
    if (!recorder || typeof recorder.isTypeSupported !== 'function') return '';
    return candidates.find((type) => recorder.isTypeSupported(type)) || '';
  }

  function extensionForMimeType(mimeType) {
    const type = String(mimeType || '').split(';')[0].trim().toLowerCase();
    if (type === 'audio/mp4') return 'm4a';
    if (type === 'audio/ogg') return 'ogg';
    if (type === 'audio/wav') return 'wav';
    return 'webm';
  }

  async function blobToBase64(blob) {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    if (typeof Buffer !== 'undefined') return Buffer.from(bytes).toString('base64');
    let binary = '';
    for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
    return btoa(binary);
  }

  function createVoiceCapture(options = {}) {
    const getRoomId = options.getRoomId || (() => '');
    const api = options.api;
    const setStatus = options.setStatus || (() => {});
    const addChat = options.addChat || (() => {});
    const dispatch = options.dispatch || ((name, detail) => root.dispatchEvent?.(new CustomEvent(name, { detail })));
    const mediaDevices = options.mediaDevices || root.navigator?.mediaDevices;
    const Recorder = options.MediaRecorder || root.MediaRecorder;
    const timesliceMs = Number(options.timesliceMs || 700);
    const actorName = options.actorName || 'Voice User';
    let active = null;

    async function postChunk(session, payload) {
      const roomId = getRoomId();
      if (!roomId) throw new Error('No active room for voice capture');
      return api(`/api/rooms/${encodeURIComponent(roomId)}/stt/chunks`, {
        method: 'POST',
        body: JSON.stringify({
          turnId: session.turnId,
          actorName,
          format: session.format,
          ...payload,
        }),
      });
    }

    async function start() {
      if (active) return active.turnId;
      if (!api) throw new Error('voice capture requires an api function');
      if (!mediaDevices?.getUserMedia) throw new Error('microphone capture is not available in this browser');
      if (!Recorder) throw new Error('MediaRecorder is not available in this browser');

      const stream = await mediaDevices.getUserMedia({ audio: true });
      const mimeType = preferredMimeType();
      const recorder = mimeType ? new Recorder(stream, { mimeType }) : new Recorder(stream);
      const session = {
        turnId: randomTurnId(),
        recorder,
        stream,
        mimeType: recorder.mimeType || mimeType || 'audio/webm',
        format: extensionForMimeType(recorder.mimeType || mimeType || 'audio/webm'),
        chunkCount: 0,
        stopping: false,
        pending: Promise.resolve(),
      };
      active = session;

      recorder.ondataavailable = (event) => {
        if (!event.data || Number(event.data.size || 0) <= 0) return;
        session.pending = session.pending
          .then(async () => {
            const audio = await blobToBase64(event.data);
            const result = await postChunk(session, { audio, final: false });
            session.chunkCount += 1;
            dispatch('voice-hub:stt-chunk', {
              turnId: session.turnId,
              chunkCount: session.chunkCount,
              receivedBytes: result?.receivedBytes || null,
            });
          })
          .catch((error) => {
            setStatus(error.message || 'Voice chunk failed', 'error');
            dispatch('voice-hub:stt-error', { turnId: session.turnId, error: error.message || String(error) });
          });
      };

      recorder.onstop = () => {
        session.pending = session.pending
          .then(async () => {
            const result = await postChunk(session, { final: true });
            if (result?.text) addChat('user', result.text, actorName);
            dispatch('voice-hub:stt-done', { turnId: session.turnId, result });
          })
          .catch((error) => {
            setStatus(error.message || 'Voice transcription failed', 'error');
            dispatch('voice-hub:stt-error', { turnId: session.turnId, error: error.message || String(error) });
          })
          .finally(() => {
            for (const track of stream.getTracks ? stream.getTracks() : []) track.stop();
            if (active === session) active = null;
            setStatus('Voice stopped', 'warn');
          });
      };

      recorder.start(timesliceMs);
      setStatus('Voice recording...', 'warn');
      dispatch('voice-hub:stt-start', { turnId: session.turnId, format: session.format, timesliceMs });
      return session.turnId;
    }

    function stop() {
      if (!active) return null;
      const session = active;
      if (session.stopping) return session.turnId;
      session.stopping = true;
      if (session.recorder.state !== 'inactive') session.recorder.stop();
      return session.turnId;
    }

    async function toggle() {
      return active ? stop() : start();
    }

    function isRecording() {
      return Boolean(active);
    }

    return { start, stop, toggle, isRecording };
  }

  root.createVoiceCapture = createVoiceCapture;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { createVoiceCapture, preferredMimeType, extensionForMimeType, blobToBase64 };
  }
})(typeof window !== 'undefined' ? window : globalThis);
