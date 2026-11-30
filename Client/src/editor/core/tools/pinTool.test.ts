import { beforeEach, describe, expect, it } from 'vitest';
import { Editor, type ProjectApi } from '../Editor';
import { MemorySpillStore } from '../commands/History';
import { allLayers, createDocument } from '../document/createDocument';
import { MemoryJournalStore } from '../io/journal';
import { syncCodec } from '../raster/codec';
import { registerBuiltinTools } from './builtinTools';
import { PIN_TOOL_ID, pinTool } from './pinTool';
import type { PointerSample } from './types';
import { PIN_HEAD_ABOVE_PX, addPinGroup, hitPin, pinDisplay, pinMarkerDistance, pinUi, selectedPinId, updatePinGroup } from '../atlas/pinActions';
import { attachEditorLinks } from '../atlas/editorLinks';
import { createLinkResolver, type ResolvedEntity } from '../atlas/links';
import { linkTerritoryFaction, editorTerritoryColour } from '../atlas/territoryFaction';
import { factionFallbackColour } from '../atlas/links';
import { pinGlyph, pinGroupStyle, type PinLink } from '../document/pins';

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
let t = 0;
/** What the fake server knows: id -> row (missing when absent). */
let db: Map<string, Partial<ResolvedEntity>>;
let fetches = 0;

const tick = () => new Promise((r) => setTimeout(r, 0));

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
  fetches = 0;
  const resolver = createLinkResolver(async (links) => {
    fetches++;
    return links.filter((l) => db.has(l.id)).map((l) => ({ type: l.type, id: l.id, missing: false, name: null, playerVisible: true, ...db.get(l.id) }) as ResolvedEntity);
  });
  attachEditorLinks(editor, { worldId: 'w', resolver });
  editor.setTool(PIN_TOOL_ID);
});

function sample(x: number, y: number, extra: Partial<PointerSample> = {}): PointerSample {
  t += 500;
  const z = editor.camera.zoom;
  return { x, y, sx: x * z, sy: y * z, pressure: 0.5, time: t, button: 0, shift: false, alt: true, ctrl: false, ...extra };
}
function click(x: number, y: number, extra: Partial<PointerSample> = {}) {
  const s = sample(x, y, extra);
  editor.pointerDown(s);
  editor.pointerUp(s);
}
const key = (k: string, shift = false) => pinTool().onKey!(editor, { key: k, shift, alt: false, ctrl: false });

