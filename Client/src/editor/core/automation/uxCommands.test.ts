import { beforeEach, describe, expect, it } from 'vitest';
import { Editor, type ProjectApi } from '../Editor';
import { MemorySpillStore } from '../commands/History';
import { createDocument } from '../document/createDocument';
import { MemoryJournalStore } from '../io/journal';
import { syncCodec } from '../raster/codec';
import { registerBuiltinTools } from '../tools/builtinTools';
import { editorBindings } from '../keymap/bindings';
import { effectiveKey, keyIndex, type KeymapOverrides } from '../keymap/keymap';
import { createAutomationRegistry, type AutomationHost } from './index';
import type { CommandRegistry } from './registry';
import type { UxHost } from './uxCommands';

const api: ProjectApi = {
  saveDocument: async () => ({ revision: 2 }),
  missingTiles: async () => [],
  putTile: async () => undefined,
  fetchTiles: async () => new Map(),
};

let editor: Editor;
let registry: CommandRegistry;
let host: AutomationHost;
let keymap: KeymapOverrides;
let calls: string[];
let consent: boolean;

async function open(mode: 'atlas' | 'battlemap') {
  editor = await Editor.open(
    { id: 'p1', name: 'Map', revision: 1, document: createDocument(mode === 'atlas' ? { mode, width: 2048, height: 1024 } : { mode, width: 1400, height: 1400, pxPerSquare: 140, feetPerSquare: 5 }) },
    { api, codec: syncCodec, journalStore: new MemoryJournalStore(), spill: new MemorySpillStore(), ramCapBytes: 64 << 20, diskCapBytes: 1 << 30, autosaveMs: 0 },
  );
  registerBuiltinTools(editor);
}

beforeEach(async () => {
  await open('battlemap');
  registry = createAutomationRegistry();
  keymap = {};
  calls = [];
  consent = true;
  const ux: UxHost = {
    keymap: () => keymap,
    setKeymap: (k) => void (keymap = k),
    openPalette: (q) => void calls.push(`palette:${q ?? ''}`),
    startTour: () => (calls.push('tour'), true),
    consentPending: () => consent,
    answerConsent: (c, r) => {
      calls.push(`consent:${c}:${r}`);
      consent = false;
    },
  };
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
    ux,
  };
});

const run = async (name: string, args: unknown = {}) => {
  const res = await registry.runBatch(host, [{ name, args }]);
  if (!res.ok) throw new Error(res.error);
  return res.results[0].result as Record<string, unknown>;
};

describe('the real tool set', () => {
  it('has one default key per key per mode', () => {
    const defs = editorBindings(editor.tools.values());
    for (const m of ['atlas', 'battlemap'] as const) {
      const seen = new Map<string, string>();
      for (const d of defs) {
        const k = effectiveKey(d, {}, m);
        if (!k) continue;
        expect(seen.get(k), `${k} in ${m}: ${d.id} vs ${seen.get(k)}`).toBeUndefined();
        seen.set(k, d.id);
      }
    }
    // The Plan/06 §2 keys, per mode.
    const bm = keyIndex(defs, {}, 'battlemap');
    const at = keyIndex(defs, {}, 'atlas');
    expect(bm.get('W')).toBe('tool.wall');
    expect(bm.get('Shift+W')).toBe('tool.wallEdit');
    expect(bm.get('D')).toBe('tool.door');
    expect(bm.get('O')).toBe('tool.light');
    expect(at.get('W')).toBe('tool.freshwaterBrush');
    expect(at.get('N')).toBe('tool.pin');
    expect(at.get('B')).toBe('brush.smart');
    expect(at.get('V')).toBe('tool.select');
    expect(at.get('Ctrl+G')).toBe('landmass.wizard');
    expect(bm.get('#')).toBe('grid.toggle');
  });
});

describe('hotkey.*', () => {
  it('sets, lists, refuses a clash without swap, swaps, resets', async () => {
    const r = await run('hotkey.set', { command: 'door', key: 'shift+q', mode: 'battlemap' });
    expect(r).toMatchObject({ command: 'tool.door', battlemap: 'Shift+Q', atlas: null, swapped: [] });
    const rows = (await run('hotkey.list', { customisedOnly: true })) as unknown as Array<{ id: string }>;
    expect(rows.map((x) => x.id)).toEqual(['tool.door']);

    const clash = await registry.runBatch(host, [{ name: 'hotkey.set', args: { command: 'tool.door', key: 'Shift+W', mode: 'battlemap' } }]);
    expect(clash.ok).toBe(false);
    expect(clash.error).toMatch(/Shift\+W is Edit walls in battlemaps - pass swap: true/);

    const s = await run('hotkey.set', { command: 'tool.door', key: 'Shift+W', mode: 'battlemap', swap: true });
    expect(s.swapped).toEqual([{ command: 'tool.wallEdit', label: 'Edit walls', mode: 'battlemap' }]);
    expect(keymap['tool.wallEdit']).toEqual({ battlemap: 'Shift+Q' });

    const reserved = await registry.runBatch(host, [{ name: 'hotkey.set', args: { command: 'tool.door', key: 'Ctrl+T' } }]);
    expect(reserved.error).toMatch(/browser/);

    await run('hotkey.reset', { command: 'door' });
    expect(keymap['tool.door']).toBeUndefined();
    await run('hotkey.reset');
    expect(keymap).toEqual({});
    // Nothing here is a document change: no undo step.
    expect(editor.history.snapshot().labels).toEqual([]);
  });

  it('palette.open, tour.start and app.answerConsent reach the UI host', async () => {
    await run('palette.open', { query: 'wall' });
    await run('tour.start');
    expect(await run('app.answerConsent', { choice: 'basic' })).toEqual({ wasWaiting: true, choice: 'basic' });
    expect(calls).toEqual(['palette:wall', 'tour', 'consent:basic:true']);
  });
});
