/** Plan 12 S13: the planar diagram on an atlas map. Runs `buildPlanar` and writes it as ONE undo step
 * "Generate planar diagram":
 *
 *   Planar links   paths   links (dashed), Outlands gates (dotted), astral currents (blue dashed),
 *                          the world tree's trunk / branches / roots (wide brown), and the
 *                          Ethereal / Astral rings as closed paths
 *   Planes         paths   one ellipse shape per plane, filled by theme; legend swatches. The
 *                          record lives in this layer's `params.planar` ({layout, settings,
 *                          planes, links, portals})
 *   Plane names    labels  plane names (rings get an arc along their top), the legend, Sigil
 *   Portals        pins    a portal on a few links; the great wheel's Sigil (pins carry no names)
 *
 * Layers are found by `params.worldgenKind` ('planarLinks', 'planarPlanes', 'planarNames',
 * 'planarPortals'). Ids are `pl<part><seed36>.<ref>`, so a re-run replaces only what it made. Land
 * is never touched. */
import type { Editor } from '../../Editor';
import { allLayers } from '../../document/createDocument';
import type { LabelItem } from '../../document/labels';
import type { PinItem } from '../../document/pins';
import type { PathItem, PathStyle, ShapeItem } from '../../document/vector';
import { asOneStep, ensureKindLayers, kindLayer, labelStyle, lockedMessage, pxScale, removeVectors, replaceVectors, setLayerParams, type KindLayerSpec } from './kindsWriter';
import { buildPlanar, normalizePlanar, PLANAR_DEFAULTS, PLANE_THEME_COLOURS, planarSummary, ringPoints, type PlanarLinkKind, type PlanarRecord, type PlanarResult, type PlanarSettings } from './planar';

export const PLANAR_LABEL = 'Generate planar diagram';

export type PlanarLayerKey = 'planarLinks' | 'planarPlanes' | 'planarNames' | 'planarPortals';

export const PLANAR_LAYERS: Record<PlanarLayerKey, KindLayerSpec> = {
  planarLinks: { kind: 'paths', name: 'Planar links', params: {} },
  planarPlanes: { kind: 'paths', name: 'Planes', params: {} },
  planarNames: { kind: 'labels', name: 'Plane names', params: {} },
  planarPortals: { kind: 'pins', name: 'Portals', params: { colour: '#7d4fa6', glyph: 'star' } },
};

export const PLANAR_PREFIX = { plane: 'plp', link: 'plk', ring: 'plr', stroke: 'plt', portal: 'plg', name: 'pln', legend: 'plL' } as const;
const isPlanarId = (id: string): boolean => /^pl[pkrtgnL][0-9a-z]+\./.test(id);

export interface PlanarOutcome {
  applied: boolean;
  message: string;
  counts: { planes: number; links: number; portals: number; labels: number };
  ms: number;
}

export interface GeneratePlanarOptions {
  settings?: Partial<PlanarSettings>;
  label?: string;
}

const zero = () => ({ planes: 0, links: 0, portals: 0, labels: 0 });

export function planarRecordOf(editor: Editor): PlanarRecord | null {
  const raw = kindLayer(editor, 'planarPlanes', 'paths')?.params.planar as Partial<PlanarRecord> | undefined;
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.planes) || !Array.isArray(raw.links)) return null;
  const settings = normalizePlanar(raw.settings ?? { layout: raw.layout });
  return { layout: settings.layout, settings, planes: raw.planes, links: raw.links, ...(Array.isArray(raw.portals) ? { portals: raw.portals } : {}) };
}

/** Darken a '#rrggbb' by k (0..1). */
function darker(hex: string, k: number): string {
  const c = (i: number) =>
    Math.max(0, Math.min(255, Math.round(parseInt(hex.slice(i, i + 2), 16) * (1 - k))))
      .toString(16)
      .padStart(2, '0');
  return `#${c(1)}${c(3)}${c(5)}`;
}

