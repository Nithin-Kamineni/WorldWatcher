/** Plan 12 S13: the battle-style generators' WRITER - a `BattleLayout` (battle/types.ts, in 5 ft
 * squares) onto the open BATTLEMAP as ONE undo step "Generate <kind>".
 *
 * - Floors: the document's floors are made to match the layout's (`doc.floors`): a floor id that
 *   already exists is reused (renamed only if its name is still a default or the one the last run
 *   gave it), missing ones are added; user floors are never deleted. Every layer's `floor` is
 *   written explicitly in the same step (like battle/floors.ts), so the new order is safe.
 * - Each floor gets its OWN generated layers, found by `params.worldgenBattle = <key>` +
 *   `layer.floor`: Floor (paths: the ground + areas as shapes, then paths), Props (stamps,
 *   Y-sorted), Walls (walls + doors), Lights, Labels, GM notes (labels, GM-only).
 * - Ids are `bg<part><seed36>.<floor>.<ref>`; a re-run removes EVERY `bg…` item (any floor) and
 *   puts the new ones, so hand-made items stay.
 * - The last run `{kind, settings}` is kept in the first floor's Floor layer
 *   (`params.worldgenBattleRun`): `battlemap.info` reports it, and a re-run of the same kind with
 *   omitted args keeps those settings. */
import type { Editor } from '../Editor';
import type { Path } from '../commands/commands';
import { editWallsAndDoors, squarePx } from '../battle/wallActions';
import { LIGHT_PRESETS, docFloors, layerFloor, type DoorItem, type FloorSpec, type LightFlicker, type LightItem, type WallItem } from '../document/battle';
import { allLayers, makeLayer } from '../document/createDocument';
import type { LabelItem } from '../document/labels';
import { DEFAULT_SHADOW, type PlacedObject } from '../document/objects';
import { KIND_GROUP, type Layer, type LayerGroup, type LayerKind } from '../document/types';
import type { PathItem, ShapeItem, VectorCollection, VectorItem } from '../document/vector';
import { propAssetId } from '../assets/generatedPropIds';
import { PROP_DEFS, PROP_SIZE } from '../props';
import { buildBattleLayout } from './battle/index';
import type { AnyBattleSettings, BattleGenKind, BattleLayout, BattleLightKind, BattleNoteKind, BattleSettingsMap } from './battle/types';

export const BATTLE_GEN_LABELS: Record<BattleGenKind, string> = { dungeon: 'Generate dungeon', cave: 'Generate cave', wilderness: 'Generate wilderness', building: 'Generate building', ship: 'Generate ship' };
export const BATTLE_REMOVE_LABEL = 'Remove generated battle map';

export type BattleLayerKey = 'ground' | 'props' | 'walls' | 'lights' | 'labels' | 'notes';
export const BATTLE_LAYERS: Record<BattleLayerKey, { kind: LayerKind; name: string; gmOnly?: boolean }> = {
  ground: { kind: 'paths', name: 'Floor' },
  props: { kind: 'stamps', name: 'Props' },
  walls: { kind: 'walls', name: 'Walls' },
  lights: { kind: 'lights', name: 'Lights' },
  labels: { kind: 'labels', name: 'Labels' },
  notes: { kind: 'labels', name: 'GM notes', gmOnly: true },
};
const LAYER_KEYS = Object.keys(BATTLE_LAYERS) as BattleLayerKey[];

/** A generated battle-map item: `bg<part><seed36>.<rest>`. */
export const isBattleGenId = (id: string): boolean => /^bg[a-zA-Z][0-9a-z]+\./.test(id);

const VECTOR_COLLS = ['shapes', 'paths', 'walls', 'doors', 'lights', 'labels'] as const satisfies readonly VectorCollection[];

export interface BattleRunRecord {
  kind: BattleGenKind;
  settings: AnyBattleSettings;
  /** Floor names this run gave (a later run may rename those, never a user's own name). */
  floorNames?: Record<string, string>;
}

