import { beforeEach, describe, expect, it } from 'vitest';
import { Editor, type ProjectApi } from '../Editor';
import { StaticAssetCatalog, testAsset } from '../assets/types';
import { MemorySpillStore } from '../commands/History';
import { createDocument } from '../document/createDocument';
import { MemoryJournalStore } from '../io/journal';
import { syncCodec } from '../raster/codec';
import {
  beginReplaceSubstitute,
  hasSubstitutions,
  keepSubstitute,
  replaceSubstitute,
  setSubstituteHighlight,
  substituteUi,
  substitutedObjects,
  substitutionFor,
  substitutions,
} from './substitutes';

const api: ProjectApi = {
  saveDocument: async () => ({ revision: 2 }),
  missingTiles: async () => [],
  putTile: async () => undefined,
  fetchTiles: async () => new Map(),
};

let editor: Editor;
let layerId: string;

/** A map as the Wonderdraft importer leaves it: two stamps, one of them substituted. */
async function imported() {
  layerId = await editor.addLayer('stamps', 'Symbols');
  await editor.editObjects(layerId, 'seed', {
    put: [
      { id: 'wd_s0', asset: 'pine', x: 100, y: 100 },
      { id: 'wd_s1', asset: 'oak', x: 300, y: 200 },
    ],
    remove: [],
  });
  await editor.patch('report', [
    {
      path: ['raw'],
      value: {
        wonderdraft: {
          summary: { symbolsSubstituted: 1 },
          substituted: [{ objectId: 'wd_s1', layer: layerId, original: 'res://sprites/trees/Mountains_Snow_03.png', assetId: 'oak' }],
        },
      },
    },
  ]);
}

beforeEach(async () => {
  editor = await Editor.open(
    { id: 'p1', name: 'Map', revision: 1, document: createDocument({ mode: 'atlas', width: 4096, height: 2048 }) },
    { api, codec: syncCodec, journalStore: new MemoryJournalStore(), spill: new MemorySpillStore(), ramCapBytes: 256 << 20, diskCapBytes: 1 << 30, autosaveMs: 0 },
  );
  editor.assets = new StaticAssetCatalog([testAsset('pine', { name: 'Pine' }), testAsset('oak', { name: 'Oak' }), testAsset('fir', { name: 'Fir' })]);
});

describe('substituted stamps (W15)', () => {
  it('a map that never came from Wonderdraft has none', () => {
    expect(hasSubstitutions(editor)).toBe(false);
    expect(substitutions(editor).size).toBe(0);
    expect(substitutionFor(editor, 'wd_s1')).toBeUndefined();
  });

  it('reads the import report by object id, and only for stamps that are still there', async () => {
    await imported();
    expect(hasSubstitutions(editor)).toBe(true);
    expect(substitutionFor(editor, 'wd_s0')).toBeUndefined();
    expect(substitutionFor(editor, 'wd_s1')).toMatchObject({ layer: layerId, original: 'res://sprites/trees/Mountains_Snow_03.png', assetId: 'oak' });
    expect(substitutedObjects(editor).map((x) => x.obj.id)).toEqual(['wd_s1']);
    await editor.editObjects(layerId, 'delete', { put: [], remove: ['wd_s1'] });
    expect(substitutedObjects(editor)).toHaveLength(0);
  });

  it('"Keep" takes it off the list in one undo step, and undo brings it back', async () => {
    await imported();
    expect(await keepSubstitute(editor, 'wd_s1')).toBe(true);
    expect(hasSubstitutions(editor)).toBe(false);
    const snap = editor.history.snapshot();
    expect(snap.labels[snap.cursor - 1]).toBe('Keep substituted stamp');
    await editor.undo();
    expect(substitutionFor(editor, 'wd_s1')).toBeTruthy();
    expect(await keepSubstitute(editor, 'nope')).toBe(false);
  });

  it('"Replace" swaps the art AND clears the flag, as ONE undo step', async () => {
    await imported();
    const before = editor.history.snapshot().cursor;
    expect(await replaceSubstitute(editor, 'wd_s1', 'fir')).toBe(true);
    expect(editor.doc.objects[layerId].find((o) => o.id === 'wd_s1')!.asset).toBe('fir');
    expect(hasSubstitutions(editor)).toBe(false);
    const snap = editor.history.snapshot();
    expect(snap.cursor).toBe(before + 1);
    expect(snap.labels[snap.cursor - 1]).toBe('Replace substituted stamp');
    await editor.undo();
    expect(editor.doc.objects[layerId].find((o) => o.id === 'wd_s1')!.asset).toBe('oak');
    expect(substitutionFor(editor, 'wd_s1')).toBeTruthy();
  });

  it('the highlight switch and the one-shot "replace this one" are UI state, not the document', async () => {
    await imported();
    const doc = JSON.stringify(editor.doc);
    expect(substituteUi(editor).highlight).toBe(false);
    setSubstituteHighlight(editor, true);
    expect(substituteUi(editor).highlight).toBe(true);
    beginReplaceSubstitute(editor, 'wd_s1');
    expect(substituteUi(editor).replacing).toBe('wd_s1');
    // Turning the highlight off drops the armed replace with it.
    setSubstituteHighlight(editor, false);
    expect(substituteUi(editor).replacing).toBeNull();
    expect(JSON.stringify(editor.doc)).toBe(doc);
    expect(editor.history.snapshot().labels).toEqual(['Add layer "Symbols"', 'seed', 'report']);
    // A replace clears the arming.
    beginReplaceSubstitute(editor, 'wd_s1');
    await replaceSubstitute(editor, 'wd_s1', 'fir');
    expect(substituteUi(editor).replacing).toBeNull();
  });
});
