import { describe, expect, it } from 'vitest';
import { CATEGORY_KEYWORDS, categoryOfName, guessCategory, nameWords, planPackUpload } from './packUpload';
import cases from './packUpload.cases.json';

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

// Plan/11 UI5: the SAME cases the server's .zip upload runs (Server/tests/test_pack_upload.py).
describe('your PNG packs: shared cases with the server', () => {
  it('has the same keyword table', () => {
    expect(cases.keywords).toEqual(CATEGORY_KEYWORDS.map(([c, words]) => [c, [...words]]));
  });
  it.each(cases.nameWords)('nameWords($name)', ({ name, expect: want }) => {
    expect(nameWords(name)).toEqual(want);
  });
  it.each(cases.categoryOfName)('categoryOfName($name)', ({ name, expect: want }) => {
    expect(categoryOfName(name)).toBe(want);
  });
  it.each(cases.guessCategory)('guessCategory($path)', ({ path, expect: want }) => {
    expect(guessCategory(path)).toBe(want);
  });
  it.each(cases.plan.map((c, i) => ({ ...c, i })))('plan case $i', ({ paths, uploads, skipped }) => {
    const plan = planPackUpload(paths.map((p) => ({ file: p, path: p })));
    expect(plan.uploads.map((u) => ({ path: u.file, pack: u.pack, category: u.category, name: u.name }))).toEqual(uploads);
    expect(plan.skipped).toEqual(skipped);
  });
});
