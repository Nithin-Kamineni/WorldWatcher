import { describe, expect, it } from 'vitest';
import { findDeepLinkTarget } from './useDeepLinkOpen';

const rows = [
  { id: 'a', name: 'Harpers' },
  { id: 'b', name: 'Zhentarim' },
];

describe('findDeepLinkTarget', () => {
  it('returns the linked row once it is loaded', () => {
    expect(findDeepLinkTarget('b', rows, null)).toEqual(rows[1]);
  });

  it('waits while the list is still empty', () => {
    expect(findDeepLinkTarget('b', [], null)).toBeNull();
  });

  it('opens a given id only once', () => {
    expect(findDeepLinkTarget('b', rows, 'b')).toBeNull();
    expect(findDeepLinkTarget('a', rows, 'b')).toEqual(rows[0]);
  });

  it('does nothing without an id or for an unknown id', () => {
    expect(findDeepLinkTarget(undefined, rows, null)).toBeNull();
    expect(findDeepLinkTarget('zzz', rows, null)).toBeNull();
  });
});
