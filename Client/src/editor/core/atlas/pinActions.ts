/** Pin actions (Phase 8, Plan/03 §9, Plan/05 §5.2): ONE module shared by the pin tool's clicks and
 * keys, the options panel, the right-click menu (U10), the layers panel's pin-group controls and
 * the automation commands - so a click and its command are the same code. Every content change is
 * one undo step with a readable name (U4).
 *
 * Also the pin tool's UI state (one per editor, WeakMap like objectSelection): the selected pin,
 * the hovered pin (the hover card), the ghost (U3) and the entity picker request. React subscribes
 * to `subscribePinUi` - it hears selection / hover / picker changes, never ghost moves.
 *
 * Pure apart from the Editor (no React, no Pixi). `pinTool.test.ts`. */
import { allLayers, findLayer, makeLayer } from '../document/createDocument';
import {
  PIN_GLYPHS,
  PIN_MARKER_SCREEN_PX,
  SUGGESTED_PIN_GROUPS,
  pinGroupStyle,
  pinShownAtTier,
  validatePinLink,
  type PinGlyph,
  type PinItem,
  type PinLink,
} from '../document/pins';
import { KIND_GROUP, type Layer } from '../document/types';
import { newVectorId } from '../document/vector';
import type { Editor, UndoStepHandle } from '../Editor';
import { ensureVectorLayer, vectorTargetLayer } from '../vector/vectorLayers';
import { pinTitle, type ResolvedEntity } from './links';
import { normalizePeopleRecord } from '../worldgen/people/record';
import { resolvedLink } from './editorLinks';
import { globeShown, imageToCanvas } from '../globe/globeState';

export const PIN_TOOL_ID = 'pin';

// ------------------------------------------------------------------------------ marker geometry

/** Screen px per viewBox unit (the 24-unit teardrop is PIN_MARKER_SCREEN_PX tall). */
export const PIN_UNIT_PX = PIN_MARKER_SCREEN_PX / 24;
/** Head circle centre above the tip, and its radius, in screen px (pinGlyphPaths PIN_HEAD). */
export const PIN_HEAD_ABOVE_PX = 14 * PIN_UNIT_PX;
export const PIN_HEAD_RADIUS_PX = 8 * PIN_UNIT_PX;
/** Slack around the drawn marker that still hits (screen px). */
const HIT_SLACK_PX = 4;

/** Distance (image px) from (x, y) to the pin's marker AS DRAWN at this zoom - its head disc or
 * the stem down to the tip - or null when outside. 0 inside the head. */
export function pinMarkerDistance(p: Pick<PinItem, 'x' | 'y'>, x: number, y: number, zoom: number): number | null {
  const k = 1 / Math.max(1e-6, zoom);
  const hx = p.x;
  const hy = p.y - PIN_HEAD_ABOVE_PX * k;
  const r = (PIN_HEAD_RADIUS_PX + HIT_SLACK_PX) * k;
  const dHead = Math.max(0, Math.hypot(x - hx, y - hy) - PIN_HEAD_RADIUS_PX * k);
  if (Math.hypot(x - hx, y - hy) <= r) return dHead;
  // The stem: between the head and the tip, a narrowing band.
  if (y <= p.y + HIT_SLACK_PX * k && y >= hy) {
    const t = (p.y - y) / Math.max(1e-6, p.y - hy); // 0 at the tip, 1 at the head centre
    const half = (PIN_HEAD_RADIUS_PX * t + HIT_SLACK_PX) * k;
    const dx = Math.abs(x - p.x);
    if (dx <= half) return Math.max(0, dx - PIN_HEAD_RADIUS_PX * t * k);
  }
  return null;
}

/** The topmost visible pin under (x, y) (image px) at the current zoom, or null. Draw order =
 * layer order, then y (southern pins draw over northern ones), then id - so the topmost wins. */
