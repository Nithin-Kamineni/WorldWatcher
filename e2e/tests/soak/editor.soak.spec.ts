import type { Page } from '@playwright/test';
import { test, expect } from '../flows/scratch';
import { SoakSession, batch, cmd, editorPixelCheck, recordFrames, rng, soakConfig, soakSelected, waitForAutomation } from './harness';

/** Editor soak (Plan/07 Phase 9, decision 10): an 8K atlas and an 8K battlemap in alternating
 * blocks (10 minutes each in the hour), driving every tool - land / texture / colour brushes,
 * scatter, stamps, paths, territories, labels, walls, doors, lights, floors - through the
 * automation registry and real pointer input (brush drags, wheel zoom), with undo/redo bursts,
 * a save every 2 min, exports at 25 and 55 min and a forced context loss every 10 min.
 *
 * Content stays bounded: each kind of item is a FIFO - past its cap the oldest goes - so a flat
 * heap at the end means "nothing leaks", not "the map stopped growing".
 *
 *   npm run soak                        (60 min, RTX)       SOAK_MINUTES=10 npm run soak:igpu
 *   SOAK_MINUTES=2 npx playwright test --project=soak tests/soak/editor.soak.spec.ts   (harness check) */

const ATLAS = { w: 8192, h: 4096 };
const SQ = 128;
const SQUARES = 64; // 64 x 128 = 8192
const BM = SQ * SQUARES;

type Fifo = string[];

function capFifo(list: Fifo, cap: number): string[] {
  return list.length > cap ? list.splice(0, list.length - cap) : [];
}

const circle = (cx: number, cy: number, r: number, n = 10, aspect = 0.8, phase = 0) =>
  Array.from({ length: n + 1 }, (_, i) => {
    const a = (i / n) * Math.PI * 2 + phase;
    return { x: Math.round(cx + Math.cos(a) * r), y: Math.round(cy + Math.sin(a) * r * aspect) };
  });

async function canvasBox(page: Page) {
  const box = await page.getByTestId('editor-canvas').boundingBox();
  if (!box) throw new Error('no editor canvas');
  return box;
}

