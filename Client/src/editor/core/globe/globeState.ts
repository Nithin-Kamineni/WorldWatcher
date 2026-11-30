/** The editor's Flat | Globe switch (Plan/10 §4.5-4.6, GLB5/GLB6): per-editor UI state - never in
 * the document, never an undo step - plus the rules for switching:
 *
 *   - Only atlas maps with `canvas.projection === 'equirect'` have a globe (`globeAvailable`).
 *   - Switching to Globe centres on the flat view's centre, at about the same scale; the flat
 *     camera is remembered. Flat restores it; "Open flat view here" puts the flat camera on the
 *     globe's centre point at the globe's scale (`tangentCamera`).
 *   - Tools say whether they work on the globe (`Tool.globe`); picking any other tool by key, rail
 *     or palette switches to Flat first (`leaveGlobeFor`).
 *
 * The scene's globe view (editor/render/GlobeView.ts) installs a `GlobeSurface` for what needs the
 * GPU (screenshots, "texture is up to date"), the way `setScenePicker` works. No React, no Pixi. */
import type { Editor } from '../Editor';
import type { Tool } from '../tools/types';
import { GlobeCamera, clampLat, globeZoomForFlat, imageToLonLat, tangentCamera, GLOBE_MAX_LAT } from './globeMath';

export interface GlobeStats {
  shown: boolean;
  /** Globe texture size (0 until first shown). */
  textureWidth: number;
  textureHeight: number;
  /** Dirty texture tiles waiting to be drawn. */
  dirtyTiles: number;
  /** Texture tiles drawn so far / full redraws so far. */
  tilesDrawn: number;
  fullDraws: number;
  /** CPU ms of the last frame's texture work (draw + mipmaps). */
  lastUpdateMs: number;
  /** Max CPU ms of one frame's texture work since the last full draw. */
  maxUpdateMs: number;
  /** ms of the last full redraw (the switch cost). */
  lastFullMs: number;
  /** Pins drawn on the visible side. */
  pinsShown: number;
  /** ... of which under the Unexplored mask (drawn faded for the GM, GLB-S3). */
  pinsUnexplored?: number;
  bytes: number;
  /** Tool previews drawn on the globe (GLB-S3); null before the first build. */
  overlays?: GlobeOverlayStats | null;
}

/** What GlobeView's tool previews show (render/GlobeOverlays.ts). */
export interface GlobeOverlayStats {
  /** The stamp ghost is draped on the sphere and faces the viewer. */
  ghost: boolean;
  /** The lake tool's shoreline. */
  lake: boolean;
  /** The river tool's course. */
  river: boolean;
  /** The in-place label editor's caret / selection highlight. */
  labelCaret: boolean;
  labelSelection: boolean;
  /** Render-texture redraws of the ghost so far. */
  ghostRenders: number;
}

export interface GlobeSurface {
  /** Resolves once the globe texture reflects everything drawn so far. */
  settled(): Promise<void>;
  /** The globe as a PNG data URL (what is on screen, without the DOM chrome). */
  screenshot(): Promise<string>;
  stats(): GlobeStats;
}

export interface GlobeUiState {
  shown: boolean;
  readonly camera: GlobeCamera;
  /** The 15° graticule (equator brighter). */
  graticule: boolean;
  /** Day / night terminator and the atmosphere's lit side. */
  lighting: boolean;
  /** Bumped on every switch / option change (React chrome keys on it). */
  version: number;
  /** The flat camera when the globe was shown (Flat restores it). */
  savedFlat: { x: number; y: number; zoom: number } | null;
  /** Shown without a view size: the globe view centres on the flat view on its first frame. */
  pendingCentre: boolean;
}

const states = new WeakMap<Editor, GlobeUiState>();
const surfaces = new WeakMap<Editor, GlobeSurface>();
const listeners = new WeakMap<Editor, Set<() => void>>();

export function globeUi(editor: Editor): GlobeUiState {
  let s = states.get(editor);
  if (!s) {
    s = { shown: false, camera: new GlobeCamera(), graticule: true, lighting: true, version: 0, savedFlat: null, pendingCentre: false };
    states.set(editor, s);
  }
  return s;
}

/** Atlas maps made 2:1 equirectangular (Plan/10 §4.3). */
export function globeAvailable(editor: Pick<Editor, 'doc'>): boolean {
  return editor.doc.mode === 'atlas' && editor.doc.canvas.projection === 'equirect';
}

/** The globe is on screen (and the map still has one). */
export function globeShown(editor: Editor): boolean {
  return globeUi(editor).shown && globeAvailable(editor);
}

/** Canvas px of an image point in whichever view shows: the globe's projection (null on its far
 * side) or the flat camera. Popovers and in-place editors anchor through this (GLB-S1), never
 * through `editor.camera` alone - that is only the globe's tangent, right near its centre. */
export function imageToCanvas(editor: Editor, x: number, y: number): { x: number; y: number } | null {
  if (!globeShown(editor)) return editor.camera.worldToScreen({ x, y });
  const { width, height } = editor.doc.canvas;
  const hit = globeUi(editor).camera.imageToScreen(x, y, width, height);
  return hit.depth > 0.01 ? { x: hit.x, y: hit.y } : null;
}

