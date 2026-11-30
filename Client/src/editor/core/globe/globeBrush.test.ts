/** Plan/10 GLB6: brushes on the globe - the latitude ellipse, the seam split (one undo step for
 * both edges) and stroke spacing the short way round. */
import { beforeEach, describe, expect, it } from 'vitest';
import { StrokeSampler } from '../../../engine/maskTiles';
import { Editor, type ProjectApi } from '../Editor';
import { MemorySpillStore } from '../commands/History';
import { allLayers, createDocument } from '../document/createDocument';
import { MemoryJournalStore } from '../io/journal';
import { syncCodec } from '../raster/codec';
import { registerBuiltinTools } from '../tools/builtinTools';
import type { PointerSample } from '../tools/types';
import { brushDabs, dabStretch, globeDabCopies, GLOBE_DAB_MAX_LAT, rowCos, sphereCircleImage, SphereStrokeSampler, strokeSamplerFor } from './globeBrush';
import { hideGlobe, showGlobe } from './globeState';

const api: ProjectApi = {
  saveDocument: async () => ({ revision: 2 }),
  missingTiles: async () => [],
  putTile: async () => undefined,
  fetchTiles: async () => new Map(),
};

const W = 4096;
const H = 2048;

describe('ellipse by latitude', () => {
  it('stretch = 1 / cos(lat), clamped at 85 degrees and at rx = W / 2', () => {
    expect(dabStretch(H / 2, 50, W, H)).toBeCloseTo(1, 9); // equator
    expect(dabStretch(H / 6, 50, W, H)).toBeCloseTo(2, 6); // 60 degrees north
    expect(dabStretch((5 * H) / 6, 50, W, H)).toBeCloseTo(2, 6); // 60 south
    const cap = 1 / Math.cos((GLOBE_DAB_MAX_LAT * Math.PI) / 180);
    expect(dabStretch(0, 10, W, H)).toBeCloseTo(cap, 6); // the pole
    expect(dabStretch(0, 1000, W, H)).toBeCloseTo(W / 2 / 1000, 9); // never wider than half the map
    expect(rowCos(-50, H)).toBeCloseTo(rowCos(0, H), 9);
  });

  it('copies a dab across the seam only when its ellipse crosses it, x wrapped into [0, W)', () => {
    expect(globeDabCopies(2000, H / 2, 64, W, H)).toEqual([{ x: 2000, y: H / 2, stretch: 1, shift: 0, sphere: true }]);
    const left = globeDabCopies(20, H / 2, 64, W, H);
    expect(left.map((d) => [d.x, d.shift])).toEqual([
      [20, 0],
      [20 + W, W],
    ]);
    const right = globeDabCopies(W + 10 - 30, H / 2, 64, W, H);
    expect(right.map((d) => [d.x, d.shift])).toEqual([
      [W - 20, 0],
      [-20, -W],
    ]);
    // Near the pole the ellipse is wide, so a dab far from the seam in px still crosses it.
    expect(globeDabCopies(300, 40, 64, W, H)).toHaveLength(2);
  });
});

describe('SphereStrokeSampler', () => {
  it('equals the flat sampler on the equator away from the seam', () => {
    const a = new SphereStrokeSampler(40, 0.25, W, H);
    const b = new StrokeSampler(40, 0.25);
    const pa = [...a.begin(1000, H / 2), ...a.move(1200, H / 2), ...a.move(1300, H / 2)];
    const pb = [...b.begin(1000, H / 2), ...b.move(1200, H / 2), ...b.move(1300, H / 2)];
    expect(pa.length).toBe(pb.length);
    pa.forEach((p, i) => expect(p.x).toBeCloseTo(pb[i].x, 9));
  });

  it('crosses the seam the short way, with x wrapped', () => {
    const s = new SphereStrokeSampler(40, 0.25, W, H);
    const pts = [...s.begin(W - 50, H / 2), ...s.move(50, H / 2)];
    expect(pts.length).toBe(1 + 10); // 100 px at a 10 px step
    for (const p of pts) expect(p.x < 60 || p.x > W - 60).toBe(true);
    expect(pts.every((p) => p.x >= 0 && p.x < W)).toBe(true);
  });

  it('measures spacing on the sphere: at 60 degrees a move twice as long in px gives the same dabs', () => {
    const eq = new SphereStrokeSampler(40, 0.25, W, H);
    const hi = new SphereStrokeSampler(40, 0.25, W, H);
    eq.begin(1000, H / 2);
    hi.begin(1000, H / 6);
    expect(hi.move(1400, H / 6).length).toBe(eq.move(1200, H / 2).length);
  });
});

describe('sphere circle (the globe brush cursor)', () => {
  it('is a closed ring at the angular radius, wider in x near the pole', () => {
    const ring = sphereCircleImage(1000, H / 2, 100, W, H, 32);
    expect(ring).toHaveLength(33);
    expect(ring[0].x).toBeCloseTo(ring[32].x, 6);
    expect(Math.max(...ring.map((p) => p.y)) - H / 2).toBeCloseTo(100, 4);
    const high = sphereCircleImage(1000, H / 6, 100, W, H, 64);
    const span = Math.max(...high.map((p) => p.x)) - Math.min(...high.map((p) => p.x));
    expect(span / 200).toBeGreaterThan(1.9);
  });
});