describe('pin tool', () => {
  it('is an atlas tool on N', () => {
    const tool = editor.tools.get(PIN_TOOL_ID)!;
    expect(tool.hotkey).toBe('N');
    expect(tool.modes).toEqual(['atlas']);
  });

  it('click places a pin on a new "Pins" group, selects it and opens the picker', async () => {
    click(500, 600);
    await editor.idle();
    await tick();
    expect(editor.doc.pins).toHaveLength(1);
    const p = editor.doc.pins[0];
    expect(p).toMatchObject({ x: 500, y: 600 });
    expect(p.id.startsWith('n')).toBe(true);
    const groups = allLayers(editor.doc).filter((l) => l.kind === 'pins');
    expect(groups.map((g) => g.name)).toEqual(['Pins']);
    expect(p.layer).toBe(groups[0].id);
    expect(selectedPinId(editor)).toBe(p.id);
    expect(pinUi(editor).picker).toMatchObject({ pinId: p.id, mode: 'place' });
    // Unlinked until picked: flagged.
    expect(pinDisplay(editor, p).state).toBe('unlinked');
  });

  it('place + link from the picker is ONE undo step (ED8a 3); a later relink is its own', async () => {
    const { addPinGroup: addGroup, setPinLink } = await import('../atlas/pinActions');
    await addGroup(editor, { name: 'Cities' });
    await editor.idle();
    const before = editor.history.snapshot().cursor;
    click(500, 600);
    await editor.idle();
    await tick();
    const req = pinUi(editor).picker!;
    expect(req.mode).toBe('place');
    // What PinPickerHost does on pick.
    await setPinLink(editor, req.pinId, { type: 'article', id: ART }, req.step);
    await editor.idle();
    expect(editor.vectorItem('pins', req.pinId)!.link).toEqual({ type: 'article', id: ART });
    const snap = editor.history.snapshot();
    expect(snap.cursor).toBe(before + 1);
    expect(snap.labels[snap.cursor - 1]).toBe('Place and link pin');
    // A later relink (double-click / Enter) passes no step: a step of its own.
    await setPinLink(editor, req.pinId, { type: 'npc', id: NPC });
    await editor.idle();
    expect(editor.history.snapshot().cursor).toBe(before + 2);
    await editor.undo();
    expect(editor.vectorItem('pins', req.pinId)!.link).toEqual({ type: 'article', id: ART });
    // ONE undo removes the linked pin entirely.
    await editor.undo();
    expect(editor.vectorItem('pins', req.pinId)).toBeUndefined();
    expect(editor.history.snapshot().cursor).toBe(before);
    // Redo brings it back linked, in one step.
    await editor.redo();
    expect(editor.vectorItem('pins', req.pinId)!.link).toEqual({ type: 'article', id: ART });
  });

  it('a place step that is no longer the newest is not folded into', async () => {
    const { addPinGroup: addGroup, setPinLink } = await import('../atlas/pinActions');
    await addGroup(editor, { name: 'Cities' });
    click(500, 600);
    await editor.idle();
    await tick();
    const req = pinUi(editor).picker!;
    const before = editor.history.snapshot().cursor;
    await addGroup(editor, { name: 'Dungeons' }); // something else in between
    await setPinLink(editor, req.pinId, { type: 'article', id: ART }, req.step);
    await editor.idle();
    expect(editor.history.snapshot().cursor).toBe(before + 2);
  });

  it('hit tests the drawn marker (head above the tip) at the current zoom', () => {
    const p = { x: 100, y: 100 };
    editor.camera.zoom = 2;
    const head = PIN_HEAD_ABOVE_PX / 2;
    expect(pinMarkerDistance(p, 100, 100 - head, 2)).toBe(0);
    expect(pinMarkerDistance(p, 100, 100, 2)).not.toBeNull();
    expect(pinMarkerDistance(p, 130, 100, 2)).toBeNull();
    expect(pinMarkerDistance(p, 100, 60, 2)).toBeNull();
  });

  it('drag moves a pin in ONE undo step, Esc mid-drag puts it back', async () => {
    click(500, 600);
    await editor.idle();
    const id = editor.doc.pins[0].id;
    const steps = editor.history.snapshot().cursor;
    const head = 600 - PIN_HEAD_ABOVE_PX / editor.camera.zoom;
    editor.pointerDown(sample(500, head));
    editor.pointerMove(sample(560, head + 10));
    editor.pointerMove(sample(620, head + 20));
    editor.pointerUp(sample(620, head + 20));
    await editor.idle();
    expect(editor.vectorItem('pins', id)).toMatchObject({ x: 620, y: 620 });
    expect(editor.history.snapshot().cursor).toBe(steps + 1);
    // Esc
    editor.pointerDown(sample(620, 620 - PIN_HEAD_ABOVE_PX / editor.camera.zoom));
    editor.pointerMove(sample(700, 700));
    expect(editor.vectorItem('pins', id)!.x).not.toBe(620);
    expect(key('Escape')).toBe(true);
    expect(editor.vectorItem('pins', id)).toMatchObject({ x: 620, y: 620 });
    await editor.undo();
    expect(editor.vectorItem('pins', id)).toMatchObject({ x: 500, y: 600 });
  });

  it('arrows nudge, Del removes, Esc deselects', async () => {
    click(500, 600);
    await editor.idle();
    await tick();
    const id = editor.doc.pins[0].id;
    key('ArrowRight', true);
    await editor.idle();
    expect(editor.vectorItem('pins', id)!.x).toBeCloseTo(500 + 10 / editor.camera.zoom);
    key('Escape');
    expect(selectedPinId(editor)).toBeNull();
    expect(key('Delete')).toBe(false); // nothing selected
    expect(hitPin(editor, 0, 0)).toBeNull();
    click(editor.vectorItem('pins', id)!.x, 600 - PIN_HEAD_ABOVE_PX / editor.camera.zoom);
    expect(selectedPinId(editor)).toBe(id);
    expect(key('Delete')).toBe(true);
    await editor.idle();
    expect(editor.doc.pins).toHaveLength(0);
  });

  it('linking: live name, missing link flag, re-resolve on refresh', async () => {
    const { addPin, setPinLink } = await import('../atlas/pinActions');
    const a = (await addPin(editor, { x: 10, y: 10, link: { type: 'article', id: ART } }))!;
    const b = (await addPin(editor, { x: 20, y: 20 }))!;
    await setPinLink(editor, b.id, { type: 'npc', id: NPC });
    await tick();
    await tick();
    expect(pinDisplay(editor, editor.vectorItem('pins', a.id)!)).toMatchObject({ text: 'Highcastle', state: 'ok' });
    expect(pinDisplay(editor, editor.vectorItem('pins', b.id)!)).toMatchObject({ text: 'Mirela Voss', state: 'ok' });
    // Renamed + deleted elsewhere; a refresh shows the new name and flags the missing link,
    // never "…" in between (stale-while-revalidate).
    db.set(ART, { name: 'Whitecastle' });
    db.delete(NPC);
    const { refreshEditorLinks } = await import('../atlas/editorLinks');
    refreshEditorLinks(editor);
    expect(pinDisplay(editor, editor.vectorItem('pins', a.id)!).text).toBe('Highcastle');
    await tick();
    await tick();
    expect(pinDisplay(editor, editor.vectorItem('pins', a.id)!)).toMatchObject({ text: 'Whitecastle', state: 'ok' });
    expect(pinDisplay(editor, editor.vectorItem('pins', b.id)!)).toMatchObject({ text: 'Missing link', state: 'missing' });
  });

  it('batches link requests into one resolve per tick', async () => {
    const { addPin } = await import('../atlas/pinActions');
    const before = fetches;
    await addPin(editor, { x: 1, y: 1, link: { type: 'article', id: ART } });
    await addPin(editor, { x: 2, y: 2, link: { type: 'npc', id: NPC } as PinLink });
    await tick();
    expect(fetches - before).toBeLessThanOrEqual(2);
  });

  it('pin groups: one undo step, style drives the pin look, GM-only toggles', async () => {
    const steps = editor.history.snapshot().cursor;
    const gid = await addPinGroup(editor, { name: 'GM notes', colour: '#2f5d62', glyph: 'note', gmOnly: true });
    expect(editor.history.snapshot().cursor).toBe(steps + 1);
    const g = allLayers(editor.doc).find((l) => l.id === gid)!;
    expect(g).toMatchObject({ kind: 'pins', name: 'GM notes', gmOnly: true });
    expect(pinGroupStyle(g)).toEqual({ colour: '#2f5d62', glyph: 'note' });
    expect(editor.activeLayerId).toBe(gid);
    click(300, 300);
    await editor.idle();
    const p = editor.doc.pins[0];
    expect(p.layer).toBe(gid);
    expect(pinGlyph(p, g)).toBe('note');
    await updatePinGroup(editor, gid, { colour: '#aa0000', gmOnly: false });
    const g2 = allLayers(editor.doc).find((l) => l.id === gid)!;
    expect(g2.gmOnly).toBe(false);
    expect(pinGroupStyle(g2).colour).toBe('#aa0000');
    // Deleting the group takes its pins (one step), undo brings both back.
    await editor.deleteLayer(gid);
    expect(editor.doc.pins).toHaveLength(0);
    await editor.undo();
    expect(editor.doc.pins).toHaveLength(1);
  });

  it('territories take their faction\'s colour; clearing restores their own', async () => {
    const { addTerritory, TERRITORY_DEFAULTS } = await import('../vector/regionActions');
    const r = (await addTerritory(editor, [100, 100, 400, 100, 400, 400], TERRITORY_DEFAULTS))!;
    expect(editorTerritoryColour(editor, r)).toBe(TERRITORY_DEFAULTS.colour);
    const linked = (await linkTerritoryFaction(editor, r.id, FAC, true))!;
    expect(linked).toMatchObject({ factionId: FAC, gmOnly: true });
    // While a faction is unresolved, the hashed fallback (no flash of the territory's own colour).
    expect(editorTerritoryColour({}, linked)).toBe(factionFallbackColour(FAC));
    await tick();
    await tick();
    expect(editorTerritoryColour(editor, linked)).toBe('#3f7a3a');
    const cleared = (await linkTerritoryFaction(editor, r.id, null, false))!;
    expect(cleared.factionId).toBeUndefined();
    expect(cleared.gmOnly).toBeUndefined();
    expect(editorTerritoryColour(editor, cleared)).toBe(TERRITORY_DEFAULTS.colour);
  });
});
