import { describe, expect, it } from 'vitest';
import { buildPlaceArticle, getPlacePreset } from './placeArticle';

describe('buildPlaceArticle', () => {
  it('files rolled slots as fields and the overview in slot order', () => {
    const article = buildPlaceArticle({
      worldId: 'w', placeType: 'building', id: 'a1', now: 7,
      results: { name: 'The Copper Kettle', buildingType: 'Tavern', owner: 'A retired soldier', secret: '' },
      slotOrder: ['name', 'owner', 'buildingType', 'secret'],
      manual: { city: 'Ashcombe' },
      tags: ['tavern'],
    });
    expect(article).toMatchObject({ id: 'a1', worldId: 'w', category: 'building', name: 'The Copper Kettle', visibility: 'gm', createdAt: 7 });
    expect(article.fieldValues).toEqual({ buildingType: 'Tavern', owner: 'A retired soldier', locationUnder: 'Ashcombe', city: 'Ashcombe' });
    expect(article.tags).toEqual(['building', 'tavern']);
    expect(article.body).toBe('<h2>Generated overview</h2><p><strong>Owner:</strong> A retired soldier</p><p><strong>Building type:</strong> Tavern</p>');
  });
  it('names an unnamed place after its type', () => {
    expect(buildPlaceArticle({ worldId: 'w', placeType: 'dungeon', results: {}, slotOrder: [] }).name).toBe('Unnamed Dungeon');
  });
});

describe('place presets', () => {
  it('the Tavern is a Building with its type pinned', () => {
    const tavern = getPlacePreset('tavern');
    expect(tavern.placeType).toBe('building');
    expect(tavern.fixed?.buildingType).toBe('Tavern');
  });
  it('falls back to the first preset for an unknown id', () => {
    expect(getPlacePreset('nope').id).toBe('settlement');
  });
});
