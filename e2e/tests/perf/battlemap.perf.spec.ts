import type { Page } from '@playwright/test';
import { test, expect } from '../flows/scratch';
import { backgroundLoaded, openMap, tokenScreenPoints } from '../flows/helpers';
import { dragPath, measureVsync, startFrames, stopFrames, summarize, writePerf } from './perf';

/** Phase 7 battlemap perf (Plan/07 Phase 7, Plan/04 §4.3), production build, real GPU. NOT run by
 * the parallel agents - the lead runs it alone (GPU timings are meaningless with 4 suites going).
 *
 *  1. Play map: the biggest single-floor library map with 300 walls, 20 doors, 12 lights (half of
 *     them flickering torches), ambient darkness 0.7 and 20 tokens. Dragging tokens: Pixi work per
 *     frame p95 <= 8 ms. The light map only redraws for the flicker (and never per token move:
 *     lighting does not depend on tokens) - the redraw count is recorded.
 *  2. Editor: an 8K battlemap with walls (if agent a's `wall.add` is registered), a night filter
 *     and 12 lights placed through the automation bridge; dragging one light with the light tool
 *     (O) through the canvas: no frame over 25 ms, one undo step. */

const project = () => test.info().project.name;
type LibItem = { id: string; name: string; floors: Array<{ width: number | null; height: number | null }> };
type Batch = { ok: boolean; results: Array<{ name: string; ok: boolean; result?: any; error?: string }> };
type LightingStats = { visible: boolean; lights: number; renders: number; sweeps: number; mode: string };
type PlayMapHook = { view: { lightingStats(): LightingStats; recorder: { reset(): void; summary(): { workP95: number } & Record<string, unknown> }; rendererName: string } };

type Automation = { schema(): Promise<unknown>; command(c: Array<{ name: string; args?: unknown }>, o?: { label?: string }): Promise<Batch> };
/** The bridge's browser fallback (dev / VITE_EDITOR_SPIKE builds). Inline in each evaluate: */
//   (window as unknown as { worldwatcher: { automation: Automation } }).worldwatcher.automation

/** Deterministic 0..1 (Park-Miller). */
function rng(seed: number) {
  let s = seed;
  return () => (s = (s * 16807) % 2147483647) / 2147483647;
}

const lightingStats = (page: Page) => page.evaluate(() => (window as unknown as { __wwPlayMap: PlayMapHook }).__wwPlayMap.view.lightingStats());

