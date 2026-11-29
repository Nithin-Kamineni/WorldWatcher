import { beforeEach, describe, expect, it } from 'vitest';
import { Editor, type ProjectApi } from '../Editor';
import { MemorySpillStore } from '../commands/History';
import { createDocument } from '../document/createDocument';
import { MemoryJournalStore } from '../io/journal';
import { syncCodec } from '../raster/codec';
import { registerBuiltinTools } from '../tools/builtinTools';
import type { PointerSample } from '../tools/types';
import { setWallDetectProvider } from '../battle/wallDetect';
import { wallUi } from '../battle/wallUi';
import { isClosedWall } from '../battle/walls';
import { createAutomationRegistry, type AutomationHost } from './index';
import type { CommandRegistry } from './registry';

const api: ProjectApi = {
  saveDocument: async () => ({ revision: 2 }),
  missingTiles: async () => [],
  putTile: async () => undefined,
  fetchTiles: async () => new Map(),
};

let editor: Editor;
let registry: CommandRegistry;
let host: AutomationHost;

const open = (mode: 'battlemap' | 'atlas') =>
  Editor.open(
    { id: 'p1', name: 'Map', revision: 1, document: createDocument({ mode, width: 2800, height: 2100 }) },
    { api, codec: syncCodec, journalStore: new MemoryJournalStore(), spill: new MemorySpillStore(), ramCapBytes: 256 << 20, diskCapBytes: 1 << 30, autosaveMs: 0 },
  );

beforeEach(async () => {
  editor = await open('battlemap');
  registerBuiltinTools(editor);
  registry = createAutomationRegistry();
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
  };
});

const run = async (name: string, args: unknown = {}) => {
  const res = await registry.runBatch(host, [{ name, args }]);
  if (!res.ok) throw new Error(res.error);
  return res.results[0].result as Record<string, unknown>;
};
const lastLabel = () => {
  const s = editor.history.snapshot();
  return s.labels[s.cursor - 1];
};
const steps = () => editor.history.snapshot().cursor;

const NAMES = ['wall.add', 'wall.list', 'wall.remove', 'wall.acceptCandidates', 'wall.split', 'wall.toDoor', 'door.add', 'door.set', 'autoWalls.fromGeometry', 'autoWalls.fromRender'];

