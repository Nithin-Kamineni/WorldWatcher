import type { Page } from '@playwright/test';
import { test, expect } from '../flows/scratch';
import { backgroundLoaded, openMap, stageBox, tokenScreenPoints } from '../flows/helpers';
import { SoakSession, cmd, playMapPixelCheck, recordFrames, rng, soakConfig, soakSelected, waitForAutomation } from './harness';

/** Play-map soak (Plan/07 Phase 9, decision 10): a running fight on the biggest multi-floor
 * library map with walls, doors and flickering lights - token drags, the fog reveal brush,
 * initiative next-turn, a floor switch every 2 minutes and a forced context loss every 10, for an
 * hour (SOAK_MINUTES). Samples, verdict and report come from harness.ts.
 *
 * Blocks: the play map has one kind of block; a new "block run" starts with every context loss
 * (every 10 min), so the climb check and the frame comparison have occurrences to compare. */

type LibItem = { id: string; name: string; floors: Array<{ width: number | null; height: number | null }> };
type Floor = { id: string; name: string; width: number | null; height: number | null; raw_data: Record<string, unknown> | null };

async function revealBrush(page: Page, on: boolean) {
  const btn = page.getByRole('button', { name: 'Reveal brush' });
  const active = /colorPrimary/.test((await btn.getAttribute('class', { timeout: 10_000 })) ?? '');
  if (active !== on) await btn.click({ timeout: 10_000 });
}

