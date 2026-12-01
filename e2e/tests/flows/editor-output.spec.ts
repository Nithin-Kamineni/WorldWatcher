import '../perf/perf'; // window.__wwEditor typing
import type { Page } from '@playwright/test';
import { test, expect, type Scratch } from './scratch';
import { openNewBattlemap, run, seedConsent, settleAll } from './editorBattle';
import { openInspectorTab } from './editorUi';

/** Map editor Phase 9 "output": export options (region + layer subset, pixel-checked), the 16K
 * guard, print tiles (PDF page count), the theme manager (save -> partial apply -> export /
 * import), save-as-stamp -> place. Writes go to a scratch world; global rows this makes (saved
 * themes, custom stamps) are deleted at the end of each test. */

test.use({ channel: 'chromium', launchOptions: { args: ['--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu'] } });

type AutomationWindow = { worldwatcher?: { automation?: unknown } };

async function openNewAtlas(page: Page, scratch: Scratch, name: string, width = 2048, height = 1024): Promise<string> {
  await seedConsent(page);
  await page.goto(scratch.worldUrl('/atlas'));
  await page.waitForFunction(() => !!(window as unknown as AutomationWindow).worldwatcher?.automation, null, { timeout: 15_000 });
  const created = await run(page, 'project.create', { worldId: scratch.world.id, name, width, height });
  scratch.track('map-projects', created.projectId as string);
  await page.waitForFunction(() => !!window.__wwEditor?.ready && window.__wwEditor.scene.framesRendered > 3, null, { timeout: 30_000 });
  return created.projectId as string;
}

function blob(cx: number, cy: number, r: number, n = 40) {
  return Array.from({ length: n + 1 }, (_, i) => {
    const a = (i / n) * Math.PI * 2;
    return { x: cx + Math.cos(a) * r, y: cy + Math.sin(a) * r };
  });
}

/** Decode an exported image in the page; returns its size and the RGBA at a few points. */
async function samplePng(page: Page, url: string, points: Array<[number, number]>) {
  return page.evaluate(
    async ([u, pts]) => {
      const bmp = await createImageBitmap(await (await fetch(u)).blob());
      const c = new OffscreenCanvas(bmp.width, bmp.height);
      const ctx = c.getContext('2d')!;
      ctx.drawImage(bmp, 0, 0);
      return { width: bmp.width, height: bmp.height, px: pts.map(([x, y]) => Array.from(ctx.getImageData(x, y, 1, 1).data)) };
    },
    [url, points] as const,
  );
}

test('export: a region with a layer left out, pixel-checked against the same region with it', async ({ page, scratch }) => {
  test.setTimeout(150_000);
  await openNewAtlas(page, scratch, 'E2E Output Region');
  // Land over the whole middle, then a red colour layer painted only around (1000, 500).
  await run(page, 'stroke', { layerId: 'land', points: blob(1024, 512, 420), size: 700, hardness: 0.9 });
  const red = await run(page, 'layer.add', { kind: 'colourPaint', name: 'Red', params: { colour: '#ff0000' } });
  await run(page, 'stroke', { layerId: red.layerId, points: blob(1000, 500, 40), size: 160, hardness: 1 });
  await settleAll(page);
  const layers = (await page.evaluate(() => window.__wwEditor!.editor.doc.groups.flatMap((g: { layers: Array<{ id: string }> }) => g.layers.map((l) => l.id)))) as string[];
  const region = { x: 900, y: 400, width: 200, height: 200 };

  const without = await run(page, 'project.export', { region, layers: layers.filter((id) => id !== red.layerId), format: 'png' });
  const withRed = await run(page, 'project.export', { region, format: 'png' });
  expect([without.width, without.height]).toEqual([200, 200]);
  expect(without.region).toEqual(region);
  const a = await samplePng(page, without.url as string, [[100, 100]]);
  const b = await samplePng(page, withRed.url as string, [[100, 100]]);
  expect([a.width, a.height]).toEqual([200, 200]);
  const [ar, ag] = a.px[0];
  const [br, bg] = b.px[0];
  // The centre of the region is the red blob's centre: red only when the layer is included.
  expect(br - bg).toBeGreaterThan(80);
  expect(ar - ag).toBeLessThan(br - bg - 60);

  // A file export never replaces the project's own render.
  const project = await scratch.api('GET', `/map-projects/${await page.evaluate(() => window.__wwEditor!.editor.projectId)}`);
  expect(project.rendered_asset_id ?? null).toBeNull();

  // The dialog: region numbers + layer tree drive the size readout.
  await page.getByTestId('export-options').click();
  await page.getByTestId('export-options-open').click();
  await expect(page.getByTestId('export-dialog')).toBeVisible();
  await page.getByTestId('export-area-region').click();
  await page.getByTestId('export-region-width').fill('300');
  await page.getByTestId('export-region-height').fill('150');
  await page.getByTestId('export-region-height').blur();
  await expect(page.getByTestId('export-output-size')).toHaveText('300 × 150 px');
  await page.getByTestId('export-format-jpeg').click();
  await page.getByTestId('export-start').click();
  await expect(page.getByTestId('export-done')).toBeVisible({ timeout: 60_000 });
  const id = await page.getByTestId('export-done').getAttribute('data-asset-id');
  const asset = await scratch.api('GET', `/assets/${id}`);
  expect(asset.mime_type).toBe('image/jpeg');
  expect([asset.width, asset.height]).toEqual([300, 150]);
});

