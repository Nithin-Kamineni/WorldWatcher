import { useEffect, useMemo, useRef, useState } from 'react';
import { Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useWorldStore } from '../store/useWorldStore';
import { useCampaignStore } from '../store/useCampaignStore';
import { useNoteStore } from '../store/useNoteStore';
import { useArticleStore } from '../store/useArticleStore';
import { useSessionChatStore } from '../store/useSessionChatStore';
import { useMapProjectStore } from '../store/useMapProjectStore';
import { slugIdKey, slugScopeKey, useSlugStore } from '../store/useSlugStore';
import { resolveSlugs, type SlugQuery } from '../api/resources/slugs';
import { ApiError } from '../api/client';
import { RouteFallback } from './RouteFallback';
import { RouteIdsContext, type RouteIds } from './useRouteIds';
import { canonicalizePath, isUuid, parseRouteSegments, SLUG_KINDS, type SlugKind } from './slugs';

/** Server lookups already on the wire, keyed by query - so StrictMode's double effect and two
 * quick renders of the same URL ask once. */
const inflight = new Set<string>();

/** Set when the backend answers 404 for the endpoint itself - a server from before R8. Asked
 * once per session, not once per page: legacy UUID URLs work without it, just unredirected. */
let resolveUnavailable = false;

/** Layout route around every /w/... page (checklist R8). It turns each entity segment of the
 * URL - a slug, or a legacy UUID from before slugs - into the id, and hands the ids to the
 * page through `useRouteIds()`, so no page ever sees a slug.
 *
 * Resolution order per segment: a UUID is already the id; a slug is looked up in the domain
 * store that holds that kind (scoped like the server's unique index - a campaign within the
 * resolved world, a map within the resolved campaign...), then in the slug cache, then in this
 * gate's memory of what that exact segment meant a moment ago (which is what keeps a page alive
 * through a rename, before the URL catches up). Only when all of that misses does it ask
 * GET /slugs/resolve, showing the progress bar meanwhile. A slug nobody knows falls through to
 * the page as-is, so the page shows its own "not found" exactly as an unknown id always did.
 *
 * Once every id is known, the URL is rewritten in place (`replace`) to its canonical slug form:
 * old UUID bookmarks land on readable URLs, and a renamed note's URL follows its new name. */
