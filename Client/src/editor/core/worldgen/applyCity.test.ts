/** Plan 12 S12: the city generator and the interior generator against a real Editor - a blank map
 * gets its ground, everything is ONE undo step, a re-run replaces only generated items, the record
 * is keyed by document ids, facts / building info, the player filter, and the battlemap interior
 * (walls, doors, lights, one step). */
import { describe, expect, it } from 'vitest';
import { Editor } from '../Editor';
import { MemorySpillStore } from '../commands/History';
import { playerDocument } from '../atlas/visibility';
import { allLayers, createDocument } from '../document/createDocument';
import { MemoryJournalStore } from '../io/journal';
import { syncCodec } from '../raster/codec';
import { createAutomationRegistry } from '../automation';
import { cityBuildingInfo, cityFactsForPin, cityLayer, cityRecordOf, generateCity, removeCity } from './applyCity';
import { generateInterior } from './applyInterior';
import { api } from './peopleFixtures';

async function openMap(mode: 'atlas' | 'battlemap', width: number, height: number): Promise<Editor> {
  const doc = createDocument(mode === 'atlas' ? { mode, width, height, units: { name: 'km', perPixel: 0.0005 } } : { mode, width, height, pxPerSquare: 70, feetPerSquare: 5 });
  return Editor.open(
    { id: 'c1', name: 'Town', revision: 1, document: doc },
    { api, codec: syncCodec, journalStore: new MemoryJournalStore(), spill: new MemorySpillStore(), ramCapBytes: 256 << 20, diskCapBytes: 1 << 30, autosaveMs: 0 },
  );
}

describe('generateCity (editor writes)', () => {
  it('lays a blank map its ground, then the city, as ONE undo step', async () => {
    const ed = await openMap('atlas', 2048, 1366);
    const before = ed.history.snapshot().labels.length;
    const out = await generateCity(ed, { settings: { seed: 5, size: 'village', site: 'river', defences: 'palisade', landmarks: 2 } });
    await ed.idle();
    expect(out.applied).toBe(true);
    expect(out.counts.buildings).toBeGreaterThan(30);
    expect(out.counts.streets).toBeGreaterThan(5);
    expect(ed.history.snapshot().labels.length).toBe(before + 1);
    expect(ed.history.snapshot().labels.at(-1)).toBe('Generate city');
    // the ground: land everywhere (no coast), a recorded river through it
    expect(ed.rasterFor('land').tileCount).toBeGreaterThan(0);
    expect(ed.doc.rivers?.length).toBe(1);
    const rec = cityRecordOf(ed)!;
    expect(rec.stats.buildings).toBe(out.counts.buildings);
    expect(rec.mPerPx).toBeCloseTo(0.5, 5);
    expect(Object.keys(rec.buildings).every((id) => ed.doc.shapes.some((s) => s.id === id))).toBe(true);
    expect(rec.landmarks.every((l) => ed.doc.pins.some((p) => p.id === l.pinId) && !!rec.buildings[l.shapeId])).toBe(true);
    expect(cityLayer(ed, 'buildings')).toBeTruthy();
    // facts and building info
    if (rec.landmarks.length) {
      const f = cityFactsForPin(ed, rec.landmarks[0].pinId)!;
      expect(f.name).toBe(rec.landmarks[0].name);
      expect(f.why.length).toBeGreaterThan(5);
    }
    const anyId = Object.keys(rec.buildings)[0];
    const info = cityBuildingInfo(ed, anyId)!;
    expect(info.widthM).toBeGreaterThan(2);
    expect(info.widthM).toBeGreaterThanOrEqual(info.heightM);
    // players never get the record or the secret places
    const pd = playerDocument(ed.doc);
    expect('city' in pd).toBe(false);
    for (const l of rec.landmarks.filter((e) => e.kind === 'thieves-den' || e.kind === 'fence' || e.kind === 'haunted-house')) expect(pd.pins.some((p) => p.id === l.pinId)).toBe(false);
    await ed.undo();
    expect(ed.doc.city).toBeUndefined();
    expect(ed.doc.shapes.length).toBe(0);
    expect(ed.doc.rivers ?? []).toHaveLength(0);
    expect(allLayers(ed.doc).some((l) => l.params.worldgenCity)).toBe(false);
  });

  it('a re-run replaces only generated items; remove clears them and the record; mPerPx sets the units', async () => {
    const ed = await openMap('atlas', 2048, 1366);
    await generateCity(ed, { settings: { seed: 5, size: 'hamlet', site: 'plain' } });
    await ed.idle();
    const layer = cityLayer(ed, 'buildings')!;
    await ed.editVector('shapes', 'hand', { put: [{ id: 'hHand', layer: layer.id, kind: 'polygon', points: [1, 1, 20, 1, 20, 20], fill: { material: null, colour: '#000000', opacity: 1 } }], remove: [] });
    const out = await generateCity(ed, { settings: { seed: 6, size: 'village' }, mPerPx: 0.25 });
    await ed.idle();
    expect(out.applied).toBe(true);
    expect(ed.doc.canvas.units).toEqual({ name: 'km', perPixel: 0.00025 });
    expect(ed.doc.shapes.some((s) => s.id === 'hHand')).toBe(true);
    expect(ed.doc.shapes.some((s) => s.id.startsWith('ctb5.'))).toBe(false);
    expect(cityRecordOf(ed)!.settings.seed).toBe(6);
    expect(cityRecordOf(ed)!.settings.size).toBe('village');
    expect(await removeCity(ed)).toBe(true);
    await ed.idle();
    expect(ed.doc.city).toBeUndefined();
    expect(ed.doc.shapes.map((s) => s.id)).toEqual(['hHand']);
  });

  it('refuses a battlemap', async () => {
    const ed = await openMap('battlemap', 1400, 1400);
    expect((await generateCity(ed, {})).applied).toBe(false);
  });

  it('city.generate / city.info / interior.generate run through the registry', async () => {
    const ed = await openMap('atlas', 2048, 1366);
    const host = { editor: () => ed, viewSize: () => null } as never;
    const reg = createAutomationRegistry();
    const res = await reg.runBatch(host, [
      { name: 'city.generate', args: { seed: 3, size: 'hamlet', site: 'crossroads', defences: 'none' } },
      { name: 'city.info', args: {} },
    ]);
    expect(res.ok, res.error).toBe(true);
    const info = res.results[1].result as { city: boolean; districts: unknown[] };
    expect(info.city).toBe(true);
    expect(info.districts.length).toBeGreaterThan(0);
  });
});

