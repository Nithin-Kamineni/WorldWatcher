import { describe, expect, it } from 'vitest';
import { FrameRecorder, percentile, summarizeFrames } from './frameStats';

describe('frame stats', () => {
  it('percentile uses nearest-rank', () => {
    const s = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
    expect(percentile(s, 50)).toBe(5);
    expect(percentile(s, 95)).toBe(10);
    expect(percentile([], 50)).toBe(0);
  });

  it('summarises fps, percentiles and dropped frames', () => {
    const intervals = [...Array(98).fill(16.67), 40, 50];
    const s = summarizeFrames(intervals, Array(100).fill(3));
    expect(s.frames).toBe(100);
    expect(s.dropped).toBe(2);
    expect(s.intervalMax).toBe(50);
    expect(s.workP95).toBe(3);
    expect(s.fps).toBeGreaterThan(55);
    expect(s.fps).toBeLessThan(60);
  });

  it('the recorder is a ring buffer that keeps the newest samples, oldest first', () => {
    const r = new FrameRecorder(3);
    for (let i = 1; i <= 5; i++) r.push(i, i * 10);
    expect(r.size).toBe(3);
    expect(r.snapshot()).toEqual({ intervals: [3, 4, 5], work: [30, 40, 50] });
    expect(r.snapshot(2).intervals).toEqual([4, 5]);
    r.reset();
    expect(r.size).toBe(0);
  });
});
