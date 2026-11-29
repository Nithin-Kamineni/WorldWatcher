import { describe, expect, it } from 'vitest';
import { categoryOfName, guessCategory, nameWords, planPackUpload } from './packUpload';

describe('your PNG packs: category guess', () => {
  it('splits names into words', () => {
    expect(nameWords('Oak_TableLarge-02')).toEqual(['oak', 'table', 'large']);
  });
  it('knows the battlemap categories, singular or plural', () => {
    expect(categoryOfName('Barrels')).toBe('containers');
    expect(categoryOfName('wooden_doors')).toBe('doors');
    expect(categoryOfName('Bookshelves')).toBe('furniture');
    expect(categoryOfName('stone floor tiles')).toBe('floors'); // category order, not word order
    expect(categoryOfName('Torches')).toBe('lighting');
    expect(categoryOfName('xyz')).toBeNull();
  });
  it('deepest folder, then the file name, then shallower folders', () => {
    expect(guessCategory('Dungeon/Furniture/oak_table.png')).toBe('furniture');
    expect(guessCategory('Dungeon/Furniture/barrel.png')).toBe('furniture');
    expect(guessCategory('Dungeon/Misc stuff 2/barrel.png')).toBe('props'); // "misc" folder
    expect(guessCategory('Dungeon/Set 2/barrel.png')).toBe('containers');
    expect(guessCategory('Trees/Set 2/thing.png')).toBe('nature');
    expect(guessCategory('Pack/Set/thing.png')).toBe('custom');
    expect(guessCategory('torch.webp')).toBe('lighting');
  });
});

describe('your PNG packs: upload plan', () => {
  it('names the pack after the top folder, skips non-images, keeps loose files in the default pack', () => {
    const plan = planPackUpload([
      { file: 1, path: 'Dungeon props/Furniture/table.png' },
      { file: 2, path: 'Dungeon props/readme.txt' },
      { file: 3, path: 'Dungeon props/Lights/candle_lit.webp' },
      { file: 4, path: 'crate.png' },
      { file: 5, path: 'photo.jpg' },
    ]);
    expect(plan.uploads).toEqual([
      { file: 4, pack: null, category: 'containers', name: 'crate' },
      { file: 1, pack: 'Dungeon props', category: 'furniture', name: 'table' },
      { file: 3, pack: 'Dungeon props', category: 'lighting', name: 'candle_lit' },
    ]);
    expect(plan.skipped).toEqual(['Dungeon props/readme.txt', 'photo.jpg']);
  });
});
