/** Render keys (Phase 8 publish, `Server/app/services/map_publish.py`): a short hash of everything
 * in a document that changes the PICTURE an export renders - and nothing that doesn't.
 *
 * Publishing an atlas map renders it (twice, with a GM-only layer). Leaving the editor publishes
 * when "the document changed since the last publish" - but the bulk of atlas work is pins, which
 * are a live overlay and never in a render, and every pin edit bumps the project revision. So
 * the editor compares RENDER KEYS, not revisions: an unchanged key means "stamp the newer
 * revision as published" (cheap, `POST /map-projects/{id}/publish/stamp`), a changed one means
 * render.
 *
 * Left out: pins and `pins` layers, layer names / lock / collapse, trace images (never exported),
 * walls / doors / lights, `raw`, `parent`, `schemaVersion`. The GM key ignores `gmOnly` flags
 * (they don't change the GM picture); the player key leaves out every GM-only layer and what is
 * on it - exactly what the player render hides (`editor/io/publisher.ts`).
 *
 * Cheap enough to run after every save: items are hashed once per object IDENTITY (the document
 * is structurally shared, so an edit re-hashes only the items it touched), sets combine
 * order-independently, and each collection's per-layer result is cached per array identity -
 * a pin edit re-hashes nothing. Keys are compared only with keys made by this same function, so
 * the format may change (bump the `rk1` prefix) at the cost of one re-render per map.
 *
 * Canonical (sorted-key) JSON per item: the server's JSONB reorders object keys, and a reloaded
 * document must key the same as the one that was published. Pure; `renderKey.test.ts`. */
import { rasterOwner } from '../document/rasterIds';
import type { Layer, MapProjectDoc, TileRef } from '../document/types';

type Pair = readonly [number, number];

/** cyrb53-style string hash as two 32-bit halves. */
export function hashString(s: string, seed = 0): Pair {
  let h1 = 0xdeadbeef ^ seed;
  let h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return [h1 >>> 0, h2 >>> 0];
}