export function RouteIdsGate() {
  const location = useLocation();
  const navigate = useNavigate();
  const raw = useMemo(() => parseRouteSegments(location.pathname), [location.pathname]);
  const memory = useRef<Partial<Record<SlugKind, { raw: string; id: string }>>>({});
  const idBySlug = useSlugStore((s) => s.idBySlug);
  const slugById = useSlugStore((s) => s.slugById);
  const remember = useSlugStore((s) => s.remember);

  const pick = (kind: SlugKind, value: string | undefined, storeHit: string | undefined, scope: string | undefined) => {
    if (!value) return undefined;
    if (isUuid(value)) return value;
    if (storeHit) return storeHit;
    const cachedId = idBySlug[slugScopeKey(kind, scope ?? '', value)];
    if (cachedId) return cachedId;
    const mem = memory.current[kind];
    return mem && mem.raw === value ? mem.id : undefined;
  };

  // ---- slug -> id, top-down, each level scoped by the one above
  const worldHit = useWorldStore((s) =>
    raw.world && !isUuid(raw.world) ? s.worlds.find((w) => w.slug === raw.world)?.id : undefined,
  );
  const worldId = pick('world', raw.world, worldHit, '');
  const campaignHit = useCampaignStore((s) =>
    raw.campaign && !isUuid(raw.campaign)
      ? s.campaigns.find((c) => c.worldId === worldId && c.slug === raw.campaign)?.id
      : undefined,
  );
  const campaignId = pick('campaign', raw.campaign, campaignHit, worldId);
  const mapHit = useCampaignStore((s) =>
    raw.map && !isUuid(raw.map) && campaignId
      ? s.mapsByCampaignId[campaignId]?.find((m) => m.slug === raw.map)?.id
      : undefined,
  );
  const noteHit = useNoteStore((s) =>
    raw.note && !isUuid(raw.note) ? s.notes.find((n) => n.campaignId === campaignId && n.slug === raw.note)?.id : undefined,
  );
  const chatHit = useSessionChatStore((s) =>
    raw.chat && !isUuid(raw.chat) ? s.chats.find((c) => c.campaignId === campaignId && c.slug === raw.chat)?.id : undefined,
  );
  const articleHit = useArticleStore((s) =>
    raw.article && !isUuid(raw.article)
      ? s.articles.find((a) => a.worldId === worldId && a.slug === raw.article)?.id
      : undefined,
  );
  const projectHit = useMapProjectStore((s) =>
    raw.project && !isUuid(raw.project) ? s.projects.find((p) => p.worldId === worldId && p.slug === raw.project)?.id : undefined,
  );
  const resolved: Partial<Record<SlugKind, string>> = {
    world: worldId,
    campaign: campaignId,
    map: pick('map', raw.map, mapHit, campaignId),
    note: pick('note', raw.note, noteHit, campaignId),
    chat: pick('chat', raw.chat, chatHit, campaignId),
    article: pick('article', raw.article, articleHit, worldId),
    project: pick('project', raw.project, projectHit, worldId),
  };

  // ---- id -> slug, for the canonical URL
  const cachedSlug = (kind: SlugKind) => (resolved[kind] ? slugById[slugIdKey(kind, resolved[kind])] : undefined);
  const worldSlug = useWorldStore((s) => s.worlds.find((w) => w.id === resolved.world)?.slug);
  const campaignSlug = useCampaignStore((s) => s.campaigns.find((c) => c.id === resolved.campaign)?.slug);
  const mapSlug = useCampaignStore((s) =>
    resolved.campaign && resolved.map
      ? s.mapsByCampaignId[resolved.campaign]?.find((m) => m.id === resolved.map)?.slug
      : undefined,
  );
  const noteSlug = useNoteStore((s) => (resolved.note ? s.notes.find((n) => n.id === resolved.note)?.slug : undefined));
  const chatSlug = useSessionChatStore((s) => (resolved.chat ? s.chats.find((c) => c.id === resolved.chat)?.slug : undefined));
  const articleSlug = useArticleStore((s) =>
    resolved.article ? s.articles.find((a) => a.id === resolved.article)?.slug : undefined,
  );
  const projectSlug = useMapProjectStore((s) => (resolved.project ? s.projects.find((p) => p.id === resolved.project)?.slug : undefined));
  const known: Partial<Record<SlugKind, string>> = {
    world: worldSlug ?? cachedSlug('world'),
    campaign: campaignSlug ?? cachedSlug('campaign'),
    map: mapSlug ?? cachedSlug('map'),
    note: noteSlug ?? cachedSlug('note'),
    chat: chatSlug ?? cachedSlug('chat'),
    article: articleSlug ?? cachedSlug('article'),
    project: projectSlug ?? cachedSlug('project'),
  };

  // ---- ask the server about anything the stores could not answer
  const unresolvedSlug = SLUG_KINDS.some((k) => raw[k] && !resolved[k]);
  const missingSlug = SLUG_KINDS.some((k) => raw[k] && isUuid(raw[k]) && !known[k]);
  const query: SlugQuery | null = unresolvedSlug || missingSlug ? { ...raw } : null;
  const queryKey = query ? JSON.stringify(query) : '';
  const [settled, setSettled] = useState<Record<string, true>>({});
  const blocking = unresolvedSlug && !settled[queryKey] && !resolveUnavailable;

  useEffect(() => {
    if (!queryKey || settled[queryKey] || inflight.has(queryKey) || resolveUnavailable) return;
    inflight.add(queryKey);
    resolveSlugs(JSON.parse(queryKey) as SlugQuery)
      .then((res) => {
        const w = res.world?.id ?? '';
        const c = res.campaign?.id ?? '';
        const entries: { kind: SlugKind; id: string; slug: string; scope: string }[] = [];
        const add = (kind: SlugKind, ref: { id: string; slug: string | null } | null, scope: string) => {
          if (ref?.slug) entries.push({ kind, id: ref.id, slug: ref.slug, scope });
        };
        add('world', res.world, '');
        add('campaign', res.campaign, w);
        add('map', res.map, c);
        add('note', res.note, c);
        add('chat', res.chat, c);
        add('article', res.article, w);
        add('project', res.project ?? null, w);
        remember(entries);
      })
      // An older backend without /slugs/resolve, or a network blip: fall through to the page
      // with the raw segment, which is what every URL did before slugs.
      .catch((err) => {
        // FastAPI's 404 for an unknown route carries detail "Not Found"; this endpoint never
        // 404s itself (unknown slugs come back as nulls), so any 404 means "no such endpoint".
        if (err instanceof ApiError && err.status === 404) resolveUnavailable = true;
      })
      .finally(() => {
        inflight.delete(queryKey);
        setSettled((prev) => ({ ...prev, [queryKey]: true }));
      });
  }, [queryKey, settled, remember]);

  // Remember what each segment meant, so a rename does not strand the page mid-redirect.
  useEffect(() => {
    for (const kind of SLUG_KINDS) {
      const value = raw[kind];
      const id = resolved[kind];
      if (value && id && !isUuid(value)) memory.current[kind] = { raw: value, id };
    }
  });

  const ids: RouteIds = useMemo(
    () => ({
      worldId: resolved.world ?? raw.world,
      campaignId: resolved.campaign ?? raw.campaign,
      mapId: resolved.map ?? raw.map,
      noteId: resolved.note ?? raw.note,
      chatId: resolved.chat ?? raw.chat,
      entryId: resolved.article ?? raw.article,
      projectId: resolved.project ?? raw.project,
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [resolved.world, resolved.campaign, resolved.map, resolved.note, resolved.chat, resolved.article, resolved.project, raw],
  );

  // ---- legacy UUID (or pre-rename slug) -> canonical slug URL, in place
  const canonical = blocking
    ? location.pathname
    : canonicalizePath(location.pathname, (kind, value) => (known[kind] && known[kind] !== value ? known[kind] : undefined));
  useEffect(() => {
    if (canonical === location.pathname) return;
    navigate({ pathname: canonical, search: location.search, hash: location.hash }, { replace: true, state: location.state });
  }, [canonical, location.pathname, location.search, location.hash, location.state, navigate]);

  if (blocking) return <RouteFallback />;
  return (
    <RouteIdsContext.Provider value={ids}>
      <Outlet />
    </RouteIdsContext.Provider>
  );
}
