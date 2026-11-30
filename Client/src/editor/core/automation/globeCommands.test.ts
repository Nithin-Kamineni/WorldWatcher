import { beforeEach, describe, expect, it } from 'vitest';
import { Editor, type ProjectApi } from '../Editor';
import { MemorySpillStore } from '../commands/History';
import { createDocument } from '../document/createDocument';
import { MemoryJournalStore } from '../io/journal';
import { syncCodec } from '../raster/codec';
import { registerBuiltinTools } from '../tools/builtinTools';
import { editorBindings } from '../keymap/bindings';
import { effectiveKey } from '../keymap/keymap';
import { globeAvailable, globeShown, globeUi, hideGlobe, leaveGlobeFor, setGlobeSurface, showGlobe, toggleGlobe, toolOnGlobe } from '../globe/globeState';
import { tangentCamera } from '../globe/globeMath';
import { canvasToImage, imageToCanvas } from '../globe/globeState';
import { PIN_HEAD_ABOVE_PX, hitPin } from '../atlas/pinActions';
import { createAutomationRegistry, type AutomationHost } from './index';
import type { CommandRegistry } from './registry';

const api: ProjectApi = {
  saveDocument: async () => ({ revision: 2 }),
  missingTiles: async () => [],
  putTile: async () => undefined,
  fetchTiles: async () => new Map(),
};

const VIEW = { width: 800, height: 600 };
let editor: Editor;
let registry: CommandRegistry;
let host: AutomationHost;

async function open(projection: 'flat' | 'equirect', mode: 'atlas' | 'battlemap' = 'atlas') {
  const document =
    mode === 'atlas' ? createDocument({ mode, width: 2048, height: 1024, projection }) : createDocument({ mode, width: 1400, height: 1400, pxPerSquare: 140, feetPerSquare: 5 });
  editor = await Editor.open(
    { id: 'p1', name: 'Map', revision: 1, document },
    { api, codec: syncCodec, journalStore: new MemoryJournalStore(), spill: new MemorySpillStore(), ramCapBytes: 64 << 20, diskCapBytes: 1 << 30, autosaveMs: 0 },
  );
  registerBuiltinTools(editor);
  editor.camera.fit({ x: 0, y: 0, width: editor.doc.canvas.width, height: editor.doc.canvas.height }, VIEW.width, VIEW.height, 32);
}

async function run(name: string, args: Record<string, unknown> = {}) {
  const r = await registry.runBatch(host, [{ name, args }]);
  if (!r.ok) throw new Error(r.error);
  return { result: r.results[0].result as Record<string, unknown>, steps: r.steps };
}

beforeEach(async () => {
  await open('equirect');
  registry = createAutomationRegistry();
  host = {
    editor: () => editor,
    viewSize: () => VIEW,
    listProjects: async () => [],
    createProject: async () => {
      throw new Error('n/a');
    },
    openProject: async () => editor,
    navigate: async () => ({ path: '/' }),
    exportProject: async () => {
      throw new Error('n/a');
    },
  };
});

describe('globe availability and switching', () => {
  it('only equirect atlas maps have a globe', async () => {
    expect(globeAvailable(editor)).toBe(true);
    await open('flat');
    expect(globeAvailable(editor)).toBe(false);
    expect(showGlobe(editor, VIEW)).toBe(false);
    await expect(run('globe.show')).rejects.toThrow(/only 2:1 equirectangular atlas maps/);
    await open('flat', 'battlemap');
    expect(globeAvailable(editor)).toBe(false);
  });

  it('show centres on the flat view centre at about its scale; Flat restores the flat camera', async () => {
    const before = { x: editor.camera.x, y: editor.camera.y, zoom: editor.camera.zoom };
    const { result, steps } = await run('globe.show');
    expect(steps).toBe(0); // view state: never an undo step
    expect(result.shown).toBe(true);
    const cam = globeUi(editor).camera;
    // fit() centres the whole map: its centre is lon 0, lat 0
    expect(cam.lon).toBeCloseTo(0, 6);
    expect(cam.lat).toBeCloseTo(0, 6);
    expect(cam.width).toBe(800);
    expect(cam.zoom).toBeGreaterThanOrEqual(1);
    editor.camera.set(1, 2, 3); // the globe view moves the flat camera onto its tangent meanwhile
    await run('globe.hide');
    expect(globeShown(editor)).toBe(false);
    expect({ x: editor.camera.x, y: editor.camera.y, zoom: editor.camera.zoom }).toEqual(before);
  });

  it('"Open flat view here" puts the flat camera on the globe centre', async () => {
    await run('globe.show', { lon: 45, lat: 30, zoom: 3 });
    const cam = globeUi(editor).camera;
    const t = tangentCamera(cam, 2048, 1024);
    const { result } = await run('globe.hide', { here: true });
    expect(result.shown).toBe(false);
    expect(editor.camera.zoom).toBeCloseTo(t.zoom);
    const centre = editor.camera.screenToWorld({ x: 400, y: 300 });
    // lon 45 -> x = 0.625 W; lat 30 -> y = 60/180 H
    expect(centre.x).toBeCloseTo(0.625 * 2048, 3);
    expect(centre.y).toBeCloseTo((60 / 180) * 1024, 3);
  });

  it('toggle (Alt+G) flips between the views; the binding is Alt+G on atlas maps only', () => {
    expect(toggleGlobe(editor, VIEW)).toBe(true);
    expect(globeShown(editor)).toBe(true);
    expect(toggleGlobe(editor, VIEW)).toBe(false);
    expect(globeShown(editor)).toBe(false);
    const def = editorBindings(editor.tools.values()).find((d) => d.id === 'view.globe')!;
    expect(effectiveKey(def, {}, 'atlas')).toBe('Alt+G');
    expect(effectiveKey(def, {}, 'battlemap')).toBe('');
  });

  it('show without a view size centres on the first globe frame (pendingCentre)', () => {
    showGlobe(editor, null);
    expect(globeUi(editor).pendingCentre).toBe(true);
    hideGlobe(editor);
  });
});

