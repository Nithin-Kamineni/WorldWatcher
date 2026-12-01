import '../perf/perf'; // window.__wwEditor typing
import type { Page } from '@playwright/test';
import { test, expect } from './scratch';

/** Plan/11 UI8 + UI9: the map chat's dock and the Activity log.
 *  - closed, the dock is not mounted at all (zero cost);
 *  - the ✦ button / Ctrl+J / View ▾ / the chat's ⋯ open it in each of the three layouts, and the
 *    draft + attachments survive a layout switch (one ChatSession per map, outside React);
 *  - W17 empty state + W23 setup notice: a stand-in backend says Claude Code is not installed, so
 *    the notice explains it, Retry re-asks, and send stays off (the live chat is editor-chat.spec.ts);
 *  - Activity lists a palette run and an automation batch (and a failed one), filters by source,
 *    shows the commands as JSON and offers Undo only on the newest step. */

test.use({ channel: 'chromium', launchOptions: { args: ['--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu'] } });

type Batch = { ok: boolean; results: Array<{ name: string; ok: boolean; result?: any; error?: string }>; error?: string };
const automation = (page: Page, commands: Array<{ name: string; args?: unknown }>) =>
  page.evaluate(async (c) => {
    try {
      return (await (window as any).worldwatcher.automation.command(c)) as Batch;
    } catch (e) {
      return { ok: false, results: [], error: e instanceof Error ? e.message : String(e) } as Batch;
    }
  }, commands);

/** Focus the canvas without a click on the map (a click would be a tool action). */
const focusCanvas = (page: Page) => page.evaluate(() => (document.querySelector('[data-testid="editor-canvas"]') as HTMLCanvasElement).focus());

// A 2x2 PNG.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFklEQVR42mP8z8DwnwEJMDGgAcbBIQgA/hQDAT1bHQYAAAAASUVORK5CYII=', 'base64');

