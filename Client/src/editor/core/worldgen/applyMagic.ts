/** Plan 12 S8: the Magic stage on a map - reads the map (the world's faults when it has a world,
 * ridge lines guessed from the heights when it does not), runs `buildMagic`, and writes everything as
 * ONE undo step "Weave magic":
 *
 *   Ley lines          paths   GM-only     glowing lines, wider with power
 *   Ley nexuses        pins    GM-only     tower / temple / mithril / stones / maelstrom
 *   Magic zones        regions GM-only, hidden, domain (overlap and blend): wild / dead / planar
 *   Floating islands   paths   visible     each island a shape (grass on a cliff rim) + its shadow
 *   Floating island names labels visible
 *
 * Generated ids are `mg<part><seed36>.<ref>`, so a re-run replaces only what it made; hand-made items
 * on those layers stay. Facts live in `doc.magic` (magic/record.ts), never on the items. Pure apart
 * from the Editor it is handed; runs on the main thread (a few hundred ms on a 512-wide grid). */
import type { Editor } from '../Editor';
import { allLayers } from '../document/createDocument';
import { presetStyle, type LabelItem } from '../document/labels';
import type { PinGlyph, PinItem, PinTier } from '../document/pins';
import type { Layer, LayerKind } from '../document/types';
import type { PathItem, RegionItem, ShapeItem, VectorCollection, VectorDelta, VectorItem } from '../document/vector';
import { findLabelPreset } from '../theme/labelPresets';
import { climateFieldsFor } from './climateFieldsCache';
import { peopleInputFor, peopleRecordOf, splitAtSeam } from './applyPeople';
import { normalizeWorldgen } from './record';
import { buildMagic } from './magic/build';
import { magicInputFrom } from './magic/input';
import { MAGIC_VERSION, magicRecordSummary, NEXUS_LABELS, normalizeMagicRecord, PLANE_LABELS, ZONE_LABELS, type MagicRecord } from './magic/record';
import type { Legend, LegendSwatch } from '../view/climateOverlay';
import { MAGIC_DEFAULTS, normalizeMagicSettings } from './magic/settings';
import type { MagicInput, MagicResult, MagicSettings, NexusKind, Plane, ZoneKind } from './magic/types';

export type MagicLayerKey = 'leyLines' | 'nexuses' | 'zones' | 'islands' | 'islandNames';

interface LayerSpec {
  kind: LayerKind;
  name: string;
  params: Record<string, unknown>;
  gmOnly?: boolean;
  hidden?: boolean;
}

export const MAGIC_LAYERS: Record<MagicLayerKey, LayerSpec> = {
  zones: { kind: 'regions', name: 'Magic zones', params: { domain: true }, gmOnly: true, hidden: true },
  leyLines: { kind: 'paths', name: 'Ley lines', params: {}, gmOnly: true },
  islands: { kind: 'paths', name: 'Floating islands', params: {} },
  nexuses: { kind: 'pins', name: 'Ley nexuses', params: { colour: '#3b6fb6', glyph: 'star' }, gmOnly: true },
  islandNames: { kind: 'labels', name: 'Floating island names', params: {} },
};

export const MAGIC_PREFIX = { nexus: 'mgn', line: 'mgl', zone: 'mgz', island: 'mgi', shadow: 'mgs', label: 'mgL' } as const;

export const MAGIC_LABEL = 'Weave magic';
export const MAGIC_REMOVE_LABEL = 'Remove magic';

const isMagicId = (id: string): boolean => /^mg[nlzisL][0-9a-z]+\./.test(id);

/** The generated layer with this key (by `params.worldgenMagic`), or undefined. */
export function magicLayer(editor: Editor, key: MagicLayerKey): Layer | undefined {
  const spec = MAGIC_LAYERS[key];
  return allLayers(editor.doc).find((l) => l.kind === spec.kind && l.params.worldgenMagic === key);
}

/** The ids of every Magic layer present (the Magic view shows them, whatever their eye says). */
export function magicLayerIds(doc: Editor['doc']): string[] {
  return allLayers(doc)
    .filter((l) => typeof l.params.worldgenMagic === 'string')
    .map((l) => l.id);
}

export function magicRecordOf(editor: Editor): MagicRecord | null {
  return normalizeMagicRecord(editor.doc.magic);
}

/** Colours: wild magic violet, dead magic slate, each plane its own. */
export const ZONE_COLOURS: Record<ZoneKind, string> = { wild: '#c24fd8', dead: '#3d3f4a', planar: '#d9d2ff' };
export const PLANE_COLOURS: Record<Plane, string> = { feywild: '#4fbf6a', shadowfell: '#4a3f6b', fire: '#e2572b', water: '#2f7fd0', air: '#9fd3ea', earth: '#8a6a3a', astral: '#b9a8ff' };
export const LEY_COLOUR = '#5fc8ff';
const NEXUS_GLYPH: Record<NexusKind, PinGlyph> = { tower: 'tower', temple: 'temple', mithril: 'treasure', circle: 'star', maelstrom: 'star' };
const NEXUS_TIER: Record<number, PinTier> = { 3: 2, 2: 3, 1: 4 };

