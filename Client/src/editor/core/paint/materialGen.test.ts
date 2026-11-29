import { describe, expect, it } from 'vitest';
import { bytesHash, fbm, generateMaterial, meanColour, vnoise, worley } from './materialGen';
import { GENERATED_MATERIAL_IDS, MATERIALS, defaultMaterials, flatRgb, getMaterial, layerMaterials, newLayerMaterials } from './materials';
import { createDocument } from '../document/createDocument';

/** Golden hashes at 256² (the generators are resolution-relative, so this pins the algorithm;
 * 1024² is pinned for one material below). Changing a generator changes every map painted with
 * it - do it on purpose and update these. */
const GOLDEN_256: Record<string, string> = {
  grass: 'cbbc82d8',
  'dry-grass': '88994dcd',
  dirt: '5d538774',
  mud: '5e51ebe3',
  sand: 'f48a5081',
  rock: '70547516',
  cobble: '661e2e0c',
  snow: '26d2b0ec',
  ice: 'ebbe00cf',
  'forest-floor': 'cb2642ab',
  swamp: 'd4062461',
  lava: 'db2f56b1',
  // Phase 7 battlemap floors - new goldens, added on purpose; the twelve above are unchanged.
  flagstone: '392ea293',
  planks: '20605ad9',
  water: 'f5a9407c',
};

describe('generated materials', () => {
  it('there are 15, each with a library entry', () => {
    expect(GENERATED_MATERIAL_IDS).toHaveLength(15);
    for (const id of GENERATED_MATERIAL_IDS) expect(getMaterial(id)?.source).toBe('generated');
    expect(MATERIALS.filter((m) => m.source === 'wonderdraft').map((m) => m.textureName)).toEqual(['Paper', 'Feudal', 'Vintage', 'Worn', 'Equirectangular', 'Black & White']);
  });

  it.each(GENERATED_MATERIAL_IDS)('%s is deterministic (golden hash)', (id) => {
    expect(bytesHash(generateMaterial(id, 256))).toBe(GOLDEN_256[id]);
  });

  it('grass at the real 1024² size is pinned too', () => {
    expect(bytesHash(generateMaterial('grass', 1024))).toBe('a128b93b');
  });

  it.each(GENERATED_MATERIAL_IDS)('%s tiles seamlessly (edges continue across the wrap)', (id) => {
    const N = 256;
    const img = generateMaterial(id, N);
    const px = (x: number, y: number, c: number) => img[(((y + N) % N) * N + ((x + N) % N)) * 4 + c];
    // The step across the wrap seam (column N-1 -> 0, row N-1 -> 0) must be no bigger than the
    // step between some pair of neighbouring columns / rows inside the image (a crack can run
    // along any of them, the seam included; a real seam would be an outlier).
    const step = (j: number, vertical: boolean) => {
      let s = 0;
      for (let i = 0; i < N; i++) for (let c = 0; c < 3; c++) s += vertical ? Math.abs(px(i, j, c) - px(i, j + 1, c)) : Math.abs(px(j, i, c) - px(j + 1, i, c));
      return s;
    };
    for (const vertical of [false, true]) {
      let max = 0;
      for (let j = 0; j < N - 1; j++) max = Math.max(max, step(j, vertical));
      expect(step(N - 1, vertical)).toBeLessThanOrEqual(max);
    }
  });

  it('flat colours are the textures\' means (what draws before the texture loads)', () => {
    for (const id of ['grass', 'sand', 'lava', 'flagstone', 'planks', 'water'] as const) {
      const want = flatRgb(getMaterial(id)!.flat);
      const got = flatRgb(meanColour(generateMaterial(id, 256)));
      for (let c = 0; c < 3; c++) expect(Math.abs(want[c] - got[c])).toBeLessThanOrEqual(8);
    }
  });

  it('noise primitives are periodic and in range', () => {
    for (let i = 0; i < 50; i++) {
      const x = i * 0.37;
      expect(vnoise(x, 1.3, 8, 5)).toBeCloseTo(vnoise(x + 8, 1.3 + 16, 8, 5), 12);
      const f = fbm(i / 50, 0.25, 4, 4, 9);
      expect(f).toBeGreaterThanOrEqual(0);
      expect(f).toBeLessThan(1);
      expect(fbm(i / 50, 0.25, 4, 4, 9)).toBeCloseTo(fbm(i / 50 + 1, 1.25, 4, 4, 9), 9);
      const a = worley(i / 50, 0.7, 6, 3);
      const b = worley(i / 50 + 1, 0.7, 6, 3, 0.85, { f1: 0, f2: 0, id: 0 });
      expect(a.f1).toBeCloseTo(b.f1, 9);
      expect(a.f1).toBeLessThanOrEqual(a.f2);
    }
  });

  it('a layer without a material list gets the mode default; a list is capped at 16', () => {
    expect(layerMaterials({ params: {} }, 'battlemap')).toEqual(defaultMaterials('battlemap'));
    expect(layerMaterials({ params: { materials: Array(20).fill('sand') } }, 'atlas')).toHaveLength(16);
  });

  it('battlemap floors: appended after every older material (shapes store the index), new battlemap layers start on flagstone', () => {
    const ids = MATERIALS.map((m) => m.id);
    expect(ids.slice(-3)).toEqual(['flagstone', 'planks', 'water']);
    expect(ids.indexOf('cobble')).toBe(6);
    expect(newLayerMaterials('battlemap')[0]).toBe('flagstone');
    expect(newLayerMaterials('atlas')).toEqual(defaultMaterials('atlas'));
    // A battlemap created now names its materials, so the brush starts on a floor...
    const floor = createDocument({ mode: 'battlemap', width: 1400, height: 1400 }).groups.flatMap((g) => g.layers).find((l) => l.kind === 'texturePaint')!;
    expect(layerMaterials(floor, 'battlemap')[0]).toBe('flagstone');
    // ...while an older layer without a list keeps its old default.
    expect(defaultMaterials('battlemap')[0]).toBe('cobble');
  });
});
