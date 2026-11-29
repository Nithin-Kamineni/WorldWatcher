import '../perf/perf'; // window.__wwEditor typing
import { test, expect } from './scratch';
import { addWalls, openNewBattlemap, PX, run, settleAll } from './editorBattle';

/** Phase 7 Universal VTT (.dd2vtt) export + import (editor/io/vttIo.ts, Server routers/vtt.py),
 * end to end on the real GPU:
 *
 *  1. A 10 x 5 battlemap gets two walls, a closed door, an open door and a torch (automation +
 *     the editor's vector write path).
 *  2. `vtt.export` at 100 px per square renders the floor, the server writes the file; we download
 *     and validate it: format, resolution, grid-unit walls / portals / lights, a 1000 x 500 PNG.
 *  3. `vtt.import` of that file makes a NEW battlemap: the picture as a locked "Imported map" stamp
 *     (drawn), walls / doors / lights back in image px at 100 px per square.
 *
 * Writes go to the scratch world. */

test.use({ channel: 'chromium', launchOptions: { args: ['--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu'] } });

const WALLS = [
  { id: 'w1', points: [700, 0, 700, 280] },
  { id: 'w2', points: [700, 420, 700, 700, 1400, 700] },
];
const DOORS = [
  { id: 'd1', points: [700, 280, 700, 420] },
  { id: 'd2', points: [0, 0, 140, 0], open: true },
];
const LIGHT = { id: 'q1', x: 350, y: 350, bright: 20, dim: 40, colour: '#ffb35c' };

type Pt = { x: number; y: number };
type VttFile = {
  format: number;
  resolution: { map_origin: Pt; map_size: Pt; pixels_per_grid: number };
  line_of_sight: Pt[][];
  objects_line_of_sight: Pt[][];
  portals: Array<{ position: Pt; bounds: Pt[]; rotation: number; closed: boolean; freestanding: boolean }>;
  environment: { baked_lighting: boolean; ambient_light: string };
  lights: Array<{ position: Pt; range: number; intensity: number; color: string; shadows: boolean }>;
  image: string;
};

