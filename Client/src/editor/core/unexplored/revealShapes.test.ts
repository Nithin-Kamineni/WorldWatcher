import { beforeEach, describe, expect, it } from 'vitest';
import { Editor, type ProjectApi } from '../Editor';
import { MemorySpillStore } from '../commands/History';
import { createDocument } from '../document/createDocument';
import type { MapProjectDoc } from '../document/types';
import { UNEXPLORED_LAYER_ID } from '../document/unexplored';
import { MemoryJournalStore } from '../io/journal';
import { syncCodec } from '../raster/codec';
import { registerBuiltinTools } from '../tools/builtinTools';
import { hideArea } from './unexploredActions';
import { cellOutlinesAt, defaultRevealWidth, polylineDabCentres, revealAlongPath, revealCell, revealCells, revealGrid, revealPartyTrail, revealTerritory } from './revealShapes';

const api: ProjectApi = {
  saveDocument: async () => ({ revision: 2 }),
  missingTiles: async () => [],
  putTile: async () => undefined,
  fetchTiles: async () => new Map(),
};

let editor: Editor;

async function open(doc: MapProjectDoc): Promise<Editor> {
  const ed = await Editor.open(
    { id: 'p1', name: 'Map', revision: 1, document: doc },
    { api, codec: syncCodec, journalStore: new MemoryJournalStore(), spill: new MemorySpillStore(), ramCapBytes: 256 << 20, diskCapBytes: 1 << 30, autosaveMs: 0 },
  );
  registerBuiltinTools(ed);
  return ed;
}

const at = (x: number, y: number) => editor.raster.get(UNEXPLORED_LAYER_ID)?.sample(x, y) ?? 0;
const sum = () => editor.raster.get(UNEXPLORED_LAYER_ID)?.checksum() ?? 0;
const labels = () => {
  const s = editor.history.snapshot();
  return s.labels.slice(0, s.cursor);
};

beforeEach(async () => {
  editor = await open(createDocument({ mode: 'atlas', width: 4096, height: 2048 }));
});

describe('polylineDabCentres', () => {
  it('spaces centres evenly along the line, ends included', () => {
    const c = polylineDabCentres([0, 0, 10, 0, 10, 10], 4);
    const xs: Array<[number, number]> = [];
    for (let i = 0; i < c.length; i += 2) xs.push([c[i], c[i + 1]]);
    expect(xs[0]).toEqual([0, 0]);
    expect(xs.at(-1)).toEqual([10, 10]);
    for (let i = 1; i < xs.length - 1; i++) {
      const d = Math.abs(xs[i][0] - xs[i - 1][0]) + Math.abs(xs[i][1] - xs[i - 1][1]);
      expect(d).toBeLessThanOrEqual(4.0001);
    }
    expect(polylineDabCentres([5, 5], 4)).toEqual([5, 5]);
  });
});

describe('reveal along a path', () => {
  it('refuses on a map with nothing hidden, with a notice', async () => {
    expect(await revealAlongPath(editor, [100, 100, 900, 100], { widthPx: 64, softness: 0.5 })).toBe(false);
    expect(editor.notice?.message).toMatch(/unexplored/i);
    expect(labels()).toEqual([]);
  });

  it('clears a band along the path, leaves far away hidden, one undo step', async () => {
    await hideArea(editor, { kind: 'all' });
    const before = sum();
    expect(at(1000, 1000)).toBe(255);
    expect(await revealAlongPath(editor, [500, 1000, 2500, 1000, 2500, 1500], { widthPx: 120, softness: 0.3 })).toBe(true);
    await editor.idle();
    expect(labels().at(-1)).toBe('Reveal along path');
    expect(at(1000, 1000)).toBe(0);
    expect(at(2500, 1250)).toBe(0);
    expect(at(1000, 1100)).toBe(255); // 100 px off a 60 px half-width
    expect(at(3500, 300)).toBe(255);
    await editor.undo();
    expect(sum()).toBe(before);
    expect(at(1000, 1000)).toBe(255);
  });

  it('hide paints the band back; the party trail is its own labelled step', async () => {
    await hideArea(editor, { kind: 'all' });
    await revealTerritoryLike();
    expect(at(1000, 1000)).toBe(0);
    expect(await revealAlongPath(editor, [800, 1000, 1200, 1000], { widthPx: 80, softness: 0, hide: true })).toBe(true);
    expect(at(1000, 1000)).toBe(255);
    expect(await revealPartyTrail(editor, [600, 1000, 1400, 1000], defaultRevealWidth(editor.doc.canvas))).toBe(true);
    await editor.idle();
    expect(labels().at(-1)).toBe("Reveal the party's trail");
    expect(at(1000, 1000)).toBe(0);
  });

  it('continues across the seam on an equirect map', async () => {
    editor = await open(createDocument({ mode: 'atlas', width: 4096, height: 2048 }));
    editor.writeDoc([{ path: ['canvas', 'projection'], value: 'equirect' }]);
    await hideArea(editor, { kind: 'all' });
    expect(await revealAlongPath(editor, [4090, 1000, 4096, 1000], { widthPx: 200, softness: 0 })).toBe(true);
    expect(at(4050, 1000)).toBe(0);
    expect(at(40, 1000)).toBe(0); // the copy across the seam
    expect(at(400, 1000)).toBe(255);
  });
});

