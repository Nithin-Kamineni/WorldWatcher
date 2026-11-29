import { describe, expect, it } from 'vitest';
import { FloorEchoGuard } from './floorEchoGuard';

function guardAt(start = 1000) {
  let t = start;
  const guard = new FloorEchoGuard(() => t, 500);
  return { guard, advance: (ms: number) => (t += ms) };
}

describe('FloorEchoGuard (MP22)', () => {
  it('takes echoes whole when nothing is being written', () => {
    const { guard } = guardAt();
    expect([...guard.localGroups('f1')]).toEqual([]);
  });

  it('shields a group while its write is in flight, then for the grace period', () => {
    const { guard, advance } = guardAt();
    guard.begin('f1', ['raw']);
    expect(guard.localGroups('f1').has('raw')).toBe(true);
    advance(5000);
    expect(guard.localGroups('f1').has('raw')).toBe(true); // still in flight, however long
    guard.end('f1', ['raw']);
    advance(499);
    expect(guard.localGroups('f1').has('raw')).toBe(true); // echo may trail the response
    advance(2);
    expect(guard.localGroups('f1').has('raw')).toBe(false);
  });

  it('counts overlapping writes: shielded until the last one settles', () => {
    const { guard, advance } = guardAt();
    guard.begin('f1', ['raw']);
    guard.begin('f1', ['raw', 'walls']);
    guard.end('f1', ['raw']);
    advance(10_000);
    expect(guard.localGroups('f1').has('raw')).toBe(true);
    guard.end('f1', ['raw', 'walls']);
    advance(600);
    expect([...guard.localGroups('f1')]).toEqual([]);
  });

  it('is per floor and per group', () => {
    const { guard } = guardAt();
    guard.begin('f1', ['walls']);
    expect(guard.localGroups('f1').has('walls')).toBe(true);
    expect(guard.localGroups('f1').has('raw')).toBe(false);
    expect(guard.localGroups('f2').size).toBe(0);
  });

  it('never goes negative on an unmatched end', () => {
    const { guard, advance } = guardAt();
    guard.end('f1', ['meta']);
    guard.begin('f1', ['meta']);
    guard.end('f1', ['meta']);
    advance(600);
    expect(guard.localGroups('f1').size).toBe(0);
  });
});
