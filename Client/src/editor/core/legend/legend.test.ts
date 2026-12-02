import { describe, expect, it } from 'vitest';
import { createDocument, makeLayer } from '../document/createDocument';
import type { Layer, LayerGroupId, MapProjectDoc } from '../document/types';
import type { RegionItem } from '../document/vector';
import { buildLegend, type LegendModel } from './legend';

const sq = (x: number, y: number, s: number): number[] => [x, y, x + s, y, x + s, y + s, x, y + s];

function addLayer(doc: MapProjectDoc, group: LayerGroupId, kind: Layer['kind'], name: string, params: Record<string, unknown> = {}, id?: string): Layer {
  const l = makeLayer(kind, name, params);
  if (id) l.id = id;
  doc.groups.find((g) => g.id === group)!.layers.push(l);
  return l;
}

/** A 4000 x 2000 atlas: two kingdoms left / right, a province, roads, sea lanes, settlements by
 * tier, a GM-only lair group, a hidden domain layer, stamps, a river. */
function fixture() {
  const doc = createDocument({ mode: 'atlas', width: 4000, height: 2000 });
  const kingdoms = addLayer(doc, 'regions', 'regions', 'Kingdoms', { worldgenPeople: 'kingdoms' }, 'kingdoms');
  const provinces = addLayer(doc, 'regions', 'regions', 'Provinces', { fill: false, worldgenPeople: 'provinces' }, 'provinces');
  const cultures = addLayer(doc, 'regions', 'regions', 'Cultures', { domain: true }, 'cultures');
  cultures.visible = false; // as S6 makes it
  const roads = addLayer(doc, 'paths', 'paths', 'Roads', {}, 'roads');
  const lanes = addLayer(doc, 'paths', 'paths', 'Sea lanes', {}, 'lanes');
  const towns = addLayer(doc, 'overlay', 'pins', 'Settlements', { colour: '#7a2e1f', glyph: 'city', worldgenPeople: 'settlements' }, 'towns');
  const lairs = addLayer(doc, 'overlay', 'pins', 'Monster lairs', { colour: '#6b1d1d', glyph: 'skull' }, 'lairs');
  lairs.gmOnly = true;
  const trees = addLayer(doc, 'objects', 'stamps', 'Forests', {}, 'trees');
  const base = { borderWidth: 4, borderStyle: 'solid' as const, innerOpacity: 0.3 };
  doc.regions = [
    { id: 'k1', layer: kingdoms.id, points: sq(0, 0, 1500), name: 'Aldmark', colour: '#aa3333', level: 'kingdom', ...base },
    { id: 'k2', layer: kingdoms.id, points: sq(2500, 0, 1000), name: 'Brevoy', colour: '#3333aa', level: 'kingdom', factionId: '00000000-0000-0000-0000-000000000001', ...base },
    { id: 'k3', layer: kingdoms.id, points: sq(2600, 1200, 300), name: 'Secret Order', colour: '#33aa33', gmOnly: true, ...base },
    { id: 'p1', layer: provinces.id, points: sq(100, 100, 500), name: 'West March', colour: '#aa3333', level: 'province', parentId: 'k1', ...base },
    { id: 'c1', layer: cultures.id, points: sq(0, 0, 4000), name: 'Aldish', colour: '#888800', ...base },
  ];
  doc.paths = [
    { id: 'r1', layer: roads.id, points: [100, 100, 900, 900], style: 'solid', colour: '#5a3d22', width: 6 },
    { id: 'r2', layer: roads.id, points: [100, 900, 900, 100], style: 'dashed', colour: '#6b4a2b', width: 5 },
    { id: 's1', layer: lanes.id, points: [3000, 1500, 3800, 1900], style: 'dotted', colour: '#5d7180', width: 5 },
  ];
  doc.pins = [
    { id: 'n1', layer: towns.id, x: 500, y: 500, tier: 2 },
    { id: 'n2', layer: towns.id, x: 600, y: 500, tier: 4 },
    { id: 'n3', layer: towns.id, x: 3000, y: 500, tier: 2 },
    { id: 'n4', layer: towns.id, x: 3100, y: 600, tier: 5 },
    { id: 'n5', layer: lairs.id, x: 700, y: 700, tier: 3 },
  ];
  doc.objects = { [trees.id]: [{ id: 'o1', asset: 'oak', x: 200, y: 200 }, { id: 'o2', asset: 'oak', x: 300, y: 200 }, { id: 'o3', asset: 'pine', x: 3200, y: 300 }, { id: 'o4', asset: 'peak', x: 250, y: 250 }] };
  doc.rivers = [{ id: 'rv1', points: [3500, 100, 3600, 1800], width: 6, roughness: 0.3, meander: 10, fadeIn: true, taper: true, seed: 1 }];
  return { doc, cultures, towns, roads };
}

