/** Light actions (Phase 7, Plan/03 §10): ONE module shared by the light tool's clicks and keys
 * (O), its options panel, the right-click menu (U10) and the automation commands - so a click and
 * its command are the same code. Every content change is one undo step with a readable name (U4).
 *
 * Also the light tool's UI state (one per editor, WeakMap like pinActions): the selected light,
 * hover, the ghost (U3 - the next light with its bright / dim rings), the
 * "preview lighting" toggle (view state, on by default) and the options for the NEXT light.
 * React subscribes to `subscribeLightUi` - it hears selection / menu / option / preview changes,
 * never ghost moves (`drawVersion` is for the renderer).
 *
 * Pure apart from the Editor (no React, no Pixi). `lightActions.test.ts`. */
import { findLayer } from '../document/createDocument';
import { DEFAULT_LIGHT, LIGHT_FLICKERS, LIGHT_PRESETS, layerFloor, normalizeLight, pxPerFoot, type LightFlicker, type LightItem } from '../document/battle';
import { newVectorId } from '../document/vector';
import type { Editor } from '../Editor';
import { ensureVectorLayer } from '../vector/vectorLayers';
import { snapPoint } from './snap';

export const LIGHT_TOOL_ID = 'light';

/** Screen px radius of a light's handle (drawn and hit). */
export const LIGHT_HANDLE_PX = 9;

// ------------------------------------------------------------------------------ options

/** The next light's settings (the tool options panel). `preset` = the preset these came from,
 * null once anything is customised. */
export interface LightDraft {
  preset: string | null;
  bright: number;
  dim: number;
  colour: string;
  intensity: number;
  flicker: LightFlicker;
  ignoreWalls: boolean;
  gmOnly: boolean;
}

const torch = LIGHT_PRESETS.find((p) => p.name === 'Torch')!;
export const DEFAULT_LIGHT_DRAFT: LightDraft = { preset: torch.name, bright: torch.bright, dim: torch.dim, colour: torch.colour, intensity: 1, flicker: torch.flicker ?? 'none', ignoreWalls: false, gmOnly: false };

// ------------------------------------------------------------------------------ UI state

export interface LightUiState {
  selected: string | null;
  hover: string | null;
  ghost: { x: number; y: number } | null;
  /** "Preview lighting" (editor view state): lights + night drawn live. Default on. */
  preview: boolean;
  draft: LightDraft;
  version: number;
  drawVersion: number;
}

const uis = new WeakMap<object, LightUiState>();
const listeners = new WeakMap<object, Set<() => void>>();

export function lightUi(editor: object): LightUiState {
  let s = uis.get(editor);
  if (!s) {
    s = { selected: null, hover: null, ghost: null, preview: true, draft: { ...DEFAULT_LIGHT_DRAFT }, version: 0, drawVersion: 0 };
    uis.set(editor, s);
  }
  return s;
}

export function subscribeLightUi(editor: object, fn: () => void): () => void {
  let set = listeners.get(editor);
  if (!set) listeners.set(editor, (set = new Set()));
  set.add(fn);
  return () => set.delete(fn);
}

function changed(editor: object): void {
  const s = lightUi(editor);
  s.version++;
  s.drawVersion++;
  for (const fn of listeners.get(editor) ?? []) fn();
}

export function selectedLight(editor: Editor): LightItem | null {
  const id = lightUi(editor).selected;
  return id ? (editor.vectorItem('lights', id) ?? null) : null;
}

export function selectLight(editor: Editor, id: string | null): void {
  const s = lightUi(editor);
  if (s.selected === id) return;
  s.selected = id;
  changed(editor);
  editor.emit();
}

export function setLightHover(editor: object, id: string | null): void {
  const s = lightUi(editor);
  if (s.hover === id) return;
  s.hover = id;
  s.drawVersion++;
}

export function setLightGhost(editor: object, at: { x: number; y: number } | null): void {
  const s = lightUi(editor);
  if (!at && !s.ghost) return;
  if (at && s.ghost && at.x === s.ghost.x && at.y === s.ghost.y) return;
  s.ghost = at;
  s.drawVersion++;
}

