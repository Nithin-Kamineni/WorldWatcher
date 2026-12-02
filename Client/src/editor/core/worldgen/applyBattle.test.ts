/** Plan 12 S13: the battle-map writer against a real Editor, with a hand-made BattleLayout (the
 * generators are mocked out - this tests the writer, not them): one undo step, floors with their
 * own generated layers, prefixed ids, a re-run replaces and keeps hand-made items, secret doors,
 * prop scale, refusal on an atlas map, and the commands. */
import { describe, expect, it, vi } from 'vitest';
import { Editor } from '../Editor';
import { MemorySpillStore } from '../commands/History';
import { allLayers, createDocument } from '../document/createDocument';
import { layerFloor } from '../document/battle';
import { MemoryJournalStore } from '../io/journal';
import { syncCodec } from '../raster/codec';
import { CommandRegistry } from '../automation/registry';
import { registerBattleGenCommands } from '../automation/battleGenCommands';
import { PROP_SIZE } from '../props';
import { api } from './peopleFixtures';
import { battleLayer, battleRunOf, generateBattleMap, isBattleGenId, removeBattleMap, writeBattleLayout } from './applyBattle';
import { emptyFloor, type BattleLayout } from './battle/types';

// The generators are written in parallel; the writer must not depend on them.
const built = vi.hoisted(() => ({ last: null as null | { kind: string; settings: Record<string, unknown> } }));
vi.mock('./battle/index', () => ({
  buildBattleLayout: (kind: string, settings: Record<string, unknown>) => {
    built.last = { kind, settings };
    return layoutFor(Number(settings.seed ?? 1), kind as BattleLayout['kind']);
  },
}));

function layoutFor(seed: number, kind: BattleLayout['kind'] = 'building'): BattleLayout {
  const f1 = emptyFloor('f1', 'Ground floor');
  f1.areas.push({ ref: 'hall', shape: 'rect', x: 1, y: 1, w: 6, h: 4, material: 'planks', colour: '#6b5a44' });
  f1.areas.push({ ref: 'pond', shape: 'polygon', points: [8, 1, 10, 1, 10, 3], material: null, colour: '#3a6ea5', opacity: 0.8, border: { style: 'solid', colour: '#223344', widthSq: 0.1 } });
  f1.paths.push({ points: [0, 6, 10, 6], style: 'road', widthSq: 1, colour: '#8a6f4e' });
  f1.walls.push([1, 1, 7, 1, 7, 5, 1, 5, 1, 1], [3, 3]);
  f1.doors.push({ points: [3, 5, 4, 5] }, { points: [7, 2, 7, 3], secret: true });
  f1.lights.push({ x: 2, y: 2, kind: 'hearth' }, { x: 5, y: 2, kind: 'fungus' });
  f1.labels.push({ text: 'Hall', x: 4, y: 3, size: 'room' });
  f1.notes.push({ kind: 'trap', x: 3, y: 4, text: 'Pit, DC 13' });
  f1.props.push({ prop: 'rock-cluster', seed: 2, x: 9, y: 8, sizeSq: 2, rot: 90 }, { prop: 'puddle', seed: 1, x: 2, y: 8, sizeSq: 1 }, { prop: 'no-such-prop', seed: 1, x: 1, y: 1, sizeSq: 1 });
  const f2 = emptyFloor('f2', 'Upper floor');
  f2.areas.push({ ref: 'loft', shape: 'rect', x: 1, y: 1, w: 6, h: 4, material: 'planks', colour: '#6b5a44' });
  f2.walls.push([1, 1, 7, 1, 7, 5]);
  f2.notes.push({ kind: 'stairs', x: 2, y: 2, text: 'down' });
  return { kind, settings: { seed, use: 'inn', widthSq: 8, heightSq: 6, storeys: 2, cellar: false, doorSide: 's', margin: 2 } as never, mapW: 12, mapH: 10, ground: { material: 'cobble', colour: '#8a8378' }, floors: [f1, f2], summary: `Inn ${seed}` };
}

async function openMap(mode: 'atlas' | 'battlemap', width: number, height: number): Promise<Editor> {
  const doc = createDocument(mode === 'atlas' ? { mode, width, height } : { mode, width, height, pxPerSquare: 70, feetPerSquare: 5 });
  return Editor.open(
    { id: 'b1', name: 'Battle', revision: 1, document: doc },
    { api, codec: syncCodec, journalStore: new MemoryJournalStore(), spill: new MemorySpillStore(), ramCapBytes: 256 << 20, diskCapBytes: 1 << 30, autosaveMs: 0 },
  );
}

