/** Plan 12 S7: `doc.people` v2 - a v1 record still loads (empty S7 lists), junk is dropped, arms are
 * checked loosely, the summary line names the new things. */
import { describe, expect, it } from 'vitest';
import { normalizePeopleRecord, peopleSummaryText } from './record';
import { normalizeArms, societySettingsOf } from './societyRecord';

const v1 = {
  version: 1,
  settings: { seed: 3 },
  settlements: [{ pinId: 'pps3.s0', name: 'Harrowford', tier: 'capital', reason: 'harbour', population: 900, port: true, culture: 0, kingdom: 0, province: -1 }],
  kingdoms: [{ regionIds: ['ppk3.0.0'], name: 'Asterra', culture: 0, areaKm2: 10, provinces: [] }],
  cultures: [],
  strongholds: [],
  landmarks: [],
  roads: 2,
  seaLanes: 0,
  generatedAt: '',
};

describe('people record v2', () => {
  it('a v1 record loads with empty S7 lists and no S7 facts', () => {
    const r = normalizePeopleRecord(v1)!;
    expect(r.version).toBe(1);
    expect(r).toMatchObject({ religions: [], heresies: [], fronts: [], lairs: [], ruins: [], tradeRoutes: [] });
    expect(r.settlements[0].export).toBeUndefined();
    expect(r.settlements[0].edits).toBeUndefined();
    expect(peopleSummaryText(r)).toBe('1 kingdom, 1 settlement, 2 roads');
  });

  it('keeps valid S7 facts and drops junk', () => {
    const r = normalizePeopleRecord({
      ...v1,
      version: 2,
      settlements: [
        {
          ...v1.settlements[0],
          export: 'salt',
          imports: ['timber', 'unobtainium', 3],
          wealth: 7,
          faith: 0,
          demographics: { population: 900, soldiers: 20.4, inns: 'x' },
          trade: [{ withPinId: 'pps3.s1', withName: 'Kell', good: 'salt', dir: 'out', days: 2.6, by: 'road' }, { good: 'salt' }],
          edits: { why: 'Salt road', bogus: 'x', people: 5 },
          arms: { field: { division: 'plain', tinctures: ['azure'] }, charge: { kind: 'anchor', tincture: 'or', count: 2 }, mark: { kind: 'bordure', tincture: 'gules' } },
          biome: 'grassland',
        },
      ],
      kingdoms: [{ ...v1.kingdoms[0], arms: { field: { division: 'per-pale', tinctures: ['or'] } }, population: 5000, chiefExport: 'gold', faith: 'no' }],
      religions: [{ name: 'The Tide Mother', aspect: 'sea', regionIds: ['ppf3.0.0'], holySites: ['pps3.s0'], x: 1, y: 2 }, { aspect: 'sea' }],
      heresies: [{ name: 'Low Tide', religion: 0, pinIds: [] }, { name: 'x' }],
      lairs: [{ pinId: 'ppx3.l0', name: 'Lair', creatureName: 'Hydra', age: 'elder', rangeKm: 30, creatureId: 'c1' }],
      ruins: [{ pinId: 'ppu3.u0', name: 'Old Wade', reason: 'meteor', yearsAgo: 300.4 }],
      tradeRoutes: [{ pathIds: ['ppt3.t0'], fromPinId: 'a', toPinId: 'b', good: 'salt', back: 'nope', volume: 9, days: 0 }],
    })!;
    const s = r.settlements[0];
    expect(s).toMatchObject({ export: 'salt', imports: ['timber'], wealth: 1, faith: 0, demographics: { soldiers: 20, inns: 0 }, edits: { why: 'Salt road' }, biome: 'grassland' });
    expect(s.trade).toEqual([{ withPinId: 'pps3.s1', withName: 'Kell', good: 'salt', dir: 'out', days: 3, by: 'road' }]);
    expect(s.arms).toEqual({ field: { division: 'plain', tinctures: ['azure'] }, charge: { kind: 'anchor', tincture: 'or', count: 2 }, mark: { kind: 'bordure', tincture: 'gules' } });
    // a divided field needs two tinctures
    expect(r.kingdoms[0].arms).toBeUndefined();
    expect(r.kingdoms[0]).toMatchObject({ population: 5000, chiefExport: 'gold' });
    expect(r.kingdoms[0].faith).toBeUndefined();
    expect(r.religions).toHaveLength(1);
    expect(r.heresies).toHaveLength(1);
    expect(r.lairs[0]).toMatchObject({ age: null, family: 'hydra', creatureId: 'c1' });
    expect(r.ruins[0]).toMatchObject({ reason: 'war', wasTier: 'village', yearsAgo: 300 });
    expect(r.tradeRoutes[0]).toMatchObject({ back: null, volume: 3, days: 1, by: 'road' });
    expect(peopleSummaryText(r)).toBe('1 kingdom, 1 settlement, 2 roads, 1 religion, 1 trade route, 1 lair, 1 ruin');
  });

  it('never throws on junk', () => {
    for (const junk of [{ religions: 'x', lairs: [null, 1], settlements: [{ pinId: 'a', name: 'b', tier: 'town', arms: 5, trade: 'x' }] }]) expect(() => normalizePeopleRecord(junk)).not.toThrow();
    expect(normalizeArms({ field: { division: 'plain', tinctures: ['pink'] } })).toBeUndefined();
    expect(normalizeArms(null)).toBeUndefined();
  });

  it('society settings: defaults and clamping', () => {
    expect(societySettingsOf(null)).toEqual({ religions: 3, trade: true, lairs: 1, ruins: 1, heraldry: true });
    expect(societySettingsOf({ religions: 9, lairs: -1, trade: false })).toMatchObject({ religions: 6, lairs: 0, trade: false });
  });
});