test('editor soak: 8K atlas + 8K battlemap, every tool, saves, exports, context losses', async ({ page, scratch }) => {
  test.skip(!soakSelected(), 'Soak runs only with --project=soak / soak-igpu / desktop-soak (npm run soak).');
  const cfg = soakConfig();
  test.setTimeout((cfg.minutes + 30) * 60_000);
  const session = new SoakSession(page, 'editor', test.info(), 'atlas');
  const R = rng(9001);
  const exports: string[] = [];

  // ---------------------------------------------------------------- setup (not timed)
  await page.goto(scratch.worldUrl('/atlas'));
  await waitForAutomation(page);
  const atlasId = (await cmd(page, 'project.create', { worldId: scratch.world.id, name: 'Soak Atlas 8K', width: ATLAS.w, height: ATLAS.h })).projectId as string;
  scratch.track('map-projects', atlasId);
  await cmd(page, 'landmass.generate', { pattern: 'continent', seed: 4242 });
  const groundLayer = (await cmd(page, 'layer.add', { kind: 'texturePaint', name: 'Ground' })).layerId as string;
  const forestLayer = (await cmd(page, 'objects.layer.add', { name: 'Forest' })).layerId as string;
  const trees = ((await cmd(page, 'asset.search', { categories: ['trees'], limit: 4 })).items ?? []).map((t: { id: string }) => t.id) as string[];
  const peaks = ((await cmd(page, 'asset.search', { categories: ['mountains'], limit: 4 })).items ?? []).map((t: { id: string }) => t.id) as string[];
  await cmd(page, 'project.save');

  const bmId = (await cmd(page, 'project.create', { worldId: scratch.world.id, campaignId: scratch.campaign.id, name: 'Soak Battlemap 8K', mode: 'battlemap', squaresX: SQUARES, squaresY: SQUARES, pxPerSquare: SQ })).projectId as string;
  scratch.track('map-projects', bmId);
  const floor0 = (await cmd(page, 'floor.list')).floors[0].id as string;
  const floor1 = (await cmd(page, 'floor.add', { name: 'Cellar' })).floorId as string;
  await cmd(page, 'floor.setActive', { floorId: floor0 });
  await cmd(page, 'project.save');

  // ---------------------------------------------------------------- per-mode state
  const atlasState = { paths: [] as Fifo, labels: [] as Fifo, territories: [] as Fifo, stamps: [] as Fifo, scatterSpots: [] as Array<{ x: number; y: number }>, step: 0 };
  const bmState = { rooms: [] as Fifo, doors: [] as Fifo, lights: [] as Fifo, paths: [] as Fifo, labels: [] as Fifo, step: 0, floor: floor0, lastRoom: null as null | { x: number; y: number; w: number } };

  const act = async (what: string, fn: () => Promise<unknown>) => {
    session.debug(what);
    try {
      await fn();
      session.action();
    } catch (e) {
      session.event('note', false, `${what}: ${e instanceof Error ? e.message.split('\n')[0] : String(e)}`);
    }
  };

  // A point on the atlas continent's middle (the wizard's continent fills the centre).
  const atlasPt = () => ({ x: Math.round(ATLAS.w * (0.3 + R() * 0.4)), y: Math.round(ATLAS.h * (0.3 + R() * 0.4)) });
  const bmPt = (margin = 6) => ({ x: (margin + Math.floor(R() * (SQUARES - 2 * margin))) * SQ, y: (margin + Math.floor(R() * (SQUARES - 2 * margin))) * SQ });
  // Raster paint stays in the middle 40% (like atlasPt), so painted coverage - tiles, GPU - saturates
  // during the warm-up and a flat curve means "no leak", not "the floor stopped spreading" (lead,
  // 2026-11-29: painting anywhere grew the battlemap 41 -> 142 tiles in 10 min, failing "no climb").
  // The middle 20%: at 40% a 15-minute run was still spreading (61 -> 71 tiles between blocks 2-3).
  const bmPaintPt = () => ({ x: Math.round(BM * (0.4 + R() * 0.2)), y: Math.round(BM * (0.4 + R() * 0.2)) });

  /** Real pointer: a brush drag through the middle of the canvas (B on the active paint layer). */
  const pointerStroke = async (layerId: string) => {
    await cmd(page, 'layer.select', { layerId });
    const box = await canvasBox(page);
    const cx = box.x + box.width * (0.35 + R() * 0.3);
    const cy = box.y + box.height * (0.35 + R() * 0.3);
    await page.mouse.move(cx, cy);
    await page.keyboard.press('b');
    await page.mouse.down();
    for (let i = 1; i <= 24; i++) {
      await page.mouse.move(cx + Math.cos(i / 4) * 120, cy + Math.sin(i / 3) * 70);
      await page.waitForTimeout(16);
    }
    await page.mouse.up();
  };
  /** Real pointer: wheel zoom in and back out over the canvas. */
  const wheelZoom = async () => {
    const box = await canvasBox(page);
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    for (let i = 0; i < 4; i++) {
      await page.mouse.wheel(0, -120);
      await page.waitForTimeout(40);
    }
    for (let i = 0; i < 4; i++) {
      await page.mouse.wheel(0, 120);
      await page.waitForTimeout(40);
    }
  };
  const undoBurst = async () => {
    await cmd(page, 'history.undo', { steps: 4 });
    await cmd(page, 'history.redo', { steps: 4 });
  };

  const atlasStep = async () => {
    const s = atlasState;
    const k = s.step++ % 12;
    const p = atlasPt();
    switch (k) {
      case 0:
        return act('land.paint', () => cmd(page, 'land.paint', { points: circle(p.x, p.y, 220, 8), size: 260 }));
      case 1:
        return act('splat.paint', () => cmd(page, 'splat.paint', { layerId: groundLayer, material: ['grass', 'sand', 'rock', 'dry-grass'][s.step % 4], size: 300, points: circle(p.x, p.y, 260, 10) }));
      case 2:
        return act('colour.paint', () => cmd(page, 'colour.paint', { colour: ['#6b8f3e', '#8f7a3e', '#3e6b8f'][s.step % 3], opacity: 0.35, size: 360, points: circle(p.x, p.y, 300, 8) }));
      case 3:
        return act('scatter.stroke', async () => {
          await cmd(page, 'scatter.stroke', { points: circle(p.x, p.y, 180, 6), size: 256, clip: 'land', layerId: forestLayer, seed: s.step, ...(trees.length ? { assets: trees } : {}) });
          s.scatterSpots.push(p);
          for (const old of s.scatterSpots.splice(0, Math.max(0, s.scatterSpots.length - 6))) await cmd(page, 'objects.erase', { layer: forestLayer, circle: { x: old.x, y: old.y, r: 340 } });
        });
      case 4:
        return act('stamp.place', async () => {
          if (!peaks.length && !trees.length) return;
          const r = await cmd(page, 'stamp.place', { asset: (peaks.length ? peaks : trees)[s.step % (peaks.length || trees.length)], x: p.x, y: p.y, scale: 1.4 });
          s.stamps.push(r.id);
          const drop = capFifo(s.stamps, 20);
          if (drop.length) await cmd(page, 'objects.erase', { layer: r.layerId, ids: drop });
        });
      case 5:
        return act('path.add', async () => {
          const r = await cmd(page, 'path.add', { points: [p.x, p.y, p.x + 400, p.y - 150, p.x + 900, p.y + 80], style: 'dashed', colour: '#3b2a1a', width: 6 });
          s.paths.push(r.id);
          const drop = capFifo(s.paths, 15);
          if (drop.length) await cmd(page, 'path.remove', { ids: drop });
        });
      case 6:
        return act('territory.add', async () => {
          const r = await cmd(page, 'territory.add', { points: circle(p.x, p.y, 500, 7, 0.8, R()), colour: '#b03a2e', smoothing: 0.5, innerOpacity: 0.2 });
          s.territories.push(r.id);
          const drop = capFifo(s.territories, 6);
          if (drop.length) await cmd(page, 'territory.remove', { ids: drop });
        });
      case 7:
        return act('label.add', async () => {
          const r = await cmd(page, 'label.add', { text: `Soak ${s.step}`, x: p.x, y: p.y, select: false, ...(s.step % 3 === 0 ? { curve: 0.2 } : {}) });
          s.labels.push(r.id);
          const drop = capFifo(s.labels, 15);
          if (drop.length) await cmd(page, 'label.delete', { ids: drop });
        });
      case 8:
        return act('pointer land brush', () => pointerStroke('land'));
      case 9:
        return act('undo/redo burst', undoBurst);
      case 10:
        return act('wheel zoom', wheelZoom);
      default:
        return act('land.erase', () => cmd(page, 'land.erase', { points: circle(p.x, p.y, 120, 6), size: 160 }));
    }
  };

  const bmStep = async () => {
    const s = bmState;
    const k = s.step++ % 11;
    switch (k) {
      case 0:
        return act('wall.add (room)', async () => {
          const p = bmPt();
          const w = (4 + Math.floor(R() * 4)) * SQ;
          const r = await cmd(page, 'wall.add', { points: [p.x, p.y, p.x + w, p.y, p.x + w, p.y + w, p.x, p.y + w], closed: true });
          s.rooms.push(r.id);
          s.lastRoom = { x: p.x, y: p.y, w };
          const drop = capFifo(s.rooms, 12);
          if (drop.length) await cmd(page, 'wall.remove', { ids: drop });
        });
      case 1:
        return act('door.add', async () => {
          const room = s.lastRoom;
          if (!room) return;
          const r = await cmd(page, 'door.add', { x: room.x + room.w / 2, y: room.y });
          s.doors.push(r.id);
          if (s.step % 2) await cmd(page, 'door.set', { id: r.id, open: true });
          const drop = capFifo(s.doors, 8);
          if (drop.length) await cmd(page, 'wall.remove', { ids: drop });
        });
      case 2:
        return act('light.add', async () => {
          const p = bmPt();
          const r = await cmd(page, 'light.add', { x: p.x + SQ / 2, y: p.y + SQ / 2, bright: 20, dim: 40, colour: '#ffb35c', flicker: s.step % 2 ? 'torch' : 'pulse' });
          s.lights.push(r.id);
          const drop = capFifo(s.lights, 10);
          if (drop.length) await cmd(page, 'light.remove', { ids: drop });
        });
      case 3:
        return act('splat.paint (floor)', () => {
          const p = bmPaintPt();
          return cmd(page, 'splat.paint', { material: ['flagstone', 'planks', 'rock'][s.step % 3], size: 4 * SQ, points: circle(p.x, p.y, 3 * SQ, 8, 1) });
        });
      case 4:
        return act('path.add', async () => {
          const p = bmPt();
          const r = await cmd(page, 'path.add', { points: [p.x, p.y, p.x + 6 * SQ, p.y + 2 * SQ, p.x + 12 * SQ, p.y] });
          s.paths.push(r.id);
          const drop = capFifo(s.paths, 10);
          if (drop.length) await cmd(page, 'path.remove', { ids: drop });
        });
      case 5:
        return act('label.add', async () => {
          const p = bmPt();
          const r = await cmd(page, 'label.add', { text: `Room ${s.step}`, x: p.x, y: p.y, select: false });
          s.labels.push(r.id);
          const drop = capFifo(s.labels, 12);
          if (drop.length) await cmd(page, 'label.delete', { ids: drop });
        });
      case 6:
        return act('pointer texture brush', async () => {
          const layers = (await page.evaluate(() => {
            const ed = (window as any).__wwEditor.editor;
            return ed.doc.groups.flatMap((g: any) => g.layers).map((l: any) => ({ id: l.id, kind: l.kind, floor: l.floor ?? null }));
          })) as Array<{ id: string; kind: string; floor: string | null }>;
          const tex = layers.find((l) => l.kind === 'texturePaint' && (l.floor ?? floor0) === s.floor) ?? layers.find((l) => l.kind === 'texturePaint');
          if (tex) await pointerStroke(tex.id);
        });
      case 7:
        return act('undo/redo burst', undoBurst);
      case 8:
        return act('wheel zoom', wheelZoom);
      case 9:
        return act('lights.preview', () => cmd(page, 'lights.preview', { on: s.step % 2 === 0 }));
      default:
        return act('stamp.place', async () => {
          const p = bmPt();
          const found = ((await cmd(page, 'asset.search', { query: 'barrel', limit: 2 })).items ?? []) as Array<{ id: string }>;
          if (found.length) {
            const r = await cmd(page, 'stamp.place', { asset: found[0].id, x: p.x, y: p.y });
            await cmd(page, 'objects.erase', { layer: r.layerId, ids: [r.id] }).catch(() => undefined);
          }
        });
    }
  };

  // ---------------------------------------------------------------- probes + checks
  const standardView = async (mode: 'atlas' | 'battlemap') =>
    cmd(page, 'camera.set', mode === 'atlas' ? { centerX: ATLAS.w / 2, centerY: ATLAS.h / 2, zoom: 0.2 } : { centerX: BM / 2, centerY: BM / 2, zoom: 0.18 });
  /** The same pan every sample: 60 frames right, 60 back, the camera restored. */
  const probe = async () => {
    await standardView(session.block === 'battlemap' ? 'battlemap' : 'atlas');
    return recordFrames(page, () =>
      page.evaluate(async () => {
        const cam = (window as any).__wwEditor.editor.camera;
        const { x, y, zoom } = cam;
        const raf = () => new Promise((r) => requestAnimationFrame(r));
        for (let i = 1; i <= 60; i++) {
          cam.set(x - i * 8, y + Math.sin(i / 10) * 20, zoom);
          await raf();
        }
        for (let i = 59; i >= 0; i--) {
          cam.set(x - i * 8, y, zoom);
          await raf();
        }
        cam.set(x, y, zoom);
      }),
    );
  };
  const lossCheck = () =>
    session.contextLoss(
      editorPixelCheck(page, async () => {
        const mode = session.block === 'battlemap' ? 'battlemap' : 'atlas';
        await standardView(mode);
        const W = mode === 'atlas' ? ATLAS.w : BM;
        const H = mode === 'atlas' ? ATLAS.h : BM;
        return { x: Math.round(W / 2 - 256), y: Math.round(H / 2 - 256), w: 512, h: 512 };
      }),
    );

  const openBlock = async (kind: 'atlas' | 'battlemap') => {
    await session.timed('block', `open the ${kind}`, async () => {
      await cmd(page, 'project.open', { projectId: kind === 'atlas' ? atlasId : bmId });
      await page.waitForFunction(() => (window as any).__wwEditor?.ready && (window as any).__wwEditor.scene.framesRendered > 2, null, { timeout: 90_000 });
      if (kind === 'battlemap') await cmd(page, 'floor.setActive', { floorId: bmState.floor });
      await cmd(page, 'camera.fit', {});
    });
    session.setBlock(kind);
  };

  // ---------------------------------------------------------------- the run
  await cmd(page, 'project.open', { projectId: atlasId });
  await session.start({ atlas: `${ATLAS.w}x${ATLAS.h}`, battlemap: `${BM}x${BM} (${SQUARES}x${SQUARES} at ${SQ} px, 2 floors)`, trees: trees.length, peaks: peaks.length });
  session.setBlock('atlas');
  let nextBlockAt = cfg.blockMin;
  let nextSaveAt = cfg.saveEveryMin;
  let nextLossAt = cfg.lossEveryMin;
  let nextFloorAt = cfg.floorEveryMin;
  const exportsDue = [...cfg.exportsAtMin];

  while (!session.done()) {
    const t = session.min();
    if (session.sampleDue()) await session.sample(probe);
    else if (t >= nextLossAt) {
      nextLossAt += cfg.lossEveryMin;
      await lossCheck();
    } else if (exportsDue.length && t >= exportsDue[0]) {
      exportsDue.shift();
      const r = await session.timed('export', `${session.block} 8K export`, () => cmd(page, 'project.export'), (x: any) => `${x.width}x${x.height}, ${x.pyramidLevels} pyramid levels`);
      if (r?.assetId) exports.push(r.assetId);
    } else if (t >= nextSaveAt) {
      nextSaveAt += cfg.saveEveryMin;
      await session.timed('save', `${session.block} save`, () => cmd(page, 'project.save'), (x: any) => `revision ${x?.revision ?? '?'}`);
    } else if (t >= nextBlockAt) {
      nextBlockAt += cfg.blockMin;
      await session.timed('save', `${session.block} save before switching`, () => cmd(page, 'project.save'));
      await openBlock(session.block === 'atlas' ? 'battlemap' : 'atlas');
      nextFloorAt = session.min() + cfg.floorEveryMin;
    } else if (session.block === 'battlemap' && t >= nextFloorAt) {
      nextFloorAt += cfg.floorEveryMin;
      bmState.floor = bmState.floor === floor0 ? floor1 : floor0;
      await session.timed('floorSwitch', `battlemap floor -> ${bmState.floor === floor0 ? 'ground' : 'cellar'}`, () => cmd(page, 'floor.setActive', { floorId: bmState.floor }));
    } else {
      await (session.block === 'atlas' ? atlasStep() : bmStep());
      await page.waitForTimeout(250);
    }
  }
  if (session.run.rows.length === 0 || session.sampleDue()) await session.sample(probe);
  await session.timed('save', 'final save', () => cmd(page, 'project.save'));
  const result = await session.finish();

  // Leave the editor before the fixture deletes the world (no autosave into a deleted project),
  // and delete the exports (assets are not part of the world).
  await cmd(page, 'app.navigate', { to: 'home' }).catch(() => undefined);
  for (const id of exports) await scratch.api('DELETE', `/assets/${id}`).catch(() => undefined);

  expect(result.verdict.verdict, `soak verdict - see ${result.html}\n${result.verdict.checks.filter((c) => c.status === 'fail').map((c) => `${c.label}: ${c.value} (${c.limit}) ${c.detail ?? ''}`).join('\n')}`).toBe('PASS');
});