export interface BattleCounts {
  floors: number;
  shapes: number;
  paths: number;
  walls: number;
  doors: number;
  secretDoors: number;
  lights: number;
  labels: number;
  notes: number;
  props: number;
}

export interface BattleOutcome {
  applied: boolean;
  message: string;
  counts: BattleCounts;
}

const ZERO: BattleCounts = { floors: 0, shapes: 0, paths: 0, walls: 0, doors: 0, secretDoors: 0, lights: 0, labels: 0, notes: 0, props: 0 };

// ------------------------------------------------------------------------------ lookups

/** The generated layer `key` on `floorId`, if any. */
export function battleLayer(editor: Editor, key: BattleLayerKey, floorId: string): Layer | undefined {
  return allLayers(editor.doc).find((l) => l.kind === BATTLE_LAYERS[key].kind && l.params.worldgenBattle === key && layerFloor(editor.doc, l) === floorId);
}

/** The last run (kind + settings), read off the first floor's generated Floor layer. */
export function battleRunOf(editor: Editor): BattleRunRecord | null {
  for (const l of allLayers(editor.doc)) {
    if (l.params.worldgenBattle !== 'ground') continue;
    const r = l.params.worldgenBattleRun as BattleRunRecord | undefined;
    if (r && typeof r === 'object' && typeof r.kind === 'string' && r.settings && typeof r.settings === 'object') return r;
  }
  return null;
}

/** Generated item counts per floor (read-only, `battlemap.info`). */
export function battleCountsByFloor(editor: Editor): Array<{ id: string; name: string; counts: BattleCounts }> {
  const doc = editor.doc;
  const floorOfLayer = new Map<string, string>();
  for (const l of allLayers(doc)) floorOfLayer.set(l.id, layerFloor(doc, l));
  const out = docFloors(doc).map((f) => ({ id: f.id, name: f.name, counts: { ...ZERO, floors: 1 } }));
  const by = new Map(out.map((o) => [o.id, o.counts]));
  const bump = (layer: string, k: keyof BattleCounts) => {
    const c = by.get(floorOfLayer.get(layer) ?? '');
    if (c) c[k]++;
  };
  for (const s of doc.shapes) if (isBattleGenId(s.id)) bump(s.layer, 'shapes');
  for (const p of doc.paths) if (isBattleGenId(p.id)) bump(p.layer, 'paths');
  for (const w of doc.walls) if (isBattleGenId(w.id)) bump(w.layer, 'walls');
  for (const d of doc.doors) if (isBattleGenId(d.id)) {
    bump(d.layer, 'doors');
    if (d.secret) bump(d.layer, 'secretDoors');
  }
  for (const q of doc.lights) if (isBattleGenId(q.id)) bump(q.layer, 'lights');
  for (const l of doc.labels) if (isBattleGenId(l.id)) {
    const layer = allLayers(doc).find((x) => x.id === l.layer);
    bump(l.layer, layer?.params.worldgenBattle === 'notes' ? 'notes' : 'labels');
  }
  for (const [layerId, objs] of Object.entries(doc.objects)) for (const o of objs) if (isBattleGenId(o.id)) bump(layerId, 'props');
  return out;
}

// ------------------------------------------------------------------------------ conversion

const LIGHTS: Record<BattleLightKind, { preset?: string; bright?: number; dim?: number; colour?: string; flicker?: LightFlicker }> = {
  torch: { preset: 'Torch', flicker: 'torch' },
  brazier: { preset: 'Torch', flicker: 'torch' },
  lantern: { preset: 'Lantern' },
  candle: { preset: 'Candle' },
  hearth: { bright: 10, dim: 30, colour: '#ff9a4a', flicker: 'torch' },
  campfire: { bright: 20, dim: 40, colour: '#ff8a3a', flicker: 'torch' },
  fungus: { bright: 5, dim: 15, colour: '#7fe0c8', flicker: 'pulse' },
  magic: { preset: 'Magic glow' },
};

