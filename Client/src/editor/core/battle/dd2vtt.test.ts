import { describe, expect, it } from 'vitest';
import { validate } from '../automation/schema';
import { createDocument, makeLayer } from '../document/createDocument';
import { FILTER_DEFAULTS, type DoorItem, type LightItem, type WallItem } from '../document/battle';
import type { MapProjectDoc } from '../document/types';
import {
  DD2VTT_SCHEMA,
  ambientToArgb,
  argbToAmbient,
  argbToHex,
  buildDd2vtt,
  buildVttImportDocument,
  clampPxPerGrid,
  hexToArgb,
  parseDd2vtt,
  vttFileStem,
  type Dd2Vtt,
} from './dd2vtt';

/** A 10 x 6 square battlemap (140 px, 5 ft) with two walls, three doors (one open, one secret),
 * three lights and a night filter. */
function sample(over: (d: MapProjectDoc) => void = () => undefined): MapProjectDoc {
  const doc = createDocument({ mode: 'battlemap', width: 1400, height: 840 });
  const all = doc.groups.flatMap((g) => g.layers);
  const wl = all.find((l) => l.kind === 'walls')!.id;
  const ll = all.find((l) => l.kind === 'lights')!.id;
  const walls: WallItem[] = [
    { id: 'w1', layer: wl, points: [0, 0, 1400, 0, 1400, 840] },
    { id: 'w2', layer: wl, points: [280, 140, 280, 560], candidate: 'geometry' },
  ];
  const doors: DoorItem[] = [
    { id: 'd1', layer: wl, points: [280, 560, 280, 700] },
    { id: 'd2', layer: wl, points: [420, 140, 560, 140], open: true },
    { id: 'd3', layer: wl, points: [700, 280, 700, 420], open: true, secret: true },
  ];
  const lights: LightItem[] = [
    { id: 'q1', layer: ll, x: 210, y: 210, bright: 20, dim: 40, colour: '#FFB35C' },
    { id: 'q2', layer: ll, x: 700, y: 350, bright: 15, dim: 30, colour: '#8fb6ff', intensity: 0.5, ignoreWalls: true },
    { id: 'q3', layer: ll, x: 1050, y: 630, bright: 0, dim: 0, colour: '#ffffff' },
  ];
  doc.walls = walls;
  doc.doors = doors;
  doc.lights = lights;
  doc.groups.find((g) => g.id === 'effects')!.layers.push(makeLayer('filter', 'Night', { ...FILTER_DEFAULTS.night, strength: 0.6 }));
  over(doc);
  return doc;
}

const withImage = (f: Dd2Vtt): Dd2Vtt => ({ ...f, image: 'iVBORw0KGgo=' });

describe('dd2vtt colour + ambient conversions', () => {
  it('round-trips colours through ARGB hex', () => {
    expect(hexToArgb('#FFB35C')).toBe('ffffb35c');
    expect(hexToArgb('#000000', 128)).toBe('80000000');
    expect(argbToHex('ffffb35c')).toBe('#ffb35c');
    expect(argbToHex('#8fb6ff')).toBe('#8fb6ff');
    expect(argbToHex('nope')).toBeNull();
  });
  it('turns the floor ambient into an ambient light colour and back', () => {
    expect(ambientToArgb(0)).toBe('ffffffff');
    expect(ambientToArgb(1)).toBe('ff000000');
    expect(ambientToArgb(0.6)).toBe('ff666666');
    expect(argbToAmbient('ff666666')).toBeCloseTo(0.6, 2);
    expect(argbToAmbient('ffffffff')).toBe(0);
    expect(argbToAmbient(undefined)).toBe(0);
  });
  it('clamps px per grid', () => {
    expect(clampPxPerGrid(3)).toBe(10);
    expect(clampPxPerGrid(9999)).toBe(512);
    expect(clampPxPerGrid(NaN)).toBe(100);
  });
});