export function hitPin(editor: Editor, x: number, y: number): PinItem | null {
  if (globeShown(editor)) return hitPinOnGlobe(editor, x, y);
  const zoom = editor.camera.zoom;
  const k = 1 / Math.max(1e-6, zoom);
  const rx = (PIN_HEAD_RADIUS_PX + HIT_SLACK_PX) * k;
  // The marker stands ABOVE its tip, so the tip lies below (x, y): search down to the full height.
  const cand = editor.vectorIndex.search({ minX: x - rx, minY: y - HIT_SLACK_PX * k, maxX: x + rx, maxY: y + (PIN_HEAD_ABOVE_PX + PIN_HEAD_RADIUS_PX + HIT_SLACK_PX) * k }, 'pins');
  if (!cand.length) return null;
  const order = pinLayerOrder(editor);
  let best: PinItem | null = null;
  for (const e of cand) {
    const p = e.item as PinItem;
    const li = order.get(p.layer);
    if (li === undefined) continue; // hidden group
    if (!pinShownAtTier(p, findLayer(editor.doc, p.layer))) continue; // Plan 12 S6: thinned by tier
    if (pinMarkerDistance(p, x, y, zoom) === null) continue;
    if (!best || comparePinDrawOrder(p, best, order) > 0) best = p;
  }
  return best;
}

/** `hitPin` on the Globe view (GLB-S1): markers stand at their PROJECTED tip at constant screen
 * size, so the test runs in screen px against every visible pin's projection (the tangent camera's
 * zoom is only right at the globe's centre). A few hundred projections per pointer move. */
function hitPinOnGlobe(editor: Editor, x: number, y: number): PinItem | null {
  const at = imageToCanvas(editor, x, y);
  if (!at) return null;
  const order = pinLayerOrder(editor);
  let best: PinItem | null = null;
  let bestY = -Infinity;
  for (const p of editor.doc.pins) {
    if (!order.has(p.layer)) continue;
    if (!pinShownAtTier(p, findLayer(editor.doc, p.layer))) continue; // Plan 12 S6
    const tip = imageToCanvas(editor, p.x, p.y);
    if (!tip || pinMarkerDistance(tip, at.x, at.y, 1) === null) continue;
    // Drawn order on the globe: lower on screen draws over (GlobeView zIndex = screen y).
    if (!best || tip.y > bestY || (tip.y === bestY && comparePinDrawOrder(p, best, order) > 0)) {
      best = p;
      bestY = tip.y;
    }
  }
  return best;
}

/** Visible pin layers -> draw index (bottom first). */
export function pinLayerOrder(editor: Editor): Map<string, number> {
  const out = new Map<string, number>();
  let i = 0;
  for (const l of allLayers(editor.doc)) if (l.kind === 'pins' && l.visible) out.set(l.id, i++);
  return out;
}

