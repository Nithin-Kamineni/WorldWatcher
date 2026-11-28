import type { Page } from '@playwright/test';
import { test, expect, type Scratch } from './scratch';
import { addScratchMap, hoverMap, openMap, scratchEncounter, tokenList, tokenScreenPoints, watchConsole } from './helpers';

/** The money flows on the full map page (checklist R10): start combat from an encounter,
 * damage a token, conditions, an AoE template. All on a library map copied into the scratch
 * campaign. The encounter is created BEFORE the map so cleanup (reverse order) drops the map,
 * whose floor locks the encounter, first. */

async function runningFight(page: Page, scratch: Scratch, quantity = 3) {
  const { encounter, creature } = await scratchEncounter(scratch, quantity);
  const map = await addScratchMap(scratch);
  await openMap(page, scratch.campaignUrl(`/maps/${map.slug}?runEncounter=${encounter.id}`));
  await expect(tokenList(page)).toHaveCount(quantity);
  return { map, encounter, creature, hp: creature.hit_points };
}

test('?runEncounter= places the roster and starts combat', async ({ page, scratch }) => {
  const consoleWatch = watchConsole(page);
  const { hp } = await runningFight(page, scratch);

  await expect(tokenList(page).first()).toContainText(`HP ${hp} of ${hp}`);
  await expect(page.getByText(/placed, initiative rolled - round 1/)).toBeVisible();
  // The param is consumed with replace, so a reload does not run it twice.
  await expect.poll(() => page.url()).not.toContain('runEncounter');
  expect(await tokenScreenPoints(page)).toHaveLength(3);
  expect(consoleWatch.problems()).toEqual([]);
});

test('Run on map from the Encounters page opens the map and starts combat', async ({ page, scratch }) => {
  const { encounter } = await scratchEncounter(scratch, 2);
  const map = await addScratchMap(scratch);
  await page.goto(scratch.campaignUrl('/encounters'));
  // The list also carries the shared (campaign-less) encounters - search narrows it to ours.
  await page.getByPlaceholder('Search encounters by name').fill(encounter.name as string);
  const row = page.getByRole('row').filter({ hasText: encounter.name as string });
  await row.getByRole('button', { name: /Run on map/ }).click();
  await expect.poll(() => page.url()).toContain(`/maps/${map.slug}`);
  await expect(tokenList(page)).toHaveCount(2);
  await expect(page.getByText(/placed, initiative rolled - round 1/)).toBeVisible();
});

test('select a token and type a number to damage it', async ({ page, scratch }) => {
  const { hp } = await runningFight(page, scratch);
  await hoverMap(page);
  await page.keyboard.press('j'); // Select Next
  await expect(page.locator('section[aria-label^="Tokens on"] p[aria-live]')).toContainText('Selected:');
  await page.keyboard.press('2');
  const box = page.getByRole('presentation').getByRole('textbox');
  await expect(box).toHaveValue('2');
  await page.keyboard.press('Enter');
  await expect(tokenList(page).filter({ hasText: `HP ${hp - 2} of ${hp}` })).toHaveCount(1);
});

test('right-click a token: the condition menu ticks a condition on', async ({ page, scratch }) => {
  await runningFight(page, scratch);
  const [token] = await tokenScreenPoints(page);
  await page.mouse.click(token.x, token.y, { button: 'right' });
  const menu = page.getByRole('presentation').last();
  await menu.getByText('Prone', { exact: true }).click();
  await expect(tokenList(page).filter({ hasText: /conditions: .*Prone/ })).toHaveCount(1);
  // It stays open, so a second condition is one more click.
  await menu.getByText('Poisoned', { exact: true }).click();
  await expect(tokenList(page).filter({ hasText: /conditions: .*Poisoned/ })).toHaveCount(1);
});

test('AoE drawn from empty canvas shows "Apply to N" at once (MP20) and applies damage', async ({ page, scratch }) => {
  // MP21: Konva's "drawImage ... width or height of 0" while drawing a circle.
  const consoleWatch = watchConsole(page);
  const { hp } = await runningFight(page, scratch);
  const tokens = await tokenScreenPoints(page);
  const xs = tokens.map((t) => t.x);
  const ys = tokens.map((t) => t.y);
  const cy = (Math.min(...ys) + Math.max(...ys)) / 2;
  // Start on empty floor to the right of the group, drag past its left edge: the circle is
  // centred on the start point, so its radius then covers every token.
  const start = { x: Math.max(...xs) + 70, y: cy };
  const end = { x: Math.min(...xs) - 70, y: cy };

  await hoverMap(page);
  await page.keyboard.press('c'); // Circle Template
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(end.x, end.y, { steps: 12 });
  await page.mouse.up();

  const apply = page.getByRole('button', { name: 'Apply to 3' });
  await expect(apply).toBeVisible({ timeout: 3_000 });
  await apply.click();
  const damage = page.getByRole('textbox', { name: 'Damage' });
  // The popover focuses Damage when its enter transition ends - wait for that, or it pulls
  // focus back out of a save menu opened before then.
  await expect(damage).toBeFocused();
  await damage.fill('3');
  // "No save" keeps the result deterministic.
  await page.getByRole('combobox').filter({ hasText: /save/i }).click();
  await page.locator('[role=option]', { hasText: 'No save' }).click();
  await expect(page.getByRole('combobox').filter({ hasText: 'No save' })).toBeVisible();
  await page.getByRole('button', { name: 'Roll and apply to 3' }).click();
  await expect(tokenList(page).filter({ hasText: `HP ${hp - 3} of ${hp}` })).toHaveCount(3);
  expect(consoleWatch.problems()).toEqual([]);
});

test('initiative: Tab moves straight from one d20 field to the next', async ({ page, scratch }) => {
  const map = await addScratchMap(scratch);
  for (const [i, name] of ['E2E Ana', 'E2E Bo', 'E2E Cy'].entries()) {
    await scratch.api('POST', `/map-floors/${map.primary_floor_id}/tokens`, { name, x: 300 + i * 80, y: 300, size: 60, current_hp: 10, max_hp: 10 });
  }
  await openMap(page, scratch.campaignUrl(`/maps/${map.slug}`));
  await expect(tokenList(page)).toHaveCount(3);

  await page.getByRole('button', { name: 'Initiative', exact: true }).click();
  await page.getByRole('button', { name: 'Roll Initiative', exact: true }).click();
  const d20 = page.getByRole('spinbutton');
  await expect(d20).toHaveCount(3);
  // Tab follows the entries' own order, which the sorted list does not show, so start from
  // each field until one has a next: the focus must land on ANOTHER d20 field (not the row's
  // icon buttons), and Shift+Tab must come back.
  const focused = page.locator('input[type=number]:focus');
  let moved = false;
  for (let i = 0; i < 3 && !moved; i++) {
    await d20.nth(i).click();
    const from = await d20.nth(i).getAttribute('id');
    await page.keyboard.press('Tab');
    if ((await focused.count()) === 1 && (await focused.getAttribute('id')) !== from) {
      moved = true;
      await page.keyboard.press('Shift+Tab');
      await expect(focused).toHaveAttribute('id', from!);
    }
  }
  expect(moved, 'Tab never moved from one d20 field to another').toBe(true);
  // Typing a roll into the focused field takes (d20 + modifier = total updates).
  await page.keyboard.type('17');
  await expect(focused).toHaveValue('17');
});
