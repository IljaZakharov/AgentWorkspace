import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

type CreatedRoom = {
  room: { id: string };
  adminKey: string;
  browserKey: string;
};

type AgentInvite = {
  agentKey: string;
  agentLabel: string;
};

declare global {
  interface Window {
    __u06DenyMic: boolean;
    __u06EmitMicChunk: () => void;
    __u06GetUserMediaCalls: number;
    __u06PlaybackEvents: unknown[];
    __u06ResolvePlayback: () => void;
    __u06StopMic: () => void;
  }
}

const transcripts = [
  'First real hands-free turn',
  'Second real hands-free turn',
  'Interrupt while audio plays',
];

async function installVoiceHarness(page: Page) {
  await page.addInitScript(() => {
    window.localStorage.setItem('voice-hub:speech-enabled', '1');
    window.localStorage.setItem('voice-hub:speech-language', 'auto');
    window.localStorage.setItem('voice-hub:speech-voice', 'af_heart');
    window.localStorage.setItem('voice-hub:stt-mode', 'backend');
    window.localStorage.removeItem('voice-hub:speech-lock');

    const recorders: Array<{
      state: RecordingState;
      ondataavailable: ((event: BlobEvent) => void) | null;
      onstop: (() => void) | null;
      requestData: () => void;
      stop: () => void;
    }> = [];
    const playbackResolvers: Array<() => void> = [];
    const playbackEvents: unknown[] = [];
    let getUserMediaCalls = 0;

    Object.defineProperties(window, {
      __u06DenyMic: { value: false, writable: true, configurable: true },
      __u06Recorders: { value: recorders, configurable: true },
      __u06PlaybackEvents: { value: playbackEvents, configurable: true },
      __u06GetUserMediaCalls: { get: () => getUserMediaCalls, configurable: true },
      __u06EmitMicChunk: {
        value: () => recorders.at(-1)?.requestData(),
        configurable: true,
      },
      __u06StopMic: {
        value: () => recorders.at(-1)?.stop(),
        configurable: true,
      },
      __u06ResolvePlayback: {
        value: () => playbackResolvers.shift()?.(),
        configurable: true,
      },
    });

    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: async () => {
          getUserMediaCalls += 1;
          if (window.__u06DenyMic) {
            throw Object.assign(new Error('denied'), { name: 'NotAllowedError' });
          }
          return { getTracks: () => [{ stop: () => {} }] };
        },
      },
    });

    class MockMediaRecorder {
      static isTypeSupported() {
        return false;
      }

      mimeType = 'audio/webm';
      state: RecordingState = 'inactive';
      ondataavailable: ((event: BlobEvent) => void) | null = null;
      onstop: (() => void) | null = null;

      constructor() {
        recorders.push(this);
      }

      start() {
        this.state = 'recording';
      }

      requestData() {
        const bytes = new Uint8Array([1, 2, 3, 4, 5]);
        this.ondataavailable?.({
          data: {
            size: bytes.byteLength,
            arrayBuffer: async () => bytes.buffer,
          },
        } as BlobEvent);
      }

      stop() {
        if (this.state === 'inactive') return;
        this.state = 'inactive';
        this.onstop?.();
      }
    }

    class MockAudioContext {
      createAnalyser() {
        return {
          fftSize: 256,
          smoothingTimeConstant: 0.72,
          getByteTimeDomainData: (samples: Uint8Array) => samples.fill(128),
        };
      }
      createMediaStreamSource() {
        return { connect: () => undefined, disconnect: () => undefined };
      }
      close() {
        return Promise.resolve();
      }
    }

    window.AudioContext = MockAudioContext as unknown as typeof AudioContext;
    window.webkitAudioContext = MockAudioContext as unknown as typeof AudioContext;
    window.MediaRecorder = MockMediaRecorder as unknown as typeof MediaRecorder;
    window.createKokoroPlayer = () => ({
      enqueue: (payload: unknown) => {
        playbackEvents.push({ type: 'enqueue', payload });
        window.dispatchEvent(new CustomEvent('voice-hub:e2e-kokoro-enqueue', { detail: payload }));
        return new Promise<void>((resolve) => playbackResolvers.push(resolve));
      },
      stop: () => {
        playbackEvents.push({ type: 'stop' });
        window.dispatchEvent(new CustomEvent('voice-hub:e2e-kokoro-stop'));
        playbackResolvers.shift()?.();
      },
    });
  });
}

async function stopHandsFreeTurn(page: Page) {
  await page.evaluate(() => {
    window.__u06EmitMicChunk();
  });
  await page.getByRole('button', { name: 'Stop dictation' }).click();
}

test('hands-free mic errors are visible and retryable in the browser', async ({ page, request }, testInfo) => {
  await installVoiceHarness(page);

  const createdResponse = await request.post('/api/rooms', {
    data: { title: `U06 Error E2E ${Date.now()}` },
  });
  expect(createdResponse.ok()).toBeTruthy();
  const created = await createdResponse.json() as CreatedRoom;

  await page.goto(`/?room=${encodeURIComponent(created.room.id)}&key=${encodeURIComponent(created.browserKey)}`);
  await expect(page.getByTestId('app-shell')).toBeVisible();
  await page.evaluate(() => {
    window.__u06DenyMic = true;
  });
  await page.getByText('Say something...').click();
  await page.getByLabel('Enable hands-free mode').click();

  await expect(page.getByRole('button', { name: 'Retry hands-free' })).toBeVisible();
  await expect(page.getByText(/Microphone permission denied/)).toBeVisible();
  await testInfo.attach('u06-retry-error', {
    body: await page.screenshot({ fullPage: true }),
    contentType: 'image/png',
  });

  await page.evaluate(() => {
    window.__u06DenyMic = false;
  });
  await page.getByRole('button', { name: 'Retry hands-free' }).click();
  await expect(page.getByText(/Hands-free: Listening/)).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.__u06GetUserMediaCalls)).toBe(2);
});

