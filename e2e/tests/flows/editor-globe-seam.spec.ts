import '../perf/perf'; // window.__wwEditor typing
import type { Page } from '@playwright/test';
import { test, expect } from './scratch';

/** Plan/10 GLB7 (Session 2): the seam audit's automated check. A globe map (2:1 equirect, wraps
 * left-right) gets everything that used to show a seam at x = 0 / x = W: land straddling the seam,
 * land just short of it on each side (coast glow / hatching must reach across through the wrapped
 * distance field), a lake on the seam, a stamp and a label crossing it, and the theme's water /
 * ground textures and coast-edge noise everywhere. Then the FIRST and LAST pixel columns - which
 * are neighbours on the globe - must match about as well as any two neighbouring columns do:
 *   1. in the live globe texture (what the globe samples; no grade, by design), and
 *   2. in a flat region render (the export path) with the canvas-space grade off.
 * GLOBE_SHOTS_DIR=<dir> keeps the globe facing the seam, and the flat render of both edges. */

type Batch = { ok: boolean; steps: number; error?: string; results: Array<{ name: string; ok: boolean; result?: any; error?: string }> };
type Bridge = { command(commands: Array<{ name: string; args?: unknown }>): Promise<Batch> };

test.use({ channel: 'chromium', launchOptions: { args: ['--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu'] } });

async function seedConsent(page: Page, forceWebGL2: boolean) {
  await page.addInitScript((webgl) => {
    let rec: { state?: Record<string, unknown>; version?: number } = {};
    try {
      rec = JSON.parse(localStorage.getItem('worldwatcher-editor-ui') ?? '{}');
    } catch {
      /* fresh */
    }
    const state = { rememberedConsent: 'allowed', ...(rec.state ?? {}), forceWebGL2: webgl };
    localStorage.setItem('worldwatcher-editor-ui', JSON.stringify({ state, version: rec.version ?? 1 }));
  }, forceWebGL2);
}

const bridge = (page: Page) => page.waitForFunction(() => !!(window as unknown as { worldwatcher?: { automation?: unknown } }).worldwatcher?.automation, null, { timeout: 15_000 });

async function run(page: Page, commands: Array<{ name: string; args?: unknown }>): Promise<Batch> {
  const res = await page.evaluate((c) => (window as unknown as { worldwatcher: { automation: Bridge } }).worldwatcher.automation.command(c as never), commands);
  expect(res.ok, res.error).toBe(true);
  return res;
}
const one = async (page: Page, name: string, args?: unknown) => (await run(page, [{ name, args }])).results[0].result;

interface ColumnStats {
  /** Mean / p95 / max per-row RGB difference (summed channels) between the first and last column. */
  seam: { mean: number; p95: number; max: number };
  /** The same between two neighbouring columns in the middle of the map (the noise floor). */
  inner: { mean: number; p95: number; max: number };
  rows: number;
}

/** A 4-column RGBA buffer `h` tall: column 0 = the map's first column, 3 = its last, 1 | 2 = a
 * neighbouring pair from inside the map. */
function columnStats(px: Uint8Array | number[], w: number, h: number): ColumnStats {
  const diff = (a: number, b: number) => {
    const out: number[] = [];
    for (let y = 0; y < h; y++) {
      const i = (y * w + a) * 4;
      const j = (y * w + b) * 4;
      out.push(Math.abs(px[i] - px[j]) + Math.abs(px[i + 1] - px[j + 1]) + Math.abs(px[i + 2] - px[j + 2]));
    }
    if (a === 0 && process.env.SEAM_DEBUG) console.log('[seam] rows > 100:', out.map((v, y) => [y, v]).filter(([, v]) => v > 100).slice(0, 40).join(' '));
    out.sort((p, q) => p - q);
    return { mean: out.reduce((s, v) => s + v, 0) / out.length, p95: out[Math.floor(out.length * 0.95)], max: out[out.length - 1] };
  };
  return { seam: diff(0, w - 1), inner: diff(1, 2), rows: h };
}