describe('wall automation commands', () => {
  it('registers every command', () => {
    for (const n of NAMES) expect(registry.has(n)).toBe(true);
  });

  it('adds walls and rooms on the Walls layer and lists them', async () => {
    const w = await run('wall.add', { points: [0, 0, 700, 0, 700, 420, 0, 420], closed: true });
    expect(w.closed).toBe(true);
    expect(lastLabel()).toMatch(/^Draw room/);
    await run('wall.add', { points: [0, 700, 700, 700] });
    const list = await run('wall.list');
    expect((list.walls as unknown[]).length).toBe(2);
    expect(editor.doc.walls[0].layer).toBe(editor.doc.groups.flatMap((g) => g.layers).find((l) => l.kind === 'walls')!.id);
    await expect(run('wall.add', { points: [0, 0, 10] })).rejects.toThrow();
  });

  it('puts a door in a wall (cutting it) as ONE undo step, and undo restores the wall', async () => {
    await run('wall.add', { points: [0, 140, 700, 140] });
    const before = steps();
    const d = await run('door.add', { x: 200, y: 141, secret: true });
    expect(d.points).toEqual([140, 140, 280, 140]);
    expect(d.secret).toBe(true);
    expect(steps()).toBe(before + 1);
    expect(lastLabel()).toMatch(/^Place secret door/);
    expect(editor.doc.walls.map((w) => w.points)).toEqual([
      [0, 140, 140, 140],
      [280, 140, 700, 140],
    ]);
    await editor.undo();
    expect(editor.doc.doors).toHaveLength(0);
    expect(editor.doc.walls.map((w) => w.points)).toEqual([[0, 140, 700, 140]]);
    await editor.redo();
    expect(editor.doc.doors).toHaveLength(1);
    expect(editor.doc.walls).toHaveLength(2);
    await run('door.set', { id: d.id, open: true, secret: false });
    expect(editor.doc.doors[0]).toMatchObject({ open: true });
    expect(editor.doc.doors[0].secret).toBeUndefined();
    await expect(run('door.add', { x: 1500, y: 1500 })).rejects.toThrow(/No wall/);
  });

  it('splits walls, converts a segment to a door, removes, accepts candidates', async () => {
    const w = await run('wall.add', { points: [0, 0, 140, 0, 280, 0, 280, 140] });
    const split = await run('wall.split', { id: w.id, index: 1 });
    expect((split.ids as string[]).length).toBe(2);
    const second = editor.vectorItem('walls', (split.ids as string[])[1])!;
    const door = await run('wall.toDoor', { id: second.id, segment: 0 });
    expect(door.points).toEqual([140, 0, 280, 0]);
    expect(lastLabel()).toMatch(/^Convert wall to door/);
    await run('wall.add', { points: [0, 700, 700, 700], candidate: 'opencv' });
    expect(((await run('wall.list', { candidatesOnly: true })).walls as unknown[]).length).toBe(1);
    expect((await run('wall.acceptCandidates')).count).toBe(1);
    expect(editor.doc.walls.every((x) => !x.candidate)).toBe(true);
    const ids = editor.doc.walls.map((x) => x.id).concat(editor.doc.doors.map((x) => x.id));
    expect((await run('wall.remove', { ids })).removed).toBe(ids.length);
    expect(editor.doc.walls.length + editor.doc.doors.length).toBe(0);
  });

  it('auto-walls from geometry append deduped candidates once', async () => {
    await run('path.add', { points: [140, 280, 980, 280], style: 'wall', sharp: true });
    await run('path.add', { points: [140, 560, 980, 560], style: 'road' });
    await run('wall.add', { points: [140, 280, 420, 280] }); // part of the wall path is already a wall
    const r = await run('autoWalls.fromGeometry');
    expect(r.added).toBe(1);
    const cand = editor.doc.walls.find((w) => w.candidate)!;
    expect(cand.candidate).toBe('geometry');
    expect(cand.points).toEqual([420, 280, 980, 280]);
    expect(lastLabel()).toMatch(/^Auto-walls from map/);
    expect((await run('autoWalls.fromGeometry')).added).toBe(0);
  });

  it('detect from render maps the render back to image px as opencv candidates', async () => {
    await expect(run('autoWalls.fromRender')).rejects.toThrow(/not drawing/);
    setWallDetectProvider(editor, { detect: async () => ({ polylines: [[10, 10, 100, 10]], scale: 0.5 }) });
    const r = await run('autoWalls.fromRender', { mode: 'lineart' });
    expect(r.added).toBe(1);
    expect(editor.doc.walls[0]).toMatchObject({ points: [20, 20, 200, 20], candidate: 'opencv' });
  });

  it('refuses walls on an atlas', async () => {
    editor = await open('atlas');
    registerBuiltinTools(editor);
    await expect(run('wall.add', { points: [0, 0, 10, 0] })).rejects.toThrow(/battlemap/);
  });
});

// ------------------------------------------------------------------------------ the tools

const sample = (x: number, y: number, over: Partial<PointerSample> = {}): PointerSample => ({ x, y, sx: x, sy: y, pressure: 0.5, time: 0, button: 0, shift: false, alt: false, ctrl: false, ...over });
const click = (x: number, y: number, over: Partial<PointerSample> = {}) => {
  editor.pointerDown(sample(x, y, over));
  editor.pointerUp(sample(x, y, over));
};
const key = (k: string) => editor.activeTool!.onKey!(editor, { key: k, shift: false, alt: false, ctrl: false });