describe('tools on the globe', () => {
  it('pin, label, select, pan and (Session 2) the brushes and stamps work on the globe; picking any other tool goes Flat', () => {
    for (const id of ['pin', 'label', 'select', 'pan', 'landBrush', 'stamp', 'scatter']) expect(toolOnGlobe(editor.tools.get(id)), id).toBe(true);
    for (const id of ['path', 'territory', 'lasso', 'measure', 'zoom']) {
      const t = editor.tools.get(id);
      if (t) expect(toolOnGlobe(t), id).toBe(false);
    }
    showGlobe(editor, VIEW);
    expect(leaveGlobeFor(editor, editor.tools.get('pin'))).toBe(false);
    expect(globeShown(editor)).toBe(true);
    expect(leaveGlobeFor(editor, editor.tools.get('landBrush'))).toBe(false);
    expect(leaveGlobeFor(editor, editor.tools.get('lasso'))).toBe(true);
    expect(globeShown(editor)).toBe(false);
  });
});

describe('globe.pointer / lookAt', () => {
  it('maps canvas px to image px; off the sphere is { onGlobe: false }', async () => {
    await expect(run('globe.pointer', { x: 400, y: 300 })).rejects.toThrow(/not showing/);
    await run('globe.show', { lon: 0, lat: 0, zoom: 1 });
    const { result: c } = await run('globe.pointer', { x: 400, y: 300 });
    expect(c.onGlobe).toBe(true);
    expect(c.x as number).toBeCloseTo(1024, 6);
    expect(c.y as number).toBeCloseTo(512, 6);
    const { result: off } = await run('globe.pointer', { x: 2, y: 2 });
    expect(off).toEqual({ onGlobe: false });
  });

  it('lookAt turns the globe; the pointer at the centre then lands on that point', async () => {
    await run('globe.show');
    await run('globe.lookAt', { lon: -120, lat: 40, zoom: 2 });
    const cam = globeUi(editor).camera;
    expect(cam.zoom).toBe(2);
    const { result } = await run('globe.pointer', { x: 400, y: 300 });
    expect(result.lon as number).toBeCloseTo(-120, 6);
    expect(result.lat as number).toBeCloseTo(40, 6);
    expect(result.x as number).toBeCloseTo((60 / 360) * 2048, 4);
  });

  it('a pin placed at the globe pointer lands at that image point (one undo step)', async () => {
    await run('globe.show', { lon: 30, lat: 10, zoom: 2 });
    const { result: p } = await run('globe.pointer', { x: 520, y: 260 });
    const { steps } = await run('pin.add', { x: p.x as number, y: p.y as number });
    expect(steps).toBe(1);
    expect(editor.doc.pins).toHaveLength(1);
    expect(editor.doc.pins[0].x).toBeCloseTo(p.x as number, 6);
    expect(editor.doc.pins[0].y).toBeCloseTo(p.y as number, 6);
    // and it projects back to where it was clicked, on the visible side
    const s = globeUi(editor).camera.imageToScreen(editor.doc.pins[0].x, editor.doc.pins[0].y, 2048, 1024);
    expect(s.x).toBeCloseTo(520, 3);
    expect(s.y).toBeCloseTo(260, 3);
    expect(s.depth).toBeGreaterThan(0);
  });

  it('hits a pin by its projected marker anywhere on the globe, not by the tangent camera (GLB-S1)', async () => {
    await run('globe.show', { lon: 0, lat: 0, zoom: 1.5 });
    // Far from the centre, near the limb: the tangent camera's zoom is wrong here.
    const { result: p } = await run('globe.pointer', { x: 640, y: 180 });
    await run('pin.add', { x: p.x as number, y: p.y as number });
    const pin = editor.doc.pins[0];
    const tip = imageToCanvas(editor, pin.x, pin.y)!;
    expect(tip.x).toBeCloseTo(640, 3);
    // The marker's head stands PIN_HEAD_ABOVE_PX above the tip IN SCREEN PX.
    const head = canvasToImage(editor, tip.x, tip.y - PIN_HEAD_ABOVE_PX)!;
    expect(hitPin(editor, head.x, head.y)?.id).toBe(pin.id);
    const beside = canvasToImage(editor, tip.x + 40, tip.y - PIN_HEAD_ABOVE_PX)!;
    expect(hitPin(editor, beside.x, beside.y)).toBeNull();
    // Turned to the far side: no hit and no canvas point.
    await run('globe.lookAt', { lon: 180, lat: 0 });
    expect(imageToCanvas(editor, pin.x, pin.y)).toBeNull();
    expect(hitPin(editor, pin.x, pin.y)).toBeNull();
    // Flat view: the flat camera again.
    hideGlobe(editor);
    expect(imageToCanvas(editor, pin.x, pin.y)).toEqual(editor.camera.worldToScreen({ x: pin.x, y: pin.y }));
  });
});

