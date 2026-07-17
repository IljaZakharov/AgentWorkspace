import { expect, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';

type MockObject = {
  id: string;
  type: string;
  x: number;
  y: number;
  width?: number;
  height?: number;
  content?: Record<string, unknown>;
};

type MockParticipant = {
  id: string;
  name: string;
  kind: 'agent' | 'human';
  connected: boolean;
  capabilities?: Record<string, unknown>;
};

async function installRoomSnapshotMock(page: Page, participants: MockParticipant[] = [], objects: MockObject[] = []) {
  await page.addInitScript(({ seededParticipants, seededObjects }) => {
    class MockWebSocket extends EventTarget {
      url: string;
      readyState = 1;

      constructor(url: string) {
        super();
        this.url = url;
        setTimeout(() => {
          let title = 'Voice Hub E2E';
          try {
            const history = JSON.parse(window.localStorage.getItem('voice-hub:room-history') || '[]') as Array<{ roomId?: string; title?: string }>;
            title = history.find((item) => item.roomId === 'room_e2e')?.title || title;
          } catch {
            title = 'Voice Hub E2E';
          }
          this.dispatchEvent(new Event('open'));
          this.dispatchEvent(new MessageEvent('message', {
            data: JSON.stringify({
              type: 'room_snapshot',
              roomId: 'room_e2e',
              room: { id: 'room_e2e', title },
              events: [],
              objects: seededObjects,
              participants: seededParticipants,
            }),
          }));
        }, 0);
      }

      send() {}
      close() {
        this.readyState = 3;
        this.dispatchEvent(new Event('close'));
      }
    }

    window.WebSocket = MockWebSocket as unknown as typeof WebSocket;
  }, { seededParticipants: participants, seededObjects: objects });
}

async function routeObjectPatch(page: Page, object: MockObject) {
  const patches: Array<Record<string, unknown>> = [];
  await page.route(`**/api/rooms/room_e2e/objects/${object.id}`, async (route) => {
    if (route.request().method() !== 'PATCH') {
      await route.fallback();
      return;
    }
    const body = route.request().postDataJSON() as { patch?: Partial<MockObject> } | null;
    const patch = body?.patch || {};
    patches.push(patch);
    if (typeof patch.x === 'number') object.x = patch.x;
    if (typeof patch.y === 'number') object.y = patch.y;
    if (typeof patch.width === 'number') object.width = patch.width;
    if (typeof patch.height === 'number') object.height = patch.height;
    if (patch.content && typeof patch.content === 'object') object.content = patch.content;
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ ok: true, object }),
    });
  });
  return patches;
}

async function dragCardBy(page: Page, card: Locator, dx: number, dy: number) {
  const handleBox = await card.locator('.card__drag-handle').boundingBox();
  expect(handleBox).not.toBeNull();
  if (!handleBox) return;
  const startX = handleBox.x + 14;
  const startY = handleBox.y + handleBox.height / 2;
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(startX + dx, startY + dy, { steps: 10 });
  await page.mouse.up();
}

async function expectPageResponsive(page: Page) {
  await expect.poll(
    () => page.evaluate(() => new Promise((resolve) => {
      window.requestAnimationFrame(() => resolve(document.readyState));
    })),
  ).toBe('complete');
  await expect(page.getByTestId('canvas')).toBeVisible();
}

const TWO_AGENTS: MockParticipant[] = [
  { id: 'agent-aria', name: 'Aria', kind: 'agent', connected: true, capabilities: { status: 'connected' } },
  { id: 'agent-bridge-x', name: 'Bridge X', kind: 'agent', connected: true, capabilities: { status: 'busy' } },
];

function intersects(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number },
) {
  return (
    a.x < b.x + b.width &&
    a.x + a.width > b.x &&
    a.y < b.y + b.height &&
    a.y + a.height > b.y
  );
}

async function expectLocatorInsideViewport(
  locator: ReturnType<Page['locator']>,
  viewport: { width: number; height: number },
) {
  const box = await locator.boundingBox();
  expect(box).not.toBeNull();
  if (!box) return null;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(viewport.width + 1);
  expect(box.y + box.height).toBeLessThanOrEqual(viewport.height + 1);
  return box;
}

test('shows room chooser before a room is connected', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByTestId('app-shell')).toBeVisible();
  await expect(page.getByTestId('room-start')).toBeVisible();
  await expect(page.getByText('Choose a room')).toBeVisible();
  await expect(page.getByPlaceholder('Paste room link')).toBeVisible();
  await expect(page.getByText('Open')).toBeVisible();
  await expect(page.getByTestId('canvas')).toHaveCount(0);
  await expect(page.getByTestId('agent-rail')).toHaveCount(0);
  await expect(page.getByTestId('chat-dock')).toHaveCount(0);
});

