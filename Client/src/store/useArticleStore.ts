import { create } from 'zustand';
import type { Article, ArticleFolder, ArticleLinkedEntityType } from '../types/article';
import { apiArticleFolderToArticleFolder, apiArticleToArticle, articleFolderToApiPayload, articleToApiPayload } from '../api/adapters';
import * as articlesApi from '../api/resources/articles';

/** DB-backed now (Server/app/models/article.py, /api/articles + /api/article-folders) -
 * same optimistic-update convention as useFactionStore/useCreatureStore: local state
 * updates immediately, the API call fires in the background. Public action names/
 * signatures are unchanged from the original localStorage prototype so every consumer
 * (ArticleTypePicker/ArticleForm/ArticleGridStage/ArticleTable/ArticleFolderTree/
 * ArticleDetailPage/WorldManagerPage) keeps working with zero changes. */
interface ArticleStoreState {
  articles: Article[];
  folders: ArticleFolder[];
  loadedWorldIds: string[];

  ensureSeeded: (worldId: string) => Promise<void>;
  /** Re-reads a world's articles and folders, ignoring the once-only guard on
   * `ensureSeeded`. Restoring an edit from the World Manager's history rewrites rows
   * server-side (or brings a deleted one back) without this store ever seeing it, so
   * that is the one path that has to be able to force a reload. */
  reloadWorld: (worldId: string) => Promise<void>;
  addArticle: (article: Article) => void;
  /** addArticle, but resolves once the server has the row (false if it refused) - for a caller
   * that writes rows referencing the article straight after, like a new shop's stock. */
  addArticleAndWait: (article: Article) => Promise<boolean>;
  updateArticle: (id: string, patch: Partial<Article>) => void;
  deleteArticle: (id: string) => void;

  addFolder: (folder: ArticleFolder) => void;
  renameFolder: (id: string, name: string) => void;
  /** Re-parents a folder (null = top level). Refused - returns false - when the target is the
   * folder itself or one of its own descendants, which would cut the subtree loose. */
  moveFolder: (id: string, parentId: string | null) => boolean;
  deleteFolder: (id: string) => void;
}

function seedFactionArticles(worldId: string): { folder: ArticleFolder; articles: Article[] } {
  const now = Date.now();
  const folder: ArticleFolder = { id: crypto.randomUUID(), worldId, parentId: null, name: 'Factions' };

  const seeds: Array<{ name: string; fieldValues: Record<string, string>; body: string }> = [
    {
      name: 'Silver Hand',
      fieldValues: {
        factionType: 'Merchant Guild',
        governance: 'Merchant council',
        headquarters: 'Silverport',
        goals: 'Control trade along the Sundered Coast; keep the harbor tariffs in guild hands.',
        notableMembers: 'Lady Ysolde (Guildmistress), Captain Thorne (harbor enforcer)',
      },
      body: 'The Silver Hand nominally runs Silverport\'s docks as a chartered trade guild, but every harbor tariff, warehouse lease, and smuggling tip flows through its council first.',
    },
    {
      name: 'The Ashen Circle',
      fieldValues: {
        factionType: 'Cult',
        governance: 'A single Ashen Voice, chosen by omen',
        headquarters: 'Unknown - believed to move between abandoned shrines',
        goals: 'Hasten "the Sundering to come" through quiet sabotage and stolen relics.',
        notableMembers: 'The Ashen Voice (identity unconfirmed), Archon Vael (rumored agent)',
      },
      body: 'A doomsday cult that reads every disaster as prophecy fulfilled. Most nobles dismiss them as street preachers - the Silver Hand knows better after two "accidental" warehouse fires.',
    },
    {
      name: 'The Dockside Free Company',
      fieldValues: {
        factionType: 'Mercenary Company',
        governance: 'Elected Captain, renewed yearly',
        headquarters: 'The Anchor Watch barracks, Silverport docks',
        goals: 'Sell steel to whoever pays, so long as it never turns on Silverport itself.',
        notableMembers: 'Grum the Fence (quartermaster, also runs a fencing operation on the side)',
      },
      body: 'Ex-Silver Hand marines who went independent after a pay dispute. Reliable in a fight, expensive to keep, and not above a little smuggling between contracts.',
    },
    {
      name: 'The Ember Concordat',
      fieldValues: {
        factionType: 'Religious Order',
        governance: 'A synod of five High Wardens',
        headquarters: 'The Ember Concordat chapterhouse, High Quarter',
        goals: 'Keep the old Sundering-era wards maintained; quietly police the Ashen Circle.',
        notableMembers: 'High Warden Cael',
      },
      body: 'Descended from the order that sealed the worst of the Sundering-era horrors behind ward-stones scattered across the region. Century-old grudge against the Ashen Circle, who they blame for the wards weakening.',
    },
    {
      name: 'The Nightglass Cartel',
      fieldValues: {
        factionType: 'Criminal Organization',
        governance: 'A council of masked "Glass" lieutenants',
        headquarters: 'The Warrens, Silverport',
        goals: 'Corner the black market on rare pigments and enchanted glasswork smuggled in through the docks.',
        notableMembers: 'Unknown - the Cartel\'s leadership has never been publicly identified',
      },
      body: 'Smugglers and fences operating out of Silverport\'s poorest district. The Silver Hand tolerates them so long as their cut of every shipment keeps arriving on time.',
    },
  ];

  const articles: Article[] = seeds.map((seed, index) => ({
    id: crypto.randomUUID(),
    worldId,
    folderId: folder.id,
    category: 'faction',
    name: seed.name,
    coverImageSrc: '',
    tags: ['faction'],
    visibility: 'gm',
    fieldValues: seed.fieldValues,
    body: seed.body,
    docType: 'text',
    canvas: null,
    linkedEntityType: null,
    linkedEntityId: null,
    createdAt: now - index * 1000,
    updatedAt: now - index * 1000,
  }));

  return { folder, articles };
}