/** Generate the planar diagram and write it (ONE undo step). Omitted settings keep the last run's. */
export async function generatePlanar(editor: Editor, opts: GeneratePlanarOptions = {}): Promise<PlanarOutcome> {
  const t0 = performance.now();
  const fail = (message: string): PlanarOutcome => {
    editor.notify(message, 'warning');
    return { applied: false, message, counts: zero(), ms: performance.now() - t0 };
  };
  if (editor.doc.mode !== 'atlas') return fail('The planar diagram draws on atlas maps.');
  const locked = lockedMessage(editor, Object.keys(PLANAR_LAYERS), 'draw the planar diagram again');
  if (locked) return fail(locked);
  const prev = planarRecordOf(editor);
  const given = Object.fromEntries(Object.entries(opts.settings ?? {}).filter(([, v]) => v !== undefined)) as Partial<PlanarSettings>;
  const settings = normalizePlanar({ ...PLANAR_DEFAULTS, ...(prev?.settings ?? {}), ...given });
  const result = buildPlanar({ width: editor.doc.canvas.width, height: editor.doc.canvas.height }, settings);
  const label = opts.label ?? PLANAR_LABEL;
  let counts = zero();
  try {
    counts = await asOneStep(editor, label, () => writePlanar(editor, result, label));
  } catch (e) {
    return fail(e instanceof Error ? e.message : String(e));
  }
  const message = `Drew the ${planarSummary(result)}`;
  editor.notify(message, 'success');
  return { applied: true, message, counts, ms: performance.now() - t0 };
}

const LINK_STYLE: Record<PlanarLinkKind, { style: PathStyle; colour: string; width: number }> = {
  link: { style: 'dashed', colour: '#5c5a55', width: 3 },
  gate: { style: 'dotted', colour: '#7a6d52', width: 3 },
  current: { style: 'dashed', colour: '#5a78c9', width: 4 },
  branch: { style: 'solid', colour: '#6b4a2b', width: 14 },
  root: { style: 'solid', colour: '#5a3c22', width: 12 },
};

/** Split a long name over two lines at the space nearest its middle. */
function wrapName(name: string): string {
  if (name.length <= 12 || !name.includes(' ')) return name;
  const mid = name.length / 2;
  let best = -1;
  for (let i = 0; i < name.length; i++) if (name[i] === ' ' && (best < 0 || Math.abs(i - mid) < Math.abs(best - mid))) best = i;
  return `${name.slice(0, best)}\n${name.slice(best + 1)}`;
}

