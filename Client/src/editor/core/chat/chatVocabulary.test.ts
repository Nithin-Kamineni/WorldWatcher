import { describe, expect, it } from 'vitest';
import { createAutomationRegistry } from '../automation';
import { isWriteScope } from '../automation/writeScopes';
import { CHAT_VOCABULARY, READ_ONLY_QUERIES, VOCABULARY_BARRIERS, compactSignature, isReadOnlyQuery, shortDescription, vocabularyText } from './chatVocabulary';

const registry = createAutomationRegistry();
const schema = new Map(registry.schema().map((c) => [c.name, c]));

describe('chatVocabulary', () => {
  it('every vocabulary and read-only entry exists in the fully registered registry, once', () => {
    for (const n of [...CHAT_VOCABULARY, ...READ_ONLY_QUERIES]) expect(registry.has(n), n).toBe(true);
    expect(new Set(CHAT_VOCABULARY).size).toBe(CHAT_VOCABULARY.length);
    expect(new Set(READ_ONLY_QUERIES).size).toBe(READ_ONLY_QUERIES.length);
    expect(CHAT_VOCABULARY.length).toBeGreaterThanOrEqual(40);
  });

  it('admits no barrier except the documented ones, and no read-only query is a barrier', () => {
    const barriers = CHAT_VOCABULARY.filter((n) => schema.get(n)!.barrier);
    expect(barriers.sort()).toEqual([...VOCABULARY_BARRIERS].sort());
    for (const n of READ_ONLY_QUERIES) expect(schema.get(n)!.barrier, n).toBe(false);
    for (const n of ['snapshot.create', 'project.publish', 'history.undo', 'doc.patch', 'project.open']) expect(CHAT_VOCABULARY).not.toContain(n);
  });

  it('every vocabulary command declares what it writes; read-only queries write nothing (Plan 12 S1)', () => {
    const missing = CHAT_VOCABULARY.filter((n) => !Array.isArray(schema.get(n)!.writes));
    expect(missing, 'add `writes: [...]` to these commands\' registrations (automation/writeScopes.ts)').toEqual([]);
    for (const n of CHAT_VOCABULARY) for (const w of schema.get(n)!.writes!) expect(isWriteScope(w), `${n}: ${w}`).toBe(true);
    for (const n of READ_ONLY_QUERIES) expect(schema.get(n)!.writes, n).toEqual([]);
    // the ones the guard leans on
    expect(registry.writesOf('landmass.generate')).toEqual(['land']);
    expect(registry.writesOf('territory.add')).toEqual(['territories', 'layers']);
    expect(registry.writesOf('layer.add', { kind: 'labels' })).toEqual(['labels', 'layers']);
    expect(registry.writesOf('layer.add', {})).toEqual(['layers']);
    expect(registry.writesOf('no.such')).toBeUndefined();
    expect(READ_ONLY_QUERIES).toContain('world.describe');
  });

  it('read-only queries are not in the plan vocabulary', () => {
    for (const n of READ_ONLY_QUERIES) expect(CHAT_VOCABULARY, n).not.toContain(n);
    expect(isReadOnlyQuery('label.list')).toBe(true);
    expect(isReadOnlyQuery('label.add')).toBe(false);
  });

  it('renders compact signatures and short descriptions', () => {
    const sig = compactSignature(schema.get('landmass.generate')!.args);
    expect(sig).toMatch(/^\{pattern\?:'continent'\|'archipelago'/);
    expect(sig).toContain('seed?:int');
    expect(sig.length).toBeLessThanOrEqual(220);
    expect(compactSignature(schema.get('land.fromImage')!.args)).toMatch(/^\{url:str, mode\?:'replace'\|'add'\|'subtract', rect\?:\{x:num, y:num/);
    expect(shortDescription('One. Two.')).toBe('One.');
    expect(shortDescription('x'.repeat(300)).length).toBe(94);
  });

  it('the whole text stays small (< 14.5k chars; 12k until the Plan 12 S6 generators, 14k until S8 magic) and names every command', () => {
    const text = vocabularyText(registry);
    expect(text.length).toBeLessThan(14_500);
    // Plan 12 S6: algorithms, not pencils
    expect(text).toContain('Never hand-draw what a generator command can make: kingdoms.generate');
    for (const n of ['people.generate', 'kingdoms.generate', 'settlements.generate', 'roads.generate', 'landmarks.generate', 'cultures.generate']) expect(CHAT_VOCABULARY).toContain(n);
    expect(READ_ONLY_QUERIES).toContain('people.info');
    for (const n of CHAT_VOCABULARY) expect(text).toContain(`\n${n} {`);
    expect(text).toMatch(/canvas\.makeGlobeReady \{.*\} BARRIER/);
    expect(text).toContain('READ-ONLY');
    expect(text).toContain('world.describe');
    // Plan 12 S1: the land / elevation writers are named, so Claude knows what Protect land refuses.
    expect(text).toMatch(/\nLAND\/ELEVATION .*: landmass\.generate, land\.fromImage, .*elevation\.generate, elevation\.fromImage\.$/m);
    expect(text).toContain('world.describe');
  });
});