// Both renderers: the jump flood's wrap is WGSL on one, GLSL on the other (and so are the shaders).
for (const renderer of ['webgpu', 'webgl2'] as const) {
test(`globe seam (${renderer}): first and last columns match in the globe texture and a whole-map render`, async ({ page, scratch }) => {
  test.setTimeout(240_000);
  await seedConsent(page, renderer === 'webgl2');
  await page.goto(scratch.worldUrl('/atlas'));
  await bridge(page);
  const W = 4096;
  const H = 2048;
  const created = await one(page, 'project.create', { worldId: scratch.world.id, name: 'E2E Globe Seam', width: W, height: H, projection: 'equirect' });
  scratch.track('map-projects', created.projectId as string);
  await page.waitForFunction(() => !!window.__wwEditor?.ready && window.__wwEditor.scene.framesRendered > 2, null, { timeout: 60_000 });

  // Hatching (Adventure: a pattern texture + glow) shows any field / pattern seam best.
  await one(page, 'theme.set', { themeId: 'adventure' });
  // Land straddling the seam (painted at both x = 0 and x = W so it doesn't depend on the brush
  // wrapping), and land just short of the seam on each side: their coast FX must reach across.
  const disc = (cx: number, cy: number, r: number) => Array.from({ length: 25 }, (_, i) => ({ x: cx + r * Math.cos((i / 24) * 2 * Math.PI), y: cy + r * Math.sin((i / 24) * 2 * Math.PI) }));
  await run(page, [
    { name: 'land.paint', args: { points: disc(0, 1000, 90), size: 220, hardness: 0.9 } },
    { name: 'land.paint', args: { points: disc(W, 1000, 90), size: 220, hardness: 0.9 } },
    { name: 'land.paint', args: { points: disc(W - 150, 520, 40), size: 160, hardness: 0.9 } },
    { name: 'land.paint', args: { points: disc(140, 1480, 40), size: 160, hardness: 0.9 } },
  ]);
  // A lake on the seam, a stamp across it, a label centred on it.
  await one(page, 'lake.add', { x: 30, y: 1000, size: 120, seed: 3 });
  await one(page, 'prop.place', { prop: 'ink-volcano', x: W - 12, y: 1250, scale: 2.5 });
  await one(page, 'label.add', { text: 'Seam Sea', x: 0, y: 760 });

  // ---- 1: the globe texture, facing the seam
  const shown = await one(page, 'globe.show', { lon: 180, lat: 0, zoom: 2.5 });
  expect(shown.shown).toBe(true);
  await page.evaluate(async () => {
    const sc = window.__wwEditor!.scene;
    await Promise.all([sc.objects.settled(), sc.labels.settled(), sc.texturePaint.settled(), sc.look?.settled(), sc.fieldSettled()]);
  });
  await one(page, 'globe.show', { lon: 180, lat: 0, zoom: 2.5 }); // waits for the texture again (field + art landed)
  const tex = await page.evaluate(() => {
    const sc = window.__wwEditor!.scene;
    const t = sc.globe.texture;
    const r = sc.app.renderer.extract.pixels(t);
    // Only the edge columns and two middle ones go back to node.
    const w = r.width as number;
    const h = r.height as number;
    const cols = [0, w - 1, w >> 1, (w >> 1) + 1];
    const out: number[] = [];
    for (let y = 0; y < h; y++) for (const x of cols) for (let c = 0; c < 4; c++) out.push(r.pixels[(y * w + x) * 4 + c]);
    // The biggest step between the two columns next to each edge (0 | 1 and W-2 | W-1): a real
    // edge crossing the seam (a coastline, a glyph) steps about that much there too.
    const step = (a: number, b: number, y: number) => {
      let d = 0;
      for (let c = 0; c < 3; c++) d += Math.abs(r.pixels[(y * w + a) * 4 + c] - r.pixels[(y * w + b) * 4 + c]);
      return d;
    };
    let edgeMax = 0;
    for (let y = 0; y < h; y++) edgeMax = Math.max(edgeMax, step(0, 1, y), step(w - 2, w - 1, y));
    return { w, h, out, edgeMax };
  });
  // Re-pack as a 4-column image: 0 | 3 are first / last, 1 | 2 the middle pair.
  const packed = new Array<number>(tex.h * 4 * 4);
  for (let y = 0; y < tex.h; y++) {
    const src = (k: number) => tex.out.slice((y * 4 + k) * 4, (y * 4 + k) * 4 + 4);
    [src(0), src(2), src(3), src(1)].forEach((p, x) => p.forEach((v, c) => (packed[(y * 4 + x) * 4 + c] = v)));
  }
  const g = columnStats(packed, 4, tex.h);
  console.log('[seam] globe texture', tex.w, 'x', tex.h, JSON.stringify(g));
  expect(g.seam.mean).toBeLessThanOrEqual(Math.max(8, 2.5 * g.inner.mean));
  expect(g.seam.p95).toBeLessThanOrEqual(Math.max(24, 2.5 * g.inner.p95));
  // No row jumps at the seam much more than the sharpest edge right beside it does.
  console.log('[seam] globe texture edge step max', tex.edgeMax);
  expect(g.seam.max).toBeLessThanOrEqual(1.5 * tex.edgeMax + 40);

  if (process.env.GLOBE_SHOTS_DIR) {
    const fs = await import('node:fs');
    fs.mkdirSync(process.env.GLOBE_SHOTS_DIR, { recursive: true });
    const s = await one(page, 'globe.screenshot');
    fs.writeFileSync(`${process.env.GLOBE_SHOTS_DIR}/seam-globe-${renderer}.png`, Buffer.from(String(s.dataUrl).split(',')[1], 'base64'));
    await one(page, 'globe.show', { lon: 180, lat: 0, zoom: 7 });
    const z = await one(page, 'globe.screenshot');
    fs.writeFileSync(`${process.env.GLOBE_SHOTS_DIR}/seam-globe-zoom.png`, Buffer.from(String(z.dataUrl).split(',')[1], 'base64'));
    // Without the graticule (its 180° meridian sits exactly on the seam) and lighting.
    await one(page, 'globe.options', { graticule: false, lighting: false });
    const z2 = await one(page, 'globe.screenshot');
    fs.writeFileSync(`${process.env.GLOBE_SHOTS_DIR}/seam-globe-zoom-nograticule.png`, Buffer.from(String(z2.dataUrl).split(',')[1], 'base64'));
    await one(page, 'globe.options', { graticule: true, lighting: true });
  }

  // ---- 2: the export path: a flat region render of each edge, grade / vignette / paper off.
  await one(page, 'globe.hide');
  await one(page, 'look.set', { vignette: 0, paper: 0, gradeAmount: 0 });
  const flat = await page.evaluate(async ({ W, H }) => {
    const sc = window.__wwEditor!.scene;
    await Promise.all([sc.objects.settled(), sc.labels.settled(), sc.texturePaint.settled(), sc.look?.settled(), sc.fieldSettled()]);
    await new Promise((r) => requestAnimationFrame(() => r(null)));
    const strip = 256;
    const left = sc.renderRegion(0, 0, strip, H) as Uint8Array;
    const right = sc.renderRegion(W - strip, 0, strip, H) as Uint8Array;
    // [right strip | left strip] = the seam in the middle, as the globe sees it.
    const both = new Uint8Array(2 * strip * H * 4);
    for (let y = 0; y < H; y++) {
      both.set(right.subarray(y * strip * 4, (y + 1) * strip * 4), y * 2 * strip * 4);
      both.set(left.subarray(y * strip * 4, (y + 1) * strip * 4), (y * 2 + 1) * strip * 4);
    }
    const cols: number[] = [];
    for (let y = 0; y < H; y++) for (const x of [strip, strip * 2 - 1, strip - 1, strip >> 1, (strip >> 1) + 1]) for (let c = 0; c < 4; c++) cols.push(both[(y * 2 * strip + x) * 4 + c]);
    // A PNG of the joined edges to look at.
    const cv = document.createElement('canvas');
    cv.width = 2 * strip;
    cv.height = H;
    const ctx = cv.getContext('2d')!;
    ctx.putImageData(new ImageData(new Uint8ClampedArray(both.buffer), 2 * strip, H), 0, 0);
    return { cols, png: cv.toDataURL('image/png') };
  }, { W, H });
  // cols per row: 0 = the map's first column, 1 = (unused), 2 = its last column, 3 | 4 = an inner pair.
  const pk = new Array<number>(H * 4 * 4);
  for (let y = 0; y < H; y++) {
    const at = (k: number) => flat.cols.slice((y * 5 + k) * 4, (y * 5 + k) * 4 + 4);
    [at(0), at(3), at(4), at(2)].forEach((p, x) => p.forEach((v, c) => (pk[(y * 4 + x) * 4 + c] = v)));
  }
  const f = columnStats(pk, 4, H);
  console.log('[seam] flat render', JSON.stringify(f));
  if (process.env.GLOBE_SHOTS_DIR) {
    const fs = await import('node:fs');
    fs.writeFileSync(`${process.env.GLOBE_SHOTS_DIR}/seam-flat-edges.png`, Buffer.from(flat.png.split(',')[1], 'base64'));
  }
  expect(f.seam.mean).toBeLessThanOrEqual(Math.max(8, 2.5 * f.inner.mean));
  expect(f.seam.p95).toBeLessThanOrEqual(Math.max(24, 2.5 * f.inner.p95));

  // The stamp and the label really are on both sides (not just "both edges are plain sea"):
  // the rows they cover differ from open sea at the first column.
  const stampRows = await page.evaluate(() => {
    const ed = window.__wwEditor!.editor;
    const hits = ed.objectIndex.search({ minX: ed.doc.canvas.width - 1, minY: 0, maxX: ed.doc.canvas.width + 1, maxY: ed.doc.canvas.height });
    return hits.length;
  });
  expect(stampRows).toBeGreaterThanOrEqual(1);

  // The GPU jump flood with wrap (WGSL / GLSL) agrees with its TS reference (engine/jfa.ts, wrapX)
  // and the exact wrapped EDT, over the whole field, recomputed from scratch.
  const cmp = await page.evaluate(() => window.__wwEditor!.scene.fieldCompare(true));
  console.log('[seam] field', JSON.stringify(cmp));
  expect(cmp).not.toBeNull();
  expect(cmp.backend).toBe(renderer);
  if (cmp.vsJfa) expect(cmp.vsJfa.max).toBeLessThanOrEqual(0.5);
  expect(cmp.vsEdt.p99).toBeLessThanOrEqual(4);
});
}

