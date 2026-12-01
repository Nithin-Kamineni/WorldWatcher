import { describe, expect, it } from 'vitest';
import { createDocument, makeLayer } from './createDocument';
import {
  buildLayerTree,
  canDeleteLayer,
  canMoveLayer,
  groupRowByNumber,
  groupRowId,
  horizontalMove,
  layerItemCount,
  layerKindLabel,
  moveFocus,
  showAllChanges,
  showOnlyChanges,
  type ShownFilter,
} from './layerTree';
import type { Layer, LayerGroupId, LayerKind, MapProjectDoc } from './types';

const ALL: ShownFilter = (g) => g.layers;

/** An atlas map with land + "Ground colour" (terrain) and freshwater (water), plus whatever else
 * the case needs. `makeLayer` gives each one a random id, so the tests key on names. */
function atlas(extra: Partial<Record<LayerGroupId, Layer[]>> = {}): MapProjectDoc {
  const doc = createDocument({ mode: 'atlas', width: 1024, height: 512 });
  for (const g of doc.groups) g.layers.push(...(extra[g.id] ?? []));
  return doc;
}

const byName = (doc: MapProjectDoc, name: string): Layer => doc.groups.flatMap((g) => g.layers).find((l) => l.name === name)!;

describe('layer tree rows', () => {
  it('lists the top group first and the top layer of each group first, and hides empty groups', () => {
    const doc = atlas({ labels: [makeLayer('labels', 'Places')], objects: [makeLayer('stamps', 'Trees'), makeLayer('stamps', 'Towns')] });
    const rows = buildLayerTree(doc, ALL);
    expect(rows.map((r) => `${r.kind}:${r.label}`)).toEqual([
      'group:Labels',
      'layer:Places',
      'group:Objects',
      'layer:Towns', // added last = drawn on top = listed first
      'layer:Trees',
      'group:Terrain',
      'layer:Ground colour',
      'layer:Land',
      'group:Water',
      'layer:Freshwater',
    ]);
    // Paths / Regions / Effects / Overlay hold nothing on a new atlas map and are not listed.
    expect(rows.some((r) => r.label === 'Paths')).toBe(false);
  });

  it('gives each layer row its index in the group, not in the shown list', () => {
    const doc = atlas({ objects: [makeLayer('stamps', 'Trees'), makeLayer('stamps', 'Towns')] });
    // One floor's worth of a battlemap-style filter: only "Towns" is listed.
    const shown: ShownFilter = (g) => g.layers.filter((l) => l.name !== 'Trees');
    const row = buildLayerTree(doc, shown).find((r) => r.label === 'Towns')!;
    expect(row.index).toBe(1);
    expect(row.groupSize).toBe(2);
  });

  it('a collapsed group keeps its header and drops its layers', () => {
    const doc = atlas({ labels: [makeLayer('labels', 'Places')] });
    const rows = buildLayerTree(doc, ALL, new Set<LayerGroupId>(['terrain']));
    expect(rows.find((r) => r.label === 'Terrain')?.collapsed).toBe(true);
    expect(rows.some((r) => r.label === 'Land')).toBe(false);
    expect(rows.some((r) => r.label === 'Freshwater')).toBe(true);
  });
});

