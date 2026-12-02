/** Atlas pins in the editor (Phase 8, Plan/05 §5.2). World space, in `EditorScene.overlaySlots.pins`
 * above the labels and overlays - and NEVER exported: pins are interactive UI on the published map
 * (the Atlas viewer draws them live), so `renderRegion` hides the slot like trace + measure.
 *
 *   - One Sprite per pin, in one Container per pin group (layer order; the group's visible /
 *     opacity), y-sorted inside it (southern pins over northern ones; z first). The texture is the
 *     marker for the pin's LOOK (group colour, glyph, linked / unlinked / missing, GM-only,
 *     selected) from `MarkerCache` - a handful of shared textures, so pins batch.
 *   - Constant SCREEN size: a sprite's scale is `size / zoom`, recomputed only when the zoom
 *     changes (a pan costs nothing); geometry is never regenerated.
 *   - Hover: the hovered pin eases up to 1.18x (and the selected one sits at 1.1x), and a name tag
 *     with the entity's LIVE name floats above it.
 *   - Incremental: `onVector('pins')` deltas mark the changed pins; a group's look, the link
 *     resolver's version and the pin tool's UI state are compared once per frame by identity /
 *     version. Keys on its own versions and `resolver.version`, never `editor.version`.
 *   - Unexplored (Plan/10 GLB-S3): a pin whose tip lies under the Unexplored mask (the player
 *     filter's own rule - `maskSampler`, mask >= 128) draws faded (`UNEXPLORED_PIN_ALPHA`), since
 *     players will not get it; the pin tool's ghost fades over the mask too. Resampled only when
 *     the mask store's version (or the pin) changes - one O(1) sample per pin, never per frame.
 *   - Context loss: `teardown` + `build` rebuild from the document; marker canvases are the CPU copy. */
import { Container, Graphics, Sprite, Text, type Application } from 'pixi.js';
import { PIN_MARKER_SCREEN_PX, pinGlyph, pinGroupStyle, pinShownAtTier, defaultPinGlyph, type PinItem } from '../core/document/pins';
import type { Layer } from '../core/document/types';
import type { VectorCollection, VectorDelta } from '../core/document/vector';
import { allLayers } from '../core/document/createDocument';
import type { Editor } from '../core/Editor';
import { PIN_TOOL_ID, pinDisplay, pinTargetLayer, pinUi } from '../core/atlas/pinActions';
import { editorLinkResolver } from '../core/atlas/editorLinks';
import { MARKER_ANCHOR, MARKER_TEX_PX, MARKER_UNITS, MarkerCache, type MarkerLook, type MarkerState } from './pinMarkers';
import { UNEXPLORED_LAYER_ID, findUnexploredLayer, maskSampler } from '../core/document/unexplored';

/** Opacity of a pin under the Unexplored mask (GM view: players won't see it). */
export const UNEXPLORED_PIN_ALPHA = 0.4;
const GHOST_ALPHA = 0.55;

/** A pin's name tag (flat: PinRenderer; globe: GlobeView), in screen px with its bottom centre at
 * (0, 0). */
export function createPinTag(): { c: Container; bg: Graphics; text: Text } {
  const bg = new Graphics();
  const text = new Text({ text: '', style: { fontFamily: 'Roboto, "Segoe UI", system-ui, sans-serif', fontSize: 13, fontWeight: '600', fill: '#ffffff', letterSpacing: 0.2 }, resolution: 3 });
  text.anchor.set(0.5, 1);
  text.position.set(0, -4);
  const c = new Container({ label: 'pin-name-tag' });
  c.addChild(bg, text);
  c.visible = false;
  return { c, bg, text };
}

/** Repaints the tag when its text / state changed since `lastLook`; returns the new look key. */
export function paintPinTag(tag: { bg: Graphics; text: Text }, d: { text: string; state: string }, lastLook: string): string {
  const look = `${d.text}|${d.state}`;
  if (look === lastLook) return look;
  const { bg, text } = tag;
  text.text = d.text;
  text.style.fill = d.state === 'missing' ? '#ff8a80' : d.state === 'unlinked' ? '#cfd8dc' : '#ffffff';
  text.style.fontStyle = d.state === 'ok' ? 'normal' : 'italic';
  const w = text.width + 16;
  const h = text.height + 8;
  bg.clear();
  bg.roundRect(-w / 2, -h, w, h, 7).fill({ color: 0x151a21, alpha: 0.88 }).stroke({ width: 1, color: d.state === 'missing' ? 0xd32f2f : 0xffffff, alpha: d.state === 'missing' ? 0.9 : 0.18 });
  return look;
}

