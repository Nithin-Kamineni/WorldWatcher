import { beforeEach, describe, expect, it } from 'vitest';
import { Editor, type ProjectApi } from '../Editor';
import { MemorySpillStore } from '../commands/History';
import { allLayers, createDocument } from '../document/createDocument';
import { MemoryJournalStore } from '../io/journal';
import { syncCodec } from '../raster/codec';
import { registerBuiltinTools } from '../tools/builtinTools';
import { labelUi, selectLabel } from '../labels/labelActions';
import { createAutomationRegistry, type AutomationHost } from './index';
import type { CommandRegistry } from './registry';
import { ACTIVE_LAYER, SELECTION, SHOWN_FLOOR, argsFromForm, formFields } from './paletteForms';
import { createPickerResolver, itemName, layerChoices, pickItemAt, pickerDefault, selectionIds } from './palettePickers';

const api: ProjectApi = {
  saveDocument: async () => ({ revision: 2 }),
  missingTiles: async () => [],
  putTile: async () => undefined,
  fetchTiles: async () => new Map(),
};

let editor: Editor;
let registry: CommandRegistry;
let host: AutomationHost;

beforeEach(async () => {
  editor = await Editor.open(
    { id: 'p1', name: 'Map', revision: 1, document: createDocument({ mode: 'atlas', width: 4096, height: 2048 }) },
    { api, codec: syncCodec, journalStore: new MemoryJournalStore(), spill: new MemorySpillStore(), ramCapBytes: 256 << 20, diskCapBytes: 1 << 30, autosaveMs: 0 },
  );
  registerBuiltinTools(editor);
  registry = createAutomationRegistry();
  host = {
    editor: () => editor,
    viewSize: () => ({ width: 800, height: 600 }),
    listProjects: async () => [],
    createProject: async () => {
      throw new Error('n/a');
    },
    openProject: async () => editor,
    navigate: async () => ({ path: '/' }),
    exportProject: async () => {
      throw new Error('n/a');
    },
  };
});

const run = async (name: string, args: unknown = {}) => {
  const res = await registry.runBatch(host, [{ name, args }]);
  if (!res.ok) throw new Error(res.error);
  return res.results[0].result as Record<string, any>;
};
const schemaOf = (name: string) => registry.schema().find((c) => c.name === name)!;

describe('palette pickers against a real editor (Plan/11 UI6)', () => {
  it('"Use the selection" and "Pick on the map" find the same label; deleting it is one undo step', async () => {
    const added = await run('label.add', { text: 'Harrowmere', x: 2000, y: 1000 });
    const id = added.label.id as string;
    selectLabel(editor, null);
    expect(selectionIds(editor, 'label')).toEqual([]);

    const cmd = schemaOf('label.delete');
    const fields = formFields(cmd.args, cmd.name);
    // Nothing selected: the picker starts empty (Pick on the map…), and the sentinel says why.
    expect(pickerDefault(editor, fields[0])).toBe('');
    const resolve = createPickerResolver(editor);
    expect(argsFromForm(cmd.args, fields, { ids: SELECTION }, resolve).errors.ids).toBe('No label is selected');

    // A click on the label's text picks it.
    expect(pickItemAt(editor, 'label', 2000, 1000, 6)).toBe(id);
    expect(pickItemAt(editor, 'label', 100, 100, 6)).toBeNull();
    expect(itemName(editor, 'label', id)).toBe('"Harrowmere"');

    selectLabel(editor, id);
    expect(labelUi(editor).selected).toBe(id);
    expect(pickerDefault(editor, fields[0])).toBe(SELECTION);
    const { args, frozen, errors } = argsFromForm(cmd.args, fields, { ids: SELECTION }, resolve);
    expect(errors).toEqual({});
    expect(args).toEqual({ ids: [id] });
    expect(frozen).toEqual({ ids: SELECTION });
    const before = editor.history.snapshot().cursor;
    await run(cmd.name, args);
    expect(editor.vectorItem('labels', id)).toBeUndefined();
    expect(editor.history.snapshot().cursor).toBe(before + 1);
  });

  it('layer picker: the kinds the command takes, active first; the active-layer sentinel', async () => {
    await run('label.add', { text: 'A', x: 100, y: 100 }); // makes a Labels layer
    const labels = allLayers(editor.doc).find((l) => l.kind === 'labels')!;
    const onlyLabels = layerChoices(editor, ['labels']);
    expect(onlyLabels.map((l) => l.id)).toEqual([labels.id]);
    editor.setActiveLayer(labels.id);
    const any = layerChoices(editor, null);
    expect(any[0]).toMatchObject({ id: labels.id, active: true });
    expect(any.length).toBe(allLayers(editor.doc).length);

    const cmd = schemaOf('layer.set');
    const fields = formFields(cmd.args, cmd.name);
    const layerField = fields.find((f) => f.name === 'layerId')!;
    expect(pickerDefault(editor, layerField)).toBe(ACTIVE_LAYER);
    const resolve = createPickerResolver(editor);
    expect(argsFromForm(cmd.args, fields, { layerId: ACTIVE_LAYER, visible: false }, resolve).args).toEqual({ layerId: labels.id, visible: false });
    // A command that only takes paths layers refuses an active labels layer by name.
    const pathField = formFields(schemaOf('path.join').args, 'path.join').find((f) => f.name === 'id')!;
    expect(pathField.picker).toEqual({ type: 'item', item: 'path', multiple: false });
    const shape = formFields(schemaOf('label.add').args, 'label.add').find((f) => f.name === 'layer')!;
    expect(resolve({ ...shape, picker: { type: 'layer', kinds: ['paths'] } }, ACTIVE_LAYER).error).toMatch(/not a paths layer/);
    expect(resolve(shape, SHOWN_FLOOR).value).toBe(editor.activeFloorId);
  });

  it('confirm: layer.delete and snapshot.restore ask; hotkey.reset asks only with custom keys; the bridge never asks', async () => {
    await run('label.add', { text: 'A', x: 100, y: 100 });
    await run('label.add', { text: 'B', x: 300, y: 100 });
    const labels = allLayers(editor.doc).find((l) => l.kind === 'labels')!;
    expect(registry.confirmFor('layer.delete', { layerId: labels.id }, editor)).toBe(`Delete the layer "${labels.name}" and the 2 items on it? Ctrl+Z brings it back.`);
    expect(registry.confirmFor('layer.delete', { layerId: 'nope' }, editor)).toBeNull();
    expect(registry.confirmFor('snapshot.restore', { id: 's1' }, editor)).toMatch(/Before restoring/);
    expect(registry.confirmFor('hotkey.reset', {}, editor, { keymap: () => ({}) })).toBeNull();
    expect(registry.confirmFor('hotkey.reset', {}, editor, { keymap: () => ({ 'tool.door': { both: 'Q' }, 'cmd.grid.toggle': { both: 'Ctrl+Alt+1' } }) })).toBe('This resets 2 custom keys to the defaults, in both map modes.');
    expect(registry.confirmFor('hotkey.reset', { command: 'tool.door' }, editor, { keymap: () => ({ 'tool.door': { both: 'Q' } }) })).toBeNull();
    expect(registry.confirmFor('grid.toggle', {}, editor)).toBeNull();
    // runBatch runs straight through: confirm is UI-only.
    await run('layer.delete', { layerId: labels.id });
    expect(allLayers(editor.doc).some((l) => l.id === labels.id)).toBe(false);
  });
});
