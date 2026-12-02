/** Handout timing (F7). Opt-in: `$env:HANDOUT_BENCH=1; npx vitest run handout.bench` - budget: a
 * 2048x1448 handout with every option on well under 1.5 s single-threaded in node. */
import { describe, expect, it } from 'vitest';
import { DEFAULT_HANDOUT_OPTIONS, makeHandout } from './handout';
import { synthHandoutInput } from './handoutFixture';

const ENV: Record<string, string | undefined> = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env ?? {};

describe.skipIf(!ENV.HANDOUT_BENCH)('handout bench', () => {
  it('2048x1448, every option on', () => {
    const input = synthHandoutInput(2048, 1448);
    makeHandout(synthHandoutInput(256, 180), { ...DEFAULT_HANDOUT_OPTIONS, mistakes: 0.5 }); // warm up
    const times: number[] = [];
    for (let i = 0; i < 3; i++) {
      const t0 = performance.now();
      makeHandout(input, { ...DEFAULT_HANDOUT_OPTIONS, age: 1, mistakes: 0.5, seed: i + 1 });
      times.push(performance.now() - t0);
    }
    const best = Math.min(...times);
    console.log(`handout 2048x1448: ${times.map((t) => t.toFixed(0)).join(' / ')} ms (best ${best.toFixed(0)})`);
    expect(best).toBeLessThan(1500);
  }, 60_000);
});
