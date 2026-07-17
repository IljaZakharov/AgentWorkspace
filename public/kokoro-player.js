(function initKokoroPlayerModule(root) {
  const DEFAULT_MODEL_ID = 'onnx-community/Kokoro-82M-v1.0-ONNX';
  const DEFAULT_IMPORT_URL = 'https://esm.sh/kokoro-js@1.2.1?bundle';

  function dispatch(name, detail) {
    root.dispatchEvent?.(new CustomEvent(name, { detail }));
  }

  function bestDevice() {
    return root.navigator?.gpu ? 'webgpu' : 'wasm';
  }

  function bestDtype(device) {
    return device === 'webgpu' ? 'fp32' : 'q8';
  }

  function objectUrlForBlob(blob, URLApi = root.URL) {
    return URLApi?.createObjectURL ? URLApi.createObjectURL(blob) : '';
  }

  async function defaultImportModule(importUrl) {
    return import(importUrl);
  }

  function createKokoroPlayer(options = {}) {
    const importModule = options.importModule || defaultImportModule;
    const importUrl = options.importUrl || DEFAULT_IMPORT_URL;
    const modelId = options.modelId || DEFAULT_MODEL_ID;
    const voice = options.voice || 'af_heart';
    const speed = Number(options.speed || 1);
    const setStatus = options.setStatus || (() => {});
    const AudioCtor = options.Audio || root.Audio;
    const URLApi = options.URL || root.URL;
    const enabled = options.enabled ?? (() => root.localStorage?.getItem('voiceHubKokoroEnabled') !== '0');
    const device = options.device || bestDevice();
    const dtype = options.dtype || bestDtype(device);
    let ttsPromise = null;
    let queue = Promise.resolve();
    let currentAudio = null;
    let generation = 0;
    let stopped = false;

    async function load() {
      if (!ttsPromise) {
        setStatus('Loading Kokoro...', 'warn');
        dispatch('voice-hub:kokoro-loading', { modelId, device, dtype });
        ttsPromise = importModule(importUrl)
          .then(({ KokoroTTS }) => KokoroTTS.from_pretrained(modelId, {
            device,
            dtype,
            progress_callback: (progress) => {
              dispatch('voice-hub:kokoro-progress', progress);
            },
          }))
          .then((tts) => {
            dispatch('voice-hub:kokoro-ready', { modelId, device, dtype });
            setStatus('Kokoro ready', 'good');
            return tts;
          })
          .catch((error) => {
            ttsPromise = null;
            throw error;
          });
      }
      return ttsPromise;
    }

    async function playBlob(blob, token) {
      if (!AudioCtor) return;
      if (token !== generation || stopped) return;
      const url = objectUrlForBlob(blob, URLApi);
      if (!url) return;
      try {
        if (token !== generation || stopped) return;
        currentAudio = new AudioCtor(url);
        await currentAudio.play();
        await new Promise((resolve, reject) => {
          currentAudio.onended = resolve;
          currentAudio.onerror = () => reject(new Error('Kokoro audio playback failed'));
        });
      } finally {
        currentAudio = null;
        URLApi?.revokeObjectURL?.(url);
      }
    }

    async function speak(text, meta = {}, token = generation) {
      const clean = String(text || '').trim();
      if (!clean || !enabled()) return null;
      if (token !== generation || stopped) return null;
      const tts = await load();
      if (token !== generation || stopped) return null;
      setStatus('Kokoro speaking...', 'warn');
      const audio = await tts.generate(clean, { voice, speed });
      if (token !== generation || stopped) return null;
      const blob = typeof audio.toBlob === 'function' ? audio.toBlob() : audio;
      dispatch('voice-hub:kokoro-audio', {
        ...meta,
        text: clean,
        bytes: Number(blob?.size || 0),
        voice,
        device,
      });
      await playBlob(blob, token);
      return blob;
    }

    function enqueue(payload = {}) {
      const text = payload.text || payload.delta || payload.chunk || '';
      const token = generation;
      stopped = false;
      queue = queue
        .then(() => (token === generation && !stopped ? speak(text, payload, token) : null))
        .catch((error) => {
          setStatus(error.message || 'Kokoro failed', 'error');
          dispatch('voice-hub:kokoro-error', { error: error.message || String(error), payload });
        });
      return queue;
    }

    function startTurn(payload = {}) {
      stopped = false;
      dispatch('voice-hub:kokoro-turn-start', payload);
    }

    function finishTurn(payload = {}) {
      dispatch('voice-hub:kokoro-turn-done', payload);
      return queue;
    }

    function stop() {
      generation += 1;
      stopped = true;
      if (currentAudio) {
        currentAudio.pause?.();
        currentAudio.currentTime = 0;
      }
      queue = Promise.resolve();
      dispatch('voice-hub:kokoro-stop', {});
    }

    return {
      enqueue,
      startTurn,
      finishTurn,
      stop,
      load,
      get ready() {
        return Boolean(ttsPromise);
      },
    };
  }

  root.createKokoroPlayer = createKokoroPlayer;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { createKokoroPlayer, bestDevice, bestDtype };
  }
})(typeof window !== 'undefined' ? window : globalThis);