test('renames and deletes rooms from the compact room chooser', async ({ page }) => {
  await page.addInitScript(() => {
    if (!window.localStorage.getItem('voice-hub:room-history')) {
      window.localStorage.setItem('voice-hub:room-history', JSON.stringify([
        { roomId: 'room_old', key: 'key_old', title: 'Old room', updatedAt: Date.now() - 1000 },
      ]));
    }
  });
  await installRoomSnapshotMock(page);
  await page.route('**/api/rooms/room_e2e', async (route) => {
    if (route.request().method() !== 'PATCH') {
      await route.fallback();
      return;
    }
    const body = route.request().postDataJSON() as { patch?: { title?: string } } | null;
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ ok: true, room: { id: 'room_e2e', title: body?.patch?.title || 'Voice Hub E2E' } }),
    });
  });
  await page.route('**/api/rooms/room_old', async (route) => {
    if (route.request().method() !== 'DELETE') {
      await route.fallback();
      return;
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) });
  });

  await page.goto('/?room=room_e2e&key=key_e2e');
  await expect(page.getByTestId('canvas')).toBeVisible();
  await page.getByLabel(/rooms|choose your workspace/i).click();
  await expect(page.getByPlaceholder('Paste room link')).toHaveCount(0);
  await expect(page.getByText('Open')).toHaveCount(0);

  await page.getByLabel('Rename Voice Hub E2E').click();
  await page.getByLabel('Rename Voice Hub E2E').fill('Planning room');
  await page.getByLabel('Save room name').click();
  await expect(page.getByRole('button', { name: /Planning room current/ })).toBeVisible();

  await page.reload();
  await expect(page.getByTestId('canvas')).toBeVisible();
  await page.getByLabel(/rooms|choose your workspace/i).click();
  await expect(page.getByRole('button', { name: /Planning room current/ })).toBeVisible();

  await page.getByLabel('Delete Old room').click();
  await expect(page.getByText('Old room')).toBeVisible();
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(page.getByText('Old room')).toHaveCount(0);
});



test('renders markdown cards with sanitized GFM semantics in a real browser', async ({ page }) => {
  await installRoomSnapshotMock(page, [], [
    {
      id: 'md_e2e',
      type: 'markdown_note',
      x: 90,
      y: 90,
      width: 360,
      height: 280,
      content: {
        markdown: [
          '# Browser Markdown',
          '',
          '## Second-level heading',
          '',
          '- [x] checklist item',
          '- **bold** and *italic* with `inline`',
          '1. numbered item',
          '',
          '| Kind | Result |',
          '| --- | --- |',
          '| GFM table | rendered |',
          '',
          '> quoted safely',
          '',
          '[safe link](https://example.com) [bad link](javascript:alert(1)) <img src=x onerror="window.__markdownOwned=1"> <script>window.__markdownOwned=1</script>',
        ].join('\n'),
      },
    },
  ]);

  await page.goto('/?room=room_e2e&key=key_e2e');
  const preview = page.getByTestId('markdown-preview');
  const h1 = preview.getByRole('heading', { name: 'Browser Markdown' });
  const h2 = preview.getByRole('heading', { name: 'Second-level heading' });
  await expect(h1).toBeVisible();
  await expect(h2).toBeVisible();
  const headingSizes = await Promise.all([h1, h2].map(async (heading) => heading.evaluate((node) => Number.parseFloat(getComputedStyle(node).fontSize))));
  expect(headingSizes[0]).toBeGreaterThan(headingSizes[1]);
  await expect(preview.getByText('checklist item')).toBeVisible();
  await expect(preview.getByText('numbered item')).toBeVisible();
  await expect(preview.locator('ul')).toHaveCSS('list-style-type', /disc|circle|square/);
  await expect(preview.locator('ol')).toHaveCSS('list-style-type', /decimal/);
  await expect(preview.locator('table')).toBeVisible();
  await expect(preview.getByText('rendered')).toBeVisible();
  await expect(preview.locator('blockquote')).toContainText('quoted safely');
  await expect(preview.locator('script')).toHaveCount(0);
  await expect(preview.locator('img')).toHaveCount(0);
  await expect(page.evaluate(() => (window as typeof window & { __markdownOwned?: number }).__markdownOwned)).resolves.toBeUndefined();
  const safeLink = preview.getByRole('link', { name: 'safe link' });
  await expect(safeLink).toHaveAttribute('href', 'https://example.com');
  await expect(safeLink).toHaveAttribute('target', '_blank');
  await expect(safeLink).toHaveAttribute('rel', 'noreferrer');
  await expect(preview.getByRole('link', { name: 'bad link' })).toHaveCount(0);
});

test('renders the canonical workspace regions after a room snapshot', async ({ page }) => {
  await installRoomSnapshotMock(page);

  await page.goto('/?room=room_e2e&key=key_e2e');
  await expect(page.getByTestId('app-shell')).toBeVisible();
  await expect(page.getByTestId('canvas')).toBeVisible();
  await expect(page.getByTestId('agent-rail')).toBeVisible();
  await expect(page.getByTestId('chat-dock')).toHaveAttribute('data-state', 'closed');
  await page.getByText('Say something...').click();
  await expect(page.getByTestId('chat-dock')).toHaveAttribute('data-state', 'open');
});

