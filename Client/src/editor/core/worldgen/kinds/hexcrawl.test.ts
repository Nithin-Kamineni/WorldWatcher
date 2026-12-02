/** Plan 12 S13: hex-crawl - golden, determinism, every hex classified, water over the sea, sites
 * only on land, plus the writer (one undo step, grid set, re-run replaces). */
import { describe, expect, it } from 'vitest';
import { open } from '../peopleFixtures';
import { cellIndexAt } from './crawlCommon';
import { islandGrid } from './crawlFixtures';
import { generateHexcrawl, hexcrawlRecordOf } from './applyHexcrawl';
import { buildHexcrawl, classifyHex, HEX_TERRAINS, hexCells, hexcrawlFingerprint, hexcrawlSummary, normalizeHexcrawl, HEXCRAWL_DEFAULTS } from './hexcrawl';
import type { GridGeom } from '../../overlay/grid';
import { cellAt } from '../../overlay/grid';

const GEOM: GridGeom = { kind: 'hex', pxPerSquare: 64, hexOrientation: 'flat', offsetX: 0, offsetY: 0 };

describe('buildHexcrawl', () => {
  it('golden', () => {
    const r = buildHexcrawl(islandGrid(), GEOM, { ...HEXCRAWL_DEFAULTS, seed: 7, sites: 0.2 });
    expect(hexcrawlFingerprint(r)).toBe('ef7e2a86');
  });

  it('is deterministic and seed-sensitive', () => {
    const a = buildHexcrawl(islandGrid(), GEOM, { ...HEXCRAWL_DEFAULTS, seed: 3, sites: 0.3 });
    const b = buildHexcrawl(islandGrid(), GEOM, { ...HEXCRAWL_DEFAULTS, seed: 3, sites: 0.3 });
    const c = buildHexcrawl(islandGrid(), GEOM, { ...HEXCRAWL_DEFAULTS, seed: 4, sites: 0.3 });
    expect(hexcrawlFingerprint(a)).toBe(hexcrawlFingerprint(b));
    expect(hexcrawlFingerprint(a)).not.toBe(hexcrawlFingerprint(c));
  });

  it('classifies every hex covering the canvas, water over the sea, sites only on land', () => {
    const g = islandGrid();
    const r = buildHexcrawl(g, GEOM, { ...HEXCRAWL_DEFAULTS, seed: 2, sites: 0.5 });
    expect(r.hexes.length).toBe(hexCells(GEOM, 2048, 1024).length);
    expect(r.hexes.every((h) => HEX_TERRAINS.includes(h.terrain) && h.corners.length === 12)).toBe(true);
    // every canvas point falls in a generated hex
    const keys = new Set(r.hexes.map((h) => `${h.col},${h.row}`));
    for (let y = 8; y < 1024; y += 97)
      for (let x = 8; x < 2048; x += 89) {
        const c = cellAt(GEOM, x, y)!;
        expect(keys.has(`${c.col},${c.row}`)).toBe(true);
      }
    for (const h of r.hexes) {
      const i = cellIndexAt(g, Math.min(2047, Math.max(0, h.cx)), Math.min(1023, Math.max(0, h.cy)));
      // a hex whose centre and whole neighbourhood is deep sea is water
      if (g.land[i] === 0 && (h.cx - 1024) ** 2 / 704 ** 2 + (h.cy - 512) ** 2 / 352 ** 2 > 1.4) expect(h.terrain).toBe('water');
    }
    expect(r.counts.water).toBeGreaterThan(0);
    expect(r.counts.mountains + r.counts.hills).toBeGreaterThan(0);
    expect(r.counts.lake).toBeGreaterThan(0);
    expect(r.sites.length).toBeGreaterThan(0);
    for (const s of r.sites) {
      const h = r.hexes.find((x) => x.col === s.col && x.row === s.row)!;
      expect(h.terrain === 'water' || h.terrain === 'lake').toBe(false);
    }
  });

  it('classifyHex rules', () => {
    const base = { water: 0, lake: 0, elevRel: 0.1, relief: 0, river: 0, moisture: 0.4, biome: null, rugged: 0 };
    expect(classifyHex({ ...base, water: 0.6 })).toBe('water');
    expect(classifyHex({ ...base, lake: 0.6 })).toBe('lake');
    expect(classifyHex({ ...base, elevRel: 0.7 })).toBe('mountains');
    expect(classifyHex({ ...base, elevRel: 0.4 })).toBe('hills');
    expect(classifyHex({ ...base, moisture: 0.9, elevRel: 0.05 })).toBe('swamp');
    expect(classifyHex({ ...base, moisture: 0.6 })).toBe('forest');
    expect(classifyHex({ ...base, moisture: 0.1 })).toBe('desert');
    expect(classifyHex(base)).toBe('plains');
  });

  it('settings normalise and summarise', () => {
    const s = normalizeHexcrawl({ seed: -5, sites: 7, opacity: 'x', hexPx: 12.4 });
    expect(s).toEqual({ seed: 0, sites: 1, opacity: HEXCRAWL_DEFAULTS.opacity, hexPx: 12 });
    expect(hexcrawlSummary(HEXCRAWL_DEFAULTS)).toContain('hex');
  });
});

describe('generateHexcrawl (editor writes)', () => {
  it('sets a hex grid, writes ONE undo step, re-runs replace only generated items', async () => {
    const ed = await open(true);
    const before = ed.history.snapshot().labels.length;
    const out = await generateHexcrawl(ed, { settings: { seed: 5, sites: 0.3 } });
    await ed.idle();
    expect(out.applied).toBe(true);
    expect(ed.history.snapshot().labels.length).toBe(before + 1);
    expect(ed.history.snapshot().labels.at(-1)).toBe('Hex terrain');
    expect(ed.doc.canvas.grid.kind).toBe('hex');
    expect(ed.doc.shapes.length).toBe(out.hexes);
    expect(hexcrawlRecordOf(ed)!.settings.seed).toBe(5);
    const layer = ed.doc.shapes[0].layer;
    await ed.editVector('shapes', 'hand', { put: [{ id: 'hHand', layer, kind: 'polygon', points: [1, 1, 20, 1, 20, 20], fill: { material: null, colour: '#000000', opacity: 1 } }], remove: [] });
    const again = await generateHexcrawl(ed, { settings: { seed: 6 } });
    await ed.idle();
    expect(again.applied).toBe(true);
    expect(ed.doc.shapes.some((s) => s.id === 'hHand')).toBe(true);
    expect(ed.doc.shapes.some((s) => s.id.startsWith('hxt5.'))).toBe(false);
    expect(ed.doc.shapes.filter((s) => s.id.startsWith('hxt6.')).length).toBe(again.hexes);
    expect(hexcrawlRecordOf(ed)!.settings.sites).toBe(0.3);
    await ed.undo();
    await ed.undo();
    await ed.undo();
    expect(ed.doc.shapes.length).toBe(0);
    expect(ed.doc.canvas.grid.kind).not.toBe('hex');
  });
});