/** Image px under a canvas point in whichever view shows (null off the globe). */
export function canvasToImage(editor: Editor, sx: number, sy: number): { x: number; y: number } | null {
  if (!globeShown(editor)) return editor.camera.screenToWorld({ x: sx, y: sy });
  const { width, height } = editor.doc.canvas;
  return globeUi(editor).camera.screenToImage(sx, sy, width, height);
}

/** Whether a tool works on the globe (Session 1: select, pan, pin, label). */
export function toolOnGlobe(tool: Pick<Tool, 'globe'> | undefined | null): boolean {
  return !!tool?.globe;
}

export function onGlobeChange(editor: Editor, fn: () => void): () => void {
  let set = listeners.get(editor);
  if (!set) listeners.set(editor, (set = new Set()));
  set.add(fn);
  return () => set!.delete(fn);
}

function changed(editor: Editor): void {
  const s = globeUi(editor);
  s.version++;
  for (const fn of listeners.get(editor) ?? []) fn();
  editor.emit();
}

/** Switch to the globe, centred on the flat view's centre at about its scale. `view` = the canvas
 * size in CSS px (null: the globe view centres on its first frame). `at` overrides the centre /
 * zoom. False when the map has no globe. */
export function showGlobe(editor: Editor, view: { width: number; height: number } | null, at?: { lon?: number; lat?: number; zoom?: number }): boolean {
  if (!globeAvailable(editor)) return false;
  const s = globeUi(editor);
  const cam = s.camera;
  if (!s.shown) {
    const c = editor.camera;
    s.savedFlat = { x: c.x, y: c.y, zoom: c.zoom };
    // No view size here (the top bar's switch): the globe view centres on its first frame.
    if (view && view.width > 0 && view.height > 0) centreGlobeOnFlat(editor, view);
    else s.pendingCentre = true;
  }
  if (at && (at.lon !== undefined || at.lat !== undefined || at.zoom !== undefined)) {
    s.pendingCentre = false;
    cam.lookAt(at.lon ?? cam.lon, at.lat ?? cam.lat, at.zoom ?? cam.zoom);
  }
  if (s.shown) return true;
  s.shown = true;
  changed(editor);
  return true;
}

/** Point the globe at the flat view's centre, at about the flat view's scale. Uses the flat camera
 * remembered by `showGlobe` when there is one. */
export function centreGlobeOnFlat(editor: Editor, view: { width: number; height: number }): void {
  const s = globeUi(editor);
  s.pendingCentre = false;
  const cam = s.camera;
  const { width: W, height: H } = editor.doc.canvas;
  const f = s.savedFlat ?? { x: editor.camera.x, y: editor.camera.y, zoom: editor.camera.zoom };
  cam.setViewport(view.width, view.height);
  const cx = (view.width / 2 - f.x) / f.zoom;
  const cy = (view.height / 2 - f.y) / f.zoom;
  const ll = imageToLonLat(cx, cy, W, H);
  cam.lookAt(ll.lon, clampLat(ll.lat, GLOBE_MAX_LAT), globeZoomForFlat(cam, f.zoom, H));
}

/** Back to the flat view. `here`: put the flat camera on the globe's centre point ("Open flat view
 * here"); otherwise restore the flat camera from before the globe. */
export function hideGlobe(editor: Editor, opts: { here?: boolean } = {}): void {
  const s = globeUi(editor);
  if (!s.shown) return;
  s.camera.stop();
  const { width: W, height: H } = editor.doc.canvas;
  if (opts.here) {
    const t = tangentCamera(s.camera, W, H);
    editor.camera.set(t.x, t.y, t.zoom);
  } else if (s.savedFlat) {
    editor.camera.set(s.savedFlat.x, s.savedFlat.y, s.savedFlat.zoom);
  }
  s.savedFlat = null;
  s.shown = false;
  changed(editor);
}

/** Alt+G / the top bar switch. Returns the new state (false = flat, also when no globe). */
export function toggleGlobe(editor: Editor, view: { width: number; height: number } | null): boolean {
  if (globeShown(editor)) {
    hideGlobe(editor);
    return false;
  }
  return showGlobe(editor, view);
}

export function setGlobeOptions(editor: Editor, opts: { graticule?: boolean; lighting?: boolean }): void {
  const s = globeUi(editor);
  let any = false;
  if (opts.graticule !== undefined && opts.graticule !== s.graticule) {
    s.graticule = opts.graticule;
    any = true;
  }
  if (opts.lighting !== undefined && opts.lighting !== s.lighting) {
    s.lighting = opts.lighting;
    any = true;
  }
  if (any) changed(editor);
}

/** Picking `tool` while the globe shows: a flat-only tool switches to Flat first (Plan/10 §4.6).
 * Returns true when it switched. */
export function leaveGlobeFor(editor: Editor, tool: Pick<Tool, 'globe'> | undefined): boolean {
  if (!tool || toolOnGlobe(tool) || !globeShown(editor)) return false;
  hideGlobe(editor);
  return true;
}

export function setGlobeSurface(editor: Editor, surface: GlobeSurface | null): void {
  if (surface) surfaces.set(editor, surface);
  else surfaces.delete(editor);
}

export function globeSurface(editor: Editor): GlobeSurface | null {
  return surfaces.get(editor) ?? null;
}