test('opens PDF cards in-place without covering the workspace', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.route('**/api/rooms/room_e2e/objects/workspace_pdf/content**', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/pdf',
      body: '%PDF-1.4\n% compact viewer e2e placeholder\n',
    });
  });
  await installRoomSnapshotMock(page, [], [
    {
      id: 'workspace_note',
      type: 'plain_note',
      x: 60,
      y: 150,
      width: 220,
      height: 120,
      content: { text: 'Side note stays reachable' },
    },
    {
      id: 'workspace_pdf',
      type: 'pdf',
      x: 340,
      y: 120,
      width: 220,
      height: 120,
      content: {
        filename: 'Compact Viewer.pdf',
        pages: 8,
        sizeBytes: 320000,
        storage: 'r2',
        contentUrl: '/api/rooms/room_e2e/objects/workspace_pdf/content?key=key_e2e',
      },
    },
  ]);

  await page.goto('/?room=room_e2e&key=key_e2e', { waitUntil: 'domcontentloaded' });
  const canvas = page.getByTestId('canvas');
  const noteCard = page.getByTestId('card').nth(0);
  const pdfCard = page.getByTestId('card').nth(1);

  await expect(noteCard).toBeVisible();
  await expect(noteCard).toContainText('Side note stays reachable');
  await expect(pdfCard).toBeVisible();
  await expect(pdfCard).toContainText('Compact Viewer.pdf');
  const before = await pdfCard.boundingBox();
  expect(before).not.toBeNull();

  await pdfCard.getByRole('button', { name: 'Open' }).click();
  await expect(pdfCard.locator('.pdf-reader')).toBeVisible();
  await expect(pdfCard.locator('.pdf-reader__actions')).toContainText('Download');
  await expect(pdfCard.locator('.pdf-reader__actions')).not.toContainText('Open');
  await expect(noteCard).toBeVisible();

  const canvasBox = await canvas.boundingBox();
  const after = await pdfCard.boundingBox();
  expect(canvasBox).not.toBeNull();
  expect(after).not.toBeNull();
  if (!before || !canvasBox || !after) return;

  expect(after.width).toBeGreaterThan(before.width);
  expect(after.height).toBeGreaterThan(before.height);
  expect(after.width).toBeLessThan(canvasBox.width);
  expect(after.height).toBeLessThan(canvasBox.height);
  await expect(page.getByTestId('card')).toHaveCount(2);

  const embedSrc = await page.getByTestId('pdf-embed').getAttribute('src');
  expect(embedSrc).toContain('navpanes=0');
});


test('dot grid covers the full visible canvas surface', async ({ page }) => {
  await installRoomSnapshotMock(page);

  await page.goto('/?room=room_e2e&key=key_e2e');
  const canvas = page.getByTestId('canvas');
  const dotGrid = page.getByTestId('dot-grid');
  await expect(canvas).toBeVisible();
  await expect(dotGrid).toBeVisible();

  const canvasBox = await canvas.boundingBox();
  const gridBox = await dotGrid.boundingBox();
  expect(canvasBox).not.toBeNull();
  expect(gridBox).not.toBeNull();
  if (!canvasBox || !gridBox) return;

  expect(gridBox.width).toBeGreaterThanOrEqual(canvasBox.width - 1);
  expect(gridBox.height).toBeGreaterThanOrEqual(canvasBox.height - 1);
});


test('canvas resize persists card dimensions across reload snapshots', async ({ page }) => {
  const cardObject: MockObject = {
    id: 'resize_note',
    type: 'plain_note',
    x: 180,
    y: 180,
    width: 180,
    height: 100,
    content: { text: 'Resize me' },
  };
  await page.route('**/api/rooms/room_e2e/objects/resize_note', async (route) => {
    const body = route.request().postDataJSON() as { patch?: { width?: number; height?: number } };
    cardObject.width = Number(body.patch?.width ?? cardObject.width);
    cardObject.height = Number(body.patch?.height ?? cardObject.height);
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ ok: true, object: cardObject }),
    });
  });
  await installRoomSnapshotMock(page, [], [cardObject]);

  await page.goto('/?room=room_e2e&key=key_e2e');
  const card = page.getByTestId('card').filter({ hasText: 'Resize me' });
  await expect(card).toBeVisible();
  const before = await card.boundingBox();
  expect(before).not.toBeNull();
  if (!before) return;

  const resizeHandle = page.getByTestId('card-resize-handle').first();
  const handleBox = await resizeHandle.boundingBox();
  expect(handleBox).not.toBeNull();
  if (!handleBox) return;

  const startX = handleBox.x + handleBox.width / 2;
  const startY = handleBox.y + handleBox.height / 2;
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(startX + 80, startY + 50, { steps: 6 });
  await page.mouse.up();

  await expect.poll(() => Promise.resolve(cardObject.width)).toBeGreaterThan(220);
  await expect.poll(() => Promise.resolve(cardObject.height)).toBeGreaterThan(120);
  await installRoomSnapshotMock(page, [], [cardObject]);

  await page.reload();
  await expect(card).toBeVisible();
  const after = await card.boundingBox();
  expect(after).not.toBeNull();
  if (!after) return;
  expect(after.width).toBeGreaterThan(before.width + 40);
  expect(after.height).toBeGreaterThan(before.height + 20);
});