const NOTE_PREFIX: Record<BattleNoteKind, string> = {
  trap: '⚠ Trap: ',
  secret: 'S ',
  treasure: '◆ ',
  hazard: '⚠ ',
  stairs: '⇅ ',
  entrance: '→ ',
  feature: '• ',
};

const PROP_BY_ID = new Map(PROP_DEFS.map((d) => [d.id, d]));
const r1 = (v: number) => Math.round(v * 10) / 10;

interface Items {
  shapes: ShapeItem[];
  paths: PathItem[];
  walls: WallItem[];
  doors: DoorItem[];
  lights: LightItem[];
  labels: LabelItem[];
  objects: Map<string, PlacedObject[]>;
  counts: BattleCounts;
}

/** The layout's items in image px on the given layers (pure apart from reading the editor's grid). */
function layoutItems(layout: BattleLayout, sq: number, ox: number, oy: number, layerOf: (floorId: string, key: BattleLayerKey) => string): Items {
  const seed36 = ((layout.settings.seed >>> 0) & 0x7fffffff).toString(36);
  const used = new Set<string>();
  const id = (part: string, floorId: string, ref: string) => {
    const base = `bg${part}${seed36}.${floorId}.${ref.replace(/[^0-9A-Za-z_-]/g, '-')}`;
    let out = base;
    for (let n = 2; used.has(out); n++) out = `${base}~${n}`;
    used.add(out);
    return out;
  };
  const X = (v: number) => r1((v + ox) * sq);
  const Y = (v: number) => r1((v + oy) * sq);
  const D = (v: number) => r1(v * sq);
  const pts = (flat: readonly number[]) => flat.map((v, i) => (i % 2 ? Y(v) : X(v)));

  const out: Items = { shapes: [], paths: [], walls: [], doors: [], lights: [], labels: [], objects: new Map(), counts: { ...ZERO } };
  const roomSize = r1(sq * 0.32);
  const smallSize = r1(sq * 0.24);
  const outline = { colour: '#f3ead2', width: Math.max(1, Math.round(sq * 0.03)), opacity: 0.85 };

  for (const floor of layout.floors) {
    const fid = floor.id;
    const ground = layerOf(fid, 'ground');
    if (layout.ground)
      out.shapes.push({ id: id('g', fid, 'ground'), layer: ground, kind: 'rect', points: [], box: { cx: X(layout.mapW / 2), cy: Y(layout.mapH / 2), rx: D(layout.mapW / 2), ry: D(layout.mapH / 2) }, fill: { material: layout.ground.material, colour: layout.ground.colour, opacity: 1 }, border: null, z: 0 });
    floor.areas.forEach((a, i) => {
      const z = 1 + (a.z ?? 0) * 100000 + i;
      const fill = { material: a.material, colour: a.colour, opacity: a.opacity ?? 1 };
      const border = a.border ? { style: a.border.style, colour: a.border.colour, width: Math.max(0.5, D(a.border.widthSq)) } : null;
      if (a.shape === 'polygon') {
        if (!a.points || a.points.length < 6) return;
        out.shapes.push({ id: id('s', fid, a.ref), layer: ground, kind: 'polygon', points: pts(a.points), fill, border, z });
      } else {
        const w = a.w ?? 0;
        const h = a.h ?? 0;
        if (!(w > 0 && h > 0)) return;
        out.shapes.push({ id: id('s', fid, a.ref), layer: ground, kind: a.shape, points: [], box: { cx: X((a.x ?? 0) + w / 2), cy: Y((a.y ?? 0) + h / 2), rx: D(w / 2), ry: D(h / 2) }, fill, border, z });
      }
    });
    floor.paths.forEach((p, i) => {
      if (p.points.length < 4) return;
      out.paths.push({
        id: id('p', fid, `p${i}`),
        layer: ground,
        points: pts(p.points),
        style: p.style,
        colour: p.colour,
        width: Math.max(0.5, D(p.widthSq)),
        z: i,
        ...(p.closed ? { closed: true } : {}),
        ...(p.sharp ? { sharp: true } : {}),
        ...(p.overObjects ? { overObjects: true } : {}),
      });
    });
    const wl = layerOf(fid, 'walls');
    floor.walls.forEach((w, i) => {
      if (w.length < 4) return;
      out.walls.push({ id: id('w', fid, `w${i}`), layer: wl, points: pts(w.length % 2 ? w.slice(0, -1) : w) });
    });
    floor.doors.forEach((d, i) => {
      out.doors.push({ id: id('d', fid, `d${i}`), layer: wl, points: pts(d.points), ...(d.secret ? { secret: true } : {}), ...(d.open ? { open: true } : {}) });
      if (d.secret) out.counts.secretDoors++;
    });
    const ll = layerOf(fid, 'lights');
    floor.lights.forEach((l, i) => {
      const spec = LIGHTS[l.kind] ?? LIGHTS.torch;
      const preset = spec.preset ? LIGHT_PRESETS.find((p) => p.name === spec.preset) : undefined;
      const flicker = spec.flicker ?? preset?.flicker;
      out.lights.push({
        id: id('q', fid, `q${i}`),
        layer: ll,
        x: X(l.x),
        y: Y(l.y),
        bright: spec.bright ?? preset?.bright ?? 20,
        dim: spec.dim ?? preset?.dim ?? 40,
        colour: spec.colour ?? preset?.colour ?? '#ffb35c',
        ...(flicker && flicker !== 'none' ? { flicker } : {}),
      });
    });
    const lab = layerOf(fid, 'labels');
    floor.labels.forEach((l, i) => {
      if (!l.text.trim()) return;
      out.labels.push({ id: id('L', fid, `L${i}`), layer: lab, text: l.text, x: X(l.x), y: Y(l.y), font: 'IM FELL DW Pica', size: l.size === 'small' ? smallSize : roomSize, colour: '#2b2116', outline });
      out.counts.labels++;
    });
    const notes = layerOf(fid, 'notes');
    floor.notes.forEach((n, i) => {
      const text = `${NOTE_PREFIX[n.kind] ?? ''}${n.text}`.trim();
      if (!text) return;
      out.labels.push({ id: id('n', fid, `n${i}`), layer: notes, text, x: X(n.x), y: Y(n.y), font: 'IM FELL DW Pica', size: smallSize, colour: '#8a1c1c', outline });
      out.counts.notes++;
    });
    const props = layerOf(fid, 'props');
    const objs: PlacedObject[] = out.objects.get(props) ?? [];
    floor.props.forEach((p, i) => {
      const def = PROP_BY_ID.get(p.prop);
      if (!def || !(p.sizeSq > 0)) return;
      const o: PlacedObject = { id: id('o', fid, `o${i}`), asset: propAssetId(def.id, p.seed), x: X(p.x), y: Y(p.y) };
      const scale = Math.round(((p.sizeSq * sq) / PROP_SIZE) * 10000) / 10000;
      if (scale !== 1) o.scale = scale;
      if (p.rot) o.rot = Math.round(((p.rot * Math.PI) / 180) * 10000) / 10000;
      if (def.shadow === false) o.shadow = null;
      objs.push(o);
    });
    out.objects.set(props, objs);
  }
  out.counts.floors = layout.floors.length;
  out.counts.shapes = out.shapes.length;
  out.counts.paths = out.paths.length;
  out.counts.walls = out.walls.length;
  out.counts.doors = out.doors.length;
  out.counts.lights = out.lights.length;
  out.counts.props = [...out.objects.values()].reduce((s, a) => s + a.length, 0);
  return out;
}

