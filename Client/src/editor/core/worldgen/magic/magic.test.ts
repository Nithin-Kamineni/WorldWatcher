/** Plan 12 S8: the Magic stage (RR29, RR30, floating islands). One golden for the stage. */
import { describe, expect, it } from 'vitest';
import { synth } from '../people/peopleTestWorld';
import { peopleInputFromFields } from '../people/peopleInput';
import { buildClimateFields, buildWorld } from '../pipeline';
import { normalizeWorldSettings, WORLD_DEFAULTS } from '../settings';
import { buildMagic, magicFingerprint } from './build';
import { guessFaults } from './faults';
import { magicInputFrom } from './input';
import { magicSummary, MAGIC_DEFAULTS, normalizeMagicSettings } from './settings';
import { FAULT_KINDS, type MagicInput } from './types';

const flatInput = (): MagicInput => magicInputFrom(synth(), { battlefields: [{ x: 700, y: 520, name: 'Redmere' }] });

/** A small real engine world (plates, so real faults). */
function worldInput(): MagicInput {
  const b = buildWorld({ settings: normalizeWorldSettings({ ...WORLD_DEFAULTS, seed: 48213 }), projection: 'sphere', aspect: 2, cells: 8000, gridW: 192, gridH: 96, canvas: { width: 2048, height: 1024 }, lite: true });
  const f = buildClimateFields(b);
  const p = peopleInputFromFields(f, { kmPerPx: null, volcanoes: b.features.volcanoes.map((v) => ({ x: v.x, y: v.y, active: v.activity === 'active' })), deposits: [] });
  return magicInputFrom(p, { faults: { w: f.w, h: f.h, fault: f.fault!, faultKind: f.faultKind! } });
}

describe('magic settings', () => {
  it('clamps and summarises', () => {
    const s = normalizeMagicSettings({ ley: 4, wild: -1, dead: 2.6, planar: 9, islands: 99, seed: -1 });
    expect(s).toMatchObject({ ley: 1, wild: 0, dead: 3, planar: 3, islands: 8, seed: 4294967295 });
    expect(magicSummary(null)).toBe('Off');
    expect(magicSummary(MAGIC_DEFAULTS)).toBe('Ley lines · few zones · 2 floating isles');
  });
});

describe('faults', () => {
  it('guesses ridge lines from heights on a map without a world', () => {
    const p = synth();
    const f = guessFaults(p.w, p.h, p.land, p.elevM, p.wrapX);
    let on = 0;
    for (let i = 0; i < f.fault.length; i++) if (f.fault[i] > 0) on++;
    expect(on).toBeGreaterThan(20);
    expect(f.faultKind.every((k, i) => (f.fault[i] ? FAULT_KINDS[k] === 'ridgeline' : k === 0))).toBe(true);
  });
  it('carries the plate boundaries of an engine world', () => {
    const inp = worldInput();
    const kinds = new Set<string>();
    for (let i = 0; i < inp.fault.length; i++) if (inp.fault[i] > 128) kinds.add(FAULT_KINDS[inp.faultKind[i]]);
    expect(kinds.size).toBeGreaterThan(2);
  });
});

describe('buildMagic', () => {
  it('is deterministic (golden)', () => {
    const a = buildMagic(flatInput(), { ...MAGIC_DEFAULTS, seed: 7 });
    const b = buildMagic(flatInput(), { ...MAGIC_DEFAULTS, seed: 7 });
    expect(magicFingerprint(a)).toBe(magicFingerprint(b));
    expect(magicFingerprint(a)).toBe('d498bdf8'); // change the stage on purpose, then update
  });

  it('lays ley lines along the faults (RR29)', () => {
    const inp = worldInput();
    const r = buildMagic(inp, { ...MAGIC_DEFAULTS, ley: 0.7, seed: 3 });
    expect(r.nexuses.length).toBeGreaterThanOrEqual(10);
    expect(r.leyLines.length).toBeGreaterThanOrEqual(r.nexuses.length - 1 - r.nexuses.filter((n) => n.ref >= `n${r.nexuses.length}`).length);
    // the share of line length on a fault beats the share of the map that is fault
    let faultCells = 0;
    for (let i = 0; i < inp.fault.length; i++) if (inp.fault[i] / 255 >= 0.3) faultCells++;
    const mean = r.leyLines.reduce((s, l) => s + l.onFault, 0) / r.leyLines.length;
    expect(mean).toBeGreaterThan(faultCells / inp.fault.length);
    // every line joins two known nexuses; names are unique
    const refs = new Set(r.nexuses.map((n) => n.ref));
    for (const l of r.leyLines) expect(refs.has(l.from) && refs.has(l.to)).toBe(true);
    const names = [...r.nexuses, ...r.leyLines, ...r.zones, ...r.islands].map((x) => x.name);
    expect(new Set(names).size).toBe(names.length);
    // a sea nexus is a maelstrom; land ones never are
    for (const n of r.nexuses) expect(n.kind === 'maelstrom').toBe(!n.onLand);
  });

  it('places zones by rule, never at random (RR30)', () => {
    const r = buildMagic(flatInput(), { ...MAGIC_DEFAULTS, wild: 2, dead: 2, planar: 3, seed: 11 });
    const dead = r.zones.filter((z) => z.kind === 'dead');
    expect(dead.some((z) => z.reason === 'battlefield')).toBe(true);
    for (const z of r.zones) {
      expect(z.outline.length).toBeGreaterThanOrEqual(30);
      if (z.kind === 'wild') expect(['crossing', 'rift', 'volcano']).toContain(z.reason);
      if (z.kind === 'planar') expect(z.plane).toBeTruthy();
      if (z.reason === 'crossing') expect(r.nexuses.find((n) => n.ref === z.nexus)!.degree).toBeGreaterThanOrEqual(3);
    }
    expect(r.zones.filter((z) => z.kind === 'planar').length).toBeGreaterThan(0);
  });

  it('floats islands over the nexuses, along lines, or on lodestone', () => {
    const r = buildMagic(flatInput(), { ...MAGIC_DEFAULTS, islands: 5, seed: 5 });
    expect(r.islands.length).toBe(5);
    expect(r.islands.some((i) => i.heldBy === 'nexus')).toBe(true);
    const none = buildMagic(flatInput(), { ...MAGIC_DEFAULTS, ley: 0, islands: 2, seed: 5 });
    expect(none.leyLines.length).toBe(0);
    expect(none.islands.every((i) => i.heldBy === 'lodestone')).toBe(true);
  });

  it('wraps on a globe', () => {
    const r = buildMagic(magicInputFrom(synth({ sphere: true })), { ...MAGIC_DEFAULTS, ley: 1, seed: 2 });
    for (const n of r.nexuses) expect(n.x).toBeGreaterThanOrEqual(0);
    for (const n of r.nexuses) expect(n.x).toBeLessThanOrEqual(2048);
  });
});
