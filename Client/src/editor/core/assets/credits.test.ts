import { describe, expect, it } from 'vitest';
import { attributionLine, usedCredits } from './credits';
import type { AssetCatalog, EditorAssetInfo } from './types';

const cat = (rows: Record<string, string | null>): AssetCatalog => ({
  get: (id) => (id in rows ? ({ id, credit: rows[id] } as unknown as EditorAssetInfo) : undefined),
  ensure: async () => undefined,
  subscribe: () => () => undefined,
});

describe('credits', () => {
  it('collects the distinct credits of the assets a map uses', () => {
    const doc = {
      objects: { s1: [{ id: 'o1', asset: 'a' }, { id: 'o2', asset: 'b' }, { id: 'o3', asset: 'a' }], s2: [{ id: 'o4', asset: 'c' }] },
    } as never;
    const c = cat({ a: 'Icon made by Lorc, https://game-icons.net', b: null, c: 'Icon made by Delapouite, https://game-icons.net' });
    expect(usedCredits(doc, c)).toEqual(['Icon made by Delapouite, https://game-icons.net', 'Icon made by Lorc, https://game-icons.net']);
  });

  it('folds game-icons credits into one line', () => {
    expect(attributionLine([])).toBe('');
    expect(attributionLine(['Icon made by Lorc, https://game-icons.net', 'Icon made by Delapouite, https://game-icons.net/'])).toBe('Icons by Delapouite, Lorc - game-icons.net, CC BY 3.0');
    expect(attributionLine(['Icon made by Lorc, https://game-icons.net', 'Texture by Someone'])).toBe('Icons by Lorc - game-icons.net, CC BY 3.0 · Texture by Someone');
  });
});