// ------------------------------------------------------------------------------ floors + layers

const DEFAULT_NAME = /^(ground floor|floor \d+)$/i;

/** Floors + every layer's floor written out + the generated layers each floor is missing + the
 * run record - as one patch. Returns the layer id lookup. */
async function prepareFloorsAndLayers(editor: Editor, layout: BattleLayout, label: string, run: BattleRunRecord): Promise<(floorId: string, key: BattleLayerKey) => string> {
  const doc = editor.doc;
  const before = docFloors(doc);
  const prevRun = battleRunOf(editor);
  const generatedName = (f: FloorSpec) => DEFAULT_NAME.test(f.name) || prevRun?.floorNames?.[f.id] === f.name;
  const wanted = new Set(layout.floors.map((f) => f.id));
  const floors: FloorSpec[] = layout.floors.map((lf) => {
    const have = before.find((f) => f.id === lf.id);
    return have && !generatedName(have) ? have : { id: lf.id, name: (lf.name || lf.id).slice(0, 80) };
  });
  for (const f of before) if (!wanted.has(f.id)) floors.push(f);
  const floorsChanged = floors.length !== before.length || floors.some((f, i) => f.id !== before[i].id || f.name !== before[i].name) || !doc.floors?.length;

  const firstFloor = layout.floors[0]?.id ?? floors[0].id;
  const groups: LayerGroup[] = doc.groups.map((g) => ({ ...g, layers: g.layers.map((l) => {
    const f = layerFloor(doc, l);
    let next = l.floor === f ? l : { ...l, floor: f };
    if (l.params.worldgenBattle === 'ground') {
      const isRunHolder = l.kind === 'paths' && f === firstFloor;
      const { worldgenBattleRun: _old, ...rest } = l.params;
      void _old;
      next = { ...next, params: isRunHolder ? { ...rest, worldgenBattleRun: run } : rest };
    }
    return next;
  }) }));
  const has = (floorId: string, key: BattleLayerKey) => groups.some((g) => g.layers.some((l) => l.kind === BATTLE_LAYERS[key].kind && l.params.worldgenBattle === key && l.floor === floorId));
  for (const lf of layout.floors) {
    for (const key of LAYER_KEYS) {
      if (has(lf.id, key)) continue;
      const spec = BATTLE_LAYERS[key];
      const params: Record<string, unknown> = { worldgenBattle: key };
      if (key === 'props') Object.assign(params, { ySort: true, shadow: { ...DEFAULT_SHADOW } });
      if (key === 'ground' && lf.id === firstFloor) params.worldgenBattleRun = run;
      const layer: Layer = { ...makeLayer(spec.kind, spec.name, params), floor: lf.id, ...(spec.gmOnly ? { gmOnly: true } : {}) };
      const g = groups.find((x) => x.id === KIND_GROUP[spec.kind]);
      if (!g) throw new Error(`No layer group for ${spec.kind}.`);
      g.layers = [...g.layers, layer];
    }
  }
  const changes: Array<{ path: Path; value: unknown }> = [];
  if (floorsChanged) changes.push({ path: ['floors'], value: floors });
  groups.forEach((g, gi) => {
    const prev = doc.groups[gi];
    if (prev.layers.length !== g.layers.length || g.layers.some((l, i) => l !== prev.layers[i])) changes.push({ path: ['groups', gi, 'layers'], value: g.layers });
  });
  if (changes.length) await editor.patch(label, changes);

  const ids = new Map<string, string>();
  for (const l of allLayers(editor.doc)) {
    const key = l.params.worldgenBattle as BattleLayerKey | undefined;
    if (key && BATTLE_LAYERS[key]?.kind === l.kind) {
      const k = `${layerFloor(editor.doc, l)}|${key}`;
      if (!ids.has(k)) ids.set(k, l.id);
    }
  }
  return (floorId, key) => {
    const lid = ids.get(`${floorId}|${key}`);
    if (!lid) throw new Error(`No generated ${key} layer on floor ${floorId}.`);
    return lid;
  };
}