describe('globe.screenshot / options / state', () => {
  it('screenshot needs the globe showing and a drawing surface', async () => {
    await expect(run('globe.screenshot')).rejects.toThrow(/not showing/);
    await run('globe.show');
    await expect(run('globe.screenshot')).rejects.toThrow(/not drawing/);
    let settled = 0;
    setGlobeSurface(editor, {
      settled: async () => {
        settled++;
      },
      screenshot: async () => 'data:image/png;base64,AAAA',
      stats: () => ({ shown: true, textureWidth: 2048, textureHeight: 1024, dirtyTiles: 0, tilesDrawn: 0, fullDraws: 1, lastUpdateMs: 0, maxUpdateMs: 0, lastFullMs: 12, pinsShown: 0, bytes: 1 }),
    });
    const { result } = await run('globe.screenshot');
    expect(result.dataUrl).toBe('data:image/png;base64,AAAA');
    expect(result.width).toBe(800);
    expect(settled).toBe(1);
    const { result: st } = await run('globe.state');
    expect((st.texture as { textureWidth: number }).textureWidth).toBe(2048);
    setGlobeSurface(editor, null);
  });

  it('options toggle the graticule and lighting', async () => {
    const { result } = await run('globe.options', { graticule: false, lighting: false });
    expect(result.graticule).toBe(false);
    expect(result.lighting).toBe(false);
    const { result: st } = await run('globe.state');
    expect(st.available).toBe(true);
    expect(st.shown).toBe(false);
  });

  it('every globe command is registered', () => {
    for (const n of ['globe.show', 'globe.hide', 'globe.lookAt', 'globe.pointer', 'globe.stroke', 'globe.screenshot', 'globe.options', 'globe.state']) expect(registry.has(n), n).toBe(true);
  });
});

describe('globe.stroke (GLB6)', () => {
  it('drags the land brush across the seam as one undo step; refuses flat-only tools', async () => {
    await expect(run('globe.stroke', { tool: 'landBrush', points: [{ x: 400, y: 300 }] })).rejects.toThrow(/not showing/);
    await run('globe.show', { lon: 180, lat: 0, zoom: 1 }); // the seam runs down the middle
    await expect(run('globe.stroke', { tool: 'lasso', points: [{ x: 400, y: 300 }] })).rejects.toThrow(/flat view only/);
    const { result, steps } = await run('globe.stroke', { tool: 'landBrush', options: { size: 40, hardness: 0.9, strength: 1, roughness: 0 }, points: [{ x: 370, y: 300 }, { x: 385, y: 300 }, { x: 415, y: 300 }, { x: 430, y: 300 }] });
    expect(result.samples).toBe(4);
    expect(steps).toBe(1);
    const land = editor.rasterFor(editor.doc.groups.flatMap((g) => g.layers).find((l) => l.kind === 'land')!.id);
    expect(land.sample(2047, 512)).toBe(255);
    expect(land.sample(0, 512)).toBe(255);
    expect(land.sample(1024, 512)).toBe(0);
    expect(editor.history.snapshot().labels).toEqual(['Paint land (via automation)']);
  });
});