/** Screen px from a pin's tip to the bottom of its name tag: above the marker's top (head top =
 * 22 units above the tip), scaled with the hover ease. */
export function pinTagAbovePx(k: number): number {
  return 22 * (PIN_MARKER_SCREEN_PX / 24) * k + 6;
}

/** Screen px of the whole marker texture (the teardrop is PIN_MARKER_SCREEN_PX of it). */
const SPRITE_SCREEN_PX = (MARKER_UNITS / 24) * PIN_MARKER_SCREEN_PX;
const HOVER_SCALE = 1.18;
const SELECTED_SCALE = 1.1;
/** Easing time constant (ms) of the hover scale. */
const EASE_MS = 70;

interface Node {
  pin: PinItem;
  sprite: Sprite;
  lookKey: string;
  /** Current / target scale factor (hover / selection). */
  k: number;
  target: number;
  /** The tip is under the Unexplored mask (drawn faded). */
  unexplored: boolean;
}

interface GroupView {
  layer: Layer;
  root: Container;
}

export class PinRenderer {
  readonly editor: Editor;
  container: Container = new Container({ label: 'ww-pins' });
  private app: Application | null = null;
  private readonly markers = new MarkerCache();
  private groups = new Map<string, GroupView>();
  private nodes = new Map<string, Node>();
  private ghost: Sprite | null = null;
  private tag: Container | null = null;
  private tagBg: Graphics | null = null;
  private tagText: Text | null = null;
  private tagFor = '';
  private tagLook = '';
  private dirty = new Set<string>();
  private all = true;
  private lastGroupsKey = '';
  private lastZoom = -1;
  private lastResolverVersion = -1;
  private lastUiVersion = -1;
  private lastGhostKey = '';
  /** The Unexplored mask the pins were last sampled against (store identity + version). */
  private maskStore: unknown = null;
  private maskVersion = -1;
  private sampler: ((x: number, y: number) => boolean) | null = null;
  private maskGroups: unknown = null;
  private maskLayer = false;
  private fadedCount = 0;
  private animating = new Set<Node>();
  private lastFrame = 0;
  private readonly unsub: () => void;

  constructor(editor: Editor) {
    this.editor = editor;
    this.unsub = editor.onVector((coll, delta) => this.onDelta(coll, delta));
  }

  // ---------------------------------------------------------------------------- lifecycle

  build(app: Application, slot: Container): void {
    this.app = app;
    this.container = new Container({ label: 'ww-pins' });
    slot.addChild(this.container);
    this.groups.clear();
    this.nodes.clear();
    this.animating.clear();
    this.ghost = new Sprite();
    this.ghost.anchor.set(MARKER_ANCHOR.x, MARKER_ANCHOR.y);
    this.ghost.alpha = GHOST_ALPHA;
    this.ghost.visible = false;
    const tag = createPinTag();
    this.tagBg = tag.bg;
    this.tagText = tag.text;
    this.tag = tag.c;
    this.tagFor = '#';
    this.tagLook = '';
    this.all = true;
    this.lastGroupsKey = '';
    this.lastZoom = -1;
    this.lastResolverVersion = -1;
    this.lastUiVersion = -1;
    this.lastGhostKey = '';
    this.maskStore = null;
    this.maskVersion = -1;
    this.fadedCount = 0;
    this.update();
  }

  teardown(): void {
    this.container.destroy({ children: true });
    this.groups.clear();
    this.nodes.clear();
    this.fadedCount = 0;
    this.animating.clear();
    this.ghost = null;
    this.tag = null;
    this.tagBg = null;
    this.tagText = null;
    this.markers.dropTextures();
    this.app = null;
  }

  dispose(): void {
    this.unsub();
  }

  /** The scene reflects the document (pixel tests). Markers are drawn synchronously. */
  async settled(): Promise<void> {
    this.update();
    await new Promise((r) => setTimeout(r, 0));
    this.update();
  }

  get count(): number {
    return this.nodes.size;
  }

  /** Pins drawn faded because they lie under the Unexplored mask. */
  get unexploredCount(): number {
    return this.fadedCount;
  }

  // ---------------------------------------------------------------------------- deltas

  private onDelta(coll: VectorCollection | null, delta: VectorDelta | null): void {
    if (coll === null || delta === null) {
      this.all = true;
      return;
    }
    if (coll !== 'pins') return;
    for (const id of delta.remove) this.dirty.add(id);
    for (const it of delta.put) this.dirty.add(it.id);
  }