describe('focus movement', () => {
  it('steps row by row and clamps at both ends', () => {
    const doc = atlas();
    const rows = buildLayerTree(doc, ALL);
    const first = rows[0].id;
    expect(moveFocus(rows, null, 1)).toBe(first);
    expect(moveFocus(rows, first, -1)).toBe(first);
    expect(moveFocus(rows, first, 1)).toBe(rows[1].id);
    expect(moveFocus(rows, rows[rows.length - 1].id, 1)).toBe(rows[rows.length - 1].id);
    expect(moveFocus([], null, 1)).toBeNull();
  });

  it('steps straight over a collapsed group', () => {
    const doc = atlas();
    const rows = buildLayerTree(doc, ALL, new Set<LayerGroupId>(['terrain']));
    // Terrain's header, then Water's - the two terrain layers are not rows at all.
    const at = rows.findIndex((r) => r.id === groupRowId('terrain'));
    expect(moveFocus(rows, rows[at].id, 1)).toBe(groupRowId('water'));
  });

  it('left collapses a group, does nothing on a collapsed one, and goes to the parent from a layer', () => {
    const doc = atlas();
    const open = buildLayerTree(doc, ALL);
    expect(horizontalMove(open, groupRowId('terrain'), -1)).toEqual({ type: 'collapse', groupId: 'terrain' });
    expect(horizontalMove(open, byName(doc, 'Land').id, -1)).toEqual({ type: 'focus', id: groupRowId('terrain') });
    expect(horizontalMove(open, byName(doc, 'Land').id, 1)).toBeNull();
    const shut = buildLayerTree(doc, ALL, new Set<LayerGroupId>(['terrain']));
    expect(horizontalMove(shut, groupRowId('terrain'), -1)).toBeNull();
    expect(horizontalMove(shut, groupRowId('terrain'), 1)).toEqual({ type: 'expand', groupId: 'terrain' });
    // Right on an open group steps into it: its first (= top) layer.
    expect(horizontalMove(open, groupRowId('terrain'), 1)).toEqual({ type: 'focus', id: byName(doc, 'Ground colour').id });
    expect(horizontalMove(open, 'nope', -1)).toBeNull();
  });

  it('Alt+N numbers the groups in on-screen order, and skips an unlisted one', () => {
    const doc = atlas({ labels: [makeLayer('labels', 'Places')] });
    const rows = buildLayerTree(doc, ALL);
    expect(groupRowByNumber(rows, 1)).toBeNull(); // Overlay: empty, so not listed
    expect(groupRowByNumber(rows, 2)).toBe(groupRowId('labels'));
    expect(groupRowByNumber(rows, 7)).toBe(groupRowId('terrain'));
    expect(groupRowByNumber(rows, 8)).toBe(groupRowId('water'));
    expect(groupRowByNumber(rows, 9)).toBeNull();
  });
});

describe('item counts', () => {
  it('counts a stamps layer\'s objects', () => {
    const stamps = makeLayer('stamps', 'Trees');
    const doc = atlas({ objects: [stamps] });
    expect(layerItemCount(doc, stamps)).toBe(0);
    doc.objects[stamps.id] = [{ id: 'o1', asset: 'a', x: 0, y: 0 }, { id: 'o2', asset: 'a', x: 1, y: 1 }];
    expect(layerItemCount(doc, stamps)).toBe(2);
  });

  it('counts every collection that lives on a vector layer kind, on that layer only', () => {
    const paths = makeLayer('paths', 'Roads');
    const other = makeLayer('paths', 'Borders');
    const labels = makeLayer('labels', 'Places');
    const walls = makeLayer('walls', 'Walls');
    const doc = atlas({ paths: [paths, other], labels: [labels], overlay: [walls] });
    doc.paths = [{ id: 'p1', layer: paths.id, points: [] }, { id: 'p2', layer: other.id, points: [] }] as unknown as MapProjectDoc['paths'];
    // A paths layer counts its shapes too (both live on `paths` layers).
    doc.shapes = [{ id: 's1', layer: paths.id, shape: 'rect', points: [] }] as unknown as MapProjectDoc['shapes'];
    doc.labels = [{ id: 'l1', layer: labels.id, text: 'Hill' }] as unknown as MapProjectDoc['labels'];
    doc.walls = [{ id: 'w1', layer: walls.id, points: [] }] as unknown as MapProjectDoc['walls'];
    doc.doors = [{ id: 'd1', layer: walls.id, points: [] }, { id: 'd2', layer: walls.id, points: [] }] as unknown as MapProjectDoc['doors'];
    expect(layerItemCount(doc, paths)).toBe(2);
    expect(layerItemCount(doc, other)).toBe(1);
    expect(layerItemCount(doc, labels)).toBe(1);
    expect(layerItemCount(doc, walls)).toBe(3);
  });

  it('is null for the raster kinds, so no count is drawn', () => {
    const doc = atlas();
    for (const kind of ['land', 'freshwater', 'colourPaint'] as LayerKind[]) {
      const layer = doc.groups.flatMap((g) => g.layers).find((l) => l.kind === kind)!;
      expect(layerItemCount(doc, layer)).toBeNull();
    }
    expect(layerItemCount(doc, makeLayer('filter', 'Night'))).toBeNull();
    expect(layerItemCount(doc, makeLayer('elevation', 'Height'))).toBeNull();
  });
});

