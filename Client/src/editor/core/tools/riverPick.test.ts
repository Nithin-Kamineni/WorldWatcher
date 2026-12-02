import { beforeEach, describe, expect, it } from 'vitest';
import { Editor, type ProjectApi } from '../Editor';
import { MemorySpillStore } from '../commands/History';
import { createDocument } from '../document/createDocument';
import { FRESHWATER_LAYER_ID } from '../document/freshwater';
import { MemoryJournalStore } from '../io/journal';
import { addRecordedRiver, riversOf } from '../procgen/riverEdit';
import { syncCodec } from '../raster/codec';
import { registerBuiltinTools } from './builtinTools';
import { riverUi, selectRiver, selectedRiver } from './riverPick';
import { riverDraftOf } from './riverTool';
import type { PointerSample } from './types';

/** Picking up a placed river with the mouse (Plan/11 UI4, ED3a 5): the river tool and the select
 * tool both run core/tools/riverPick.ts, a handle drag writes nothing until pointer-up, and Esc
 * puts the point back. */

const api: ProjectApi = {
  saveDocument: async () => ({ revision: 2 }),
  missingTiles: async () => [],
  putTile: async () => undefined,
  fetchTiles: async () => new Map(),
};

let editor: Editor;
let riverId: string;

const COURSE = [
  { x: 300, y: 300 },
  { x: 1400, y: 900 },
  { x: 2500, y: 800 },
];

const sample = (x: number, y: number, mods: Partial<PointerSample> = {}): PointerSample => ({ x, y, sx: x, sy: y, pressure: 0.5, time: 0, button: 0, shift: false, alt: false, ctrl: false, ...mods });
const key = (k: string) => editor.activeTool!.onKey!(editor, { key: k, shift: false, alt: false, ctrl: false });
const sum = () => editor.rasterFor(FRESHWATER_LAYER_ID).checksum();
const labels = () => {
  const h = editor.history.snapshot();
  return h.labels.slice(0, h.cursor);
};

beforeEach(async () => {
  editor = await Editor.open(
    { id: 'p1', name: 'Map', revision: 1, document: createDocument({ mode: 'atlas', width: 4096, height: 2048 }) },
    { api, codec: syncCodec, journalStore: new MemoryJournalStore(), spill: new MemorySpillStore(), ramCapBytes: 256 << 20, diskCapBytes: 1 << 30, autosaveMs: 0 },
  );
  registerBuiltinTools(editor);
  editor.setToolOptions('river', { downhill: 0 }); // these tests click courses point by point
  const r = await addRecordedRiver(editor, COURSE, { seed: 11, width: 24 });
  await editor.idle();
  riverId = r.id!;
  selectRiver(editor, null);
});

describe('picking up a placed river', () => {
  it('the river tool selects one instead of starting a new draft', () => {
    editor.setTool('river');
    editor.pointerDown(sample(300, 300));
    expect(selectedRiver(editor)?.id).toBe(riverId);
    expect(riverDraftOf(editor).points).toHaveLength(0);
    // A press well away from it starts a river as before.
    editor.pointerDown(sample(3800, 1900));
    expect(selectedRiver(editor)).toBeNull();
    expect(riverDraftOf(editor).points).toHaveLength(1);
  });

  it('the select tool picks one up too', () => {
    editor.setTool('select');
    editor.pointerDown(sample(1400, 900));
    editor.pointerUp(sample(1400, 900));
    expect(selectedRiver(editor)?.id).toBe(riverId);
    expect(key('Escape')).toBe(true);
    expect(selectedRiver(editor)).toBeNull();
  });

  it('dragging a handle writes nothing until pointer-up, then one step', async () => {
    editor.setTool('river');
    editor.pointerDown(sample(2500, 800)); // select
    const was = sum();
    const steps = labels().length;
    editor.pointerDown(sample(2500, 800)); // grab the mouth handle
    editor.pointerMove(sample(2700, 1200));
    expect(riverUi(editor).drag).toMatchObject({ index: 2, x: 2700, y: 1200 });
    expect(sum()).toBe(was); // nothing written mid-drag
    expect(labels().length).toBe(steps);
    editor.pointerUp(sample(2700, 1200));
    await editor.idle();
    expect(labels().at(-1)).toBe('Re-draw river');
    expect(labels().length).toBe(steps + 1);
    expect(riversOf(editor)[0].points.slice(4)).toEqual([2700, 1200]);
    expect(sum()).not.toBe(was);
    await editor.undo();
    expect(sum()).toBe(was);
  });

  it('Esc mid-drag puts the point back and records nothing', async () => {
    editor.setTool('river');
    editor.pointerDown(sample(300, 300));
    const was = sum();
    const steps = labels().length;
    editor.pointerDown(sample(300, 300));
    editor.pointerMove(sample(600, 500));
    expect(key('Escape')).toBe(true);
    await editor.idle();
    expect(riverUi(editor).drag).toBeNull();
    expect(sum()).toBe(was);
    expect(labels().length).toBe(steps);
    expect(riversOf(editor)[0].points.slice(0, 2)).toEqual([300, 300]);
  });

  it('Del erases the selected river', async () => {
    editor.setTool('river');
    editor.pointerDown(sample(300, 300));
    expect(key('Delete')).toBe(true);
    await editor.idle();
    expect(riversOf(editor)).toHaveLength(0);
    expect(sum()).toBe(0);
    expect(labels().at(-1)).toBe('Erase river');
  });

  it('a river that is undone away is no longer selected', async () => {
    editor.setTool('river');
    editor.pointerDown(sample(300, 300));
    expect(selectedRiver(editor)?.id).toBe(riverId);
    await editor.undo(); // the lay itself
    expect(selectedRiver(editor)).toBeNull();
    expect(riverUi(editor).selected).toBeNull();
  });
});
