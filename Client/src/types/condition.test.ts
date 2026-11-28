import { describe, expect, it } from 'vitest';
import { dedupeConditionsByName, type Condition } from './condition';

const c = (id: string, name: string, description: string): Condition => ({ id, name, conditionType: 'condition', description });

describe('dedupeConditionsByName', () => {
  it('keeps one row per name - the one with the fuller rules text - sorted by name', () => {
    const out = dedupeConditionsByName([c('1', 'Prone', 'short'), c('2', 'Grappled', 'g'), c('3', 'prone ', 'a much longer text'), c('4', '', 'x')]);
    expect(out.map((x) => x.id)).toEqual(['2', '3']);
  });
});
