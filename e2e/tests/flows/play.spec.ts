import type { Page } from '@playwright/test';
import { test, expect, type Scratch } from './scratch';
import { addScratchMap, backgroundLoaded, scratchEncounter, tokenScreenPoints, watchConsole } from './helpers';

/** The Play page (checklist R10 / CK2 / PM1 / PM2), on the scratch campaign. The default layout
 * is Session Notes | Items | DM Notes chat. */

/** Run on a campaign with no session: /play?run=1 starts one instead of stopping on setup. */
async function runCampaign(page: Page, scratch: Scratch) {
  await page.goto(scratch.campaignUrl('/play?run=1'));
  await expect(page.getByRole('button', { name: 'Change window type (currently Session Notes)' })).toBeVisible();
  await expect.poll(() => page.url()).not.toContain('run=1');
}

async function setPaneKind(page: Page, current: string, next: string) {
  await page.getByRole('button', { name: `Change window type (currently ${current})` }).click();
  await page.getByRole('menuitem', { name: next }).click();
}

test('Run on a campaign with no session auto-starts one (/play?run=1)', async ({ page, scratch }) => {
  const consoleWatch = watchConsole(page);
  await runCampaign(page, scratch);
  // The session note it made is real and is what the workspace shows.
  await expect
    .poll(async () => (await scratch.api<{ items: { name: string; kind: string }[] }>('GET', `/notes?campaign_id=${scratch.campaign.id}`)).items.filter((n) => n.kind === 'session_prep').length)
    .toBe(1);
  await expect(page.getByRole('button', { name: 'Back to session setup' })).toBeVisible();
  expect(consoleWatch.problems()).toEqual([]);
});

test('Map pane renders the floor, and Run on map from Encounters runs IN the pane (PM2)', async ({ page, scratch }) => {
  const consoleWatch = watchConsole(page);
  const { encounter } = await scratchEncounter(scratch, 2);
  const map = await addScratchMap(scratch);
  await runCampaign(page, scratch);

  await setPaneKind(page, 'DM Notes', 'Map');
  await page.getByRole('button', { name: `Show ${map.name} here` }).click();
  await expect(page.locator('canvas').first()).toBeVisible();
  await expect.poll(() => backgroundLoaded(page)).toBe(true);

  await page.getByRole('button', { name: 'Open a sub-window' }).click();
  await page.getByRole('menuitem', { name: 'Encounters' }).click();
  await page.getByPlaceholder('Search encounters…').fill(encounter.name as string);
  const before = page.url();
  // exact: the browse row is itself a button whose name includes its actions' names.
  await page.getByRole('button', { name: 'Run on map', exact: true }).first().click();

  // Tokens land in the pane; the DM never left Play.
  await expect.poll(async () => (await tokenScreenPoints(page)).length).toBe(2);
  expect(page.url()).toBe(before);
  expect(consoleWatch.problems()).toEqual([]);
});

test('quick note appends a line to the running session note', async ({ page, scratch }) => {
  await runCampaign(page, scratch);
  await page.getByRole('button', { name: /Append a line to/ }).click();
  const composer = page.getByRole('presentation').getByRole('textbox');
  await expect(composer).toBeFocused();
  await page.keyboard.type('E2E the bridge is out');
  await page.keyboard.press('Enter');
  await expect
    .poll(async () => {
      const notes = await scratch.api<{ items: { kind: string; body: string | null }[] }>('GET', `/notes?campaign_id=${scratch.campaign.id}`);
      return notes.items.find((n) => n.kind === 'session_prep')?.body ?? '';
    })
    .toContain('E2E the bridge is out');
});

test('two chat panes: both work, a message sent in one shows', async ({ page, scratch }) => {
  await runCampaign(page, scratch);
  await setPaneKind(page, 'Items', 'DM Notes');
  const composers = page.getByRole('textbox', { name: /Quick note…/ });
  await expect(composers).toHaveCount(2);
  await composers.nth(1).click();
  await page.keyboard.type('E2E second pane message');
  await page.keyboard.press('Enter');
  await expect(page.getByText('E2E second pane message').first()).toBeVisible();
});