/** The stage's input for this map (never writes). */
export async function magicInputFor(editor: Editor): Promise<MagicInput> {
  const people = await peopleInputFor(editor);
  const rec = normalizeWorldgen(editor.doc.worldgen);
  const fields = rec?.climate ? await climateFieldsFor(editor) : null;
  const faults = fields?.fault && fields.faultKind ? { w: fields.w, h: fields.h, fault: fields.fault, faultKind: fields.faultKind } : null;
  // old battlefields: the people stage's war ruins
  const pr = peopleRecordOf(editor);
  const pinsById = new Map(editor.doc.pins.map((p) => [p.id, p]));
  const battlefields = (pr?.ruins ?? [])
    .filter((u) => u.reason === 'war')
    .flatMap((u) => {
      const p = pinsById.get(u.pinId);
      return p ? [{ x: p.x, y: p.y, name: u.name }] : [];
    });
  return magicInputFrom(people, { faults, battlefields });
}

export interface MagicOutcome {
  applied: boolean;
  message: string;
  counts: { leyLines: number; nexuses: number; zones: number; islands: number };
  ms: number;
}

const zero = () => ({ leyLines: 0, nexuses: 0, zones: 0, islands: 0 });

function asOneStep<T>(editor: Editor, label: string, body: () => Promise<T>): Promise<T> {
  const own = !editor.history.grouping;
  if (own) editor.history.beginGroup({ label });
  const done = (async () => {
    try {
      return await body();
    } finally {
      if (own) await editor.history.endGroup();
    }
  })();
  if (own) editor.track(done);
  return done;
}

export interface WeaveOptions {
  settings?: Partial<MagicSettings>;
  label?: string;
  /** Test seam: run on this input instead of reading the map. */
  input?: MagicInput;
}

/** Run the Magic stage and write it (one undo step). Settings default to the map's last run, then
 * MAGIC_DEFAULTS, with the world's seed. */
export async function weaveMagic(editor: Editor, opts: WeaveOptions = {}): Promise<MagicOutcome> {
  const t0 = performance.now();
  const fail = (message: string): MagicOutcome => {
    editor.notify(message, 'warning');
    return { applied: false, message, counts: zero(), ms: performance.now() - t0 };
  };
  if (editor.doc.mode !== 'atlas') return fail('Magic is an atlas map feature.');
  const prev = magicRecordOf(editor);
  const worldSeed = normalizeWorldgen(editor.doc.worldgen)?.settings.seed;
  const given = Object.fromEntries(Object.entries(opts.settings ?? {}).filter(([, v]) => v !== undefined)) as Partial<MagicSettings>;
  const settings = normalizeMagicSettings({ ...MAGIC_DEFAULTS, ...(prev?.settings ?? {}), ...(worldSeed !== undefined && !prev ? { seed: worldSeed } : {}), ...given });
  const keys = Object.keys(MAGIC_LAYERS) as MagicLayerKey[];
  const locked = keys.map((k) => magicLayer(editor, k)).filter((l): l is Layer => !!l && l.locked);
  if (locked.length) return fail(`${locked.map((l) => `"${l.name}"`).join(', ')} ${locked.length === 1 ? 'is' : 'are'} locked - unlock ${locked.length === 1 ? 'it' : 'them'} to weave magic again.`);
  const input = opts.input ?? (await magicInputFor(editor));
  let any = false;
  for (let i = 0; i < input.land.length && !any; i++) any = input.land[i] === 1;
  if (!any) return fail('This map has no land yet - make some land first.');
  const result = buildMagic(input, settings);
  const label = opts.label ?? MAGIC_LABEL;
  const counts = await writeMagic(editor, result, label);
  const message = counts.leyLines + counts.nexuses + counts.zones + counts.islands ? `Wove ${magicRecordSummary(magicRecordOf(editor)!)}` : 'Nothing magical to place with these settings';
  return { applied: true, message, counts, ms: performance.now() - t0 };
}