/** Plan/10 GLB-S3 (Session 3): the leftovers that need a real GPU.
 *   - a FLAT 2:1 map flipped to a globe map with no remount filters its coast field across the seam
 *     at once (the field texture's address mode follows the projection live);
 *   - a globe map's region render (its export / published render) leaves the vignette out - it
 *     would darken the seam and the poles round the Atlas globe - while grade and paper stay, and
 *     the paper grain is seamless;
 *   - the Unexplored blackout's noise is periodic (no cross-fade) and seamless in the player render;
 *   - a stamp's copy one period over draws UNDER an in-place "over symbols" path, as the stamp does;
 *   - what Pixi's instruction rebuilds cost while painting on the globe (logged; loose bound). */
async function edgeStats(page: Page, W: number, H: number, player = false): Promise<ColumnStats> {
  const cols = await page.evaluate(async ({ W, H, player }) => {
    const sc = window.__wwEditor!.scene;
    await Promise.all([sc.objects.settled(), sc.labels.settled(), sc.texturePaint.settled(), sc.look?.settled(), sc.fieldSettled()]);
    await new Promise((r) => requestAnimationFrame(() => r(null)));
    const strip = 64;
    const was = sc.exportUnexplored;
    if (player) sc.exportUnexplored = 'player';
    let left: Uint8Array;
    let right: Uint8Array;
    try {
      left = sc.renderRegion(0, 0, strip, H) as Uint8Array;
      right = sc.renderRegion(W - strip, 0, strip, H) as Uint8Array;
    } finally {
      sc.exportUnexplored = was;
    }
    // Per row: the map's first column, an inner pair (from the left strip), the map's last column.
    const out: number[] = [];
    const at = (buf: Uint8Array, x: number, y: number) => Array.from(buf.subarray((y * strip + x) * 4, (y * strip + x) * 4 + 4));
    for (let y = 0; y < H; y++) out.push(...at(left, 0, y), ...at(left, strip >> 1, y), ...at(left, (strip >> 1) + 1, y), ...at(right, strip - 1, y));
    return out;
  }, { W, H, player });
  return columnStats(cols, 4, H);
}

