import { beforeEach, describe, expect, it } from 'vitest';
import { Editor, type ProjectApi } from '../Editor';
import { MemorySpillStore } from '../commands/History';
import { createDocument } from '../document/createDocument';
import { MemoryJournalStore } from '../io/journal';
import { syncCodec } from '../raster/codec';
import { registerBuiltinTools } from '../tools/builtinTools';
import { createAutomationRegistry, type AutomationHost } from './index';
import type { CommandRegistry } from './registry';
import { setOutputService, type OutputService, type SavedTheme } from './outputCommands';

const api: ProjectApi = {
  saveDocument: async () => ({ revision: 2 }),
  missingTiles: async () => [],
  putTile: async () => undefined,
  fetchTiles: async () => new Map(),
};

let editor: Editor;
let registry: CommandRegistry;
let host: AutomationHost;

beforeEach(async () => {
  editor = await Editor.open(
    { id: 'p1', name: 'Map', revision: 1, document: createDocument({ mode: 'atlas', width: 2048, height: 1024 }) },
    { api, codec: syncCodec, journalStore: new MemoryJournalStore(), spill: new MemorySpillStore(), ramCapBytes: 64 << 20, diskCapBytes: 1 << 30, autosaveMs: 0 },
  );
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

const themes: SavedTheme[] = [];
let used: string | null = 'none';
beforeEach(() => {
  themes.length = 0;
  used = 'none';
  const service: OutputService = {
    printTiles: async (_ed, req) => ({ assetId: 'pdf', url: '/x.pdf', pages: 3, tiles: 2, labels: ['A1', 'B1'], orientation: req.orientation ?? 'portrait' }),
    saveSelectionAsStamp: async () => {
      throw new Error('n/a');
    },
    listBrushes: async () => [{ id: 'b1', name: 'Splat', spacing: 0.3, scatter: 0, rotationJitter: 0, thumbUrl: '' }],
    addBrush: async (id, p) => ({ id, name: 'x', ...p, thumbUrl: '' }),
    useBrush: async (_ed, id) => {
      used = id;
      return id ? { id, name: 'Splat', spacing: 0.3, scatter: 0, rotationJitter: 0, thumbUrl: '' } : null;
    },
    listThemes: async () => themes,
    createTheme: async (t) => {
      const s = { id: `t${themes.length + 1}`, name: t.name, data: t };
      themes.push(s);
      return s;
    },
  };
  setOutputService(service);
});

describe('output automation commands', () => {
  it('saves, exports, imports and partially applies a theme as one undo step', async () => {
    await run('theme.apply', { builtinId: 'feudal' });
    await run('look.set', { vignette: 0.12 });
    const saved = await run('theme.save', { name: 'Murky' });
    expect(saved.id).toBe('t1');
    const exported = await run('theme.export', { name: 'Murky' });
    expect(exported.fileName).toBe('Murky.wwtheme.json');
    const imported = await run('theme.import', { data: exported.text, name: 'ignored' });
    expect(imported.name).toBe('Murky');
    expect(imported.warnings).toEqual([]);
    const listed = await run('theme.saved');
    expect((listed.saved as unknown[]).length).toBe(2);

    await run('theme.apply', { builtinId: 'adventure' });
    const before = editor.history.snapshot().labels.length;
    const r = await run('theme.apply', { themeId: 'Murky', groups: ['grade', 'water'] });
    expect(r.themeId).toBe('adventure'); // a partial apply keeps the map's theme
    expect(editor.doc.themeOverrides.vignette).toBe(0.12);
    expect(editor.doc.themeOverrides.waterTexture).toBe('Feudal');
    expect(editor.doc.themeOverrides.groundTexture).toBeUndefined();
    expect(editor.history.snapshot().labels.length).toBe(before + 1);
    expect(editor.history.snapshot().labels.at(-1)).toMatch(/Murky.*Water.*Grade/);
    await editor.undo();
    expect(editor.doc.themeOverrides.vignette).toBeUndefined();
  });

  it('rejects bad theme input and ambiguous applies', async () => {
    await expect(run('theme.import', { data: 'nope' })).rejects.toThrow(/JSON/);
    await expect(run('theme.apply', {})).rejects.toThrow(/exactly one/);
    await expect(run('theme.apply', { themeId: 'missing' })).rejects.toThrow(/No saved theme/);
  });

  it('routes print and brushes through the output service', async () => {
    const p = await run('print.tiles', { paper: 'a4', orientation: 'landscape' });
    expect(p.pages).toBe(3);
    expect(p.orientation).toBe('landscape');
    expect((await run('brush.list')).brushes).toHaveLength(1);
    await run('brush.use', { id: 'b1' });
    expect(used).toBe('b1');
    await run('brush.use', { id: 'round' });
    expect(used).toBeNull();
  });
});