// ------------------------------------------------------------------------------ write

async function inOneStep(editor: Editor, label: string, work: () => Promise<void>): Promise<void> {
  const own = !editor.history.grouping;
  if (own) editor.history.beginGroup({ label });
  const done = (async () => {
    try {
      await work();
    } finally {
      if (own) await editor.history.endGroup();
    }
  })();
  if (own) editor.track(done);
  await done;
}

function swap<T extends VectorItem>(editor: Editor, coll: VectorCollection, items: T[]): { put: T[]; remove: string[] } {
  const keep = new Set(items.map((it) => it.id));
  const remove = (editor.doc[coll] as readonly VectorItem[]).filter((it) => isBattleGenId(it.id) && !keep.has(it.id)).map((it) => it.id);
  return { put: items, remove };
}

/** Put a laid-out battle map on the open battlemap - ONE undo step. Exported for tests (and for
 * callers that already have a layout); `generateBattleMap` builds the layout and calls it. */
export async function writeBattleLayout(editor: Editor, layout: BattleLayout): Promise<BattleOutcome> {
  if (editor.doc.mode !== 'battlemap') {
    const message = 'Battle-map generators work on battle maps - open or make one first.';
    editor.notify(message, 'warning');
    return { applied: false, message, counts: { ...ZERO } };
  }
  const label = BATTLE_GEN_LABELS[layout.kind] ?? 'Generate battle map';
  const sq = squarePx(editor);
  const [cw, ch] = canvasSquares(editor);
  const ox = Math.floor((cw - layout.mapW) / 2);
  const oy = Math.floor((ch - layout.mapH) / 2);
  const run: BattleRunRecord = { kind: layout.kind, settings: layout.settings, floorNames: Object.fromEntries(layout.floors.map((f) => [f.id, (f.name || f.id).slice(0, 80)])) };
  let counts: BattleCounts = { ...ZERO };

  await inOneStep(editor, label, async () => {
    const layerOf = await prepareFloorsAndLayers(editor, layout, label, run);
    const items = layoutItems(layout, sq, ox, oy, layerOf);
    counts = items.counts;
    const vec = async (coll: VectorCollection, list: VectorItem[]) => {
      const d = swap(editor, coll, list);
      if ((d.put.length || d.remove.length) && !(await editor.editVector(coll, label, d))) throw new Error(`Could not write the ${coll}.`);
    };
    await vec('shapes', items.shapes);
    await vec('paths', items.paths);
    const w = swap(editor, 'walls', items.walls);
    const d = swap(editor, 'doors', items.doors);
    if ((w.put.length || w.remove.length || d.put.length || d.remove.length) && !(await editWallsAndDoors(editor, label, w, d))) throw new Error('Could not write the walls.');
    await vec('lights', items.lights);
    await vec('labels', items.labels);
    // objects: every stamps layer's old generated props out, the new ones in
    const parts = new Map<string, { put: PlacedObject[]; remove: string[] }>();
    for (const [layerId, objs] of Object.entries(editor.doc.objects)) {
      const remove = objs.filter((o) => isBattleGenId(o.id)).map((o) => o.id);
      if (remove.length) parts.set(layerId, { put: [], remove });
    }
    for (const [layerId, put] of items.objects) {
      if (!put.length) continue;
      const p = parts.get(layerId) ?? { put: [], remove: [] };
      const keep = new Set(put.map((o) => o.id));
      p.remove = p.remove.filter((r) => !keep.has(r));
      p.put = put;
      parts.set(layerId, p);
    }
    const list = [...parts].map(([layerId, delta]) => ({ layerId, delta })).filter((p) => p.delta.put.length || p.delta.remove.length);
    if (list.length && !(await editor.editObjectsAcross(label, list))) throw new Error('Could not place the props.');
  });

  if (layout.floors[0]) editor.setActiveFloor(layout.floors[0].id);
  const message = layout.summary || `${label.replace('Generate ', '')}: ${counts.walls} walls, ${counts.doors} doors`;
  editor.notify(message, 'success');
  return { applied: true, message, counts };
}

