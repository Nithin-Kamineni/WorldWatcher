/** Plan 12 S7 (F8): heraldry - determinism, the rule of tincture, well-formed SVG, blazon, and ONE
 * golden over 50 generated arms. */
import { describe, expect, it } from 'vitest';
import {
  armsFor,
  armsSvg,
  blazon,
  chargeOnOrdinary,
  flagSvg,
  hash32,
  motifsFor,
  nearestTincture,
  obeysTinctureRule,
  type Arms,
  type ChargeKind,
  type Division,
  type Ordinary,
  type Tincture,
} from './index';
import { CHARGE_ART } from './charges';

const ALL_TINCTURES: Tincture[] = ['or', 'argent', 'gules', 'azure', 'vert', 'purpure', 'sable'];

/** Tags balanced, every id and url(#id) prefixed. */
function checkSvg(svg: string, prefix: string): void {
  expect(svg.startsWith('<svg')).toBe(true);
  expect(svg.endsWith('</svg>')).toBe(true);
  const stack: string[] = [];
  for (const m of svg.matchAll(/<(\/?)([a-zA-Z]+)[^>]*?(\/?)>/g)) {
    const [, close, name, self] = m;
    if (self) continue;
    if (close) expect(stack.pop()).toBe(name);
    else stack.push(name);
  }
  expect(stack).toEqual([]);
  expect(svg).not.toMatch(/NaN|undefined|Infinity/);
  for (const m of svg.matchAll(/\bid="([^"]+)"/g)) expect(m[1].startsWith(prefix)).toBe(true);
  for (const m of svg.matchAll(/url\(#([^)]+)\)/g)) expect(m[1].startsWith(prefix)).toBe(true);
  const ids = [...svg.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]);
  expect(new Set(ids).size).toBe(ids.length);
}

function fingerprint(list: Arms[]): string {
  const s = JSON.stringify(list);
  let h = 0;
  for (let i = 0; i < s.length; i++) h = hash32(h, s.charCodeAt(i));
  return `${h.toString(16)}:${s.length}`;
}

describe('armsFor', () => {
  it('is deterministic', () => {
    for (let s = 0; s < 50; s++) {
      expect(armsFor({ seed: s })).toEqual(armsFor({ seed: s }));
      const p = armsFor({ seed: s, motifs: ['anchor', 'ship'] });
      expect(armsFor({ seed: s + 1, parent: p, motifs: ['tower'] })).toEqual(armsFor({ seed: s + 1, parent: p, motifs: ['tower'] }));
    }
  });

  it('always obeys the rule of tincture (2,000 seeds, every option)', () => {
    const motifSets: ChargeKind[][] = [[], ['anchor', 'ship', 'fish'], ['lion', 'crown'], ['hammer', 'tower', 'key'], ['wheat-sheaf']];
    for (let s = 0; s < 2000; s++) {
      const motifs = motifSets[s % motifSets.length];
      const prefer: Tincture[] | undefined = s % 3 === 0 ? undefined : [ALL_TINCTURES[s % ALL_TINCTURES.length]];
      const a = armsFor({ seed: s, motifs, prefer });
      expect(obeysTinctureRule(a), JSON.stringify(a)).toBe(true);
      const town = armsFor({ seed: s * 31 + 7, parent: a, motifs: motifSets[(s + 2) % motifSets.length], prefer });
      expect(obeysTinctureRule(town), JSON.stringify(town)).toBe(true);
      const village = armsFor({ seed: s * 17 + 3, parent: town });
      expect(obeysTinctureRule(village), JSON.stringify(village)).toBe(true);
    }
  });

  it('weights choices the way rolls of arms do', () => {
    let plain = 0;
    let one = 0;
    let two = 0;
    let three = 0;
    let quarterly = 0;
    for (let s = 0; s < 2000; s++) {
      const a = armsFor({ seed: s });
      if (a.field.division === 'plain') plain++;
      if (a.field.division === 'quarterly') quarterly++;
      if (a.charge?.count === 1) one++;
      if (a.charge?.count === 2) two++;
      if (a.charge?.count === 3) three++;
    }
    expect(plain).toBeGreaterThan(1000);
    expect(quarterly).toBeLessThan(200);
    expect(two).toBeLessThan(one);
    expect(two).toBeLessThan(three);
  });

  it('usually takes the motifs and the preferred tincture', () => {
    let motif = 0;
    let pref = 0;
    for (let s = 0; s < 400; s++) {
      const a = armsFor({ seed: s, motifs: ['anchor'], prefer: ['vert'] });
      if (a.charge?.kind === 'anchor') motif++;
      if ([...a.field.tinctures, a.ordinary?.tincture, a.charge?.tincture].includes('vert')) pref++;
    }
    expect(motif).toBeGreaterThan(150);
    expect(pref).toBeGreaterThan(200);
  });

  it('differencing keeps the family resemblance', () => {
    for (let s = 0; s < 300; s++) {
      const realm = armsFor({ seed: s, motifs: ['lion'] });
      const town = armsFor({ seed: 1000 + s, parent: realm, motifs: ['anchor', 'fish'] });
      expect(town.field).toEqual(realm.field);
      expect(town.ordinary).toEqual(realm.ordinary);
      if (realm.charge) {
        expect(town.charge?.tincture).toBe(realm.charge.tincture);
        expect(town.charge?.count).toBe(realm.charge.count);
      }
      // a town is never its realm's arms unchanged
      expect(JSON.stringify(town)).not.toBe(JSON.stringify(realm));
    }
  });

  it('matches the golden over 50 arms', () => {
    const list: Arms[] = [];
    for (let s = 0; s < 25; s++) list.push(armsFor({ seed: s * 101 + 5, motifs: s % 2 ? ['tower', 'key'] : undefined, prefer: s % 3 ? ['azure'] : undefined }));
    for (let s = 0; s < 25; s++) list.push(armsFor({ seed: s * 13 + 1, parent: list[s], motifs: ['fish', 'anchor'] }));
    expect(fingerprint(list)).toBe('92e9e586:6517');
  });
});

describe('rule of tincture', () => {
  it('rejects metal on metal and colour on colour, allows ermine and counterchange', () => {
    expect(obeysTinctureRule({ field: { division: 'plain', tinctures: ['or'] }, charge: { kind: 'lion', tincture: 'argent', count: 1 } })).toBe(false);
    expect(obeysTinctureRule({ field: { division: 'plain', tinctures: ['gules'] }, ordinary: { kind: 'fess', tincture: 'azure' } })).toBe(false);
    expect(obeysTinctureRule({ field: { division: 'plain', tinctures: ['ermine'] }, charge: { kind: 'lion', tincture: 'gules', count: 1 } })).toBe(true);
    expect(obeysTinctureRule({ field: { division: 'per-pale', tinctures: ['or', 'argent'] } })).toBe(false);
    expect(obeysTinctureRule({ field: { division: 'per-pale', tinctures: ['gules', 'or'] }, charge: { kind: 'lion', tincture: 'or', count: 1 } })).toBe(true);
    expect(obeysTinctureRule({ field: { division: 'per-pale', tinctures: ['gules', 'or'] }, charge: { kind: 'lion', tincture: 'azure', count: 1 } })).toBe(false);
    // a charge on the ordinary contrasts with the ordinary, not the field
    expect(obeysTinctureRule({ field: { division: 'plain', tinctures: ['azure'] }, ordinary: { kind: 'fess', tincture: 'or' }, charge: { kind: 'mullet', tincture: 'gules', count: 1 } })).toBe(true);
    expect(obeysTinctureRule({ field: { division: 'plain', tinctures: ['azure'] }, ordinary: { kind: 'fess', tincture: 'or' }, charge: { kind: 'mullet', tincture: 'gules', count: 3 } })).toBe(false);
    expect(chargeOnOrdinary({ field: { division: 'plain', tinctures: ['azure'] }, ordinary: { kind: 'bend', tincture: 'or' }, charge: { kind: 'mullet', tincture: 'gules', count: 3 } })).toBe(true);
  });
});

describe('blazon', () => {
  const plain = (t: Tincture): Arms['field'] => ({ division: 'plain', tinctures: [t] });
  it('writes proper blazon', () => {
    expect(blazon({ field: plain('azure'), ordinary: { kind: 'fess', tincture: 'or' }, charge: { kind: 'mullet', tincture: 'argent', count: 3 } })).toBe('Azure, a fess Or between three mullets Argent');
    expect(blazon({ field: { division: 'per-pale', tinctures: ['gules', 'or'] }, charge: { kind: 'lion', tincture: 'or', count: 1 } })).toBe('Per pale Gules and Or, a lion rampant counterchanged');
    expect(blazon({ field: plain('gules'), ordinary: { kind: 'bend', tincture: 'argent' }, charge: { kind: 'mullet', tincture: 'azure', count: 3 } })).toBe('Gules, on a bend Argent three mullets Azure');
    expect(blazon({ field: plain('or'), charge: { kind: 'eagle', tincture: 'sable', count: 1 } })).toBe('Or, an eagle displayed Sable');
    expect(blazon({ field: plain('or'), charge: { kind: 'lion', tincture: 'gules', count: 1 }, mark: { kind: 'bordure', tincture: 'sable' } })).toBe('Or, a lion rampant Gules within a bordure Sable');
    expect(blazon({ field: plain('gules'), charge: { kind: 'roundel', tincture: 'or', count: 3 }, ordinary: { kind: 'chief', tincture: 'argent' } })).toBe('Gules, three bezants, a chief Argent');
    expect(blazon({ field: plain('azure'), charge: { kind: 'key', tincture: 'or', count: 2 } })).toBe('Azure, two keys in saltire Or');
    expect(blazon({ field: plain('vert'), charge: { kind: 'boar', tincture: 'argent', count: 2 } })).toBe('Vert, two boars passant in pale Argent');
    expect(blazon({ field: plain('azure'), ordinary: { kind: 'pale', tincture: 'argent' }, charge: { kind: 'key', tincture: 'or', count: 2 } })).toBe('Azure, a pale Argent between two keys palewise Or');
    expect(blazon({ field: { division: 'quarterly', tinctures: ['or', 'gules'] } })).toBe('Quarterly Or and Gules');
    expect(blazon({ field: plain('sable'), ordinary: { kind: 'chevron', tincture: 'ermine' } })).toBe('Sable, a chevron Ermine');
    expect(blazon({ field: plain('azure'), charge: { kind: 'wheat-sheaf', tincture: 'or', count: 3 } })).toBe('Azure, three garbs Or');
  });

  it('blazons every generated arms without gaps', () => {
    for (let s = 0; s < 300; s++) {
      const b = blazon(armsFor({ seed: s }));
      expect(b).toMatch(/^[A-Z]/);
      expect(b).not.toMatch(/undefined|  |,,/);
    }
  });
});

describe('nearestTincture', () => {
  it('maps map colours to tinctures', () => {
    expect(nearestTincture('#c0392b')).toBe('gules');
    expect(nearestTincture('#2c5fa8')).toBe('azure');
    expect(nearestTincture('#2e8b57')).toBe('vert');
    expect(nearestTincture('#f1c40f')).toBe('or');
    expect(nearestTincture('#8e44ad')).toBe('purpure');
    expect(nearestTincture('#111111')).toBe('sable');
    expect(nearestTincture('#f4f4f4')).toBe('argent');
    expect(nearestTincture('#fff')).toBe('argent');
    expect(nearestTincture('not a colour')).toBe('gules');
  });
});

describe('motifsFor', () => {
  it('suits charges to the place', () => {
    expect(motifsFor({ reason: 'harbour', port: true }).slice(0, 3)).toEqual(['anchor', 'ship', 'fish']);
    expect(motifsFor({ export: 'wine' })[0]).toBe('grapes');
    expect(motifsFor({ reason: 'mine' })).toContain('hammer');
    expect(motifsFor({ tier: 'capital' })).toContain('crown');
    expect(motifsFor({ export: 'grain' })[0]).toBe('wheat-sheaf');
    expect(motifsFor({})).toEqual([]);
  });
});

describe('render', () => {
  const divisions: Division[] = ['plain', 'per-pale', 'per-fess', 'per-bend', 'per-bend-sinister', 'per-chevron', 'per-saltire', 'quarterly', 'paly', 'barry', 'bendy', 'chequy', 'gyronny'];
  const ordinaries: Ordinary[] = ['chief', 'fess', 'pale', 'bend', 'bend-sinister', 'chevron', 'cross', 'saltire', 'pile', 'bordure', 'canton', 'label'];

  it('draws every division, ordinary and charge as well-formed SVG', () => {
    for (const division of divisions) {
      const a: Arms = { field: { division, tinctures: division === 'plain' ? ['azure'] : ['or', 'azure'] } };
      checkSvg(armsSvg(a, { size: 64, idPrefix: 'tA' }), 'tA');
      checkSvg(flagSvg(a, { width: 90, idPrefix: 'tA' }), 'tA');
    }
    for (const kind of ordinaries) {
      const a: Arms = { field: { division: 'plain', tinctures: ['ermine'] }, ordinary: { kind, tincture: 'gules' } };
      checkSvg(armsSvg(a, { size: 64, idPrefix: 'tB', shape: 'french' }), 'tB');
      checkSvg(flagSvg(a, { width: 90, idPrefix: 'tB' }), 'tB');
    }
    for (const kind of Object.keys(CHARGE_ART) as ChargeKind[]) {
      for (const count of [1, 2, 3] as const) {
        const a: Arms = { field: { division: 'per-pale', tinctures: ['ermine', 'gules'] }, charge: { kind, tincture: 'gules', count } };
        checkSvg(armsSvg(a, { size: 64, idPrefix: 'tC', shape: 'lozenge' }), 'tC');
        checkSvg(flagSvg(a, { width: 90, idPrefix: 'tC' }), 'tC');
      }
    }
    for (let s = 0; s < 200; s++) {
      const a = armsFor({ seed: s });
      const t = armsFor({ seed: s + 9, parent: a });
      checkSvg(armsSvg(t, { size: 48 }), 'hz');
      checkSvg(flagSvg(t, { width: 60 }), 'hz');
    }
  });

  it('default id prefixes differ between arms and between shield and flag', () => {
    const a = armsFor({ seed: 1 });
    const b = armsFor({ seed: 2 });
    const idOf = (svg: string) => /id="([^"-]+)-/.exec(svg)?.[1];
    expect(idOf(armsSvg(a, { size: 10 }))).not.toBe(idOf(armsSvg(b, { size: 10 })));
    expect(idOf(armsSvg(a, { size: 10 }))).not.toBe(idOf(flagSvg(a, { width: 10 })));
  });
});
