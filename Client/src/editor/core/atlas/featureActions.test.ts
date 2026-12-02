import { describe, expect, it } from 'vitest';
import { Editor, type ProjectApi } from '../Editor';
import { MemorySpillStore } from '../commands/History';
import { createDocument } from '../document/createDocument';
import { MemoryJournalStore } from '../io/journal';
import { syncCodec } from '../raster/codec';
import { endLabelEdit, beginLabelEdit, setLabelEditText } from '../labels/labelActions';
import { listFeatures, renameFeature, setLabelFeature } from './featureActions';

const api: ProjectApi = {
  saveDocument: async () => ({ revision: 2 }),
  missingTiles: async () => [],
  putTile: async () => undefined,
  fetchTiles: async () => new Map(),
};

async function open(): Promise<Editor> {
  const doc = createDocument({ mode: 'atlas', width: 2048, height: 1024 });
  doc.groups.find((g) => g.id === 'overlay')!.layers.push({ id: 'labels_a', kind: 'labels', name: 'Names', visible: true, locked: false, opacity: 1, blend: 'normal', gmOnly: false, params: {} });
  doc.labels = [
    { id: 'l1', layer: 'labels_a', text: 'Old River', x: 100, y: 100, font: 'IM Fell DW Pica', size: 40, colour: '#000000', featureId: 'rv1' },
    { id: 'l2', layer: 'labels_a', text: 'Old River', x: 500, y: 300, font: 'IM Fell DW Pica', size: 40, colour: '#000000', featureId: 'rv1' },
    { id: 'l3', layer: 'labels_a', text: 'Grey Sea', x: 900, y: 600, font: 'IM Fell DW Pica', size: 40, colour: '#000000' },
  ];
  return Editor.open(
    { id: 'p1', name: 'Map', revision: 1, document: doc },
    { api, codec: syncCodec, journalStore: new MemoryJournalStore(), spill: new MemorySpillStore(), ramCapBytes: 64 << 20, diskCapBytes: 1 << 30, autosaveMs: 0 },
  );
}

describe('feature names (R9, Plan 12 S5)', () => {
  it('rename relabels every label of the feature, as one undo step', async () => {
    const ed = await open();
    await renameFeature(ed, 'rv1', 'river', 'Silverrun');
    await ed.idle();
    expect(ed.doc.featureNames?.rv1).toMatchObject({ kind: 'river', name: 'Silverrun' });
    expect(ed.doc.labels.filter((l) => l.featureId === 'rv1').map((l) => l.text)).toEqual(['Silverrun', 'Silverrun']);
    await ed.undo();
    expect(ed.doc.featureNames?.rv1).toBeUndefined();
    expect(ed.doc.labels.find((l) => l.id === 'l1')!.text).toBe('Old River');
    ed.dispose();
  });

  it('a label can be made to name a feature, and editing its text renames it', async () => {
    const ed = await open();
    await setLabelFeature(ed, 'l3', 'sea');
    await ed.idle();
    const id = ed.doc.labels.find((l) => l.id === 'l3')!.featureId!;
    expect(id).toBeTruthy();
    expect(ed.doc.featureNames?.[id]).toMatchObject({ kind: 'sea', name: 'Grey Sea' });
    expect(listFeatures(ed).find((f) => f.id === id)!.labels).toEqual(['l3']);

    await renameFeature(ed, 'rv1', 'river', 'Silverrun');
    beginLabelEdit(ed, 'l1');
    setLabelEditText(ed, 'Silver Run', 0, 10);
    await endLabelEdit(ed, true);
    await ed.idle();
    expect(ed.doc.featureNames?.rv1.name).toBe('Silver Run');
    expect(ed.doc.labels.find((l) => l.id === 'l2')!.text).toBe('Silver Run');
    // The text edit and the rename are one step.
    await ed.undo();
    expect(ed.doc.featureNames?.rv1.name).toBe('Silverrun');
    expect(ed.doc.labels.find((l) => l.id === 'l1')!.text).toBe('Silverrun');

    await setLabelFeature(ed, 'l3', null);
    await ed.idle();
    expect(ed.doc.labels.find((l) => l.id === 'l3')!.featureId).toBeUndefined();
    ed.dispose();
  });
});
