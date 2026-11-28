import { writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { test, expect } from '../flows/scratch';
import { backgroundLoaded, openMap, tokenScreenPoints } from '../flows/helpers';
import { PERF_OUT, measureVsync, startFrames, stopFrames, writePerf } from './perf';

/** Phase P perf proof (Plan/04 §4.3): drag a token on a big floor with fog on, 20 tokens and a
 * few hundred walls, on the production build.
 *   - Pixi per-frame work while dragging <= 8 ms
 *   - the commit (pointer-up -> painted frame) beats what Konva did on this exact scenario.
 * Until Konva was retired (2026-11-28) both renderers ran in this one test on the same map, and
 * Pixi won on both GPUs (RTX 14.2 vs 21.1 ms, Iris Xe 10.7-15.9 vs 16.3-18.1 ms). Konva's
 * medians from those runs are the bar now: KONVA_COMMIT_MS. Re-measure them only if the
 * scenario changes.
 * Lights are not in the scenario: nothing authors them before Phase 7 (Plan/phaseP-parity.md X4).
 *
 * PLAYMAP_PROFILE=1 (+ E2E_NO_MINIFY=1 for readable names) also writes a .cpuprofile. */

const project = () => test.info().project.name;
type LibItem = { id: string; name: string; floors: Array<{ width: number | null; height: number | null }> };
/** Konva's commit median on this scenario, last same-run measurement before it was retired. */
const KONVA_COMMIT_MS: Record<string, number> = { perf: 21.1, 'perf-igpu': 16.3 };

const median = (v: number[]) => {
  const s = [...v].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)] ?? 0;
};

/** Drag MOVES tokens and return the commit latencies plus everything else worth keeping. */
async function measure(page: Page) {
  const vsync = await measureVsync(page);
  // pointer-up -> the second animation frame after it: React's commit plus the canvas redraw
  // that shows the token at its new square.
  await page.evaluate(() => {
    const w = window as unknown as { __commit: number[] };
    w.__commit = [];
    window.addEventListener(
      'pointerup',
      () => {
        const t0 = performance.now();
        requestAnimationFrame(() => requestAnimationFrame(() => w.__commit.push(performance.now() - t0)));
      },
      { capture: true },
    );
  });
  await page.evaluate(() => window.__wwPlayMap!.view.recorder.reset());
  const rendersBefore = await page.evaluate(() => window.__wwMapCanvasRenders ?? 0);
  const cdp = process.env.PLAYMAP_PROFILE ? await page.context().newCDPSession(page) : null;
  if (cdp) {
    await cdp.send('Profiler.enable');
    await cdp.send('Profiler.setSamplingInterval', { interval: 100 });
    await cdp.send('Profiler.start');
  }
  await startFrames(page);
  const MOVES = 16;
  for (let i = 0; i < MOVES; i++) {
    const pts = await tokenScreenPoints(page);
    const t = pts[i % pts.length];
    await page.mouse.move(t.x, t.y);
    await page.mouse.down();
    for (let s = 1; s <= 20; s++) {
      await page.mouse.move(t.x + s * 6 * (i % 2 ? -1 : 1), t.y + s * 2);
      await page.waitForTimeout(8);
    }
    await page.mouse.up();
    await page.waitForTimeout(300);
  }
  const frames = await stopFrames(page, vsync);
  if (cdp) {
    const { profile } = await cdp.send('Profiler.stop');
    writeFileSync(path.join(PERF_OUT, `playmap-${project()}.cpuprofile`), JSON.stringify(profile));
    await cdp.detach();
  }
  const rendersPerMove = ((await page.evaluate(() => window.__wwMapCanvasRenders ?? 0)) - rendersBefore) / MOVES;
  const commit = await page.evaluate(() => (window as unknown as { __commit: number[] }).__commit.slice());
  const pixiWork = await page.evaluate(() => window.__wwPlayMap!.view.recorder.summary());
  await page.screenshot({ path: path.join(PERF_OUT, `playmap-${project()}.png`) });
  return {
    vsyncMs: vsync,
    frames,
    commitMs: { median: median(commit), all: commit },
    rendersPerMove,
    pixiWork,
    renderedBy: await page.evaluate(() => window.__wwPlayMap!.view.rendererName),
  };
}

