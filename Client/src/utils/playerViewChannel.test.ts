import { describe, expect, it } from 'vitest';
import { shouldAdoptPlayerViewState } from './playerViewChannel';

describe('shouldAdoptPlayerViewState (PM5)', () => {
  it('adopts the first state it hears', () => {
    expect(shouldAdoptPlayerViewState(null, { claimedAt: 5 })).toBe(true);
    expect(shouldAdoptPlayerViewState(null, {})).toBe(true);
  });

  it('follows the more recent claim, whatever order the messages arrive in', () => {
    const pane = { claimedAt: 100 };
    const mapPage = { claimedAt: 200 };
    // Both answer a hello; the map page (claimed later) wins either way round.
    expect(shouldAdoptPlayerViewState(pane, mapPage)).toBe(true);
    expect(shouldAdoptPlayerViewState(mapPage, pane)).toBe(false);
  });

  it('lets the same surface re-announce (a tie is adopted)', () => {
    expect(shouldAdoptPlayerViewState({ claimedAt: 100 }, { claimedAt: 100 })).toBe(true);
  });

  it('treats a claim-less message from an older tab as claim 0', () => {
    expect(shouldAdoptPlayerViewState({ claimedAt: 100 }, {})).toBe(false);
    expect(shouldAdoptPlayerViewState({}, {})).toBe(true);
    expect(shouldAdoptPlayerViewState({}, { claimedAt: 1 })).toBe(true);
  });
});
