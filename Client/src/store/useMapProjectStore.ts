import { create } from 'zustand';
import { apiMapProjectToSummary } from '../api/adapters';
import { createMapProject, deleteMapProject, listMapProjects } from '../api/resources/mapProjects';
import { createDocument, type NewMapOptions } from '../editor/core/document/createDocument';
import type { MapProjectSummary } from '../types/mapProject';

/** Map editor projects as list rows (Atlas page, Maps page, route slugs). The open project's
 * document lives in the editor core, not here - this store never holds a document. */
interface MapProjectState {
  projects: MapProjectSummary[];
  loadedWorlds: Record<string, true>;
  loading: boolean;
  loadForWorld: (worldId: string, force?: boolean) => Promise<void>;
  create: (input: { worldId: string; campaignId?: string | null; name: string } & NewMapOptions) => Promise<MapProjectSummary>;
  remove: (id: string) => Promise<void>;
  /** Keep a row in step with the editor (rename, revision, rendered asset). */
  upsert: (row: MapProjectSummary) => void;
}

export const useMapProjectStore = create<MapProjectState>()((set, get) => ({
  projects: [],
  loadedWorlds: {},
  loading: false,

  loadForWorld: async (worldId, force = false) => {
    if (!worldId || (get().loadedWorlds[worldId] && !force)) return;
    set({ loading: true });
    try {
      const page = await listMapProjects({ world_id: worldId, limit: 500 });
      const rows = page.items.map(apiMapProjectToSummary);
      set((s) => ({
        projects: [...s.projects.filter((p) => p.worldId !== worldId), ...rows],
        loadedWorlds: { ...s.loadedWorlds, [worldId]: true },
      }));
    } finally {
      set({ loading: false });
    }
  },

  create: async ({ worldId, campaignId = null, name, ...opts }) => {
    const document = createDocument(opts);
    const res = await createMapProject({
      world_id: worldId,
      campaign_id: campaignId,
      mode: opts.mode,
      name: name.trim() || (opts.mode === 'atlas' ? 'Untitled map' : 'Untitled battlemap'),
      width: document.canvas.width,
      height: document.canvas.height,
      document,
    });
    const row = apiMapProjectToSummary(res);
    get().upsert(row);
    return row;
  },

  remove: async (id) => {
    await deleteMapProject(id);
    set((s) => ({ projects: s.projects.filter((p) => p.id !== id) }));
  },

  upsert: (row) =>
    set((s) => {
      const i = s.projects.findIndex((p) => p.id === row.id);
      if (i < 0) return { projects: [row, ...s.projects] };
      const projects = s.projects.slice();
      projects[i] = row;
      return { projects };
    }),
}));