test('play-map soak: token drags, fog brush, flickering lights, floor switches, initiative', async ({ page, scratch }) => {
  test.skip(!soakSelected(), 'Soak runs only with --project=soak / soak-igpu / desktop-soak (npm run soak).');
  const cfg = soakConfig();
  test.setTimeout((cfg.minutes + 30) * 60_000);
  const R = rng(77);
  await page.addInitScript(() => localStorage.setItem('worldwatcher-map-lighting', 'on'));

  // ---------------------------------------------------------------- setup
  // Encounter first: cleanup runs in reverse, and the map's floor locks the encounter.
  const goblins = await scratch.api<{ items: Array<{ id: string; campaign_id: string | null; hit_points: number | null }> }>('GET', '/creatures?q=Goblin&limit=50');
  const goblin = goblins.items.find((c) => !c.campaign_id && (c.hit_points ?? 0) > 0)!;
  const encounter = await scratch.create('encounters', { campaign_id: scratch.campaign.id, name: 'Soak fight', resolution_type: 'fixed', status: 'ready' });
  await scratch.api('POST', `/encounters/${encounter.id}/creatures`, { creature_id: goblin.id, quantity: 8 });
  const lib = await scratch.api<{ items: LibItem[] }>('GET', '/map-library?limit=200');
  const pick = lib.items
    .filter((m) => m.floors.length >= 2)
    .sort((a, b) => (b.floors[0].width ?? 0) * (b.floors[0].height ?? 0) - (a.floors[0].width ?? 0) * (a.floors[0].height ?? 0))[0];
  expect(pick, 'the map library has a multi-floor map (seed_map_library.py)').toBeTruthy();
  const map = await scratch.api<{ id: string; slug: string; primary_floor_id: string }>('POST', `/map-library/${pick.id}/add-to-campaign`, { campaign_id: scratch.campaign.id, name: 'Soak Floors' });
  scratch.track('maps', map.id);
  const floors = await scratch.api<Floor[]>('GET', `/maps/${map.id}/floors`);
  // Walls, doors and lights on the first two floors (image px): line of sight and the light map
  // both have real work; half the lights flicker, so the play map animates the whole hour.
  for (const [fi, f] of floors.slice(0, 2).entries()) {
    const w = f.width ?? 4000;
    const h = f.height ?? 4000;
    const r = rng(100 + fi);
    const seg = (i: number, p: string, min: number, span: number) => {
      const x = r() * w;
      const y = r() * h;
      const a = r() * Math.PI;
      const len = min + r() * span;
      return { id: `soak-${p}${fi}-${i}`, points: [x, y, x + Math.cos(a) * len, y + Math.sin(a) * len] };
    };
    const walls = Array.from({ length: 150 }, (_, i) => seg(i, 'w', 60, 200));
    const doors = Array.from({ length: 10 }, (_, i) => ({ ...seg(i, 'd', 40, 40), open: i % 3 === 0 }));
    const lights = Array.from({ length: 10 }, (_, i) => ({ id: `soak-q${fi}-${i}`, x: r() * w, y: r() * h, bright: 20, dim: 40, colour: i % 2 ? '#ffb35c' : '#ffd59a', ...(i % 2 ? { flicker: i % 4 === 1 ? 'torch' : 'pulse' } : {}) }));
    // Fog on for both floors up front (the toolbar's reveal brush shows only on a fogged floor).
    const long = Math.max(w, h);
    const fog = { enabled: true, cols: Math.max(1, Math.round((w / long) * 120)), rows: Math.max(1, Math.round((h / long) * 120)), explored: '' };
    await scratch.api('PATCH', `/map-floors/${f.id}`, { walls, doors, lighting: { ambient: 0.55, lights }, raw_data: { ...(f.raw_data ?? {}), fog } });
  }
  const floorNames = floors.slice(0, 2).map((f) => f.name);

  await openMap(page, scratch.campaignUrl(`/maps/${map.slug}?runEncounter=${encounter.id}`));
  await expect(page.locator('section[aria-label^="Tokens on"] li')).toHaveCount(8, { timeout: 30_000 });
  await expect.poll(() => backgroundLoaded(page), { timeout: 60_000 }).toBe(true);
  await waitForAutomation(page);
  await page.getByRole('button', { name: 'Fog of war & walls' }).click();
  await page.getByLabel('Fog of war', { exact: true }).check();
  await page.keyboard.press('Escape');
  await expect(page.getByText('Preview as players see it')).toBeHidden();
  // The floor list stays open in the sidebar the whole run (a constant canvas size).
  await page.getByRole('button', { name: 'Floors', exact: true }).click();
  const floorItem = (name: string) => page.locator('.MuiListItemButton-root').filter({ hasText: name }).first();
  await expect(floorItem(floorNames[1])).toBeVisible();

  const session = new SoakSession(page, 'playmap', test.info(), 'playmap');
  let onFloor = 0;
  let step = 0;

  const act = async (what: string, fn: () => Promise<unknown>) => {
    session.debug(what);
    try {
      await fn();
      session.action();
    } catch (e) {
      session.event('note', false, `${what}: ${e instanceof Error ? e.message.split('\n')[0] : String(e)}`);
    }
  };
  const tokenDrag = async (i: number) => {
    const pts = await tokenScreenPoints(page);
    if (!pts.length) return;
    const t = pts[i % pts.length];
    const dir = i % 2 ? -1 : 1;
    await page.mouse.move(t.x, t.y);
    await page.mouse.down();
    for (let s = 1; s <= 16; s++) {
      await page.mouse.move(t.x + s * 5 * dir, t.y + s * 2 * dir);
      await page.waitForTimeout(12);
    }
    await page.mouse.up();
  };
  const fogStroke = async () => {
    const box = await stageBox(page);
    const y = box.y + box.height * (0.25 + R() * 0.5);
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await revealBrush(page, true);
    await page.mouse.move(box.x + box.width * 0.3, y);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.6, y + 40, { steps: 14 });
    await page.mouse.up();
    await revealBrush(page, false);
  };
  const playStep = async () => {
    const k = step++ % 6;
    if (k <= 2 && onFloor === 0) return act('token drag', () => tokenDrag(step));
    if (k === 3 || (k <= 2 && onFloor !== 0)) return act('fog brush', fogStroke);
    if (k === 4)
      return act('next turn', async () => {
        const box = await stageBox(page);
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await page.keyboard.press('n');
      });
    return act('pan', async () => {
      const box = await stageBox(page);
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.wheel(0, -100);
      await page.waitForTimeout(60);
      await page.mouse.wheel(0, 100);
    });
  };
  /** The same zoom in / out every sample over the middle of the map. */
  const probe = () =>
    recordFrames(page, async () => {
      const box = await stageBox(page);
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      for (let i = 0; i < 5; i++) {
        await page.mouse.wheel(0, -100);
        await page.waitForTimeout(60);
      }
      for (let i = 0; i < 5; i++) {
        await page.mouse.wheel(0, 100);
        await page.waitForTimeout(60);
      }
      await page.waitForTimeout(200);
    });

  // ---------------------------------------------------------------- the run
  await session.start({ map: `${pick.name} (${pick.floors.length} floors, ${pick.floors[0].width}x${pick.floors[0].height})`, tokens: 8, walls: 150, doors: 10, lights: '10 per floor, half flickering' });
  session.setBlock('playmap');
  let nextLossAt = cfg.lossEveryMin;
  let nextFloorAt = cfg.floorEveryMin;
  while (!session.done()) {
    const t = session.min();
    if (session.sampleDue()) await session.sample(probe);
    else if (t >= nextLossAt) {
      nextLossAt += cfg.lossEveryMin;
      await session.contextLoss(playMapPixelCheck(page));
      session.setBlock('playmap');
    } else if (t >= nextFloorAt) {
      nextFloorAt += cfg.floorEveryMin;
      onFloor = 1 - onFloor;
      await session.timed('floorSwitch', `floor -> ${floorNames[onFloor]}`, async () => {
        await floorItem(floorNames[onFloor]).click({ timeout: 15_000 });
        await expect.poll(() => backgroundLoaded(page), { timeout: 30_000 }).toBe(true);
      });
    } else {
      await playStep();
      await page.waitForTimeout(250);
    }
  }
  if (session.run.rows.length === 0 || session.sampleDue()) await session.sample(probe);
  const result = await session.finish();
  // A last check that the automation host still answers (the page is alive and not wedged).
  await cmd(page, 'app.location');
  expect(result.verdict.verdict, `soak verdict - see ${result.html}\n${result.verdict.checks.filter((c) => c.status === 'fail').map((c) => `${c.label}: ${c.value} (${c.limit}) ${c.detail ?? ''}`).join('\n')}`).toBe('PASS');
});