test('hands-free listens, plays the agent, resumes, and accepts interruption without echo', async ({
  page,
  request,
}, testInfo) => {
  await installVoiceHarness(page);

  const transcriptQueue = [...transcripts];
  await page.route('**/api/rooms/*/stt/chunks', async (route) => {
    const body = route.request().postDataJSON() as { event?: string; final?: boolean };
    if (body.event) {
      await route.continue();
      return;
    }
    if (body.final) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          turnId: `u06-stt-${Date.now()}`,
          text: transcriptQueue.shift() || 'unexpected extra transcript',
          final: true,
          published: false,
        }),
      });
      return;
    }
    await route.continue();
  });

  const createdResponse = await request.post('/api/rooms', {
    data: { title: `U06 E2E ${Date.now()}` },
  });
  expect(createdResponse.ok()).toBeTruthy();
  const created = await createdResponse.json() as CreatedRoom;

  const inviteResponse = await request.post(
    `/api/rooms/${encodeURIComponent(created.room.id)}/agent-links?key=${encodeURIComponent(created.adminKey)}`,
    { data: { agentName: 'U06 Agent', agentType: 'custom-http' } },
  );
  expect(inviteResponse.ok()).toBeTruthy();
  const invite = await inviteResponse.json() as AgentInvite;
  expect(invite.agentLabel).toBe('U06 Agent');

  await page.goto(`/?room=${encodeURIComponent(created.room.id)}&key=${encodeURIComponent(created.browserKey)}`);
  await expect(page.getByTestId('app-shell')).toBeVisible();
  await page.getByText('Say something...').click();
  await expect(page.getByTestId('chat-dock')).toHaveAttribute('data-state', 'open');

  const agentStatusResponse = await request.post(
    `/api/rooms/${encodeURIComponent(created.room.id)}/agent-status?key=${encodeURIComponent(invite.agentKey)}`,
    { data: { status: 'idle', adapter: 'custom-http', agentName: 'Agent' } },
  );
  expect(agentStatusResponse.ok()).toBeTruthy();
  await expect(page.getByTestId('agent-activity')).toContainText('U06 Agent');

  await page.getByLabel('Enable hands-free mode').click();
  await expect(page.getByText(/Hands-free: Listening/)).toBeVisible();
  await testInfo.attach('u06-listening', {
    body: await page.screenshot({ fullPage: true }),
    contentType: 'image/png',
  });

  await stopHandsFreeTurn(page);
  await expect(page.getByText(transcripts[0])).toBeVisible();
  await expect(page.getByText(/Hands-free: Thinking/)).toBeVisible();
  await expect(page.getByText(/transcribed voice|service\/test/i)).toHaveCount(0);
  await testInfo.attach('u06-waiting-for-agent', {
    body: await page.screenshot({ fullPage: true }),
    contentType: 'image/png',
  });

  const firstReply = `U06 first spoken answer ${Date.now()}`;
  await request.post(
    `/api/rooms/${encodeURIComponent(created.room.id)}/voice/replies?key=${encodeURIComponent(invite.agentKey)}`,
    { data: { turnId: `u06-reply-1-${Date.now()}`, text: firstReply, actorName: 'Agent' } },
  );
  await expect(page.getByText(firstReply)).toBeVisible();
  await expect(page.getByText(/Hands-free: Speaking/)).toBeVisible();
  await page.waitForTimeout(3_000);
  await expect.poll(() => page.evaluate(() => window.__u06GetUserMediaCalls)).toBe(1);

  await page.evaluate(() => window.__u06ResolvePlayback());
  await expect.poll(() => page.evaluate(() => window.__u06GetUserMediaCalls)).toBe(2);
  await expect(page.getByText(/Hands-free: Listening/)).toBeVisible();

  await stopHandsFreeTurn(page);
  await expect(page.getByText(transcripts[1])).toBeVisible();

  const secondReply = `U06 second spoken answer ${Date.now()}`;
  await request.post(
    `/api/rooms/${encodeURIComponent(created.room.id)}/voice/replies?key=${encodeURIComponent(invite.agentKey)}`,
    { data: { turnId: `u06-reply-2-${Date.now()}`, text: secondReply, actorName: 'Agent' } },
  );
  await expect(page.getByText(secondReply)).toBeVisible();
  await expect(page.getByText(/Hands-free: Speaking/)).toBeVisible();

  await page.getByRole('button', { name: 'Start dictation' }).click();
  await expect(page.getByText(/Recording/)).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.__u06PlaybackEvents)).toContainEqual({ type: 'stop' });
  await stopHandsFreeTurn(page);
  await expect(page.getByText(transcripts[2])).toBeVisible();
  await testInfo.attach('u06-interrupted-playback-chat-usable', {
    body: await page.screenshot({ fullPage: true }),
    contentType: 'image/png',
  });

  await page.getByPlaceholder('@agent or speak').fill('Typed message still works');
  await page.getByRole('button', { name: 'Send message' }).click();
  await expect(page.getByText('Typed message still works')).toBeVisible();
});
