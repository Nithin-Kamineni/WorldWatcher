import { beforeEach, describe, expect, it } from 'vitest';
import { Editor, type ProjectApi } from '../Editor';
import { StaticAssetCatalog, testAsset } from '../assets/types';
import { MemorySpillStore } from '../commands/History';
import { createDocument } from '../document/createDocument';
import { MemoryJournalStore } from '../io/journal';
import { syncCodec } from '../raster/codec';
import { registerBuiltinTools } from '../tools/builtinTools';
import { SCATTER_TOOL_ID } from '../tools/scatterTool';
import { scatterAssets, scatterDab, scatterLayerId } from './applyScatter';
import { dabLimit, scatterCapacity, scatterOptionsFrom } from '../tools/scatterTool';
import { SCATTER_CURSOR_DOTS, scatterCursorKey, scatterCursorPoints } from './scatterCursor';

const api: ProjectApi = {
  saveDocument: async () => ({ revision: 2 }),
  missingTiles: async () => [],
  putTile: async () => undefined,
  fetchTiles: async () => new Map(),
};

let editor: Editor;

beforeEach(async () => {
  editor = await Editor.open(
    { id: 'p1', name: 'Map', revision: 1, document: createDocument({ mode: 'atlas', width: 4096, height: 2048 }) },
    { api, codec: syncCodec, journalStore: new MemoryJournalStore(), spill: new MemorySpillStore(), ramCapBytes: 256 << 20, diskCapBytes: 1 << 30, autosaveMs: 0 },
  );
  registerBuiltinTools(editor);
  editor.assets = new StaticAssetCatalog([testAsset('pine', { name: 'Pine' }), testAsset('oak', { name: 'Oak' })]);
  editor.setTool(SCATTER_TOOL_ID);
  editor.palette.set(['pine', 'oak']);
});

describe('scatter density cursor (W14)', () => {
  it('shows nothing until stamps are chosen', () => {
    editor.palette.set([]);
    expect(scatterCursorKey(editor, 1000, 500, 128)).toBeNull();
    expect(scatterCursorPoints(editor, 1000, 500, 128)).toHaveLength(0);
  });

  it('the dots ARE the anchors one dab would place, in order', () => {
    // The very call the stroke makes, with the same per-dab limit the rate gives it.
    const o = scatterOptionsFrom(editor.toolOptions(SCATTER_TOOL_ID));
    const assets = scatterAssets(editor);
    const limit = dabLimit(scatterCapacity(editor, 128, o, assets), 1);
    const dab = scatterDab(editor, scatterLayerId(editor) ?? '', 1000, 500, 128, o, assets, limit);
    const pts = scatterCursorPoints(editor, 1000, 500, 128);
    expect(dab.length).toBeGreaterThan(5);
    expect(pts.length / 2).toBe(Math.min(dab.length, SCATTER_CURSOR_DOTS));
    for (let i = 0; i < pts.length / 2; i++) {
      expect(pts[2 * i]).toBe(dab[i].x);
      expect(pts[2 * i + 1]).toBe(dab[i].y);
    }
    // Every dot is inside the ring.
    for (let i = 0; i < pts.length; i += 2) expect(Math.hypot(pts[i] - 1000, pts[i + 1] - 500)).toBeLessThanOrEqual(128 + 1);
  });

  it('density thins the dots, and the cursor writes nothing', () => {
    const docBefore = JSON.stringify(editor.doc);
    const full = scatterCursorPoints(editor, 1000, 500, 200).length / 2;
    editor.setToolOptions(SCATTER_TOOL_ID, { density: 0.25 });
    const quarter = scatterCursorPoints(editor, 1000, 500, 200).length / 2;
    expect(full).toBeGreaterThan(8);
    expect(quarter).toBeLessThan(full * 0.6);
    expect(quarter).toBeGreaterThan(0);
    expect(JSON.stringify(editor.doc)).toBe(docBefore);
    expect(editor.history.snapshot().labels).toEqual([]);
  });

  it('is capped, so a huge brush still costs a fixed draw', () => {
    editor.setToolOptions(SCATTER_TOOL_ID, { spacing: 0.1, scale: 0.1 });
    expect(scatterCursorPoints(editor, 2000, 1000, 2048).length / 2).toBeLessThanOrEqual(SCATTER_CURSOR_DOTS);
  });

  it('the key holds still within a cell and changes when the pointer crosses one, or an option does', () => {
    const k = scatterCursorKey(editor, 1000, 500, 128)!;
    expect(scatterCursorKey(editor, 1000.4, 500.4, 128)).toBe(k);
    expect(scatterCursorKey(editor, 1400, 500, 128)).not.toBe(k);
    expect(scatterCursorKey(editor, 1000, 500, 256)).not.toBe(k);
    editor.setToolOptions(SCATTER_TOOL_ID, { seed: 1234 });
    expect(scatterCursorKey(editor, 1000, 500, 128)).not.toBe(k);
  });
});
