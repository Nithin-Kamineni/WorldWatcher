import { beforeEach, describe, expect, it } from 'vitest';
import { Editor, type ProjectApi } from '../Editor';
import { MemorySpillStore } from '../commands/History';
import { createDocument } from '../document/createDocument';
import { docFloors, layerFloor } from '../document/battle';
import { MemoryJournalStore } from '../io/journal';
import { syncCodec } from '../raster/codec';
import { createAutomationRegistry, type AutomationHost } from '../automation/index';
import type { CommandRegistry } from '../automation/registry';
import type { MapProjectDoc } from '../document/types';
import type { FloorRender } from './sendPayload';
import { addFloor, layersOnActiveFloor, listFloors, moveFloor, nextFloorId, removeFloor, renameFloor, stepFloor } from './floors';
import { editorOnlyLayerIds, floorPlan, hiddenForFloorRender, sendFloors, sizeTag, suggestedLibraryTags } from './sendPayload';
import { sendGeometry } from './sendMath';

const api: ProjectApi = { saveDocument: async () => ({ revision: 2 }), missingTiles: async () => [], putTile: async () => undefined, fetchTiles: async () => new Map() };

let editor: Editor;

async function open(doc: MapProjectDoc = createDocument({ mode: 'battlemap', width: 1400, height: 1400, pxPerSquare: 140, feetPerSquare: 5 })) {
  editor = await Editor.open(
    { id: 'p1', name: 'Crypt', revision: 1, document: doc },
    { api, codec: syncCodec, journalStore: new MemoryJournalStore(), spill: new MemorySpillStore(), ramCapBytes: 64 << 20, diskCapBytes: 1 << 30, autosaveMs: 0 },
  );
}

const layerOf = (kind: string, floor: string) => editor.doc.groups.flatMap((g) => g.layers).find((l) => l.kind === kind && layerFloor(editor.doc, l) === floor)!;

beforeEach(() => open());

describe('floors', () => {
  it('adds a floor with its own walls + lights layers, shows it, and undoes in one step', async () => {
    expect(listFloors(editor).map((f) => f.id)).toEqual(['f1']);
    const f = await addFloor(editor, 'Cellar');
    expect(f).toEqual({ id: 'f2', name: 'Cellar' });
    expect(editor.activeFloorId).toBe('f2');
    expect(listFloors(editor).map((x) => [x.id, x.layerCount, x.active])).toEqual([['f1', 3, false], ['f2', 2, true]]);
    // Every pre-existing layer now names its floor explicitly.
    expect(editor.doc.groups.flatMap((g) => g.layers).every((l) => !!l.floor)).toBe(true);
    // New layers go on the shown floor; the panel lists only that floor's.
    const id = await editor.addLayer('stamps', 'Props');
    expect(editor.doc.groups.flatMap((g) => g.layers).find((l) => l.id === id)!.floor).toBe('f2');
    expect(layersOnActiveFloor(editor, editor.doc.groups.flatMap((g) => g.layers)).map((l) => l.kind).sort()).toEqual(['lights', 'stamps', 'walls']);
    await editor.undo();
    await editor.undo();
    expect(docFloors(editor.doc).map((x) => x.id)).toEqual(['f1']);
    expect(editor.activeFloorId).toBe('f1');
  });

  it('renames, reorders (layers keep their floor) and steps floors', async () => {
    await addFloor(editor);
    await addFloor(editor, 'Roof');
    expect(listFloors(editor).map((f) => f.name)).toEqual(['Ground floor', 'Floor 2', 'Roof']);
    await renameFloor(editor, 'f2', 'Cellar');
    await expect(renameFloor(editor, 'f2', '  ')).rejects.toThrow(/name/);
    const groundFloorLayer = layerOf('texturePaint', 'f1').id;
    await moveFloor(editor, 'f1', 2);
    expect(docFloors(editor.doc).map((f) => f.id)).toEqual(['f2', 'f3', 'f1']);
    // The ground floor's layer did not slide onto the new first floor.
    expect(layerFloor(editor.doc, editor.doc.groups.flatMap((g) => g.layers).find((l) => l.id === groundFloorLayer)!)).toBe('f1');
    editor.setActiveFloor('f3');
    expect(stepFloor(editor, 1)).toBe('f1');
    expect(stepFloor(editor, 1)).toBe('f2');
    expect(stepFloor(editor, -1)).toBe('f1');
    expect(nextFloorId([{ id: 'f1', name: '' }, { id: 'f3', name: '' }])).toBe('f2');
  });

  it('deletes a floor with its layers and items in ONE undo step, refusing the last floor', async () => {
    await addFloor(editor, 'Cellar');
    const walls = layerOf('walls', 'f2');
    const lights = layerOf('lights', 'f2');
    await editor.editVector('walls', 'Add wall', { put: [{ id: 'w1', layer: walls.id, points: [0, 0, 100, 0] }] , remove: [] });
    await editor.editVector('lights', 'Add light', { put: [{ id: 'q1', layer: lights.id, x: 5, y: 5, bright: 20, dim: 40, colour: '#ffffff' }] , remove: [] });
    const groundWalls = layerOf('walls', 'f1');
    await editor.editVector('walls', 'Add wall', { put: [{ id: 'w2', layer: groundWalls.id, points: [0, 0, 0, 100] }] , remove: [] });
    const steps = editor.history.snapshot().cursor;
    await removeFloor(editor, 'f2');
    expect(editor.history.snapshot().cursor).toBe(steps + 1);
    expect(docFloors(editor.doc).map((f) => f.id)).toEqual(['f1']);
    expect(editor.doc.walls.map((w) => w.id)).toEqual(['w2']);
    expect(editor.doc.lights).toEqual([]);
    expect(editor.activeFloorId).toBe('f1');
    await editor.undo();
    expect(docFloors(editor.doc).map((f) => f.id)).toEqual(['f1', 'f2']);
    expect(editor.doc.walls.map((w) => w.id).sort()).toEqual(['w1', 'w2']);
    expect(editor.doc.lights.map((l) => l.id)).toEqual(['q1']);
    await editor.redo();
    await removeFloor(editor, 'f1').catch((e: Error) => expect(e.message).toMatch(/at least one floor/));
    expect(docFloors(editor.doc)).toHaveLength(1);
  });

  it('deleting the FIRST floor keeps the remaining floor\'s layers', async () => {
    await addFloor(editor, 'Upper');
    await removeFloor(editor, 'f1');
    expect(docFloors(editor.doc).map((f) => f.id)).toEqual(['f2']);
    const kinds = editor.doc.groups.flatMap((g) => g.layers).map((l) => l.kind).sort();
    expect(kinds).toEqual(['lights', 'walls']);
  });

  it('refuses floors on an atlas map', async () => {
    await open(createDocument({ mode: 'atlas', width: 2048, height: 1024 }));
    await expect(addFloor(editor)).rejects.toThrow(/battlemap/);
  });
});

