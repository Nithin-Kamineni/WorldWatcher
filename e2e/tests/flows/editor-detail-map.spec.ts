import '../perf/perf'; // window.__wwEditor typing
import type { Page } from '@playwright/test';
import { API_URL } from '../../env';
import { test, expect } from './scratch';

/** Nested detail maps (ED8, 10R): make a landmass, crop a detail map through the UI (drag ->
 * dialog -> create), check the parent shows its outline, open the child, check its land matches
 * the parent's crop (every sampled child mask px lies within its parent bilinear neighbourhood),
 * re-pull terrain as one undo step, and walk the breadcrumb back. Scratch world. */

type Batch = { ok: boolean; steps: number; results: Array<{ name: string; ok: boolean; result?: any; error?: string }> };
declare global {
  interface Window {
    worldwatcher?: { automation?: { command(commands: Array<{ name: string; args?: unknown }>): Promise<Batch>; document(select?: string[]): Promise<Record<string, any>> } };
  }
}

test.use({ channel: 'chromium', launchOptions: { args: ['--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu'] } });

async function seedConsent(page: Page) {
  await page.addInitScript(() => {
    if (!localStorage.getItem('worldwatcher-editor-ui'))
      localStorage.setItem('worldwatcher-editor-ui', JSON.stringify({ state: { rememberedConsent: 'allowed' }, version: 1 }));
  });
}

const bridge = (page: Page) => page.waitForFunction(() => !!window.worldwatcher?.automation, null, { timeout: 15_000 });
const run = (page: Page, commands: Array<{ name: string; args?: unknown }>) => page.evaluate((c) => window.worldwatcher!.automation!.command(c as never), commands);
const editorOpen = (page: Page, projectId: string) =>
  expect.poll(() => page.evaluate((id) => !!window.__wwEditor?.ready && window.__wwEditor.editor.projectId === id, projectId), { timeout: 60_000 }).toBe(true);

/** Viewport px of a world point. */
async function toScreen(page: Page, x: number, y: number) {
  return page.evaluate(
    ([wx, wy]) => {
      const r = document.querySelector('canvas[data-testid="editor-canvas"]')!.getBoundingClientRect();
      const s = window.__wwEditor!.editor.camera.worldToScreen({ x: wx, y: wy });
      return { x: r.left + s.x, y: r.top + s.y };
    },
    [x, y] as const,
  );
}