test('canvas drag persists card position across reload snapshots', async ({ page }) => {
  const cardObject: MockObject = {
    id: 'canvas_note',
    type: 'plain_note',
    x: 180,
    y: 180,
    width: 180,
    height: 100,
    content: { text: 'Drag me' },
  };
  await page.route('**/api/rooms/room_e2e/objects/canvas_note', async (route) => {
    const body = route.request().postDataJSON() as { patch?: { x?: number; y?: number } };
    cardObject.x = Number(body.patch?.x ?? cardObject.x);
    cardObject.y = Number(body.patch?.y ?? cardObject.y);
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ ok: true, object: cardObject }),
    });
  });
  await installRoomSnapshotMock(page, [], [cardObject]);

  await page.goto('/?room=room_e2e&key=key_e2e');
  const card = page.getByTestId('card').filter({ hasText: 'Drag me' });
  await expect(card).toBeVisible();
  const before = await card.boundingBox();
  expect(before).not.toBeNull();
  if (!before) return;

  const handleBox = await card.locator('.card__drag-handle').boundingBox();
  expect(handleBox).not.toBeNull();
  if (!handleBox) return;
  const dragStartX = handleBox.x + 14;
  const dragStartY = handleBox.y + handleBox.height / 2;
  await page.mouse.move(dragStartX, dragStartY);
  await page.mouse.down();
  await page.mouse.move(dragStartX + 150, dragStartY + 120, { steps: 8 });
  await page.mouse.up();

  await expect.poll(() => Promise.resolve(cardObject.x)).toBeGreaterThan(280);
  await expect(page.getByTestId('add-popover')).toHaveCount(0);
  await installRoomSnapshotMock(page, [], [cardObject]);

  await page.reload();
  await expect(card).toBeVisible();
  const after = await card.boundingBox();
  expect(after).not.toBeNull();
  if (!after) return;
  expect(after.x).toBeGreaterThan(before.x + 120);
  expect(after.y).toBeGreaterThan(before.y + 90);
});

test('repeated two-card drag remains responsive and persists every move', async ({ page }) => {
  const cardA: MockObject = {
    id: 'repeat_a',
    type: 'plain_note',
    x: 140,
    y: 150,
    width: 180,
    height: 110,
    content: { text: 'Repeated drag A' },
  };
  const cardB: MockObject = {
    id: 'repeat_b',
    type: 'plain_note',
    x: 600,
    y: 170,
    width: 180,
    height: 110,
    content: { text: 'Repeated drag B' },
  };
  const patchesA = await routeObjectPatch(page, cardA);
  const patchesB = await routeObjectPatch(page, cardB);
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(String(error)));
  await installRoomSnapshotMock(page, [], [cardA, cardB]);

  await page.goto('/?room=room_e2e&key=key_e2e');
  const cards = page.getByTestId('card');
  const cardNodeA = cards.nth(0);
  const cardNodeB = cards.nth(1);
  await expect(cardNodeA).toBeVisible();
  await expect(cardNodeB).toBeVisible();

  await dragCardBy(page, cardNodeA, 80, 45);
  await expect.poll(() => Promise.resolve(patchesA.length)).toBe(1);
  await expectPageResponsive(page);

  await dragCardBy(page, cardNodeB, -90, 55);
  await expect.poll(() => Promise.resolve(patchesB.length)).toBe(1);
  await expectPageResponsive(page);

  await dragCardBy(page, cardNodeA, 35, -30);
  await expect.poll(() => Promise.resolve(patchesA.length)).toBe(2);
  await expectPageResponsive(page);

  await dragCardBy(page, cardNodeB, 45, -25);
  await expect.poll(() => Promise.resolve(patchesB.length)).toBe(2);
  await expectPageResponsive(page);

  for (const patch of [...patchesA, ...patchesB]) {
    expect(Number.isInteger(patch.x)).toBe(true);
    expect(Number.isInteger(patch.y)).toBe(true);
  }
  expect(cardA.x).toBe(255);
  expect(cardA.y).toBe(165);
  expect(cardB.x).toBe(555);
  expect(cardB.y).toBe(200);
  expect(pageErrors).toEqual([]);
});

test('partially overlapping dragged cards remain independently targetable', async ({ page }) => {
  const cardA: MockObject = {
    id: 'overlap_a',
    type: 'plain_note',
    x: 160,
    y: 160,
    width: 180,
    height: 120,
    content: { text: 'Overlap target A' },
  };
  const cardB: MockObject = {
    id: 'overlap_b',
    type: 'plain_note',
    x: 470,
    y: 170,
    width: 180,
    height: 120,
    content: { text: 'Overlap target B' },
  };
  await routeObjectPatch(page, cardB);
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(String(error)));
  await installRoomSnapshotMock(page, [], [cardA, cardB]);

  await page.goto('/?room=room_e2e&key=key_e2e');
  const cardNodeA = page.getByTestId('card').nth(0);
  const cardNodeB = page.getByTestId('card').nth(1);
  await expect(cardNodeA).toBeVisible();
  await expect(cardNodeB).toBeVisible();

  const boxBeforeB = await cardNodeB.boundingBox();
  expect(boxBeforeB).not.toBeNull();
  if (!boxBeforeB) return;
  const targetX = cardA.x + 110;
  const targetY = cardA.y + 40;
  await dragCardBy(page, cardNodeB, targetX - boxBeforeB.x, targetY - boxBeforeB.y);
  await expect.poll(() => Promise.resolve(cardB.x)).toBe(targetX);
  await expectPageResponsive(page);

  const boxA = await cardNodeA.boundingBox();
  const boxB = await cardNodeB.boundingBox();
  expect(boxA).not.toBeNull();
  expect(boxB).not.toBeNull();
  if (!boxA || !boxB) return;
  expect(intersects(
    { x: boxA.x, y: boxA.y, width: boxA.width, height: boxA.height },
    { x: boxB.x, y: boxB.y, width: boxB.width, height: boxB.height },
  )).toBe(true);

  await page.mouse.click(boxA.x + 20, boxA.y + boxA.height - 24);
  await expect(cardNodeA).toHaveAttribute('data-state', 'selected');
  await expect(cardNodeB).not.toHaveAttribute('data-state', 'selected');
  await expectPageResponsive(page);

  await page.mouse.click(boxB.x + boxB.width - 20, boxB.y + boxB.height - 24);
  await expect(cardNodeB).toHaveAttribute('data-state', 'selected');
  await expect(cardNodeA).not.toHaveAttribute('data-state', 'selected');
  await expectPageResponsive(page);
  expect(pageErrors).toEqual([]);
});