test('universal VTT: export a floor to .dd2vtt, validate it, import it as a new battlemap', async ({ page, scratch }) => {
  test.setTimeout(240_000);
  await openNewBattlemap(page, scratch, 'E2E VTT Crypt', 10, 5);
  await addWalls(page, WALLS, DOORS);
  await page.evaluate(async (l) => {
    const { editor } = window.__wwEditor!;
    const layer = editor.doc.groups.flatMap((g: { layers: Array<{ id: string; kind: string }> }) => g.layers).find((x: { kind: string }) => x.kind === 'lights').id;
    await editor.editVector('lights', 'Light', { put: [{ ...l, layer }], remove: [] });
  }, LIGHT);
  await settleAll(page);

  // The schema-level preview first (pure), then the real export.
  const preview = await run(page, 'vtt.preview', { pxPerGrid: 100 });
  expect(preview.summary).toMatchObject({ walls: 2, doors: 2, lights: 1, pxPerGrid: 100 });

  const exported = await run(page, 'vtt.export', { pxPerGrid: 100 });
  const out = exported.files[0];
  expect(out).toMatchObject({ width: 1000, height: 500, fileName: 'E2E VTT Crypt.dd2vtt' });

  // Download and validate (the browser fetch is the same request the save picker streams).
  const file = await page.evaluate(async (url) => (await (await fetch(url)).json()) as unknown, out.url) as VttFile;
  expect(file.format).toBe(0.3);
  expect(file.resolution).toEqual({ map_origin: { x: 0, y: 0 }, map_size: { x: 10, y: 5 }, pixels_per_grid: 100 });
  expect(file.line_of_sight).toEqual([
    [{ x: 5, y: 0 }, { x: 5, y: 2 }],
    [{ x: 5, y: 3 }, { x: 5, y: 5 }, { x: 10, y: 5 }],
  ]);
  expect(file.objects_line_of_sight).toEqual([]);
  expect(file.portals).toHaveLength(2);
  expect(file.portals[0]).toMatchObject({ position: { x: 5, y: 2.5 }, bounds: [{ x: 5, y: 2 }, { x: 5, y: 3 }], closed: true, freestanding: false });
  expect(file.portals[0].rotation).toBeCloseTo(Math.PI / 2, 3);
  expect(file.portals[1].closed).toBe(false);
  expect(file.environment).toEqual({ baked_lighting: false, ambient_light: 'ffffffff' });
  expect(file.lights).toEqual([{ position: { x: 2.5, y: 2.5 }, range: 8, intensity: 1, color: 'ffffb35c', shadows: true }]);
  const img = await page.evaluate(async (b64) => {
    const bmp = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
    // The floor render, not a blank: sample the centre pixel.
    const c = new OffscreenCanvas(bmp.width, bmp.height);
    const g = c.getContext('2d')!;
    g.drawImage(bmp, 0, 0);
    const px = g.getImageData(bmp.width / 2, bmp.height / 2, 1, 1).data;
    return { w: bmp.width, h: bmp.height, a: px[3], sum: px[0] + px[1] + px[2] };
  }, file.image);
  expect(img).toMatchObject({ w: 1000, h: 500, a: 255 });
  expect(img.sum).toBeGreaterThan(0);

  // Import it back as a new battlemap and open it.
  const imported = await run(page, 'vtt.import', { url: out.url, fileName: 'E2E VTT Crypt.dd2vtt', name: 'E2E VTT Imported', worldId: scratch.world.id, campaignId: scratch.campaign.id });
  scratch.track('map-projects', imported.projectId);
  expect(imported.summary).toMatchObject({ walls: 2, doors: 2, lights: 1, pxPerSquare: 100, skipped: 0 });
  await run(page, 'project.open', { projectId: imported.projectId, worldId: scratch.world.id });
  await page.waitForFunction((id) => window.__wwEditor?.ready && window.__wwEditor.editor.projectId === id, imported.projectId, { timeout: 30_000 });
  await settleAll(page);

  const doc = await page.evaluate(() => {
    const { editor, scene } = window.__wwEditor!;
    const d = editor.doc;
    const layers = d.groups.flatMap((g: { layers: Array<{ id: string; kind: string; name: string; locked: boolean }> }) => g.layers);
    const imageLayer = layers.find((l: { name: string }) => l.name === 'Imported map');
    const stamp = imageLayer ? d.objects[imageLayer.id]?.[0] : null;
    return {
      canvas: { w: d.canvas.width, h: d.canvas.height, pps: d.canvas.grid.pxPerSquare },
      imageLayer: imageLayer && { kind: imageLayer.kind, locked: imageLayer.locked },
      stamp,
      known: stamp ? !!editor.assets.get(stamp.asset) : false,
      objectCount: scene.objects?.objectCount ?? null,
      walls: d.walls.map((w: { points: number[] }) => w.points),
      doors: d.doors.map((x: { points: number[]; open?: boolean }) => ({ points: x.points, open: !!x.open })),
      lights: d.lights.map((l: { x: number; y: number; bright: number; dim: number; colour: string }) => ({ x: l.x, y: l.y, bright: l.bright, dim: l.dim, colour: l.colour })),
    };
  });
  scratch.track('editor-assets', doc.stamp!.asset);
  const k = 100 / PX;
  expect(doc.canvas).toEqual({ w: 1000, h: 500, pps: 100 });
  expect(doc.imageLayer).toEqual({ kind: 'stamps', locked: true });
  expect(doc.stamp).toMatchObject({ x: 0, y: 0 });
  expect(doc.known).toBe(true);
  expect(doc.walls).toEqual(WALLS.map((w) => w.points.map((v) => Math.round(v * k * 10000) / 10000)));
  expect(doc.doors).toEqual(DOORS.map((d) => ({ points: d.points.map((v) => Math.round(v * k * 10000) / 10000), open: !!d.open })));
  expect(doc.lights).toEqual([{ x: 250, y: 250, bright: 20, dim: 40, colour: '#ffb35c' }]);

  // The imported picture is part of the art: the centre of the editor's own render matches it.
  const centre = await page.evaluate(() => {
    const { scene } = window.__wwEditor!;
    const px = scene.renderRegion(500, 250, 1, 1) as Uint8Array;
    return [px[0], px[1], px[2]];
  });
  const exportedCentre = await page.evaluate(async (b64) => {
    const bmp = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
    const c = new OffscreenCanvas(bmp.width, bmp.height);
    const g = c.getContext('2d')!;
    g.drawImage(bmp, 0, 0);
    return [...g.getImageData(500, 250, 1, 1).data.slice(0, 3)];
  }, file.image);
  for (let i = 0; i < 3; i++) expect(Math.abs(centre[i] - exportedCentre[i])).toBeLessThanOrEqual(24);
});
