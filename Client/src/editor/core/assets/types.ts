/** The stamp catalogue contract (Phase 4) - what the core, tools and renderers know about an
 * `editor_assets` row. The real catalogue (fetching `/api/editor-assets`, atlases, ranking) lives
 * in `assets/catalog.ts` + `api/resources/editorAssets.ts`; core code and tests only see this
 * interface, so a node test can use `StaticAssetCatalog`.
 *
 * Pure; no React, no Pixi. */

/** Source priority (Plan/05 §4.3, R2; Plan/09 §5.1): community WD packs, then the user's PNGs,
 * then the built-in Wonderdraft set, then generated, then (Phase 8) the asset bank's icons. Plan/09
 * added two kinds that lead in their own mode: `artpack` (imported Forgotten Adventures /
 * Dungeondraft packs, battlemap) and `symbols` (the CC0 / PD ink symbol bank, atlas). Lower rank
 * sorts first; `SOURCE_RANK` is the atlas order, `BATTLEMAP_SOURCE_RANK` (priority.ts) the other. */
export type AssetSourceKind = 'community' | 'custom' | 'wonderdraft' | 'generated' | 'bank' | 'artpack' | 'symbols';

export const SOURCE_RANK: Record<AssetSourceKind, number> = { symbols: 0, community: 1, custom: 2, wonderdraft: 3, generated: 4, artpack: 5, bank: 6 };

/** The ink symbol bank's sources (seed_symbol_bank.py); every other `bank:*` is the icon bank. */
export const SYMBOL_BANK_SOURCES: readonly string[] = ['bank:kma', 'bank:sanson-1688', 'bank:kenney', 'bank:wuggy'];

/** `editor_assets.source` -> kind. 'wd-pack:<name>' is a community pack, 'art-pack:<name>' /
 * 'dd-pack:<id>' an imported art pack, 'bank:kma' etc. the symbol bank, any other 'bank:<name>' the
 * asset bank (seed_asset_bank.py, e.g. 'bank:game-icons'). Mirrors the server's mapping
 * (routers/editor_assets.py). */
export function sourceKind(source: string): AssetSourceKind {
  if (source.startsWith('wd-pack:') || source === 'community') return 'community';
  if (source === 'custom') return 'custom';
  if (source === 'generated') return 'generated';
  if (source.startsWith('art-pack:') || source.startsWith('dd-pack:')) return 'artpack';
  if (SYMBOL_BANK_SOURCES.includes(source)) return 'symbols';
  if (source.startsWith('bank:') || source === 'bank') return 'bank';
  return 'wonderdraft';
}

/** Where a stamp's pixels are: a rect on an atlas page, or a whole single image. */
export type AssetImage =
  | {
      kind: 'atlas';
      /** URL of the atlas page PNG. */
      url: string;
      pageWidth: number;
      pageHeight: number;
      /** The trimmed sprite's rect on the page. */
      x: number;
      y: number;
      w: number;
      h: number;
      /** Where that rect sits inside the untrimmed source image (width x height). */
      trimX: number;
      trimY: number;
    }
  | { kind: 'single'; url: string };

export interface EditorAssetInfo {
  id: string;
  /** Raw `editor_assets.source`. */
  source: string;
  sourceKind: AssetSourceKind;
  kind: string; // 'stamp' | 'texture' | ...
  pack: string | null;
  set: string | null;
  category: string | null;
  name: string;
  tags: string[];
  /** Untrimmed source size, image px at scale 1. */
  width: number;
  height: number;
  /** Placement point as a fraction of width/height (trees sit on their trunk base). */
  anchorX: number;
  anchorY: number;
  defaultScale: number;
  /** Tinted by the ground colour / a tint (WD colorize). */
  paintable: boolean;
  /** 0..3 WD custom-colour mask channels. */
  customColours: number;
  /** WD draw mode ('sample_color', 'custom_colors', 'normal', ...), when known. */
  drawMode: string | null;
  image: AssetImage;
  /** The colour mask image for custom-colour assets (same layout as `image`), when there is one. */
  mask: AssetImage | null;
  isFavorite: boolean;
  /** Thumbnail URL for the browser grid. */
  thumbUrl: string;
  /** Phase 9 (ED8a 5): the licence credit line (CC BY icons from the asset bank). */
  credit?: string | null;
  /** Plan/09 ART1: the art style id (`raw_data.style`, mirrored as the tag `style:<id>`); styles.ts. */
  style?: string | null;
  /** Plan/09 ART2b: image px per grid square the art was drawn at (FA 200). On a battlemap a
   * placement scales by project pxPerSquare / this (objects/footprint.ts). */
  pxPerSquare?: number | null;
  /** Grid footprint like "2x1", when the art pack names one. */
  footprint?: string | null;
  /** Flat decals (a puddle, blood): placed on a battlemap without the layer's drop shadow. */
  noShadow?: boolean;
  /** Phase 9 custom brush tips (kind 'brush'): stroke settings. */
  brush?: { spacing: number; scatter: number; rotationJitter: number } | null;
  /** Plan/11 UI5: a deleted upload that a map still places (kept so it keeps drawing). */
  deleted?: boolean;
}

export interface AssetCatalog {
  get(id: string): EditorAssetInfo | undefined;
  /** Load metadata for ids not known yet (a document opened with stamps). Resolves when loaded;
   * unknown ids stay unknown (the renderer draws a placeholder). */
  ensure(ids: readonly string[]): Promise<void>;
  /** Called when entries were added or changed. */
  subscribe(cb: () => void): () => void;
}

/** In-memory catalogue (tests, automation fallbacks). */
export class StaticAssetCatalog implements AssetCatalog {
  private readonly byId = new Map<string, EditorAssetInfo>();
  private readonly subs = new Set<() => void>();
  constructor(rows: readonly EditorAssetInfo[] = []) {
    for (const r of rows) this.byId.set(r.id, r);
  }
  get(id: string): EditorAssetInfo | undefined {
    return this.byId.get(id);
  }
  ensure(): Promise<void> {
    return Promise.resolve();
  }
  add(rows: readonly EditorAssetInfo[]): void {
    for (const r of rows) this.byId.set(r.id, r);
    for (const s of this.subs) s();
  }
  all(): EditorAssetInfo[] {
    return [...this.byId.values()];
  }
  subscribe(cb: () => void): () => void {
    this.subs.add(cb);
    return () => this.subs.delete(cb);
  }
}

/** A minimal stamp for tests: 64x64, anchored bottom-centre. */
export function testAsset(id: string, over: Partial<EditorAssetInfo> = {}): EditorAssetInfo {
  return {
    id,
    source: 'wonderdraft',
    sourceKind: 'wonderdraft',
    kind: 'stamp',
    pack: 'default',
    set: 'test',
    category: 'trees',
    name: id,
    tags: [],
    width: 64,
    height: 64,
    anchorX: 0.5,
    anchorY: 1,
    defaultScale: 1,
    paintable: false,
    customColours: 0,
    drawMode: null,
    image: { kind: 'single', url: '' },
    mask: null,
    isFavorite: false,
    thumbUrl: '',
    ...over,
  };
}
