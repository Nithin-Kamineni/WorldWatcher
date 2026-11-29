/** The one place an in-app URL is built (checklist R8).
 *
 * Every builder takes ids - nothing outside the address bar ever deals in slugs - and spells
 * the URL with the entity's slug from whichever store already has it loaded, falling back to
 * the id when none does. An id URL is still a working link: RouteIdsGate resolves it and
 * replaces it with the slug form. So a builder never has to wait for anything.
 *
 *   worldPath(worldId, '/manager?folder=people')   -> /w/eboron-the-last-war/manager?folder=people
 *   campaignPath(worldId, campaignId, '/play')     -> /w/eboron-the-last-war/c/the-last-war/play
 *   mapPath(worldId, campaignId, mapId)            -> /w/.../c/.../maps/abandoned-church
 *
 * Builders read the stores with getState(), not a hook, so they work in event handlers and
 * plain functions too. A component re-renders on its own store subscriptions; a link built
 * before a slug loaded simply carries the id until then. */
import { useWorldStore } from '../store/useWorldStore';
import { useCampaignStore } from '../store/useCampaignStore';
import { useNoteStore } from '../store/useNoteStore';
import { useArticleStore } from '../store/useArticleStore';
import { useSessionChatStore } from '../store/useSessionChatStore';
import { useMapProjectStore } from '../store/useMapProjectStore';
import { slugIdKey, useSlugStore } from '../store/useSlugStore';
import { makePathBuilders, type SlugKind, type SlugLookup } from './slugs';

const cached = (kind: SlugKind, id: string) => useSlugStore.getState().slugById[slugIdKey(kind, id)];

/** Store-backed slug lookup, by id. Exported for RouteIdsGate's canonical-URL check. */
export const storeSlugLookup: SlugLookup = {
  world: (id) => useWorldStore.getState().worlds.find((w) => w.id === id)?.slug ?? cached('world', id),
  campaign: (id) => useCampaignStore.getState().campaigns.find((c) => c.id === id)?.slug ?? cached('campaign', id),
  map: (campaignId, id) => {
    const byCampaign = useCampaignStore.getState().mapsByCampaignId;
    const map =
      byCampaign[campaignId]?.find((m) => m.id === id) ??
      Object.values(byCampaign)
        .flat()
        .find((m) => m.id === id);
    return map?.slug ?? cached('map', id);
  },
  note: (id) => useNoteStore.getState().notes.find((n) => n.id === id)?.slug ?? cached('note', id),
  chat: (id) => useSessionChatStore.getState().chats.find((c) => c.id === id)?.slug ?? cached('chat', id),
  article: (id) => useArticleStore.getState().articles.find((a) => a.id === id)?.slug ?? cached('article', id),
  project: (id) => useMapProjectStore.getState().projects.find((p) => p.id === id)?.slug ?? cached('project', id),
};

export const { worldPath, campaignPath, mapPath, playerViewPath, notePath, chatPath, articlePath, editorPath, atlasPath } =
  makePathBuilders(storeSlugLookup);
