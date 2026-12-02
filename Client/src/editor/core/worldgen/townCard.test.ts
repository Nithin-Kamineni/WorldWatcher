/** Plan 12 S7: the town card - facts in order with the DM's overrides, "why here" sentences,
 * nearby places (the export's source always), env tags, tier words, and `setTownFact` as ONE undo
 * step. Fixtures in peopleFixtures.ts (a hand-made people + society result). */
import { afterEach, describe, expect, it } from 'vitest';
import { peopleRecordOf, setPeopleRunner, settleWorld, syncPeopleRunner } from './applyPeople';
import { fakeRunner, open } from './peopleFixtures';
import { roundedPopulation, setTownFact, townCardFor, whyHereSentence } from './townCard';
import { TOWN_FACT_KEYS } from './townCardTypes';

afterEach(() => setPeopleRunner(syncPeopleRunner));

async function settled() {
  const ed = await open();
  setPeopleRunner(fakeRunner());
  await settleWorld(ed, { settings: { seed: 7 }, factionSink: null, creatureSink: null });
  await ed.idle();
  const rec = peopleRecordOf(ed)!;
  return { ed, rec, harrow: rec.settlements[0].pinId, kell: rec.settlements[1].pinId, ditch: rec.settlements[2].pinId };
}

describe('townCardFor', () => {
  it('builds the card: name, kind, where, tier, facts in order', async () => {
    const { ed, harrow } = await settled();
    const card = townCardFor(ed, harrow)!;
    expect(card).toMatchObject({ name: 'Harrowford', tier: 'capital', kindLabel: 'Capital', where: 'Asterra North, Asterra', realmName: 'Asterra', tierLabel: 'Tier 2 · major' });
    expect(card.facts.map((f) => f.key)).toEqual([...TOWN_FACT_KEYS]);
    const fact = (k: string) => card.facts.find((f) => f.key === k)!;
    expect(fact('people').value).toBe('41,000 · mostly Valdic');
    expect(fact('why').value).toBe('A sheltered harbour on the coast');
    expect(fact('export').value).toBeTruthy();
    expect(fact('export').rarity).toBeGreaterThanOrEqual(1);
    expect(fact('imports').value.split(', ')).toHaveLength(2);
    expect(fact('faith').value).toBe('The Tide Mother');
    expect(fact('trade').value).toMatch(/ to Kell, 3 days by road$/);
    expect(fact('demographics').value).toBe('1,031 soldiers · 3 inns · 2 temples · 1 caster for hire');
    expect(card.facts.every((f) => !f.edited && f.value === f.generated)).toBe(true);
    expect(card.arms).toBeTruthy();
    expect(card.realmArms).toBeTruthy();
    expect(card.x).toBe(200);
  });

  it('faith notes: heresy and missionary front', async () => {
    const { ed, kell, ditch } = await settled();
    expect(townCardFor(ed, kell)!.facts.find((f) => f.key === 'faith')!.note).toBe('Heresy: The Low Tide');
    expect(townCardFor(ed, ditch)!.facts.find((f) => f.key === 'faith')!.note).toMatch(/^Missionaries of The Forge Father/);
    expect(townCardFor(ed, ditch)!.tierLabel).toBe('Tier 5 · local');
    expect(townCardFor(ed, ditch)!.arms).toBeNull();
  });

  it('nearby: the export source always, then the nearest places within reach', async () => {
    const { ed, harrow, kell } = await settled();
    const near = townCardFor(ed, harrow)!.nearby;
    expect(near.length).toBeLessThanOrEqual(5);
    expect(near.find((n) => n.kind === 'source')).toMatchObject({ letter: 'M', name: 'Salt pans', detail: 'source of the export' });
    // the ruin at (320, 220) is ~139 px away - beyond the ~90 km (three days) reach at this map's scale
    expect(near.some((n) => n.kind === 'ruin')).toBe(false);
    // Kell's iron mine is its source; Gravewatch castle sits 57 px away
    const kn = townCardFor(ed, kell)!.nearby;
    expect(kn[0]).toMatchObject({ kind: 'source', name: 'Iron mine' });
    expect(kn.find((n) => n.kind === 'stronghold')).toMatchObject({ letter: 'S', name: 'Gravewatch' });
    expect(kn.find((n) => n.kind === 'stronghold')!.detail).toMatch(/^\d+ km · castle$/);
    const ds = kn.map((n) => Math.hypot(n.x - 420, n.y - 160));
    expect([...ds].sort((a, b) => a - b)).toEqual(ds);
  });

  it('env tags: coast for a port, urban for a capital', async () => {
    const { ed, harrow, ditch } = await settled();
    expect(townCardFor(ed, harrow)!.env).toEqual(expect.arrayContaining(['env:coast', 'env:urban']));
    expect(townCardFor(ed, ditch)!.env).not.toContain('env:coast');
  });

  it('null for anything that is not a generated settlement pin', async () => {
    const { ed, rec } = await settled();
    expect(townCardFor(ed, rec.lairs[0].pinId)).toBeNull();
    expect(townCardFor(ed, 'nope')).toBeNull();
    const fresh = await open();
    expect(townCardFor(fresh, 'x')).toBeNull();
  });
});