test('play map: token drag on a lit 8K floor - 300 walls, 20 doors, 12 lights, ambient, 20 tokens', async ({ page, scratch }) => {
  test.setTimeout(240_000);
  await page.addInitScript(() => {
    if (!localStorage.getItem('worldwatcher-editor-ui')) localStorage.setItem('worldwatcher-editor-ui', JSON.stringify({ state: { rememberedConsent: 'allowed' }, version: 1 }));
    localStorage.setItem('worldwatcher-map-lighting', 'on');
  });
  const creature = await scratch.api<{ items: Array<{ id: string; campaign_id: string | null; hit_points: number | null }> }>('GET', '/creatures?q=Goblin&limit=50');
  const goblin = creature.items.find((c) => !c.campaign_id && (c.hit_points ?? 0) > 0)!;
  const encounter = await scratch.create('encounters', { campaign_id: scratch.campaign.id, name: 'E2E Lit Perf', resolution_type: 'fixed', status: 'ready' });
  await scratch.api('POST', `/encounters/${encounter.id}/creatures`, { creature_id: goblin.id, quantity: 20 });

  const lib = await scratch.api<{ items: LibItem[] }>('GET', '/map-library?limit=200&tags=floors:single');
  const pick = lib.items
    .filter((m) => m.floors.length === 1)
    .sort((a, b) => (b.floors[0].width ?? 0) * (b.floors[0].height ?? 0) - (a.floors[0].width ?? 0) * (a.floors[0].height ?? 0))[0];
  const map = await scratch.api<{ id: string; slug: string; primary_floor_id: string }>('POST', `/map-library/${pick.id}/add-to-campaign`, { campaign_id: scratch.campaign.id, name: 'E2E Lit Perf Floor' });
  scratch.track('maps', map.id);
  const w = pick.floors[0].width ?? 8000;
  const h = pick.floors[0].height ?? 8000;
  const rnd = rng(11);
  const seg = (i: number, prefix: string, minLen: number, span: number) => {
    const x = rnd() * w;
    const y = rnd() * h;
    const a = rnd() * Math.PI;
    const len = minLen + rnd() * span;
    return { id: `${prefix}-${i}`, points: [x, y, x + Math.cos(a) * len, y + Math.sin(a) * len] };
  };
  const walls = Array.from({ length: 300 }, (_, i) => seg(i, 'perf-w', 60, 200));
  const doors = Array.from({ length: 20 }, (_, i) => ({ ...seg(i, 'perf-d', 40, 40), open: i % 3 === 0 }));
  const lights = Array.from({ length: 12 }, (_, i) => ({
    id: `perf-q${i}`,
    x: rnd() * w,
    y: rnd() * h,
    bright: 20,
    dim: 40,
    colour: i % 2 ? '#ffb35c' : '#ffd59a',
    ...(i % 2 ? { flicker: 'torch' } : {}),
  }));
  await scratch.api('PATCH', `/map-floors/${map.primary_floor_id}`, { walls, doors, lighting: { ambient: 0.7, lights } });

  await openMap(page, scratch.campaignUrl(`/maps/${map.slug}?runEncounter=${encounter.id}`));
  await expect(page.locator('section[aria-label^="Tokens on"] li')).toHaveCount(20, { timeout: 30_000 });
  await expect.poll(() => backgroundLoaded(page), { timeout: 30_000 }).toBe(true);
  await expect.poll(async () => (await lightingStats(page)).visible).toBe(true);
  await page.waitForTimeout(1500);

  const vsync = await measureVsync(page);
  await page.evaluate(() => (window as unknown as { __wwPlayMap: PlayMapHook }).__wwPlayMap.view.recorder.reset());
  const before = await lightingStats(page);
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
  const after = await lightingStats(page);
  const pixiWork = await page.evaluate(() => (window as unknown as { __wwPlayMap: PlayMapHook }).__wwPlayMap.view.recorder.summary());
  const result = {
    floor: { name: pick.name, width: w, height: h },
    vsyncMs: vsync,
    frames,
    pixiWork,
    lighting: { before, after, lightMapRenders: after.renders - before.renders, polygonSweeps: after.sweeps - before.sweeps },
    renderedBy: await page.evaluate(() => (window as unknown as { __wwPlayMap: PlayMapHook }).__wwPlayMap.view.rendererName),
  };
  writePerf(`battlemap-play-${project()}`, result);
  console.log(`[${project()}] lit token drag: work p95 ${pixiWork.workP95} ms; light map renders ${result.lighting.lightMapRenders}, sweeps ${result.lighting.polygonSweeps}`);
  expect(after.lights).toBe(12);
  // Lighting never depends on tokens: no light is re-swept by a token move.
  expect(result.lighting.polygonSweeps, 'token moves must not re-sweep lights').toBe(0);
  expect(pixiWork.workP95, 'Pixi per-frame work while dragging on a lit floor').toBeLessThanOrEqual(8);
});