test('export: the 16K switch shows its estimate and is refused below 3 GB free', async ({ page, scratch }) => {
  test.setTimeout(120_000);
  await openNewAtlas(page, scratch, 'E2E Output 16K', 8192, 4096);
  await page.getByTestId('export-options').click();
  await page.getByTestId('export-options-open').click();
  await page.getByTestId('export-16k').click();
  await expect(page.getByTestId('export-output-size')).toHaveText('16,384 × 8,192 px');
  await expect(page.getByTestId('export-16k-estimate')).toContainText(/Needs about .* of disk/);

  // A nearly full disk: the backend's estimate says no, and the button stays off.
  await page.route('**/jobs/export/estimate**', (route) =>
    route.fulfill({ json: { width: 16384, height: 8192, needed_bytes: 900_000_000, free_bytes: 1_000_000_000, min_free_bytes: 3 * 1024 ** 3, seconds: 80, ok: false, reason: 'Only 0.9 GB free on the assets drive; a 16K export needs at least 3 GB.' } }),
  );
  await page.getByTestId('export-format-jpeg').click(); // re-asks the estimate
  await expect(page.getByTestId('export-16k-estimate')).toContainText('needs at least 3 GB');
  await expect(page.getByTestId('export-start')).toBeDisabled();
  await page.unroute('**/jobs/export/estimate**');

  // And a 16K WebP is refused before anything renders (WebP stops at 16,383 px).
  await expect(
    page.evaluate(() =>
      (window as unknown as { worldwatcher: { automation: { command(c: unknown): Promise<unknown> } } }).worldwatcher.automation.command([
        { name: 'project.export', args: { experimental16k: true, size: '16k', format: 'webp' } },
      ]),
    ),
  ).rejects.toThrow(/WebP is limited/);
});

test('print tiles: a battlemap at 1 inch per square becomes one PDF with an overview + 3 pages', async ({ page, scratch }) => {
  test.setTimeout(150_000);
  await openNewBattlemap(page, scratch, 'E2E Output Print', 20, 10);
  await page.getByTestId('export-options').click();
  await page.getByTestId('print-tiles-open').click();
  await expect(page.getByTestId('print-options')).toBeVisible();
  await page.getByTestId('print-paper-a4').click();
  // 20 x 10 inches on A4: 3 portrait columns, 1 row; plus the overview.
  await expect(page.getByTestId('print-plan')).toHaveAttribute('data-pages', '4');
  await page.getByTestId('print-start').click();
  await expect(page.getByTestId('print-done')).toBeVisible({ timeout: 90_000 });
  await expect(page.getByTestId('print-done')).toHaveAttribute('data-pages', '4');
  const href = await page.getByTestId('print-done').getByRole('link').getAttribute('href');
  const pdf = await page.evaluate(async (u) => new TextDecoder('latin1').decode(await (await fetch(u!)).arrayBuffer()), href);
  expect(pdf.startsWith('%PDF')).toBe(true);
  expect((pdf.match(/\/Type \/Page\b/g) ?? []).length).toBe(4);

  // The command reports the same.
  const viaCommand = await run(page, 'print.tiles', { paper: 'a4', overview: false });
  expect(viaCommand.pages).toBe(3);
  expect(viaCommand.labels).toEqual(['A1', 'B1', 'C1']);
});

