import { describe, expect, it } from 'vitest';
import { TOOL_ORDER } from './builtinTools';
import { MAX_ESSENTIALS, TOOL_ESSENTIALS, essentialsFor } from './toolEssentials';

describe('tool essentials (Plan/11 UI2)', () => {
  it('every tool has an entry of at most six unique ids', () => {
    for (const id of TOOL_ORDER) {
      const ess = TOOL_ESSENTIALS[id];
      expect(ess, `${id} has no essentials entry`).toBeDefined();
      expect(ess.length, `${id} shows ${ess.length} controls at rest`).toBeLessThanOrEqual(MAX_ESSENTIALS);
      expect(new Set(ess).size, `${id} repeats a control id`).toBe(ess.length);
      for (const c of ess) expect(typeof c, `${id} has a non-string control id`).toBe('string');
    }
  });

  it('lists no tool that is not registered', () => {
    const known = new Set(TOOL_ORDER);
    for (const id of Object.keys(TOOL_ESSENTIALS)) expect(known.has(id), `${id} is in the table but not in TOOL_ORDER`).toBe(true);
  });

  it('returns null for an unknown tool, so nothing is hidden by a missing entry', () => {
    expect(essentialsFor('mystery')).toBeNull();
    expect(essentialsFor('label')).toContain('text');
  });
});