export const useArticleStore = create<ArticleStoreState>((set, get) => ({
  articles: [],
  folders: [],
  loadedWorldIds: [],

  ensureSeeded: async (worldId) => {
    if (get().loadedWorldIds.includes(worldId)) return;
    try {
      const [articlesPage, foldersPage] = await Promise.all([
        articlesApi.listArticles(worldId),
        articlesApi.listArticleFolders(worldId),
      ]);
      let fetchedArticles = articlesPage.items.map(apiArticleToArticle);
      let fetchedFolders = foldersPage.items.map(apiArticleFolderToArticleFolder);

      // First time this world is opened (no articles/folders at all yet) - seed the same
      // 5 sample Faction articles the old localStorage prototype seeded, but persist them
      // for real this time so they only get created once, server-side.
      if (fetchedArticles.length === 0 && fetchedFolders.length === 0) {
        const seeded = seedFactionArticles(worldId);
        await articlesApi.createArticleFolder(articleFolderToApiPayload(seeded.folder));
        await Promise.all(seeded.articles.map(async (a) => articlesApi.createArticle(await articleToApiPayload(a))));
        fetchedFolders = [seeded.folder];
        fetchedArticles = seeded.articles;
      }

      set((state) => ({
        articles: [...state.articles.filter((a) => a.worldId !== worldId), ...fetchedArticles],
        folders: [...state.folders.filter((f) => f.worldId !== worldId), ...fetchedFolders],
        loadedWorldIds: [...state.loadedWorldIds, worldId],
      }));
    } catch (err) {
      console.error(`Failed to load articles for world ${worldId}`, err);
    }
  },

  reloadWorld: async (worldId) => {
    try {
      const [articlesPage, foldersPage] = await Promise.all([
        articlesApi.listArticles(worldId),
        articlesApi.listArticleFolders(worldId),
      ]);
      set((state) => ({
        articles: [
          ...state.articles.filter((a) => a.worldId !== worldId),
          ...articlesPage.items.map(apiArticleToArticle),
        ],
        folders: [
          ...state.folders.filter((f) => f.worldId !== worldId),
          ...foldersPage.items.map(apiArticleFolderToArticleFolder),
        ],
        loadedWorldIds: state.loadedWorldIds.includes(worldId)
          ? state.loadedWorldIds
          : [...state.loadedWorldIds, worldId],
      }));
    } catch (err) {
      console.error(`Failed to reload articles for world ${worldId}`, err);
    }
  },

  addArticle: (article) => {
    set((state) => ({ articles: [...state.articles, article] }));
    articleToApiPayload(article)
      .then((payload) => articlesApi.createArticle(payload))
      .then((api) => adoptArticleSlug(article.id, api.slug))
      .catch((err) => console.error('Failed to persist new article', err));
  },

  addArticleAndWait: async (article) => {
    set((state) => ({ articles: [...state.articles, article] }));
    try {
      const api = await articlesApi.createArticle(await articleToApiPayload(article));
      adoptArticleSlug(article.id, api.slug);
      return true;
    } catch (err) {
      console.error('Failed to persist new article', err);
      return false;
    }
  },

  updateArticle: (id, patch) => {
    let merged: Article | undefined;
    set((state) => ({
      articles: state.articles.map((a) => {
        if (a.id !== id) return a;
        merged = { ...a, ...patch, updatedAt: Date.now() };
        return merged;
      }),
    }));
    if (merged) {
      articleToApiPayload(merged)
        .then((payload) => articlesApi.updateArticle(id, payload))
        .then((api) => adoptArticleSlug(id, api.slug))
        .catch((err) => console.error('Failed to persist article update', err));
    }
  },

  deleteArticle: (id) => {
    set((state) => ({ articles: state.articles.filter((a) => a.id !== id) }));
    articlesApi.deleteArticle(id).catch((err) => console.error('Failed to delete article', err));
  },

  addFolder: (folder) => {
    set((state) => ({ folders: [...state.folders, folder] }));
    articlesApi.createArticleFolder(articleFolderToApiPayload(folder)).catch((err) => console.error('Failed to persist new folder', err));
  },

  renameFolder: (id, name) => {
    set((state) => ({ folders: state.folders.map((f) => (f.id === id ? { ...f, name } : f)) }));
    articlesApi.updateArticleFolder(id, { name }).catch((err) => console.error('Failed to persist folder rename', err));
  },

  moveFolder: (id, parentId) => {
    const { folders } = get();
    const folder = folders.find((f) => f.id === id);
    if (!folder || folder.parentId === parentId) return false;
    if (parentId !== null && isFolderWithin(folders, parentId, id)) return false;
    set((state) => ({ folders: state.folders.map((f) => (f.id === id ? { ...f, parentId } : f)) }));
    articlesApi.updateArticleFolder(id, { parent_id: parentId }).catch((err) => console.error('Failed to persist folder move', err));
    return true;
  },

  deleteFolder: (id) => {
    // The server's ON DELETE CASCADE takes the whole subtree, and every article in it falls
    // back to "no folder" (SET NULL) - mirrored here at every depth, not just one level.
    const doomed = new Set(get().folders.filter((f) => isFolderWithin(get().folders, f.id, id)).map((f) => f.id));
    set((state) => ({
      folders: state.folders.filter((f) => !doomed.has(f.id)),
      articles: state.articles.map((a) => (a.folderId && doomed.has(a.folderId) ? { ...a, folderId: null } : a)),
    }));
    // Server cascades child folder rows and SET NULLs articles.folder_id on delete - matches
    // the local state update above.
    articlesApi.deleteArticleFolder(id).catch((err) => console.error('Failed to delete folder', err));
  },
}));