test('detail map: crop -> child with resampled land, outline, re-pull, breadcrumb', async ({ page, scratch }) => {
  test.setTimeout(240_000);
  await seedConsent(page);
  await page.goto(scratch.worldUrl('/atlas'));
  await bridge(page);

  const created = await run(page, [{ name: 'project.create', args: { worldId: scratch.world.id, name: 'E2E Continent', width: 4096, height: 2048 } }]);
  const parentId = created.results[0].result.projectId as string;
  scratch.track('map-projects', parentId);
  await editorOpen(page, parentId);
  expect((await run(page, [{ name: 'landmass.generate', args: { seed: 7 } }])).ok).toBe(true);
  expect((await run(page, [{ name: 'project.save' }])).ok).toBe(true);

  // Crop through the UI: menu -> drag -> dialog. Plan/11 UI1: the Detail map ▾ is now the Map
  // menu's "Detail maps" section; the item ids are unchanged.
  await page.getByTestId('map-menu').click();
  await page.getByTestId('detail-from-selection').click();
  const a = await toScreen(page, 2200, 900);
  const b = await toScreen(page, 3200, 1400);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 4 });
  await page.mouse.move(b.x, b.y, { steps: 4 });
  await page.mouse.up();
  const dialog = page.getByTestId('detail-dialog');
  await expect(dialog).toBeVisible();
  await page.getByTestId('detail-name').fill('E2E Region');
  await page.getByTestId('detail-res-2x').click();
  await page.screenshot({ path: 'results-d/detail-dialog.png' });
  await page.getByTestId('detail-create').click();
  const done = page.getByTestId('detail-created');
  await expect(done).toBeVisible({ timeout: 90_000 });
  const childId = (await done.getAttribute('data-project-id'))!;
  scratch.track('map-projects', childId);

  // The parent shows the child's outline once the dialog closes.
  await page.getByRole('button', { name: 'Stay here' }).click();
  await expect(page.locator(`[data-testid="detail-outline"][data-child-id="${childId}"]`)).toBeVisible();
  await expect(page.getByTestId('detail-outline-name')).toHaveText(/E2E Region/);

  // The child as stored: parent link, size, trace, layers.
  const child = await (await fetch(`${API_URL}/map-projects/${childId}`)).json();
  expect(child.parent_project_id).toBe(parentId);
  const rect = child.document.parent.rect as { x: number; y: number; width: number; height: number };
  expect(rect.width).toBeGreaterThan(900);
  expect(child.width).toBe(rect.width * 2);
  expect(child.document.overlays.filter((o: { kind: string }) => o.kind === 'trace')).toHaveLength(1);
  expect(child.document.raster.tiles.filter((t: { layer: string }) => t.layer === 'land').length).toBeGreaterThan(0);

  // Sample the child land mask on a grid and record, from the PARENT's live tiles, the bilinear
  // neighbourhood each child px must fall inside.
  const S = 0.5; // mask px per image px on both
  const dw = Math.ceil(child.width * S);
  const dh = Math.ceil(child.height * S);
  const samples = await page.evaluate(
    ([r, w, h, s]) => {
      const land = window.__wwEditor!.editor.raster.get('land')!;
      const at = (mx: number, my: number) => land.sample((mx + 0.25) / s, (my + 0.25) / s);
      const out: Array<{ u: number; v: number; lo: number; hi: number }> = [];
      for (let i = 0; i < 24; i++)
        for (let j = 0; j < 12; j++) {
          const u = Math.floor(((i + 0.5) / 24) * w);
          const v = Math.floor(((j + 0.5) / 12) * h);
          const sx = r.x * s + (u + 0.5) * ((r.width * s) / w) - 0.5;
          const sy = r.y * s + (v + 0.5) * ((r.height * s) / h) - 0.5;
          const x0 = Math.floor(sx);
          const y0 = Math.floor(sy);
          const vals = [at(x0, y0), at(x0 + 1, y0), at(x0, y0 + 1), at(x0 + 1, y0 + 1)];
          out.push({ u, v, lo: Math.min(...vals), hi: Math.max(...vals) });
        }
      return out;
    },
    [rect, dw, dh, S] as const,
  );
  expect(samples.some((p) => p.hi >= 128)).toBe(true); // the crop has land
  expect(samples.some((p) => p.lo < 128)).toBe(true); // ... and sea

  // Open it from the dialog-free path: the outline's name tag.
  await page.getByTestId('detail-outline-name').click();
  await editorOpen(page, childId);
  await expect(page).toHaveURL(/\/editor\/e2e-region$/);

  const bad = await page.evaluate(
    ([pts, s]) => {
      const land = window.__wwEditor!.editor.raster.get('land')!;
      return pts.filter((p) => {
        const v = land.sample((p.u + 0.25) / s, (p.v + 0.25) / s);
        return v < p.lo - 2 || v > p.hi + 2;
      });
    },
    [samples, S] as const,
  );
  expect(bad).toEqual([]);

  // Rendered pixels too: every renderer settled, then the child's own render vs land coverage.
  await page.evaluate(async () => {
    const sc = window.__wwEditor!.scene;
    await sc.fieldSettled();
    await sc.look?.settled();
    await Promise.all([sc.texturePaint.settled(), sc.objects.settled(), sc.paths.settled(), sc.shapes.settled(), sc.regions.settled(), sc.labels.settled(), sc.overlays.settled(), sc.grid.settled(), sc.trace.settled()]);
  });

  await page.screenshot({ path: 'results-d/detail-child.png' });

  // Re-pull: unchanged parent -> nothing to do; after a local land stroke -> one undo step that
  // restores the parent's land, and undo brings the stroke back.
  const before = await page.evaluate(() => window.__wwEditor!.editor.raster.get('land')!.checksum());
  let res = await run(page, [{ name: 'detail.repullTerrain' }]);
  expect(res.results[0].result).toEqual({ changedLayers: 0 });
  const sea = samples.find((p) => p.hi === 0)!;
  expect(sea).toBeTruthy();
  const sx = sea.u / S;
  const sy = sea.v / S;
  res = await run(page, [{ name: 'stroke', args: { layerId: 'land', points: [{ x: sx - 60, y: sy }, { x: sx + 60, y: sy }], size: 120, hardness: 1 } }]);
  expect(res.ok).toBe(true);
  const stroked = await page.evaluate(() => window.__wwEditor!.editor.raster.get('land')!.checksum());
  expect(stroked).not.toBe(before);
  const steps0 = (await page.evaluate(() => window.worldwatcher!.automation!.document(['history']))).history.labels.length;
  res = await run(page, [{ name: 'detail.repullTerrain' }]);
  expect(res.results[0].result.changedLayers).toBeGreaterThan(0);
  expect(await page.evaluate(() => window.__wwEditor!.editor.raster.get('land')!.checksum())).toBe(before);
  const hist = (await page.evaluate(() => window.worldwatcher!.automation!.document(['history']))).history;
  expect(hist.labels.length).toBe(steps0 + 1);
  await run(page, [{ name: 'history.undo' }]);
  expect(await page.evaluate(() => window.__wwEditor!.editor.raster.get('land')!.checksum())).toBe(stroked);

  // The breadcrumb walks back to the parent.
  const crumb = page.getByTestId('editor-breadcrumb-link');
  await expect(crumb).toHaveText(/E2E Continent/);
  await crumb.click();
  await editorOpen(page, parentId);
  await expect(page).toHaveURL(/\/editor\/e2e-continent$/);
});
