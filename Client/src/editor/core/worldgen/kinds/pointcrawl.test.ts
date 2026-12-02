/** Plan 12 S13: point-crawl - golden, determinism, connected, degree cap, times grow with length,
 * sites on land, travel text; and the writer (one undo step, graph in the Sites layer params,
 * re-run replaces only generated items, remove). */
import { describe, expect, it } from 'vitest';
import { Editor } from '../../Editor';
import { CommandRegistry } from '../../automation/registry';
import { registerCrawlCommands } from '../../automation/crawlCommands';
import { MemorySpillStore } from '../../commands/History';
import { createDocument } from '../../document/createDocument';
import { MemoryJournalStore } from '../../io/journal';
import { syncCodec } from '../../raster/codec';
import { api, open } from '../peopleFixtures';

async function openBattlemap(): Promise<Editor> {
  const doc = createDocument({ mode: 'battlemap', width: 700, height: 700, pxPerSquare: 70, feetPerSquare: 5 });
  return Editor.open(
    { id: 'b1', name: 'Room', revision: 1, document: doc },
    { api, codec: syncCodec, journalStore: new MemoryJournalStore(), spill: new MemorySpillStore(), ramCapBytes: 64 << 20, diskCapBytes: 1 << 30, autosaveMs: 0 },
  );
}
import { cellIndexAt } from './crawlCommon';
import { islandGrid } from './crawlFixtures';
import { generatePointcrawl, pointcrawlRecordOf, removePointcrawl } from './applyPointcrawl';
import { buildPointcrawl, MAX_DEGREE, normalizePointcrawl, POINTCRAWL_DEFAULTS, pointcrawlConnected, pointcrawlFingerprint, pointcrawlSummary, travelText } from './pointcrawl';

describe('buildPointcrawl', () => {
  it('golden', () => {
    const r = buildPointcrawl(islandGrid(), { ...POINTCRAWL_DEFAULTS, seed: 11, sites: 18, links: 0.6 });
    expect(pointcrawlFingerprint(r)).toBe('87b5090a');
  });

  it('is deterministic and seed-sensitive', () => {
    const a = buildPointcrawl(islandGrid(), { ...POINTCRAWL_DEFAULTS, seed: 2 });
    const b = buildPointcrawl(islandGrid(), { ...POINTCRAWL_DEFAULTS, seed: 2 });
    const c = buildPointcrawl(islandGrid(), { ...POINTCRAWL_DEFAULTS, seed: 3 });
    expect(pointcrawlFingerprint(a)).toBe(pointcrawlFingerprint(b));
    expect(pointcrawlFingerprint(a)).not.toBe(pointcrawlFingerprint(c));
  });

  it('is connected, caps degree at 4, keeps sites on land, and times grow with length', () => {
    for (const seed of [1, 5, 9, 13]) {
      for (const links of [0, 0.5, 1]) {
        const g = islandGrid();
        const r = buildPointcrawl(g, { seed, sites: 30, links, pace: 'normal' });
        expect(r.nodes.length).toBe(30);
        expect(pointcrawlConnected(r)).toBe(true);
        const deg = new Array(r.nodes.length).fill(0);
        for (const e of r.edges) {
          deg[e.a]++;
          deg[e.b]++;
        }
        expect(Math.max(...deg)).toBeLessThanOrEqual(MAX_DEGREE);
        expect(r.edges.length).toBeGreaterThanOrEqual(r.nodes.length - 1);
        for (const n of r.nodes) expect(g.land[cellIndexAt(g, n.x, n.y)]).toBe(1);
        expect(new Set(r.nodes.map((n) => n.name)).size).toBe(r.nodes.length);
        expect(r.nodes.some((n) => n.kind === 'town')).toBe(true);
      }
    }
    // flat map (no heights): time is exactly proportional to length
    const flat = islandGrid();
    (flat.elevM as Int16Array).fill(0);
    const r = buildPointcrawl(flat, { seed: 4, sites: 20, links: 1, pace: 'normal' });
    const len = (e: (typeof r.edges)[number]) => Math.hypot(e.points[4] - e.points[0], e.points[5] - e.points[1]);
    const sorted = [...r.edges].sort((x, y) => len(x) - len(y));
    for (let i = 1; i < sorted.length; i++) expect(sorted[i].hours).toBeGreaterThanOrEqual(sorted[i - 1].hours);
    // a slower pace takes longer
    const slow = buildPointcrawl(flat, { seed: 4, sites: 20, links: 1, pace: 'slow' });
    expect(slow.edges[0].hours).toBeGreaterThan(r.edges[0].hours);
    // more links = more trails
    expect(buildPointcrawl(flat, { seed: 4, sites: 20, links: 1, pace: 'normal' }).edges.length).toBeGreaterThan(buildPointcrawl(flat, { seed: 4, sites: 20, links: 0, pace: 'normal' }).edges.length);
  });

  it('works on a blank map (no land) and assumes a scale without one', () => {
    const r = buildPointcrawl(islandGrid({ noLand: true, kmPerPx: null }), { ...POINTCRAWL_DEFAULTS, sites: 10 });
    expect(r.nodes.length).toBe(10);
    expect(r.scaleAssumed).toBe(true);
    expect(pointcrawlConnected(r)).toBe(true);
  });

  it('travel text', () => {
    expect(travelText(0.2)).toBe('1 h');
    expect(travelText(6)).toBe('6 h');
    expect(travelText(8)).toBe('1 day');
    expect(travelText(12)).toBe('1½ days');
    expect(travelText(16)).toBe('2 days');
  });

  it('settings normalise and summarise', () => {
    expect(normalizePointcrawl({ sites: 99, links: -1, pace: 'run' })).toEqual({ seed: 1, sites: 40, links: 0, pace: 'normal' });
    expect(pointcrawlSummary(POINTCRAWL_DEFAULTS)).toContain('16 sites');
  });
});