/** Remove every generated magic item and the record (one undo step). Layers stay (empty). */
export async function removeMagic(editor: Editor): Promise<boolean> {
  if (!editor.doc.magic && !(['pins', 'paths', 'regions', 'shapes', 'labels'] as const).some((c) => (editor.doc[c] as readonly VectorItem[]).some((it) => isMagicId(it.id)))) return false;
  await asOneStep(editor, MAGIC_REMOVE_LABEL, async () => {
    for (const coll of ['pins', 'paths', 'regions', 'shapes', 'labels'] as const) {
      const remove = (editor.doc[coll] as readonly VectorItem[]).filter((it) => isMagicId(it.id) && !editor.vectorEditBlocker(coll, it.layer)).map((it) => it.id);
      if (remove.length && !(await editor.editVector(coll, MAGIC_REMOVE_LABEL, { put: [], remove }))) throw new Error(`Could not remove the ${coll}.`);
    }
    await editor.patch(MAGIC_REMOVE_LABEL, [{ path: ['magic'], value: undefined }]);
  });
  return true;
}

async function writeMagic(editor: Editor, r: MagicResult, label: string): Promise<MagicOutcome['counts']> {
  const canvas = editor.doc.canvas;
  const wrap = canvas.projection === 'equirect';
  const longEdge = Math.max(canvas.width, canvas.height);
  const s = Math.max(1, longEdge / 4096);
  const lw = (v: number) => Math.round(v * s * 10) / 10;
  const tag = (r.settings.seed >>> 0).toString(36);
  const id = (p: keyof typeof MAGIC_PREFIX, ref: string) => `${MAGIC_PREFIX[p]}${tag}.${ref}`;
  const counts = zero();

  await asOneStep(editor, label, async () => {
    const prevActive = editor.activeLayer?.id ?? null;
    const reHide: string[] = [];
    const layerIds = new Map<MagicLayerKey, string>();
    const want: MagicLayerKey[] = [];
    if (r.zones.length) want.push('zones');
    if (r.leyLines.length) want.push('leyLines');
    if (r.islands.length) want.push('islands', 'islandNames');
    if (r.nexuses.length) want.push('nexuses');
    for (const key of Object.keys(MAGIC_LAYERS) as MagicLayerKey[]) {
      const spec = MAGIC_LAYERS[key];
      let layer = magicLayer(editor, key);
      if (!layer && !want.includes(key)) continue;
      if (!layer) {
        const lid = await editor.addLayer(spec.kind, spec.name, { ...spec.params, worldgenMagic: key });
        if (spec.gmOnly) await editor.setLayer(lid, { gmOnly: true }, label);
        layer = allLayers(editor.doc).find((l) => l.id === lid)!;
        if (spec.hidden) reHide.push(lid);
      } else if (!layer.visible) {
        await editor.setLayer(layer.id, { visible: true }, label);
        reHide.push(layer.id);
      }
      layerIds.set(key, layer.id);
    }
    const L = (k: MagicLayerKey) => layerIds.get(k)!;
    const pinOf = new Map(r.nexuses.map((n) => [n.ref, id('nexus', n.ref)]));

    const put: { pins: PinItem[]; paths: PathItem[]; regions: RegionItem[]; shapes: ShapeItem[]; labels: LabelItem[] } = { pins: [], paths: [], regions: [], shapes: [], labels: [] };
    for (const n of r.nexuses) put.pins.push({ id: pinOf.get(n.ref)!, layer: L('nexuses'), x: n.x, y: n.y, glyph: NEXUS_GLYPH[n.kind], tier: NEXUS_TIER[n.power] ?? 4 });
    const linePaths = new Map<string, string[]>();
    for (const l of r.leyLines) {
      const ids: string[] = [];
      splitAtSeam(l.points, canvas.width, wrap).forEach((pts, k, all) => {
        const pid = `${id('line', l.ref)}${all.length > 1 ? `.${k}` : ''}`;
        ids.push(pid);
        put.paths.push({ id: pid, layer: L('leyLines'), points: pts, style: 'solid', colour: LEY_COLOUR, width: lw(1.5 + l.power), opacity: 0.6 + 0.12 * l.power });
      });
      linePaths.set(l.ref, ids);
    }
    for (const z of r.zones)
      put.regions.push({ id: id('zone', z.ref), layer: L('zones'), points: z.outline, name: z.name, colour: z.plane ? PLANE_COLOURS[z.plane] : ZONE_COLOURS[z.kind], borderWidth: lw(3), borderStyle: z.kind === 'dead' ? 'dash' : 'gradient', innerOpacity: z.kind === 'dead' ? 0.35 : 0.28, smoothing: 0.6 });
    const preset = findLabelPreset(editor.doc, 'town');
    const labelOf = new Map<string, string>();
    for (const isl of r.islands) {
      // the shadow on the ground, offset south by the height, then the island
      const drop = Math.min(isl.radius * 1.2, isl.radius * (0.3 + isl.altitudeM / 3000));
      put.shapes.push({ id: id('shadow', isl.ref), layer: L('islands'), kind: 'polygon', points: isl.outline.map((v, k) => (k % 2 ? Math.round((v + drop) * 10) / 10 : v)), fill: { material: null, colour: '#1b1d2a', opacity: 0.22 }, border: null, z: 0 });
      put.shapes.push({ id: id('island', isl.ref), layer: L('islands'), kind: 'polygon', points: isl.outline, fill: { material: 'grass', colour: '#6f9a4f', opacity: 1 }, border: { style: 'cliff', colour: '#6b5a44', width: lw(4) }, z: 1, blocksSight: false });
      const base = preset ? presetStyle(preset, canvas) : { font: 'IM FELL DW Pica', size: lw(18), colour: '#3e351f' };
      const lid = id('label', isl.ref);
      labelOf.set(isl.ref, lid);
      // sized to the island (a town preset dwarfs a small isle), never bigger than the preset
      const size = Math.round(Math.max(8, Math.min(base.size ?? 18, isl.radius * 0.5)) * 10) / 10;
      put.labels.push({ ...base, size, id: lid, layer: L('islandNames'), text: isl.name, x: isl.x, y: Math.round((isl.y + isl.radius * 1.1 + size * 0.7) * 10) / 10 } as LabelItem);
    }

    for (const coll of ['pins', 'paths', 'regions', 'shapes', 'labels'] as const) {
      const items = put[coll] as VectorItem[];
      const keep = new Set(items.map((it) => it.id));
      const remove = (editor.doc[coll] as readonly VectorItem[]).filter((it) => isMagicId(it.id) && !keep.has(it.id) && !editor.vectorEditBlocker(coll as VectorCollection, it.layer)).map((it) => it.id);
      if (!items.length && !remove.length) continue;
      const delta: VectorDelta = { put: items, remove };
      if (!(await editor.editVector(coll, label, delta))) throw new Error(`Could not write the ${coll}.`);
    }

    const record: MagicRecord = {
      version: MAGIC_VERSION,
      settings: r.settings,
      generatedAt: new Date().toISOString(),
      nexuses: r.nexuses.map((n) => ({ pinId: pinOf.get(n.ref)!, name: n.name, kind: n.kind, degree: n.degree, power: n.power, fault: n.fault, onLand: n.onLand, why: n.why })),
      leyLines: r.leyLines.map((l) => ({ pathIds: linePaths.get(l.ref)!, name: l.name, fromPinId: pinOf.get(l.from) ?? '', toPinId: pinOf.get(l.to) ?? '', power: l.power, onFault: l.onFault })),
      zones: r.zones.map((z) => ({ regionId: id('zone', z.ref), name: z.name, kind: z.kind, ...(z.plane ? { plane: z.plane } : {}), reason: z.reason, why: z.why, ...(z.nexus && pinOf.has(z.nexus) ? { nexusPinId: pinOf.get(z.nexus)! } : {}) })),
      islands: r.islands.map((i) => ({ shapeId: id('island', i.ref), labelId: labelOf.get(i.ref), name: i.name, altitudeM: i.altitudeM, motion: i.motion, heldBy: i.heldBy, over: i.over, why: i.why, ...(i.nexus && pinOf.has(i.nexus) ? { nexusPinId: pinOf.get(i.nexus)! } : {}) })),
    };
    await editor.patch(label, [{ path: ['magic'], value: record }]);
    counts.leyLines = r.leyLines.length;
    counts.nexuses = r.nexuses.length;
    counts.zones = r.zones.length;
    counts.islands = r.islands.length;

    for (const lid of reHide) await editor.setLayer(lid, { visible: false }, label);
    if (prevActive && allLayers(editor.doc).some((l) => l.id === prevActive)) editor.setActiveLayer(prevActive);
  });
  return counts;
}

