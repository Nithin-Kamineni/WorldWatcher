import { beforeEach, describe, expect, it } from 'vitest';
import { Editor, type ProjectApi } from '../Editor';
import { MemorySpillStore } from '../commands/History';
import { createDocument, findLayer } from '../document/createDocument';
import type { MapProjectDoc } from '../document/types';
import { MemoryJournalStore } from '../io/journal';
import { syncCodec } from '../raster/codec';
import { registerBuiltinTools } from '../tools/builtinTools';
import { createAutomationRegistry, queryDocument, S, type AutomationHost, type CreateProjectInput, type NavigateTarget, type ProjectRow } from './index';
import type { CommandRegistry } from './registry';

/** Just enough server for save(). */
class MiniServer implements ProjectApi {
  revision = 1;
  document: MapProjectDoc | null = null;
  tiles = new Map<string, Uint8Array>();
  async saveDocument(_id: string, _rev: number, document: MapProjectDoc) {
    this.document = structuredClone(document);
    return { revision: ++this.revision };
  }
  async missingTiles(_id: string, hashes: string[]) {
    return hashes.filter((h) => !this.tiles.has(h));
  }
  async putTile(_id: string, hash: string, bytes: Uint8Array) {
    this.tiles.set(hash, bytes);
  }
  async fetchTiles(_id: string, hashes: string[]) {
    return new Map(hashes.filter((h) => this.tiles.has(h)).map((h) => [h, this.tiles.get(h)!]));
  }
}

async function openEditor(id: string, doc: MapProjectDoc, server: MiniServer): Promise<Editor> {
  const ed = await Editor.open(
    { id, name: `Map ${id}`, revision: 1, document: doc },
    { api: server, codec: syncCodec, journalStore: new MemoryJournalStore(), spill: new MemorySpillStore(), ramCapBytes: 64 << 20, diskCapBytes: 1 << 30, autosaveMs: 0 },
  );
  registerBuiltinTools(ed);
  return ed;
}

/** The renderer host, minus the browser: projects live in a map, "navigation" opens an editor. */
class FakeHost implements AutomationHost {
  current: Editor | null = null;
  server = new MiniServer();
  projects = new Map<string, { row: ProjectRow; doc: MapProjectDoc }>();
  navigations: NavigateTarget[] = [];
  events: Array<{ type: string; data?: unknown }> = [];
  editor() {
    return this.current;
  }
  viewSize() {
    return { width: 1000, height: 500 };
  }
  async listProjects() {
    return [...this.projects.values()].map((p) => p.row);
  }
  async createProject(input: CreateProjectInput) {
    const id = `p${this.projects.size + 1}`;
    const doc = createDocument(input);
    const row: ProjectRow = { id, worldId: input.worldId, campaignId: input.campaignId, name: input.name, slug: null, mode: input.mode, width: doc.canvas.width, height: doc.canvas.height, revision: 1 };
    this.projects.set(id, { row, doc });
    return row;
  }
  async openProject(projectId: string) {
    const p = this.projects.get(projectId);
    if (!p) throw new Error('404');
    this.current?.dispose();
    this.current = await openEditor(projectId, p.doc, this.server);
    return this.current;
  }
  async navigate(target: NavigateTarget) {
    this.navigations.push(target);
    if (target.to === 'editor') await this.openProject(target.projectId);
    return { path: `/${target.to}` };
  }
  async exportProject(editor: Editor, onProgress: (p: { phase: string; progress: number; message: string }) => void) {
    onProgress({ phase: 'rendering', progress: 0.5, message: 'half' });
    return { assetId: `asset-${editor.projectId}`, url: '/assets/x/file', width: editor.doc.canvas.width, height: editor.doc.canvas.height, pyramidLevels: 1, ms: 1 };
  }
  extras() {
    return { route: '/somewhere' };
  }
  emit(type: string, data?: unknown) {
    this.events.push({ type, data });
  }
}

let host: FakeHost;
let registry: CommandRegistry;

beforeEach(() => {
  host = new FakeHost();
  registry = createAutomationRegistry();
});

const line = (x0: number, y0: number, x1: number, y1: number, n = 8) => Array.from({ length: n + 1 }, (_, i) => ({ x: x0 + ((x1 - x0) * i) / n, y: y0 + ((y1 - y0) * i) / n }));

async function created(): Promise<Editor> {
  const res = await registry.runBatch(host, [{ name: 'project.create', args: { worldId: 'w1', name: 'Test', width: 4096, height: 2048 } }]);
  expect(res.ok).toBe(true);
  return host.current!;
}

