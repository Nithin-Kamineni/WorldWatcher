import { describe, expect, it } from 'vitest';
import { pendingPartyTrail, withRevealedPoints } from './partyTrail';

const party = (extra: Record<string, unknown>) => ({ party: { projectId: 'p1', x: 50, y: 60, trail: [10, 20, 30, 40, 50, 60], ...extra } });

describe('party trail reveal (Plan 12 S10 R8)', () => {
  it('reveals from the last revealed point onward', () => {
    expect(pendingPartyTrail(party({ revealedPoints: 0 }), 'p1')).toEqual({ points: [10, 20, 30, 40, 50, 60], total: 3 });
    expect(pendingPartyTrail(party({ revealedPoints: 2 }), 'p1')).toEqual({ points: [30, 40, 50, 60], total: 3 });
    expect(pendingPartyTrail(party({ revealedPoints: 3 }), 'p1')).toBeNull();
  });

  it('ignores other maps and malformed records', () => {
    expect(pendingPartyTrail(party({}), 'other')).toBeNull();
    for (const bad of [null, undefined, 3, 'x', [], { party: 7 }, { party: { projectId: 'p1' } }, { party: { projectId: 'p1', x: 'a', y: 2 } }]) {
      expect(pendingPartyTrail(bad, 'p1')).toBeNull();
    }
    // A party without a trail stands on its own point: one dab there.
    expect(pendingPartyTrail({ party: { projectId: 'p1', x: 5, y: 6, trail: 'junk' } }, 'p1')).toEqual({ points: [5, 6], total: 1 });
  });

  it('writes back only revealedPoints', () => {
    const raw = { minute: 99, extra: { keep: true }, ...party({ revealedPoints: 1, custom: 'x' }) };
    const out = withRevealedPoints(raw, 'p1', 3) as { minute: number; extra: unknown; party: Record<string, unknown> };
    expect(out.minute).toBe(99);
    expect(out.extra).toEqual({ keep: true });
    expect(out.party).toMatchObject({ revealedPoints: 3, custom: 'x', trail: [10, 20, 30, 40, 50, 60] });
    expect((raw.party as Record<string, unknown>).revealedPoints).toBe(1);
    expect(withRevealedPoints(raw, 'p2', 3)).toBeNull();
    expect(withRevealedPoints(null, 'p1', 3)).toBeNull();
  });
});
