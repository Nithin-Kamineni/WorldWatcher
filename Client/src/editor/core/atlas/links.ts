/** The atlas entity-link resolver (Phase 8, Plan/05 §5.2): pins and territories store LINKS
 * (`{type, id}` / `factionId`), never names. This module turns links into what the screen shows -
 * the entity's LIVE name, a preview, a faction's colour - or flags a "missing link" when the
 * entity was deleted (same looseness as `entity_revisions.entity_id`).
 *
 * The data comes from `POST /api/atlas/links/resolve` (Server `services/atlas_links.py`), which
 * searches every campaign of the world (4R) and, for `player: true`, redacts what players may not
 * see (6R). `createLinkResolver` batches requests from every renderer into one call per tick and
 * caches by key; the Atlas viewer, the editor's pin tool and exports share one instance per page.
 *
 * Pure TS (no React, no Pixi); `links.test.ts`. */
import { linkKey, type PinEntityType, type PinItem, type PinLink } from '../document/pins';
import type { MapProjectDoc } from '../document/types';
import type { RegionItem } from '../document/vector';

/** One resolved link (the server's `ResolvedLink`, camel-cased by the API adapter). */
export interface ResolvedEntity {
  type: PinEntityType;
  id: string;
  /** The entity is gone (deleted, or never in this world). */
  missing: boolean;
  /** Live name; null when missing. */
  name: string | null;
  /** Campaign-scoped kinds (npc, faction, quest, map, note): which campaign (4R chip). */
  campaignId?: string | null;
  campaignName?: string | null;
  /** Second line: article category, NPC profession / race, faction type, quest status... */
  subtitle?: string | null;
  /** Cover / portrait / faction image / map or project thumbnail (an `assets` id). */
  imageAssetId?: string | null;
  /** Plain-text excerpt (HTML stripped, truncated server-side; empty for players when the
   * entity isn't player-visible). */
  excerpt?: string | null;
  /** Factions: the colour a linked territory takes (explicit, else `factionFallbackColour`). */
  colour?: string | null;
  /** Players may open it (an article with visibility 'player'...). Always true on GM requests
   * for entities the GM can open. */
  playerVisible: boolean;
  /** For building the URL with routes/paths.ts (slug if loaded, else id). */
  slug?: string | null;
  /** Extra per-type facts (faction power, quest giver...), display-only. */
  facts?: Array<{ label: string; value: string }>;
}

/** Every distinct link a document references: pin links, territory factions, territory detail
 * maps - what one resolve call needs. Order is first appearance (stable for tests). */
export function collectLinks(doc: Pick<MapProjectDoc, 'pins' | 'regions'>): PinLink[] {
  const out: PinLink[] = [];
  const seen = new Set<string>();
  const add = (l: PinLink) => {
    const k = linkKey(l);
    if (seen.has(k)) return;
    seen.add(k);
    out.push(l);
  };
  for (const p of doc.pins) if (p.link) add(p.link);
  for (const r of doc.regions) {
    if (r.factionId) add({ type: 'faction', id: r.factionId });
    if (r.detailProjectId) add({ type: 'project', id: r.detailProjectId });
  }
  return out;
}

export type PinTitleState = 'ok' | 'missing' | 'unlinked' | 'loading';

/** What a pin's label says. Never stored text: the live name, or the state. */
export function pinTitle(pin: Pick<PinItem, 'link'>, resolved: ResolvedEntity | undefined): { text: string; state: PinTitleState } {
  if (!pin.link) return { text: 'Unlinked pin', state: 'unlinked' };
  if (!resolved) return { text: '…', state: 'loading' };
  if (resolved.missing || !resolved.name) return { text: 'Missing link', state: 'missing' };
  return { text: resolved.name, state: 'ok' };
}

/** Heraldic palette for factions without an explicit colour (5R), picked by an integer hash of
 * the id so a faction keeps its colour everywhere. Mirrored in services/atlas_links.py. */