test('clicking a visible short card reference copies the stable card reference', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const cardObject: MockObject = {
    id: 'copy_reference_card',
    type: 'plain_note',
    x: 180,
    y: 180,
    width: 220,
    height: 120,
    content: { text: 'Reference copy card' },
  };
  await installRoomSnapshotMock(page, [], [cardObject]);

  await page.goto('/?room=room_e2e&key=key_e2e');
  const reference = page.getByTestId('card-reference').first();
  await expect(reference).toBeVisible();
  const visibleReference = await reference.textContent();
  expect(visibleReference).toMatch(/^#\d{4}$/);

  await reference.click();

  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain(
    `${visibleReference} Reference copy card`,
  );
});

test('overlap stacking keeps the dragged card on top, editable, and error-free', async ({ page }) => {
  const cardA: MockObject = {
    id: 'note_a', type: 'plain_note', x: 140, y: 150, width: 180, height: 110, content: { text: 'Card A body' },
  };
  const cardB: MockObject = {
    id: 'note_b', type: 'plain_note', x: 440, y: 150, width: 180, height: 110, content: { text: 'Card B body' },
  };
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(String(error)));

  await page.route('**/api/rooms/room_e2e/objects/note_b', async (route) => {
    const body = route.request().postDataJSON() as { patch?: { x?: number; y?: number } };
    cardB.x = Number(body.patch?.x ?? cardB.x);
    cardB.y = Number(body.patch?.y ?? cardB.y);
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ ok: true, object: cardB }),
    });
  });
  await installRoomSnapshotMock(page, [], [cardA, cardB]);

  await page.goto('/?room=room_e2e&key=key_e2e');
  // Snapshot order is [note_a, note_b]; rely on DOM order rather than note body text
  // (note content renders as input values, not matchable text content).
  const cardNodeA = page.getByTestId('card').nth(0);
  const cardNodeB = page.getByTestId('card').nth(1);
  await expect(cardNodeA).toBeVisible();
  await expect(cardNodeB).toBeVisible();

  // Drag card B directly on top of card A.
  const handleBox = await cardNodeB.locator('.card__drag-handle').boundingBox();
  const targetBox = await cardNodeA.boundingBox();
  expect(handleBox).not.toBeNull();
  expect(targetBox).not.toBeNull();
  if (!handleBox || !targetBox) return;
  await page.mouse.move(handleBox.x + 12, handleBox.y + handleBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(targetBox.x + 40, targetBox.y + 30, { steps: 12 });
  await page.mouse.up();

  // The two cards now overlap; the dragged/selected card must stack above the other.
  const boxA = await cardNodeA.boundingBox();
  const boxB = await cardNodeB.boundingBox();
  expect(boxA).not.toBeNull();
  expect(boxB).not.toBeNull();
  if (!boxA || !boxB) return;
  expect(intersects(
    { x: boxA.x, y: boxA.y, width: boxA.width, height: boxA.height },
    { x: boxB.x, y: boxB.y, width: boxB.width, height: boxB.height },
  )).toBe(true);

  const zB = await cardNodeB.evaluate((el) => Number(getComputedStyle(el).zIndex) || 0);
  const zA = await cardNodeA.evaluate((el) => Number(getComputedStyle(el).zIndex) || 0);
  expect(zB).toBeGreaterThan(zA);

  // Editing the overlapping top card still works.
  const noteB = cardNodeB.locator('textarea.card__textarea--note');
  await noteB.click();
  await noteB.fill('Edited while overlapping');
  await expect(noteB).toHaveValue('Edited while overlapping');

  // The overlap drag must not have produced any uncaught page errors / freeze.
  expect(pageErrors).toEqual([]);
});

