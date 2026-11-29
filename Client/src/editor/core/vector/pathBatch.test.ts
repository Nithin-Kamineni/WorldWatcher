import { describe, expect, it } from 'vitest';
import type { PathItem } from '../document/vector';
import { CHUNK_SPREAD, chunkPaths, idHash, mergePathStrokes, pathStroke, sameChunk } from './pathBatch';

const path = (id: string, style: PathItem['style'] = 'dashed', x = 0, extra: Partial<PathItem> = {}): PathItem => ({
  id,
  layer: 'L',
  points: [x, 0, x + 100, 50, x + 200, 0],
  style,
  colour: '#ff8000',
  width: 6,
  ...extra,
});

describe('path batching', () => {
  it('pathStroke is cached per item identity', () => {
    const p = path('a');
    expect(pathStroke(p)).toBe(pathStroke(p));
    expect(pathStroke({ ...p })).not.toBe(pathStroke(p));
    expect(pathStroke(p).period).toBeCloseTo(18); // dashed: 3 widths
  });

  it('chunks break on style changes and keep draw order', () => {
    const items = [path('a'), path('b'), path('c', 'road'), path('d')];
    const chunks = chunkPaths(items);
    expect(chunks.map((c) => c.style)).toEqual(expect.arrayContaining(['dashed', 'road']));
    expect(chunks.flatMap((c) => c.items)).toEqual(items);
    for (const c of chunks) for (const it of c.items) expect(it.style).toBe(c.style);
  });

  it('boundaries are content-defined: editing one path leaves the other chunks identical', () => {
    const items = Array.from({ length: 200 }, (_, i) => path(`p${i}`, 'solid', i * 10));
    const before = chunkPaths(items);
    expect(before.length).toBeGreaterThan(200 / (CHUNK_SPREAD * 4));
    const edited = items.slice();
    edited[77] = { ...items[77], colour: '#000000' };
    const after = chunkPaths(edited);
    expect(after.length).toBe(before.length);
    const changed = after.filter((c, i) => !sameChunk(c.items, before[i].items));
    expect(changed).toHaveLength(1);
    expect(changed[0].items).toContain(edited[77]);
    // Inserting a path changes only its own chunk too.
    const inserted = [...items.slice(0, 50), path('zz-new', 'solid', 3), ...items.slice(50)];
    const ins = chunkPaths(inserted);
    const keep = new Set(before.map((c) => c.items.map((i) => i.id).join()));
    expect(ins.filter((c) => !keep.has(c.items.map((i) => i.id).join())).length).toBeLessThanOrEqual(1);
    expect(idHash('abc')).toBe(idHash('abc'));
  });

  it('merges strokes: indices offset, u in repeats, colour per vertex', () => {
    const a = path('a', 'dashed', 0, { opacity: 0.5 });
    const b = path('b', 'dashed', 300, { colour: '#0000ff' });
    const m = mergePathStrokes([a, b]);
    const na = pathStroke(a).positions.length / 2;
    const nb = pathStroke(b).positions.length / 2;
    expect(m.positions.length).toBe((na + nb) * 2);
    expect(m.indices.length).toBe(pathStroke(a).indices.length + pathStroke(b).indices.length);
    expect(Math.max(...m.indices)).toBe(na + nb - 1);
    expect(m.indices[pathStroke(a).indices.length]).toBeGreaterThanOrEqual(na);
    // last u of a = its length / period
    const sa = pathStroke(a);
    expect(m.uvs[(na - 1) * 2]).toBeCloseTo(sa.length / sa.period, 4);
    expect([...m.colours.slice(0, 4)]).toEqual([1, 128 / 255, 0, 0.5].map((v) => Math.fround(v)));
    expect([...m.colours.slice(na * 4, na * 4 + 4)]).toEqual([0, 0, 1, 1]);
  });
});
