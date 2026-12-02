/** R9 "one name per river / range / sea" (Plan 12 S5), the editor actions over
 * document/featureNames.ts: name a feature, make a label name one, keep the dict in step when a
 * feature label's text is edited. Each is ONE undo step (the `featureNames` doc patch and the
 * label rewrite share a history group). The sync engine (atlas/parentSync.ts) carries the dict up
 * and down the chain. No React, no Pixi. */
import { newId } from '../document/createDocument';
import { relabelDelta, withFeatureName, type FeatureKind, type FeatureName } from '../document/featureNames';
import type { LabelItem } from '../document/labels';
import type { Editor } from '../Editor';

/** Run `body` as ONE undo step, joining an open group (an automation batch) rather than nesting. */
function oneStep(editor: Editor, label: string, body: () => Promise<boolean>): Promise<boolean> {
  const own = !editor.history.grouping;
  if (own) editor.history.beginGroup({ label });
  const done = (async () => {
    try {
      return await body();
    } finally {
      if (own) await editor.history.endGroup();
    }
  })();
  if (own) editor.track(done);
  return done;
}

export interface FeatureEntry extends FeatureName {
  id: string;
  /** Labels on this map naming it. */
  labels: string[];
  /** A recorded river of this map carries the id. */
  river: boolean;
}

/** Every named feature of the map, plus labels / rivers pointing at an id with no name yet. */
export function listFeatures(editor: Editor): FeatureEntry[] {
  const names = editor.doc.featureNames ?? {};
  const out = new Map<string, FeatureEntry>();
  for (const [id, n] of Object.entries(names)) out.set(id, { id, ...n, labels: [], river: false });
  for (const l of editor.doc.labels) {
    if (!l.featureId) continue;
    let e = out.get(l.featureId);
    if (!e) out.set(l.featureId, (e = { id: l.featureId, kind: 'region', name: l.text, at: '', labels: [], river: false }));
    e.labels.push(l.id);
  }
  for (const r of editor.doc.rivers ?? []) {
    const e = out.get(r.id);
    if (e) e.river = true;
  }
  return [...out.values()];
}

/** Name (or rename) a feature and relabel every label of it on this map. One step. */
export function renameFeature(editor: Editor, id: string, kind: FeatureKind, name: string, label = 'Rename feature'): Promise<boolean> {
  const clean = name.trim();
  if (!id || !clean) return Promise.resolve(false);
  const cur = editor.doc.featureNames?.[id];
  const relabel = relabelDelta(editor.doc.labels, { [id]: { kind, name: clean, at: '' } });
  if (cur && cur.name === clean && cur.kind === kind && !relabel.length) return Promise.resolve(false);
  return oneStep(editor, label, async () => {
    await editor.patch(label, [{ path: ['featureNames'], value: withFeatureName(editor.doc.featureNames, id, kind, clean) }]);
    if (relabel.length) await editor.editVector('labels', label, { put: relabel, remove: [] });
    return true;
  });
}

/** Make label `labelId` name a feature of `kind` (null = it names nothing). A label that already
 * names a feature keeps its id (only the kind changes); otherwise it gets a new one, named by the
 * label's text. One step. */
export function setLabelFeature(editor: Editor, labelId: string, kind: FeatureKind | null): Promise<boolean> {
  const l = editor.vectorItem('labels', labelId);
  if (!l) return Promise.resolve(false);
  if (!kind) {
    if (!l.featureId) return Promise.resolve(false);
    const { featureId: _drop, ...rest } = l;
    void _drop;
    return editor.editVector('labels', 'Label names nothing', { put: [rest as LabelItem], remove: [] });
  }
  const id = l.featureId ?? newId('feat');
  return oneStep(editor, 'Label names a feature', async () => {
    if (!l.featureId) await editor.editVector('labels', 'Label names a feature', { put: [{ ...l, featureId: id }], remove: [] });
    await editor.patch('Label names a feature', [{ path: ['featureNames'], value: withFeatureName(editor.doc.featureNames, id, kind, l.text.split('\n')[0]) }]);
    return true;
  });
}

/** After a feature label's text was edited: the feature takes the new name, and its other labels
 * follow. Call inside (or right after) the edit; a no-op for a label naming nothing. */
export function syncFeatureFromLabel(editor: Editor, label: LabelItem | null): Promise<boolean> {
  if (!label?.featureId) return Promise.resolve(false);
  const cur = editor.doc.featureNames?.[label.featureId];
  const name = label.text.split('\n')[0].trim();
  if (!name || cur?.name === name) return Promise.resolve(false);
  return renameFeature(editor, label.featureId, cur?.kind ?? 'region', name, 'Rename feature');
}
