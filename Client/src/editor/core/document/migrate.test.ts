import { describe, expect, it } from 'vitest';
import { createDocument } from './createDocument';
import { DocumentVersionError, migrate } from './migrate';
import { SCHEMA_VERSION } from './types';

const HASH = 'a'.repeat(64);

/** Stored shapes this build must open. Add one whenever SCHEMA_VERSION moves. */
const FIXTURES = {
  /** Pre-release v0: flat `layers`, no groups, no schemaVersion. */
  v0Flat: {
    mode: 'atlas',
    canvas: { width: 4096, height: 2048 },
    layers: [
      { id: 'land', kind: 'land', name: 'Land' },
      { id: 'p1', kind: 'colourPaint', name: 'Forest tint', opacity: 0.5, params: { colour: '#2f5d2a' } },
      { id: 's1', kind: 'stamps', name: 'Trees' },
    ],
    raster: { tileSize: 512, tiles: [{ layer: 'p1', key: 3, hash: HASH }] },
  },
  /** v1 as Phase 1 writes it, with fields a later phase added that v1 doesn't know. */
  v1WithFuture: {
    ...createDocument({ mode: 'battlemap', width: 8120, height: 8120 }),
    // Lights are still untyped (Phase 7); labels (Phase 6) and pins (Phase 8) are typed and normalised.
    lights: [{ id: 'l1', text: 'The Crypt', futureField: true }],
    futureTopLevel: { keep: 'me?' },
  },
};

describe('migrate', () => {
  it('a fresh document round-trips unchanged', () => {
    const doc = createDocument({ mode: 'atlas', width: 8192, height: 4096 });
    expect(migrate(JSON.parse(JSON.stringify(doc)))).toEqual(doc);
  });

  it('upgrades a v0 flat-layers document into groups', () => {
    const doc = migrate(FIXTURES.v0Flat);
    expect(doc.schemaVersion).toBe(SCHEMA_VERSION);
    expect(doc.canvas).toMatchObject({ width: 4096, height: 2048 });
    const terrain = doc.groups.find((g) => g.id === 'terrain')!;
    expect(terrain.layers.map((l) => l.id)).toEqual(['land', 'p1']);
    expect(terrain.layers[1]).toMatchObject({ opacity: 0.5, params: { colour: '#2f5d2a' }, visible: true, locked: false });
    expect(doc.groups.find((g) => g.id === 'objects')!.layers.map((l) => l.id)).toEqual(['s1']);
    expect(doc.raster.tiles).toEqual([{ layer: 'p1', key: 3, hash: HASH }]);
  });

  it('keeps later-phase content it does not understand inside known collections', () => {
    const doc = migrate(FIXTURES.v1WithFuture);
    expect(doc.lights).toEqual([{ id: 'l1', text: 'The Crypt', futureField: true }]);
    expect(doc.mode).toBe('battlemap');
    expect(doc.canvas.grid.kind).toBe('square');
  });

  it('refuses a newer schema instead of mangling it', () => {
    expect(() => migrate({ schemaVersion: SCHEMA_VERSION + 1 })).toThrow(DocumentVersionError);
  });

  it('opens junk as an empty atlas instead of crashing', () => {
    for (const junk of [null, 42, 'x', [], { canvas: 'no', groups: 'no', raster: { tiles: 'no' } }]) {
      const doc = migrate(junk);
      expect(doc.mode).toBe('atlas');
      expect(doc.groups.find((g) => g.id === 'terrain')!.layers[0].id).toBe('land');
    }
  });

  it('clamps out-of-range numbers and drops broken layers, duplicates and bad tile refs', () => {
    const doc = migrate({
      schemaVersion: 1,
      mode: 'atlas',
      canvas: { width: 999999, height: -5, grid: { pxPerSquare: 0 } },
      groups: [
        {
          id: 'terrain',
          layers: [
            { id: 'a', kind: 'colourPaint', opacity: 7 },
            { id: 'a', kind: 'colourPaint' }, // duplicate id
            { id: 'b', kind: 'teleporter' }, // unknown kind
            'garbage',
          ],
        },
        { id: 'nonsense', layers: [{ id: 'c', kind: 'colourPaint' }] },
      ],
      raster: { tiles: [{ layer: 'a', key: 1, hash: HASH }, { layer: 'a', key: 1, hash: HASH }, { layer: 'ghost', key: 2, hash: HASH }, { layer: 'a', key: -1, hash: HASH }, { layer: 'a', key: 5, hash: 'short' }] },
    });
    expect(doc.canvas.width).toBe(16384);
    expect(doc.canvas.height).toBe(256);
    expect(doc.canvas.grid.pxPerSquare).toBe(8);
    const ids = doc.groups.flatMap((g) => g.layers.map((l) => l.id));
    expect(ids).toEqual(['land', 'a']); // land re-added for an atlas, duplicates/unknowns dropped
    expect(doc.groups.find((g) => g.id === 'terrain')!.layers[1].opacity).toBe(1);
    expect(doc.raster.tiles).toEqual([{ layer: 'a', key: 1, hash: HASH }]);
  });

  it('files a layer stored under the wrong group back where its kind belongs', () => {
    const doc = migrate({ schemaVersion: 1, groups: [{ id: 'labels', layers: [{ id: 'x', kind: 'colourPaint' }] }] });
    expect(doc.groups.find((g) => g.id === 'terrain')!.layers.map((l) => l.id)).toContain('x');
    expect(doc.groups.find((g) => g.id === 'labels')!.layers).toEqual([]);
  });
});