test('map chat: three layouts, the setup notice, a held send, and a live Activity log', async ({ page, scratch }) => {
  test.setTimeout(150_000);
  await page.addInitScript(() => {
    if (!sessionStorage.getItem('chat-seeded')) {
      sessionStorage.setItem('chat-seeded', '1');
      localStorage.setItem('worldwatcher-editor-ui', JSON.stringify({ state: { rememberedConsent: 'allowed', tourSeen: true }, version: 3 }));
    }
  });
  // The backend's map chat socket, standing in: Claude Code is "not installed" on this PC.
  const asked: string[] = [];
  await page.routeWebSocket(/\/ws\/map-chat\//, (ws) => {
    ws.onMessage((raw) => {
      const msg = JSON.parse(String(raw));
      asked.push(msg.type);
      if (msg.type === 'hello' || msg.type === 'status')
        ws.send(JSON.stringify({ type: 'status', status: { state: 'not_installed', message: 'Map chat uses Claude Code on this PC. Install it, run `claude` once and sign in, then press Retry.' } }));
    });
  });
  await page.goto(scratch.worldUrl('/atlas'));
  await page.waitForFunction(() => !!(window as any).worldwatcher?.automation, null, { timeout: 20_000 });
  const created = await automation(page, [{ name: 'project.create', args: { worldId: scratch.world.id, name: 'E2E Map chat', mode: 'atlas' } }]);
  expect(created.ok, JSON.stringify(created)).toBe(true);
  scratch.track('map-projects', created.results[0].result.projectId);
  await page.waitForFunction(() => !!window.__wwEditor?.ready, null, { timeout: 60_000 });

  const dock = page.getByTestId('chat-dock');
  const inspector = page.getByTestId('editor-inspector');

  // ---- closed = not mounted (and no socket); the ✦ button sits in the top bar
  await expect(dock).toHaveCount(0);
  expect(asked).toEqual([]);
  const toggle = page.locator('header').getByTestId('chat-toggle');
  await expect(toggle).toBeVisible();
  await expect(toggle).toHaveText('Map chat');
  // the first-run card offers the chat too
  await expect(page.getByTestId('empty-open-chat')).toBeVisible();

  // ---- In the panel (default): a fourth inspector tab, selected, and the panel widens
  const narrow = (await inspector.boundingBox())!.width;
  await page.getByTestId('inspector-tab-layers').click();
  await toggle.click();
  await expect(dock).toHaveAttribute('data-layout', 'panel');
  await expect(inspector.getByTestId('chat-dock')).toBeVisible();
  await expect(page.getByTestId('inspector-tab-chat')).toHaveAttribute('aria-selected', 'true');
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  expect((await inspector.boundingBox())!.width).toBeGreaterThan(narrow + 20);

  // W23: the setup notice (with Retry, which re-asks) and W17's starters; no "coming soon" left
  await expect(dock.getByTestId('chat-preview-badge')).toHaveCount(0);
  await expect(dock.getByTestId('chat-coming-soon')).toHaveCount(0);
  const status = dock.getByTestId('chat-status');
  await expect(status).toHaveAttribute('data-state', 'not_installed');
  await expect(status).toContainText('Install it, run claude once and sign in');
  await expect(status.getByRole('link', { name: 'How to set it up' })).toBeVisible();
  await dock.getByTestId('chat-retry').click();
  await expect.poll(() => asked.filter((t) => t === 'status').length).toBe(1);
  await expect(dock.getByTestId('chat-empty')).toContainText('Describe the map you want.');
  await expect(dock.getByTestId('chat-empty')).toContainText('Tip: paste or drop a sketch');

  // send is held, and says why
  await expect(dock.getByTestId('chat-send')).toBeDisabled();
  await dock.getByTestId('chat-send-wrap').hover();
  await expect(page.getByRole('tooltip', { name: /Install it/ })).toBeVisible();

  // typing works; a starter replaces the draft; attaching shows a thumbnail with roles
  const input = dock.getByTestId('chat-input');
  await dock.getByTestId('chat-suggestion').first().click();
  await expect(input).toHaveValue('Archipelago with a volcanic north');
  await input.fill('Volcanic north, jungle south');
  await dock.getByTestId('chat-attach-input').setInputFiles({ name: 'sketch.png', mimeType: 'image/png', buffer: PNG });
  await expect(dock.getByTestId('chat-attachment')).toHaveCount(1);
  await expect(dock.getByTestId('chat-role-sketch')).toHaveAttribute('aria-pressed', 'true');
  await dock.getByTestId('chat-role-mood').click();
  await expect(dock.getByTestId('chat-role-mood')).toHaveAttribute('aria-pressed', 'true');
  await dock.getByTestId('chat-attach-input').setInputFiles({ name: 'anim.gif', mimeType: 'image/gif', buffer: PNG });
  await expect(dock.getByTestId('chat-attach-error')).toHaveText('Use PNG, JPEG or WebP up to 10 MB');
  await expect(dock.getByTestId('chat-send')).toBeDisabled();

  // another inspector tab hides the chat without closing it; the panel keeps its width
  await page.getByTestId('inspector-tab-tool').click();
  await expect(dock).toHaveCount(0);
  await expect(page.getByTestId('inspector-tab-chat')).toBeVisible();
  await page.getByTestId('inspector-tab-chat').click();
  await expect(dock).toBeVisible();

  // ---- Beside the map, from the chat's ⋯: its own column; the draft and attachment survive
  await dock.getByTestId('chat-menu').click();
  await page.getByTestId('chat-layout-column').click();
  await expect(dock).toHaveAttribute('data-layout', 'column');
  await expect(inspector.getByTestId('chat-dock')).toHaveCount(0);
  await expect(page.getByTestId('inspector-tab-chat')).toHaveCount(0);
  await expect(inspector).toBeVisible();
  await expect(page.locator('[data-tour="editor-rail"]')).toBeVisible();
  await expect(dock.getByTestId('chat-input')).toHaveValue('Volcanic north, jungle south');
  await expect(dock.getByTestId('chat-attachment')).toHaveCount(1);
  await expect(dock.getByTestId('chat-role-mood')).toHaveAttribute('aria-pressed', 'true');

  // ---- Full screen, from View ▾: rail and inspector step aside, the map keeps >= 40%; Esc returns
  await page.getByTestId('view-menu').click();
  await page.getByTestId('view-menu-chat-layout-full').click();
  await expect(dock).toHaveAttribute('data-layout', 'full');
  await expect(page.locator('[data-tour="editor-rail"]')).toHaveCount(0);
  await expect(inspector).toHaveCount(0);
  const vw = page.viewportSize()!.width;
  await expect.poll(async () => (await page.getByTestId('editor-canvas').boundingBox())!.width).toBeGreaterThanOrEqual(vw * 0.4 - 2);
  expect((await dock.boundingBox())!.x).toBeLessThan(10);
  await focusCanvas(page);
  await page.keyboard.press('Escape');
  await expect(dock).toHaveAttribute('data-layout', 'column');

  // ---- Ctrl+J closes and reopens it in its layout (a keymap binding, shown in View ▾)
  await focusCanvas(page);
  await page.keyboard.press('Control+j');
  await expect(dock).toHaveCount(0);
  await page.keyboard.press('Control+j');
  await expect(dock).toHaveAttribute('data-layout', 'column');
  await page.getByTestId('view-menu').click();
  await expect(page.getByTestId('view-menu-chat-toggle')).toContainText('Ctrl+J');
  await page.getByTestId('view-menu-chat-layout-panel').click();
  await expect(dock).toHaveAttribute('data-layout', 'panel');

  // ---- Activity: a palette run and an automation batch, live, with the newest one undoable
  await dock.getByTestId('chat-tab-activity').click();
  const rows = dock.getByTestId('activity-row');
  await expect(dock.getByTestId('activity-panel')).toBeVisible();
  // the project.create batch that opened this map is already logged on it (the registry follows an
  // editor opened mid-batch), so count from there
  const base = await rows.count();
  expect(base).toBeLessThanOrEqual(1);

  // the bridge batch also hides a layer, so the palette's "Layer: show all" has a step to make
  const hideId = await page.evaluate(() => (window as any).__wwEditor.editor.doc.groups.flatMap((g: any) => g.layers).find((l: any) => l.visible !== false).id as string);
  const added = await automation(page, [
    { name: 'layer.add', args: { kind: 'colourPaint', name: 'E2E chat forest' } },
    { name: 'layer.set', args: { layerId: hideId, visible: false } },
  ]);
  expect(added.ok, JSON.stringify(added)).toBe(true);
  const layerId = added.results[0].result?.layerId ?? added.results[0].result?.id;
  await expect(rows).toHaveCount(base + 1);
  await expect(rows.first()).toHaveAttribute('data-source', 'bridge');
  await expect(rows.first()).toHaveAttribute('data-ok', 'true');
  await expect(rows.first().getByTestId('activity-undo')).toBeVisible();

  // the palette, by name (Ctrl+K) - the dock stays open in the panel's Chat tab meanwhile
  await focusCanvas(page);
  await page.keyboard.press('Control+k');
  const palette = page.getByPlaceholder('Search, jump to, or look up anything…');
  await expect(palette).toBeVisible();
  await palette.fill('Layer: show all');
  await expect(page.getByRole('option').first()).toContainText('Layer: show all');
  await page.keyboard.press('Enter');
  await expect(rows).toHaveCount(base + 2);
  await expect(rows.first()).toHaveAttribute('data-source', 'palette');
  // only the newest step can be undone from here
  await expect(rows.nth(1).getByTestId('activity-undo')).toHaveCount(0);

  // a failed batch shows where it failed and that nothing changed
  const bad = await automation(page, [
    { name: 'layer.add', args: { kind: 'colourPaint', name: 'E2E doomed' } },
    { name: 'layer.set', args: { layerId: 'no-such-layer', visible: false } },
  ]);
  expect(bad.ok).toBe(false);
  await expect(rows).toHaveCount(base + 3);
  await expect(rows.first()).toHaveAttribute('data-ok', 'false');
  await expect(rows.first().getByTestId('activity-failure')).toContainText('failed at 2');

  // the command list as JSON
  await rows.nth(2).getByTestId('activity-expand').click();
  await expect(rows.nth(2).getByTestId('activity-json')).toContainText('"name": "layer.add"');
  await expect(rows.nth(2).getByTestId('activity-json')).toContainText('E2E chat forest');

  // filter by source
  await dock.getByTestId('activity-filter-palette').click();
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toHaveAttribute('data-source', 'palette');
  await dock.getByTestId('activity-filter-all').click();
  await expect(rows).toHaveCount(base + 3);

  // Undo on the newest successful step (the palette's show all), from the row itself
  const cursor = () => page.evaluate(() => window.__wwEditor!.editor.history.snapshot().cursor as number);
  const before = await cursor();
  await rows.nth(1).getByTestId('activity-undo').click();
  await expect.poll(cursor).toBe(before - 1);
  await expect(rows.nth(1).getByTestId('activity-undo')).toHaveCount(0);
  await expect(rows.nth(2).getByTestId('activity-undo')).toBeVisible(); // the layer.add is newest again
  expect(layerId === undefined || typeof layerId === 'string').toBe(true);

  // ---- ✕ closes; the inspector goes back to the tab that was open before (Tool)
  await dock.getByTestId('chat-close').click();
  await expect(dock).toHaveCount(0);
  await expect(page.getByTestId('inspector-tab-chat')).toHaveCount(0);
  await expect(page.getByTestId('inspector-tab-tool')).toHaveAttribute('aria-selected', 'true');
  expect(Math.abs((await inspector.boundingBox())!.width - narrow)).toBeLessThan(2);
});
