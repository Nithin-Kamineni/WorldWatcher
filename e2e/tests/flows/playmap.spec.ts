import type { Page } from '@playwright/test';
import { test, expect } from './scratch';
import { addScratchMap, backgroundLoaded, getFloor, openMap, scratchEncounter, stageBox, tokenScreenPoints, watchConsole } from './helpers';

/** Phase P: the Pixi play map's core behaviours (Plan/phaseP-parity.md). Writes go to a scratch
 * campaign. */



async function fight(page: Page, scratch: Parameters<typeof addScratchMap>[0], quantity = 1) {
  const { encounter } = await scratchEncounter(scratch, quantity);
  const map = await addScratchMap(scratch);
  await openMap(page, scratch.campaignUrl(`/maps/${map.slug}?runEncounter=${encounter.id}`));
  await expect(page.locator('section[aria-label^="Tokens on"] li')).toHaveCount(quantity);
  await expect.poll(() => backgroundLoaded(page)).toBe(true);
  await expect.poll(async () => (await tokenScreenPoints(page)).length).toBe(quantity);
  // Let placement's floor writes (and their WS echoes) settle: an echo landing after a later
  // local toggle reverts it (checklist MP22), and these tests are not about that race.
  await page.waitForLoadState('networkidle');
  return map;
}

test(`token drag moves the token, persists, and survives a reload`, async ({ page, scratch }) => {
  const consoleWatch = watchConsole(page, [/No available adapters/]);
  const map = await fight(page, scratch);
  // Tokens are map_tokens rows: wait for the placement to be stored, so "changed" below means
  // the drag, not the placement.
  type Tok = { x: number; y: number };
  const stored = async (): Promise<Tok | undefined> =>
    (await scratch.api<Tok[]>('GET', `/map-floors/${map.primary_floor_id}/tokens`).catch(() => [] as Tok[]))[0];
  await expect.poll(async () => !!(await stored()), { timeout: 15_000 }).toBe(true);
  const placed = (await stored())!;
  const [start] = await tokenScreenPoints(page);
  const target = { x: start.x + 160, y: start.y + 60 };
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(target.x, target.y, { steps: 12 });
  await page.mouse.up();
  // Same place on screen once the page has the move (it may snap to the grid: allow a square).
  await expect.poll(async () => {
    const [p] = await tokenScreenPoints(page);
    return Math.hypot(p.x - target.x, p.y - target.y);
  }).toBeLessThan(40);
  const [moved] = await tokenScreenPoints(page);
  // Wait for the move to reach the server, then reload.
  await expect.poll(async () => {
    const t = await stored();
    return !!t && (t.x !== placed.x || t.y !== placed.y);
  }, { timeout: 15_000 }).toBe(true);
  // ...and after a reload, from the server.
  await openMap(page, scratch.campaignUrl(`/maps/${map.slug}`));
  await expect.poll(async () => (await tokenScreenPoints(page)).length).toBe(1);
  const [after] = await tokenScreenPoints(page);
  expect(Math.hypot(after.x - moved.x, after.y - moved.y)).toBeLessThan(2);
  expect(consoleWatch.problems()).toEqual([]);
});

test(`a drawn wall is stored in image px and the token's sight stops at it`, async ({ page, scratch }) => {
  const map = await fight(page, scratch);
  await page.getByRole('button', { name: 'Fog of war & walls' }).click();
  await page.getByLabel('Fog of war', { exact: true }).check();
  await page.getByRole('button', { name: 'Draw', exact: true }).click();
  await page.keyboard.press('Escape');
  await expect(page.getByText('Preview as players see it')).toBeHidden();
  const [tok] = await tokenScreenPoints(page);
  const box = await stageBox(page);
  // A vertical wall 70 px right of the token, top to bottom of the view.
  const wx = tok.x + 70;
  await page.mouse.move(wx, box.y + 20);
  await page.mouse.down();
  await page.mouse.move(wx, box.y + box.height - 20, { steps: 10 });
  await page.mouse.up();
  type Raw = { walls?: Array<{ points: number[] }> };
  await expect.poll(async () => ((await getFloor(scratch, map.id, map.primary_floor_id)) as unknown as Raw).walls?.length ?? 0).toBeGreaterThan(0);
  const wall = ((await getFloor(scratch, map.id, map.primary_floor_id)) as unknown as Raw).walls![0];
  // Image px, not screen px: a straight vertical segment long enough to cross the floor.
  expect(Math.abs(wall.points[0] - wall.points[2])).toBeLessThan(2);
  expect(Math.abs(wall.points[3] - wall.points[1])).toBeGreaterThan(100);

  // The view draws exactly what the page computed: the token's sight polygon ends at the wall.
  const verdict = await page.evaluate(() => {
    const s = (window as unknown as { __wwPlayMap: { view: { state: { visionPolygons: number[][]; tokens: Array<{ x: number; y: number }>; fit: { x: number; y: number; scale: number }; walls: Array<{ points: number[] }> } } } }).__wwPlayMap.view.state;
    const poly = s.visionPolygons[0];
    const fit = s.fit;
    const t = s.tokens[0];
    const tokImg = { x: (t.x - fit.x) / fit.scale, y: (t.y - fit.y) / fit.scale };
    const wallX = s.walls[0].points[0];
    const inside = (x: number, y: number) => {
      let c = false;
      for (let i = 0, j = poly.length - 2; i < poly.length; j = i, i += 2) {
        const xi = poly[i], yi = poly[i + 1], xj = poly[j], yj = poly[j + 1];
        if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
      }
      return c;
    };
    const gap = wallX - tokImg.x;
    return { near: inside(tokImg.x + gap * 0.5, tokImg.y), beyond: inside(wallX + gap, tokImg.y) };
  });
  expect(verdict).toEqual({ near: true, beyond: false });
});

test(`the player view shows the floor and the tokens, read-only`, async ({ page, scratch, context }) => {
  const map = await fight(page, scratch);
  await expect.poll(async () => !!((await getFloor(scratch, map.id, map.primary_floor_id)).raw_data as { authoredStage?: unknown })?.authoredStage).toBe(true);
  const dm = await tokenScreenPoints(page);
  const player = await context.newPage();
  await player.setViewportSize(page.viewportSize()!);
  await player.goto(scratch.campaignUrl(`/maps/${map.slug}/player`));
  await expect.poll(() => backgroundLoaded(player)).toBe(true);
  await expect.poll(async () => (await tokenScreenPoints(player)).length).toBe(dm.length);
  // Dragging on the player screen moves nothing.
  const [p] = await tokenScreenPoints(player);
  await player.mouse.move(p.x, p.y);
  await player.mouse.down();
  await player.mouse.move(p.x + 120, p.y, { steps: 8 });
  await player.mouse.up();
  const [q] = await tokenScreenPoints(player);
  expect(Math.hypot(q.x - p.x, q.y - p.y)).toBeLessThan(1);
  await player.close();
});
