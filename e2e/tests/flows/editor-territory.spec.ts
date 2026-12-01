import '../perf/perf'; // window.__wwEditor typing
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { test, expect } from './scratch';

/** Phase 5 territory flow (Plan/07 ED5, the territory tool's checkpoint): generate land, draw two
 * overlapping territories with coast snapping through the automation bridge, check that the
 * snapped points lie ON the coast (the distance field ~0 there) and that the higher territory
 * hides the lower one's fill and border inside itself (one border on the frontier), then edit,
 * undo, save and reload: the document is equal and the pixels match (no channel off by more than
 * 2, <= 0.01% of pixels off at all). Writes go to a scratch world. Helpers are the objects flow's
 * (each spec file stands alone). */

type Batch = { ok: boolean; steps: number; error?: string; results: Array<{ name: string; ok: boolean; result?: any; error?: string }> };
declare global {
  interface Window {
    worldwatcher?: {
      automation?: {
        command(commands: Array<{ name: string; args?: unknown }>, opts?: { label?: string }): Promise<Batch>;
        document(select?: string[] | string): Promise<Record<string, any>>;
      };
    };
    __terr?: Record<string, Uint8Array>;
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
const one = async (page: Page, name: string, args: unknown = {}) => (await run(page, [{ name, args }])).results[0].result;

/** Wait for everything the render depends on. */
const settle = (page: Page) =>
  page.evaluate(async () => {
    const { editor, scene } = window.__wwEditor!;
    await editor.idle();
    await scene.look.settled();
    await scene.fieldSettled();
    await scene.texturePaint?.settled?.();
    await scene.objects.settled();
    await scene.regions.settled();
    return scene.look.texturesReady as boolean;
  });

/** The whole map rendered at 1:1, box-downsampled 4:1, once two consecutive renders agree. */
async function settledCanvas(page: Page): Promise<{ hash: string; png: Buffer }> {
  expect(await settle(page), 'theme textures loaded').toBe(true);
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

/** Keep a full-resolution render in the page (window.__terr[key]) for pixel-exact region checks. */
const keepRender = async (page: Page, key: string) => {
  await settle(page);
  await page.evaluate(async (k) => {
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const { editor, scene } = window.__wwEditor!;
    window.__terr ??= {};
    window.__terr[k] = (scene.renderRegion(0, 0, editor.doc.canvas.width, editor.doc.canvas.height) as Uint8Array).slice();
  }, key);
};

/** The territories, by id, each with its keys sorted (a reload normalises key order). */
const regionsJson = (page: Page) =>
  page.evaluate(() =>
    JSON.stringify(
      [...(window.__wwEditor!.editor.doc.regions as Array<Record<string, unknown> & { id: string }>)]
        .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
        .map((r) => Object.fromEntries(Object.keys(r).sort().map((k) => [k, r[k]]))),
    ),
  );

test('territories: coast-snapped, the higher hides the lower inside itself, undo, reload - doc and pixels match', async ({ page, scratch }) => {
  test.setTimeout(240_000);
  await seedConsent(page);
  await page.goto(scratch.worldUrl('/atlas'));
  await bridge(page);

  const created = await run(page, [{ name: 'project.create', args: { worldId: scratch.world.id, name: 'E2E Territories', width: 4096, height: 2048 } }]);
  scratch.track('map-projects', created.results[0].result.projectId as string);
  await page.waitForFunction(() => !!window.__wwEditor?.ready, null, { timeout: 30_000 });
  await run(page, [{ name: 'landmass.generate', args: { pattern: 'island', seed: 4242, waterLevel: 0.5 } }]);
  await run(page, [{ name: 'camera.fit', args: {} }]);
  await settle(page);

  // Coast crossings from the live field: along the middle row (from the left and the right) and
  // up the middle column, walking out from the (land) centre; 16 px out to sea, for the snap to
  // pull back in.
  const geo = await page.evaluate(async () => {
    const { scene, editor } = window.__wwEditor!;
    const f = (await scene.fieldReadback()) as Float32Array;
    const w = scene.fieldWidth as number;
    const s = 4;
    const W = editor.doc.canvas.width;
    const H = editor.doc.canvas.height;
    const row = Math.floor(H / 2 / s);
    const col = Math.floor(W / 2 / s);
    // Walk out from the centre until the sea.
    let il = col;
    while (il > 0 && f[row * w + il] < 0) il--;
    let ir = col;
    while (ir < Math.floor(W / s) - 1 && f[row * w + ir] < 0) ir++;
    let jt = row;
    while (jt > 0 && f[jt * w + col] < 0) jt--;
    const centreLand = f[row * w + col] < 0;
    return { A: { x: (il + 0.5) * s - 16, y: (row + 0.5) * s }, B: { x: (ir + 0.5) * s + 16, y: (row + 0.5) * s }, C: { x: (col + 0.5) * s, y: (jt + 0.5) * s - 16 }, P: { x: W / 2, y: H / 2 }, centreLand, fieldMode: scene.fieldMode };
  });
  console.log(`coast crossings ${JSON.stringify(geo)}`);
  expect(geo.centreLand, 'the island covers the map centre').toBe(true);
  expect(geo.A.x > 64 && geo.B.x < 4096 - 64 && geo.C.y > 64, 'the coast is inside the canvas on all three sides').toBe(true);
  const { A, B, C, P } = geo;
  const P2 = { x: P.x - 300, y: P.y + 100 };

  await keepRender(page, 'none');
  // Territory 1 (red, sort 0): A -> coast -> C -> P. Territory 2 (blue, sort 1): C -> coast -> B -> P2.
  const t0 = performance.now();
  const t1 = await one(page, 'territory.add', { points: [A, C, P], coastSnap: true, snapRadius: 64, colour: '#c0392b', borderWidth: 10, borderStyle: 'solid', innerOpacity: 0.35, smoothing: 0, name: 'Westmarch' });
  const snapMs = performance.now() - t0;
  const t2 = await one(page, 'territory.add', { points: [C, B, P2], coastSnap: true, snapRadius: 64, colour: '#1f4fa8', borderWidth: 10, borderStyle: 'dash', innerOpacity: 0.35, smoothing: 0, sort: 1, name: 'Eastreach' });
  console.log(`territory.add with coast snap: ${snapMs.toFixed(0)} ms round trip (first, incl. field readback); ${t1.pointCount} + ${t2.pointCount} points; areas ${t1.area.text} / ${t2.area.text}`);
  expect(t1.snapped).toBe(2);
  expect(t2.snapped).toBe(2);
  expect(t1.pointCount, 'the A -> C edge follows the coast').toBeGreaterThan(10);
  expect(t2.pointCount, 'the C -> B edge follows the coast').toBeGreaterThan(10);
  expect(t1.area.px).toBeGreaterThan(0);
  expect(t1.area.text).toMatch(/² · .* px²$/);

  // Every point but the inland corner lies on the coast: the field is ~0 there (bilinear sample).
  const onCoast = await page.evaluate(async () => {
    const { scene, editor } = window.__wwEditor!;
    const f = (await scene.fieldReadback()) as Float32Array;
    const w = scene.fieldWidth as number;
    const h = scene.fieldHeight as number;
    const at = (x: number, y: number) => {
      const fx = x / 4 - 0.5, fy = y / 4 - 0.5;
      const i = Math.max(0, Math.min(w - 2, Math.floor(fx))), j = Math.max(0, Math.min(h - 2, Math.floor(fy)));
      const u = fx - i, v = fy - j;
      const g = (a: number, b: number) => f[b * w + a];
      return (g(i, j) * (1 - u) + g(i + 1, j) * u) * (1 - v) + (g(i, j + 1) * (1 - u) + g(i + 1, j + 1) * u) * v;
    };
    let worst = 0;
    let n = 0;
    for (const r of editor.doc.regions as Array<{ points: number[] }>) {
      for (let k = 0; k < r.points.length - 2; k += 2) {
        worst = Math.max(worst, Math.abs(at(r.points[k], r.points[k + 1])));
        n++;
      }
    }
    return { worst, n };
  });
  console.log(`coast-snapped points: ${onCoast.n}, worst |field| ${onCoast.worst.toFixed(2)} px`);
  expect(onCoast.worst).toBeLessThan(2.5);

  // The overlap rule. Westmarch's C -> P edge runs through Eastreach (P lies inside it), so its
  // border must be hidden there: inside Eastreach (away from its own border) the render equals the
  // render of Eastreach alone. Outside, Westmarch still shows.
  await keepRender(page, 'both');
  await run(page, [{ name: 'territory.remove', args: { ids: [t1.id] } }]);
  await keepRender(page, 'east');
  await run(page, [{ name: 'history.undo' }]);
  const overlap = await page.evaluate(
    ([t1id, t2id]) => {
      const { editor } = window.__wwEditor!;
      const regs = editor.doc.regions as Array<{ id: string; points: number[] }>;
      const west = regs.find((r) => r.id === t1id)!.points;
      const east = regs.find((r) => r.id === t2id)!.points;
      const W = editor.doc.canvas.width;
      const H = editor.doc.canvas.height;
      const inside = (p: number[], x: number, y: number) => {
        let c = false;
        for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) if (p[i + 1] > y !== p[j + 1] > y && x < ((p[j] - p[i]) * (y - p[i + 1])) / (p[j + 1] - p[i + 1]) + p[i]) c = !c;
        return c;
      };
      const edgeDist = (p: number[], x: number, y: number) => {
        let d = Infinity;
        for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) {
          const ax = p[j], ay = p[j + 1], dx = p[i] - ax, dy = p[i + 1] - ay;
          const l2 = dx * dx + dy * dy;
          const u = l2 ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / l2)) : 0;
          d = Math.min(d, Math.hypot(ax + u * dx - x, ay + u * dy - y));
        }
        return d;
      };
      const both = window.__terr!.both, east1 = window.__terr!.east, none = window.__terr!.none;
      let insideMax = 0, insideN = 0, westBorderInside = 0, westOutside = 0;
      for (let y = 2; y < H; y += 4)
        for (let x = 2; x < W; x += 4) {
          const o = (y * W + x) * 4;
          const d = Math.max(Math.abs(both[o] - east1[o]), Math.abs(both[o + 1] - east1[o + 1]), Math.abs(both[o + 2] - east1[o + 2]));
          if (inside(east, x, y) && edgeDist(east, x, y) > 14) {
            insideN++;
            insideMax = Math.max(insideMax, d);
            // Where Westmarch's own border would be (within its 10 px inset strip).
            if (inside(west, x, y) && edgeDist(west, x, y) < 8) westBorderInside++;
          } else if (!inside(east, x, y) && edgeDist(east, x, y) > 14 && d > 8) westOutside++;
        }
      // Sanity: Westmarch alone changes those border pixels (so the check above means something).
      let westDrawn = 0;
      for (let y = 2; y < H; y += 4)
        for (let x = 2; x < W; x += 4) {
          const o = (y * W + x) * 4;
          if (inside(west, x, y) && edgeDist(west, x, y) < 4 && Math.abs(east1[o] - none[o]) < 2 && Math.abs(both[o] - none[o]) > 8) westDrawn++;
        }
      return { insideMax, insideN, westBorderInside, westOutside, westDrawn };
    },
    [t1.id as string, t2.id as string] as const,
  );
  console.log(`overlap: ${JSON.stringify(overlap)}`);
  expect(overlap.insideN, 'pixels inside Eastreach').toBeGreaterThan(1000);
  expect(overlap.westBorderInside, 'Westmarch border samples that fall inside Eastreach').toBeGreaterThan(20);
  expect(overlap.insideMax, 'inside the higher territory nothing of the lower one draws').toBeLessThanOrEqual(2);
  expect(overlap.westOutside, 'Westmarch still draws outside Eastreach').toBeGreaterThan(500);
  expect(overlap.westDrawn).toBeGreaterThan(50);

  // Edit, undo: the document and the pixels are back exactly.
  const drawn = await regionsJson(page);
  const before = await settledCanvas(page);
  writeFileSync(test.info().outputPath('territories.png'), before.png);
  await run(page, [{ name: 'territory.update', args: { id: t2.id, sort: -1, colour: '#2e8b57' } }]);
  expect(await regionsJson(page)).not.toBe(drawn);
  const changed = await settledCanvas(page);
  expect((await diffImages(page, before.png, changed.png)).differing).toBeGreaterThan(500);
  await run(page, [{ name: 'history.undo' }]);
  expect(await regionsJson(page)).toBe(drawn);
  await expectSameImage(page, 'undo', before.png, (await settledCanvas(page)).png);

  // Save, reload: the same document and the same pixels.
  const saved = await run(page, [{ name: 'project.save' }]);
  expect(saved.results[0].result).toMatchObject({ saved: true });
  await page.reload();
  await bridge(page);
  await expect.poll(async () => (await page.evaluate(() => window.worldwatcher!.automation!.document(['editorOpen']))).editorOpen, { timeout: 30_000 }).toBe(true);
  await page.waitForFunction(() => !!window.__wwEditor?.ready, null, { timeout: 30_000 });
  expect(await regionsJson(page)).toBe(drawn);
  await run(page, [{ name: 'camera.fit', args: {} }]);
  await expectSameImage(page, 'reload', before.png, (await settledCanvas(page)).png);
  const listed = await one(page, 'territory.list');
  expect(listed.territories.map((t: { name: string }) => t.name)).toEqual(['Westmarch', 'Eastreach']);

  // The tool in the UI: Y picks it, the panel shows the selected territory's area (units² and px²).
  await page.locator('body').click({ position: { x: 5, y: 5 } }).catch(() => undefined);
  await page.getByTestId('editor-canvas').focus();
  await page.keyboard.press('y');
  await expect(page.getByTestId('tool-territory')).toHaveAttribute('aria-pressed', 'true');
  await one(page, 'territory.select', { id: t2.id });
  await expect(page.getByTestId('territory-area')).toContainText(/mi² · [\d,.KM]+ px²/);
  await expect(page.getByTestId('territory-name')).toHaveValue('Eastreach');

  // ---- Plan/11 UI4 (W12, D10 = a): click INSIDE a territory to edit it, drag a midpoint "+" to
  // add a point, and "+ New territory" to start one inside another.
  const screenOf = async (x: number, y: number) => {
    const box = (await page.getByTestId('editor-canvas').boundingBox())!;
    const p = await page.evaluate((w) => window.__wwEditor!.editor.camera.worldToScreen(w), { x, y });
    return { x: box.x + p.x, y: box.y + p.y };
  };
  await one(page, 'territory.select', {}); // omitting the id clears the selection
  const west = (await one(page, 'territory.list', { withPoints: true })).territories.find((t: { id: string }) => t.id === t1.id);
  const pts = west.points as Array<{ x: number; y: number }>;
  // A point well inside the polygon: the average of its vertices is good enough for a coast blob.
  const inside = { x: pts.reduce((a, q) => a + q.x, 0) / pts.length, y: pts.reduce((a, q) => a + q.y, 0) / pts.length };
  const at = await screenOf(inside.x, inside.y);
  await page.mouse.click(at.x, at.y);
  await expect.poll(async () => (await one(page, 'territory.list')).selected).toBe(t1.id);
  // The click SELECTED - it did not start a new territory.
  expect((await one(page, 'territory.list')).total).toBe(2);
  await expect(page.getByTestId('territory-name')).toHaveValue('Westmarch');

  // The midpoint of an edge is a "+" handle: dragging it inserts a point there. On a plain
  // square, where the vertices are far apart - a coast-snapped outline's points are px from each
  // other, so its midpoints sit under its vertices and the vertex wins, as it should.
  const sq = { x: 600, y: 1500 };
  const square = await one(page, 'territory.add', {
    points: [sq, { x: sq.x + 400, y: sq.y }, { x: sq.x + 400, y: sq.y + 400 }, { x: sq.x, y: sq.y + 400 }],
    smoothing: 0,
    name: 'Squaremarch',
  });
  await one(page, 'territory.select', { id: square.id });
  const m0 = await screenOf(sq.x + 200, sq.y);
  await page.mouse.move(m0.x, m0.y);
  await page.mouse.down();
  await page.mouse.move(m0.x, m0.y - 40, { steps: 4 });
  await page.mouse.up();
  await expect
    .poll(async () => (await one(page, 'territory.list', { withPoints: true })).territories.find((t: { id: string }) => t.id === square.id).points.length)
    .toBe(5);
  expect(await page.evaluate(() => { const h = window.__wwEditor!.editor.history.snapshot(); return h.labels[h.cursor - 1]; })).toBe('Add territory point');
  await one(page, 'history.undo'); // the insert
  await expect
    .poll(async () => (await one(page, 'territory.list', { withPoints: true })).territories.find((t: { id: string }) => t.id === square.id).points.length)
    .toBe(4);
  await one(page, 'territory.remove', { ids: [square.id] });
  await one(page, 'territory.select', { id: t1.id });

  // "+ New territory" arms one click that starts a territory inside the selected one.
  await page.getByTestId('territory-new').click();
  await expect.poll(async () => (await one(page, 'territory.list')).selected).toBeNull();
  const a1 = await screenOf(inside.x, inside.y);
  await page.mouse.click(a1.x, a1.y);
  // The draft's area counts the rubber-band point, so it reads before the territory exists.
  const a2 = await screenOf(inside.x + 300, inside.y);
  await page.mouse.click(a2.x, a2.y);
  const a3 = await screenOf(inside.x + 300, inside.y + 300);
  await page.mouse.move(a3.x, a3.y);
  await expect(page.getByTestId('territory-area')).toContainText(/px²/);
  await page.keyboard.press('Escape');
  expect((await one(page, 'territory.list')).total).toBe(2);

  // 100 overlapping territories (random sorts): how long the renderer's rebuild and a panned frame
  // take. Logged for the report; the budget is loose (the charter's frame budget is the perf suite's).
  const many: Array<{ name: string; args: unknown }> = [];
  for (let i = 0; i < 100; i++) {
    const cx = 300 + (i % 10) * 350, cy = 200 + Math.floor(i / 10) * 170;
    const pts = Array.from({ length: 12 }, (_, k) => ({ x: cx + Math.cos((k / 12) * Math.PI * 2) * 260, y: cy + Math.sin((k / 12) * Math.PI * 2) * 150 }));
    many.push({ name: 'territory.add', args: { points: pts, sort: (i * 7) % 5, smoothing: 0.5, borderStyle: (['solid', 'dash', 'darkDot', 'gradient'] as const)[i % 4], colour: `#${((i * 2654435761) >>> 8).toString(16).padStart(6, '0').slice(0, 6)}` } });
  }
  const perf = await page.evaluate(async (cmds) => {
    const { scene } = window.__wwEditor!;
    const pan = async () => {
      const frames: number[] = [];
      let last = performance.now();
      for (let i = 0; i < 90; i++) {
        window.__wwEditor!.editor.camera.panBy(i % 2 ? 3 : -3, 0);
        await new Promise((r) => requestAnimationFrame(r));
        const now = performance.now();
        frames.push(now - last);
        last = now;
      }
      frames.sort((a, b) => a - b);
      return { median: frames[45], p95: frames[85] };
    };
    const baseline = await pan();
    const t0 = performance.now();
    const res = await window.worldwatcher!.automation!.command(cmds as never);
    const addMs = performance.now() - t0;
    await scene.regions.settled();
    // A full rebuild (what a context loss or a doc reload costs).
    scene.regions.invalidateAll();
    const t1 = performance.now();
    scene.regions.update();
    const rebuildMs = performance.now() - t1;
    const masked = scene.regions.stats.masked;
    // One territory edit: only it and its overlaps rebuild.
    const first = (window.__wwEditor!.editor.doc.regions as Array<{ id: string; points: number[] }>).at(-1)!;
    await window.worldwatcher!.automation!.command([{ name: 'territory.update', args: { id: first.id, colour: '#123456' } }] as never);
    const t2 = performance.now();
    scene.regions.update();
    const editMs = Math.max(performance.now() - t2, scene.regions.stats.ms);
    const edited = scene.regions.stats.rebuilt;
    const withTerritories = await pan();
    // CPU time of the scene's per-frame work (FrameRecorder) is in the perf suite; here the frame
    // intervals with and without the territories.
    return { ok: res.ok, addMs, rebuildMs, masked, editMs, edited, baseline, withTerritories };
  }, many);
  console.log(`100 territories: ${JSON.stringify(perf)}`);
  expect(perf.ok).toBe(true);
  expect(perf.rebuildMs).toBeLessThan(500);
});
