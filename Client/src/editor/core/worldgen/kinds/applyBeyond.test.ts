/** Plan 12 S13: the Underdark and planar-diagram writers against a real Editor - ONE undo step, land
 * and freshwater tiles for the Underdark, a re-run replaces only generated items, the record in
 * layer params, GM-only lairs, battlemaps refused, and the commands through a registry. */
import { describe, expect, it } from 'vitest';
import { Editor } from '../../Editor';
import { MemorySpillStore } from '../../commands/History';
import { playerDocument } from '../../atlas/visibility';
import { allLayers, createDocument } from '../../document/createDocument';
import { FRESHWATER_LAYER_ID } from '../../document/freshwater';
import { MemoryJournalStore } from '../../io/journal';
import { syncCodec } from '../../raster/codec';
import { CommandRegistry } from '../../automation/registry';
import { registerBeyondCommands } from '../../automation/beyondCommands';
import { landLayerId } from '../../procgen/applyLandmass';
import { api } from '../peopleFixtures';
import { generateUnderdark, underdarkRecordOf, UNDERDARK_LAYERS } from './applyUnderdark';
import { generatePlanar, planarRecordOf } from './applyPlanar';

async function openMap(mode: 'atlas' | 'battlemap', width: number, height: number): Promise<Editor> {
  const doc = createDocument(mode === 'atlas' ? { mode, width, height } : { mode, width, height, pxPerSquare: 70, feetPerSquare: 5 });
  return Editor.open(
    { id: 'u1', name: 'Deeps', revision: 1, document: doc },
    { api, codec: syncCodec, journalStore: new MemoryJournalStore(), spill: new MemorySpillStore(), ramCapBytes: 256 << 20, diskCapBytes: 1 << 30, autosaveMs: 0 },
  );
}

describe('generateUnderdark (editor writes)', () => {
  it('carves land + lakes + forests + sites as ONE undo step, and a re-run replaces only its items', async () => {
    const ed = await openMap('atlas', 1536, 1024);
    const before = ed.history.snapshot().labels.length;
    const out = await generateUnderdark(ed, { settings: { seed: 4, lakes: 1, fungus: 1, sites: 1 } });
    await ed.idle();
    expect(out.applied, out.message).toBe(true);
    expect(ed.history.snapshot().labels.length).toBe(before + 1);
    expect(ed.history.snapshot().labels.at(-1)).toBe('Generate Underdark');
    const land = ed.rasterFor(landLayerId(ed)!);
    expect(land.tileCount).toBeGreaterThan(0);
    if (out.counts.lakes) expect(ed.rasterFor(FRESHWATER_LAYER_ID).tileCount).toBeGreaterThan(0);
    expect(ed.doc.regions.length).toBe(out.counts.forests);
    expect(ed.doc.pins.length).toBe(out.counts.sites);
    const rec = underdarkRecordOf(ed)!;
    expect(rec.sites.length).toBe(out.counts.sites);
    expect(rec.sites.every((s) => s.why.length > 10 && ed.doc.pins.some((p) => p.id === s.pinId))).toBe(true);
    // lairs: GM-only pins, names on the GM-only layer -> players see neither
    const pd = playerDocument(ed.doc);
    for (const s of rec.sites.filter((x) => x.kind === 'beholder-lair' || x.kind === 'aboleth-lake')) {
      expect(pd.pins.some((p) => p.id === s.pinId)).toBe(false);
      expect(pd.labels.some((l) => l.text === s.name)).toBe(false);
    }
    expect(Object.keys(UNDERDARK_LAYERS).every((k) => allLayers(ed.doc).some((l) => l.params.worldgenKind === k))).toBe(true);

    // a hand-made pin on the Sites layer survives a re-run with another seed
    const sitesLayer = allLayers(ed.doc).find((l) => l.params.worldgenKind === 'udSites')!;
    await ed.editVector('pins', 'hand', { put: [{ id: 'nHand', layer: sitesLayer.id, x: 10, y: 10 }], remove: [] });
    const again = await generateUnderdark(ed, { settings: { seed: 5 } });
    await ed.idle();
    expect(again.applied).toBe(true);
    expect(ed.doc.pins.some((p) => p.id === 'nHand')).toBe(true);
    expect(ed.doc.pins.some((p) => p.id.startsWith('uds4.'))).toBe(false);
    expect(underdarkRecordOf(ed)!.settings.seed).toBe(5);
    expect(underdarkRecordOf(ed)!.settings.lakes).toBe(1); // kept from the last run

    // undo the re-run, then the first run: back to a blank map
    await ed.undo();
    expect(underdarkRecordOf(ed)!.settings.seed).toBe(4);
    await ed.undo(); // the hand pin
    await ed.undo();
    expect(ed.rasterFor(landLayerId(ed)!).tileCount).toBe(0);
    expect(ed.doc.pins.length).toBe(0);
    expect(allLayers(ed.doc).some((l) => l.params.worldgenKind === 'udSites')).toBe(false);
  });

  it('refuses a battlemap', async () => {
    const ed = await openMap('battlemap', 1400, 1400);
    expect((await generateUnderdark(ed, {})).applied).toBe(false);
    expect((await generatePlanar(ed, {})).applied).toBe(false);
  });
});