const genCount = (ed: Editor) =>
  ed.doc.shapes.filter((s) => isBattleGenId(s.id)).length +
  ed.doc.paths.filter((s) => isBattleGenId(s.id)).length +
  ed.doc.walls.filter((s) => isBattleGenId(s.id)).length +
  ed.doc.doors.filter((s) => isBattleGenId(s.id)).length +
  ed.doc.lights.filter((s) => isBattleGenId(s.id)).length +
  ed.doc.labels.filter((s) => isBattleGenId(s.id)).length +
  Object.values(ed.doc.objects).flat().filter((o) => isBattleGenId(o.id)).length;

describe('writeBattleLayout', () => {
  it('writes floors, per-floor layers and every item as ONE undo step', async () => {
    const ed = await openMap('battlemap', 20 * 70, 14 * 70);
    const before = ed.history.snapshot().labels.length;
    const layersBefore = allLayers(ed.doc).length;
    const out = await writeBattleLayout(ed, layoutFor(7));
    await ed.idle();
    expect(out.applied).toBe(true);
    expect(out.message).toBe('Inn 7');
    expect(ed.history.snapshot().labels.length).toBe(before + 1);
    expect(ed.history.snapshot().labels.at(-1)).toBe('Generate building');
    expect(ed.doc.floors?.map((f) => f.id)).toEqual(['f1', 'f2']);
    expect(ed.doc.floors?.[1].name).toBe('Upper floor');
    for (const fid of ['f1', 'f2'])
      for (const key of ['ground', 'props', 'walls', 'lights', 'labels', 'notes'] as const) {
        const l = battleLayer(ed, key, fid);
        expect(l, `${key} on ${fid}`).toBeTruthy();
        expect(layerFloor(ed.doc, l!)).toBe(fid);
      }
    expect(battleLayer(ed, 'notes', 'f1')!.gmOnly).toBe(true);
    expect(battleLayer(ed, 'props', 'f1')!.params.ySort).toBe(true);
    // items on the right floor's layers, ids prefixed
    const f2Walls = ed.doc.walls.filter((w) => w.layer === battleLayer(ed, 'walls', 'f2')!.id);
    expect(f2Walls).toHaveLength(1);
    expect(ed.doc.walls).toHaveLength(2); // the 1-point wall is dropped
    expect([...ed.doc.walls, ...ed.doc.doors, ...ed.doc.shapes, ...ed.doc.lights, ...ed.doc.labels].every((it) => it.id.startsWith('bg'))).toBe(true);
    expect(ed.doc.shapes.find((s) => s.id.includes('.f1.ground'))?.z).toBe(0);
    // centred: canvas 20 x 14 squares, layout 12 x 10 -> offset (4, 2) squares; hall at (1,1) 6x4
    const hall = ed.doc.shapes.find((s) => s.id.endsWith('.f1.hall'))!;
    expect(hall.box).toEqual({ cx: (4 + 4) * 70, cy: (2 + 3) * 70, rx: 3 * 70, ry: 2 * 70 });
    const secret = ed.doc.doors.filter((d) => d.secret);
    expect(secret).toHaveLength(1);
    expect(ed.doc.doors.find((d) => !d.secret)!.points).toEqual([7 * 70, 7 * 70, 8 * 70, 7 * 70]);
    const hearth = ed.doc.lights.find((q) => q.bright === 10)!;
    expect(hearth).toMatchObject({ dim: 30, flicker: 'torch' });
    expect(ed.doc.lights.find((q) => q.colour === '#7fe0c8')).toMatchObject({ bright: 5, dim: 15, flicker: 'pulse' });
    const note = ed.doc.labels.find((l) => l.layer === battleLayer(ed, 'notes', 'f1')!.id)!;
    expect(note.text).toBe('⚠ Trap: Pit, DC 13');
    expect(note.colour).toBe('#8a1c1c');
    // props: scale = sizeSq * pxPerSquare / PROP_SIZE, rot in radians, decals without shadow, unknown skipped
    const props = ed.doc.objects[battleLayer(ed, 'props', 'f1')!.id];
    expect(props).toHaveLength(2);
    const rock = props.find((o) => o.asset === 'gen:rock-cluster:2')!;
    expect(rock.scale).toBeCloseTo((2 * 70) / PROP_SIZE, 4);
    expect(rock.rot).toBeCloseTo(Math.PI / 2, 3);
    expect(rock.shadow).toBeUndefined();
    expect(props.find((o) => o.asset === 'gen:puddle:1')!.shadow).toBeNull();
    expect(out.counts).toMatchObject({ floors: 2, walls: 2, doors: 2, secretDoors: 1, lights: 2, labels: 1, notes: 2, props: 2 });
    expect(battleRunOf(ed)?.kind).toBe('building');

    await ed.undo();
    expect(genCount(ed)).toBe(0);
    expect(allLayers(ed.doc).length).toBe(layersBefore);
    expect(ed.doc.floors?.map((f) => f.id)).toEqual(['f1']);
    expect(battleRunOf(ed)).toBeNull();
  });

  it('a re-run replaces generated items and keeps hand-made ones', async () => {
    const ed = await openMap('battlemap', 12 * 70, 10 * 70);
    await writeBattleLayout(ed, layoutFor(3));
    await ed.idle();
    const n = genCount(ed);
    const wl = battleLayer(ed, 'walls', 'f1')!.id;
    await ed.editVector('walls', 'hand', { put: [{ id: 'wHand', layer: wl, points: [0, 0, 70, 70] }], remove: [] });
    const layers = allLayers(ed.doc).length;
    await writeBattleLayout(ed, layoutFor(9));
    await ed.idle();
    expect(genCount(ed)).toBe(n);
    expect(allLayers(ed.doc).length).toBe(layers);
    expect(ed.doc.walls.some((w) => w.id === 'wHand')).toBe(true);
    expect(ed.doc.walls.some((w) => w.id.startsWith('bgw3.'))).toBe(false);
    expect(ed.doc.walls.some((w) => w.id.startsWith('bgw9.'))).toBe(true);
    expect(battleRunOf(ed)?.settings.seed).toBe(9);
    // remove: one step, hand-made stays
    const steps = ed.history.snapshot().labels.length;
    expect(await removeBattleMap(ed)).toBe(true);
    await ed.idle();
    expect(ed.history.snapshot().labels.length).toBe(steps + 1);
    expect(genCount(ed)).toBe(0);
    expect(ed.doc.walls.map((w) => w.id)).toEqual(['wHand']);
    expect(battleRunOf(ed)).toBeNull();
    expect(await removeBattleMap(ed)).toBe(false);
  });

  it('refuses on an atlas map', async () => {
    const ed = await openMap('atlas', 1024, 768);
    const out = await writeBattleLayout(ed, layoutFor(1));
    expect(out.applied).toBe(false);
    expect((await generateBattleMap(ed, 'dungeon', {})).applied).toBe(false);
    expect(ed.doc.shapes).toHaveLength(0);
  });
});