/** Draw order of two pins (negative = a under b): layer, z, y, id. */
export function comparePinDrawOrder(a: PinItem, b: PinItem, order: ReadonlyMap<string, number>): number {
  const la = order.get(a.layer) ?? -1;
  const lb = order.get(b.layer) ?? -1;
  if (la !== lb) return la - lb;
  const za = a.z ?? 0;
  const zb = b.z ?? 0;
  if (za !== zb) return za - zb;
  if (a.y !== b.y) return a.y - b.y;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

// ------------------------------------------------------------------------------ UI state

export interface PinPickerRequest {
  pinId: string;
  /** 'place' = just placed (Esc leaves it unlinked, flagged); 'relink' = change an existing link. */
  mode: 'place' | 'relink';
  /** 'place': the "Place pin" step - picking a link folds into it, so place + link is ONE undo
   * step (ED8a 3). Esc leaves that step as it is (the pin, unlinked). */
  step?: UndoStepHandle | null;
}

export interface PinUiState {
  selected: string | null;
  hover: string | null;
  /** Ghost of the next pin (U3), image px; renderer-only (no React notification). */
  ghost: { x: number; y: number } | null;
  picker: PinPickerRequest | null;
  /** Bumped on selection / hover / picker changes (React). */
  version: number;
  /** Bumped on ghost moves too (the renderer). */
  drawVersion: number;
}

const uis = new WeakMap<object, PinUiState>();
const listeners = new WeakMap<object, Set<() => void>>();

export function pinUi(editor: object): PinUiState {
  let s = uis.get(editor);
  if (!s) {
    s = { selected: null, hover: null, ghost: null, picker: null, version: 0, drawVersion: 0 };
    uis.set(editor, s);
  }
  return s;
}

export function subscribePinUi(editor: object, fn: () => void): () => void {
  let set = listeners.get(editor);
  if (!set) listeners.set(editor, (set = new Set()));
  set.add(fn);
  return () => set.delete(fn);
}

function changed(editor: object): void {
  const s = pinUi(editor);
  s.version++;
  s.drawVersion++;
  for (const fn of listeners.get(editor) ?? []) fn();
}

export function selectedPinId(editor: object): string | null {
  return pinUi(editor).selected;
}

export function selectedPin(editor: Editor): PinItem | null {
  const id = pinUi(editor).selected;
  return id ? (editor.vectorItem('pins', id) ?? null) : null;
}

export function selectPin(editor: Editor, id: string | null): void {
  const s = pinUi(editor);
  if (s.selected === id) return;
  s.selected = id;
  changed(editor);
  editor.emit(); // the options panel shows the selection
}

export function setPinHover(editor: object, id: string | null): void {
  const s = pinUi(editor);
  if (s.hover === id) return;
  s.hover = id;
  changed(editor);
}

export function setPinGhost(editor: object, at: { x: number; y: number } | null): void {
  const s = pinUi(editor);
  if (!at && !s.ghost) return;
  if (at && s.ghost && at.x === s.ghost.x && at.y === s.ghost.y) return;
  s.ghost = at;
  s.drawVersion++;
}

/** Open the entity picker for a pin (the page renders it). */
export function requestPinLink(editor: object, pinId: string, mode: PinPickerRequest['mode'] = 'relink', step?: UndoStepHandle | null): void {
  pinUi(editor).picker = { pinId, mode, ...(step ? { step } : {}) };
  changed(editor);
}

export function closePinPicker(editor: object): void {
  const s = pinUi(editor);
  if (!s.picker) return;
  s.picker = null;
  changed(editor);
}

// ------------------------------------------------------------------------------ queries

export function pinLayer(editor: Editor, id: string | null | undefined): Layer | undefined {
  const l = id ? findLayer(editor.doc, id) : undefined;
  return l && l.kind === 'pins' ? l : undefined;
}

export function pinGroups(editor: Editor): Layer[] {
  return allLayers(editor.doc).filter((l) => l.kind === 'pins');
}

/** What a pin's label shows (the live name, or the state), resolved through the editor's resolver. */
export function pinDisplay(editor: Editor, pin: PinItem): { text: string; state: ReturnType<typeof pinTitle>['state']; resolved: ResolvedEntity | undefined } {
  const resolved = pin.link ? resolvedLink(editor, pin.link) : undefined;
  const title = pinTitle(pin, resolved);
  // Plan 12 S6: an unlinked GENERATED place shows its generated name (still state 'unlinked').
  if (!pin.link) {
    const name = generatedPinName(editor, pin.id);
    if (name) return { text: name, state: title.state, resolved };
  }
  return { ...title, resolved };
}

/** The people stage's name for a generated settlement / stronghold / landmark / lair / ruin pin
 * (`doc.people`). */
function generatedPinName(editor: Editor, pinId: string): string | null {
  const raw = editor.doc.people;
  if (!raw || typeof raw !== 'object') return null;
  let names = generatedNames.get(raw);
  if (!names) {
    names = new Map();
    const rec = normalizePeopleRecord(raw);
    if (rec) for (const e of [...rec.landmarks, ...rec.strongholds, ...rec.settlements, ...rec.lairs, ...rec.ruins]) names.set(e.pinId, e.name);
    generatedNames.set(raw, names);
  }
  return names.get(pinId) ?? null;
}
/** Per `doc.people` identity (a new record = a new object). */
const generatedNames = new WeakMap<object, Map<string, string>>();

/** "pin" / "pin "Highcastle"" for undo labels. */
function pinNoun(editor: Editor, pin: PinItem): string {
  const d = pinDisplay(editor, pin);
  return d.state === 'ok' ? `pin "${d.text}"` : 'pin';
}

// ------------------------------------------------------------------------------ edits

export interface NewPin {
  x: number;
  y: number;
  link?: PinLink | null;
  glyph?: PinGlyph | null;
  gmOnly?: boolean;
  /** A pins layer (group); default the active / first visible one, else a new "Pins" group. */
  layer?: string;
}

/** Keep the "omit when default" rule. */
export function withPinChanges(pin: PinItem, changes: Partial<Omit<PinItem, 'id' | 'link' | 'glyph'>> & { link?: PinLink | null; glyph?: PinGlyph | null }): PinItem {
  const next: PinItem = { ...pin };
  if (changes.layer !== undefined) next.layer = changes.layer;
  if (changes.x !== undefined) next.x = changes.x;
  if (changes.y !== undefined) next.y = changes.y;
  if ('link' in changes) {
    const l = changes.link ? validatePinLink(changes.link) : null;
    if (l) next.link = l;
    else delete next.link;
  }
  if ('glyph' in changes) {
    if (changes.glyph && (PIN_GLYPHS as readonly string[]).includes(changes.glyph)) next.glyph = changes.glyph;
    else delete next.glyph;
  }
  if (changes.gmOnly !== undefined) {
    if (changes.gmOnly) next.gmOnly = true;
    else delete next.gmOnly;
  }
  if (changes.z !== undefined) {
    if (changes.z) next.z = changes.z;
    else delete next.z;
  }
  return next;
}

/** Place a pin (one undo step "Place pin"; a "Pins" group first if the map has none). */
export async function addPin(editor: Editor, init: NewPin): Promise<PinItem | null> {
  return (await placePin(editor, init))?.pin ?? null;
}

/** `addPin` that also hands back its undo step, for the picker to fold the link into. */
export async function placePin(editor: Editor, init: NewPin): Promise<{ pin: PinItem; step: UndoStepHandle } | null> {
  const layer = init.layer ?? (await ensureVectorLayer(editor, 'pins'));
  const pin = withPinChanges({ id: newVectorId('pins'), layer, x: init.x, y: init.y }, { link: init.link ?? null, glyph: init.glyph ?? null, gmOnly: !!init.gmOnly });
  const step = await editor.editVectorStep('pins', 'Place pin', { put: [pin], remove: [] });
  return step ? { pin, step } : null;
}

/** `foldInto`: an undo step to join instead of making a new one (see `Editor.editVectorStep`). */
export async function updatePin(
  editor: Editor,
  id: string,
  changes: Parameters<typeof withPinChanges>[1],
  label?: string,
  foldInto?: UndoStepHandle | null,
  foldLabel?: string,
): Promise<PinItem | null> {
  const pin = editor.vectorItem('pins', id);
  if (!pin) return null;
  const next = withPinChanges(pin, changes);
  if (JSON.stringify(next) === JSON.stringify(pin)) return pin;
  if (next.layer !== pin.layer && !pinLayer(editor, next.layer)) {
    editor.notify('That is not a pin group.', 'warning');
    return null;
  }
  const step = await editor.editVectorStep('pins', label ?? `Edit ${pinNoun(editor, pin)}`, { put: [next], remove: [] }, foldInto, foldLabel);
  return step ? next : null;
}

/** `placeStep`: the "Place pin" step of a pin the picker opened for on place - the link joins it
 * ("Place and link pin", ONE undo step) while it is still the newest step. */
export function setPinLink(editor: Editor, id: string, link: PinLink | null, placeStep?: UndoStepHandle | null): Promise<PinItem | null> {
  return updatePin(editor, id, { link }, link ? 'Link pin' : 'Clear pin link', placeStep, 'Place and link pin');
}

export function setPinGmOnly(editor: Editor, id: string, gmOnly: boolean): Promise<PinItem | null> {
  return updatePin(editor, id, { gmOnly }, gmOnly ? 'Make pin GM-only' : 'Show pin to players');
}

export function setPinGlyph(editor: Editor, id: string, glyph: PinGlyph | null): Promise<PinItem | null> {
  return updatePin(editor, id, { glyph }, 'Change pin glyph');
}

export function movePinToGroup(editor: Editor, id: string, layer: string): Promise<PinItem | null> {
  const g = pinLayer(editor, layer);
  return updatePin(editor, id, { layer }, g ? `Move pin to "${g.name}"` : undefined);
}

/** Delete pins (one undo step). Resolves the number removed. */
export async function deletePins(editor: Editor, ids: readonly string[]): Promise<number> {
  const present = ids.filter((id) => editor.vectorItem('pins', id));
  if (!present.length) return 0;
  const ok = await editor.editVector('pins', present.length === 1 ? `Delete ${pinNoun(editor, editor.vectorItem('pins', present[0])!)}` : `Delete ${present.length} pins`, { put: [], remove: present });
  if (ok && present.includes(pinUi(editor).selected ?? '')) selectPin(editor, null);
  return ok ? present.length : 0;
}

/** Arrow keys: move by (dx, dy) image px (one undo step). */
export function nudgePin(editor: Editor, id: string, dx: number, dy: number): Promise<PinItem | null> {
  const p = editor.vectorItem('pins', id);
  if (!p) return Promise.resolve(null);
  return updatePin(editor, id, { x: p.x + dx, y: p.y + dy }, 'Nudge pin');
}

// ------------------------------------------------------------------------------ groups

export interface PinGroupInit {
  name: string;
  colour?: string;
  glyph?: PinGlyph;
  gmOnly?: boolean;
}

const HEX = /^#[0-9a-fA-F]{6}$/;

/** Add a pin group = a `pins` layer (ONE undo step, GM-only included) and make it active. */
export async function addPinGroup(editor: Editor, init: PinGroupInit): Promise<string> {
  const colour = init.colour && HEX.test(init.colour) ? init.colour.toLowerCase() : pinGroupStyle(undefined).colour;
  const glyph = init.glyph && (PIN_GLYPHS as readonly string[]).includes(init.glyph) ? init.glyph : 'pin';
  const layer: Layer = { ...makeLayer('pins', init.name.trim() || 'Pins', { colour, glyph }), gmOnly: !!init.gmOnly };
  const gi = editor.doc.groups.findIndex((g) => g.id === KIND_GROUP.pins);
  editor.activeLayerId = layer.id;
  await editor.patch(`Add pin group "${layer.name}"`, [{ path: ['groups', gi, 'layers'], value: [...editor.doc.groups[gi].layers, layer] }]);
  return layer.id;
}

/** A suggested group by name ("Cities", "Dungeons", "Quests", "GM notes"), with its look. */
export function suggestedPinGroup(name: string) {
  return SUGGESTED_PIN_GROUPS.find((g) => g.name.toLowerCase() === name.toLowerCase()) ?? null;
}

export interface PinGroupChanges {
  name?: string;
  colour?: string;
  glyph?: PinGlyph;
  gmOnly?: boolean;
  visible?: boolean;
}

/** Edit a group's look / flags (one undo step). */
export async function updatePinGroup(editor: Editor, id: string, ch: PinGroupChanges): Promise<Layer | null> {
  const l = pinLayer(editor, id);
  if (!l) return null;
  const changes: Partial<Omit<Layer, 'id' | 'kind'>> = {};
  if (ch.name !== undefined && ch.name.trim() && ch.name.trim() !== l.name) changes.name = ch.name.trim();
  if (ch.gmOnly !== undefined && ch.gmOnly !== l.gmOnly) changes.gmOnly = ch.gmOnly;
  if (ch.visible !== undefined && ch.visible !== l.visible) changes.visible = ch.visible;
  const style = pinGroupStyle(l);
  const colour = ch.colour !== undefined && HEX.test(ch.colour) ? ch.colour.toLowerCase() : style.colour;
  const glyph = ch.glyph !== undefined && (PIN_GLYPHS as readonly string[]).includes(ch.glyph) ? ch.glyph : style.glyph;
  if (colour !== style.colour || glyph !== style.glyph) changes.params = { ...l.params, colour, glyph };
  if (!Object.keys(changes).length) return l;
  const what = changes.params ? (colour !== style.colour ? 'colour' : 'glyph') : changes.gmOnly !== undefined ? 'GM-only' : changes.name ? 'name' : 'visibility';
  await editor.setLayer(id, changes, `Pin group "${l.name}" ${what}`);
  return pinLayer(editor, id) ?? null;
}

/** The group a new pin goes on (null = the first pin makes a "Pins" group). */
export function pinTargetLayer(editor: Editor): string | null {
  return vectorTargetLayer(editor, 'pins');
}