describe('generatePlanar (editor writes)', () => {
  it('draws the great wheel as ONE undo step; a re-run with another layout replaces it', async () => {
    const ed = await openMap('atlas', 2048, 2048);
    const before = ed.history.snapshot().labels.length;
    const out = await generatePlanar(ed, { settings: { seed: 2, layout: 'great-wheel', portals: 1 } });
    await ed.idle();
    expect(out.applied, out.message).toBe(true);
    expect(ed.history.snapshot().labels.length).toBe(before + 1);
    expect(ed.history.snapshot().labels.at(-1)).toBe('Generate planar diagram');
    const rec = planarRecordOf(ed)!;
    expect(rec.layout).toBe('great-wheel');
    expect(rec.planes.filter((p) => !p.ring).length).toBe(ed.doc.shapes.filter((s) => s.id.startsWith('plp')).length);
    expect(ed.doc.paths.filter((p) => p.closed).length).toBe(2); // Ethereal + Astral rings
    expect(ed.doc.pins.length).toBe(out.counts.portals + 1); // + Sigil
    expect(ed.doc.labels.some((l) => l.text.includes('Celestia'))).toBe(true);
    expect(ed.rasterFor(landLayerId(ed)!).tileCount).toBe(0);

    const custom = await generatePlanar(ed, { settings: { layout: 'custom', planes: 6, labels: false } });
    await ed.idle();
    expect(custom.applied).toBe(true);
    expect(planarRecordOf(ed)!.planes).toHaveLength(6);
    expect(ed.doc.labels).toHaveLength(0);
    expect(ed.doc.shapes.filter((s) => s.id.startsWith('plp')).length).toBe(6);
    await ed.undo();
    expect(planarRecordOf(ed)!.layout).toBe('great-wheel');
    await ed.undo();
    expect(ed.doc.shapes).toHaveLength(0);
    expect(planarRecordOf(ed)).toBeNull();
  });
});

describe('beyond commands', () => {
  it('underdark.* and planar.* run through a registry', async () => {
    const ed = await openMap('atlas', 1024, 1024);
    const host = { editor: () => ed, viewSize: () => null } as never;
    const reg = new CommandRegistry();
    registerBeyondCommands(reg);
    const res = await reg.runBatch(host, [
      { name: 'underdark.generate', args: { seed: 3, sites: 1 } },
      { name: 'underdark.info', args: {} },
      { name: 'planar.generate', args: { layout: 'astral-sea', seed: 2 } },
      { name: 'planar.info', args: {} },
    ]);
    expect(res.ok, res.error).toBe(true);
    const ud = res.results[1].result as { underdark: boolean; sites: Array<{ why: string }> };
    expect(ud.underdark).toBe(true);
    expect(ud.sites.length).toBeGreaterThan(0);
    const pl = res.results[3].result as { planar: boolean; layout: string };
    expect(pl.planar).toBe(true);
    expect(pl.layout).toBe('astral-sea');
  });
});
