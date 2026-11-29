import { beforeEach, describe, expect, it } from 'vitest';
import { Editor, type ProjectApi } from '../Editor';
import { MemorySpillStore } from '../commands/History';
import { allLayers, createDocument } from '../document/createDocument';
import type { PathItem } from '../document/vector';
import { MemoryJournalStore } from '../io/journal';
import { syncCodec } from '../raster/codec';
import { vectorDrafts } from '../vector/drafts';
import { addPath, commitPathLook, joinPathsAction, pathToolLook, previewPathLook, reversePathAction, setPathLook, splitPathHere } from '../vector/pathActions';
import { pathSelection, selectPath } from '../vector/pathSelection';
import { registerBuiltinTools } from './builtinTools';
import { PATH_EDIT_TOOL_ID } from './pathEditTool';
import { PATH_TOOL_ID, pathDraftOf } from './pathTool';
import type { PointerSample } from './types';

const api: ProjectApi = {
  saveDocument: async () => ({ revision: 2 }),
  missingTiles: async () => [],
  putTile: async () => undefined,
  fetchTiles: async () => new Map(),
};

let editor: Editor;

const sample = (x: number, y: number, mods: Partial<PointerSample> = {}): PointerSample => ({ x, y, sx: x, sy: y, pressure: 0.5, time: 0, button: 0, shift: false, alt: false, ctrl: false, ...mods });
const settle = () => new Promise((r) => setTimeout(r, 5));
const history = () => editor.history.snapshot();
const lastLabel = () => {
  const s = history();
  return s.labels[s.cursor - 1];
};
const paths = () => editor.doc.paths as readonly PathItem[];
const key = (k: string, mods: { shift?: boolean; alt?: boolean; ctrl?: boolean } = {}) => editor.activeTool!.onKey!(editor, { key: k, shift: !!mods.shift, alt: !!mods.alt, ctrl: !!mods.ctrl });
const click = (x: number, y: number, mods: Partial<PointerSample> = {}) => {
  editor.pointerDown(sample(x, y, mods));
  editor.pointerUp(sample(x, y, mods));
};

async function open(mode: 'atlas' | 'battlemap' = 'atlas') {
  editor = await Editor.open(
    { id: 'p1', name: 'Map', revision: 1, document: createDocument({ mode, width: 4096, height: 2048 }) },
    { api, codec: syncCodec, journalStore: new MemoryJournalStore(), spill: new MemorySpillStore(), ramCapBytes: 256 << 20, diskCapBytes: 1 << 30, autosaveMs: 0 },
  );
  registerBuiltinTools(editor);
}

beforeEach(async () => {
  await open('atlas');
});