test('token drag on a big floor with fog, 20 tokens, 300 walls', async ({ page, scratch }) => {
  test.setTimeout(240_000);
  await page.addInitScript(() => {
    if (!localStorage.getItem('worldwatcher-editor-ui')) {
      localStorage.setItem('worldwatcher-editor-ui', JSON.stringify({ state: { rememberedConsent: 'allowed' }, version: 1 }));
    }
  });
  // Encounter first: cleanup runs in reverse, and the map's tokens reference its creatures.
  const creature = await scratch.api<{ items: Array<{ id: string; campaign_id: string | null; hit_points: number | null }> }>('GET', '/creatures?q=Goblin&limit=50');
  const goblin = creature.items.find((c) => !c.campaign_id && (c.hit_points ?? 0) > 0)!;
  const encounter = await scratch.create('encounters', { campaign_id: scratch.campaign.id, name: 'E2E Perf', resolution_type: 'fixed', status: 'ready' });
  await scratch.api('POST', `/encounters/${encounter.id}/creatures`, { creature_id: goblin.id, quantity: 20 });

  // The biggest single-floor library map.
  const lib = await scratch.api<{ items: LibItem[] }>('GET', '/map-library?limit=200&tags=floors:single');
  const pick = lib.items
    .filter((m) => m.floors.length === 1)
    .sort((a, b) => (b.floors[0].width ?? 0) * (b.floors[0].height ?? 0) - (a.floors[0].width ?? 0) * (a.floors[0].height ?? 0))[0];
  const map = await scratch.api<{ id: string; slug: string; primary_floor_id: string }>('POST', `/map-library/${pick.id}/add-to-campaign`, { campaign_id: scratch.campaign.id, name: 'E2E Perf Floor' });
  scratch.track('maps', map.id);
  const w = pick.floors[0].width ?? 4000;
  const h = pick.floors[0].height ?? 4000;
  // 300 short random walls in image px (deterministic) - line of sight has real work to do.
  let seedN = 7;
  const rnd = () => ((seedN = (seedN * 16807) % 2147483647) / 2147483647);
  const walls = Array.from({ length: 300 }, (_, i) => {
    const x = rnd() * w;
    const y = rnd() * h;
    const a = rnd() * Math.PI;
    const len = 60 + rnd() * 200;
    return { id: `perf-${i}`, points: [x, y, x + Math.cos(a) * len, y + Math.sin(a) * len] };
  });
  await scratch.api('PATCH', `/map-floors/${map.primary_floor_id}`, { walls });

  await openMap(page, scratch.campaignUrl(`/maps/${map.slug}?runEncounter=${encounter.id}`));
  await expect(page.locator('section[aria-label^="Tokens on"] li')).toHaveCount(20, { timeout: 30_000 });
  await expect.poll(() => backgroundLoaded(page), { timeout: 30_000 }).toBe(true);
  await page.getByRole('button', { name: 'Fog of war & walls' }).click();
  await page.getByLabel('Fog of war', { exact: true }).check();
  await page.keyboard.press('Escape');
  await expect(page.getByText('Preview as players see it')).toBeHidden();
  await page.waitForTimeout(1500);
  const result = await measure(page);
  const bar = KONVA_COMMIT_MS[project()] ?? 21.1;
  writePerf(`playmap-${project()}`, { floor: { name: pick.name, width: w, height: h }, konvaCommitMedianMs: bar, ...result });
  console.log(`[${project()}] commit median ${result.commitMs.median.toFixed(1)} ms (Konva was ${bar} ms); work p95 ${result.pixiWork.workP95} ms`);
  expect(result.pixiWork.workP95, 'Pixi per-frame work while dragging').toBeLessThanOrEqual(8);
  expect(result.commitMs.median, 'commit (pointer-up -> painted frame) must beat Konva on this scenario').toBeLessThan(bar);
});
