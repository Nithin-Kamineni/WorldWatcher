import { beforeEach, describe, expect, it } from 'vitest';
import { Editor, type ProjectApi } from '../Editor';
import { MemorySpillStore } from '../commands/History';
import { createDocument } from '../document/createDocument';
import { MemoryJournalStore } from '../io/journal';
import { syncCodec } from '../raster/codec';
import { registerBuiltinTools } from '../tools/builtinTools';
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
  return res.results[0].result as Record<string, unknown> & { look: Record<string, unknown>; themeId: string };
};

describe('look automation commands', () => {
  it('registers theme.list, theme.set, look.set and look.reset once each, with schemas', () => {
    const schema = registry.schema();
    for (const n of ['theme.list', 'theme.set', 'look.set', 'look.reset']) expect(schema.filter((c) => c.name === n)).toHaveLength(1);
    const lookSet = schema.find((c) => c.name === 'look.set')!;
    expect(Object.keys(lookSet.args.properties ?? {})).toContain('coastStyle');
    expect(lookSet.args.properties!.coastStyle.enum).toEqual(['none', 'solid', 'glow', 'ring', 'ripple', 'hatch', 'dashes']);
  });

  it('theme.list lists the 9 themes and the open map is Adventure', async () => {
    const r = await run('theme.list');
    expect(r.current).toBe('adventure');
    expect((r.themes as Array<{ id: string }>).map((t) => t.id)).toHaveLength(9);
  });

  it('theme.set applies a theme as one undo step and clears overrides', async () => {
    await run('look.set', { vignette: 0.9 });
    const r = await run('theme.set', { themeId: 'worn' });
    expect(r.themeId).toBe('worn');
    expect(r.look.coastStyle).toBe('ring');
    expect(editor.doc.themeOverrides).toEqual({});
    expect(editor.history.snapshot().labels.slice(-1)[0]).toMatch(/Worn/);
    await editor.undo();
    expect(editor.doc.themeId).toBe('adventure');
    expect(editor.doc.themeOverrides).toEqual({ vignette: 0.9 });
  });

  it('look.set merges partial overrides, validates, and undoes in one step', async () => {
    await run('look.set', { coastStyle: 'ripple', coastFxDistance: 30 });
    const r = await run('look.set', { outlineColour: '#112233', gradeStops: ['#000000', '#ffffff'], gradeAmount: 0.4 });
    expect(r.look).toMatchObject({ coastStyle: 'ripple', coastFxDistance: 30, outlineColour: '#112233ff', gradeAmount: 0.4 });
    expect(editor.doc.themeOverrides).toMatchObject({ coastStyle: 'ripple', outlineColour: '#112233ff' });
    // Schema-validated: an unknown style or key never runs.
    await expect(run('look.set', { coastStyle: 'wavy' })).rejects.toThrow(/coastStyle/);
    await expect(run('look.set', { coastFxDistance: 500 })).rejects.toThrow(/<= 64/);
    await expect(run('look.set', { sparkle: 1 })).rejects.toThrow(/sparkle/);
    // A colour the schema lets through but isn't a colour is refused by the look itself.
    await expect(run('look.set', { coastColour: 'teal' })).rejects.toThrow(/coastColour/);
    await expect(run('look.set', {})).rejects.toThrow(/at least one/);
    await editor.undo();
    expect(editor.doc.themeOverrides).toEqual({ coastStyle: 'ripple', coastFxDistance: 30 });
  });

  it('look.reset drops some or all overrides', async () => {
    await run('look.set', { vignette: 0.1, paper: 0.5 });
    let r = await run('look.reset', { keys: ['paper'] });
    expect(editor.doc.themeOverrides).toEqual({ vignette: 0.1 });
    r = await run('look.reset');
    expect(editor.doc.themeOverrides).toEqual({});
    expect(r.look.vignette).toBe(0.54); // Adventure's own
  });
});