/** JSON with object keys sorted at every level (arrays keep their order). */
export function canonicalJson(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v) ?? 'null';
  if (Array.isArray(v)) return `[${v.map((x) => (x === undefined ? 'null' : canonicalJson(x))).join(',')}]`;
  const o = v as Record<string, unknown>;
  const keys = Object.keys(o)
    .filter((k) => o[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`).join(',')}}`;
}

const itemHashes = new WeakMap<object, Pair>();

function hashItem(o: object): Pair {
  let h = itemHashes.get(o);
  if (!h) {
    h = hashString(canonicalJson(o));
    itemHashes.set(o, h);
  }
  return h;
}

const hex = (n: number) => n.toString(16).padStart(8, '0');

/** Order-independent set accumulator (items are unordered sets everywhere in the document). */
class SetAcc {
  a = 0;
  b = 0;
  x = 0;
  n = 0;
  add([h1, h2]: Pair): void {
    this.a = (this.a + h1) >>> 0;
    this.b = (this.b + h2) >>> 0;
    this.x = (this.x ^ Math.imul(h1, 0x9e3779b1)) >>> 0;
    this.n++;
  }
  toString(): string {
    return `${this.n}.${hex(this.a)}${hex(this.b)}${hex(this.x)}`;
  }
}

/** Per-layer set hashes of one collection, cached per array identity. */
const byLayerCache = new WeakMap<readonly object[], Map<string, string>>();

function perLayer<T extends object>(items: readonly T[], layerOf: (it: T) => string, keep: (it: T) => boolean = () => true): Map<string, string> {
  let out = byLayerCache.get(items);
  if (out) return out;
  const acc = new Map<string, SetAcc>();
  for (const it of items) {
    if (!keep(it)) continue;
    const layer = layerOf(it);
    let a = acc.get(layer);
    if (!a) acc.set(layer, (a = new SetAcc()));
    a.add(hashItem(it));
  }
  out = new Map([...acc].map(([k, v]) => [k, v.toString()]));
  byLayerCache.set(items, out);
  return out;
}

const byLayer = (it: { layer: string }) => it.layer;
const notTrace = (it: { kind?: string }) => it.kind !== 'trace';
const tileOwner = (t: TileRef) => rasterOwner(t.layer);

function setHashOf(items: readonly object[] | undefined): string {
  if (!items?.length) return '';
  let s = byLayerCache.get(items)?.get('*');
  if (s !== undefined) return s;
  const acc = new SetAcc();
  for (const it of items) acc.add(hashItem(it));
  s = acc.toString();
  byLayerCache.set(items, new Map([['*', s]]));
  return s;
}

function layerMeta(l: Layer, withGmOnly: boolean): string {
  const { name: _n, locked: _l, gmOnly, ...rest } = l;
  return canonicalJson(withGmOnly ? { ...rest, gmOnly } : rest);
}

export interface RenderKeys {
  /** What the GM render shows. */
  gm: string;
  /** What the player render shows (GM-only layers and everything on them left out). */
  player: string;
  /** Any GM-only layer that can draw something (a GM-only pin group draws nothing in a render),
   * or an Unexplored layer hiding anything (Plan/10): true = the player render differs from the
   * GM render and needs a pass of its own. */
  split: boolean;
}

/** Layers whose content a render hides from players (GM-only, excluding pin groups - pins are
 * never rendered at all). */
export function gmOnlyRenderedLayerIds(doc: Pick<MapProjectDoc, 'groups'>): Set<string> {
  const out = new Set<string>();
  for (const g of doc.groups) for (const l of g.layers) if (l.gmOnly && l.kind !== 'pins' && l.kind !== 'unexplored') out.add(l.id);
  return out;
}

/** Plan/10 GLB2: what of the Unexplored layer changes the PLAYER picture (the GM render leaves it
 * out entirely): its look - not the GM's veil, name or eye toggle - and its mask tiles. */
function unexploredPart(l: Layer, tiles: string): string {
  const { gmOpacity: _g, ...look } = l.params as Record<string, unknown>;
  return `unexplored=${canonicalJson(look)}:${tiles}`;
}

export function renderKeys(doc: MapProjectDoc): RenderKeys {
  const base = canonicalJson({
    mode: doc.mode,
    canvas: doc.canvas,
    themeId: doc.themeId,
    themeOverrides: doc.themeOverrides,
    background: doc.background,
    labelPresets: doc.labelPresets ?? null,
  });
  const tiles = perLayer(doc.raster?.tiles ?? [], tileOwner);
  const colls = [
    perLayer(doc.paths ?? [], byLayer),
    perLayer(doc.shapes ?? [], byLayer),
    perLayer(doc.regions ?? [], byLayer),
    perLayer(doc.labels ?? [], byLayer),
    perLayer(doc.overlays ?? [], byLayer, notTrace),
  ];
  const gmParts: string[] = [base];
  const plParts: string[] = [base];
  const hidden = gmOnlyRenderedLayerIds(doc);
  let hasHidden = false;
  for (const g of doc.groups) {
    gmParts.push(`#${g.id}`);
    plParts.push(`#${g.id}`);
    for (const l of g.layers) {
      if (l.kind === 'pins') continue;
      if (l.kind === 'unexplored') {
        // Plan/10 GLB2: only in the player render (drawn opaque there), never in the GM one.
        const t = tiles.get(l.id) ?? '';
        if (t) {
          hasHidden = true;
          plParts.push(unexploredPart(l, t));
        }
        continue;
      }
      const content = [setHashOf(doc.objects?.[l.id]), tiles.get(l.id) ?? '', ...colls.map((c) => c.get(l.id) ?? '')].join(':');
      gmParts.push(`${layerMeta(l, false)}=${content}`);
      if (!hidden.has(l.id)) plParts.push(`${layerMeta(l, false)}=${content}`);
    }
  }
  const key = (parts: string[]) => {
    const [a, b] = hashString(parts.join('\n'));
    return `rk1-${hex(a)}${hex(b)}`;
  };
  // An Unexplored layer with any hidden pixel forces the split (Plan/10 GLB2; the server refuses
  // a `both` render or stamp then - services/map_publish.py requires_split).
  return { gm: key(gmParts), player: key(plParts), split: hidden.size > 0 || hasHidden };
}