describe('generateInterior (battlemap)', () => {
  it('lays rooms, walls, doors and lights as ONE undo step and replaces itself', async () => {
    const ed = await openMap('battlemap', 22 * 70, 18 * 70);
    const before = ed.history.snapshot().labels.length;
    const out = await generateInterior(ed, { seed: 4, use: 'inn', widthSq: 18, heightSq: 14, doorSide: 's', name: 'The Gilded Stag' });
    await ed.idle();
    expect(out.applied).toBe(true);
    expect(out.rooms).toBeGreaterThan(2);
    expect(ed.history.snapshot().labels.length).toBe(before + 1);
    expect(ed.history.snapshot().labels.at(-1)).toBe('Generate interior');
    expect(ed.doc.walls.length).toBeGreaterThan(0);
    expect(ed.doc.doors.length).toBe(out.doors);
    expect(ed.doc.lights.length).toBeGreaterThan(0);
    expect(ed.doc.labels.length).toBe(out.rooms);
    // walls in px on the 70 px grid: every coordinate is a whole square
    for (const w of ed.doc.walls) for (const v of w.points) expect(Math.abs(v / 70 - Math.round(v / 70))).toBeLessThan(1e-6);
    await generateInterior(ed, { seed: 5, use: 'house', widthSq: 10, heightSq: 8, doorSide: 'n' });
    await ed.idle();
    expect(ed.doc.walls.every((w) => w.id.startsWith('ciw5.'))).toBe(true);
    await ed.undo();
    await ed.undo();
    expect(ed.doc.walls.length).toBe(0);
    expect(ed.doc.lights.length).toBe(0);
  });
});