  // ---------------------------------------------------------------------------- frame

  update(): void {
    if (!this.app) return;
    const ed = this.editor;
    const zoom = ed.camera.zoom;
    this.syncGroups();
    const rv = editorLinkResolver(ed)?.version ?? 0;
    const ui = pinUi(ed);
    if (rv !== this.lastResolverVersion) {
      this.lastResolverVersion = rv;
      // Names / missing flags may have changed: re-look every linked pin (a texture swap at most).
      for (const n of this.nodes.values()) if (n.pin.link) this.dirty.add(n.pin.id);
      this.tagFor = '#'; // force a re-sync (even to hidden)
    }
    if (this.all) {
      this.all = false;
      this.dirty.clear();
      for (const n of this.nodes.values()) n.sprite.destroy();
      this.nodes.clear();
      this.fadedCount = 0;
      this.animating.clear();
      for (const p of ed.doc.pins) this.dirty.add(p.id);
    }
    if (ui.version !== this.lastUiVersion) {
      this.lastUiVersion = ui.version;
      // Selection / hover changed: those pins' looks and target scales.
      for (const n of this.nodes.values()) {
        const t = this.targetFor(n.pin.id);
        if (t !== n.target || (n.pin.id === ui.selected) !== n.lookKey.endsWith('|1')) this.dirty.add(n.pin.id);
      }
      this.tagFor = '#'; // force a re-sync (even to hidden)
    }
    this.syncMask();
    let zoomChanged = false;
    if (zoom !== this.lastZoom) {
      this.lastZoom = zoom;
      zoomChanged = true;
    }
    if (this.dirty.size) {
      const byId = new Map<string, PinItem>();
      for (const p of ed.doc.pins) if (this.dirty.has(p.id)) byId.set(p.id, p);
      for (const id of this.dirty) this.syncPin(id, byId.get(id));
      this.dirty.clear();
    }
    if (zoomChanged) for (const n of this.nodes.values()) this.applyScale(n);
    this.animate();
    this.syncGhost();
    this.syncTag(zoomChanged);
  }

  /** Re-sample every pin when the Unexplored mask changed (a stroke, undo, a new / removed layer).
   * The flags of pins synced later this frame are set in `syncPin`. */
  private syncMask(): void {
    const ed = this.editor;
    if (ed.doc.groups !== this.maskGroups) {
      this.maskGroups = ed.doc.groups;
      this.maskLayer = !!findUnexploredLayer(ed.doc);
    }
    const store = this.maskLayer ? (ed.raster.get(UNEXPLORED_LAYER_ID) ?? null) : null;
    const version = store ? store.version : -1;
    if (store === this.maskStore && version === this.maskVersion) return;
    this.maskStore = store;
    this.maskVersion = version;
    this.sampler = store ? maskSampler(store) : null;
    for (const n of this.nodes.values()) this.applyUnexplored(n);
    this.lastGhostKey = ''; // the ghost fades over the mask too
  }

  private applyUnexplored(n: Node): void {
    const under = !!this.sampler && this.sampler(n.pin.x, n.pin.y);
    if (under !== n.unexplored) {
      n.unexplored = under;
      this.fadedCount += under ? 1 : -1;
    }
    n.sprite.alpha = under ? UNEXPLORED_PIN_ALPHA : 1;
  }

  private targetFor(id: string): number {
    const ui = pinUi(this.editor);
    return ui.hover === id ? HOVER_SCALE : ui.selected === id ? SELECTED_SCALE : 1;
  }

  private syncGroups(): void {
    const layers = allLayers(this.editor.doc).filter((l) => l.kind === 'pins');
    const key = layers.map((l) => `${l.id}:${l.visible}:${l.opacity}:${l.gmOnly}:${String(l.params.colour)}:${String(l.params.glyph)}:${String(l.params.showFromTier)}`).join('|');
    if (key === this.lastGroupsKey) return;
    this.lastGroupsKey = key;
    const wanted = new Set(layers.map((l) => l.id));
    for (const [id, g] of this.groups) {
      if (wanted.has(id)) continue;
      g.root.destroy({ children: true });
      this.groups.delete(id);
      for (const [pid, n] of this.nodes) {
        if (n.pin.layer !== id) continue;
        if (n.unexplored) this.fadedCount--;
        this.nodes.delete(pid);
      }
    }
    layers.forEach((layer, i) => {
      let g = this.groups.get(layer.id);
      if (!g) {
        g = { layer, root: new Container({ label: `pins:${layer.id}`, sortableChildren: true }) };
        this.groups.set(layer.id, g);
        this.container.addChild(g.root);
      }
      const lookChanged = g.layer.gmOnly !== layer.gmOnly || g.layer.params.colour !== layer.params.colour || g.layer.params.glyph !== layer.params.glyph || g.layer.params.showFromTier !== layer.params.showFromTier;
      g.layer = layer;
      g.root.visible = layer.visible;
      g.root.alpha = layer.opacity;
      this.container.setChildIndex(g.root, i);
      if (lookChanged) for (const p of this.editor.doc.pins) if (p.layer === layer.id) this.dirty.add(p.id);
    });
    // New groups may hold pins drawn nowhere yet.
    for (const p of this.editor.doc.pins) if (!this.nodes.has(p.id) && this.groups.has(p.layer)) this.dirty.add(p.id);
  }