describe('wall / door tools', () => {
  it('W: clicks snap to square corners, clicking the first point closes a room (one step)', async () => {
    editor.setTool('wall');
    click(10, 5);
    click(290, 12);
    click(275, 425);
    expect(wallUi(editor).draft).toEqual([0, 0, 280, 0, 280, 420]);
    const before = steps();
    click(3, 2); // the first point
    await editor.idle();
    expect(steps()).toBe(before + 1);
    expect(editor.doc.walls).toHaveLength(1);
    expect(isClosedWall(editor.doc.walls[0].points)).toBe(true);
    expect(editor.doc.walls[0].points).toEqual([0, 0, 280, 0, 280, 420, 0, 0]);
  });

  it('W: Enter finishes, Backspace removes the last point, Esc cancels, Alt does not snap', async () => {
    editor.setTool('wall');
    click(10, 5);
    click(150, 10, { alt: true });
    click(500, 500);
    key('Backspace');
    key('Enter');
    await editor.idle();
    expect(editor.doc.walls[0].points).toEqual([0, 0, 150, 10]);
    click(0, 700);
    key('Escape');
    await editor.idle();
    expect(editor.doc.walls).toHaveLength(1);
  });

  it('W: a drag draws one straight wall; rectangle mode draws a room', async () => {
    editor.setTool('wall');
    editor.pointerDown(sample(5, 5));
    editor.pointerMove(sample(300, 300));
    editor.pointerUp(sample(560, 10));
    await editor.idle();
    expect(editor.doc.walls[0].points).toEqual([0, 0, 560, 0]);
    editor.setToolOptions('wall', { rect: 1 });
    editor.pointerDown(sample(140, 140));
    editor.pointerMove(sample(400, 300));
    editor.pointerUp(sample(420, 280));
    await editor.idle();
    expect(editor.doc.walls[1].points).toEqual([140, 140, 420, 140, 420, 280, 140, 280, 140, 140]);
  });

  it('D: clicking a wall drops a door that splits it; Shift+W drags a vertex in one step', async () => {
    await run('wall.add', { points: [0, 140, 700, 140] });
    editor.setTool('door');
    click(330, 142);
    await editor.idle();
    expect(editor.doc.doors[0].points).toEqual([280, 140, 420, 140]);
    expect(editor.doc.walls).toHaveLength(2);
    editor.setTool('wallEdit');
    click(100, 140); // select the left wall
    const left = editor.doc.walls.find((w) => w.points[0] === 0)!;
    expect(wallUi(editor).selected).toEqual({ coll: 'walls', id: left.id });
    const before = steps();
    editor.pointerDown(sample(0, 140));
    editor.pointerMove(sample(-60, 200));
    editor.pointerMove(sample(5, 285));
    editor.pointerUp(sample(5, 285));
    await editor.idle();
    expect(steps()).toBe(before + 1);
    expect(editor.vectorItem('walls', left.id)!.points.slice(0, 2)).toEqual([0, 280]);
    await editor.undo();
    expect(editor.vectorItem('walls', left.id)!.points.slice(0, 2)).toEqual([0, 140]);
  });

  it('keys W / Shift+W / D are mode-dependent and freshwater is rail-only on a battlemap', async () => {
    const { toolHotkey } = await import('../tools/types');
    expect(toolHotkey(editor.tools.get('freshwaterBrush')!, 'battlemap')).toBe('');
    expect(toolHotkey(editor.tools.get('freshwaterBrush')!, 'atlas')).toBe('W');
    expect(toolHotkey(editor.tools.get('wall')!, 'battlemap')).toBe('W');
    expect(editor.tools.get('wallEdit')!.hotkey).toBe('Shift+W');
    expect(editor.tools.get('door')!.hotkey).toBe('D');
    expect(editor.tools.get('wall')!.modes).toEqual(['battlemap']);
  });
});