describe('dd2vtt export', () => {
  it('validates against the Universal VTT schema', () => {
    const { file } = buildDd2vtt(sample(), 'f1', 100);
    expect(validate(DD2VTT_SCHEMA, withImage(file))).toEqual([]);
    // The schema really checks: a missing key, a wrong unit type and a 1-point wall all fail.
    const bad = withImage(file) as unknown as Record<string, unknown>;
    expect(validate(DD2VTT_SCHEMA, { ...bad, resolution: undefined }).length).toBeGreaterThan(0);
    expect(validate(DD2VTT_SCHEMA, { ...bad, line_of_sight: [[{ x: 1, y: 2 }]] }).length).toBeGreaterThan(0);
    expect(validate(DD2VTT_SCHEMA, { ...bad, lights: [{ position: { x: 0, y: 0 }, range: '4', intensity: 1, color: 'ffffffff', shadows: true }] }).length).toBeGreaterThan(0);
    expect(validate(DD2VTT_SCHEMA, { ...bad, environment: { baked_lighting: false, ambient_light: '#fff' } }).length).toBeGreaterThan(0);
  });

  it('puts everything in grid units with the image at pixels_per_grid', () => {
    const ex = buildDd2vtt(sample(), 'f1', 100);
    const f = ex.file;
    expect(f.format).toBe(0.3);
    expect(f.resolution).toEqual({ map_origin: { x: 0, y: 0 }, map_size: { x: 10, y: 6 }, pixels_per_grid: 100 });
    expect([ex.imageWidth, ex.imageHeight]).toEqual([1000, 600]);
    expect(f.line_of_sight).toEqual([
      [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 6 }],
      [{ x: 2, y: 1 }, { x: 2, y: 4 }],
    ]);
    expect(f.objects_line_of_sight).toEqual([]);
    expect(f.portals[0]).toEqual({ position: { x: 2, y: 4.5 }, bounds: [{ x: 2, y: 4 }, { x: 2, y: 5 }], rotation: 1.5708, closed: true, freestanding: false });
    expect(f.portals[1]).toMatchObject({ position: { x: 3.5, y: 1 }, rotation: 0, closed: false });
    // Secret doors go out closed, even when open in the editor.
    expect(f.portals[2].closed).toBe(true);
    expect(f.environment).toEqual({ baked_lighting: false, ambient_light: 'ff666666' });
    // Range in squares from the DIM radius in feet; the 0 ft light is left out.
    expect(f.lights).toEqual([
      { position: { x: 1.5, y: 1.5 }, range: 8, intensity: 1, color: 'ffffb35c', shadows: true },
      { position: { x: 5, y: 2.5 }, range: 6, intensity: 0.5, color: 'ff8fb6ff', shadows: false },
    ]);
    expect(f.image).toBe('');
    expect(ex.summary).toEqual({ walls: 2, doors: 3, secretDoors: 1, lights: 2, pxPerGrid: 100, squares: { x: 10, y: 6 } });
  });

  it('is independent of the export px per grid except for the image size', () => {
    const a = buildDd2vtt(sample(), 'f1', 70);
    const b = buildDd2vtt(sample(), 'f1', 256);
    expect(a.file.line_of_sight).toEqual(b.file.line_of_sight);
    expect([a.imageWidth, b.imageWidth]).toEqual([700, 2560]);
  });

  it('a shifted grid moves the origin, so integer grid coordinates stay on grid lines', () => {
    const doc = sample((d) => {
      d.canvas.grid.offsetX = 35;
      d.canvas.grid.offsetY = -70;
    });
    const f = buildDd2vtt(doc, 'f1', 140).file;
    expect(f.resolution.map_origin).toEqual({ x: -0.25, y: -0.5 });
    expect(f.line_of_sight[1][0]).toEqual({ x: 1.75, y: 0.5 });
  });

  it('exports one floor: items on layers of other floors stay out', () => {
    const doc = sample((d) => {
      d.floors = [{ id: 'f1', name: 'Ground floor' }, { id: 'f2', name: 'Cellar' }];
      const wl2 = makeLayer('walls', 'Cellar walls');
      wl2.floor = 'f2';
      d.groups.find((g) => g.id === 'overlay')!.layers.push(wl2);
      d.walls.push({ id: 'w9', layer: wl2.id, points: [0, 0, 140, 140] });
    });
    expect(buildDd2vtt(doc, 'f1').file.line_of_sight).toHaveLength(2);
    expect(buildDd2vtt(doc, 'f2').file.line_of_sight).toEqual([[{ x: 0, y: 0 }, { x: 1, y: 1 }]]);
    expect(vttFileStem('Crypt', doc, 'f2')).toBe('Crypt - Cellar');
    expect(vttFileStem('Crypt', sample(), 'f1')).toBe('Crypt');
  });
});

