import { describe, expect, it } from 'vitest';
import { ART_IDLE_MS, chooseArtEvictions, type ArtPage } from './artLru';

const MB = 1 << 20;
const page = (key: string, mb: number, lastUsed: number, inUse = false): ArtPage => ({ key, bytes: mb * MB, lastUsed, inUse });

describe('stamp-art LRU (ED4a 3)', () => {
  const pages = [page('a', 100, 1000), page('b', 100, 3000), page('c', 100, 2000), page('live', 400, 0, true)];

  it('under budget at step 0, nothing goes', () => {
    expect(chooseArtEvictions(pages, 1000 * MB, 0, 10_000)).toEqual([]);
  });

  it('over budget, the least recently used unused pages go until it fits - never a page in use', () => {
    // 700 MB held, 550 budget: drop 'a' (oldest) -> 600, then 'c' -> 500.
    expect(chooseArtEvictions(pages, 550 * MB, 0, 10_000)).toEqual(['a', 'c']);
    // A budget below what is in use: every unused page goes, the live one stays.
    expect(chooseArtEvictions(pages, 10 * MB, 0, 10_000)).toEqual(['a', 'c', 'b']);
  });

  it('Governor step 1 also drops unused pages idle for ART_IDLE_MS; step 3 drops every unused page', () => {
    const now = 3000 + ART_IDLE_MS;
    // a (1000) and c (2000) idle long enough, b (3000) exactly at the limit.
    expect(chooseArtEvictions(pages, 1000 * MB, 1, now - 1)).toEqual(['a', 'c']);
    expect(chooseArtEvictions(pages, 1000 * MB, 1, now)).toEqual(['a', 'c', 'b']);
    expect(chooseArtEvictions(pages, 1000 * MB, 3, 0)).toEqual(['a', 'c', 'b']);
  });

  it('ties break by key, so the choice is deterministic', () => {
    expect(chooseArtEvictions([page('y', 10, 5), page('x', 10, 5)], 15 * MB, 0, 6)).toEqual(['x']);
  });
});
