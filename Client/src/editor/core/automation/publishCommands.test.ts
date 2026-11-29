import { describe, expect, it } from 'vitest';
import { Editor, type ProjectApi } from '../Editor';
import { MemorySpillStore } from '../commands/History';
import { createDocument } from '../document/createDocument';
import type { MapProjectDoc } from '../document/types';
import { MemoryJournalStore } from '../io/journal';
import { syncCodec } from '../raster/codec';
import { createAutomationRegistry, type AutomationHost } from './index';

const api: ProjectApi = {
  saveDocument: async () => ({ revision: 2 }),
  missingTiles: async () => [],
  putTile: async () => undefined,
  fetchTiles: async () => new Map(),
};

async function open(doc: MapProjectDoc): Promise<Editor> {
  return Editor.open(
    { id: 'p1', name: 'Aldmark', revision: 1, document: doc },
    { api, codec: syncCodec, journalStore: new MemoryJournalStore(), spill: new MemorySpillStore(), ramCapBytes: 1 << 24, diskCapBytes: 1 << 26, autosaveMs: 0 },
  );
}

function host(ed: Editor | null) {
  const calls: unknown[] = [];
  const events: Array<{ type: string; data?: unknown }> = [];
  const h: AutomationHost = {
    editor: () => ed,
    viewSize: () => ({ width: 100, height: 100 }),
    listProjects: async () => [],
    createProject: async () => {
      throw new Error('no');
    },
    openProject: async () => ed!,
    navigate: async () => ({ path: '/' }),
    exportProject: async () => {
      throw new Error('no');
    },
    emit: (type, data) => events.push({ type, data }),
    publishProject: async (e, opts, onProgress) => {
      calls.push({ publish: e.projectId, ...opts });
      onProgress({ pass: 'gm', phase: 'rendering', progress: 0.5, message: 'half' });
      return { steps: ['render:both'], renderedAssetId: 'a1', playerAssetId: 'a1', pending: !opts.wait, revision: 2, ms: 5 };
    },
    setAtlasHero: async (worldId, projectId) => {
      calls.push({ hero: projectId, worldId });
      return { worldId: worldId ?? 'w1', heroId: projectId, explicitHeroId: projectId };
    },
  };
  return { h, calls, events };
}

describe('publish automation', () => {
  it('project.publish runs the host publish with wait/force and forwards progress', async () => {
    const ed = await open(createDocument({ mode: 'atlas', width: 1024, height: 512 }));
    const { h, calls, events } = host(ed);
    const reg = createAutomationRegistry();
    const res = await reg.runBatch(h, [{ name: 'project.publish', args: { wait: false } }]);
    expect(res.ok).toBe(true);
    expect(res.results[0].result).toMatchObject({ renderedAssetId: 'a1', playerAssetId: 'a1', pending: true });
    expect(calls).toEqual([{ publish: 'p1', wait: false, force: false }]);
    expect(events.find((e) => e.type === 'publish.progress')?.data).toMatchObject({ projectId: 'p1', pass: 'gm' });
    ed.dispose();
  });

  it('project.publish refuses a battlemap', async () => {
    const ed = await open(createDocument({ mode: 'battlemap', width: 1024, height: 512 }));
    const res = await createAutomationRegistry().runBatch(host(ed).h, [{ name: 'project.publish', args: {} }]);
    expect(res.ok).toBe(false);
    ed.dispose();
  });

  it('atlas.setHero defaults to the open map, takes null, and needs a project without one', async () => {
    const ed = await open(createDocument({ mode: 'atlas', width: 1024, height: 512 }));
    const { h, calls } = host(ed);
    const reg = createAutomationRegistry();
    expect((await reg.runBatch(h, [{ name: 'atlas.setHero', args: {} }])).ok).toBe(true);
    expect((await reg.runBatch(h, [{ name: 'atlas.setHero', args: { worldId: 'w2', projectId: null } }])).ok).toBe(true);
    expect(calls).toEqual([{ hero: 'p1', worldId: null }, { hero: null, worldId: 'w2' }]);
    expect((await reg.runBatch(host(null).h, [{ name: 'atlas.setHero', args: {} }])).ok).toBe(false);
    ed.dispose();
  });
});