/** Plan 12 S8: the Magic view's legend card - the ley line colour, then every kind of zone the map
 * has, in the colours the regions draw. */
export function magicLegend(rec: MagicRecord | null): Legend | null {
  if (!rec) return null;
  const swatches: LegendSwatch[] = [];
  if (rec.leyLines.length) swatches.push({ colour: LEY_COLOUR, label: `Ley lines (${rec.leyLines.length})` });
  const seen = new Set<string>();
  for (const z of rec.zones) {
    const k = z.plane ?? z.kind;
    if (seen.has(k)) continue;
    seen.add(k);
    swatches.push({ colour: z.plane ? PLANE_COLOURS[z.plane] : ZONE_COLOURS[z.kind], label: z.plane ? `Thin place: ${PLANE_LABELS[z.plane].replace(/^the /, '')}` : ZONE_LABELS[z.kind] });
  }
  if (rec.islands.length) swatches.push({ colour: '#6f9a4f', label: `Floating islands (${rec.islands.length})` });
  const kinds = [...new Set(rec.nexuses.map((n) => NEXUS_LABELS[n.kind].toLowerCase()))];
  return { title: 'Magic', swatches, ...(kinds.length ? { note: `${rec.nexuses.length} nexuses: ${kinds.join(', ')}. Click a pin for why it is there.` } : {}) };
}