describe('generateBattleMap + commands', () => {
  it('defaults the size to the canvas and keeps the last settings of the same kind', async () => {
    const ed = await openMap('battlemap', 30 * 70 + 20, 22 * 70);
    await generateBattleMap(ed, 'dungeon', { seed: 5, rooms: 12 });
    expect(built.last).toEqual({ kind: 'dungeon', settings: { seed: 5, rooms: 12, widthSq: 30, heightSq: 22 } });
    await ed.idle();
    await generateBattleMap(ed, 'dungeon', { traps: 2 });
    expect(built.last?.settings).toMatchObject({ traps: 2 });
    await ed.idle();
    // the mocked layout reports its own settings; a different kind starts fresh
    await generateBattleMap(ed, 'cave', {});
    expect(built.last?.settings).toEqual({ widthSq: 30, heightSq: 22 });
  });

  it('dungeon.generate / battlemap.info / battlemap.remove run through the registry', async () => {
    const ed = await openMap('battlemap', 20 * 70, 14 * 70);
    const reg = new CommandRegistry();
    registerBattleGenCommands(reg);
    const host = { editor: () => ed, viewSize: () => null } as never;
    const res = await reg.runBatch(host, [
      { name: 'ship.generate', args: { seed: 11, vessel: 'brig', decks: 1 } },
      { name: 'battlemap.info', args: {} },
    ]);
    expect(res.ok, res.error).toBe(true);
    const info = res.results[1].result as { generated: boolean; kind: string; floors: Array<{ id: string; counts: { walls: number } }> };
    expect(info.generated).toBe(true);
    expect(info.kind).toBe('ship');
    expect(info.floors.find((f) => f.id === 'f1')!.counts.walls).toBe(1);
    const rm = await reg.runBatch(host, [{ name: 'battlemap.remove', args: {} }]);
    expect(rm.ok, rm.error).toBe(true);
    expect(genCount(ed)).toBe(0);
  });
});