/** The canvas in whole squares. */
export function canvasSquares(editor: Editor): [number, number] {
  const sq = squarePx(editor);
  return [Math.max(1, Math.floor(editor.doc.canvas.width / sq)), Math.max(1, Math.floor(editor.doc.canvas.height / sq))];
}

/** The settings a run will use: the last run's when it was the same kind (omitted args keep them),
 * then the call's; dungeon / cave / wilderness default their size to the canvas. */
export function battleSettingsFor<K extends BattleGenKind>(editor: Editor, kind: K, partial: Partial<BattleSettingsMap[K]>): Partial<BattleSettingsMap[K]> {
  const last = battleRunOf(editor);
  const base = (last && last.kind === kind ? last.settings : {}) as Partial<BattleSettingsMap[K]>;
  const merged: Record<string, unknown> = { ...base };
  for (const [k, v] of Object.entries(partial)) if (v !== undefined) merged[k] = v;
  if (kind === 'dungeon' || kind === 'cave' || kind === 'wilderness') {
    const [cw, ch] = canvasSquares(editor);
    if (merged.widthSq === undefined) merged.widthSq = cw;
    if (merged.heightSq === undefined) merged.heightSq = ch;
  }
  return merged as Partial<BattleSettingsMap[K]>;
}

/** Generate a dungeon / cave / wilderness / building / ship onto the open battlemap (ONE step). */
export async function generateBattleMap<K extends BattleGenKind>(editor: Editor, kind: K, partial: Partial<BattleSettingsMap[K]> = {}): Promise<BattleOutcome> {
  if (editor.doc.mode !== 'battlemap') {
    const message = 'Battle-map generators work on battle maps - open or make one first.';
    editor.notify(message, 'warning');
    return { applied: false, message, counts: { ...ZERO } };
  }
  const layout = buildBattleLayout(kind, battleSettingsFor(editor, kind, partial));
  return writeBattleLayout(editor, layout);
}

