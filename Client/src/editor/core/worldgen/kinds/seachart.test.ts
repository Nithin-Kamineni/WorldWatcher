/** Plan 12 S13: sea chart - golden, determinism, soundings only on the sea and deeper away from the
 * coast, currents stay on the sea, ports on the coast in the bay, units; and the writer (one undo
 * step, reefs as ink-reef props, rose overlays, re-run replaces). */
import { describe, expect, it } from 'vitest';
import { open } from '../peopleFixtures';
import { cellIndexAt } from './crawlCommon';
import { islandGrid } from './crawlFixtures';
import { generateSeachart, removeSeachart, seachartRecordOf } from './applySeachart';
import { buildSeachart, normalizeSeachart, SEACHART_DEFAULTS, seachartFingerprint, seachartSummary } from './seachart';

describe('buildSeachart', () => {
  it('golden', () => {
    const r = buildSeachart(islandGrid(), { ...SEACHART_DEFAULTS, seed: 21, soundings: 0.6, currents: 4, ports: 5 });
    expect(seachartFingerprint(r)).toBe('34a0b0fa');
  });

  it('is deterministic and seed-sensitive', () => {
    const a = buildSeachart(islandGrid(), { ...SEACHART_DEFAULTS, seed: 2 });
    const b = buildSeachart(islandGrid(), { ...SEACHART_DEFAULTS, seed: 2 });
    const c = buildSeachart(islandGrid(), { ...SEACHART_DEFAULTS, seed: 3 });
    expect(seachartFingerprint(a)).toBe(seachartFingerprint(b));
    expect(seachartFingerprint(a)).not.toBe(seachartFingerprint(c));
  });

  it('soundings only on the sea, deeper away from the coast; currents on the sea; ports on the coast', () => {
    const g = islandGrid();
    for (const seed of [1, 2, 3]) {
      const r = buildSeachart(g, { ...SEACHART_DEFAULTS, seed, soundings: 0.8, currents: 5, ports: 4 });
      expect(r.soundings.length).toBeGreaterThan(100);
      for (const s of r.soundings) expect(g.land[cellIndexAt(g, s.x, s.y)]).toBe(0);
      const plain = r.soundings.filter((s) => !s.shoal);
      const mean = (xs: typeof plain) => xs.reduce((a, s) => a + s.depth, 0) / Math.max(1, xs.length);
      const near = plain.filter((s) => s.coastDist < 4);
      const farOff = plain.filter((s) => s.coastDist > 12);
      expect(near.length).toBeGreaterThan(3);
      expect(farOff.length).toBeGreaterThan(3);
      expect(mean(farOff)).toBeGreaterThan(mean(near) * 2);
      for (const c of r.currents) for (let i = 0; i < c.points.length; i += 2) expect(g.land[cellIndexAt(g, c.points[i], c.points[i + 1])]).toBe(0);
      expect(r.currents.every((c) => / kn$/.test(c.text))).toBe(true);
      expect(r.ports.length).toBeGreaterThan(0);
      for (const p of r.ports) {
        const i = cellIndexAt(g, p.x, p.y);
        expect(g.land[i]).toBe(1);
        expect([i - 1, i + 1, i - g.w, i + g.w].some((j) => g.land[j] === 0)).toBe(true);
      }
      // the best-sheltered port is in the bay cut into the south coast (grid 70, 52 -> px 1128, 840)
      expect(Math.hypot(r.ports[0].x - 1128, r.ports[0].y - 840)).toBeLessThan(200);
      expect(r.rose).not.toBeNull();
      expect(g.land[cellIndexAt(g, r.rose!.x, r.rose!.y)]).toBe(0);
    }
  });

  it('feet are six times fathoms; zero settings give nothing; open sea works', () => {
    const f = buildSeachart(islandGrid(), { ...SEACHART_DEFAULTS, seed: 5 });
    const ft = buildSeachart(islandGrid(), { ...SEACHART_DEFAULTS, seed: 5, unit: 'feet' });
    expect(ft.soundings.length).toBe(f.soundings.length);
    expect(Math.abs(ft.soundings[0].depth - f.soundings[0].depth * 6)).toBeLessThanOrEqual(6);
    const none = buildSeachart(islandGrid(), { ...SEACHART_DEFAULTS, soundings: 0, currents: 0, ports: 0, rose: false });
    expect(none.soundings.length + none.currents.length + none.ports.length + none.reefs.length).toBe(0);
    expect(none.rose).toBeNull();
    const open = buildSeachart(islandGrid({ noLand: true }), SEACHART_DEFAULTS);
    expect(open.soundings.length).toBeGreaterThan(0);
    expect(open.ports.length).toBe(0);
  });

  it('settings normalise and summarise', () => {
    expect(normalizeSeachart({ currents: 9, ports: -2, unit: 'metres', soundings: 2 })).toEqual({ seed: 1, soundings: 1, currents: 5, ports: 0, unit: 'fathoms', rose: true });
    expect(seachartSummary(SEACHART_DEFAULTS)).toContain('fathoms');
  });
});

describe('generateSeachart (editor writes)', () => {
  it('ONE undo step: soundings, currents, ports, reefs and the rose; re-run replaces; remove', async () => {
    const ed = await open(true);
    const before = ed.history.snapshot().labels.length;
    const out = await generateSeachart(ed, { settings: { seed: 2, ports: 2 } });
    await ed.idle();
    expect(out.applied).toBe(true);
    expect(ed.history.snapshot().labels.length).toBe(before + 1);
    expect(ed.history.snapshot().labels.at(-1)).toBe('Sea chart');
    const rec = seachartRecordOf(ed)!;
    expect(rec.counts.soundings).toBeGreaterThan(20);
    expect(ed.doc.labels.length).toBeGreaterThanOrEqual(rec.counts.soundings);
    expect(ed.doc.paths.length).toBe(rec.counts.currents);
    expect(ed.doc.overlays.length).toBe(rec.counts.rose ? 2 : 0);
    const reefs = Object.values(ed.doc.objects).flat();
    expect(reefs.length).toBe(rec.counts.reefs);
    expect(reefs.every((o) => o.asset.startsWith('gen:ink-reef:'))).toBe(true);

    const again = await generateSeachart(ed, { settings: { seed: 3 } });
    await ed.idle();
    expect(again.applied).toBe(true);
    expect(ed.doc.labels.some((l) => l.id.startsWith('sxd2.'))).toBe(false);
    expect(seachartRecordOf(ed)!.settings.ports).toBe(2);

    expect(await removeSeachart(ed)).toBe(true);
    await ed.idle();
    expect(ed.doc.labels.length + ed.doc.paths.length + ed.doc.pins.length + ed.doc.overlays.length).toBe(0);
    expect(Object.values(ed.doc.objects).flat().length).toBe(0);
    expect(seachartRecordOf(ed)).toBeNull();
  });
});
