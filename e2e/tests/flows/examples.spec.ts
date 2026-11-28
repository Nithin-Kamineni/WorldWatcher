import { test, expect } from './scratch';

/** Worked examples of the two kinds of flow test. Copy one when adding a flow.
 * Prefer a scripted test here over clicking through with the Playwright MCP tools: a
 * script re-runs in seconds, an MCP click-through costs minutes every time. */

test('a note opens by its readable slug (writes go to a scratch campaign)', async ({ page, scratch }) => {
  const note = await scratch.create('notes', { campaign_id: scratch.campaign.id, name: 'E2E Field Notes' });
  expect(note.slug).toBe('e2e-field-notes');

  await page.goto(scratch.campaignUrl(`/notes/${note.slug}`));
  await expect(page.getByText('E2E Field Notes').first()).toBeVisible();
  expect(page.url()).toContain('/notes/e2e-field-notes');
});

test('Ctrl+K finds a compendium creature and opens its stat block in place (read-only)', async ({ page, scratch }) => {
  await page.goto(scratch.worldUrl('/home'));
  await expect(page.getByText(scratch.world.name as string).first()).toBeVisible();
  const before = page.url();

  await page.keyboard.press('Control+k');
  await page.keyboard.type('goblin');
  // The compendium hit ranks first for an exact name; Enter opens it without navigating.
  await expect(page.getByRole('option', { name: /goblin/i }).first()).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog')).toContainText(/goblin/i);
  expect(page.url()).toBe(before);
});