describe('path tool (P)', () => {
  it('clicks points with a ghost, Enter finishes as ONE "Draw path" step on a new Paths layer', async () => {
    editor.setTool(PATH_TOOL_ID);
    click(100, 100);
    expect(vectorDrafts(editor).path).toBeNull(); // one point: nothing to draw yet
    editor.pointerHover(sample(200, 150));
    expect(vectorDrafts(editor).path?.points).toEqual([100, 100, 200, 150]); // committed + cursor
    click(200, 150);
    click(300, 100);
    expect(paths()).toHaveLength(0); // nothing written while drawing
    expect(key('Enter')).toBe(true);
    await settle();
    expect(paths()).toHaveLength(1);
    const p = paths()[0];
    expect(p.points).toEqual([100, 100, 200, 150, 300, 100]);
    // Atlas default: Wonderdraft dashed, 3 px, dark ink brown.
    expect([p.style, p.width, p.colour]).toEqual(['dashed', 3, '#3b2a1a']);
    expect(allLayers(editor.doc).find((l) => l.id === p.layer)?.kind).toBe('paths');
    expect(lastLabel()).toBe('Draw path');
    expect(vectorDrafts(editor).path).toBeNull();
    expect(pathSelection(editor).id).toBe(p.id); // selected, so the options edit it
    await editor.undo();
    expect(paths()).toHaveLength(0);
  });

  it('battlemap default is a textured dirt road one grid square wide', async () => {
    await open('battlemap');
    const look = pathToolLook(editor);
    expect(look.style).toBe('road');
    expect(look.width).toBe(editor.doc.canvas.grid.pxPerSquare > 0 ? editor.doc.canvas.grid.pxPerSquare : 140);
  });

  it('Esc cancels (nothing recorded), Backspace removes the last point', async () => {
    await editor.addLayer('paths', 'Paths');
    editor.setTool(PATH_TOOL_ID);
    const before = history().cursor;
    click(10, 10);
    click(50, 10);
    click(90, 40);
    expect(key('Backspace')).toBe(true);
    expect(pathDraftOf(editor).points).toEqual([10, 10, 50, 10]);
    expect(key('Escape')).toBe(true);
    await settle();
    expect(pathDraftOf(editor).points).toEqual([]);
    expect(vectorDrafts(editor).path).toBeNull();
    expect(paths()).toHaveLength(0);
    expect(history().cursor).toBe(before);
    // With nothing drawn, keys fall through to the page.
    expect(key('Backspace')).toBe(false);
  });

  it('a double-click finishes; clicking the first point closes the loop', async () => {
    editor.setTool(PATH_TOOL_ID);
    click(0, 0);
    click(100, 0);
    click(101, 1); // second click within 4 screen px: finish
    await settle();
    expect(paths()).toHaveLength(1);
    expect(paths()[0].points).toEqual([0, 0, 100, 0]);

    click(500, 500);
    click(600, 500);
    click(600, 600);
    click(502, 501); // the first point
    await settle();
    const loop = paths().find((p) => p.points[0] === 500)!;
    expect(loop.closed).toBe(true);
    expect(loop.points).toEqual([500, 500, 600, 500, 600, 600]);
  });

  it('a drag draws freehand, simplified to a few control points, and finishes on release', async () => {
    editor.setTool(PATH_TOOL_ID);
    editor.pointerDown(sample(0, 0));
    for (let x = 5; x <= 400; x += 5) editor.pointerMove(sample(x, 0));
    for (let y = 5; y <= 300; y += 5) editor.pointerMove(sample(400, y));
    expect(vectorDrafts(editor).path!.points.length).toBeGreaterThan(20); // the ghost follows every sample
    editor.pointerUp(sample(400, 300));
    await settle();
    expect(paths()).toHaveLength(1);
    expect(paths()[0].points).toEqual([0, 0, 400, 0, 400, 300]);
    expect(lastLabel()).toBe('Draw path');
  });

  it('ends snap to another path end and extend it when the look matches; Alt switches snapping off', async () => {
    const road = (await addPath(editor, { points: [0, 0, 500, 0] }))!;
    selectPath(editor, null);
    editor.setTool(PATH_TOOL_ID);
    click(506, 4); // within 10 screen px of the road's end
    click(800, 0);
    key('Enter');
    await settle();
    expect(paths()).toHaveLength(1);
    expect(paths()[0].id).toBe(road.id);
    expect(paths()[0].points).toEqual([0, 0, 500, 0, 800, 0]); // welded: one shared point
    expect(lastLabel()).toBe('Draw path');
    await editor.undo();
    expect(paths()[0].points).toEqual([0, 0, 500, 0]);

    selectPath(editor, null);
    click(506, 4, { alt: true });
    click(800, 0, { alt: true });
    key('Enter');
    await settle();
    expect(paths()).toHaveLength(2);
    expect(paths().find((p) => p.id !== road.id)!.points.slice(0, 2)).toEqual([506, 4]);

    // A different look only snaps (the ends touch), it does not merge.
    await editor.undo();
    await setPathLook(editor, { style: 'solid' });
    selectPath(editor, null);
    click(498, 3);
    click(498, 300);
    key('Enter');
    await settle();
    expect(paths()).toHaveLength(2);
    expect(paths().find((p) => p.id !== road.id)!.points.slice(0, 2)).toEqual([500, 0]);
  });

  it('options are remembered per map mode, and edit the selected path (one step each)', async () => {
    editor.setTool(PATH_TOOL_ID);
    await setPathLook(editor, { style: 'arrows', colour: '#ff0000', width: 9 });
    expect(pathToolLook(editor)).toMatchObject({ style: 'arrows', colour: '#ff0000', width: 9 });
    click(0, 0);
    click(100, 0);
    key('Enter');
    await settle();
    const p = paths()[0];
    expect([p.style, p.colour, p.width]).toEqual(['arrows', '#ff0000', 9]);
    const cursor = history().cursor;
    await setPathLook(editor, { overObjects: true });
    expect(paths()[0].overObjects).toBe(true);
    expect(lastLabel()).toBe('Draw path over objects');
    // A slider drag: live, then one step on release.
    previewPathLook(editor, { width: 12 });
    previewPathLook(editor, { width: 20 });
    expect(paths()[0].width).toBe(20);
    await commitPathLook(editor);
    expect(history().cursor).toBe(cursor + 2);
    expect(lastLabel()).toBe('Path width');
    await editor.undo();
    expect(paths()[0].width).toBe(9);
    // The battlemap remembers its own look.
    const atlasOptions = editor.toolOptions(PATH_TOOL_ID);
    await open('battlemap');
    editor.setToolOptions(PATH_TOOL_ID, atlasOptions);
    expect(pathToolLook(editor).style).toBe('road');
  });
});

