import '../perf/perf'; // window.__wwEditor typing
import type { Page } from '@playwright/test';
import { test, expect } from './scratch';
import { API_URL } from '../../env';

/** Plan/11 UI4 (W14): the two cursors that tell you what the next dab will do.
 *  - a CUSTOM BRUSH draws its own shape - the tip's 50 % alpha outline at the true size - rather
 *    than a round ring that lies about it (ED9a 4);
 *  - the SCATTER brush draws the candidate points one dab would place, from the scatter's own
 *    hash, so "density 0.2" is something you can see before you paint (ED4a 8).
 *
 * Both go into the one screen-space Graphics the scene keeps for the cursor, so that is what this
 * reads: a round cursor is two circles, a tip is a long polyline, a scatter cursor is the ring
 * plus dots. And neither may WRITE - the document and the history are untouched after the pointer
 * has crossed the canvas. */

type Batch = { ok: boolean; results: Array<{ name: string; ok: boolean; result?: any; error?: string }>; error?: string };
const run = async (page: Page, commands: Array<{ name: string; args?: unknown }>) => {
  const res = (await page.evaluate((c) => (window as any).worldwatcher.automation.command(c), commands)) as Batch;
  expect(res.ok, JSON.stringify(res).slice(0, 2000)).toBe(true);
  return res.results.map((r) => r.result);
};

/** What the cursor Graphics holds right now. (`private` is a compile-time word; an end-to-end
 * check wants the real object.) */
const cursorShape = (page: Page) =>
  page.evaluate(() => {
    const g = (window.__wwEditor!.scene as unknown as { cursor: { context: { instructions: Array<{ action: string; data?: any }> } } | null }).cursor;
    if (!g) return { total: 0, circles: 0, dots: 0, lines: 0 };
    let circles = 0;
    let dots = 0;
    let lines = 0;
    const walk = (list: Array<{ action: string; data?: any }> | undefined) => {
      for (const p of list ?? []) {
        if (p.action === 'circle') {
          circles++;
          if ((p.data?.[2] ?? 99) <= 2) dots++;
        } else if (p.action === 'lineTo') lines++;
      }
    };
    for (const i of g.context.instructions) walk(i.data?.path?.instructions);
    return { total: g.context.instructions.length, circles, dots, lines };
  });

/** Move the pointer over the map and let the cursor redraw. */
async function hoverCentre(page: Page, dx = 0) {
  const box = (await page.getByTestId('editor-canvas').boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.4 + dx, box.y + box.height * 0.5);
  await page.mouse.move(box.x + box.width * 0.4 + dx + 2, box.y + box.height * 0.5 + 1);
  await page.waitForTimeout(100);
}