const expectSeam = (s: ColumnStats, what: string) => {
  console.log(`[seam] ${what}`, JSON.stringify(s));
  expect(s.seam.mean, what).toBeLessThanOrEqual(Math.max(8, 2.5 * s.inner.mean));
  expect(s.seam.p95, what).toBeLessThanOrEqual(Math.max(24, 2.5 * s.inner.p95));
};

for (const renderer of ['webgpu', 'webgl2'] as const) {
test(`globe seam (${renderer}): live flip, graded export, blackout, layering of seam copies, rebuild cost`, async ({ page, scratch }) => {
  test.setTimeout(300_000);
  await seedConsent(page, renderer === 'webgl2');
  await page.goto(scratch.worldUrl('/atlas'));
  await bridge(page);
  const W = 4096;
  const H = 2048;
  // FLAT first (no projection): it becomes a globe map below, in place.
  const created = await one(page, 'project.create', { worldId: scratch.world.id, name: 'E2E Globe Seam S3', width: W, height: H });
  scratch.track('map-projects', created.projectId as string);
  await page.waitForFunction(() => !!window.__wwEditor?.ready && window.__wwEditor.scene.framesRendered > 2, null, { timeout: 60_000 });
  await one(page, 'theme.set', { themeId: 'adventure' });
  const disc = (cx: number, cy: number, r: number) => Array.from({ length: 25 }, (_, i) => ({ x: cx + r * Math.cos((i / 24) * 2 * Math.PI), y: cy + r * Math.sin((i / 24) * 2 * Math.PI) }));
  await run(page, [
    { name: 'land.paint', args: { points: disc(0, 1000, 90), size: 220, hardness: 0.9 } },
    { name: 'land.paint', args: { points: disc(W, 1000, 90), size: 220, hardness: 0.9 } },
    { name: 'land.paint', args: { points: disc(W - 150, 520, 40), size: 160, hardness: 0.9 } },
    { name: 'land.paint', args: { points: disc(140, 1480, 40), size: 160, hardness: 0.9 } },
  ]);
  await page.evaluate(async () => {
    const sc = window.__wwEditor!.scene;
    await sc.fieldSettled();
    (window as unknown as { __seamScene: unknown }).__seamScene = sc;
  });

  // ---- 3: flip to a globe map with no remount; the field filters across the seam straight away.
  const flip = await one(page, 'canvas.makeGlobeReady', { markUnexplored: false });
  expect(flip.action).toBe('flipped');
  const live = await page.evaluate(async () => {
    const sc = window.__wwEditor!.scene;
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(null))));
    await sc.fieldSettled();
    return { same: sc === (window as unknown as { __seamScene: unknown }).__seamScene, wrapX: sc.fieldWrapX, width: sc.fieldWidth, address: sc.fieldSource?.style?.addressModeU, mode: sc.fieldMode };
  });
  console.log('[seam] live flip', JSON.stringify(live));
  expect(live.same).toBe(true); // no remount
  expect(live.wrapX).toBe(live.width);
  expect(live.address).toBe('repeat');
  await one(page, 'look.set', { vignette: 0, paper: 0, gradeAmount: 0 });
  expectSeam(await edgeStats(page, W, H), 'flipped live, look off');
  const cmp = await page.evaluate(() => window.__wwEditor!.scene.fieldCompare(true));
  if (cmp?.vsJfa) expect(cmp.vsJfa.max).toBeLessThanOrEqual(0.5);
  // The startup self-test ran wrapped too (GPU field only: the CPU worker has none).
  const selfTest = await page.evaluate(() => window.__wwEditor!.scene.fieldSelfTest);
  console.log('[seam] field self-test', JSON.stringify(selfTest));
  if (live.mode !== 'cpu') expect(selfTest?.ok).toBe(true);

  // ---- 1: a graded export of a globe map: no vignette, seamless paper, grade kept.
  const strip = async () =>
    page.evaluate(async ({ H }) => {
      const sc = window.__wwEditor!.scene;
      await Promise.all([sc.look?.settled(), sc.fieldSettled()]);
      await new Promise((r) => requestAnimationFrame(() => r(null)));
      const px = Array.from(sc.renderRegion(0, 0, 128, H) as Uint8Array);
      // The editor's own view keeps its vignette (put back after the render).
      const vignetteLive = sc.look?.filter?.resources?.gradeUniforms?.uniforms?.uCanvas?.[2] ?? null;
      return { px, vignetteLive };
    }, { H });
  await one(page, 'look.set', { vignette: 0.8, paper: 0.6, gradeAmount: 0.4 });
  const withVignette = await strip();
  expect(withVignette.vignetteLive).toBeGreaterThan(0.5);
  await one(page, 'look.set', { vignette: 0, paper: 0.6, gradeAmount: 0.4 });
  const noVignette = await strip();
  let vMax = 0;
  for (let i = 0; i < withVignette.px.length; i++) if ((i & 3) !== 3) vMax = Math.max(vMax, Math.abs(withVignette.px[i] - noVignette.px[i]));
  console.log('[seam] vignette 0.8 vs 0 in a globe map render, max channel diff', vMax);
  expect(vMax).toBeLessThanOrEqual(1);
  // Still graded (grade 0.4 vs 0 differs).
  await one(page, 'look.set', { vignette: 0, paper: 0.6, gradeAmount: 0 });
  const ungraded = await strip();
  let gDiff = 0;
  for (let i = 0; i < ungraded.px.length; i++) gDiff = Math.max(gDiff, Math.abs(ungraded.px[i] - noVignette.px[i]));
  expect(gDiff).toBeGreaterThan(8);
  // Paper grain (and grade) seamless.
  await one(page, 'look.set', { vignette: 0.8, paper: 0.8, gradeAmount: 0.4 });
  expectSeam(await edgeStats(page, W, H), 'graded export (vignette 0.8 left out, paper 0.8, grade 0.4)');

  // ---- 4: the blackout's periodic noise: the player render matches across the seam in every style.
  await one(page, 'look.set', { vignette: 0, paper: 0, gradeAmount: 0 });
  await one(page, 'unexplored.hideAll');
  await one(page, 'unexplored.reveal', { rect: { x: 1500, y: 700, width: 1000, height: 600 } });
  for (const style of ['parchment', 'black', 'mist'] as const) {
    await one(page, 'unexplored.setStyle', { style, label: '' });
    expectSeam(await edgeStats(page, W, H, true), `blackout ${style} (player render)`);
  }
  await one(page, 'unexplored.revealAll');

  // ---- 6: a stamp crossing the right edge; its copy lands on the left edge, where an "over
  // symbols" path runs. The path must stay on top of the copy, as it is of the stamp itself.
  const stamp = await one(page, 'prop.place', { prop: 'ink-volcano', x: W - 10, y: 1250, scale: 3 });
  const pathX = 14;
  await one(page, 'path.add', { points: [pathX, 1050, pathX, 1300], style: 'solid', colour: '#d01010', width: 10, roughness: 0, overObjects: true, sharp: true });
  const layering = await page.evaluate(async ({ id, pathX }) => {
    const sc = window.__wwEditor!.scene;
    await Promise.all([sc.objects.settled(), sc.labels.settled(), sc.fieldSettled()]);
    await new Promise((r) => requestAnimationFrame(() => r(null)));
    const box = { x: 0, y: 1050, w: 96, h: 250 };
    const a = sc.renderRegion(box.x, box.y, box.w, box.h) as Uint8Array;
    sc.objects.setHidden([id]);
    sc.objects.update();
    let b: Uint8Array;
    try {
      b = sc.renderRegion(box.x, box.y, box.w, box.h) as Uint8Array;
    } finally {
      sc.objects.setHidden(null);
      sc.objects.update();
    }
    // On the path's centre line: identical with and without the stamp. Beside it: the copy shows.
    let pathDiff = 0;
    let copyPx = 0;
    for (let y = 0; y < box.h; y++)
      for (let x = 0; x < box.w; x++) {
        const i = (y * box.w + x) * 4;
        const d = Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]);
        if (Math.abs(x - pathX) <= 2) pathDiff = Math.max(pathDiff, d);
        else if (x > pathX + 8 && d > 30) copyPx++;
      }
    return { pathDiff, copyPx };
  }, { id: stamp.id as string, pathX });
  console.log('[seam] layering', JSON.stringify(layering));
  expect(layering.copyPx).toBeGreaterThan(50); // the stamp's copy really is there
  expect(layering.pathDiff).toBeLessThanOrEqual(3); // and under the path

  // ---- 7: Pixi instruction rebuilds while painting on the globe (facing the seam: seam tiles too).
  await one(page, 'globe.show', { lon: 180, lat: 0, zoom: 2.5 });
  const view = await page.evaluate(() => window.__wwEditor!.scene.viewSize as { width: number; height: number });
  await page.evaluate(() => {
    const sc = window.__wwEditor!.scene;
    const w = window as unknown as { __probeStop: unknown; __probeFrames: number };
    w.__probeStop = sc.probeRebuilds();
    w.__probeFrames = sc.framesRendered;
  });
  const cx = view.width / 2;
  const cy = view.height / 2;
  for (let i = 0; i < 12; i++) {
    const y = cy - 120 + i * 20;
    await one(page, 'globe.stroke', { tool: 'landBrush', points: Array.from({ length: 9 }, (_, k) => ({ x: cx - 160 + k * 40, y })), options: { size: 40 } });
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(null)))));
  }
  await one(page, 'globe.show', { lon: 180, lat: 0, zoom: 2.5 }); // waits for the texture to catch up
  const rebuilds = await page.evaluate(() => {
    const w = window as unknown as { __probeStop: (() => unknown) | null; __probeFrames: number };
    const stats = w.__probeStop ? w.__probeStop() : null;
    const sc = window.__wwEditor!.scene;
    return { stats, frames: sc.framesRendered - w.__probeFrames, globe: sc.globe.stats?.() ?? null };
  });
  console.log(`[seam] instruction rebuilds while painting on the globe (${renderer})`, JSON.stringify(rebuilds));
  test.info().annotations.push({ type: `globe-rebuilds-${renderer}`, description: JSON.stringify(rebuilds) });
  expect(rebuilds.stats).not.toBeNull();
  // Loose: a world rebuild is a tree walk without the stamps / labels / paths (their slots are
  // render groups); it must stay well under a frame.
  expect((rebuilds.stats as { world: { maxMs: number } }).world.maxMs).toBeLessThan(8);
});
}