async function revealTerritoryLike() {
  await revealCells(editor, [{ x: 1000, y: 1000 }], { size: 600 });
}

describe('reveal by territory', () => {
  it('clears inside the outline (soft edge), keeps outside hidden, one step named after it', async () => {
    const layer = await editor.addLayer('regions', 'Kingdoms');
    await editor.editVector('regions', 'Add territory', { put: [{ id: 'r1', layer, points: [1000, 400, 2600, 400, 2600, 1600, 1000, 1600], name: 'Aldmark', colour: '#b03a2e', borderWidth: 4, borderStyle: 'solid', innerOpacity: 0.25 }], remove: [] });
    await hideArea(editor, { kind: 'all' });
    const before = sum();
    expect(await revealTerritory(editor, 'r1', { softness: 0.5 })).toBe(true);
    await editor.idle();
    expect(labels().at(-1)).toBe('Reveal Aldmark');
    expect(at(1800, 1000)).toBe(0);
    expect(at(3500, 1000)).toBe(255);
    expect(at(300, 300)).toBe(255);
    // The soft edge: somewhere near the border is partly hidden.
    let partial = false;
    for (let x = 900; x < 1100; x += 4) {
      const v = at(x, 1000);
      if (v > 0 && v < 255) partial = true;
    }
    expect(partial).toBe(true);
    await editor.undo();
    expect(sum()).toBe(before);
    expect(await revealTerritory(editor, 'nope')).toBe(false);
  });
});

describe('reveal by cell', () => {
  it('uses the map grid when it has one (square), else a hex of `size`', async () => {
    editor.writeDoc([{ path: ['canvas', 'grid'], value: { ...editor.doc.canvas.grid, kind: 'square', pxPerSquare: 200, offsetX: 0, offsetY: 0 } }]);
    await hideArea(editor, { kind: 'all' });
    const before = sum();
    expect(await revealCell(editor, 450, 450)).toBe(true);
    await editor.idle();
    expect(labels().at(-1)).toBe('Reveal cell');
    expect(at(405, 405)).toBe(0);
    expect(at(595, 595)).toBe(0);
    expect(at(395, 450)).toBe(255);
    expect(at(610, 450)).toBe(255);
    // A drag across three cells is one step.
    expect(await revealCells(editor, [{ x: 50, y: 50 }, { x: 60, y: 60 }, { x: 250, y: 50 }, { x: 450, y: 50 }])).toBe(true);
    await editor.idle();
    expect(labels().at(-1)).toBe('Reveal 3 cells');
    await editor.undo();
    await editor.undo();
    expect(sum()).toBe(before);
  });

  it('falls back to flat-top hexes on a map without a grid', async () => {
    editor.writeDoc([{ path: ['canvas', 'grid', 'kind'], value: 'none' }]);
    const g = revealGrid(editor, 300);
    expect(g.kind).toBe('hex');
    const [hex] = cellOutlinesAt(g, [{ x: 1000, y: 1000 }]);
    expect(hex).toHaveLength(12);
    await hideArea(editor, { kind: 'all' });
    expect(await revealCell(editor, 1000, 1000, { size: 300 })).toBe(true);
    expect(at(1000, 1000)).toBe(0);
    expect(at(1400, 1000)).toBe(255);
    expect(await revealCell(editor, 1000, 1000, { size: 300, hide: true })).toBe(true);
    expect(at(1000, 1000)).toBe(255);
  });
});