export function setLightPreview(editor: object, on: boolean): void {
  const s = lightUi(editor);
  if (s.preview === on) return;
  s.preview = on;
  changed(editor);
}

/** Change the next light's options; picking a preset copies its values. */
export function setLightDraft(editor: object, changes: Partial<LightDraft>): void {
  const s = lightUi(editor);
  let next = { ...s.draft, ...changes };
  if (changes.preset) {
    const p = LIGHT_PRESETS.find((x) => x.name === changes.preset);
    if (p) next = { ...next, bright: p.bright, dim: p.dim, colour: p.colour, flicker: p.flicker ?? 'none' };
  } else if (Object.keys(changes).some((k) => k === 'bright' || k === 'dim' || k === 'colour' || k === 'flicker')) next.preset = null;
  next.dim = Math.max(next.dim, next.bright);
  s.draft = next;
  changed(editor);
}

// ------------------------------------------------------------------------------ queries

/** The light whose handle is under (x, y) image px at the current zoom: lights on visible
 * `lights` layers of the shown floor; the nearest wins. */
export function hitLight(editor: Editor, x: number, y: number): LightItem | null {
  const tol = (LIGHT_HANDLE_PX + 4) / Math.max(1e-6, editor.camera.zoom);
  let best: LightItem | null = null;
  let bestD = Infinity;
  const floor = editor.activeFloorId;
  for (const e of editor.vectorIndex.search({ minX: x - tol, minY: y - tol, maxX: x + tol, maxY: y + tol }, 'lights')) {
    const l = e.item as LightItem;
    const layer = findLayer(editor.doc, l.layer);
    if (!layer || !layer.visible || layerFloor(editor.doc, layer) !== floor) continue;
    const d = Math.hypot(l.x - x, l.y - y);
    if (d <= tol && d < bestD) {
      best = l;
      bestD = d;
    }
  }
  return best;
}

/** Where a light dropped at (x, y) lands: a square centre (U11) unless `noSnap` (Alt). */
export function lightSnap(editor: Editor, x: number, y: number, noSnap: boolean): { x: number; y: number } {
  if (noSnap) return { x, y };
  const s = snapPoint(x, y, editor.doc.canvas.grid, 'centre');
  return { x: s.x, y: s.y };
}

/** Lights on the shown floor's visible lights layers (what the preview draws). */
export function floorLights(editor: Editor): LightItem[] {
  const floor = editor.activeFloorId;
  return editor.doc.lights.filter((l) => {
    const layer = findLayer(editor.doc, l.layer);
    return !!layer && layer.kind === 'lights' && layer.visible && layerFloor(editor.doc, layer) === floor;
  });
}

/** Radii in image px. */
export function lightRadiiPx(editor: Editor, l: Pick<LightItem, 'bright' | 'dim'>): { bright: number; dim: number } {
  const ppf = pxPerFoot(editor.doc);
  return { bright: l.bright * ppf, dim: Math.max(l.dim, l.bright) * ppf };
}

/** A short name for a light ("Torch light", "20/40 ft light"). */
export function lightName(l: Pick<LightItem, 'bright' | 'dim' | 'colour'>): string {
  const p = LIGHT_PRESETS.find((x) => x.bright === l.bright && x.dim === l.dim && x.colour.toLowerCase() === l.colour.toLowerCase());
  return p ? `${p.name} light` : `${l.bright}/${l.dim} ft light`;
}

// ------------------------------------------------------------------------------ edits

export type LightChanges = Partial<Omit<LightItem, 'id' | 'layer'>> & { layer?: string; preset?: string };

/** Apply changes, keep the "omit when default" rule, normalise (dim >= bright, clamps). */
export function withLightChanges(light: LightItem, changes: LightChanges): LightItem {
  const raw: Record<string, unknown> = { ...light };
  if (changes.preset) {
    const p = LIGHT_PRESETS.find((x) => x.name.toLowerCase() === changes.preset!.toLowerCase());
    if (p) Object.assign(raw, { bright: p.bright, dim: p.dim, colour: p.colour, flicker: p.flicker ?? 'none' });
  }
  for (const [k, v] of Object.entries(changes)) if (k !== 'preset' && v !== undefined) raw[k] = v;
  if (changes.bright !== undefined && changes.dim === undefined && (raw.dim as number) < changes.bright) raw.dim = changes.bright;
  if (changes.flicker !== undefined && !(LIGHT_FLICKERS as readonly string[]).includes(changes.flicker)) raw.flicker = light.flicker;
  return normalizeLight(raw) ?? light;
}