/** Remove every generated battle-map item (any floor) and the run record - ONE undo step. Layers,
 * floors and hand-made items stay. Resolves false when there was nothing to remove. */
export async function removeBattleMap(editor: Editor): Promise<boolean> {
  const doc = editor.doc;
  const anyVec = VECTOR_COLLS.some((c) => (doc[c] as readonly VectorItem[]).some((it) => isBattleGenId(it.id)));
  const anyObj = Object.values(doc.objects).some((objs) => objs.some((o) => isBattleGenId(o.id)));
  if (!anyVec && !anyObj && !battleRunOf(editor)) return false;
  await inOneStep(editor, BATTLE_REMOVE_LABEL, async () => {
    for (const coll of ['shapes', 'paths', 'lights', 'labels'] as const) {
      const remove = (editor.doc[coll] as readonly VectorItem[]).filter((it) => isBattleGenId(it.id)).map((it) => it.id);
      if (remove.length && !(await editor.editVector(coll, BATTLE_REMOVE_LABEL, { put: [], remove }))) throw new Error(`Could not remove the ${coll}.`);
    }
    const w = { put: [] as WallItem[], remove: editor.doc.walls.filter((it) => isBattleGenId(it.id)).map((it) => it.id) };
    const d = { put: [] as DoorItem[], remove: editor.doc.doors.filter((it) => isBattleGenId(it.id)).map((it) => it.id) };
    if ((w.remove.length || d.remove.length) && !(await editWallsAndDoors(editor, BATTLE_REMOVE_LABEL, w, d))) throw new Error('Could not remove the walls.');
    const parts = Object.entries(editor.doc.objects)
      .map(([layerId, objs]) => ({ layerId, delta: { put: [], remove: objs.filter((o) => isBattleGenId(o.id)).map((o) => o.id) } }))
      .filter((p) => p.delta.remove.length);
    if (parts.length && !(await editor.editObjectsAcross(BATTLE_REMOVE_LABEL, parts))) throw new Error('Could not remove the props.');
    const changes: Array<{ path: Path; value: unknown }> = [];
    editor.doc.groups.forEach((g, gi) => g.layers.forEach((l, li) => {
      if (l.params.worldgenBattleRun === undefined) return;
      const { worldgenBattleRun: _old, ...rest } = l.params;
      void _old;
      changes.push({ path: ['groups', gi, 'layers', li, 'params'], value: rest });
    }));
    if (changes.length) await editor.patch(BATTLE_REMOVE_LABEL, changes);
  });
  return true;
}