test('cursors: a custom tip draws its own shape, the scatter brush draws its density (W14)', async ({ page, scratch }) => {
  test.setTimeout(180_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript(() => {
    localStorage.setItem('worldwatcher-editor-ui', JSON.stringify({ state: { rememberedConsent: 'allowed' }, version: 1 }));
  });
  await page.goto(scratch.worldUrl('/atlas'));
  await page.waitForFunction(() => !!(window as any).worldwatcher?.automation, null, { timeout: 20_000 });
  const [p] = await run(page, [{ name: 'project.create', args: { worldId: scratch.world.id, name: 'E2E Cursors', mode: 'atlas', width: 2048, height: 2048 } }]);
  scratch.track('map-projects', p.projectId);
  await page.waitForFunction(() => !!window.__wwEditor?.ready, null, { timeout: 60_000 });
  await run(page, [{ name: 'landmass.generate', args: { pattern: 'continent', seed: 5 } }, { name: 'camera.fit', args: {} }]);

  // Everything but `raster.tiles` - that list is the SAVED tile manifest, which an autosave fills
  // in on its own schedule. What a cursor must not touch is the rest.
  const docOf = () =>
    page.evaluate(() => {
      const d = window.__wwEditor!.editor.doc as Record<string, unknown> & { raster: Record<string, unknown> };
      return JSON.stringify({ ...d, raster: { ...d.raster, tiles: '(saved separately)' } });
    });
  const docBefore = await docOf();
  const stepsBefore = await page.evaluate(() => window.__wwEditor!.editor.history.snapshot().cursor);

  // ---- the round land brush: a ring, and nothing else
  await run(page, [
    { name: 'tool.set', args: { toolId: 'landBrush' } },
    { name: 'tool.setOptions', args: { size: 200 } },
  ]);
  await hoverCentre(page);
  const ring = await cursorShape(page);
  expect(ring.circles, 'the round cursor is a ring of two circles').toBe(2);
  expect(ring.lines).toBe(0);

  // ---- a custom tip: its own outline, nothing like a circle
  const tipId = await page.evaluate(async (apiUrl) => {
    const c = document.createElement('canvas');
    c.width = 64;
    c.height = 64;
    const g = c.getContext('2d')!;
    g.clearRect(0, 0, 64, 64);
    g.fillStyle = '#000000';
    g.fillRect(24, 2, 16, 60); // a tall bar: two straight edges
    const blob: Blob = await new Promise((r) => c.toBlob((b) => r(b!), 'image/png'));
    const fd = new FormData();
    fd.append('file', blob, 'e2e-tip.png');
    fd.append('name', 'E2E tip');
    fd.append('kind', 'brush');
    fd.append('spacing', '0.25');
    fd.append('scatter', '0');
    fd.append('rotation_jitter', '0');
    const res = await fetch(apiUrl + '/editor-assets/upload', { method: 'POST', body: fd });
    if (!res.ok) throw new Error('upload failed: ' + res.status + ' ' + (await res.text()));
    return (await res.json()).id as string;
  }, API_URL);
  scratch.track('editor-assets', tipId);
  const [added] = await run(page, [{ name: 'brush.add', args: { assetId: tipId, spacing: 0.25, scatter: 0, rotationJitter: 0 } }]);
  await run(page, [{ name: 'brush.use', args: { id: added.brush.id } }]);
  await hoverCentre(page, 6);
  await expect.poll(async () => (await cursorShape(page)).lines, { timeout: 15_000 }).toBeGreaterThan(40);
  expect((await cursorShape(page)).circles, 'a tip cursor is not a ring').toBe(0);
  // Back to round: the ring returns, so the tip never became the only cursor there is.
  await run(page, [{ name: 'brush.use', args: { id: 'round' } }]);
  await hoverCentre(page, 10);
  expect((await cursorShape(page)).circles).toBe(2);

  // ---- the scatter brush: the ring PLUS the dots one dab would drop
  const [found] = await run(page, [{ name: 'asset.search', args: { query: 'tree', limit: 1 } }]);
  const asset = (found.items as Array<{ id: string }>)[0];
  expect(asset, 'the catalogue has a tree').toBeTruthy();
  await run(page, [
    { name: 'asset.pick', args: { ids: [asset.id] } },
    { name: 'tool.set', args: { toolId: 'scatter' } },
    { name: 'tool.setOptions', args: { toolId: 'scatter', size: 400 } },
  ]);
  await page.evaluate(() => window.__wwEditor!.editor.setToolOptions('scatter', { density: 1 }));
  await hoverCentre(page, 14);
  await expect.poll(async () => (await cursorShape(page)).dots, { timeout: 15_000 }).toBeGreaterThan(5);
  const dense = await cursorShape(page);
  // Thinning the density thins the dots - the whole point of the cursor.
  await page.evaluate(() => window.__wwEditor!.editor.setToolOptions('scatter', { density: 0.2 }));
  await hoverCentre(page, 18);
  const sparse = await cursorShape(page);
  expect(sparse.dots, 'dense ' + dense.dots + ' -> sparse ' + sparse.dots).toBeLessThan(dense.dots);
  expect(sparse.circles - sparse.dots, 'the ring is still there').toBe(2);

  // ---- a cursor NEVER writes
  expect(await page.evaluate(() => window.__wwEditor!.editor.history.snapshot().cursor)).toBe(stepsBefore);
  expect(await docOf()).toBe(docBefore);
  expect(errors.filter((e) => !/powerPreference|favicon/i.test(e)), errors.join('\n')).toEqual([]);
});