test('portal smoke: dot grid, agent settings, and card drag stay responsive without page errors', async ({ page }) => {
  // U11 AC2/AC3: open a room with a real agent and a mocked canvas card, confirm
  // the dot grid renders, the agent settings panel opens for the correct agent,
  // a card drag persists, and no uncaught page errors surface during the path.
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(String(error)));

  const cardObject: MockObject = {
    id: 'smoke_note',
    type: 'plain_note',
    x: 200,
    y: 200,
    width: 180,
    height: 100,
    content: { text: 'Smoke card' },
  };
  await page.route('**/api/rooms/room_e2e/objects/smoke_note', async (route) => {
    const body = route.request().postDataJSON() as { patch?: { x?: number; y?: number } };
    cardObject.x = Number(body.patch?.x ?? cardObject.x);
    cardObject.y = Number(body.patch?.y ?? cardObject.y);
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ ok: true, object: cardObject }),
    });
  });
  await installRoomSnapshotMock(page, [TWO_AGENTS[0]], [cardObject]);

  await page.goto('/?room=room_e2e&key=key_e2e');

  // Canvas grid is present across the surface.
  await expect(page.getByTestId('canvas')).toBeVisible();
  await expect(page.getByTestId('dot-grid')).toBeVisible();

  // The mocked canvas card renders.
  const card = page.getByTestId('card').filter({ hasText: 'Smoke card' });
  await expect(card).toBeVisible();
  const before = await card.boundingBox();
  expect(before).not.toBeNull();
  if (!before) return;

  // Reveal the per-agent control pill and open the settings panel for Aria.
  await page.locator('.agent-bubble-wrap').first().hover();
  const settingsButton = page.getByRole('button', { name: 'Aria settings' });
  await expect(settingsButton).toBeVisible();
  await settingsButton.click();

  const settingsPanel = page.getByTestId('agent-settings-panel');
  await expect(settingsPanel).toBeVisible();
  await expect(settingsPanel).toHaveAttribute('aria-label', 'Aria settings');
  await expect(settingsPanel.getByRole('heading', { name: 'Aria' })).toBeVisible();

  // Close the panel so it does not overlap the canvas drag target.
  await settingsPanel.getByRole('button', { name: 'Close agent settings' }).click();
  await expect(settingsPanel).toHaveCount(0);

  // A small card drag remains responsive and persists the new position.
  const handleBox = await card.locator('.card__drag-handle').boundingBox();
  expect(handleBox).not.toBeNull();
  if (!handleBox) return;
  const dragStartX = handleBox.x + 14;
  const dragStartY = handleBox.y + handleBox.height / 2;
  await page.mouse.move(dragStartX, dragStartY);
  await page.mouse.down();
  await page.mouse.move(dragStartX + 120, dragStartY + 90, { steps: 8 });
  await page.mouse.up();

  await expect.poll(() => Promise.resolve(cardObject.x)).toBeGreaterThan(280);
  await expect(page.getByTestId('add-popover')).toHaveCount(0);

  // The whole smoke path must not have produced any uncaught page errors.
  expect(pageErrors).toEqual([]);
});

