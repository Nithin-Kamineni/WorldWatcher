/** `doc.parent`: a child map's link to the map it is part of (Phase 8 detail maps, extended by
 * Plan 12 S5 "Part of my world").
 *
 *   - `projectId` + `rect`: the parent and the child's bounding box in the PARENT's image px (what
 *     the breadcrumb, the outline on the parent and the server's blackout check read). For a
 *     framed child the box may reach outside the parent's width across the date line.
 *   - `frame`: on a globe parent, the re-centred projection (atlas/geoFrame.ts); absent = the old
 *     axis-aligned crop (flat parents, and every detail map made before S5).
 *   - `mode` / `kind`: how the child was made (resample / refine / context) and what it is
 *     (continent ... town), from the scale ladder (atlas/scaleLadder.ts).
 *   - `context`: what a From-context child took from the parent at its spot (atlas/siteContext).
 *   - `sync`: the 3-way merge base for edits flowing down and up (atlas/parentSync.ts) - the
 *     parent revision last synced with and, per raster store and tile, the hash of the tile the
 *     child got from the parent then; per copied vector item, a hash of it as it came down.
 *   - `pushUp`: child edits go up the chain on save (default ON, the user's call); false leaves
 *     only the manual "Push to parent".
 *
 * Unknown keys are dropped; every field but projectId and rect is optional. Pure. */
import type { GlobeFrame } from '../atlas/geoFrame';
import type { ChildMode, RungId } from '../atlas/scaleLadder';

export interface ParentSyncBase {
  /** The parent's `map_projects.revision` at the last pull / push. */
  revision: number;
  /** rasterId -> child tile key (string) -> hash of the CHILD's tile right after the last sync
   * (empty tile = no entry). Differs from the live tile = the child edited it since. */
  tiles: Record<string, Record<string, string>>;
  /** rasterId -> child tile key -> hash of what the PARENT resampled into that tile at the last
   * sync. Differs from a fresh resample = the parent was edited there since. */
  parentTiles: Record<string, Record<string, string>>;
  /** Copied vector item id -> hash of the item as the child got it (parentSync.itemHash). */
  items: Record<string, string>;
  /** ISO time of the last sync. */
  at?: string;
}

export interface ParentLink {
  projectId: string;
  rect: { x: number; y: number; width: number; height: number };
  frame?: GlobeFrame;
  mode?: ChildMode;
  kind?: RungId;
  context?: Record<string, unknown>;
  sync?: ParentSyncBase;
  pushUp?: boolean;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const fin = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d);

function normalizeFrame(v: unknown): GlobeFrame | undefined {
  if (!isObj(v) || v.kind !== 'globe') return undefined;
  const f: GlobeFrame = {
    kind: 'globe',
    lat0: fin(v.lat0, 0),
    lon0: fin(v.lon0, 0),
    kmPerPx: fin(v.kmPerPx, 0),
    parentWidth: fin(v.parentWidth, 0),
    parentHeight: fin(v.parentHeight, 0),
    equatorKm: fin(v.equatorKm, 0),
    childWidth: fin(v.childWidth, 0),
    childHeight: fin(v.childHeight, 0),
  };
  return f.kmPerPx > 0 && f.parentWidth > 0 && f.parentHeight > 0 && f.equatorKm > 0 && f.childWidth > 0 && f.childHeight > 0 ? f : undefined;
}

function strMap(v: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (isObj(v)) for (const [k, s] of Object.entries(v)) if (typeof s === 'string') out[k] = s;
  return out;
}

function normalizeSync(v: unknown): ParentSyncBase | undefined {
  if (!isObj(v)) return undefined;
  const nested = (src: unknown) => {
    const out: Record<string, Record<string, string>> = {};
    if (isObj(src)) for (const [rid, m] of Object.entries(src)) out[rid] = strMap(m);
    return out;
  };
  return { revision: fin(v.revision, 0), tiles: nested(v.tiles), parentTiles: nested(v.parentTiles), items: strMap(v.items), ...(typeof v.at === 'string' ? { at: v.at } : {}) };
}

const MODES = new Set(['resample', 'refine', 'context']);
const KINDS = new Set(['world', 'continent', 'kingdom', 'province', 'city', 'town']);

export function normalizeParentLink(v: unknown): ParentLink | undefined {
  if (!isObj(v) || typeof v.projectId !== 'string' || !isObj(v.rect)) return undefined;
  const out: ParentLink = {
    projectId: v.projectId,
    rect: { x: fin(v.rect.x, 0), y: fin(v.rect.y, 0), width: fin(v.rect.width, 0), height: fin(v.rect.height, 0) },
  };
  const frame = normalizeFrame(v.frame);
  if (frame) out.frame = frame;
  if (typeof v.mode === 'string' && MODES.has(v.mode)) out.mode = v.mode as ChildMode;
  if (typeof v.kind === 'string' && KINDS.has(v.kind)) out.kind = v.kind as RungId;
  if (isObj(v.context)) out.context = JSON.parse(JSON.stringify(v.context)) as Record<string, unknown>;
  const sync = normalizeSync(v.sync);
  if (sync) out.sync = sync;
  if (typeof v.pushUp === 'boolean') out.pushUp = v.pushUp;
  return out;
}

/** Push-up is on unless the map says otherwise. */
export const pushUpEnabled = (link: ParentLink | undefined): boolean => !!link && link.pushUp !== false;
