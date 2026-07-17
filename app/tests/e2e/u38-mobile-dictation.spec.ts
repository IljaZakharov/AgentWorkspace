import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

type CreatedRoom = {
  room: { id: string };
  browserKey: string;
};

declare global {
  interface Window {
    __u38RecognitionInstances: Array<{
      onresult: ((event: { resultIndex: number; results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null;
      emitFinal: (transcript: string) => void;
    }>;
    __u38RecorderCount: number;
  }
}

async function installMobileDictationHarness(page: Page) {
  await page.addInitScript(() => {
    window.localStorage.removeItem('voice-hub:stt-mode');

    Object.defineProperty(navigator, 'maxTouchPoints', {
      configurable: true,
      value: 5,
    });
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: async () => ({ getTracks: () => [{ stop: () => undefined }] }),
      },
    });

    Object.defineProperty(window, '__u38RecorderCount', {
      configurable: true,
      writable: true,
      value: 0,
    });
    Object.defineProperty(window, '__u38RecognitionInstances', {
      configurable: true,
      value: [],
    });

    class EmptyMobileMediaRecorder {
      static isTypeSupported() {
        return false;
      }

      mimeType = 'audio/webm';
      state: RecordingState = 'inactive';
      ondataavailable: ((event: BlobEvent) => void) | null = null;
      onstop: (() => void) | null = null;

      constructor() {
        window.__u38RecorderCount += 1;
      }

      start() {
        this.state = 'recording';
      }

      requestData() {}

      stop() {
        if (this.state === 'inactive') return;
        this.state = 'inactive';
        this.onstop?.();
      }
    }

    class MobileSpeechRecognition {
      continuous = false;
      interimResults = false;
      lang = '';
      onresult: ((event: { resultIndex: number; results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null = null;
      onerror: ((event: { error?: string; message?: string }) => void) | null = null;
      onend: (() => void) | null = null;

      constructor() {
        window.__u38RecognitionInstances.push(this);
      }

      start() {}

      stop() {
        this.onend?.();
      }

      emitFinal(transcript: string) {
        this.onresult?.({
          resultIndex: 0,
          results: [{ isFinal: true, 0: { transcript } }],
        });
      }
    }

    class MockAudioContext {
      createAnalyser() {
        return {
          fftSize: 256,
          smoothingTimeConstant: 0.72,
          getByteTimeDomainData: (samples: Uint8Array) => samples.fill(128),
          disconnect: () => undefined,
        };
      }

      createMediaStreamSource() {
        return { connect: () => undefined, disconnect: () => undefined };
      }

      close() {
        return Promise.resolve();
      }

      resume() {
        return Promise.resolve();
      }
    }

    window.AudioContext = MockAudioContext as unknown as typeof AudioContext;
    window.webkitAudioContext = MockAudioContext as unknown as typeof AudioContext;
    window.MediaRecorder = EmptyMobileMediaRecorder as unknown as typeof MediaRecorder;
    Object.defineProperty(window, 'SpeechRecognition', {
      configurable: true,
      value: MobileSpeechRecognition,
    });
    Object.defineProperty(window, 'webkitSpeechRecognition', {
      configurable: true,
      value: MobileSpeechRecognition,
    });
  });
}

test('mobile normal dictation accepts browser speech text when MediaRecorder captures no chunks', async ({ page, request }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await installMobileDictationHarness(page);

  const sttBodies: Array<Record<string, unknown>> = [];
  await page.route('**/api/rooms/*/stt/chunks', async (route) => {
    sttBodies.push(route.request().postDataJSON() as Record<string, unknown>);
    await route.continue();
  });

  const createdResponse = await request.post('/api/rooms', {
    data: { title: `U38 Mobile Dictation E2E ${Date.now()}` },
  });
  expect(createdResponse.ok()).toBeTruthy();
  const created = await createdResponse.json() as CreatedRoom;

  await page.goto(`/?room=${encodeURIComponent(created.room.id)}&key=${encodeURIComponent(created.browserKey)}`);
  await expect(page.getByTestId('app-shell')).toBeVisible();
  await page.getByText('Say something...').click();

  await page.getByRole('button', { name: 'Start dictation' }).click();
  await expect(page.getByRole('button', { name: 'Stop dictation' })).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.__u38RecorderCount)).toBe(1);
  await expect.poll(() => page.evaluate(() => window.__u38RecognitionInstances.length)).toBe(1);

  await page.evaluate(() => {
    window.__u38RecognitionInstances.at(-1)?.emitFinal('mobile speech recognition transcript');
  });
  await expect(page.getByPlaceholder('@agent or speak')).toHaveValue('mobile speech recognition transcript');

  await page.getByRole('button', { name: 'Stop dictation' }).click();
  await expect(page.getByText('Transcript ready to send')).toBeVisible();
  await expect(page.getByText(/No microphone audio was captured/i)).toHaveCount(0);

  expect(sttBodies).toEqual([
    expect.objectContaining({
      event: 'start',
      mode: 'dictation',
      client: expect.objectContaining({
        sttMode: 'auto',
        browserSttAvailable: true,
        browserSttEnabled: true,
        backendSttEnabled: false,
        mobileLike: true,
      }),
    }),
    expect.objectContaining({
      event: 'stop',
      mode: 'dictation',
      client: expect.objectContaining({
        chunks: 0,
        chunkBytes: 0,
        transcriptLength: 'mobile speech recognition transcript'.length,
        stoppedByUser: true,
      }),
    }),
  ]);
  expect(sttBodies.some((body) => body.audio || body.final)).toBe(false);
});
