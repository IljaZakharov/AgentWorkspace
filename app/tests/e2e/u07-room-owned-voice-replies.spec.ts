import { expect, test } from '@playwright/test';

type CreatedRoom = {
  room: { id: string };
  adminKey: string;
  browserKey: string;
};

type AgentInvite = {
  agentKey: string;
  agentLabel: string;
};

test('room-owned agent voice reply renders playback control and triggers browser TTS', async ({
  page,
  request,
}, testInfo) => {
  await page.addInitScript(() => {
    window.localStorage.setItem('voice-hub:speech-enabled', '1');
    window.localStorage.setItem('voice-hub:speech-language', 'auto');
    window.localStorage.setItem('voice-hub:speech-voice', 'af_heart');
    window.localStorage.removeItem('voice-hub:speech-lock');

    const enqueues: unknown[] = [];
    Object.defineProperty(window, '__voiceHubE2eKokoroEnqueues', {
      value: enqueues,
      configurable: true,
    });
    window.createKokoroPlayer = () => ({
      enqueue: (payload: unknown) => {
        enqueues.push(payload);
        window.dispatchEvent(new CustomEvent('voice-hub:e2e-kokoro-enqueue', { detail: payload }));
        return Promise.resolve();
      },
      stop: () => {},
    });
  });

  const createdResponse = await request.post('/api/rooms', {
    data: { title: `U07 E2E ${Date.now()}` },
  });
  expect(createdResponse.ok()).toBeTruthy();
  const created = await createdResponse.json() as CreatedRoom;
  expect(created.room.id).toBeTruthy();
  expect(created.adminKey).toBeTruthy();
  expect(created.browserKey).toBeTruthy();

  const inviteResponse = await request.post(
    `/api/rooms/${encodeURIComponent(created.room.id)}/agent-links?key=${encodeURIComponent(created.adminKey)}`,
    { data: { agentName: 'E2E Voice', agentType: 'custom-http' } },
  );
  expect(inviteResponse.ok()).toBeTruthy();
  const invite = await inviteResponse.json() as AgentInvite;
  expect(invite.agentKey).toBeTruthy();
  expect(invite.agentLabel).toBe('E2E Voice');

  const invalidKeyResponse = await request.post(
    `/api/rooms/${encodeURIComponent(created.room.id)}/voice/replies?key=invalid-u07-key`,
    { data: { turnId: 'u07-invalid-key', text: 'must not post' } },
  );
  expect(invalidKeyResponse.status()).toBe(401);

  const browserKeyResponse = await request.post(
    `/api/rooms/${encodeURIComponent(created.room.id)}/voice/replies?key=${encodeURIComponent(created.browserKey)}`,
    { data: { turnId: 'u07-browser-key', text: 'must not post' } },
  );
  expect(browserKeyResponse.status()).toBe(401);

  const adminKeyResponse = await request.post(
    `/api/rooms/${encodeURIComponent(created.room.id)}/voice/replies?key=${encodeURIComponent(created.adminKey)}`,
    { data: { turnId: 'u07-admin-key', text: 'must not post' } },
  );
  expect(adminKeyResponse.status()).toBe(401);

  await page.goto(`/?room=${encodeURIComponent(created.room.id)}&key=${encodeURIComponent(created.browserKey)}`);
  await expect(page.getByTestId('app-shell')).toBeVisible();
  await expect(page.getByTestId('chat-dock')).toHaveAttribute('data-state', 'closed');
  await page.getByText('Say something...').click();
  await expect(page.getByTestId('chat-dock')).toHaveAttribute('data-state', 'open');

  const agentStatusResponse = await request.post(
    `/api/rooms/${encodeURIComponent(created.room.id)}/agent-status?key=${encodeURIComponent(invite.agentKey)}`,
    {
      data: {
        status: 'idle',
        adapter: 'custom-http',
        agentName: 'Agent',
      },
    },
  );
  expect(agentStatusResponse.ok()).toBeTruthy();
  await expect(page.getByTestId('agent-activity')).toContainText('E2E Voice');

  const replyText = `U07 browser-owned playback proof ${Date.now()}`;
  const turnId = `u07-voice-reply-${Date.now()}`;
  const playbackPayloadPromise = page.evaluate(() => new Promise((resolve) => {
    window.addEventListener(
      'voice-hub:e2e-kokoro-enqueue',
      (event) => resolve((event as CustomEvent).detail),
      { once: true },
    );
  }));

  const replyResponse = await request.post(
    `/api/rooms/${encodeURIComponent(created.room.id)}/voice/replies?key=${encodeURIComponent(invite.agentKey)}`,
    {
      data: {
        turnId,
        text: replyText,
        actorName: 'Agent',
      },
    },
  );
  expect(replyResponse.ok()).toBeTruthy();

  await expect(page.getByText(replyText)).toBeVisible();
  await expect(page.getByText('Agent [E2E Voice]')).toBeVisible();
  const playButton = page.getByTestId('assistant-message-play').filter({
    has: page.getByText('Проиграть'),
  });
  await expect(playButton).toBeVisible();
  await expect(playButton).toHaveAccessibleName('Play response from Agent [E2E Voice]');

  const playbackPayload = await playbackPayloadPromise;
  expect(playbackPayload).toMatchObject({
    text: replyText,
    turnId,
    actorName: 'Agent [E2E Voice]',
    source: 'agent_response',
    lang: expect.stringMatching(/^en/i),
  });

  const screenshot = await page.screenshot({
    path: testInfo.outputPath('u07-room-owned-voice-reply-playback.png'),
    fullPage: true,
  });
  await testInfo.attach('u07-room-owned-voice-reply-playback', {
    body: screenshot,
    contentType: 'image/png',
  });
});