describe('dd2vtt import', () => {
  let n = 0;
  const ids = (c: string) => `${c[0]}${++n}`;

  it('parses leniently: bad entries are skipped and counted', () => {
    const p = parseDd2vtt({
      format: 0.2,
      resolution: { map_origin: { x: 0, y: 0 }, map_size: { x: 4, y: 4 }, pixels_per_grid: 50 },
      line_of_sight: [[{ x: 0, y: 0 }, { x: 4, y: 0 }], [{ x: 1, y: 'a' }, { x: 2, y: 2 }], [{ x: 0, y: 0 }]],
      objects_line_of_sight: [[{ x: 1, y: 1 }, { x: 2, y: 1 }]],
      portals: [{ bounds: [{ x: 0, y: 1 }, { x: 0, y: 2 }], closed: false }, { bounds: [] }],
      lights: [{ position: { x: 1, y: 1 }, range: 0 }, { position: { x: 2, y: 2 }, range: 3, color: 'ff00ff00' }],
      environment: { baked_lighting: true, ambient_light: 'ff000000' },
    });
    expect(p.walls).toHaveLength(2); // one from objects_line_of_sight
    expect(p.portals).toEqual([{ a: { x: 0, y: 1 }, b: { x: 0, y: 2 }, closed: false }]);
    expect(p.lights).toEqual([{ position: { x: 2, y: 2 }, range: 3, intensity: 1, colour: '#00ff00', shadows: true }]);
    expect(p.skipped).toBe(4);
    expect(p.bakedLighting).toBe(true);
    expect(() => parseDd2vtt({ format: 0.3 })).toThrow(/pixels_per_grid/);
    expect(() => parseDd2vtt([])).toThrow();
  });

  it('builds a battlemap sized to the picture with the picture as a locked stamp', () => {
    const p = parseDd2vtt({ format: 0.3, resolution: { map_origin: { x: 0.5, y: 0 }, map_size: { x: 20, y: 10 }, pixels_per_grid: 128 }, line_of_sight: [], portals: [], lights: [], environment: { baked_lighting: false, ambient_light: 'ffffffff' } });
    const plan = buildVttImportDocument(p, { editorAssetId: 'ea1', imageWidth: 2560, imageHeight: 1280, sourceWidth: 2560, sourceHeight: 1280 }, { ids });
    const d = plan.doc;
    expect(d.mode).toBe('battlemap');
    expect([d.canvas.width, d.canvas.height]).toEqual([2560, 1280]);
    expect(d.canvas.grid.pxPerSquare).toBe(128);
    expect(d.canvas.grid.offsetX).toBe(64); // origin 0.5 -> grid lines at 64 + n*128
    const layer = d.groups.find((g) => g.id === 'objects')!.layers[0];
    expect(layer).toMatchObject({ kind: 'stamps', name: 'Imported map', locked: true });
    expect(d.objects[layer.id]).toEqual([{ id: 'vttimage', asset: 'ea1', x: 0, y: 0 }]);
    expect(plan.summary.night).toBe(0);
    expect(d.groups.flatMap((g) => g.layers).some((l) => l.kind === 'filter')).toBe(false);
  });

  it('scales a source over 16K down, and a shrunk stored picture back up', () => {
    const p = parseDd2vtt({ resolution: { map_origin: { x: 0, y: 0 }, map_size: { x: 80, y: 40 }, pixels_per_grid: 256 }, line_of_sight: [[{ x: 0, y: 0 }, { x: 80, y: 0 }]] });
    const plan = buildVttImportDocument(p, { editorAssetId: 'ea', imageWidth: 8192, imageHeight: 4096, sourceWidth: 20480, sourceHeight: 10240 }, { ids });
    expect([plan.doc.canvas.width, plan.doc.canvas.height]).toEqual([16384, 8192]);
    expect(plan.doc.canvas.grid.pxPerSquare).toBeCloseTo(204.8, 6);
    expect(plan.doc.walls[0].points).toEqual([0, 0, 16384, 0]);
    const stamp = Object.values(plan.doc.objects)[0][0];
    expect(stamp.scale).toBe(2);
  });

  it('a dark, unbaked ambient becomes a night filter', () => {
    const p = parseDd2vtt({ resolution: { pixels_per_grid: 100 }, environment: { baked_lighting: false, ambient_light: 'ff333333' } });
    const plan = buildVttImportDocument(p, { editorAssetId: 'e', imageWidth: 1000, imageHeight: 1000, sourceWidth: 1000, sourceHeight: 1000 }, { ids });
    const night = plan.doc.groups.flatMap((g) => g.layers).find((l) => l.kind === 'filter');
    expect(night?.params).toMatchObject({ filter: 'night' });
    expect(night?.params.strength as number).toBeCloseTo(0.8, 2);
  });
});

