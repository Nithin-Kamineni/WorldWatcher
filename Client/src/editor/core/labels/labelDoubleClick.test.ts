import { beforeEach, describe, expect, it } from 'vitest';
import { Editor, type ProjectApi } from '../Editor';
import { MemorySpillStore } from '../commands/History';
import { createDocument } from '../document/createDocument';
import type { LabelItem } from '../document/labels';
import { MemoryJournalStore } from '../io/journal';
import { syncCodec } from '../raster/codec';
import { registerBuiltinTools } from '../tools/builtinTools';
import { PATH_TOOL_ID } from '../tools/pathTool';
import { TERRITORY_TOOL_ID } from '../tools/territoryTool';
import type { PointerSample } from '../tools/types';
import { LABEL_TOOL_ID, addLabel, endLabelEdit, labelUi } from './labelActions';
import { LABEL_DBL_MS, labelDoubleClickPress, type LabelPress } from './labelDoubleClick';

const api: ProjectApi = {
  saveDocument: async () => ({ revision: 2 }),
  missingTiles: async () => [],
  putTile: async () => undefined,
  fetchTiles: async () => new Map(),
};

let editor: Editor;
let label: LabelItem;
let t = 0;

const sample = (x: number, y: number, over: Partial<PointerSample> = {}): PointerSample => ({ x, y, sx: x, sy: y, pressure: 0.5, time: (t += 50), button: 0, shift: false, alt: false, ctrl: false, ...over });

/** The two presses of a double-click on the label, as CanvasInput feeds them. */
function doublePress(x = 1000, y = 600): { consumed: boolean; last: LabelPress | null } {
  let last: LabelPress | null = null;
  let consumed = false;
  for (let i = 0; i < 2; i++) {
    const r = labelDoubleClickPress(editor, sample(x, y), last);
    last = r.last;
    consumed = r.consumed;
  }
  return { consumed, last };
}

beforeEach(async () => {
  t += 10_000;
  editor = await Editor.open(
    { id: 'p1', name: 'Map', revision: 1, document: createDocument({ mode: 'atlas', width: 4096, height: 2048 }) },
    { api, codec: syncCodec, journalStore: new MemoryJournalStore(), spill: new MemorySpillStore(), ramCapBytes: 256 << 20, diskCapBytes: 1 << 30, autosaveMs: 0 },
  );
  registerBuiltinTools(editor);
  label = (await addLabel(editor, { x: 1000, y: 600, text: 'Eboron' }))!;
  expect(label).toBeTruthy();
  await endLabelEdit(editor, false);
});

describe('double-click a label (ED6a 5)', () => {
  it('opens it from a tool that is NOT the label tool, and consumes the press', () => {
    editor.setTool('stamp');
    const r = doublePress();
    expect(r.consumed).toBe(true);
    expect(editor.activeToolId).toBe(LABEL_TOOL_ID);
    expect(labelUi(editor).edit?.id).toBe(label.id);
  });

  it('works from every tool in the registry (bar the label tool itself)', () => {
    const ids = [...editor.tools.keys()];
    expect(ids.length).toBeGreaterThan(20);
    for (const id of ids) {
      if (id === LABEL_TOOL_ID) continue;
      editor.setTool(id);
      void endLabelEdit(editor, false);
      const r = doublePress();
      expect(r.consumed, `${id} should open the label`).toBe(true);
      expect(editor.activeToolId).toBe(LABEL_TOOL_ID);
    }
  });

  it('leaves the label tool to its own double-click', () => {
    editor.setTool(LABEL_TOOL_ID);
    const r = doublePress();
    expect(r.consumed).toBe(false);
    expect(r.last).toBeNull();
  });

  it('a tool mid-draft keeps its double-click (that is how it finishes)', () => {
    editor.setTool(PATH_TOOL_ID);
    editor.pointerDown(sample(1000, 600));
    editor.pointerUp(sample(1000, 600));
    expect(editor.activeTool!.midDraft!(editor)).toBe(true);
    const r = doublePress();
    expect(r.consumed).toBe(false);
    expect(editor.activeToolId).toBe(PATH_TOOL_ID);
    expect(labelUi(editor).edit).toBeNull();
  });

  it('the territory tool only keeps it while it IS drawing', () => {
    editor.setTool(TERRITORY_TOOL_ID);
    expect(editor.activeTool!.midDraft!(editor)).toBe(false);
    expect(doublePress().consumed).toBe(true);
  });

  it('two slow presses, or presses on different labels, are not a double-click', async () => {
    editor.setTool('select');
    const first = labelDoubleClickPress(editor, sample(1000, 600), null);
    expect(first.consumed).toBe(false);
    const slow = labelDoubleClickPress(editor, { ...sample(1000, 600), time: first.last!.time + LABEL_DBL_MS + 1 }, first.last);
    expect(slow.consumed).toBe(false);
    expect(labelUi(editor).edit).toBeNull();

    const other = (await addLabel(editor, { x: 2000, y: 600, text: 'Far' }))!;
    await endLabelEdit(editor, false);
    expect(other.id).not.toBe(label.id);
    const a = labelDoubleClickPress(editor, sample(1000, 600), null);
    const b = labelDoubleClickPress(editor, sample(2000, 600), a.last);
    expect(b.consumed).toBe(false);
  });

  it('a press on empty canvas forgets the previous one', () => {
    editor.setTool('select');
    const a = labelDoubleClickPress(editor, sample(1000, 600), null);
    expect(a.last?.id).toBe(label.id);
    const away = labelDoubleClickPress(editor, sample(3500, 1500), a.last);
    expect(away.last).toBeNull();
    const back = labelDoubleClickPress(editor, sample(1000, 600), away.last);
    expect(back.consumed).toBe(false);
  });
});