test.describe('mobile bottom controls', () => {
  for (const width of [320, 360, 390, 414, 430]) {
    test(`keeps utility buttons and chat dock separated at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 720 });
      await installRoomSnapshotMock(page);

      await page.goto('/?room=room_e2e&key=key_e2e');

      const utilityRow = page.getByTestId('utility-row');
      const chatDock = page.getByTestId('chat-dock');
      await expect(utilityRow).toBeVisible();
      await expect(chatDock).toHaveAttribute('data-state', 'closed');
      await expect(page.locator('.kbd')).toBeHidden();

      const utilityBox = await utilityRow.boundingBox();
      const chatBox = await chatDock.boundingBox();
      expect(utilityBox).not.toBeNull();
      expect(chatBox).not.toBeNull();
      if (!utilityBox || !chatBox) return;

      const verticalGap = chatBox.y - (utilityBox.y + utilityBox.height);
      expect(verticalGap).toBeGreaterThanOrEqual(8);
      expect(utilityBox.x).toBeGreaterThanOrEqual(12);
      expect(chatBox.x).toBeGreaterThanOrEqual(12);
      expect(width - (chatBox.x + chatBox.width)).toBeGreaterThanOrEqual(12);

      for (const button of await utilityRow.locator('button').all()) {
        const buttonBox = await button.boundingBox();
        expect(buttonBox).not.toBeNull();
        if (!buttonBox) continue;
        expect(buttonBox.width).toBeGreaterThanOrEqual(44);
        expect(buttonBox.height).toBeGreaterThanOrEqual(44);
      }

      const chatButtonBox = await chatDock.locator('button').boundingBox();
      expect(chatButtonBox).not.toBeNull();
      if (!chatButtonBox) return;
      expect(chatButtonBox.width).toBeGreaterThanOrEqual(44);
      expect(chatButtonBox.height).toBeGreaterThanOrEqual(44);
    });
  }

  test('keeps bottom controls above simulated mobile browser chrome reserve', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 720 });
    await installRoomSnapshotMock(page);

    await page.goto('/?room=room_e2e&key=key_e2e');
    await page.evaluate(() => {
      document.documentElement.style.setProperty('--mobile-browser-bottom', '84px');
    });

    const utilityRow = page.getByTestId('utility-row');
    const chatDock = page.getByTestId('chat-dock');
    const utilityBox = await utilityRow.boundingBox();
    const chatBox = await chatDock.boundingBox();
    expect(utilityBox).not.toBeNull();
    expect(chatBox).not.toBeNull();
    if (!utilityBox || !chatBox) return;

    const reservedChromeTop = 720 - 84;
    expect(reservedChromeTop - (chatBox.y + chatBox.height)).toBeGreaterThanOrEqual(12);
    expect(reservedChromeTop - (utilityBox.y + utilityBox.height)).toBeGreaterThanOrEqual(12);
    expect(chatBox.y - (utilityBox.y + utilityBox.height)).toBeGreaterThanOrEqual(8);
  });

  for (const viewport of [
    { label: 'iPad portrait', width: 768, height: 1024, browserBottom: 96 },
    { label: 'iPad landscape', width: 1024, height: 768, browserBottom: 72 },
  ]) {
    test(`keeps bottom controls visible inside ${viewport.label}`, async ({ page }, testInfo) => {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await installRoomSnapshotMock(page);

      await page.goto('/?room=room_e2e&key=key_e2e');
      await page.evaluate((browserBottom) => {
        document.documentElement.style.setProperty('--mobile-browser-bottom', `${browserBottom}px`);
      }, viewport.browserBottom);

      const canvas = page.getByTestId('canvas');
      const utilityRow = page.getByTestId('utility-row');
      const chatDock = page.getByTestId('chat-dock');
      await expect(canvas).toBeVisible();
      await expect(utilityRow).toBeVisible();
      await expect(chatDock).toHaveAttribute('data-state', 'closed');

      const canvasBox = await expectLocatorInsideViewport(canvas, viewport);
      const utilityBox = await expectLocatorInsideViewport(utilityRow, viewport);
      const chatBox = await expectLocatorInsideViewport(chatDock, viewport);
      if (!canvasBox || !utilityBox || !chatBox) return;

      const reservedChromeTop = viewport.height - viewport.browserBottom;
      expect(reservedChromeTop - (chatBox.y + chatBox.height)).toBeGreaterThanOrEqual(12);
      expect(reservedChromeTop - (utilityBox.y + utilityBox.height)).toBeGreaterThanOrEqual(12);
      expect(chatBox.y - (utilityBox.y + utilityBox.height)).toBeGreaterThanOrEqual(8);
      expect(canvasBox.y + canvasBox.height).toBeLessThanOrEqual(viewport.height + 1);

      await page.screenshot({
        fullPage: false,
        path: testInfo.outputPath(`bottom-controls-${viewport.label.toLowerCase().replaceAll(' ', '-')}.png`),
      });
    });
  }
});

test('resizes the chat dock upward while keeping the bottom anchored', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 820 });
  await installRoomSnapshotMock(page);

  await page.goto('/?room=room_e2e&key=key_e2e');

  const chatDock = page.getByTestId('chat-dock');
  await chatDock.getByRole('button', { name: /Say something/i }).click();
  await expect(chatDock).toHaveAttribute('data-state', 'open');

  const initialBox = await chatDock.boundingBox();
  const handleBox = await page.getByTestId('chat-dock-resize-handle').boundingBox();
  expect(initialBox).not.toBeNull();
  expect(handleBox).not.toBeNull();
  if (!initialBox || !handleBox) return;

  const initialBottom = initialBox.y + initialBox.height;
  const startX = handleBox.x + handleBox.width / 2;
  const startY = handleBox.y + handleBox.height / 2;
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(startX, startY - 190, { steps: 10 });
  await page.mouse.up();

  await expect(chatDock.locator('.chat-dock__panel')).toHaveAttribute('data-resized', 'true');
  const resizedBox = await chatDock.boundingBox();
  expect(resizedBox).not.toBeNull();
  if (!resizedBox) return;

  expect(resizedBox.height).toBeGreaterThan(initialBox.height + 120);
  expect(Math.abs((resizedBox.y + resizedBox.height) - initialBottom)).toBeLessThanOrEqual(2);

  await chatDock.getByRole('button', { name: 'Close chat dock' }).click();
  await expect(chatDock).toHaveAttribute('data-state', 'closed');
  await chatDock.getByRole('button', { name: /Say something/i }).click();
  const reopenedBox = await chatDock.boundingBox();
  expect(reopenedBox).not.toBeNull();
  if (!reopenedBox) return;
  expect(reopenedBox.height).toBeGreaterThan(initialBox.height + 120);

  await chatDock.getByRole('button', { name: 'Expand chat dock' }).click();
  await expect(chatDock).toHaveAttribute('data-state', 'full');
  const expandedBox = await chatDock.boundingBox();
  expect(expandedBox).not.toBeNull();
  if (!expandedBox) return;
  expect(expandedBox.height).toBeGreaterThan(560);
});

test.describe('long-press cue', () => {
  for (const viewport of [
    { label: 'desktop', width: 1280, height: 800, pointerType: 'mouse' },
    { label: 'mobile', width: 390, height: 720, pointerType: 'touch' },
  ]) {
    test(`is small at ${viewport.label} (${viewport.width}px)`, async ({ page }) => {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await installRoomSnapshotMock(page);
      await page.goto('/?room=room_e2e&key=key_e2e');

      const canvas = page.getByTestId('canvas');
      await expect(canvas).toBeVisible();
      await canvas.dispatchEvent('pointerdown', { clientX: 180, clientY: 220, pointerType: viewport.pointerType, button: 0 });
      await expect(page.getByTestId('long-press-cue')).toBeVisible();
      const cueSize = await page.getByTestId('long-press-cue').evaluate((element) => {
        const style = window.getComputedStyle(element);
        return { width: Number.parseFloat(style.width), height: Number.parseFloat(style.height) };
      });
      expect(cueSize.width).toBeGreaterThanOrEqual(20);
      expect(cueSize.width).toBeLessThanOrEqual(28);
      expect(cueSize.height).toBeGreaterThanOrEqual(20);
      expect(cueSize.height).toBeLessThanOrEqual(28);
      await page.dispatchEvent('body', 'pointerup', { clientX: 180, clientY: 220, pointerType: viewport.pointerType });
      await expect(page.getByTestId('long-press-cue')).toHaveCount(0);
    });
  }

  test('is idle-only hidden and clears on release, cancel, move, menu open, and outside click', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 720 });
    await installRoomSnapshotMock(page);
    await page.goto('/?room=room_e2e&key=key_e2e');

    const canvas = page.getByTestId('canvas');
    await expect(canvas).toBeVisible();
    await expect(page.getByTestId('long-press-cue')).toHaveCount(0);

    await canvas.dispatchEvent('pointerdown', { clientX: 180, clientY: 220, pointerType: 'touch', button: 0 });
    await expect(page.getByTestId('long-press-cue')).toBeVisible();
    await page.dispatchEvent('body', 'pointerup', { clientX: 180, clientY: 220, pointerType: 'touch' });
    await expect(page.getByTestId('long-press-cue')).toHaveCount(0);

    await canvas.dispatchEvent('pointerdown', { clientX: 190, clientY: 230, pointerType: 'touch', button: 0 });
    await page.dispatchEvent('body', 'pointercancel', { clientX: 190, clientY: 230, pointerType: 'touch' });
    await expect(page.getByTestId('long-press-cue')).toHaveCount(0);

    await canvas.dispatchEvent('pointerdown', { clientX: 200, clientY: 240, pointerType: 'touch', button: 0 });
    await page.dispatchEvent('body', 'pointermove', { clientX: 230, clientY: 240, pointerType: 'touch' });
    await expect(page.getByTestId('long-press-cue')).toHaveCount(0);

    await canvas.dispatchEvent('pointerdown', { clientX: 210, clientY: 250, pointerType: 'touch', button: 0 });
    await expect(page.getByTestId('long-press-cue')).toBeVisible();
    await page.waitForTimeout(600);
    await expect(page.getByTestId('add-popover')).toBeVisible();
    await expect(page.getByTestId('long-press-cue')).toHaveCount(0);

    await canvas.dispatchEvent('pointerdown', { clientX: 28, clientY: 28, pointerType: 'mouse', button: 0 });
    await expect(page.getByTestId('add-popover')).toHaveCount(0);
    await expect(page.getByTestId('long-press-cue')).toHaveCount(0);
  });
});

test.describe('agent rail spacing', () => {
  // U10: two agents + the Add Agent button must never overlap, including the
  // bridge status badge that hangs ~24px below each bubble (default-on
  // diagnostics is the worst case). Geometry is checked with bounding boxes
  // because jsdom unit tests cannot lay out the rail.
  for (const viewport of [
    { label: 'desktop', width: 1280, height: 800 },
    { label: 'mobile', width: 390, height: 720 },
  ]) {
    test(`keeps rail controls separated at ${viewport.label} (${viewport.width}px)`, async ({ page }) => {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await installRoomSnapshotMock(page, TWO_AGENTS);

      await page.goto('/?room=room_e2e&key=key_e2e');

      const rail = page.getByTestId('agent-rail');
      await expect(rail).toBeVisible();

      const bubbles = page.getByTestId('agent-bubble');
      await expect(bubbles).toHaveCount(2);
      const badges = page.locator('.agent-bubble__status');
      await expect(badges).toHaveCount(2);
      const addButton = page.getByTestId('add-agent-button');
      await expect(addButton).toBeVisible();

      // All stacked, visible rail controls: two bubbles, two status badges, the
      // Add Agent button. None of them may intersect any other.
      const elements = [
        ...(await bubbles.all()),
        ...(await badges.all()),
        addButton,
      ];
      const boxes: { x: number; y: number; width: number; height: number }[] = [];
      for (const element of elements) {
        const box = await element.boundingBox();
        expect(box).not.toBeNull();
        if (box) boxes.push(box);
      }
      expect(boxes.length).toBe(5);

      for (let i = 0; i < boxes.length; i += 1) {
        for (let j = i + 1; j < boxes.length; j += 1) {
          expect(
            intersects(boxes[i], boxes[j]),
            `rail control ${i} overlaps rail control ${j}`,
          ).toBe(false);
        }
      }

      // Bubbles and the Add button must stay on-screen and tappable.
      for (const bubble of await bubbles.all()) {
        const box = await bubble.boundingBox();
        expect(box).not.toBeNull();
        if (!box) continue;
        expect(box.width).toBeGreaterThanOrEqual(44);
        expect(box.height).toBeGreaterThanOrEqual(44);
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
        expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);
      }
      const addBox = await addButton.boundingBox();
      expect(addBox).not.toBeNull();
      if (addBox) {
        expect(addBox.width).toBeGreaterThanOrEqual(44);
        expect(addBox.height).toBeGreaterThanOrEqual(44);
        expect(addBox.x + addBox.width).toBeLessThanOrEqual(viewport.width);
        expect(addBox.y + addBox.height).toBeLessThanOrEqual(viewport.height);
      }

      // The hover control pill (mute/settings) must not collide with the next
      // bubble or the Add button when revealed.
      const firstWrap = page.locator('.agent-bubble-wrap').first();
      await firstWrap.hover();
      const pill = page.getByTestId('agent-control-pill').first();
      await expect(pill).toBeVisible();
      const pillBox = await pill.boundingBox();
      const secondBubbleBox = await bubbles.nth(1).boundingBox();
      expect(pillBox).not.toBeNull();
      expect(secondBubbleBox).not.toBeNull();
      if (pillBox && secondBubbleBox) {
        expect(intersects(pillBox, secondBubbleBox)).toBe(false);
        expect(pillBox.x).toBeGreaterThanOrEqual(0);
      }
      if (pillBox && addBox) {
        expect(intersects(pillBox, addBox)).toBe(false);
      }
    });
  }
});