describe('automation registry', () => {
  it('publishes a schema for every command, and refuses a duplicate or unsupported keyword', () => {
    const names = registry.schema().map((c) => c.name);
    for (const n of ['project.create', 'project.open', 'project.list', 'project.save', 'project.export', 'layer.add', 'layer.set', 'layer.move', 'layer.delete', 'layer.select', 'tool.set', 'tool.setOptions', 'stroke', 'doc.patch', 'history.undo', 'history.redo', 'camera.set', 'camera.fit', 'app.navigate'])
      expect(names).toContain(n);
    expect(() => registry.register({ name: 'stroke', description: '', args: S.obj({}), run: () => null })).toThrow(/already/);
    expect(() => registry.register({ name: 'x.bad', description: '', args: { type: 'object', properties: { a: { format: 'uri' } as never } }, run: () => null })).toThrow(/format/);
    // A later phase's command really is one line.
    registry.register({ name: 'later.phase', description: 'test', args: S.obj({ seed: S.int() }), run: (_c, a: { seed?: number }) => a.seed ?? 0 });
    expect(registry.has('later.phase')).toBe(true);
  });

  it('validates the whole batch before running any of it', async () => {
    const ed = await created();
    await expect(
      registry.runBatch(host, [
        { name: 'layer.add', args: { kind: 'colourPaint' } },
        { name: 'stroke', args: { points: [{ x: 1 }] } },
        { name: 'nope' },
      ]),
    ).rejects.toThrow(/nothing was run[\s\S]*points\[0\]\.y: is required[\s\S]*unknown command "nope"/);
    expect(ed.doc.groups.find((g) => g.id === 'terrain')!.layers).toHaveLength(2);
    expect(ed.history.snapshot().labels).toEqual([]);
  });

  it('a batch is ONE undo step tagged "via automation"; undo removes all of it', async () => {
    const ed = await created();
    const res = await registry.runBatch(host, [
      { name: 'layer.add', args: { kind: 'colourPaint', name: 'Forest', params: { colour: '#2f5d34' } } },
      { name: 'stroke', args: { points: line(500, 500, 1500, 700), size: 200 } },
      { name: 'stroke', args: { layerId: 'land', points: line(100, 100, 900, 100) } },
    ]);
    expect(res).toMatchObject({ ok: true, steps: 1 });
    const forestId = (res.results[0].result as { layerId: string }).layerId;
    expect((res.results[1].result as { layerId: string; tiles: number }).layerId).toBe(forestId);
    expect(ed.raster.get(forestId)!.tileCount).toBeGreaterThan(0);
    expect(ed.raster.get('land')!.tileCount).toBeGreaterThan(0);
    const snap = ed.history.snapshot();
    expect(snap.labels).toHaveLength(1);
    expect(snap.labels[0]).toMatch(/^Paint Forest and Paint Land \(via automation\)$/);
    expect(snap.sources).toEqual(['automation']);

    await registry.runBatch(host, [{ name: 'history.undo' }]);
    expect(findLayer(ed.doc, forestId)).toBeUndefined();
    expect(ed.raster.get('land')!.tileCount).toBe(0);
    await registry.runBatch(host, [{ name: 'history.redo' }]);
    expect(findLayer(ed.doc, forestId)?.name).toBe('Forest');
    expect(ed.raster.get(forestId)!.tileCount).toBeGreaterThan(0);
  });

  it('a scripted stroke paints exactly what the same pointer stroke paints', async () => {
    const ed = await created();
    const pts = line(300, 300, 1200, 900, 20);
    await registry.runBatch(host, [{ name: 'stroke', args: { layerId: 'land', points: pts.map((p) => ({ ...p, pressure: 0.5 })) } }]);
    const viaBridge = ed.raster.get('land')!.checksum();
    await ed.undo();
    ed.setTool('brush');
    ed.setActiveLayer('land');
    // Scripted pressure is pen pressure (a mouse would be full pressure, tools/pressure.ts).
    const s = (p: { x: number; y: number }) => ({ x: p.x, y: p.y, sx: 0, sy: 0, pressure: 0.5, pointerType: 'pen', time: 0, button: 0, shift: false, alt: false, ctrl: false });
    ed.pointerDown(s(pts[0]));
    for (const p of pts.slice(1)) ed.pointerMove(s(p));
    ed.pointerUp(s(pts[pts.length - 1]));
    await ed.idle();
    expect(ed.raster.get('land')!.checksum()).toBe(viaBridge);
  });

  it('per-stroke options do not stick; tool.setOptions does', async () => {
    const ed = await created();
    const before = ed.toolOptions('brush').size;
    await registry.runBatch(host, [{ name: 'stroke', args: { points: line(0, 0, 100, 0), size: 32 } }]);
    expect(ed.toolOptions('brush').size).toBe(before);
    await registry.runBatch(host, [{ name: 'tool.setOptions', args: { toolId: 'brush', size: 64 } }]);
    expect(ed.toolOptions('brush').size).toBe(64);
  });

  it('a failing command rolls back the step it was building', async () => {
    const ed = await created();
    await registry.runBatch(host, [{ name: 'layer.set', args: { layerId: 'land', name: 'Continent' } }]);
    const res = await registry.runBatch(host, [
      { name: 'layer.add', args: { kind: 'colourPaint', name: 'Doomed' } },
      { name: 'layer.set', args: { layerId: 'land', locked: true } },
      { name: 'stroke', args: { layerId: 'land', points: line(0, 0, 50, 50) } },
    ]);
    expect(res).toMatchObject({ ok: false, failedIndex: 2, rolledBack: true, steps: 0 });
    expect(res.error).toMatch(/locked/);
    expect(ed.doc.groups.flatMap((g) => g.layers).some((l) => l.name === 'Doomed')).toBe(false);
    expect(findLayer(ed.doc, 'land')).toMatchObject({ locked: false, name: 'Continent' });
    // The earlier, separate step is untouched and still undoable.
    expect(ed.history.snapshot().labels[0]).toMatch(/Rename "Land" to "Continent" \(via automation\)/);
    // ED1ba 8: the rolled-back half batch is gone, not waiting on the redo branch.
    expect(ed.history.snapshot().labels).toHaveLength(1);
    expect(ed.history.canRedo).toBe(false);
  });

  it('barriers split a batch: undo inside a batch undoes the previous step, not a half-built one', async () => {
    const ed = await created();
    const res = await registry.runBatch(host, [
      { name: 'layer.add', args: { kind: 'colourPaint', name: 'A' } },
      { name: 'history.undo' },
      { name: 'layer.add', args: { kind: 'colourPaint', name: 'B' } },
    ]);
    expect(res.ok).toBe(true);
    const names = ed.doc.groups.flatMap((g) => g.layers).map((l) => l.name);
    expect(names).toContain('B');
    expect(names).not.toContain('A');
    // A was recorded then undone; B's step replaced the redo branch.
    expect(ed.history.snapshot().labels).toEqual(['Add layer "B" (via automation)']);
  });

  it('commands without an open editor say so; project commands do not need one', async () => {
    const res = await registry.runBatch(host, [{ name: 'layer.add', args: { kind: 'colourPaint' } }]);
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/No map is open/);
    const list = await registry.runBatch(host, [{ name: 'project.list', args: {} }]);
    expect(list.ok).toBe(true);
  });

  it('doc.patch edits paths as one step and refuses the raster', async () => {
    const ed = await created();
    const ok = await registry.runBatch(host, [{ name: 'doc.patch', args: { label: 'Sea colour', changes: [{ path: ['background', 'colour'], value: '#112233' }] } }]);
    expect(ok.ok).toBe(true);
    expect(ed.doc.background.colour).toBe('#112233');
    expect(ed.history.snapshot().labels).toEqual(['Sea colour (via automation)']);
    const bad = await registry.runBatch(host, [{ name: 'doc.patch', args: { changes: [{ path: ['raster', 'tiles'], value: [] }] } }]);
    expect(bad.error).toMatch(/may not change "raster"/);
  });

  it('project.create uses the New-map defaults; save and export go through the host', async () => {
    await registry.runBatch(host, [{ name: 'project.create', args: { worldId: 'w', name: 'Big' } }]);
    expect(host.current!.doc.canvas).toMatchObject({ width: 8192, height: 4096 });
    await registry.runBatch(host, [{ name: 'project.create', args: { worldId: 'w', name: 'Crypt', mode: 'battlemap', squaresX: 10, squaresY: 5 } }]);
    expect(host.current!.doc.canvas).toMatchObject({ width: 1400, height: 700 });
    const res = await registry.runBatch(host, [{ name: 'stroke', args: { points: line(10, 10, 300, 300) } }, { name: 'project.save' }, { name: 'project.export' }]);
    expect(res.ok).toBe(true);
    expect(res.results[1].result).toMatchObject({ saved: true, status: 'saved' });
    expect(res.results[2].result).toMatchObject({ assetId: 'asset-p2' });
    expect(host.events.some((e) => e.type === 'export.progress')).toBe(true);
    expect(host.server.document!.raster.tiles.length).toBeGreaterThan(0);
  });

  it('camera.set centres a world point; camera.fit frames the map', async () => {
    const ed = await created();
    await registry.runBatch(host, [{ name: 'camera.set', args: { centerX: 1000, centerY: 600, zoom: 0.5 } }]);
    expect(ed.camera.zoom).toBe(0.5);
    expect(ed.camera.screenToWorld({ x: 500, y: 250 })).toEqual({ x: 1000, y: 600 });
    await registry.runBatch(host, [{ name: 'camera.fit', args: {} }]);
    const r = ed.camera.visibleWorldRect(1000, 500);
    expect(r.width).toBeGreaterThanOrEqual(4096);
  });

  it('app.navigate checks its ids and waits for an editor target', async () => {
    const bad = await registry.runBatch(host, [{ name: 'app.navigate', args: { to: 'campaign', worldId: 'w' } }]);
    expect(bad.error).toMatch(/needs campaignId/);
    await registry.runBatch(host, [{ name: 'project.create', args: { worldId: 'w', name: 'X', open: false } }]);
    expect(host.current).toBeNull();
    const res = await registry.runBatch(host, [{ name: 'app.navigate', args: { to: 'editor', projectId: 'p1' } }]);
    expect(res.ok).toBe(true);
    expect(host.current?.projectId).toBe('p1');
  });

  it('the document query reflects the editor, selects keys and rejects unknown ones', async () => {
    expect(queryDocument(host, ['editorOpen', 'layers', 'route'])).toEqual({ editorOpen: false, layers: null, route: '/somewhere' });
    await created();
    await registry.runBatch(host, [{ name: 'layer.add', args: { kind: 'colourPaint', name: 'Forest' } }, { name: 'stroke', args: { points: line(0, 0, 400, 400) } }]);
    const q = queryDocument(host, ['layers', 'activeTool', 'history', 'project', 'save', 'camera']);
    expect(Object.keys(q).sort()).toEqual(['activeTool', 'camera', 'history', 'layers', 'project', 'save']);
    const forest = (q.layers as Array<{ name: string; tiles: number; group: string }>).find((l) => l.name === 'Forest')!;
    expect(forest).toMatchObject({ group: 'terrain' });
    expect(forest.tiles).toBeGreaterThan(0);
    expect(q.activeTool).toBe('brush');
    expect(q.history).toMatchObject({ cursor: 1, canUndo: true, sources: ['automation'] });
    expect(q.save).toMatchObject({ status: 'dirty', dirty: true });
    expect(() => queryDocument(host, ['layrs'])).toThrow(/Unknown document key layrs/);
    expect(Object.keys(queryDocument(host))).toEqual(expect.arrayContaining(['project', 'canvas', 'grid', 'toolOptions', 'view', 'counts', 'route']));
  });
});