async function writePlanar(editor: Editor, r: PlanarResult, label: string): Promise<PlanarOutcome['counts']> {
  const prevActive = editor.activeLayer?.id ?? null;
  const ids = await ensureKindLayers(editor, PLANAR_LAYERS, label);
  const L = (k: PlanarLayerKey) => ids.get(k)!;
  const S = Math.min(r.width, r.height);
  const s = pxScale(editor);
  const w = (v: number) => Math.max(1, Math.round(v * s * 10) / 10);
  const tag = (r.settings.seed >>> 0).toString(36);
  const id = (p: keyof typeof PLANAR_PREFIX, ref: string) => `${PLANAR_PREFIX[p]}${tag}.${ref}`;

  const paths: PathItem[] = [];
  const shapes: ShapeItem[] = [];
  const labels: LabelItem[] = [];
  const pins: PinItem[] = [];

  for (const st of r.strokes) paths.push({ id: id('stroke', st.ref), layer: L('planarLinks'), points: st.points, style: 'solid', colour: '#5a3c22', width: w(22), z: 0 });
  r.links.forEach((l, i) => {
    const ls = LINK_STYLE[l.kind];
    paths.push({ id: id('link', `${i}`), layer: L('planarLinks'), points: l.points, style: ls.style, colour: ls.colour, width: w(ls.width), z: l.kind === 'branch' || l.kind === 'root' ? 0 : 1, ...(l.points.length === 4 ? { sharp: true } : {}) });
  });
  for (const p of r.planes) {
    const colour = PLANE_THEME_COLOURS[p.theme];
    if (p.ring) {
      paths.push({ id: id('ring', p.id), layer: L('planarLinks'), points: ringPoints(p.x, p.y, p.r, 72), closed: true, style: p.theme === 'ethereal' ? 'dotted' : 'double', colour: darker(colour, 0.15), width: w(p.theme === 'ethereal' ? 6 : 8), z: 2 });
      continue;
    }
    shapes.push({ id: id('plane', p.id), layer: L('planarPlanes'), kind: 'ellipse', points: [], box: { cx: p.x, cy: p.y, rx: p.r, ry: p.r }, fill: { material: null, colour, opacity: 0.92 }, border: { style: 'solid', colour: darker(colour, 0.45), width: w(3) }, z: 1 });
  }

  if (r.settings.labels) {
    const base = labelStyle(editor, 'town', 24 * s, '#1d1a16');
    const halo = { colour: '#f4efe2', width: w(2.5), opacity: 0.85 };
    for (const p of r.planes) {
      if (p.ring) {
        // an arc along the top of the ring
        const size = Math.round(0.022 * S * 10) / 10;
        const arc = Math.min(0.9, (0.55 * size * p.name.length) / (3.14159 * p.r));
        labels.push({ ...base, id: id('name', p.id), layer: L('planarNames'), text: p.name, x: p.x, y: Math.round((p.y - p.r) * 10) / 10, size, colour: '#2b3550', curve: Math.round(arc * 1000) / 1000, letterSpacing: 0.15, outline: halo } as LabelItem);
        continue;
      }
      const text = wrapName(p.name);
      const longest = Math.max(...text.split('\n').map((t) => t.length));
      const size = Math.max(4, Math.round(Math.min(p.r * 0.42, (1.7 * p.r) / (0.56 * longest)) * 10) / 10);
      const dark = p.theme === 'evil' || p.theme === 'shadow' || p.theme === 'chaos' || p.theme === 'water' || p.theme === 'earth';
      labels.push({ ...base, id: id('name', p.id), layer: L('planarNames'), text, x: p.x, y: r.hub && r.hub.plane === p.id ? Math.round((p.y - p.r * 0.35) * 10) / 10 : p.y, size, colour: dark ? '#f6f0e2' : '#1d1a16', outline: dark ? { colour: '#14110d', width: w(2), opacity: 0.8 } : halo } as LabelItem);
    }
    // legend: title + one swatch disc and word per theme in use
    const lg = r.legend;
    labels.push({ ...base, id: id('legend', 'title'), layer: L('planarNames'), text: lg.title, x: Math.round((lg.x - lg.size * 0.6 + lg.size * 0.36 * lg.title.length) * 10) / 10, y: lg.y, size: Math.round(lg.size * 1.3 * 10) / 10, outline: halo } as LabelItem);
    for (const e of lg.entries) {
      shapes.push({ id: id('legend', `sw.${e.theme}`), layer: L('planarPlanes'), kind: 'ellipse', points: [], box: { cx: e.x, cy: e.y, rx: lg.size * 0.6, ry: lg.size * 0.6 }, fill: { material: null, colour: PLANE_THEME_COLOURS[e.theme], opacity: 1 }, border: { style: 'solid', colour: darker(PLANE_THEME_COLOURS[e.theme], 0.45), width: w(1.5) }, z: 2 });
      labels.push({ ...base, id: id('legend', `t.${e.theme}`), layer: L('planarNames'), text: e.label, x: Math.round((e.x + lg.size * 1.2 + lg.size * 0.28 * e.label.length) * 10) / 10, y: e.y, size: lg.size, outline: halo } as LabelItem);
    }
    if (r.hub) labels.push({ ...base, id: id('name', 'hub'), layer: L('planarNames'), text: r.hub.name.split(',')[0], x: r.hub.x, y: Math.round((r.hub.y + 0.022 * S) * 10) / 10, size: Math.round(0.012 * S * 10) / 10, outline: halo } as LabelItem);
  }

  for (const p of r.portals) pins.push({ id: id('portal', p.ref), layer: L('planarPortals'), x: p.x, y: p.y, glyph: 'star', tier: 3 });
  if (r.hub) pins.push({ id: id('portal', 'hub'), layer: L('planarPortals'), x: r.hub.x, y: r.hub.y, glyph: 'city', tier: 2 });

  await replaceVectors(editor, 'paths', paths, isPlanarId, label);
  await replaceVectors(editor, 'shapes', shapes, isPlanarId, label);
  if (labels.length) await replaceVectors(editor, 'labels', labels, isPlanarId, label);
  else await removeVectors(editor, ['labels'], isPlanarId, label);
  await replaceVectors(editor, 'pins', pins, isPlanarId, label);

  const record: PlanarRecord = {
    layout: r.settings.layout,
    settings: r.settings,
    planes: r.planes.map((p) => ({ id: p.id, name: p.name, theme: p.theme, x: p.x, y: p.y, r: p.r, ...(p.ring ? { ring: true } : {}) })),
    links: r.links.map((l) => [l.a, l.b] as [string, string]),
    portals: r.portals.map((p) => ({ name: p.name, a: p.a, b: p.b, x: p.x, y: p.y, why: p.why, pinId: id('portal', p.ref) })),
  };
  await setLayerParams(editor, L('planarPlanes'), { planar: record }, label);
  if (prevActive && allLayers(editor.doc).some((l) => l.id === prevActive)) editor.setActiveLayer(prevActive);
  return { planes: r.planes.length, links: r.links.length, portals: r.portals.length, labels: labels.length };
}