describe('dd2vtt golden round trip: export -> import -> the same walls, doors and lights', () => {
  const roundTrip = (ppg: number) => {
    const doc = sample();
    const ex = buildDd2vtt(doc, 'f1', ppg);
    // What reaches the importer is the JSON text.
    const parsed = parseDd2vtt(JSON.parse(JSON.stringify(withImage(ex.file))));
    let n = 0;
    const plan = buildVttImportDocument(parsed, { editorAssetId: 'img', imageWidth: ex.imageWidth, imageHeight: ex.imageHeight, sourceWidth: ex.imageWidth, sourceHeight: ex.imageHeight }, { ids: (c) => `${c}${++n}` });
    return { doc, plan, k: ppg / doc.canvas.grid.pxPerSquare };
  };

  for (const ppg of [140, 100, 70]) {
    it(`at ${ppg} px per grid`, () => {
      const { doc, plan, k } = roundTrip(ppg);
      const d = plan.doc;
      expect([d.canvas.width, d.canvas.height]).toEqual([Math.round(1400 * k), Math.round(840 * k)]);
      expect(d.canvas.grid.pxPerSquare).toBe(ppg);
      const close = (a: number[], b: number[]) => {
        expect(a).toHaveLength(b.length);
        a.forEach((v, i) => expect(v).toBeCloseTo(b[i] * k, 1));
      };
      expect(d.walls).toHaveLength(doc.walls.length);
      d.walls.forEach((w, i) => close(w.points, doc.walls[i].points));
      expect(d.doors).toHaveLength(3);
      d.doors.forEach((dr, i) => close(dr.points, doc.doors[i].points));
      expect(d.doors.map((x) => !!x.open)).toEqual([false, true, false]); // the secret door came back closed
      expect(d.lights).toHaveLength(2);
      d.lights.forEach((l, i) => {
        const src = doc.lights[i];
        expect(l.x).toBeCloseTo(src.x * k, 1);
        expect(l.y).toBeCloseTo(src.y * k, 1);
        expect(l.dim).toBe(src.dim);
        expect(l.bright).toBe(src.dim / 2);
        expect(l.colour).toBe(src.colour.toLowerCase());
        expect(l.intensity).toBe(src.intensity);
        expect(!!l.ignoreWalls).toBe(!!src.ignoreWalls);
      });
      expect(plan.summary.night).toBeCloseTo(0.6, 2);
      // Exporting the import again gives the same file (golden: the format is a fixed point).
      const again = buildDd2vtt(d, d.floors![0].id, ppg).file;
      const first = buildDd2vtt(doc, 'f1', ppg).file;
      expect(again.line_of_sight).toEqual(first.line_of_sight);
      expect(again.portals).toEqual(first.portals);
      expect(again.lights).toEqual(first.lights);
      expect(again.resolution).toEqual(first.resolution);
    });
  }
});