test('editor: dragging a light with the light tool on an 8K battlemap - no dropped frames', async ({ page, scratch }) => {
  test.setTimeout(240_000);
  await page.addInitScript(() => {
    localStorage.setItem('worldwatcher-editor-ui', JSON.stringify({ state: { rememberedConsent: 'allowed' }, version: 1 }));
  });
  const created = await scratch.create('map-projects', {
    world_id: scratch.world.id,
    mode: 'battlemap',
    name: 'E2E Lights 8K',
    width: 8192,
    height: 8192,
    document: { schemaVersion: 1, mode: 'battlemap', canvas: { width: 8192, height: 8192 } },
  });
  await page.goto(scratch.worldUrl(`/editor/${created.slug ?? created.id}`));
  await page.waitForFunction(() => !!window.__wwEditor?.ready && window.__wwEditor.scene.framesRendered > 2, null, { timeout: 60_000 });
  await page.waitForFunction(() => !!(window as unknown as { worldwatcher?: { automation?: Automation } }).worldwatcher?.automation, null, { timeout: 15_000 });
  const schema = JSON.stringify(await page.evaluate(() => (window as unknown as { worldwatcher: { automation: Automation } }).worldwatcher.automation.schema()));
  const has = (name: string) => schema.includes(`"${name}"`);
  expect(has('light.add'), 'light.add is registered').toBe(true);

  const rnd = rng(23);
  const cmds: Array<{ name: string; args?: unknown }> = [];
  if (has('wall.add')) {
    // A grid of rooms: 140 px squares, walls every 6 squares with door gaps.
    for (let i = 0; i <= 9; i++) {
      const p = 140 * 6 * i;
      cmds.push({ name: 'wall.add', args: { points: [p, 0, p, 8192] } });
      cmds.push({ name: 'wall.add', args: { points: [0, p, 8192, p] } });
    }
  }
  if (has('filter.add')) cmds.push({ name: 'filter.add', args: { filter: 'night' } });
  for (let i = 0; i < 12; i++) {
    cmds.push({ name: 'light.add', args: { x: 420 + Math.floor(rnd() * 9) * 840, y: 420 + Math.floor(rnd() * 9) * 840, bright: 20, dim: 40, colour: '#ffb35c', ...(i % 2 ? { flicker: 'torch' } : {}) } });
  }
  const batch = await page.evaluate((c) => (window as unknown as { worldwatcher: { automation: Automation } }).worldwatcher.automation.command(c as never, { label: 'perf setup' }), cmds);
  expect(batch.ok, JSON.stringify(batch.results.filter((r) => !r.ok))).toBe(true);
  const lights = await page.evaluate(() => (window as unknown as { worldwatcher: { automation: Automation } }).worldwatcher.automation.command([{ name: 'light.list' }]));
  const list = (lights.results[0].result?.lights ?? lights.results[0].result ?? []) as Array<{ id: string; x: number; y: number }>;
  expect(list.length).toBeGreaterThanOrEqual(12);
  const target = list[0];
  // Centre the light at 25% zoom: a big chunk of the 8K map (and many lights) on screen.
  await page.evaluate(
    ([x, y]) => {
      const r = document.querySelector('canvas[data-testid="editor-canvas"]')!.getBoundingClientRect();
      window.__wwEditor!.editor.camera.set(r.width / 2 - x * 0.25, r.height / 2 - y * 0.25, 0.25);
    },
    [target.x, target.y] as const,
  );
  await page.evaluate(async () => {
    const s = window.__wwEditor!.scene as Record<string, { settled?: () => Promise<void> } | undefined>;
    await s.lights?.settled?.();
  });
  const toPage = (x: number, y: number) =>
    page.evaluate(
      ([wx, wy]) => {
        const r = document.querySelector('canvas[data-testid="editor-canvas"]')!.getBoundingClientRect();
        const s = window.__wwEditor!.editor.camera.worldToScreen({ x: wx, y: wy });
        return { x: r.left + s.x, y: r.top + s.y };
      },
      [x, y] as const,
    );
  const start = await toPage(target.x, target.y);
  const box = (await page.locator('canvas[data-testid="editor-canvas"]').boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.keyboard.press('o');
  const undoBefore = await page.evaluate(() => window.__wwEditor!.editor.history.snapshot().labels.length);
  const vsync = await measureVsync(page);
  await page.evaluate(() => window.__wwEditor!.scene.recorder.reset());
  // LIGHT_PROFILE=1 (+ E2E_NO_MINIFY=1 for readable names) writes a .cpuprofile of the drag.
  const cdp = process.env.LIGHT_PROFILE ? await page.context().newCDPSession(page) : null;
  if (cdp) {
    await cdp.send('Profiler.enable');
    await cdp.send('Profiler.setSamplingInterval', { interval: 100 });
    await cdp.send('Profiler.start');
  }
  await startFrames(page);
  const path: Array<[number, number]> = [
    [start.x, start.y],
    [start.x + 220, start.y + 40],
    [start.x + 260, start.y + 260],
    [start.x - 60, start.y + 200],
    [start.x, start.y + 20],
  ];
  await dragPath(page, path, { stepsPerSegment: 40 });
  const frames = await stopFrames(page, vsync);
  if (cdp) {
    const { profile } = await cdp.send('Profiler.stop');
    const fs = await import('node:fs');
    fs.writeFileSync(test.info().outputPath('light-drag.cpuprofile'), JSON.stringify(profile));
  }
  const intervals = await page.evaluate(() => (window as unknown as { __perfFrames?: { t: number[] } }).__perfFrames?.t ?? []);
  const work = await page.evaluate(() => window.__wwEditor!.scene.recorder.summary());
  const undoAfter = await page.evaluate(() => window.__wwEditor!.editor.history.snapshot().labels.length);
  const moved = await page.evaluate((id) => window.__wwEditor!.editor.vectorItem('lights', id) as { x: number; y: number }, target.id);
  // Drop the first two frames: the evaluate round trip that starts the recorder lands in them.
  const dragFrames = summarize(intervals.slice(2), vsync);
  writePerf(`battlemap-editor-light-${project()}`, { vsyncMs: vsync, frames, dragFrames, work, walls: has('wall.add'), night: has('filter.add'), renderer: await page.evaluate(() => window.__wwEditor!.host.rendererName as string) });
  console.log(`[${project()}] editor light drag: over25 ${dragFrames.over25ms}, work p95 ${work.workP95} ms`);
  expect(moved.x !== target.x || moved.y !== target.y, 'the light moved').toBe(true);
  expect(undoAfter - undoBefore, 'the drag is one undo step').toBe(1);
  expect(dragFrames.over25ms, `light drag: no dropped frames (${JSON.stringify(dragFrames)})`).toBe(0);
});
