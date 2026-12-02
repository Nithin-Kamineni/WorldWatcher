/** Phase 4 asset-catalogue commands for the automation bridge: search the stamp catalogue the way
 * the asset browser does (same filters, same source-priority + usefulness ranking), pick stamps
 * into the palette the stamp / scatter tools place from, and favourite one. They go through
 * `editor.assets` (the catalogue EditorPage installs) and `editor.palette`, exactly what the
 * browser panel writes. None of them touches the document, so none records an undo step. Pure. */
import { catalogFacets, isSearchable, searchCatalog, type SearchableAssetCatalog } from '../assets/catalog';
import { ART_STYLES, mapArtStyles } from '../assets/styles';
import { mapKinds, mapKindsOf, suggestedTerms } from '../assets/suggest';
import type { EditorAssetInfo } from '../assets/types';
import { LibraryError, deleteMessage, deleteUpload, renameUpload, setUploadAnchor, setUploadCategory } from '../assets/libraryActions';
import { AutomationError, type AutomationContext, type CommandRegistry } from './registry';
import { S } from './schema';

interface SearchArgs {
  query?: string;
  kind?: string;
  categories?: string[];
  packs?: string[];
  sets?: string[];
  tags?: string[];
  sources?: string[];
  styles?: string[];
  includeHidden?: boolean;
  favoritesOnly?: boolean;
  ids?: string[];
  limit?: number;
  offset?: number;
}

function catalog(ctx: AutomationContext): SearchableAssetCatalog {
  const c = ctx.editor().assets;
  if (!isSearchable(c)) throw new AutomationError('This editor has no searchable asset catalogue.');
  return c;
}

export function assetRow(a: EditorAssetInfo) {
  return {
    id: a.id,
    name: a.name,
    source: a.source,
    sourceKind: a.sourceKind,
    style: a.style ?? null,
    footprint: a.footprint ?? null,
    pxPerSquare: a.pxPerSquare ?? null,
    kind: a.kind,
    category: a.category,
    pack: a.pack,
    set: a.set,
    tags: a.tags,
    width: a.width,
    height: a.height,
    paintable: a.paintable,
    customColours: a.customColours,
    isFavorite: a.isFavorite,
    anchorX: a.anchorX,
    anchorY: a.anchorY,
  };
}

/** Library errors are the user's to read, not a crash. */
async function library<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof LibraryError) throw new AutomationError(e.message);
    throw e;
  }
}

function paletteState(ctx: AutomationContext) {
  const p = ctx.editor().palette;
  return { assets: [...p.assets], active: p.active, current: p.current };
}

const strs = (d: string) => S.arr(S.str(), d, { maxItems: 200 });

