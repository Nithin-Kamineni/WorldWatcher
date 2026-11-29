/** Pure URL <-> slug helpers for readable routes (checklist R8). No store, no React - the
 * store-backed builders are in paths.ts and the resolver is RouteIdsGate.tsx.
 *
 * A URL segment that names an entity is either its slug (`the-last-war`) or, for links made
 * before slugs existed, its UUID. Everything inside the app keeps using ids; slugs only
 * exist in the address bar. */

export type SlugKind = 'world' | 'campaign' | 'map' | 'note' | 'chat' | 'article' | 'project';

export const SLUG_KINDS: readonly SlugKind[] = ['world', 'campaign', 'map', 'note', 'chat', 'article', 'project'];

export type RouteSegments = Partial<Record<SlugKind, string>>;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** True for a canonical UUID - i.e. a legacy id link rather than a slug. The server never
 * hands out a UUID-shaped slug (app/services/slugs.py), so this split is unambiguous. */
export function isUuid(value: string | undefined | null): value is string {
  return !!value && UUID_RE.test(value);
}

/** Which slug kind the segment AFTER each literal names. `new` is a route of its own under
 * notes and entry, never an entity, and the server reserves it. */
const SEGMENT_KIND: Record<string, SlugKind> = {
  w: 'world',
  c: 'campaign',
  maps: 'map',
  notes: 'note',
  chats: 'chat',
  entry: 'article',
};

/** The structure is fixed by routes.tsx: `/w/:world[/c/:campaign[/maps|notes|chats/:x]]`
 * and `/w/:world/manager/entry/:article`. A kind is only read where that layout puts it,
 * so a note slugged `c` cannot be mistaken for the campaign marker. */
function walk(pathname: string, visit: (index: number, kind: SlugKind) => void): string[] {
  const parts = pathname.split('/');
  // parts[0] is '' (leading slash). Only /w/... URLs carry entity segments.
  if (parts[1] !== 'w' || !parts[2]) return parts;
  visit(2, 'world');
  let i = 3;
  if (parts[i] === 'c' && parts[i + 1]) {
    visit(i + 1, 'campaign');
    i += 2;
    const kind = SEGMENT_KIND[parts[i]];
    if ((kind === 'map' || kind === 'note' || kind === 'chat') && parts[i + 1] && parts[i + 1] !== 'new') {
      visit(i + 1, kind);
    }
  } else if (parts[i] === 'manager' && parts[i + 1] === 'entry' && parts[i + 2] && parts[i + 2] !== 'new') {
    visit(i + 2, 'article');
  } else if ((parts[i] === 'editor' || parts[i] === 'atlas') && parts[i + 1]) {
    // /w/:world/editor/:project - a map editor project, slugged per world (ED1);
    // /w/:world/atlas/:project - the same project in the Atlas viewer (ED8).
    visit(i + 1, 'project');
  }
  return parts;
}

/** The raw (slug or UUID) entity segments of a pathname, decoded. */
export function parseRouteSegments(pathname: string): RouteSegments {
  const out: RouteSegments = {};
  const parts = pathname.split('/');
  walk(pathname, (index, kind) => {
    out[kind] = safeDecode(parts[index]);
  });
  return out;
}

/** `pathname` with each entity segment swapped for the slug `slugFor` knows, and left as it
 * is otherwise. Equal to the input when the URL is already canonical - which is what stops
 * the UUID -> slug redirect from looping. */
export function canonicalizePath(pathname: string, slugFor: (kind: SlugKind, raw: string) => string | undefined): string {
  const replacements: [number, string][] = [];
  const parts = walk(pathname, (index, kind) => {
    const slug = slugFor(kind, safeDecode(pathname.split('/')[index]));
    if (slug) replacements.push([index, encodeURIComponent(slug)]);
  });
  if (replacements.length === 0) return pathname;
  const next = [...parts];
  for (const [index, value] of replacements) next[index] = value;
  return next.join('/');
}

function safeDecode(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

// ---------------------------------------------------------------- path builders (pure core)

/** Where the builders get a slug from. Returns undefined when the slug is not known yet, in
 * which case the URL carries the id - still a valid link, and the route gate redirects it to
 * the slug form once it is known. */
export interface SlugLookup {
  world(worldId: string): string | undefined;
  campaign(campaignId: string): string | undefined;
  map(campaignId: string, mapId: string): string | undefined;
  note(noteId: string): string | undefined;
  chat(chatId: string): string | undefined;
  article(articleId: string): string | undefined;
  project(projectId: string): string | undefined;
}

/** Ids arrive as `string | undefined` straight from route params and stores; a missing one
 * renders as an empty segment, which no route matches (the catch-all sends it home). */
type Id = string | undefined | null;

const seg = (slug: string | undefined, id: string) => encodeURIComponent(slug || id);
const look = (id: Id, find: (id: string) => string | undefined) => (id ? seg(find(id), id) : '');

/** `rest` is appended verbatim and should start with `/`, `?` or `#` (or be empty). */
export function makePathBuilders(lookup: SlugLookup) {
  const worldPath = (worldId: Id, rest = '') => `/w/${look(worldId, lookup.world)}${rest}`;
  const campaignPath = (worldId: Id, campaignId: Id, rest = '') =>
    worldPath(worldId, `/c/${look(campaignId, lookup.campaign)}${rest}`);
  const mapSeg = (campaignId: Id, mapId: Id) => look(mapId, (id) => lookup.map(campaignId ?? '', id));
  return {
    worldPath,
    campaignPath,
    mapPath: (worldId: Id, campaignId: Id, mapId: Id, rest = '') =>
      campaignPath(worldId, campaignId, `/maps/${mapSeg(campaignId, mapId)}${rest}`),
    playerViewPath: (worldId: Id, campaignId: Id, mapId: Id) =>
      campaignPath(worldId, campaignId, `/maps/${mapSeg(campaignId, mapId)}/player`),
    notePath: (worldId: Id, campaignId: Id, noteId: Id, rest = '') =>
      campaignPath(worldId, campaignId, `/notes/${look(noteId, lookup.note)}${rest}`),
    chatPath: (worldId: Id, campaignId: Id, chatId: Id, rest = '') =>
      campaignPath(worldId, campaignId, `/chats/${look(chatId, lookup.chat)}${rest}`),
    articlePath: (worldId: Id, articleId: Id, rest = '') =>
      worldPath(worldId, `/manager/entry/${look(articleId, lookup.article)}${rest}`),
    editorPath: (worldId: Id, projectId: Id, rest = '') => worldPath(worldId, `/editor/${look(projectId, lookup.project)}${rest}`),
    /** The Atlas page (no project) or one atlas map in its viewer (ED8). */
    atlasPath: (worldId: Id, projectId?: Id, rest = '') =>
      worldPath(worldId, projectId ? `/atlas/${look(projectId, lookup.project)}${rest}` : `/atlas${rest}`),
  };
}

export type PathBuilders = ReturnType<typeof makePathBuilders>;

/** `pathname` with every entity segment replaced by `_`, for code that recognises a page by
 * its path - `/w/play-day/c/x/maps/the-play` must not read as the Play page just because a
 * slug contains "play". (UUID segments could never collide like that; slugs can.) */
export function maskEntitySegments(pathname: string): string {
  return canonicalizePath(pathname, () => '_');
}

/** True when `section` is one of the path's literal (non-entity) segments. */
export function pathHasSection(pathname: string, section: string): boolean {
  return maskEntitySegments(pathname).split('/').includes(section);
}
