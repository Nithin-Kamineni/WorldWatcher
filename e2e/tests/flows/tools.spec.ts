import type { Locator, Page } from '@playwright/test';
import { test, expect, type Scratch } from './scratch';
import { watchConsole } from './helpers';

/** Generators, palette and shell features (checklist R5 / CK1 / CK3 / CK4 / R3), on the scratch
 * world + campaign. Rows the dialogs create live under the scratch campaign/world and go with
 * it at cleanup. */

type Page_<T> = { items: T[] };

async function openPlay(page: Page, scratch: Scratch) {
  await page.goto(scratch.campaignUrl('/play?run=1'));
  await expect(page.getByRole('button', { name: 'Change window type (currently Items)' })).toBeVisible();
}

/** A builder card's dice button in the Items window's Random Tables sub-window. */
function builderRoll(page: Page, title: string): Locator {
  return page
    .getByText(title, { exact: true })
    .locator('xpath=ancestor::*[.//button[normalize-space()="Roll"]][1]')
    .getByRole('button', { name: 'Roll', exact: true });
}

/** Rows the dialogs/UI made under the scratch campaign/world are not cascaded by a campaign
 * delete (quests, creatures, ... have plain FKs), so register them for cleanup. */
// (Rows made here with scratch.api rather than scratch.create are picked up the same way.)
test.afterEach(async ({ scratch }) => {
  const c = scratch.campaign.id;
  const lists: [string, string][] = [
    ['quests', `/quests?campaign_id=${c}`],
    ['factions', `/factions?campaign_id=${c}`],
    ['creatures', `/creatures?campaign_id=${c}&limit=100`],
    ['articles', `/articles?world_id=${scratch.world.id}&limit=100`],
  ];
  for (const [resource, url] of lists) {
    const rows = await scratch.api<Page_<{ id: string; campaign_id?: string | null }>>('GET', url).catch(() => ({ items: [] }));
    for (const row of rows.items) if (resource !== 'creatures' || row.campaign_id === c) scratch.track(resource, row.id);
  }
});

test('quick roll: NPC Builder rolls every table and saves the NPC', async ({ page, scratch }) => {
  const consoleWatch = watchConsole(page);
  await openPlay(page, scratch);
  await builderRoll(page, 'NPC Builder').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('Random NPC');
  const save = dialog.getByRole('button', { name: 'Save NPC' });
  await expect(save).toBeEnabled();
  await save.click();
  await expect(dialog).toBeHidden();
  await expect
    .poll(async () => (await scratch.api<Page_<{ id: string }>>('GET', `/creatures?campaign_id=${scratch.campaign.id}&limit=50`)).items.length)
    .toBeGreaterThan(0);
  expect(consoleWatch.problems()).toEqual([]);
});

test('plot hook: rolls premise / twist / climax and saves a quest', async ({ page, scratch }) => {
  await openPlay(page, scratch);
  await builderRoll(page, 'Plot Hook').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('Random plot hook');
  const save = dialog.getByRole('button', { name: 'Save as quest' });
  await expect(save).toBeEnabled();
  await save.click();
  await expect(dialog).toBeHidden();
  await expect
    .poll(async () => (await scratch.api<Page_<{ id: string }>>('GET', `/quests?campaign_id=${scratch.campaign.id}`)).items.length)
    .toBe(1);
});

test('shop builder: rolls a shop and creates it with stock', async ({ page, scratch }) => {
  await openPlay(page, scratch);
  await builderRoll(page, 'Shop Builder').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('Random shop');
  const create = dialog.getByRole('button', { name: 'Create shop' });
  await expect(create).toBeEnabled();
  await create.click();
  await expect(dialog).toBeHidden();
  await expect
    .poll(async () => (await scratch.api<Page_<{ id: string }>>('GET', `/articles?world_id=${scratch.world.id}&limit=20`)).items.length)
    .toBeGreaterThan(0);
});

/** Ctrl+K, type, Enter on the first hit of `name`. */
async function paletteOpen(page: Page, name: string) {
  await page.keyboard.press('Control+k');
  await page.keyboard.type(name);
  await expect(page.getByRole('option', { name: new RegExp(name) }).first()).toBeVisible();
  await page.keyboard.press('Enter');
}

/** A dialog showing `name`, as text or as a form field's value. */
async function expectDialogShowing(page: Page, name: string) {
  const dialog = page.getByRole('dialog');
  await expect(dialog.locator(`input[value="${name}"]`).or(dialog.getByText(name)).first()).toBeVisible();
}

test('Ctrl+K on a quest opens that quest, not just the list (CK1)', async ({ page, scratch }) => {
  const quest = await scratch.api('POST', '/quests', { campaign_id: scratch.campaign.id, name: 'E2E Rescue the Miller' });
  await page.goto(scratch.campaignUrl('/home'));
  await expect(page.getByRole('banner')).toBeVisible();
  await paletteOpen(page, 'E2E Rescue the Miller');
  await expect.poll(() => page.url()).toContain('tab=quests');
  expect(page.url()).toContain(`open=${quest.id}`);
  await expectDialogShowing(page, 'E2E Rescue the Miller');
});

test('Ctrl+K on a faction opens that faction, not just the list (CK1)', async ({ page, scratch }) => {
  const faction = await scratch.api('POST', '/factions', { campaign_id: scratch.campaign.id, name: 'E2E Order of the Lamp' });
  await page.goto(scratch.campaignUrl('/home'));
  await expect(page.getByRole('banner')).toBeVisible();
  await paletteOpen(page, 'E2E Order of the Lamp');
  await expect.poll(() => page.url()).toContain(`open=${faction.id}`);
  await expectDialogShowing(page, 'E2E Order of the Lamp');
});

test('Alt+Shift+N opens the New NPC form (CK4)', async ({ page, scratch }) => {
  await page.goto(scratch.campaignUrl('/home'));
  await expect(page.getByRole('banner')).toBeVisible();
  await page.locator('body').click({ position: { x: 5, y: 600 } }); // focus the page, not a control
  await page.keyboard.press('Alt+Shift+N');
  await expect(page.getByRole('dialog')).toContainText(/NPC/);
});

test('a page that crashes shows its error inside the shell, which keeps working (R3)', async ({ page, scratch }) => {
  const encounter = await scratch.create('encounters', { campaign_id: scratch.campaign.id, name: 'E2E Broken Encounter' });
  // Corrupt just this encounter in the list responses (a null name), then search: the page's
  // name filter throws while rendering - the kind of bad row a migration could leave behind.
  await page.route(/\/api\/encounters(\/details)?\?/, async (route) => {
    const res = await route.fetch();
    const body = await res.json();
    for (const item of body.items ?? []) if (item.id === encounter.id) item.name = null;
    await route.fulfill({ response: res, json: body });
  });
  await page.goto(scratch.campaignUrl('/encounters'));
  await page.getByPlaceholder('Search encounters by name').fill('E2E');
  await expect(page.getByRole('alert').filter({ hasText: 'This page failed' })).toBeVisible();
  // The shell is still alive: top bar and rail work, and navigating clears the error.
  await expect(page.getByRole('banner')).toBeVisible();
  await page.getByRole('button', { name: 'DM Notes' }).click();
  await expect.poll(() => page.url()).toContain('/notes');
  await expect(page.getByRole('alert').filter({ hasText: 'This page failed' })).toHaveCount(0);
});
