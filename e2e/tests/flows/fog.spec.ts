import { test, expect } from './scratch';
import { addScratchMap, backgroundLoaded, exploredCells, getFloor, hoverMap, openMap, stageBox, watchConsole } from './helpers';

/** Fog of war and the player view (checklist R10), on a library map copied into the scratch
 * campaign. */

type FogRaw = { fog?: { enabled?: boolean; explored?: string } };

test('fog: switch it on, F arms the reveal brush, a stroke reveals and persists', async ({ page, scratch }) => {
  const consoleWatch = watchConsole(page);
  const map = await addScratchMap(scratch);
  await openMap(page, scratch.campaignUrl(`/maps/${map.slug}`));
  await expect.poll(() => backgroundLoaded(page)).toBe(true);

  await page.getByRole('button', { name: 'Fog of war & walls' }).click();
  await page.getByLabel('Fog of war', { exact: true }).check();
  await page.keyboard.press('Escape');
  // Wait out the popover's exit: its invisible backdrop would swallow the first stroke.
  await expect(page.getByText('Preview as players see it')).toBeHidden();
  await expect.poll(async () => ((await getFloor(scratch, map.id, map.primary_floor_id)).raw_data as FogRaw)?.fog?.enabled).toBe(true);
  // With fog on, the reveal brush sits on the toolbar.
  await expect(page.getByRole('button', { name: 'Reveal brush' })).toBeVisible();

  await hoverMap(page);
  await page.keyboard.press('f'); // Fog Reveal Brush
  await expect(page.getByRole('button', { name: 'Reveal brush' })).toHaveClass(/colorPrimary/);
  await expect(page.getByRole('button', { name: 'Reveal brush' })).toHaveClass(/colorPrimary/);
  const box = await stageBox(page);
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + box.width * 0.35, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.65, y, { steps: 15 });
  await page.mouse.up();

  // One stroke = one PATCH; the explored mask comes back from the server non-empty.
  await expect
    .poll(async () => exploredCells(((await getFloor(scratch, map.id, map.primary_floor_id)).raw_data as FogRaw)?.fog), { timeout: 10_000 })
    .toBeGreaterThan(0);
  expect(consoleWatch.problems()).toEqual([]);
});

test('player view: the /player route shows the floor, and the toolbar button opens it', async ({ page, scratch, context }) => {
  const map = await addScratchMap(scratch);
  // The DM screen pins the floor's authored canvas first (the player view waits for it).
  await openMap(page, scratch.campaignUrl(`/maps/${map.slug}`));
  await expect.poll(() => backgroundLoaded(page)).toBe(true);
  await expect.poll(async () => !!((await getFloor(scratch, map.id, map.primary_floor_id)).raw_data as { authoredStage?: unknown })?.authoredStage).toBe(true);

  const player = await context.newPage();
  const consoleWatch = watchConsole(player);
  await player.goto(scratch.campaignUrl(`/maps/${map.slug}/player`));
  await expect(player.locator('canvas').first()).toBeVisible();
  await expect.poll(() => backgroundLoaded(player)).toBe(true);
  // Shell-less: no top bar.
  await expect(player.getByRole('banner')).toHaveCount(0);
  expect(consoleWatch.problems()).toEqual([]);
  await player.close();

  // "Open player view" in the fog popover opens the same route in a new window.
  await page.getByRole('button', { name: 'Fog of war & walls' }).click();
  const [popup] = await Promise.all([context.waitForEvent('page'), page.getByRole('button', { name: 'Open player view' }).click()]);
  await expect.poll(() => popup.url()).toContain(`/maps/${map.slug}/player`);
  await expect.poll(() => backgroundLoaded(popup)).toBe(true);
});
