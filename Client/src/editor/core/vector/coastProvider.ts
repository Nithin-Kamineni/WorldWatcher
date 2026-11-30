/** Where coast snapping gets its coastline (Phase 5). The scene installs a provider that reads
 * the live distance field back from the GPU (`EditorScene.fieldReadback`, or the CPU worker's
 * copy) - the same field the coast is drawn from - the way `setScenePicker` installs the
 * eyedropper. Without one (node tests, automation before a canvas exists) the field is computed
 * on the CPU from the land mask with the TS jump-flooding reference (engine/jfa.ts), which is what
 * the GPU field is tested against.
 *
 * Readback happens ON DEMAND only (Shift held / a snapped point placed / a coast-snapped command),
 * never per frame, and the traced contours are cached per land version. Battlemaps (no land) and
 * a blank map have no coast: snapping then does nothing. Core: no Pixi. */
import { coverageFromTiles, jfaField } from '../../../engine/jfa';
import type { Editor } from '../Editor';
import { coastContours, type CoastContours, type CoastField } from './coastSnap';

/** Land mask px per field texel (the mask is 1:2, the field 1:4) - as EditorScene. */
const FIELD_FACTOR = 2;
const WORLD_PER_TEXEL = 4;

export interface CoastFieldProvider {
  /** The field as signed world px (+ = sea), or null when there isn't one (yet). */
  read(): Promise<CoastField | null>;
}

interface CacheState {
  provider: CoastFieldProvider | null;
  landVersion: number;
  contours: CoastContours | null;
  loading: Promise<CoastContours | null> | null;
  loadingVersion: number;
  /** Last load's timing (ms): readback + trace. */
  lastMs: number;
}

const states = new WeakMap<object, CacheState>();

function state(editor: object): CacheState {
  let s = states.get(editor);
  if (!s) {
    s = { provider: null, landVersion: -1, contours: null, loading: null, loadingVersion: -1, lastMs: 0 };
    states.set(editor, s);
  }
  return s;
}

/** EditorScene installs (and on dispose removes) the GPU-backed provider. */
export function setCoastFieldProvider(editor: object, provider: CoastFieldProvider | null): void {
  const s = state(editor);
  s.provider = provider;
  s.contours = null;
  s.landVersion = -1;
  s.loading = null;
}

function landVersion(editor: Editor): number {
  if (editor.doc.mode !== 'atlas') return -2;
  const v = editor.raster.get('land')?.version ?? -2;
  // Plan/10 GLB-S3: flipping a map to a globe (no land edit) traces a different, wrapped coast.
  return v < 0 ? v : v * 2 + (editor.doc.canvas.projection === 'equirect' ? 1 : 0);
}

/** A globe map's field wraps: the period in field texels (as EditorScene.fieldWrapX); 0 = flat. */
export function coastWrapTexels(editor: Editor, fieldWidth: number): number {
  const c = editor.doc.canvas;
  return c.projection === 'equirect' ? Math.min(fieldWidth, Math.round(c.width / WORLD_PER_TEXEL)) : 0;
}

/** CPU field from the land mask (TS JFA, the GPU field's reference). */
export function cpuCoastField(editor: Editor): CoastField | null {
  if (editor.doc.mode !== 'atlas') return null;
  const land = editor.raster.get('land');
  if (!land || land.tileCount === 0) return null;
  const width = (land.tilesX * land.tileSize) / FIELD_FACTOR;
  const height = (land.tilesY * land.tileSize) / FIELD_FACTOR;
  const grid = { cover: new Uint8Array(width * height), width, height };
  coverageFromTiles(land, grid, land.tileSize, FIELD_FACTOR);
  const wrapX = coastWrapTexels(editor, width);
  const field: CoastField = { data: jfaField(grid, WORLD_PER_TEXEL, wrapX).field, width, height, worldPerTexel: WORLD_PER_TEXEL };
  if (wrapX) field.wrapX = wrapX;
  return field;
}

/** The cached coastline when it matches the current land, else null (call `loadCoast`). */
export function coastIfReady(editor: Editor): CoastContours | null {
  const s = state(editor);
  return s.contours && s.landVersion === landVersion(editor) ? s.contours : null;
}

/** The coastline for the current land (cached per land version). Null on a battlemap / no land. */
export function loadCoast(editor: Editor): Promise<CoastContours | null> {
  const s = state(editor);
  const v = landVersion(editor);
  if (v === -2) return Promise.resolve(null);
  if (s.contours && s.landVersion === v) return Promise.resolve(s.contours);
  if (s.loading && s.loadingVersion === v) return s.loading;
  const provider = s.provider;
  const t0 = performance.now();
  const token = {};
  (s as CacheState & { token?: object }).token = token;
  const p: Promise<CoastContours | null> = (async () => {
    let field: CoastField | null = null;
    try {
      field = provider ? await provider.read() : null;
    } catch {
      field = null;
    }
    field ??= cpuCoastField(editor);
    const cc = field ? coastContours(field) : null;
    if ((s as CacheState & { token?: object }).token === token) {
      s.contours = cc;
      s.landVersion = v;
      s.loading = null;
      s.lastMs = performance.now() - t0;
    }
    return cc;
  })();
  s.loading = p;
  s.loadingVersion = v;
  return p;
}

/** ms the last coastline load took (readback + marching squares), for the perf report. */
export function lastCoastLoadMs(editor: Editor): number {
  return state(editor).lastMs;
}