  private lookOf(pin: PinItem, layer: Layer): MarkerLook {
    const d = pinDisplay(this.editor, pin);
    const state: MarkerState = d.state === 'unlinked' ? 'unlinked' : d.state === 'missing' ? 'missing' : 'ok';
    return { colour: pinGroupStyle(layer).colour, glyph: pinGlyph(pin, layer), state, gm: !!pin.gmOnly || layer.gmOnly, selected: pinUi(this.editor).selected === pin.id };
  }

  private syncPin(id: string, pin: PinItem | undefined): void {
    let n = this.nodes.get(id);
    const g = pin ? this.groups.get(pin.layer) : undefined;
    if (!pin || !g) {
      if (n) {
        if (n.unexplored) this.fadedCount--;
        n.sprite.destroy();
        this.nodes.delete(id);
        this.animating.delete(n);
      }
      return;
    }
    const look = this.lookOf(pin, g.layer);
    const tex = this.markers.texture(look);
    if (!n) {
      const sprite = new Sprite(tex);
      sprite.anchor.set(MARKER_ANCHOR.x, MARKER_ANCHOR.y);
      sprite.label = `pin:${id}`;
      const target = this.targetFor(id);
      n = { pin, sprite, lookKey: '', k: target, target, unexplored: false };
      this.nodes.set(id, n);
    }
    if (n.sprite.parent !== g.root) g.root.addChild(n.sprite);
    n.pin = pin;
    n.sprite.texture = tex;
    n.lookKey = `${look.colour}|${look.glyph}|${look.state}|${look.gm ? 1 : 0}|${look.selected ? 1 : 0}`;
    n.sprite.position.set(pin.x, pin.y);
    // Plan 12 S6: the group's `showFromTier` thins finer landmarks (re-synced when it changes).
    n.sprite.visible = pinShownAtTier(pin, g.layer);
    this.applyUnexplored(n);
    // y-sort inside the group (z first); zIndex sorting is stable, ties keep insertion order.
    n.sprite.zIndex = (pin.z ?? 0) * 1e6 + pin.y;
    const target = this.targetFor(id);
    if (target !== n.target) {
      n.target = target;
      this.animating.add(n);
    }
    this.applyScale(n);
  }

  private applyScale(n: Node): void {
    const s = (SPRITE_SCREEN_PX / MARKER_TEX_PX / Math.max(1e-6, this.editor.camera.zoom)) * n.k;
    n.sprite.scale.set(s);
  }

  private animate(): void {
    const now = performance.now();
    const dt = this.lastFrame ? Math.min(100, now - this.lastFrame) : 16;
    this.lastFrame = now;
    if (!this.animating.size) return;
    const a = 1 - Math.exp(-dt / EASE_MS);
    for (const n of this.animating) {
      if (n.sprite.destroyed) {
        this.animating.delete(n);
        continue;
      }
      n.k += (n.target - n.k) * a;
      if (Math.abs(n.target - n.k) < 0.002) {
        n.k = n.target;
        this.animating.delete(n);
      }
      this.applyScale(n);
    }
  }