describe('what may move and what may go', () => {
  it('fixes land and freshwater, and leaves the rest alone', () => {
    const extra = makeLayer('labels', 'Places');
    const doc = atlas({ labels: [extra] });
    expect(canDeleteLayer(byName(doc, 'Land'))).toBe(false);
    expect(canDeleteLayer(byName(doc, 'Freshwater'))).toBe(false);
    expect(canDeleteLayer(extra)).toBe(true);
    // Unexplored and elevation stay deletable, exactly as today (ensure*Layer puts them back).
    expect(canDeleteLayer(makeLayer('unexplored', 'Unexplored'))).toBe(true);
    expect(canDeleteLayer(makeLayer('elevation', 'Height'))).toBe(true);
  });

  it('refuses to move the only layer in a group', () => {
    const doc = atlas({ labels: [makeLayer('labels', 'Places')] });
    expect(canMoveLayer(doc, byName(doc, 'Places'))).toBe(false);
    expect(canMoveLayer(doc, byName(doc, 'Ground colour'))).toBe(true);
    expect(canMoveLayer(doc, byName(doc, 'Land'))).toBe(false);
  });

  it('names a layer kind the way the details card reads it', () => {
    expect(layerKindLabel('labels')).toBe('labels layer');
    expect(layerKindLabel('texturePaint')).toBe('texture layer');
    expect(layerKindLabel('pins')).toBe('pin group');
  });
});

describe('show only / show all', () => {
  it('hides every other listed layer and shows this one, and reports only real changes', () => {
    const doc = atlas({ labels: [makeLayer('labels', 'Places')] });
    const land = byName(doc, 'Land');
    const changes = showOnlyChanges(doc, land.id, ALL);
    expect(changes.find((c) => c.id === land.id)).toBeUndefined(); // already visible
    expect(changes.every((c) => c.visible === false)).toBe(true);
    expect(changes).toHaveLength(3); // Ground colour, Freshwater, Places
    // Running it twice changes nothing more.
    for (const c of changes) byName(doc, doc.groups.flatMap((g) => g.layers).find((l) => l.id === c.id)!.name).visible = false;
    expect(showOnlyChanges(doc, land.id, ALL)).toEqual([]);
  });

  it('turns a hidden target back on', () => {
    const doc = atlas();
    const land = byName(doc, 'Land');
    land.visible = false;
    expect(showOnlyChanges(doc, land.id, ALL)).toContainEqual({ id: land.id, visible: true });
  });

  it('leaves layers the panel does not list alone (another floor)', () => {
    const hidden = makeLayer('stamps', 'Other floor');
    const doc = atlas({ objects: [makeLayer('stamps', 'Trees'), hidden] });
    const shown: ShownFilter = (g) => g.layers.filter((l) => l.id !== hidden.id);
    expect(showOnlyChanges(doc, byName(doc, 'Trees').id, shown).some((c) => c.id === hidden.id)).toBe(false);
  });

  it('show all turns on only what is off', () => {
    const doc = atlas();
    expect(showAllChanges(doc, ALL)).toEqual([]);
    const land = byName(doc, 'Land');
    land.visible = false;
    expect(showAllChanges(doc, ALL)).toEqual([{ id: land.id, visible: true }]);
  });
});
