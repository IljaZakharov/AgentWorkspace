#!/usr/bin/env node
const assert = require('assert');
const { createKokoroPlayer, bestDtype } = require('../../public/kokoro-player');

class FakeAudio {
  constructor(url) {
    this.url = url;
    FakeAudio.instances.push(this);
  }

  async play() {
    this.played = true;
    setTimeout(() => this.onended?.(), 0);
  }
}
FakeAudio.instances = [];

async function main() {
  const statuses = [];
  const events = [];
  const urls = [];
  const revoked = [];
  let imports = 0;
  let generated = [];

  const player = createKokoroPlayer({
    enabled: () => true,
    setStatus: (text, cls) => statuses.push({ text, cls }),
    Audio: FakeAudio,
    URL: {
      createObjectURL: (blob) => {
        const url = `blob:test-${blob.size}`;
        urls.push(url);
        return url;
      },
      revokeObjectURL: (url) => revoked.push(url),
    },
    importModule: async () => {
      imports += 1;
      return {
        KokoroTTS: {
          from_pretrained: async (modelId, options) => ({
            modelId,
            options,
            generate: async (text, opts) => {
              generated.push({ text, opts, options });
              return { toBlob: () => new Blob([`audio:${text}`], { type: 'audio/wav' }) };
            },
          }),
        },
      };
    },
  });

  const originalDispatch = globalThis.dispatchEvent;
  const originalCustomEvent = globalThis.CustomEvent;
  globalThis.CustomEvent = class {
    constructor(name, init) {
      this.type = name;
      this.detail = init?.detail;
    }
  };
  globalThis.dispatchEvent = (event) => {
    events.push(event);
    return true;
  };

  try {
    await player.enqueue({ turnId: 'turn-1', text: 'Hello Kokoro.' });
    await player.enqueue({ turnId: 'turn-1', text: 'Second chunk.' });
  } finally {
    globalThis.dispatchEvent = originalDispatch;
    globalThis.CustomEvent = originalCustomEvent;
  }

  assert.strictEqual(imports, 1);
  assert.strictEqual(generated.length, 2);
  assert.strictEqual(generated[0].text, 'Hello Kokoro.');
  assert.strictEqual(generated[0].opts.voice, 'af_heart');
  assert.strictEqual(FakeAudio.instances.length, 2);
  assert.ok(FakeAudio.instances.every((audio) => audio.played));
  assert.deepStrictEqual(urls, revoked);
  assert.ok(statuses.some((status) => status.text === 'Loading Kokoro...'));
  assert.ok(statuses.some((status) => status.text === 'Kokoro speaking...'));
  assert.ok(events.some((event) => event.type === 'voice-hub:kokoro-ready'));
  assert.ok(events.some((event) => event.type === 'voice-hub:kokoro-audio'));
  assert.strictEqual(bestDtype('wasm'), 'q8');
  assert.strictEqual(bestDtype('webgpu'), 'fp32');
  console.log('Kokoro player smoke passed');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