test('themes: save -> apply only some parts -> export / import round trip', async ({ page, scratch }) => {
  test.setTimeout(120_000);
  await openNewAtlas(page, scratch, 'E2E Output Themes');
  const name = `E2E Murky ${Date.now()}`;
  const made: string[] = [];
  try {
    await run(page, 'theme.apply', { builtinId: 'worn' });
    await run(page, 'look.set', { vignette: 0.33 });
    made.push((await run(page, 'theme.save', { name })).id as string);
    await run(page, 'theme.apply', { builtinId: 'adventure' });
    const undoBefore = await page.evaluate(() => window.__wwEditor!.editor.history.snapshot().labels.length);

    // The dialog: pick the saved theme, only Water + Grade. (Plan/11 UI2: it opens from the
    // inspector's Style tab, which is not the tab a new map lands on.)
    await openInspectorTab(page, 'style');
    await page.getByTestId('theme-manager-open').click();
    await page.getByTestId(`theme-card-saved-${name}`).click();
    await page.getByRole('checkbox', { name: 'Everything' }).click(); // none
    await page.getByTestId('theme-group-water').click();
    await page.getByTestId('theme-group-grade').click();
    await page.getByTestId('theme-apply').click();
    await expect(page.getByTestId('theme-message')).toContainText('Applied');
    await expect
      .poll(() => page.evaluate(() => ({ id: window.__wwEditor!.editor.doc.themeId, o: window.__wwEditor!.editor.doc.themeOverrides })))
      .toMatchObject({ id: 'adventure', o: { waterTexture: 'Worn', vignette: 0.33 } });
    const after = await page.evaluate(() => window.__wwEditor!.editor.doc.themeOverrides as Record<string, unknown>);
    expect(after.groundTexture).toBeUndefined(); // Ground was not ticked
    expect(await page.evaluate(() => window.__wwEditor!.editor.history.snapshot().labels.length)).toBe(undoBefore + 1);
    await page.getByRole('button', { name: 'Close' }).click();

    // Export the file and import it back (and a Wonderdraft theme).
    const exported = await run(page, 'theme.export', { name });
    expect(exported.fileName).toBe(`${name}.wwtheme.json`);
    const imported = await run(page, 'theme.import', { data: exported.text });
    made.push(imported.id as string);
    expect(imported.warnings).toEqual([]);
    expect(imported.name).toBe(name);
    const wd = await run(page, 'theme.import', { data: { water_texture: 'Feudal', ground_texture: 'Paper', coastline_style: 3, coastline_color: '0.0095,0.1055,0.0897,0.63', path_color: '0.3,0.2,0.1,1' }, name: `${name} WD` });
    made.push(wd.id as string);
    expect(wd.source).toBe('wonderdraft');
    const saved = await run(page, 'theme.saved');
    expect((saved.saved as Array<{ name: string }>).filter((t) => t.name.startsWith(name)).length).toBe(3);
  } finally {
    for (const id of made) await scratch.api('DELETE', `/editor-themes/${id}`).catch(() => undefined);
  }
});

test('save as stamp: a selection becomes a custom stamp that places', async ({ page, scratch }) => {
  test.setTimeout(150_000);
  await openNewAtlas(page, scratch, 'E2E Output Stamp');
  await run(page, 'stroke', { layerId: 'land', points: blob(1024, 512, 400), size: 700, hardness: 0.9 });
  const found = await run(page, 'asset.search', { categories: ['trees'], limit: 2 });
  const asset = found.items[0].id as string;
  const a = await run(page, 'stamp.place', { asset, x: 1000, y: 500 });
  await run(page, 'stamp.place', { asset, x: 1060, y: 520, scale: 0.8 });
  await run(page, 'select.set', { layerId: a.layerId, all: true });
  await settleAll(page);
  let stampId: string | null = null;
  try {
    // Through the right-click menu's dialog.
    await run(page, 'tool.set', { toolId: 'select' });
    const res = await run(page, 'stamp.fromSelection', { name: 'E2E Grove', category: 'e2e-trees' });
    stampId = res.assetId as string;
    expect(res.category).toBe('e2e-trees');
    expect(res.width).toBeGreaterThan(20);
    const row = (await scratch.api<Array<Record<string, any>>>('POST', '/editor-assets/batch', { ids: [stampId] }))[0];
    expect(row.anchor_y).toBe(1);
    expect(row.source).toBe('custom');
    const placed = await run(page, 'stamp.place', { asset: stampId, x: 600, y: 600 });
    expect(placed.count).toBe(3);
    await settleAll(page);
    // It draws: the stamp's art is loaded in the catalogue and the renderer has it.
    expect(await page.evaluate((id) => !!window.__wwEditor!.editor.assets.get(id), stampId)).toBe(true);
  } finally {
    if (stampId) await scratch.api('DELETE', `/editor-assets/${stampId}`).catch(() => undefined);
  }
});
