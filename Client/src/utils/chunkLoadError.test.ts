import { describe, expect, it } from 'vitest';
import { describeError, isChunkLoadError } from './chunkLoadError';

describe('isChunkLoadError', () => {
  it('recognises each browser wording of a failed dynamic import', () => {
    expect(isChunkLoadError(new TypeError('Failed to fetch dynamically imported module: http://x/assets/MapPage-abc.js'))).toBe(true);
    expect(isChunkLoadError(new TypeError('error loading dynamically imported module: http://x/a.js'))).toBe(true);
    expect(isChunkLoadError(new TypeError('Importing a module script failed.'))).toBe(true);
    expect(isChunkLoadError(new Error('Unable to preload CSS for /assets/editor-1.css'))).toBe(true);
    expect(isChunkLoadError({ name: 'ChunkLoadError', message: '' })).toBe(true);
  });

  it('does not treat an ordinary render error as a chunk failure', () => {
    expect(isChunkLoadError(new TypeError("Cannot read properties of undefined (reading 'id')"))).toBe(false);
    expect(isChunkLoadError(null)).toBe(false);
    expect(isChunkLoadError('Failed to fetch dynamically imported module')).toBe(false);
    expect(isChunkLoadError({ message: 42 })).toBe(false);
  });
});

describe('describeError', () => {
  it('prefers the message, then the name, then the thrown value itself', () => {
    expect(describeError(new Error('boom'))).toBe('boom');
    expect(describeError(new RangeError(''))).toBe('RangeError');
    expect(describeError('plain string')).toBe('plain string');
    expect(describeError({ code: 7 })).toBe('{"code":7}');
    expect(describeError(undefined)).toBe('undefined');
  });
});
