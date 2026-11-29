import '../perf/perf'; // window.__wwEditor typing
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { test, expect } from './scratch';

/** Phase 5 path tool (P) and edit points (Shift+P), with the mouse: a road clicked point by point
 * (Enter finishes), a stream dragged freehand, Esc cancelling a draft; then edit points - insert
 * on the curve, delete it, drag a point, split at it (X) and join again (J), reverse from the
 * right-click menu - undo / redo, save and reload: the document is equal and the rendered map
 * matches (no channel off by more than 2, <= 0.01% of pixels off at all). Scratch world.
 * Helpers are the river flow's (each spec file stands alone). */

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
const historyLabels = async (page: Page) => (await query(page, ['history'])).history.labels as string[];
const paths = (page: Page) => page.evaluate(() => JSON.parse(JSON.stringify(window.__wwEditor!.editor.doc.paths)) as Array<{ id: string; points: number[]; style: string; closed?: boolean }>);
const sortById = <T extends { id: string }>(a: T[]) => [...a].sort((x, y) => (x.id < y.id ? -1 : 1));

async function settledCanvas(page: Page): Promise<{ hash: string; png: Buffer }> {
  const ready = await page.evaluate(async () => {
    const { editor, scene } = window.__wwEditor!;
    await editor.idle();
    await scene.look.settled();
    await scene.fieldSettled();
    await scene.texturePaint?.settled?.();
    await scene.objects?.settled?.();
    await scene.paths?.settled?.();
    return scene.look.texturesReady as boolean;
  });
  expect(ready, 'theme textures loaded').toBe(true);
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

/** Screen (page) coordinates of a world point on the editor canvas. */
async function toPage(page: Page, x: number, y: number): Promise<{ x: number; y: number }> {
  return page.evaluate(
    ([wx, wy]) => {
      const s = window.__wwEditor!.editor.camera.worldToScreen({ x: wx, y: wy });
      const r = (document.querySelector('[data-testid="editor-canvas"]') as HTMLCanvasElement).getBoundingClientRect();
      return { x: r.left + s.x, y: r.top + s.y };
    },
    [x, y] as const,
  );
}

const clickAt = async (page: Page, x: number, y: number, opts: { button?: 'left' | 'right' } = {}) => {
  const p = await toPage(page, x, y);
  await page.mouse.click(p.x, p.y, opts);
};

async function pickStyle(page: Page, style: string) {
  await page.getByTestId('path-options').getByRole('combobox').click();
  await page.getByTestId(`path-style-${style}`).click();
  // The menu's backdrop swallows clicks until its exit transition ends.
  await expect(page.getByRole('listbox')).toBeHidden();
  await expect(page.locator('.MuiBackdrop-root')).toHaveCount(0);
  await expect(page.getByTestId('path-options').getByRole('combobox')).toContainText(style === 'road' ? 'Dirt road' : 'Stream');
}

test('paths: draw with the mouse, edit points, split + join, undo, reload - document and pixels match', async ({ page, scratch }) => {
  test.setTimeout(180_000);
  await seedConsent(page);
  await page.goto(scratch.worldUrl('/atlas'));
  await bridge(page);

  const created = await run(page, [{ name: 'project.create', args: { worldId: scratch.world.id, name: 'E2E Paths', width: 4096, height: 2048 } }]);
  scratch.track('map-projects', created.results[0].result.projectId as string);
  await page.waitForFunction(() => !!window.__wwEditor?.ready, null, { timeout: 30_000 });
  await run(page, [{ name: 'landmass.generate', args: { pattern: 'pangaea', seed: 4242, waterLevel: 0.3 } }]);
  await run(page, [{ name: 'camera.fit', args: {} }]);
  const empty = await settledCanvas(page);

  // --- P: a road, clicked point by point; Enter finishes. -------------------------------------
  await page.keyboard.press('p');
  await expect(page.getByTestId('tool-path')).toHaveAttribute('aria-pressed', 'true');
  await pickStyle(page, 'road');
  // Wide enough to see at 1:4 (the atlas default is 3 px).
  await page.evaluate(() => window.__wwEditor!.editor.setToolOptions('path', { widthA: 28 }));

  // Esc cancels a draft and records nothing.
  const before = (await historyLabels(page)).length;
  await clickAt(page, 300, 300);
  await clickAt(page, 700, 300);
  await expect(page.getByTestId('path-draft-status')).toContainText('2 points');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('path-draft-status')).toContainText('Click to start');
  expect(await paths(page)).toHaveLength(0);

  for (const [x, y] of [
    [600, 600],
    [1200, 600],
    [1800, 600],
  ])
    await clickAt(page, x, y);
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await paths(page)).length).toBe(1);
  const road = (await paths(page))[0];
  // Rounded: in the desktop shell a click lands a few 1e-5 px off (its device-pixel scale).
  expect({ style: road.style, points: road.points.map(Math.round) }).toEqual({ style: 'road', points: [600, 600, 1200, 600, 1800, 600] });
  await expect.poll(() => historyLabels(page)).toEqual(expect.arrayContaining(['Draw path']));
  expect((await historyLabels(page)).length).toBeGreaterThan(before);
  await page.keyboard.press('Escape'); // deselect, so the next options are the next path's

  // --- A stream, dragged freehand: finishes on release, simplified to a few points. ----------
  await pickStyle(page, 'stream');
  const a = await toPage(page, 800, 1300);
  const b = await toPage(page, 1600, 1500);
  const c = await toPage(page, 2600, 1200);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps: 25 });
  await page.mouse.move(c.x, c.y, { steps: 25 });
  await page.mouse.up();
  await expect.poll(async () => (await paths(page)).length).toBe(2);
  const stream = (await paths(page)).find((p) => p.style === 'stream')!;
  expect(stream.points.length / 2).toBeGreaterThanOrEqual(2);
  expect(stream.points.length / 2).toBeLessThanOrEqual(12);
  const drawn = await settledCanvas(page);
  expect((await diffImages(page, empty.png, drawn.png)).differing, 'pixels the paths changed').toBeGreaterThan(300);

  // --- Shift+P: edit points. -------------------------------------------------------------------
  await page.keyboard.press('Shift+P');
  await expect(page.getByTestId('tool-pathEdit')).toHaveAttribute('aria-pressed', 'true');
  await clickAt(page, 1500, 600); // select the road
  await expect(page.getByTestId('path-actions')).toBeVisible();
  await clickAt(page, 900, 600); // on its curve: insert a point
  await expect.poll(async () => (await paths(page)).find((p) => p.id === road.id)!.points.length).toBe(8);
  expect((await historyLabels(page)).at(-1)).toBe('Insert point');
  await page.keyboard.press('Delete'); // the new point is selected
  await expect.poll(async () => (await paths(page)).find((p) => p.id === road.id)!.points).toEqual(road.points);
  expect((await historyLabels(page)).at(-1)).toBe('Delete point');

  // Drag the middle point down.
  const m0 = await toPage(page, 1200, 600);
  const m1 = await toPage(page, 1200, 800);
  await page.mouse.move(m0.x, m0.y);
  await page.mouse.down();
  await page.mouse.move(m1.x, m1.y, { steps: 10 });
  await page.mouse.up();
  await expect.poll(async () => (await historyLabels(page)).at(-1)).toBe('Move point');
  const bent = (await paths(page)).find((p) => p.id === road.id)!.points;
  expect(Math.abs(bent[2] - 1200)).toBeLessThan(8);
  expect(Math.abs(bent[3] - 800)).toBeLessThan(8);

  // Split at it (X), then join again (J): the ends weld back into one 3-point road.
  await clickAt(page, bent[2], bent[3]);
  await page.keyboard.press('x');
  await expect.poll(async () => (await paths(page)).length).toBe(3);
  expect((await historyLabels(page)).at(-1)).toBe('Split path');
  await page.keyboard.press('j');
  await expect.poll(async () => (await paths(page)).length).toBe(2);
  expect((await historyLabels(page)).at(-1)).toBe('Join paths');
  expect((await paths(page)).find((p) => p.id === road.id)!.points).toEqual(bent);

  // Right-click on the road: reverse it from the menu.
  await clickAt(page, 600, 600, { button: 'right' }); // its first point
  await expect(page.getByTestId('pathmenu-delete-point')).toBeEnabled();
  await page.getByTestId('pathmenu-reverse').click();
  await expect.poll(async () => (await paths(page)).find((p) => p.id === road.id)!.points.slice(0, 2)).toEqual(bent.slice(-2));
  expect((await historyLabels(page)).at(-1)).toBe('Reverse path');

  // Undo / redo the reverse.
  await page.keyboard.press('Control+z');
  await expect.poll(async () => (await paths(page)).find((p) => p.id === road.id)!.points).toEqual(bent);
  await page.keyboard.press('Control+y');
  await expect.poll(async () => (await paths(page)).find((p) => p.id === road.id)!.points.slice(0, 2)).toEqual(bent.slice(-2));

  // --- Save, reload: the document is equal and the pixels match. ------------------------------
  const doc = sortById(await paths(page));
  await page.keyboard.press('Escape');
  const final = await settledCanvas(page);
  const saved = await run(page, [{ name: 'project.save' }]);
  expect(saved.results[0].result).toMatchObject({ saved: true });
  await page.reload();
  await bridge(page);
  await expect.poll(async () => (await query(page, ['editorOpen'])).editorOpen, { timeout: 30_000 }).toBe(true);
  await page.waitForFunction(() => !!window.__wwEditor?.ready, null, { timeout: 30_000 });
  expect(sortById(await paths(page))).toEqual(doc);
  await run(page, [{ name: 'camera.fit', args: {} }]);
  await expectSameImage(page, 'reload', final.png, (await settledCanvas(page)).png);
});