  private syncGhost(): void {
    const ghost = this.ghost;
    if (!ghost) return;
    const ed = this.editor;
    const ui = pinUi(ed);
    const at = ed.activeToolId === PIN_TOOL_ID ? ui.ghost : null;
    const layerId = at ? pinTargetLayer(ed) : null;
    const layer = layerId ? allLayers(ed.doc).find((l) => l.id === layerId) : undefined;
    const under = !!at && !!this.sampler && this.sampler(at.x, at.y);
    const key = at ? `${at.x},${at.y}|${ed.camera.zoom}|${layerId}|${String(layer?.params.colour)}|${String(layer?.params.glyph)}|${under ? 1 : 0}` : '';
    if (key === this.lastGhostKey) return;
    this.lastGhostKey = key;
    if (!at) {
      ghost.visible = false;
      return;
    }
    if (ghost.parent !== this.container) this.container.addChild(ghost);
    else this.container.setChildIndex(ghost, this.container.children.length - 1);
    const style = pinGroupStyle(layer);
    const glyph = style.glyph !== 'pin' ? style.glyph : defaultPinGlyph(undefined);
    ghost.texture = this.markers.texture({ colour: style.colour, glyph, state: 'ok', gm: !!layer?.gmOnly, selected: false });
    ghost.position.set(at.x, at.y);
    ghost.scale.set(SPRITE_SCREEN_PX / MARKER_TEX_PX / Math.max(1e-6, ed.camera.zoom));
    ghost.alpha = under ? GHOST_ALPHA * UNEXPLORED_PIN_ALPHA * 1.5 : GHOST_ALPHA;
    ghost.visible = true;
  }

  private syncTag(zoomChanged: boolean): void {
    const tag = this.tag;
    const text = this.tagText;
    const bg = this.tagBg;
    if (!tag || !text || !bg) return;
    const ed = this.editor;
    const ui = pinUi(ed);
    const id = ui.hover ?? (ed.activeToolId === PIN_TOOL_ID ? ui.selected : null);
    const n = id ? this.nodes.get(id) : undefined;
    const visible = !!n && !!n.sprite.parent?.visible;
    const key = visible ? `${id}|${n!.pin.x},${n!.pin.y}|${n!.k.toFixed(3)}|${this.lastResolverVersion}` : '';
    if (key === this.tagFor && !zoomChanged) return;
    this.tagFor = key;
    if (!visible || !n) {
      tag.visible = false;
      return;
    }
    if (tag.parent !== this.container) this.container.addChild(tag);
    else this.container.setChildIndex(tag, this.container.children.length - 1);
    const d = pinDisplay(ed, n.pin);
    this.tagLook = paintPinTag({ bg, text }, d, this.tagLook);
    const zoom = Math.max(1e-6, ed.camera.zoom);
    tag.position.set(n.pin.x, n.pin.y - pinTagAbovePx(n.k) / zoom);
    tag.scale.set(1 / zoom);
    tag.visible = true;
  }

  /** The pin whose name tag shows (hover, else the pin tool's selection) with its tip, hover scale
   * factor and display - the Globe view draws the same tag at the projected point (GLB-S1). */
  tagTarget(): { id: string; x: number; y: number; k: number; display: ReturnType<typeof pinDisplay> } | null {
    const ed = this.editor;
    const ui = pinUi(ed);
    const id = ui.hover ?? (ed.activeToolId === PIN_TOOL_ID ? ui.selected : null);
    const n = id ? this.nodes.get(id) : undefined;
    if (!id || !n || !n.sprite.parent?.visible) return null;
    return { id, x: n.pin.x, y: n.pin.y, k: n.k, display: pinDisplay(ed, n.pin) };
  }

  /** Plan 12 S4 (EditorScene.layerContainerSources): a pin group's container, so the map views
   * can hide it at render time (the globe skips markers of a hidden group too). */
  containersFor(layerId: string): Container[] {
    const g = this.groups.get(layerId);
    return g ? [g.root] : [];
  }

  /** Plan/10 globe view (render/GlobeView.ts): every marker as drawn - pins of visible groups and
   * the pin tool's ghost - with its image-px tip, texture, hover / selection scale factor and
   * alpha (the group's opacity x the pin's own - faded under the Unexplored mask, `unexplored`).
   * The globe projects them itself (constant screen size, hidden on the far side). */
  forEachMarker(fn: (x: number, y: number, sprite: Sprite, k: number, alpha: number, unexplored: boolean) => void): void {
    for (const n of this.nodes.values()) {
      const group = n.sprite.parent;
      if (!group || !group.visible || n.sprite.destroyed || !n.sprite.visible) continue;
      fn(n.pin.x, n.pin.y, n.sprite, n.k, group.alpha * n.sprite.alpha, n.unexplored);
    }
    const g = this.ghost;
    if (g && g.visible && !g.destroyed) fn(g.position.x, g.position.y, g, 1, g.alpha, false);
  }

  /** Export / pixel tests: nothing of the pin UI in a region render (the slot is hidden anyway). */
  beginRegionRender(): () => void {
    const v = this.container.visible;
    this.container.visible = false;
    return () => {
      if (!this.container.destroyed) this.container.visible = v;
    };
  }
}