export interface NewLight extends Partial<Omit<LightItem, 'id' | 'layer' | 'x' | 'y'>> {
  x: number;
  y: number;
  /** A preset name (Candle, Torch, ...) - its values, overridden by explicit fields. */
  preset?: string;
  /** A lights layer; default the active / first visible one on the shown floor, else a new "Lights". */
  layer?: string;
}

/** Place a light - ONE undo step ("Place light"; a "Lights" layer first if there is none). */
export async function addLight(editor: Editor, spec: NewLight): Promise<LightItem | null> {
  const layer = spec.layer ?? (await ensureVectorLayer(editor, 'lights'));
  const base: LightItem = { id: newVectorId('lights'), layer, x: spec.x, y: spec.y, ...DEFAULT_LIGHT };
  const light = withLightChanges(base, { ...spec, layer });
  const ok = await editor.editVector('lights', `Place ${lightName(light).toLowerCase()}`, { put: [light], remove: [] });
  return ok ? light : null;
}

/** Place a light from the tool's draft (a click). */
export function addLightFromDraft(editor: Editor, x: number, y: number): Promise<LightItem | null> {
  const d = lightUi(editor).draft;
  const spec: NewLight = { x, y, bright: d.bright, dim: d.dim, colour: d.colour, intensity: d.intensity, flicker: d.flicker, ignoreWalls: d.ignoreWalls, gmOnly: d.gmOnly };
  return addLight(editor, spec);
}

/** Change lights - one undo step. Resolves the changed lights. */
export async function setLights(editor: Editor, ids: readonly string[], changes: LightChanges, label?: string): Promise<LightItem[]> {
  const put: LightItem[] = [];
  for (const id of ids) {
    const l = editor.vectorItem('lights', id);
    if (!l) continue;
    const next = withLightChanges(l, changes);
    if (JSON.stringify(next) !== JSON.stringify(l)) put.push(next);
  }
  if (!put.length) return [];
  const name = label ?? (put.length === 1 ? `Change ${lightName(put[0]).toLowerCase()}` : `Change ${put.length} lights`);
  const ok = await editor.editVector('lights', name, { put, remove: [] });
  return ok ? put : [];
}

export async function deleteLights(editor: Editor, ids: readonly string[]): Promise<boolean> {
  const have = ids.filter((id) => editor.vectorItem('lights', id));
  if (!have.length) return false;
  const ok = await editor.editVector('lights', have.length === 1 ? 'Delete light' : `Delete ${have.length} lights`, { put: [], remove: have });
  if (ok && have.includes(lightUi(editor).selected ?? '')) selectLight(editor, null);
  return ok;
}

/** Copy a light one square to the right (selected). */
export async function duplicateLight(editor: Editor, id: string): Promise<LightItem | null> {
  const l = editor.vectorItem('lights', id);
  if (!l) return null;
  const step = editor.doc.canvas.grid.pxPerSquare > 0 ? editor.doc.canvas.grid.pxPerSquare : 70;
  const copy: LightItem = { ...l, id: newVectorId('lights'), x: Math.min(editor.doc.canvas.width, l.x + step) };
  const ok = await editor.editVector('lights', 'Duplicate light', { put: [copy], remove: [] });
  if (!ok) return null;
  selectLight(editor, copy.id);
  return copy;
}

export function nudgeLight(editor: Editor, id: string, dx: number, dy: number): Promise<LightItem[]> {
  const l = editor.vectorItem('lights', id);
  if (!l) return Promise.resolve([]);
  return setLights(editor, [id], { x: l.x + dx, y: l.y + dy }, 'Nudge light');
}
