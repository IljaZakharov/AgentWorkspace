#!/usr/bin/env node
const assert = require('assert');
const { createVoiceCapture, blobToBase64 } = require('../../public/voice-capture');

class FakeTrack {
  constructor() {
    this.stopped = false;
  }

  stop() {
    this.stopped = true;
  }
}

class FakeStream {
  constructor() {
    this.track = new FakeTrack();
  }

  getTracks() {
    return [this.track];
  }
}

class FakeRecorder {
  constructor(stream) {
    this.stream = stream;
    this.state = 'inactive';
    this.mimeType = 'audio/webm';
    FakeRecorder.instances.push(this);
  }

  start(timesliceMs) {
    this.state = 'recording';
    this.timesliceMs = timesliceMs;
  }

  emit(bytes) {
    this.ondataavailable?.({ data: new Blob([Buffer.from(bytes)], { type: this.mimeType }) });
  }

  stop() {
    this.state = 'inactive';
    this.onstop?.();
  }
}
FakeRecorder.instances = [];

async function main() {
  const calls = [];
  const statuses = [];
  const chats = [];
  const events = [];
  const stream = new FakeStream();
  const voice = createVoiceCapture({
    getRoomId: () => 'room_voice',
    mediaDevices: {
      getUserMedia: async (constraints) => {
        assert.deepStrictEqual(constraints, { audio: true });
        return stream;
      },
    },
    MediaRecorder: FakeRecorder,
    timesliceMs: 250,
    setStatus: (text, cls) => statuses.push({ text, cls }),
    addChat: (role, text, actorName) => chats.push({ role, text, actorName }),
    dispatch: (name, detail) => events.push({ name, detail }),
    api: async (pathname, options) => {
      const body = JSON.parse(options.body);
      calls.push({ pathname, body });
      if (body.final) return { ok: true, text: 'chunked browser voice' };
      return { ok: true, receivedBytes: Buffer.from(body.audio, 'base64').length };
    },
  });

  const turnId = await voice.start();
  assert.ok(voice.isRecording());
  assert.ok(turnId.startsWith('voice-'));
  assert.strictEqual(FakeRecorder.instances.length, 1);
  assert.strictEqual(FakeRecorder.instances[0].timesliceMs, 250);

  FakeRecorder.instances[0].emit('first audio chunk');
  await new Promise((resolve) => setTimeout(resolve, 0));
  voice.stop();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.strictEqual(voice.isRecording(), false);
  assert.strictEqual(calls.length, 2);
  assert.strictEqual(calls[0].pathname, '/api/rooms/room_voice/stt/chunks');
  assert.strictEqual(calls[0].body.turnId, turnId);
  assert.strictEqual(calls[0].body.final, false);
  assert.strictEqual(Buffer.from(calls[0].body.audio, 'base64').toString('utf8'), 'first audio chunk');
  assert.strictEqual(calls[1].body.turnId, turnId);
  assert.strictEqual(calls[1].body.final, true);
  assert.strictEqual(stream.track.stopped, true);
  assert.deepStrictEqual(chats, [{ role: 'user', text: 'chunked browser voice', actorName: 'Voice User' }]);
  assert.ok(statuses.some((status) => status.text === 'Voice recording...'));
  assert.ok(statuses.some((status) => status.text === 'Voice stopped'));
  assert.ok(events.some((event) => event.name === 'voice-hub:stt-start'));
  assert.ok(events.some((event) => event.name === 'voice-hub:stt-chunk'));
  assert.ok(events.some((event) => event.name === 'voice-hub:stt-done'));

  assert.strictEqual(await blobToBase64(new Blob(['abc'])), 'YWJj');
  console.log('Voice capture smoke passed');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