describe('send payload', () => {
  const render: FloorRender = { assetId: 'a1', width: 1400, height: 1400 };

  it('joins sendGeometry + floorBattleData per floor, in floor order', async () => {
    await addFloor(editor, 'Cellar');
    const w2 = layerOf('walls', 'f2');
    await editor.editVector('walls', 'w', { put: [{ id: 'w1', layer: w2.id, points: [0, 0, 140, 0], candidate: 'geometry' }] , remove: [] });
    await editor.editVector('doors', 'd', { put: [{ id: 'd1', layer: w2.id, points: [140, 0, 280, 0], secret: true }] , remove: [] });
    const renders = new Map([['f1', render], ['f2', { ...render, assetId: 'a2' }]]);
    const floors = sendFloors(editor.doc, renders, { gridSize: 20, choices: { f2: 'merge' } });
    expect(floors.map((f) => [f.editor_floor_id, f.sort_order, f.asset_id, f.name, f.choice])).toEqual([['f1', 0, 'a1', 'Ground floor', undefined], ['f2', 1, 'a2', 'Cellar', 'merge']]);
    expect(floors[0].authored_stage).toEqual(sendGeometry(1400, 1400, editor.doc.canvas.grid, 20).authoredStage);
    expect(floors[0].walls).toEqual([]);
    expect(floors[1].walls).toEqual([{ id: 'w1', points: [0, 0, 140, 0] }]);
    expect(floors[1].doors).toEqual([{ id: 'd1', points: [140, 0, 280, 0], open: false, secret: true }]);
    // A floor without a render is skipped.
    expect(sendFloors(editor.doc, new Map([['f2', render]])).map((f) => f.editor_floor_id)).toEqual(['f2']);
  });

  it('plans floors against the map: matched by editorFloorId, the rest kept', async () => {
    await addFloor(editor, 'Cellar');
    const plan = floorPlan(editor.doc, [
      { id: 'm1', name: 'Ground', raw_data: { editorFloorId: 'f1' } },
      { id: 'm9', name: 'Hand-made', raw_data: null },
    ]);
    expect(plan.rows.map((r) => [r.floorId, r.mapFloorId])).toEqual([['f1', 'm1'], ['f2', null]]);
    expect(plan.keptOnMap).toEqual([{ id: 'm9', name: 'Hand-made' }]);
  });

  it('hides other floors, editor-only layers and night filters from a floor render', async () => {
    await addFloor(editor);
    const night = await editor.addLayer('filter', 'Night', { filter: 'night', strength: 0.6 });
    const mist = await editor.addLayer('filter', 'Mist', { filter: 'mist' });
    const hidden = hiddenForFloorRender(editor.doc, 'f2');
    expect(hidden.has(night)).toBe(true);
    expect(hidden.has(mist)).toBe(false);
    expect(hidden.has(layerOf('texturePaint', 'f1').id)).toBe(true);
    for (const id of editorOnlyLayerIds(editor.doc)) expect(hidden.has(id)).toBe(true);
  });

  it('suggests library tags from the document', async () => {
    expect(sizeTag(editor.doc)).toBe('size:small'); // 10 x 10 squares
    expect(suggestedLibraryTags(editor.doc)).toEqual(['floors:single', 'size:small', 'light:day']);
    await addFloor(editor);
    await editor.addLayer('filter', 'Night', { filter: 'night', strength: 0.8 });
    expect(suggestedLibraryTags(editor.doc)).toEqual(['floors:multi', 'size:small', 'light:night']);
    const lights = layerOf('lights', 'f2');
    await editor.editVector('lights', 'l', { put: [{ id: 'q1', layer: lights.id, x: 1, y: 1, bright: 10, dim: 20, colour: '#8fb6ff', flicker: 'pulse' }] , remove: [] });
    expect(suggestedLibraryTags(editor.doc)).toEqual(['floors:multi', 'size:small', 'light:dark', 'light:magical']);
    await open(createDocument({ mode: 'battlemap', width: 8120, height: 8120 }));
    expect(sizeTag(editor.doc)).toBe('size:large');
  });
});

