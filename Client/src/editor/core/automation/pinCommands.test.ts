import { beforeEach, describe, expect, it } from 'vitest';
import { Editor, type ProjectApi } from '../Editor';
import { MemorySpillStore } from '../commands/History';
import { createDocument } from '../document/createDocument';
import { MemoryJournalStore } from '../io/journal';
import { syncCodec } from '../raster/codec';
import { registerBuiltinTools } from '../tools/builtinTools';
import { attachEditorLinks } from '../atlas/editorLinks';
import { createLinkResolver, type ResolvedEntity } from '../atlas/links';
import { createAutomationRegistry, type AutomationHost } from './index';
import type { CommandRegistry } from './registry';

const api: ProjectApi = {
  saveDocument: async () => ({ revision: 2 }),
  missingTiles: async () => [],
  putTile: async () => undefined,
  fetchTiles: async () => new Map(),
};

const ART = '11111111-1111-4111-8111-111111111111';
const NPC = '22222222-2222-4222-8222-222222222222';
const FAC = '33333333-3333-4333-8333-333333333333';

let editor: Editor;
let registry: CommandRegistry;
let host: AutomationHost;
let db: Map<string, Partial<ResolvedEntity>>;

beforeEach(async () => {
  editor = await Editor.open(
    { id: 'p1', name: 'Map', revision: 1, document: createDocument({ mode: 'atlas', width: 2048, height: 2048 }) },
    { api, codec: syncCodec, journalStore: new MemoryJournalStore(), spill: new MemorySpillStore(), ramCapBytes: 256 << 20, diskCapBytes: 1 << 30, autosaveMs: 0 },
  );
  registerBuiltinTools(editor);
  db = new Map([
    [ART, { name: 'Highcastle' }],
    [NPC, { name: 'Mirela Voss' }],
    [FAC, { name: 'Kingdom of Aldmark', colour: '#3f7a3a' }],
  ]);
  attachEditorLinks(editor, {
    worldId: 'w',
    resolver: createLinkResolver(async (links) => links.filter((l) => db.has(l.id)).map((l) => ({ type: l.type, id: l.id, missing: false, name: null, playerVisible: true, ...db.get(l.id) }) as ResolvedEntity)),
  });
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

const batch = (commands: Array<{ name: string; args?: unknown }>) => registry.runBatch(host, commands);
const run = async (name: string, args: unknown = {}) => {
  const res = await batch([{ name, args }]);
  if (!res.ok) throw new Error(res.error);
  return res.results[0].result as Record<string, any>;
};

describe('pin automation commands', () => {
  it('registers every command with a schema, and validates before running', async () => {
    const names = registry.schema().map((c) => c.name);
    for (const n of ['pin.add', 'pin.update', 'pin.remove', 'pin.list', 'pinGroup.add', 'pinGroup.update', 'territory.linkFaction', 'link.resolve']) expect(names).toContain(n);
    await expect(batch([{ name: 'pin.add', args: { x: 1 } }])).rejects.toThrow();
    await expect(batch([{ name: 'pin.add', args: { x: 1, y: 2, link: { type: 'dragon', id: ART } } }])).rejects.toThrow();
  });

  it('pin.add / update / list / remove, with live names and missing links', async () => {
    const g = await run('pinGroup.add', { name: 'Cities', colour: '#b23a2a', glyph: 'city' });
    expect(g).toMatchObject({ name: 'Cities', colour: '#b23a2a', glyph: 'city', gmOnly: false, pins: 0 });
    const a = await run('pin.add', { x: 100, y: 200, link: { type: 'article', id: ART } });
    expect(a).toMatchObject({ group: g.id, x: 100, y: 200, glyph: 'city', gmOnly: false });
    const b = await run('pin.add', { x: 300, y: 400, link: { type: 'npc', id: NPC }, gmOnly: true, glyph: 'skull' });
    const c = await run('pin.add', { x: 50, y: 60 });
    expect(c.state).toBe('unlinked');

    const resolved = await run('link.resolve');
    expect(resolved.links).toEqual(expect.arrayContaining([expect.objectContaining({ id: ART, name: 'Highcastle', state: 'ok' }), expect.objectContaining({ id: NPC, name: 'Mirela Voss' })]));

    let list = await run('pin.list');
    expect(list.total).toBe(3);
    expect(list.pins.find((p: any) => p.id === a.id)).toMatchObject({ name: 'Highcastle', state: 'ok' });
    expect(list.pins.find((p: any) => p.id === b.id)).toMatchObject({ gmOnly: true, glyph: 'skull', glyphOverride: 'skull' });
    expect(list.groups[0]).toMatchObject({ id: g.id, pins: 3 });

    // Renamed and deleted elsewhere: refresh shows the live name and the missing flag.
    db.set(ART, { name: 'Whitecastle' });
    db.delete(NPC);
    const again = await run('link.resolve', { refresh: true });
    expect(again.links.find((l: any) => l.id === ART)).toMatchObject({ name: 'Whitecastle', state: 'ok' });
    expect(again.links.find((l: any) => l.id === NPC)).toMatchObject({ missing: true, state: 'missing' });
    list = await run('pin.list');
    expect(list.pins.find((p: any) => p.id === b.id)).toMatchObject({ state: 'missing', name: null });

    const moved = await run('pin.update', { id: c.id, x: 70, link: { type: 'faction', id: FAC }, glyph: null });
    expect(moved).toMatchObject({ x: 70, y: 60, link: { type: 'faction', id: FAC } });
    const cleared = await run('pin.update', { id: c.id, link: null });
    expect(cleared.state).toBe('unlinked');

    const g2 = await run('pinGroup.add', { name: 'GM notes', gmOnly: true, glyph: 'note' });
    const re = await run('pin.update', { id: a.id, group: g2.id });
    expect(re).toMatchObject({ group: g2.id, glyph: 'note' });

    const rm = await run('pin.remove', { ids: [a.id, 'nope'] });
    expect(rm).toEqual({ removed: 1, remaining: 2 });
  });

  it('pin.add with a link is ONE undo step, even when it makes the "Pins" group (ED8a 3)', async () => {
    const before = editor.history.snapshot().cursor;
    const p = await run('pin.add', { x: 10, y: 20, link: { type: 'article', id: ART } });
    expect(editor.vectorItem('pins', p.id)!.link).toEqual({ type: 'article', id: ART });
    expect(editor.history.snapshot().cursor).toBe(before + 1);
    await editor.undo();
    expect(editor.vectorItem('pins', p.id)).toBeUndefined();
    expect(editor.doc.pins).toHaveLength(0);
  });

  it('a batch is one undo step', async () => {
    const res = await batch([
      { name: 'pinGroup.add', args: { name: 'Dungeons' } },
      { name: 'pin.add', args: { x: 1, y: 1 } },
      { name: 'pin.add', args: { x: 2, y: 2 } },
    ]);
    expect(res.ok).toBe(true);
    expect(editor.doc.pins).toHaveLength(2);
    await editor.undo();
    expect(editor.doc.pins).toHaveLength(0);
    expect(editor.doc.groups.flatMap((gr) => gr.layers).some((l) => l.kind === 'pins')).toBe(false);
  });

  it('pinGroup.update changes the look and flags', async () => {
    const g = await run('pinGroup.add', { name: 'Quests' });
    const u = await run('pinGroup.update', { id: g.id, colour: '#c08a1e', glyph: 'scroll', gmOnly: true, name: 'Side quests' });
    expect(u).toMatchObject({ name: 'Side quests', colour: '#c08a1e', glyph: 'scroll', gmOnly: true });
    await expect(run('pinGroup.update', { id: 'nope' })).rejects.toThrow(/not a pin group/);
  });

  it('territory.linkFaction links, marks secret and clears', async () => {
    const t = await run('territory.add', { points: [{ x: 100, y: 100 }, { x: 500, y: 100 }, { x: 300, y: 400 }] });
    const linked = await run('territory.linkFaction', { id: t.id, factionId: FAC, gmOnly: true });
    expect(linked).toMatchObject({ id: t.id, factionId: FAC, gmOnly: true });
    await run('link.resolve');
    const again = await run('territory.linkFaction', { id: t.id, factionId: FAC });
    expect(again.colour).toBe('#3f7a3a');
    const cleared = await run('territory.linkFaction', { id: t.id, factionId: null, gmOnly: false });
    expect(cleared).toMatchObject({ factionId: null, gmOnly: false });
    expect(editor.vectorItem('regions', t.id)!.factionId).toBeUndefined();
  });
});