describe('setTownFact', () => {
  it('overrides a fact as ONE undo step; null resets; undo restores', async () => {
    const { ed, harrow } = await settled();
    const steps = ed.history.snapshot().labels.length;
    expect(await setTownFact(ed, harrow, 'why', 'The salt road ends here')).toBe(true);
    await ed.idle();
    expect(ed.history.snapshot().labels.length).toBe(steps + 1);
    expect(ed.history.snapshot().labels.at(-1)).toBe('Edit town');
    let why = townCardFor(ed, harrow)!.facts.find((f) => f.key === 'why')!;
    expect(why).toMatchObject({ value: 'The salt road ends here', generated: 'A sheltered harbour on the coast', edited: true });
    // the same value again changes nothing
    expect(await setTownFact(ed, harrow, 'why', 'The salt road ends here')).toBe(false);
    // the export override drops the rarity dots (they describe the generated good)
    await setTownFact(ed, harrow, 'export', 'Smoked eels');
    expect(townCardFor(ed, harrow)!.facts.find((f) => f.key === 'export')!.rarity).toBeUndefined();

    expect(await setTownFact(ed, harrow, 'why', null)).toBe(true);
    why = townCardFor(ed, harrow)!.facts.find((f) => f.key === 'why')!;
    expect(why).toMatchObject({ value: 'A sheltered harbour on the coast', edited: false });
    expect(await setTownFact(ed, harrow, 'why', null)).toBe(false);

    await ed.undo();
    await ed.idle();
    expect(townCardFor(ed, harrow)!.facts.find((f) => f.key === 'why')!.edited).toBe(true);
    expect(await setTownFact(ed, 'nope', 'why', 'x')).toBe(false);
  });

  it('the edit survives the record normaliser (it is stored in doc.people)', async () => {
    const { ed, harrow } = await settled();
    await setTownFact(ed, harrow, 'demographics', 'A garrison of 300');
    expect(peopleRecordOf(ed)!.settlements[0].edits).toEqual({ demographics: 'A garrison of 300' });
  });
});

describe('pure helpers', () => {
  it('rounded population', () => {
    expect(roundedPopulation(41234)).toBe('41,000');
    expect(roundedPopulation(4234)).toBe('4,200');
    expect(roundedPopulation(420)).toBe('420');
    expect(roundedPopulation(87)).toBe('87');
    expect(roundedPopulation(1_234_567)).toBe('1.2 million');
  });

  it('why-here sentences', () => {
    expect(whyHereSentence('river-mouth', true, 'Sallow')).toBe('Where the Sallow meets the sea');
    expect(whyHereSentence('confluence', false, null)).toBe('Where two rivers meet');
    expect(whyHereSentence('ford', false, 'Sallow')).toBe('The ford on the Sallow');
    expect(whyHereSentence('pass', true, null)).toBe('Guards the road through a mountain pass, and a port');
  });
});