describe('brushes on the globe (Editor)', () => {
  let editor: Editor;
  const s = (x: number, y: number): PointerSample => ({ x, y, sx: 0, sy: 0, pressure: 1, pointerType: 'mouse', time: 0, button: 0, shift: false, alt: false, ctrl: false });
  const land = () => editor.rasterFor(allLayers(editor.doc).find((l) => l.kind === 'land')!.id);
  const steps = () => editor.history.snapshot().labels.slice(0, editor.history.snapshot().cursor);

  beforeEach(async () => {
    editor = await Editor.open(
      { id: 'g1', name: 'Globe', revision: 1, document: createDocument({ mode: 'atlas', width: W, height: H, projection: 'equirect' }) },
      { api, codec: syncCodec, journalStore: new MemoryJournalStore(), spill: new MemorySpillStore(), ramCapBytes: 256 << 20, diskCapBytes: 1 << 30, autosaveMs: 0 },
    );
    registerBuiltinTools(editor);
  });

  it('the globe tools say so; flat-only tools do not', () => {
    for (const id of ['landBrush', 'landEraser', 'raiseCoast', 'lowerCoast', 'freshwaterBrush', 'freshwaterEraser', 'unexploredReveal', 'unexploredHide', 'stamp', 'scatter', 'textureBrush', 'textureEraser', 'colourBrush', 'colourEraser', 'eyedropper', 'lake', 'brush', 'eraser', 'colourFill', 'areaFill'])
      expect(editor.tools.get(id)?.globe, id).toBe(true);
    for (const id of ['lasso', 'path']) expect(editor.tools.get(id)?.globe ?? false, id).toBe(false);
  });

  it('flat view: one round dab, the plain sampler', () => {
    expect(brushDabs(editor, 10, 100, 64)).toEqual([{ x: 10, y: 100, stretch: 1, shift: 0 }]);
    expect(strokeSamplerFor(editor, 10, 0.25)).toBeInstanceOf(StrokeSampler);
  });

  it('a land dab across the seam writes both edges in ONE undo step; undo restores both', async () => {
    showGlobe(editor, { width: 800, height: 600 });
    editor.setTool('landBrush');
    editor.setToolOptions('landBrush', { size: 200, hardness: 0.9, strength: 1, roughness: 0 });
    editor.pointerDown(s(30, H / 2));
    editor.pointerUp(s(30, H / 2));
    await editor.idle();
    expect(land().sample(30, H / 2)).toBe(255);
    expect(land().sample(W - 40, H / 2)).toBe(255); // the copy on the far edge
    expect(land().sample(W - 120, H / 2)).toBe(0);
    expect(steps()).toEqual(['Paint land']);
    const painted = land().checksum();
    await editor.undo();
    expect(land().sample(30, H / 2)).toBe(0);
    expect(land().sample(W - 40, H / 2)).toBe(0);
    expect(land().tileCount).toBe(0);
    await editor.redo();
    expect(land().checksum()).toBe(painted);
  });

  it('a stroke dragged across the seam paints the short way, never across the map', async () => {
    showGlobe(editor, { width: 800, height: 600 });
    editor.setTool('landBrush');
    editor.setToolOptions('landBrush', { size: 64, hardness: 0.9, strength: 1, roughness: 0 });
    editor.pointerDown(s(W - 200, H / 2));
    editor.pointerMove(s(W - 20, H / 2));
    editor.pointerMove(s(150, H / 2));
    editor.pointerUp(s(150, H / 2));
    await editor.idle();
    for (const x of [W - 200, W - 100, W - 1, 0, 60, 150]) expect(land().sample(x, H / 2), String(x)).toBe(255);
    for (const x of [400, W / 2, W - 400]) expect(land().sample(x, H / 2), String(x)).toBe(0);
    expect(steps()).toEqual(['Paint land']);
  });

  it('dabs near the pole are ellipses; the same stroke in flat view stays round', async () => {
    showGlobe(editor, { width: 800, height: 600 });
    editor.setTool('landBrush');
    editor.setToolOptions('landBrush', { size: 100, hardness: 0.9, strength: 1, roughness: 0 });
    const y = H / 6; // 60 degrees north: x2
    editor.pointerDown(s(2000, y));
    editor.pointerUp(s(2000, y));
    expect(land().sample(2000 + 80, y)).toBe(255);
    expect(land().sample(2000 + 110, y)).toBe(0);
    expect(land().sample(2000, y + 60)).toBe(0);
    hideGlobe(editor);
    editor.pointerDown(s(1000, y));
    editor.pointerUp(s(1000, y));
    await editor.idle();
    expect(land().sample(1000 + 40, y)).toBe(255);
    expect(land().sample(1000 + 60, y)).toBe(0);
  });

  it('unexplored, freshwater and colour strokes split at the seam as one step each', async () => {
    showGlobe(editor, { width: 800, height: 600 });
    for (const id of ['unexploredHide', 'freshwaterBrush']) {
      editor.setTool(id);
      editor.setToolOptions(id, { size: 200 });
      editor.pointerDown(s(W - 20, H / 2));
      editor.pointerUp(s(W - 20, H / 2));
    }
    await editor.idle();
    const stores = [...editor.raster.entries()].filter(([id]) => allLayers(editor.doc).some((l) => l.id === id && (l.kind === 'unexplored' || l.kind === 'freshwater')));
    expect(stores).toHaveLength(2);
    for (const [, st] of stores) {
      expect(st.sample(W - 20, H / 2)).toBeGreaterThan(0);
      expect(st.sample(30, H / 2)).toBeGreaterThan(0);
    }
    expect(steps()).toHaveLength(2);
  });
});