describe('edit points (Shift+P)', () => {
  let road: PathItem;
  beforeEach(async () => {
    road = (await addPath(editor, { points: [0, 0, 200, 0, 400, 0] }))!;
    editor.setTool(PATH_EDIT_TOOL_ID);
  });

  it('click selects, a point drag is ONE "Move point" step, Esc mid-drag restores', async () => {
    click(100, 1);
    expect(pathSelection(editor).id).toBe(road.id);
    expect(pathSelection(editor).point).toBe(-1);
    const cursor = history().cursor;
    editor.pointerDown(sample(200, 0));
    expect(pathSelection(editor).point).toBe(1);
    editor.pointerMove(sample(210, 20));
    editor.pointerMove(sample(220, 50));
    expect(paths()[0].points.slice(2, 4)).toEqual([220, 50]); // live
    editor.pointerUp(sample(220, 50));
    await settle();
    expect(history().cursor).toBe(cursor + 1);
    expect(lastLabel()).toBe('Move point');

    editor.pointerDown(sample(220, 50));
    editor.pointerMove(sample(300, 300));
    expect(key('Escape')).toBe(true);
    editor.pointerUp(sample(300, 300));
    await settle();
    expect(paths()[0].points.slice(2, 4)).toEqual([220, 50]);
    expect(history().cursor).toBe(cursor + 1);
  });

  it('clicking the curve inserts a point; Delete removes the selected point, then the path', async () => {
    click(100, 1); // select
    click(300, 0); // on the curve: insert
    await settle();
    expect(lastLabel()).toBe('Insert point');
    expect(paths()[0].points).toHaveLength(8);
    expect(pathSelection(editor).point).toBe(2);
    expect(key('Delete')).toBe(true);
    await settle();
    expect(lastLabel()).toBe('Delete point');
    expect(paths()[0].points).toEqual([0, 0, 200, 0, 400, 0]);
    // Nudge with the arrows.
    selectPath(editor, road.id, 0);
    key('ArrowRight', { shift: true });
    await settle();
    expect(paths()[0].points.slice(0, 2)).toEqual([10, 0]);
    // Too short: deleting a point of a 2-point path deletes the path.
    selectPath(editor, road.id, 1);
    key('Delete');
    await settle();
    selectPath(editor, road.id, 0);
    key('Backspace');
    await settle();
    expect(paths()).toHaveLength(0);
    expect(lastLabel()).toBe('Delete path');
  });

  it('X splits at the point, J joins (welding touching ends), reverse flips', async () => {
    selectPath(editor, road.id, 1);
    expect(key('x')).toBe(true);
    await settle();
    expect(lastLabel()).toBe('Split path');
    expect(paths()).toHaveLength(2);
    const a = paths().find((p) => p.id === road.id)!;
    expect(a.points).toEqual([0, 0, 200, 0]);
    selectPath(editor, road.id, -1);
    expect(key('j')).toBe(true);
    await settle();
    expect(lastLabel()).toBe('Join paths');
    expect(paths()).toHaveLength(1);
    expect(paths()[0].points).toEqual([0, 0, 200, 0, 400, 0]);
    // Split where the user pointed (between points): insert + split = one step.
    const cursor = history().cursor;
    const parts = await splitPathHere(editor, road.id, 300, 0, 2);
    expect(parts).toHaveLength(2);
    expect(history().cursor).toBe(cursor + 1);
    await editor.undo(); // drop the split again
    // Bridge two ends that don't touch.
    const other = (await addPath(editor, { points: [600, 0, 800, 0] }))!;
    const joined = await joinPathsAction(editor, road.id, { bId: other.id });
    expect(joined!.points).toEqual([0, 0, 200, 0, 400, 0, 600, 0, 800, 0]);
    expect(paths()).toHaveLength(1);
    // Reverse: same shape, other direction.
    selectPath(editor, road.id, -1);
    await reversePathAction(editor, road.id);
    expect(paths()[0].points).toEqual([800, 0, 600, 0, 400, 0, 200, 0, 0, 0]);
    expect(lastLabel()).toBe('Reverse path');
  });
});
