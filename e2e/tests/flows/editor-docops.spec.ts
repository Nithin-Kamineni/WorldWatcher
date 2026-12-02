import '../perf/perf'; // window.__wwEditor typing
import type { Page } from '@playwright/test';
import { test, expect, type Scratch } from './scratch';

/** Phase 9 "docops": snapshots, canvas resize / crop, templates, the minimap.
 *
 * 1. snapshot -> edit -> restore gives back the same document (land bytes, labels), and the server
 *    kept an automatic "Before restoring …" snapshot (shown with an "auto" badge).
 * 2. Canvas size with an anchor: keep content shifts the land / a stamp / a label by the anchor
 *    offset (one undo step; undo/redo exact); scale content stretches them; a crop drops what is
 *    outside; the server's width / height follow; an automatic snapshot is kept first.
 * 3. Templates: New map > Continent > the Continent preset (the old built-in) from the Atlas page, then
 *    Save as template + template.start from it gives the same land.
 * 4. The minimap: dragging its rectangle pans the camera; clicking jumps; minimap.set hides it.
 *
 * Writes go to a scratch world (templates are global rows: tracked and deleted). */

type Batch = { ok: boolean; error?: string; results: Array<{ ok: boolean; result?: any; error?: string }> };
type AutomationWindow = { worldwatcher?: { automation?: { command(commands: Array<{ name: string; args?: unknown }>): Promise<Batch> } } };

test.use({ channel: 'chromium', launchOptions: { args: ['--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu'] } });

async function seedConsent(page: Page) {
  await page.addInitScript(() => {
    if (!localStorage.getItem('worldwatcher-editor-ui'))
      localStorage.setItem('worldwatcher-editor-ui', JSON.stringify({ state: { rememberedConsent: 'allowed', editorTourSeen: true }, version: 2 }));
  });
}

async function cmd(page: Page, commands: Array<{ name: string; args?: unknown }>): Promise<Batch> {
  return page.evaluate((c) => (window as unknown as AutomationWindow).worldwatcher!.automation!.command(c as never), commands);
}

async function run(page: Page, name: string, args?: unknown): Promise<any> {
  const res = await cmd(page, [{ name, args }]);
  expect(res.ok, res.error ?? JSON.stringify(res.results.find((r) => !r.ok))).toBe(true);
  return res.results[0].result;
}

async function openAtlas(page: Page, scratch: Scratch, name: string, width = 2048, height = 1024): Promise<string> {
  await seedConsent(page);
  await page.goto(scratch.worldUrl('/atlas'));
  await page.waitForFunction(() => !!(window as unknown as AutomationWindow).worldwatcher?.automation, null, { timeout: 15_000 });
  const created = await run(page, 'project.create', { worldId: scratch.world.id, name, mode: 'atlas', width, height });
  scratch.track('map-projects', created.projectId);
  await page.waitForFunction(() => !!window.__wwEditor?.ready, null, { timeout: 30_000 });
  return created.projectId as string;
}

/** A canvas resize / snapshot restore remounts the scene: wait until one is drawing again. */
const ready = (page: Page) => page.waitForFunction(() => !!window.__wwEditor?.ready, null, { timeout: 30_000 });
const landSum = async (page: Page) => (await ready(page), page.evaluate(() => window.__wwEditor!.editor.raster.get('land')!.checksum()));
const doc = async (page: Page) => (await ready(page), page.evaluate(() => JSON.parse(JSON.stringify(window.__wwEditor!.editor.doc)) as Record<string, any>));

