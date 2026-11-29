import { describe, expect, it } from 'vitest';
import { cleanName, generateName, nextNameSeed, pickEntry, rollName, setNameSource, type NameColumn, type NameSource, type NameTableRows } from './names';

const col = (entries: Array<Partial<NameColumn['entries'][number]>>, sides = entries.length): NameColumn => ({
  name: 'Name',
  dieCount: 1,
  dieSides: sides,
  dieModifier: 0,
  entries: entries.map((e, i) => ({ min: i + 1, max: i + 1, weight: null, kind: 'text', text: null, ...e })),
});

const SETTLEMENTS: NameTableRows = {
  id: 't-settle',
  name: 'Settlement Name',
  combineTemplate: null,
  columns: [col(['Briar Hollow', 'Dunmere', 'Emberwick', 'Fallowford', 'Greyhaven', 'Holloway', 'Ironmoor', 'Juniper Cross'].map((text) => ({ text })))],
};

const TWO_PART: NameTableRows = {
  id: 't-two',
  name: 'Two part',
  combineTemplate: '{Prefix}{Suffix}',
  columns: [
    { ...col(['Ash', 'Thorn', 'Wolf'].map((text) => ({ text }))), name: 'Prefix' },
    { ...col(['wick', 'mere', 'ford', 'haven'].map((text) => ({ text }))), name: 'Suffix' },
  ],
};

const REF: NameTableRows = {
  id: 't-ref',
  name: 'Ref',
  combineTemplate: null,
  columns: [col([{ kind: 'table_ref', targetTableId: 't-settle', text: 'roll on Settlement Name' }])],
};

const load = async (id: string) => ({ 't-settle': SETTLEMENTS, 't-two': TWO_PART, 't-ref': REF })[id]!;

describe('name generator', () => {
  it('is seeded and deterministic: golden names for fixed seeds', async () => {
    const seeds = [1, 2, 3, 42, 1234567];
    const a = await Promise.all(seeds.map((s) => rollName(SETTLEMENTS, s, load)));
    const b = await Promise.all(seeds.map((s) => rollName(SETTLEMENTS, s, load)));
    expect(a).toEqual(b);
    // Golden: changing the hash or the pick order changes every saved seed's name - on purpose only.
    expect(a).toMatchInlineSnapshot(`
      [
        "Ironmoor",
        "Briar Hollow",
        "Ironmoor",
        "Briar Hollow",
        "Holloway",
      ]
    `);
    expect(await rollName(TWO_PART, 7, load)).toMatchInlineSnapshot(`"Thornford"`);
  });

  it('reroll walks seeds and reaches every row of a small table', async () => {
    const seen = new Set<string>();
    let s = 1;
    for (let i = 0; i < 200; i++) {
      seen.add(await rollName(SETTLEMENTS, s, load));
      s = nextNameSeed(s);
    }
    expect(seen.size).toBe(8);
  });

  it('follows table refs, and falls back to weights when ranges miss', async () => {
    const r = await rollName(REF, 5, load);
    expect(SETTLEMENTS.columns[0].entries.map((e) => e.text)).toContain(r);
    // d20 over 3 sparse rows: the miss falls back to a weighted pick, never null.
    const sparse = col([{ text: 'A', min: 1, max: 1 }, { text: 'B', min: 2, max: 2, weight: 3 }, { text: 'C', min: 20, max: 20 }], 20);
    for (let s = 0; s < 50; s++) expect(['A', 'B', 'C']).toContain(pickEntry(sparse, s, 1)!.text);
    // Unranged reference tables pick by weight.
    const weighted = col([{ text: 'Never', min: null, max: null, weight: 0 }, { text: 'Always', min: null, max: null, weight: 5 }], 0);
    for (let s = 0; s < 20; s++) expect(pickEntry(weighted, s, 1)!.text).toBe('Always');
  });

  it('cleans printed roll numbers, glosses and kind suffixes', () => {
    expect(cleanName('03-04 Art')).toBe('Art');
    expect(cleanName('3 Baeshra (animal)')).toBe('Baeshra');
    expect(cleanName('Berleben Town')).toBe('Berleben');
    expect(cleanName('Ashguard Garrison Military outpost')).toBe('Ashguard Garrison');
    expect(cleanName('Town')).toBe('Town');
    expect(cleanName('  The   Silver Eel ')).toBe('The Silver Eel');
  });

  it('generateName goes through the editor\'s source: most useful table first, or a chosen one', async () => {
    const editor = {};
    expect(await generateName(editor, 'settlement', 1)).toBeNull();
    const src: NameSource = {
      tables: async (kind) => (kind === 'settlement' ? [{ id: 't-settle', name: 'Settlement Name' }, { id: 't-two', name: 'Two part' }] : []),
      rows: load,
    };
    setNameSource(editor, src);
    const a = await generateName(editor, 'settlement', 42);
    expect(a).toMatchObject({ tableId: 't-settle', tableName: 'Settlement Name', seed: 42 });
    expect(a!.text).toBe(await rollName(SETTLEMENTS, 42, load));
    const b = await generateName(editor, 'settlement', 7, 't-two');
    expect(b!.text).toBe('Thornford');
    expect(await generateName(editor, 'water', 1)).toBeNull();
  });
});