export function registerAssetCommands(registry: CommandRegistry): void {
  registry.register<SearchArgs>({
    name: 'asset.search',
    writes: [],
    description:
      'Search the stamp catalogue like the asset browser: every query token must match name/set/category/pack/tags (typos fall back to fuzzy). ' +
      'Ranked by source priority (community packs, your uploads, built-in Wonderdraft, generated, then the asset bank game-icons.net icons), then relevance + usefulness; favourites rank up.',
    args: S.obj({
      query: S.str('Free text, e.g. "inked pine".'),
      kind: S.str('Catalogue kind, default "stamp".'),
      categories: strs('Any of these categories (trees, mountains, symbols, props, ...).'),
      packs: strs('Any of these packs ("default", "custom", a community pack slug, ...).'),
      sets: strs('Any of these sets (set name or atlas set slug).'),
      tags: strs('All of these tags.'),
      sources: strs('Any of these source kinds (artpack, symbols, community, custom, wonderdraft, generated, bank) or raw sources ("art-pack:forgotten-adventures", "bank:kma", "bank:game-icons").'),
      styles: strs('Any of these art styles (fa-painted, kma-ink, wd-inked, ...; see asset.styles). Omitted = every style, the map\'s style ranked first.'),
      includeHidden: S.bool('Include content hidden by default (content:gore).'),
      favoritesOnly: S.bool('Only favourites.'),
      ids: strs('Only these asset ids.'),
      limit: S.int('Rows to return (default 20).', { minimum: 1, maximum: 500 }),
      offset: S.int('Rows to skip (default 0).', { minimum: 0 }),
    }),
    async run(ctx, a) {
      const c = catalog(ctx);
      const doc = ctx.host.editor()?.doc;
      const signals = { ...(c.rankSignals?.() ?? {}), mode: doc?.mode, styles: doc ? mapArtStyles(doc) : undefined };
      const offset = a.offset ?? 0;
      const { limit: _limit, offset: _offset, ...filters } = a;
      const page = await searchCatalog(c, { ...filters, kind: a.kind ?? 'stamp' }, signals, offset, a.limit ?? 20);
      return { total: page.total, offset, items: page.items.map(assetRow) };
    },
  });

  registry.register<{ ids: string[]; active?: number; add?: boolean }>({
    name: 'asset.pick',
    writes: [],
    description:
      'Put stamps in the palette the stamp tool and scatter brushes place from (what clicking in the asset browser does). One id = a plain stamp; several = a mix. ' +
      '`add` appends to the current palette instead of replacing it.',
    args: S.obj(
      {
        ids: S.arr(S.str(), 'Asset ids (from asset.search).', { minItems: 1, maxItems: 64 }),
        active: S.int('Index (into the resulting palette) the stamp tool places next. Default 0.', { minimum: 0 }),
        add: S.bool('Append instead of replace.'),
      },
      ['ids'],
    ),
    async run(ctx, a) {
      const ed = ctx.editor();
      await ed.assets.ensure(a.ids);
      const unknown = a.ids.filter((id) => !ed.assets.get(id));
      if (unknown.length) throw new AutomationError(`Unknown asset id(s): ${unknown.join(', ')}`);
      const ids = a.add ? [...ed.palette.assets, ...a.ids] : a.ids;
      ed.palette.set(ids, a.active ?? (a.add ? ed.palette.active : 0));
      return paletteState(ctx);
    },
  });

  registry.register<{ id: string; favorite?: boolean }>({
    name: 'asset.favorite',
    description: 'Mark (or with favorite:false, unmark) a stamp as a favourite. Favourites rank up and have their own filter.',
    args: S.obj({ id: S.str('Asset id.'), favorite: S.bool('Default true.') }, ['id']),
    async run(ctx, a) {
      const c = catalog(ctx);
      if (!c.setFavorite) throw new AutomationError('This catalogue cannot store favourites.');
      await c.ensure([a.id]);
      if (!c.get(a.id)) throw new AutomationError(`Unknown asset id: ${a.id}`);
      const row = await c.setFavorite(a.id, a.favorite ?? true);
      return assetRow(row ?? c.get(a.id)!);
    },
  });

  // Plan/11 UI5 (ED4a 9): the Mine tab's tile menu - your own uploads only (sourceKind 'custom';
  // find them with asset.search sources:["custom"]). Global library: no undo step.
  registry.register<{ id: string; name: string }>({
    name: 'asset.rename',
    description: 'Rename one of your uploads (source "custom"; find them with asset.search sources:["custom"]). Not an undo step - the library is global.',
    args: S.obj({ id: S.str('Asset id of your upload.'), name: S.str('New name (1-200 characters).') }, ['id', 'name']),
    async run(ctx, a) {
      return assetRow(await library(() => renameUpload(catalog(ctx), a.id, a.name)));
    },
  });

  registry.register<{ id: string; x: number; y: number }>({
    name: 'asset.setAnchor',
    description:
      'Set the placement point of one of your uploads as a fraction of its width / height (0,0 top left; 0.5,1 bottom centre - trees and buildings stand on it). Stamps already placed move with it. Not an undo step.',
    args: S.obj({ id: S.str('Asset id of your upload.'), x: S.num('0..1 across.', { minimum: 0, maximum: 1 }), y: S.num('0..1 down.', { minimum: 0, maximum: 1 }) }, ['id', 'x', 'y']),
    async run(ctx, a) {
      const ed = ctx.editor();
      return assetRow(await library(() => setUploadAnchor(catalog(ctx), a.id, a.x, a.y, (id) => ed.objectIndex.refreshAsset(id))));
    },
  });

  registry.register<{ id: string; category: string }>({
    name: 'asset.setCategory',
    description: 'Move one of your uploads to another category (floors, walls, doors, furniture, containers, lighting, nature, rocks, water, structures, clutter, props, custom - or your own word). Not an undo step.',
    args: S.obj({ id: S.str('Asset id of your upload.'), category: S.str('Category (lower-cased, <= 64 characters).') }, ['id', 'category']),
    async run(ctx, a) {
      return assetRow(await library(() => setUploadCategory(catalog(ctx), a.id, a.category)));
    },
  });

  registry.register<{ id: string }>({
    name: 'asset.delete',
    description:
      'Delete one of your uploads. If a map, snapshot or template still places it, it only leaves the browser (mode "soft") and those maps keep drawing it; otherwise it is gone (mode "hard"). Returns { id, mode, usedBy, message }.',
    args: S.obj({ id: S.str('Asset id of your upload.') }, ['id']),
    async run(ctx, a) {
      const ed = ctx.editor();
      const c = catalog(ctx);
      const name = c.get(a.id)?.name ?? a.id;
      const res = await library(() => deleteUpload(c, a.id));
      if (ed.palette.assets.includes(a.id)) ed.palette.toggle(a.id);
      return { ...res, message: deleteMessage(name, res) };
    },
  });

  registry.register<Record<string, never>>({
    name: 'asset.styles',
    writes: [],
    description:
      'The art styles (Plan/09): every known style { id, label, mode, house }, the open map\'s styles (`mapStyles` - its own artStyle, else the house style of its mode) and, from the catalogue, how many stamps each style has (`counts`).',
    args: S.obj({}),
    async run(ctx) {
      const c = catalog(ctx);
      const doc = ctx.editor().doc;
      const f = await catalogFacets(c, { kind: 'stamp' });
      return {
        styles: ART_STYLES.map((s) => ({ id: s.id, label: s.label, mode: s.mode, house: !!s.house })),
        mapStyles: mapArtStyles(doc),
        own: doc.artStyle ?? null,
        counts: Object.fromEntries(f.styles.map((x) => [x.value, x.count])),
      };
    },
  });

  registry.register<{ styles: string[] | null }>({
    name: 'project.setArtStyle',
    writes: ['tags'],
    description: 'Set the map\'s art style ids (what the asset browser shows first), or null / [] for its mode\'s house style. One undo step.',
    args: S.obj({ styles: S.arr(S.str(), 'Style ids (see asset.styles); empty = the house style.', { maxItems: 32 }) }, ['styles']),
    async run(ctx, a) {
      const ed = ctx.editor();
      const ids = [...new Set((a.styles ?? []).filter((s) => typeof s === 'string' && s))];
      await ed.patch('Change art style', [{ path: ['artStyle'], value: ids.length ? ids : undefined }]);
      return { mapStyles: mapArtStyles(ed.doc), own: ed.doc.artStyle ?? null };
    },
  });

  registry.register<{ tags?: string[] }>({
    name: 'project.setMapTags',
    writes: ['tags'],
    description:
      'Say what the map is (Plan/09 ART7), as map-library tags - battlemap e.g. "site:dungeon", "site:tavern", "env:forest", "site:ship"; atlas e.g. "env:coast", "env:mountain". Drives asset.suggest and the browser "Suggested" strip. [] clears. One undo step. Returns { mapTags, kinds }.',
    args: S.obj({ tags: S.arr(S.str(), 'Tags (see asset.suggest `kinds`).', { maxItems: 16 }) }),
    async run(ctx, a) {
      const ed = ctx.editor();
      const tags = [...new Set((a.tags ?? []).filter((t) => typeof t === 'string' && t.includes(':')))];
      await ed.patch('Change map kind', [{ path: ['mapTags'], value: tags.length ? tags : undefined }]);
      return { mapTags: ed.doc.mapTags ?? [], kinds: mapKindsOf(ed.doc).map((k) => k.label) };
    },
  });

  registry.register<{ limit?: number }>({
    name: 'asset.suggest',
    writes: [],
    description: 'What the browser suggests for the open map: search terms from its map tags (project.setMapTags), plus the map kinds available for its mode. Returns { terms, kinds: [{tag, label}], mapTags }.',
    args: S.obj({ limit: S.int('Terms (default 10).', { minimum: 1, maximum: 40 }) }),
    run(ctx, a) {
      const doc = ctx.editor().doc;
      return { terms: suggestedTerms(doc, a.limit ?? 10), kinds: mapKinds(doc.mode).map((k) => ({ tag: k.tag, label: k.label })), mapTags: doc.mapTags ?? [] };
    },
  });
}
