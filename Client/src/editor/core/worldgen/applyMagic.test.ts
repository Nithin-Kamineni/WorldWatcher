/** Plan 12 S8: the Magic stage against a real Editor - layers made (GM-only / hidden as specified),
 * everything ONE undo step, a re-run replacing only generated items, the record keyed by document
 * ids, the facts card, remove, and the player filter dropping it all but the islands. */
import { describe, expect, it } from 'vitest';
import { allLayers } from '../document/createDocument';
import { playerDocument } from '../atlas/visibility';
import { magicLayer, magicRecordOf, removeMagic, weaveMagic } from './applyMagic';
import { magicFactsFor } from './magic/record';
import { open } from './peopleFixtures';

describe('weaveMagic (editor writes)', () => {
  it('writes ley lines, nexuses, zones and islands as ONE undo step', async () => {
    const ed = await open();
    const before = ed.history.snapshot().labels.length;
    const out = await weaveMagic(ed, { settings: { seed: 9, ley: 0.6, wild: 1, dead: 1, planar: 1, islands: 2 } });
    await ed.idle();
    expect(out.applied).toBe(true);
    expect(out.counts.nexuses).toBeGreaterThan(3);
    expect(out.counts.leyLines).toBeGreaterThan(2);
    expect(out.counts.islands).toBe(2);
    expect(ed.history.snapshot().labels.length).toBe(before + 1);
    expect(ed.history.snapshot().labels.at(-1)).toBe('Weave magic');
    expect(magicLayer(ed, 'leyLines')?.gmOnly).toBe(true);
    expect(magicLayer(ed, 'nexuses')?.gmOnly).toBe(true);
    if (out.counts.zones) expect(magicLayer(ed, 'zones')).toMatchObject({ gmOnly: true, visible: false });
    expect(magicLayer(ed, 'islands')?.gmOnly).toBeFalsy();
    const rec = magicRecordOf(ed)!;
    expect(rec.nexuses.every((n) => ed.doc.pins.some((p) => p.id === n.pinId))).toBe(true);
    expect(rec.islands.every((i) => ed.doc.shapes.some((s) => s.id === i.shapeId))).toBe(true);
    expect(magicFactsFor(rec, rec.nexuses[0].pinId)?.title).toBe(rec.nexuses[0].name);
    // the player filter: the record, ley lines, nexuses and zones are gone; the islands stay
    const pd = playerDocument(ed.doc);
    expect('magic' in pd).toBe(false);
    expect(pd.pins.some((p) => p.id.startsWith('mgn'))).toBe(false);
    expect(pd.shapes.some((s) => s.id.startsWith('mgi'))).toBe(true);
    await ed.undo();
    expect(ed.doc.magic).toBeUndefined();
    expect(ed.doc.pins.length).toBe(0);
    expect(allLayers(ed.doc).some((l) => l.params.worldgenMagic)).toBe(false);
  });

  it('a re-run replaces only generated items; remove clears them and the record', async () => {
    const ed = await open();
    await weaveMagic(ed, { settings: { seed: 9, islands: 1 } });
    await ed.idle();
    const layer = magicLayer(ed, 'nexuses')!;
    await ed.editVector('pins', 'hand', { put: [{ id: 'nHand', layer: layer.id, x: 10, y: 10 }], remove: [] });
    await weaveMagic(ed, { settings: { seed: 10, islands: 0 } });
    await ed.idle();
    expect(ed.doc.pins.some((p) => p.id === 'nHand')).toBe(true);
    expect(ed.doc.pins.some((p) => p.id.startsWith('mgn9.'))).toBe(false);
    expect(ed.doc.shapes.length).toBe(0);
    expect(magicRecordOf(ed)!.settings.seed).toBe(10);
    expect(await removeMagic(ed)).toBe(true);
    await ed.idle();
    expect(ed.doc.magic).toBeUndefined();
    expect(ed.doc.pins.map((p) => p.id)).toEqual(['nHand']);
  });

  it('refuses a battlemap and a map with no land', async () => {
    const ed = await open(false);
    expect((await weaveMagic(ed)).applied).toBe(false);
  });
});

describe('magic commands', () => {
  it('magic.generate is one step and magic.info reads it back; magic.remove clears it', async () => {
    const { createAutomationRegistry } = await import('../automation');
    const registry = createAutomationRegistry();
    const ed = await open();
    const host = { editor: () => ed, viewSize: () => ({ width: 800, height: 600 }) } as never;
    const run = (name: string, args: Record<string, unknown> = {}) => registry.runBatch(host, [{ name, args }], { label: 'test' });
    expect(((await run('magic.info')).results[0].result as { magic: boolean }).magic).toBe(false);
    const res = await run('magic.generate', { ley: 0.5, islands: 1, seed: 4 });
    expect(res.ok, res.error).toBe(true);
    expect(res.steps).toBe(1);
    const info = (await run('magic.info')).results[0].result as { magic: boolean; settings: { seed: number }; islands: unknown[] };
    expect(info).toMatchObject({ magic: true, settings: { seed: 4 } });
    expect(info.islands).toHaveLength(1);
    expect(((await run('magic.remove')).results[0].result as { removed: boolean }).removed).toBe(true);
    expect(ed.doc.magic).toBeUndefined();
  });
});