const assetInfo = (id: string) => ({ oak: { name: 'Oak', category: 'trees' }, pine: { name: 'Pine', category: 'trees' }, peak: { name: 'Peak', category: 'mountains' } })[id];

const sectionOf = (m: LegendModel, id: string) => m.sections.find((s) => s.id === id);
const labels = (m: LegendModel, id: string) => sectionOf(m, id)?.entries.map((e) => e.label) ?? [];

describe('buildLegend', () => {
  it('lists what the whole map draws, by section', () => {
    const { doc, cultures } = fixture();
    cultures.visible = true;
    const m = buildLegend({ doc, assetInfo });
    expect(m.empty).toBe(false);
    expect(m.sections.map((s) => s.id)).toEqual(['territories', 'borders', 'routes', 'water', 'places', 'symbols']);
    // Biggest first; the province is a border, not a territory; the domain layer is its own entry.
    expect(labels(m, 'territories')).toEqual(['Aldmark', 'Brevoy', 'Secret Order', 'Cultures']);
    expect(labels(m, 'borders')).toEqual(['Kingdom border', 'Province border']);
    const prov = sectionOf(m, 'borders')!.entries[1].swatch;
    expect(prov.kind === 'line' && prov.dash).toBeTruthy();
    // Roads have two styles on one layer -> one row per style; sea lanes one style -> the layer name.
    expect(labels(m, 'routes').sort()).toEqual(['Roads (dashed)', 'Roads (solid)', 'Sea lanes']);
    expect(labels(m, 'water')).toEqual(['River']);
    // Settlements split by tier, capital first; the GM can see the lair group.
    expect(labels(m, 'places')).toEqual(['Capital', 'Town', 'Village', 'Monster lairs']);
    expect(sectionOf(m, 'places')!.entries[0].count).toBe(2);
    // Stamps by category, the most used asset as the swatch.
    expect(sectionOf(m, 'symbols')!.entries).toEqual([
      { id: 'symbol-trees', label: 'Trees', swatch: { kind: 'stamp', assetId: 'oak' }, count: 3 },
      { id: 'symbol-mountains', label: 'Mountains', swatch: { kind: 'stamp', assetId: 'peak' }, count: 1 },
    ]);
  });

  it('uses the live faction colour, never for a secret territory', () => {
    const { doc } = fixture();
    const m = buildLegend({ doc, regionColour: (r: RegionItem) => (r.factionId ? '#123456' : r.colour) });
    const brevoy = sectionOf(m, 'territories')!.entries.find((e) => e.label === 'Brevoy')!;
    expect(brevoy.swatch).toMatchObject({ kind: 'fill', colour: '#123456' });
  });

  it('on screen: only what touches the rect', () => {
    const { doc } = fixture();
    const m = buildLegend({ doc, assetInfo, rect: { x: 0, y: 0, width: 1000, height: 1000 } });
    expect(labels(m, 'territories')).toEqual(['Aldmark']);
    expect(labels(m, 'routes').sort()).toEqual(['Roads (dashed)', 'Roads (solid)']);
    expect(sectionOf(m, 'water')).toBeUndefined();
    expect(labels(m, 'places')).toEqual(['Capital', 'Town', 'Monster lairs']);
    expect(sectionOf(m, 'places')!.entries[0].count).toBe(1);
    expect(labels(m, 'symbols')).toEqual(['Trees', 'Mountains']);
    expect(sectionOf(m, 'symbols')!.entries[0].count).toBe(2);
  });

  it('a view-hidden layer and a hidden layer are left out; a view-shown one comes back', () => {
    const { doc, cultures, towns, roads } = fixture();
    const m = buildLegend({ doc, hiddenLayerIds: new Set([towns.id, roads.id]) });
    expect(labels(m, 'places')).toEqual(['Monster lairs']);
    expect(labels(m, 'routes')).toEqual(['Sea lanes']);
    // Cultures is hidden by its eye ...
    expect(labels(m, 'territories')).not.toContain('Cultures');
    // ... and shown by the view.
    expect(labels(buildLegend({ doc, shownLayerIds: new Set([cultures.id]) }), 'territories')).toContain('Cultures');
  });

  it('pins finer than the group shows are not listed', () => {
    const { doc, towns } = fixture();
    towns.params.showFromTier = 2;
    expect(labels(buildLegend({ doc }), 'places')).toEqual(['Capital', 'Monster lairs']);
  });

  it('a player copy drops GM-only layers and secret territory names', () => {
    const { doc } = fixture();
    const m = buildLegend({ doc, player: true, regionColour: () => '#000000' });
    expect(labels(m, 'places')).toEqual(['Capital', 'Town', 'Village']);
    expect(labels(m, 'territories')).not.toContain('Secret Order');
    // The player filter strips the faction link, so the faction colour is never asked for either.
    expect(sectionOf(m, 'territories')!.entries.find((e) => e.label === 'Brevoy')!.swatch).toMatchObject({ colour: '#000000' });
  });

  it('overflow goes to `more`', () => {
    const { doc } = fixture();
    const m = buildLegend({ doc, maxPerSection: 2 });
    const t = sectionOf(m, 'territories')!;
    expect(t.entries.map((e) => e.label)).toEqual(['Aldmark', 'Brevoy']);
    expect(t.more).toBe(1);
    expect(sectionOf(m, 'places')!.more).toBe(2);
  });

  it('battlemaps list walls, doors, secret doors (GM) and lights', () => {
    const doc = createDocument({ mode: 'battlemap', width: 2000, height: 2000 });
    const walls = doc.groups.flatMap((g) => g.layers).find((l) => l.kind === 'walls')!;
    const lights = doc.groups.flatMap((g) => g.layers).find((l) => l.kind === 'lights')!;
    doc.walls = [{ id: 'w1', layer: walls.id, points: [0, 0, 100, 0] }, { id: 'w2', layer: walls.id, points: [0, 0, 0, 100], candidate: 'opencv' }];
    doc.doors = [{ id: 'd1', layer: walls.id, points: [0, 0, 10, 0] }, { id: 'd2', layer: walls.id, points: [0, 0, 10, 0], secret: true }];
    doc.lights = [{ id: 'q1', layer: lights.id, x: 5, y: 5, bright: 20, dim: 40, colour: '#ffb35c' }];
    const m = buildLegend({ doc });
    expect(labels(m, 'battle')).toEqual(['Wall', 'Door', 'Secret door (GM only)', 'Light']);
    expect(sectionOf(m, 'battle')!.entries[0].count).toBe(1);
    expect(sectionOf(buildLegend({ doc, player: true }), 'battle')).toBeUndefined();
  });

  it('empty map -> empty model; the key is stable and follows the content', () => {
    const empty = buildLegend({ doc: createDocument({ mode: 'atlas', width: 1000, height: 1000 }) });
    expect(empty).toMatchObject({ sections: [], empty: true });
    const { doc } = fixture();
    const a = buildLegend({ doc, assetInfo });
    const b = buildLegend({ doc: structuredClone(doc), assetInfo });
    expect(b.key).toBe(a.key);
    expect(a.key).not.toBe(empty.key);
    // A pan that keeps the same things on screen keeps the key; one that changes them does not.
    const r1 = buildLegend({ doc, assetInfo, rect: { x: 0, y: 0, width: 1000, height: 1000 } });
    const r2 = buildLegend({ doc, assetInfo, rect: { x: 10, y: 10, width: 1000, height: 1000 } });
    const r3 = buildLegend({ doc, assetInfo, rect: { x: 2900, y: 0, width: 1000, height: 1000 } });
    expect(r2.key).toBe(r1.key);
    expect(r3.key).not.toBe(r1.key);
    const ids = a.sections.flatMap((s) => s.entries.map((e) => e.id));
    expect(new Set(ids).size).toBe(ids.length);
  });
});