export const FACTION_PALETTE = [
  '#b23a2a', // crimson
  '#2f5d8a', // azure
  '#3f7a3a', // vert
  '#c08a1e', // or
  '#6b3f7a', // purpure
  '#a0522d', // sienna
  '#2f6f6a', // teal
  '#8a2f4f', // sanguine
  '#5a6b2f', // olive
  '#3b4a7a', // indigo
  '#9a6b2f', // bronze
  '#4f4f4f', // sable
] as const;

/** FNV-1a 32-bit over the id's UTF-16 code units (ids are ASCII uuids). Integer-only. */
export function fnv1a(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

export function factionFallbackColour(factionId: string): string {
  return FACTION_PALETTE[fnv1a(factionId.toLowerCase()) % FACTION_PALETTE.length];
}

/** The colour a territory draws with: its faction's (5R) when linked and resolved, else its own.
 * While the faction is still loading, the hashed fallback avoids a flash of the wrong colour. */
export function territoryColour(region: Pick<RegionItem, 'colour' | 'factionId'>, faction: ResolvedEntity | undefined): string {
  if (!region.factionId) return region.colour;
  if (!faction) return factionFallbackColour(region.factionId);
  if (faction.missing) return region.colour;
  return faction.colour ?? factionFallbackColour(region.factionId);
}

// ------------------------------------------------------------------------------ resolver

export type ResolveBatch = (links: PinLink[]) => Promise<ResolvedEntity[]>;

export interface LinkResolver {
  /** Cached result, or undefined (then call `request`). */
  get(link: PinLink): ResolvedEntity | undefined;
  /** Ask for these links; uncached ones join the next batch. */
  request(links: readonly PinLink[]): void;
  /** Drop cached entries (all, or these keys) and re-request them on next `request`. */
  invalidate(keys?: readonly string[]): void;
  /** Fires after each batch lands. Returns an unsubscribe. */
  subscribe(listener: () => void): () => void;
  /** Bumped on every landing (renderers key on it, never on editor.version). */
  readonly version: number;
}

/** Batches every `request` in one tick into ONE `fetchBatch` call (max `maxBatch` links). */
export function createLinkResolver(fetchBatch: ResolveBatch, opts: { maxBatch?: number; schedule?: (fn: () => void) => void } = {}): LinkResolver {
  const maxBatch = opts.maxBatch ?? 500;
  const schedule = opts.schedule ?? ((fn: () => void) => queueMicrotask(fn));
  const cache = new Map<string, ResolvedEntity>();
  const inflight = new Set<string>();
  const queued = new Map<string, PinLink>();
  const listeners = new Set<() => void>();
  let scheduled = false;
  let version = 0;

  const flush = () => {
    scheduled = false;
    const all = [...queued.values()];
    queued.clear();
    for (let i = 0; i < all.length; i += maxBatch) {
      const chunk = all.slice(i, i + maxBatch);
      for (const l of chunk) inflight.add(linkKey(l));
      fetchBatch(chunk)
        .then((rows) => {
          const got = new Set<string>();
          for (const r of rows) {
            const k = linkKey({ type: r.type, id: r.id });
            cache.set(k, r);
            got.add(k);
          }
          // Anything the server didn't answer for is missing (never "loading" forever).
          for (const l of chunk) {
            const k = linkKey(l);
            if (!got.has(k)) cache.set(k, { type: l.type, id: l.id, missing: true, name: null, playerVisible: false });
          }
        })
        .catch(() => undefined)
        .finally(() => {
          for (const l of chunk) inflight.delete(linkKey(l));
          version++;
          for (const fn of listeners) fn();
        });
    }
  };

  return {
    get: (l) => cache.get(linkKey(l)),
    request(links) {
      for (const l of links) {
        const k = linkKey(l);
        if (cache.has(k) || inflight.has(k) || queued.has(k)) continue;
        queued.set(k, l);
      }
      if (queued.size && !scheduled) {
        scheduled = true;
        schedule(flush);
      }
    },
    invalidate(keys) {
      if (!keys) cache.clear();
      else for (const k of keys) cache.delete(k);
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    get version() {
      return version;
    },
  };
}