describe('runBatch signal (Plan/11 UI9 Stop)', () => {
  it('an abort before a command rolls the step back like a failure: "Stopped", nothing redoable', async () => {
    const ed = await created();
    const ac = new AbortController();
    registry.register({ name: 'test.stop', description: 'aborts', args: S.obj({}), run: () => void ac.abort() });
    const res = await registry.runBatch(
      host,
      [
        { name: 'layer.add', args: { kind: 'colourPaint', name: 'Doomed' } },
        { name: 'test.stop' },
        { name: 'layer.add', args: { kind: 'colourPaint', name: 'Never' } },
      ],
      { label: 'Islands · Paint', source: 'chat', signal: ac.signal },
    );
    expect(res).toMatchObject({ ok: false, error: 'Stopped', stopped: true, failedIndex: 2, rolledBack: true, steps: 0 });
    expect(res.results.map((r) => r.name)).toEqual(['layer.add', 'test.stop']);
    const names = ed.doc.groups.flatMap((g) => g.layers).map((l) => l.name);
    expect(names).not.toContain('Doomed');
    expect(names).not.toContain('Never');
    expect(ed.history.snapshot().labels).toEqual([]);
    expect(ed.history.canRedo).toBe(false);
  });

  it('an already-aborted signal runs nothing; an unaborted one changes nothing', async () => {
    const ed = await created();
    const ac = new AbortController();
    ac.abort();
    const stopped = await registry.runBatch(host, [{ name: 'layer.add', args: { kind: 'colourPaint', name: 'X' } }], { signal: ac.signal });
    expect(stopped).toMatchObject({ ok: false, stopped: true, failedIndex: 0, steps: 0, results: [] });
    const ok = await registry.runBatch(host, [{ name: 'layer.add', args: { kind: 'colourPaint', name: 'Y' } }], { label: 'Islands · Paint', source: 'chat', signal: new AbortController().signal });
    expect(ok).toMatchObject({ ok: true, steps: 1 });
    expect(ed.history.snapshot().labels).toEqual(['Map chat: Islands · Paint']);
    expect(ed.history.snapshot().sources).toEqual(['chat']);
  });
});