describe('floor + send automation', () => {
  let registry: CommandRegistry;
  let calls: Array<{ kind: string; args: unknown }>;
  let host: AutomationHost;
  beforeEach(() => {
    registry = createAutomationRegistry();
    calls = [];
    host = {
      editor: () => editor,
      viewSize: () => ({ width: 800, height: 600 }),
      listProjects: async () => [],
      createProject: async () => {
        throw new Error('n/a');
      },
      openProject: async () => editor,
      navigate: async () => ({ path: '/' }),
      exportProject: async () => {
        throw new Error('n/a');
      },
      sendToMap: async (_ed, args) => {
        calls.push({ kind: 'send', args });
        return { status: 'ok', mapId: 'm1' };
      },
      saveToLibrary: async (_ed, args) => {
        calls.push({ kind: 'library', args });
        return { mapId: 'lib1', created: true };
      },
    };
  });
  const run = async (name: string, args: unknown = {}) => {
    const res = await registry.runBatch(host, [{ name, args }]);
    if (!res.ok) throw new Error(res.error);
    return res.results[0].result as Record<string, unknown>;
  };

  it('floor.* drive the same calls as the switcher', async () => {
    expect((await run('floor.add', { name: 'Cellar' })).floorId).toBe('f2');
    await run('floor.rename', { floorId: 'f2', name: 'Deep cellar' });
    expect((await run('floor.list')).floors).toMatchObject([{ id: 'f1' }, { id: 'f2', name: 'Deep cellar', active: true }]);
    expect((await run('floor.setActive', { floorId: 'f1' })).activeFloorId).toBe('f1');
    expect((await run('floor.move', { floorId: 'f1', index: 1 })).floors).toEqual(['f2', 'f1']);
    expect((await run('floor.remove', { floorId: 'f2' })).floors).toEqual(['f1']);
    await expect(run('floor.remove', { floorId: 'f1' })).rejects.toThrow(/at least one floor/);
    await expect(run('floor.setActive', { floorId: 'nope' })).rejects.toThrow(/No floor/);
  });

  it('project.sendToMap / saveToLibrary validate and reach the host', async () => {
    expect(await run('project.sendToMap', { campaignId: 'c1', choice: 'merge', choices: { f1: 'keep' } })).toEqual({ status: 'ok', mapId: 'm1' });
    expect(calls[0]).toEqual({ kind: 'send', args: { campaignId: 'c1', choice: 'merge', choices: { f1: 'keep' } } });
    await expect(run('project.sendToMap', { choice: 'smash' })).rejects.toThrow();
    expect(await run('project.saveToLibrary', { addTags: ['env:forest'] })).toEqual({ mapId: 'lib1', created: true });
    await expect(run('project.saveToLibrary', { tags: ['forest'] })).rejects.toThrow(/namespace:value/);
    await open(createDocument({ mode: 'atlas', width: 2048, height: 1024 }));
    await expect(run('project.sendToMap', {})).rejects.toThrow(/battlemaps/);
    await expect(run('floor.list')).rejects.toThrow(/battlemap/);
  });
});
