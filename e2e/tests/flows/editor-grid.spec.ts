import '../perf/perf'; // window.__wwEditor typing
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { test, expect } from './scratch';
import { openStyleSection } from './editorUi';

/** Phase 6 (d): grids, the measure tool and the trace image (Plan/03 §8). On a battlemap: # hides /
 * shows the grid (one undo step each) -> the grid panel switches square -> flat hex -> pointed hex
 * (each draws differently) -> M measures 5 squares (readout "25 ft · 5 sq") -> "Trace image…"
 * uploads a picture that draws on screen but never in an export chunk -> the export's grid toggle
 * (scene.exportGrid) puts the grid in or leaves it out -> edits, undo -> save, reload: the grid and
 * the trace are equal and the pixels match (<= 2 levels per channel, <= 0.01% of pixels). */

type Batch = { ok: boolean; steps: number; error?: string; results: Array<{ name: string; ok: boolean; result?: any; error?: string }> };
declare global {
  interface Window {
    worldwatcher?: {
      automation?: {
        command(commands: Array<{ name: string; args?: unknown }>, opts?: { label?: string }): Promise<Batch>;
        document(select?: string[] | string): Promise<Record<string, any>>;
      };
    };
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
const run = async (page: Page, commands: Array<{ name: string; args?: unknown }>) => {
  const res = await page.evaluate((c) => window.worldwatcher!.automation!.command(c as never), commands);
  expect(res.ok, res.error ?? JSON.stringify(res.results.find((r) => !r.ok))).toBe(true);
  return res;
};
const query = (page: Page, select: string[]) => page.evaluate((s) => window.worldwatcher!.automation!.document(s), select);
const grid = (page: Page) => page.evaluate(() => window.__wwEditor!.editor.doc.canvas.grid as Record<string, unknown>);
const traces = (page: Page) => page.evaluate(() => JSON.stringify((window.__wwEditor!.editor.doc.overlays as Array<{ kind: string; id: string }>).filter((o) => o.kind === 'trace').sort((a, b) => (a.id < b.id ? -1 : 1))));
const undoSteps = (page: Page) => page.evaluate(() => window.__wwEditor!.editor.history.snapshot().cursor as number);

async function settle(page: Page) {
  await page.evaluate(async () => {
    const { editor, scene } = window.__wwEditor!;
    await editor.idle();
    await scene.look.settled();
    await scene.fieldSettled();
    await scene.texturePaint?.settled();
    await scene.objects?.settled?.();
    await scene.paths?.settled?.();
    await scene.regions?.settled?.();
    await scene.shapes?.settled?.();
    await scene.labels?.settled?.();
    await scene.grid.settled();
    await scene.trace.settled();
  });
}

/** The whole map at 1:1 through the export path (renderRegion), box-downsampled 4:1, once two
 * consecutive renders agree. */
async function settledCanvas(page: Page): Promise<{ hash: string; png: Buffer }> {
  await settle(page);
  let prev = '';
  for (let i = 0; i < 40; i++) {
    const b64 = await page.evaluate(async () => {
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const { editor, scene } = window.__wwEditor!;
      const { width, height } = editor.doc.canvas;
      const w = Math.round(width / 4);
      const h = Math.round(height / 4);
      const full = scene.renderRegion(0, 0, width, height) as Uint8Array;
      const out = new Uint8ClampedArray(w * h * 4);
      for (let y = 0; y < h; y++)
        for (let x = 0; x < w; x++)
          for (let c = 0; c < 4; c++) {
            let s = 0;
            for (let dy = 0; dy < 4; dy++) for (let dx = 0; dx < 4; dx++) s += full[((y * 4 + dy) * width + x * 4 + dx) * 4 + c];
            out[(y * w + x) * 4 + c] = s / 16;
          }
      const cv = new OffscreenCanvas(w, h);
      cv.getContext('2d')!.putImageData(new ImageData(out, w, h), 0, 0);
      const bytes = new Uint8Array(await (await cv.convertToBlob({ type: 'image/png' })).arrayBuffer());
      let s = '';
      for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      return btoa(s);
    });
    const png = Buffer.from(b64, 'base64');
    const hash = createHash('sha256').update(png).digest('hex');
    if (hash === prev) return { hash, png };
    prev = hash;
    await page.waitForTimeout(150);
  }
  throw new Error('the render never settled');
}

async function diffImages(page: Page, a: Buffer, b: Buffer) {
  return page.evaluate(
    async ([x, y]) => {
      const decode = async (b64: string) => {
        const bmp = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
        const c = new OffscreenCanvas(bmp.width, bmp.height);
        const g = c.getContext('2d')!;
        g.drawImage(bmp, 0, 0);
        return g.getImageData(0, 0, bmp.width, bmp.height).data;
      };
      const [p, q] = await Promise.all([decode(x), decode(y)]);
      if (p.length !== q.length) return { sizeMismatch: true, max: 255, differing: p.length, total: p.length / 4 };
      let max = 0;
      let differing = 0;
      for (let i = 0; i < p.length; i += 4) {
        const d = Math.max(Math.abs(p[i] - q[i]), Math.abs(p[i + 1] - q[i + 1]), Math.abs(p[i + 2] - q[i + 2]));
        if (d) differing++;
        if (d > max) max = d;
      }
      return { sizeMismatch: false, max, differing, total: p.length / 4 };
    },
    [a.toString('base64'), b.toString('base64')] as const,
  );
}

async function expectSameImage(page: Page, name: string, a: Buffer, b: Buffer) {
  const r = await diffImages(page, a, b);
  if (r.max > 2 || r.differing > r.total * 1e-4) {
    writeFileSync(test.info().outputPath(`${name}-a.png`), a);
    writeFileSync(test.info().outputPath(`${name}-b.png`), b);
  }
  expect(r.sizeMismatch, `${name}: same size`).toBe(false);
  expect(r.max, `${name}: largest channel difference`).toBeLessThanOrEqual(2);
  expect(r.differing, `${name}: pixels that differ at all (of ${r.total})`).toBeLessThanOrEqual(r.total * 1e-4);
}

async function expectDifferent(page: Page, name: string, a: Buffer, b: Buffer, minPixels: number) {
  const r = await diffImages(page, a, b);
  expect(r.differing, `${name}: pixels that differ`).toBeGreaterThan(minPixels);
}

/** A screen point (page px) for an image point, through the live camera. */
async function screenOf(page: Page, x: number, y: number): Promise<{ x: number; y: number }> {
  const box = (await page.getByTestId('editor-canvas').boundingBox())!;
  const p = await page.evaluate(([x, y]) => window.__wwEditor!.editor.camera.worldToScreen({ x, y }) as { x: number; y: number }, [x, y] as const);
  return { x: box.x + p.x, y: box.y + p.y };
}

/** A noisy 300 x 200 PNG made in the page (unique per run, so the upload is a fresh asset). */
const tracePng = (page: Page) =>
  page.evaluate(async () => {
    const c = new OffscreenCanvas(300, 200);
    const g = c.getContext('2d')!;
    g.fillStyle = '#d02090';
    g.fillRect(0, 0, 300, 200);
    g.fillStyle = '#20d0d0';
    for (let i = 0; i < 60; i++) g.fillRect(Math.random() * 300, Math.random() * 200, 12, 12);
    const bytes = new Uint8Array(await (await c.convertToBlob({ type: 'image/png' })).arrayBuffer());
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(s);
  });

test('phase 6 grid / measure / trace: # toggles, square -> hexes, measure 5 squares, trace never exported, export grid toggle, undo -> reload', async ({ page, scratch }) => {
  test.setTimeout(240_000);
  await seedConsent(page);
  await page.goto(scratch.worldUrl('/atlas'));
  await bridge(page);

  const created = await run(page, [{ name: 'project.create', args: { worldId: scratch.world.id, name: 'E2E Grid', mode: 'battlemap', squaresX: 10, squaresY: 10, pxPerSquare: 140 } }]);
  scratch.track('map-projects', created.results[0].result.projectId as string);
  await run(page, [{ name: 'camera.fit', args: {} }]);
  // A floor so the grid has something to sit on (and the hexes have something to differ from).
  await run(page, [{ name: 'shape.add', args: { kind: 'rect', box: { cx: 700, cy: 700, rx: 600, ry: 600 }, fill: { material: '', colour: '#8a7f6e' } } }]);
  expect(await grid(page)).toMatchObject({ kind: 'square', visible: true, pxPerSquare: 140 });
  const square = await settledCanvas(page);

  // # hides and shows the grid, one undo step each.
  const steps0 = await undoSteps(page);
  await page.getByTestId('editor-canvas').hover();
  await page.keyboard.press('#');
  await expect.poll(async () => (await grid(page)).visible).toBe(false);
  expect(await undoSteps(page)).toBe(steps0 + 1);
  const hidden = await settledCanvas(page);
  await expectDifferent(page, 'grid hidden', square.png, hidden.png, 2000);
  await page.keyboard.press('#');
  await expect.poll(async () => (await grid(page)).visible).toBe(true);
  expect(await undoSteps(page)).toBe(steps0 + 2);
  await expect(page.getByTestId('status-live')).toContainText(/square [A-J]\d+/);

  // Style › Grid (Plan/11 UI2, was the grid panel): square -> flat hex -> pointed hex.
  await openStyleSection(page, 'grid');
  const pick = async (t: 'square' | 'flat' | 'pointed') => {
    await page.getByTestId('style-panel').getByRole('combobox').click();
    await page.getByTestId(`grid-type-${t}`).click();
  };
  await pick('flat');
  await expect.poll(async () => (await grid(page)).kind).toBe('hex');
  expect((await grid(page)).hexOrientation).toBe('flat');
  const flat = await settledCanvas(page);
  await pick('pointed');
  await expect.poll(async () => (await grid(page)).hexOrientation).toBe('pointed');
  const pointed = await settledCanvas(page);
  await expectDifferent(page, 'square vs flat hex', square.png, flat.png, 2000);
  await expectDifferent(page, 'flat vs pointed hex', flat.png, pointed.png, 2000);
  writeFileSync(test.info().outputPath('pointed-hex.png'), pointed.png); // for review
  await page.getByTestId('editor-canvas').hover();
  await expect(page.getByTestId('status-live')).toContainText(/hex [A-Z]+\d+/);
  await pick('square');
  await expect.poll(async () => (await grid(page)).kind).toBe('square');
  await expectSameImage(page, 'back to square', square.png, (await settledCanvas(page)).png);

  // Measure (M): two clicks 5 squares apart (snapped to the cell centres), Enter finishes.
  await page.getByTestId('editor-canvas').hover();
  await page.keyboard.press('m');
  await expect.poll(() => page.evaluate(() => window.__wwEditor!.editor.activeToolId)).toBe('measure');
  const docBefore = await page.evaluate(() => JSON.stringify(window.__wwEditor!.editor.doc));
  const a = await screenOf(page, 72, 68);
  const b = await screenOf(page, 70 + 140 * 5 - 2, 71);
  await page.mouse.click(a.x, a.y);
  await page.mouse.move(b.x, b.y, { steps: 4 });
  await page.mouse.click(b.x, b.y);
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('measure-readout')).toHaveText('25 ft · 5 sq');
  await expect(page.getByTestId('measure-total')).toHaveText('25 ft · 5 sq');
  // View-only: the document didn't change, the export never shows it.
  expect(await page.evaluate(() => JSON.stringify(window.__wwEditor!.editor.doc))).toEqual(docBefore);
  await expectSameImage(page, 'measure not exported', square.png, (await settledCanvas(page)).png);
  expect(await run(page, [{ name: 'measure.distance', args: { points: [{ x: 70, y: 70 }, { x: 770, y: 70 }] } }]).then((r) => r.results[0].result.text)).toBe('25 ft · 5 sq');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('measure-readout')).toBeHidden();

  // Trace image from the Map menu: uploads, draws on screen, never in an export chunk.
  const chooser = page.waitForEvent('filechooser');
  await page.getByTestId('map-menu').click();
  await page.getByTestId('map-menu-trace').click();
  await (await chooser).setFiles({ name: 'trace-ref.png', mimeType: 'image/png', buffer: Buffer.from(await tracePng(page), 'base64') });
  await expect.poll(async () => JSON.parse(await traces(page)).length, { timeout: 20_000 }).toBe(1);
  const trace = JSON.parse(await traces(page))[0];
  scratch.track('assets', trace.assetId);
  expect(trace).toMatchObject({ kind: 'trace', opacity: 0.5 });
  expect(trace.scale).toBeCloseTo(Math.min(1400 / 300, 1400 / 200), 6);
  await expect(page.getByTestId('trace-options')).toBeVisible();
  await settle(page);
  const shown = await page.evaluate(() => {
    const t = window.__wwEditor!.scene.trace;
    return { count: t.under.children.length, visible: t.under.children.every((c: { visible: boolean }) => c.visible), w: t.under.children[0]?.width };
  });
  expect(shown.count).toBe(1);
  expect(shown.visible).toBe(true);
  expect(shown.w).toBeCloseTo(1400, 0);
  await expectSameImage(page, 'trace never exported', square.png, (await settledCanvas(page)).png);

  // ---- Plan/11 UI4 (W13): the trace tool shows 8 scale handles and a rotate knob, and the
  // floating bar under the picture carries opacity / blend / lock / above / remove.
  await expect(page.getByTestId('trace-mini-bar')).toBeVisible();
  const corner = await screenOf(page, trace.cx + (trace.scale * 300) / 2, trace.cy + (trace.scale * 200) / 2);
  await page.mouse.move(corner.x, corner.y);
  await page.mouse.down();
  await page.mouse.move(corner.x + 60, corner.y + 40, { steps: 5 });
  await page.mouse.up();
  await expect.poll(async () => JSON.parse(await traces(page))[0].scale, { timeout: 10_000 }).toBeGreaterThan(trace.scale * 1.05);
  // One undo step, named for what it did; the aspect never changes (a trace has ONE scale).
  const scaled = JSON.parse(await traces(page))[0];
  expect(await page.evaluate(() => { const h = window.__wwEditor!.editor.history.snapshot(); return h.labels[h.cursor - 1]; })).toBe('Scale trace image');
  await run(page, [{ name: 'history.undo' }]);
  await expect.poll(async () => JSON.parse(await traces(page))[0].scale).toBeCloseTo(trace.scale, 6);
  void scaled;
  // A locked trace shows no handles, so you can draw over it.
  await page.getByTestId('trace-bar-lock').click();
  await expect.poll(async () => JSON.parse(await traces(page))[0].locked).toBe(true);
  await page.mouse.move(corner.x, corner.y);
  await page.mouse.down();
  await page.mouse.move(corner.x + 60, corner.y + 40, { steps: 3 });
  await page.mouse.up();
  expect(JSON.parse(await traces(page))[0].scale).toBeCloseTo(trace.scale, 6);
  await page.getByTestId('trace-bar-lock').click();
  await expect.poll(async () => JSON.parse(await traces(page))[0].locked).toBeFalsy();

  // The export's grid toggle (scene.exportGrid): off = no grid in the chunk, on = the grid.
  await page.evaluate(() => (window.__wwEditor!.scene.exportGrid = false));
  const noGrid = await settledCanvas(page);
  await expectSameImage(page, 'export without grid', hidden.png, noGrid.png);
  await run(page, [{ name: 'grid.set', args: { exported: false } }]);
  await page.evaluate(() => (window.__wwEditor!.scene.exportGrid = true));
  await expectSameImage(page, 'export with grid overrides the map setting', square.png, (await settledCanvas(page)).png);
  await page.evaluate(() => (window.__wwEditor!.scene.exportGrid = null));
  await expectSameImage(page, 'map setting: not exported', hidden.png, (await settledCanvas(page)).png);
  await run(page, [{ name: 'history.undo' }]);
  expect((await grid(page)).exported).toBe(true);

  // Edits, then undo them all -> the same grid, trace and image.
  const gridSig = JSON.stringify(await grid(page));
  const traceSig = await traces(page);
  const full = await settledCanvas(page);
  await run(page, [{ name: 'grid.set', args: { kind: 'hex', hexOrientation: 'pointed', pxPerSquare: 100, colour: '#aa2211', lineWidth: 4, offsetX: 20, aboveObjects: true } }]);
  await run(page, [{ name: 'trace.update', args: { id: trace.id, opacity: 1, rotation: 30, blend: 'multiply', above: true } }]);
  expect(await traces(page)).not.toEqual(traceSig);
  await run(page, [{ name: 'history.undo' }, { name: 'history.undo' }]);
  expect(JSON.stringify(await grid(page))).toEqual(gridSig);
  expect(await traces(page)).toEqual(traceSig);
  await expectSameImage(page, 'undo', full.png, (await settledCanvas(page)).png);

  // Save and reload.
  const saved = await run(page, [{ name: 'project.save' }]);
  expect(saved.results[0].result).toMatchObject({ saved: true });
  await page.reload();
  await bridge(page);
  await expect.poll(async () => (await query(page, ['editorOpen'])).editorOpen, { timeout: 30_000 }).toBe(true);
  await page.evaluate(() => window.__wwEditor!.editor.idle());
  expect(JSON.stringify(await grid(page))).toEqual(gridSig);
  expect(await traces(page)).toEqual(traceSig);
  await run(page, [{ name: 'camera.fit', args: {} }]);
  await expectSameImage(page, 'reload', full.png, (await settledCanvas(page)).png);
  // The trace comes back on screen after the reload.
  await settle(page);
  expect(await page.evaluate(() => window.__wwEditor!.scene.trace.under.children.filter((c: { visible: boolean }) => c.visible).length)).toBe(1);
});