test.describe('editor docops', () => {
  test.setTimeout(180_000);

  test('snapshot -> edit -> restore gives the same document, with an automatic "Before restoring" entry', async ({ page, scratch }) => {
    const id = await openAtlas(page, scratch, 'Docops snapshots');
    await run(page, 'landmass.generate', { pattern: 'island', seed: 11 });
    await run(page, 'label.add', { text: 'Old harbour', x: 600, y: 400 });
    const snap = await run(page, 'snapshot.create', { name: 'Before the flood' });
    expect(snap).toMatchObject({ name: 'Before the flood', auto: false });
    const sumA = await landSum(page);
    const docA = await doc(page);

    // Edit: different land, another label; saved.
    await run(page, 'landmass.generate', { pattern: 'archipelago', seed: 99 });
    await run(page, 'label.add', { text: 'New town', x: 1200, y: 500 });
    await run(page, 'project.save');
    expect(await landSum(page)).not.toBe(sumA);

    // Restore through the UI: Snapshots > restore > confirm.
    await page.getByTestId('history-button').click();
    const row = page.getByTestId('snapshot-row').filter({ hasText: 'Before the flood' });
    await row.hover();
    await row.getByTestId('snapshot-restore').click();
    await page.getByTestId('snapshot-restore-confirm').click();
    // The editor reopens on the restored document.
    await expect.poll(async () => page.evaluate(() => (window.__wwEditor?.ready ? window.__wwEditor.editor.doc.labels.length : -1)), { timeout: 30_000 }).toBe(1);
    expect(await landSum(page)).toBe(sumA);
    const docB = await doc(page);
    expect(docB.labels).toEqual(docA.labels);
    expect(docB.canvas).toEqual(docA.canvas);
    expect(docB.groups).toEqual(docA.groups);
    await expect(page.getByTestId('save-status')).toHaveAttribute('data-status', 'saved');

    // The server kept what was replaced as an automatic snapshot.
    const list = (await run(page, 'snapshot.list')) as Array<{ name: string; auto: boolean }>;
    expect(list.some((s) => s.auto && s.name.startsWith('Before restoring'))).toBe(true);
    await page.getByTestId('history-button').click();
    const autoRow = page.getByTestId('snapshot-row').filter({ hasText: 'Before restoring' });
    await expect(autoRow).toBeVisible();
    await expect(autoRow.getByText('auto', { exact: true })).toBeVisible();
    await page.keyboard.press('Escape');

    // Restoring the automatic one brings the edit back.
    const autoId = (list.find((s) => s.auto) as unknown as { id: string }).id;
    await run(page, 'snapshot.restore', { id: autoId });
    await expect.poll(async () => page.evaluate(() => window.__wwEditor?.editor.doc.labels.length ?? -1), { timeout: 30_000 }).toBe(2);
    const server = await scratch.api<{ revision: number }>('GET', `/map-projects/${id}`);
    expect(server.revision).toBeGreaterThan(0);
  });

  test('canvas resize: keep content by anchor, scale content, crop - one undo step each', async ({ page, scratch }) => {
    const id = await openAtlas(page, scratch, 'Docops resize');
    await run(page, 'landmass.generate', { pattern: 'island', seed: 5 });
    await run(page, 'label.add', { text: 'Anchor me', x: 100, y: 60 });
    await page.evaluate(async () => {
      const ed = window.__wwEditor!.editor;
      const layer = await ed.addLayer('stamps', 'Things');
      await ed.editObjects(layer, 'Place', { put: [{ id: 'o1', asset: 'none', x: 300, y: 200 }], remove: [] });
    });
    const before = await doc(page);
    const stampLayer = Object.keys(before.objects).find((k) => before.objects[k].length)!;
    const land0 = await landSum(page);
    const steps0 = await page.evaluate(() => window.__wwEditor!.editor.history.snapshot().labels.length);

    // Through the UI: Map > Canvas size, 4096 wide, anchored east (content moves right by 2048).
    await page.getByTestId('map-menu').click();
    await page.getByTestId('map-menu-canvas-size').click();
    await page.getByTestId('canvas-width').fill('4096');
    await page.getByTestId('canvas-anchor-e').click();
    await page.getByTestId('canvas-size-apply').click();
    await expect(page.getByTestId('canvas-size-dialog')).toBeHidden({ timeout: 30_000 });
    await expect.poll(() => page.evaluate(() => window.__wwEditor?.ready && window.__wwEditor.scene.builtForCanvas.width)).toBe(4096);
    let d = await doc(page);
    expect(d.canvas).toMatchObject({ width: 4096, height: 1024 });
    expect(d.labels[0]).toMatchObject({ x: 2148, y: 60 });
    expect(d.objects[stampLayer][0]).toMatchObject({ x: 2348, y: 200 });
    expect(await page.evaluate(() => window.__wwEditor!.editor.history.snapshot().labels.length)).toBe(steps0 + 1);
    // Land moved: what was at (x, y) is now at (x + 2048, y).
    const probe = await page.evaluate(() => {
      const land = window.__wwEditor!.editor.raster.get('land')!;
      let hit: { x: number; y: number } | null = null;
      for (let y = 0; y < 1024 && !hit; y += 16) for (let x = 2048; x < 4096; x += 16) if (land.sample(x, y) > 200) { hit = { x, y }; break; }
      return { hit, left: land.sample(1024, 512) };
    });
    expect(probe.hit).not.toBeNull();
    expect(probe.left).toBe(0);
    // Saved: the server's columns follow; an automatic snapshot was kept first.
    await expect(page.getByTestId('save-status')).toHaveAttribute('data-status', 'saved', { timeout: 15_000 });
    const row = await scratch.api<{ width: number; height: number }>('GET', `/map-projects/${id}`);
    expect(row).toMatchObject({ width: 4096, height: 1024 });
    const snaps = (await run(page, 'snapshot.list')) as Array<{ name: string; auto: boolean }>;
    expect(snaps.some((s) => s.auto && s.name.startsWith('Before canvas size'))).toBe(true);

    // Undo is exact; redo comes back.
    await run(page, 'history.undo');
    await expect.poll(() => page.evaluate(() => window.__wwEditor?.ready && window.__wwEditor.scene.builtForCanvas.width)).toBe(2048);
    expect(await landSum(page)).toBe(land0);
    expect((await doc(page)).labels[0]).toMatchObject({ x: 100 });
    await run(page, 'history.redo');
    expect((await doc(page)).canvas.width).toBe(4096);

    // Scale content: 4096x1024 -> 8192x2048 doubles positions and sizes.
    const size0 = (await doc(page)).labels[0].size as number;
    const r = await run(page, 'canvas.resize', { width: 8192, height: 2048, scaleContent: true });
    expect(r).toMatchObject({ width: 8192, height: 2048 });
    d = await doc(page);
    expect(d.labels[0]).toMatchObject({ x: 4296, y: 120 });
    expect(d.labels[0].size).toBeCloseTo(size0 * 2, 3);
    expect(d.objects[stampLayer][0]).toMatchObject({ x: 4696, y: 400, scale: 2 });

    // Crop to the right half: the label (x 4296) stays, shifted; a stamp outside goes.
    const c = await run(page, 'canvas.crop', { x: 4096, y: 0, width: 4096, height: 2048 });
    expect(c).toMatchObject({ width: 4096, height: 2048 });
    d = await doc(page);
    expect(d.labels[0]).toMatchObject({ x: 200, y: 120 });
    expect(d.objects[stampLayer][0]).toMatchObject({ x: 600 });
    await expect.poll(() => page.evaluate(() => window.__wwEditor?.ready && window.__wwEditor.scene.builtForCanvas.width)).toBe(4096);
  });

  test('templates: Continent from New map, then save as template and start from it', async ({ page, scratch }) => {
    await seedConsent(page);
    await page.goto(scratch.worldUrl('/atlas'));
    await page.getByTestId('atlas-new-map').first().click();
    // Plan 12 S1: the built-in Continent is a preset of the Continent kind now (random seed).
    await page.getByTestId('new-map-kind-continent').click();
    await page.getByTestId('new-map-preset-continent').click();
    await page.getByTestId('new-map-group-size').click();
    await page.getByTestId('new-map-px-8192').click();
    await page.getByTestId('new-map-name').fill('From the continent');
    await page.getByTestId('new-map-create').click();
    await page.waitForFunction(() => !!window.__wwEditor?.ready, null, { timeout: 60_000 });
    const projectId = await page.evaluate(() => window.__wwEditor!.editor.projectId);
    scratch.track('map-projects', projectId);
    // The recipe runs once the map is open: land, elevation, a compass (Adventure is the default
    // theme, so no theme step); one undo step.
    await expect.poll(() => page.evaluate(() => window.__wwEditor!.editor.history.snapshot().labels), { timeout: 60_000 }).toEqual(['New map: Continent']);
    const d = await doc(page);
    expect(d.themeId).toBe('adventure');
    expect(d.canvas).toMatchObject({ width: 8192, height: 4096 });
    expect(d.overlays.some((o: { kind: string }) => o.kind === 'compass')).toBe(true);
    const land = await landSum(page);
    expect(await page.evaluate(() => window.__wwEditor!.editor.raster.get('land')!.tileCount)).toBeGreaterThan(0);

    // Save it as a template, then start a new map from that template (copied server-side).
    const t = await run(page, 'project.saveAsTemplate', { name: `E2E template ${Date.now()}`, description: 'docops flow' });
    scratch.track('map-templates', t.id);
    const listed = (await run(page, 'template.list', { mode: 'atlas' })) as Array<{ id: string; builtin: boolean }>;
    expect(listed.filter((x) => x.builtin).map((x) => x.id)).toEqual(['continent', 'archipelago']);
    expect(listed.some((x) => x.id === t.id)).toBe(true);
    const started = await run(page, 'template.start', { templateId: t.id, name: 'From my template' });
    scratch.track('map-projects', started.projectId);
    await expect.poll(() => page.evaluate(() => (window.__wwEditor?.ready ? window.__wwEditor.editor.projectId : null)), { timeout: 60_000 }).toBe(started.projectId);
    expect(await landSum(page)).toBe(land);
    expect((await doc(page)).themeId).toBe('adventure');

    // A built-in battlemap through automation: the tavern has walls, doors and lights.
    const tav = await run(page, 'template.start', { builtin: 'tavern', name: 'The Prancing Pony', campaignId: scratch.campaign.id });
    scratch.track('map-projects', tav.projectId);
    const td = await doc(page);
    expect(td.mode).toBe('battlemap');
    expect(td.walls.length).toBeGreaterThan(0);
    expect(td.doors.length).toBe(2);
    expect(td.lights.length).toBe(4);

    // Duplicate (the copy lands in the project store / lists).
    const dup = await run(page, 'project.duplicate', {});
    scratch.track('map-projects', dup.projectId);
    expect(dup.name).toBe('The Prancing Pony (copy)');
  });

  test('minimap: drag pans the camera, click jumps, minimap.set hides it; title rename', async ({ page, scratch }) => {
    await openAtlas(page, scratch, 'Docops minimap', 4096, 2048);
    await run(page, 'landmass.generate', { pattern: 'continent', seed: 3 });
    const mini = page.getByTestId('editor-minimap');
    await expect(mini).toBeVisible();
    // It rendered at least once (on idle, after the edit).
    await expect.poll(() => page.getByTestId('editor-minimap-canvas').getAttribute('data-renders'), { timeout: 15_000 }).not.toBeNull();
    // Zoom in so the viewport rectangle is smaller than the minimap.
    await run(page, 'camera.set', { zoom: 0.5, centerX: 1024, centerY: 512 }).catch(async () => {
      await page.evaluate(() => {
        const { editor, scene } = window.__wwEditor!;
        const v = scene.viewSize;
        editor.camera.set(v.width / 2 - 1024 * 0.5, v.height / 2 - 512 * 0.5, 0.5);
      });
    });
    const rect = page.getByTestId('editor-minimap-view');
    await expect(rect).toBeVisible();
    const cam0 = await page.evaluate(() => ({ x: window.__wwEditor!.editor.camera.x, y: window.__wwEditor!.editor.camera.y }));
    const rb = (await rect.boundingBox())!;
    const cx = rb.x + rb.width / 2;
    const cy = rb.y + rb.height / 2;
    await page.mouse.move(cx, cy);
    await page.mouse.down();
    await page.mouse.move(cx + 20, cy + 10, { steps: 5 });
    await page.mouse.up();
    const cam1 = await page.evaluate(() => ({ x: window.__wwEditor!.editor.camera.x, y: window.__wwEditor!.editor.camera.y, zoom: window.__wwEditor!.editor.camera.zoom }));
    expect(cam1.x).toBeLessThan(cam0.x - 10); // dragged right on the minimap = view moves right = camera offset decreases
    expect(cam1.y).toBeLessThan(cam0.y - 4);
    expect(cam1.zoom).toBeCloseTo(0.5);
    // Click near the bottom-right corner (outside the view rectangle): the view jumps there
    // (its centre clamped to the canvas).
    const mb = (await page.getByTestId('editor-minimap-canvas').boundingBox())!;
    await page.mouse.click(mb.x + mb.width - 3, mb.y + mb.height - 3);
    const centre = await page.evaluate(() => {
      const { editor, scene } = window.__wwEditor!;
      const v = scene.viewSize;
      return editor.camera.screenToWorld({ x: v.width / 2, y: v.height / 2 });
    });
    expect(centre.x).toBeGreaterThan(4096 - 300);
    expect(centre.y).toBeGreaterThan(2048 - 300);

    await run(page, 'minimap.set', { visible: false });
    await expect(mini).toBeHidden();
    await page.getByTestId('view-menu').click();
    await page.getByTestId('view-menu-minimap').click();
    await expect(mini).toBeVisible();

    // Title rename (ED1a): the store, the server and the URL follow.
    await page.getByTestId('editor-title-button').click();
    await page.getByTestId('editor-title-input').fill('Renamed by docops');
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('editor-title')).toHaveText('Renamed by docops');
    await expect.poll(() => page.url()).toContain('renamed-by-docops');
    const id = await page.evaluate(() => window.__wwEditor!.editor.projectId);
    const row = await scratch.api<{ name: string }>('GET', `/map-projects/${id}`);
    expect(row.name).toBe('Renamed by docops');
    // Still editable and saving after the rename (the revision was adopted).
    await run(page, 'label.add', { text: 'After rename', x: 500, y: 500 });
    await run(page, 'project.save');
    await expect(page.getByTestId('save-status')).toHaveAttribute('data-status', 'saved');
  });
});