/** True when `folderId` is `ancestorId` or sits anywhere beneath it. Walks parent links with a
 * visited set, so a cycle already in the data cannot hang the page. */
/** Server-made slug (R8) copied back into the optimistic row - see useNoteStore's twin. */
function adoptArticleSlug(id: string, slug: string | null | undefined) {
  if (!slug) return;
  const article = useArticleStore.getState().articles.find((a) => a.id === id);
  if (!article || article.slug === slug) return;
  useArticleStore.setState((state) => ({ articles: state.articles.map((a) => (a.id === id ? { ...a, slug } : a)) }));
}

export function isFolderWithin(folders: ArticleFolder[], folderId: string, ancestorId: string): boolean {
  const seen = new Set<string>();
  let cursor: string | null = folderId;
  while (cursor && !seen.has(cursor)) {
    if (cursor === ancestorId) return true;
    seen.add(cursor);
    cursor = folders.find((f) => f.id === cursor)?.parentId ?? null;
  }
  return false;
}

/** A folder's name prefixed by its ancestors ("Places / Coast / Harbour") - what a flat folder
 * picker shows so two "Notes" folders in different branches can be told apart. */
export function getFolderPath(folders: ArticleFolder[], folderId: string): string {
  const names: string[] = [];
  const seen = new Set<string>();
  let cursor: ArticleFolder | undefined = folders.find((f) => f.id === folderId);
  while (cursor && !seen.has(cursor.id)) {
    names.unshift(cursor.name);
    seen.add(cursor.id);
    cursor = cursor.parentId ? folders.find((f) => f.id === cursor!.parentId) : undefined;
  }
  return names.join(' / ');
}

/** Folders in depth-first tree order with their depth - for indented pickers and menus. */
export function getFolderTreeOrder(folders: ArticleFolder[]): { folder: ArticleFolder; depth: number }[] {
  const out: { folder: ArticleFolder; depth: number }[] = [];
  const ids = new Set(folders.map((f) => f.id));
  const walk = (parentId: string | null, depth: number) => {
    folders
      .filter((f) => (parentId === null ? f.parentId === null || !ids.has(f.parentId) : f.parentId === parentId))
      .sort((a, b) => a.name.localeCompare(b.name))
      .forEach((f) => {
        if (out.some((o) => o.folder.id === f.id)) return;
        out.push({ folder: f, depth });
        walk(f.id, depth + 1);
      });
  };
  walk(null, 0);
  return out;
}

export function getArticlesForWorld(articles: Article[], worldId: string | undefined): Article[] {
  if (!worldId) return [];
  return articles.filter((a) => a.worldId === worldId);
}

export function getFoldersForWorld(folders: ArticleFolder[], worldId: string | undefined): ArticleFolder[] {
  if (!worldId) return [];
  return folders.filter((f) => f.worldId === worldId);
}

export function getArticleById(articles: Article[], id: string | undefined): Article | undefined {
  return articles.find((a) => a.id === id);
}

/** Articles link to entities (linkedEntityType/linkedEntityId), not the other way around -
 * this is the reverse lookup an entity card/form needs to find its own linked article, if any. */
export function getArticleForLinkedEntity(
  articles: Article[],
  worldId: string | undefined,
  type: ArticleLinkedEntityType,
  entityId: string | undefined,
): Article | undefined {
  if (!worldId || !entityId) return undefined;
  return articles.find((a) => a.worldId === worldId && a.linkedEntityType === type && a.linkedEntityId === entityId);
}