describe('generatePointcrawl (editor writes)', () => {
  it('ONE undo step, graph in the Sites layer, re-run replaces only generated items, remove', async () => {
    const ed = await open(true);
    const before = ed.history.snapshot().labels.length;
    const out = await generatePointcrawl(ed, { settings: { seed: 3, sites: 12 } });
    await ed.idle();
    expect(out.applied).toBe(true);
    expect(ed.history.snapshot().labels.length).toBe(before + 1);
    expect(ed.history.snapshot().labels.at(-1)).toBe('Point-crawl');
    const rec = pointcrawlRecordOf(ed)!;
    expect(rec.nodes.length).toBe(12);
    expect(ed.doc.pins.length).toBe(12);
    expect(ed.doc.paths.length).toBe(rec.edges.length);
    expect(ed.doc.labels.length).toBe(12 + rec.edges.length);
    expect(rec.nodes.every((n) => ed.doc.pins.some((p) => p.id === n.id))).toBe(true);
    // pins carry no names
    expect(ed.doc.pins.every((p) => !('name' in p))).toBe(true);

    const pinLayer = ed.doc.pins[0].layer;
    await ed.editVector('pins', 'hand', { put: [{ id: 'nHand', layer: pinLayer, x: 10, y: 10 }], remove: [] });
    const again = await generatePointcrawl(ed, { settings: { seed: 4 } });
    await ed.idle();
    expect(again.applied).toBe(true);
    expect(ed.doc.pins.some((p) => p.id === 'nHand')).toBe(true);
    expect(ed.doc.pins.some((p) => p.id.startsWith('pcn3.'))).toBe(false);
    expect(pointcrawlRecordOf(ed)!.settings.sites).toBe(12);

    // through the registry: a battlemap is refused, info reads the graph
    const reg = new CommandRegistry();
    registerCrawlCommands(reg);
    const host = (e: typeof ed) => ({ editor: () => e, viewSize: () => ({ width: 800, height: 600 }) }) as never;
    const res = await reg.runBatch(host(ed), [{ name: 'pointcrawl.info', args: {} }], { label: 'test' });
    const info = res.results[0].result as { pointcrawl: boolean; nodes: unknown[] };
    expect(info.pointcrawl).toBe(true);
    expect(info.nodes.length).toBe(12);
    const battle = await openBattlemap();
    const refused = await reg.runBatch(host(battle), [{ name: 'pointcrawl.generate', args: {} }], { label: 'test' });
    expect(refused.ok).toBe(false);
    expect(refused.error).toContain('atlas');

    expect(await removePointcrawl(ed)).toBe(true);
    await ed.idle();
    expect(ed.doc.pins.map((p) => p.id)).toEqual(['nHand']);
    expect(ed.doc.paths.length).toBe(0);
    expect(pointcrawlRecordOf(ed)).toBeNull();
  });
});
