import type { Page } from '@playwright/test';
import { test, expect } from './scratch';
import { PIN_GROUPS, REGION_LAYER, atlasDocument, publishGeneratedRender } from '../atlasFixture';

/** ED8 Atlas page + light viewer: the hero map shown big, set as hero, hover a pin -> preview
 * card with the entity's LIVE name, open a detail map through its dashed outline, breadcrumb
 * back, a territory hover shows its faction, "preview as players" drops the GM-only group, and a
 * pin click opens the article. Writes go to a scratch world; the renders are published through
 * the real export job (atlasFixture.ts). */

const W = 4096;
const H = 2048;
const SHOTS = process.env.ATLAS_SHOTS_DIR;

type AtlasHandle = { scene: { view: { scale: number; x: number; y: number }; settled(ms?: number): Promise<boolean>; pinScreenPoint(id: string): { x: number; y: number } | null } };
declare global {
  interface Window {
    __wwAtlas?: AtlasHandle & Record<string, unknown>;
  }
}

async function viewerReady(page: Page) {
  await expect(page.getByTestId('atlas-viewer-canvas')).toBeVisible();
  await page.waitForFunction(() => !!window.__wwAtlas, null, { timeout: 15_000 });
  await page.waitForFunction(async () => (await window.__wwAtlas!.scene.settled(200)) === true, null, { timeout: 20_000 });
}

async function canvasBox(page: Page) {
  const box = await page.getByTestId('atlas-viewer-canvas').boundingBox();
  if (!box) throw new Error('no canvas');
  return box;
}

async function pinPoint(page: Page, id: string) {
  // ED7a 15: under load the pin layer can lag the "settled" frame - wait for the pin itself.
  await page.waitForFunction((pid) => !!window.__wwAtlas?.scene.pinScreenPoint(pid), id, { timeout: 20_000 });
  const p = await page.evaluate((pid) => window.__wwAtlas!.scene.pinScreenPoint(pid), id);
  if (!p) throw new Error(`no pin ${id}`);
  const box = await canvasBox(page);
  // The marker's head sits above the tip.
  return { x: box.x + p.x, y: box.y + p.y - 14 };
}

/** Hover a pin until its card shows `title`. ED7a 15: in the 8-way run a hover could land before
 * the link resolver answered (or before a re-fit moved the pin), and the card never caught up with
 * the stale mouse position - re-read the pin's point and hover again until it does. */
async function hoverPin(page: Page, id: string, title: string) {
  await expect(async () => {
    const p = await pinPoint(page, id);
    await page.mouse.move(p.x - 3, p.y);
    await page.mouse.move(p.x, p.y);
    await expect(page.getByTestId('pin-preview-title')).toHaveText(title, { timeout: 3000 });
  }).toPass({ timeout: 30_000 });
}

async function worldPoint(page: Page, wx: number, wy: number) {
  const v = await page.evaluate(() => window.__wwAtlas!.scene.view);
  const box = await canvasBox(page);
  return { x: box.x + wx * v.scale + v.x, y: box.y + wy * v.scale + v.y };
}

test('atlas page: hero, pins, preview, detail map, breadcrumb, territories, player view', async ({ page, scratch }) => {
  test.setTimeout(120_000);
  const worldId = scratch.world.id;
  const article = await scratch.create('articles', { world_id: worldId, category: 'settlement', name: 'Port Virell', body: '<p>A salt-stained harbour town where the river meets the sea, ruled by a council of ship captains.</p>', visibility: 'player' });
  const faction = await scratch.create('factions', { campaign_id: scratch.campaign.id, name: 'The Iron Compact', faction_type: 'guild', color: '#2f5d8a' });

  const pins = [
    { id: 'pin_article', layer: PIN_GROUPS.cities.id, x: 2000, y: 1000, link: { type: 'article', id: article.id } },
    { id: 'pin_missing', layer: PIN_GROUPS.dungeons.id, x: 2500, y: 1250, link: { type: 'article', id: '00000000-0000-4000-8000-000000000001' } },
    { id: 'pin_unlinked', layer: PIN_GROUPS.dungeons.id, x: 1500, y: 1300 },
    { id: 'pin_gm', layer: PIN_GROUPS.gm.id, x: 2300, y: 800, link: { type: 'article', id: article.id } },
  ];
  const regions = [{ id: 'reg_compact', layer: REGION_LAYER.id, points: [1200, 600, 1800, 560, 1900, 1100, 1300, 1200], colour: '#888888', borderWidth: 4, borderStyle: 'solid', innerOpacity: 0.2, factionId: faction.id }];
  const parent = await scratch.create('map-projects', { world_id: worldId, campaign_id: null, mode: 'atlas', name: 'The Shattered Coast', width: W, height: H, document: atlasDocument(W, H, { pins, regions }) });
  await publishGeneratedRender(scratch.api, parent.id, W, H, { seed: 11 });
  const rect = { x: 2600, y: 400, width: 800, height: 400 };
  const child = await scratch.create('map-projects', { world_id: worldId, campaign_id: null, mode: 'atlas', name: 'Virell Harbour', width: 2048, height: 1024, parent_project_id: parent.id, document: atlasDocument(2048, 1024, { parent: { projectId: parent.id, rect } }) });
  await publishGeneratedRender(scratch.api, child.id, 2048, 1024, { seed: 5 });

  // ---- the Atlas page: the only top-level map is the hero
  await page.goto(scratch.worldUrl('/atlas'));
  await expect(page.getByTestId('atlas-hero-name')).toHaveText('The Shattered Coast');
  await viewerReady(page);
  await expect(page.getByTestId('atlas-legend')).toContainText('Cities');
  await expect(page.getByTestId('atlas-legend')).toContainText('GM notes');
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/atlas-page.png` });

  // ---- hover a pin -> preview card with the article's LIVE name
  await hoverPin(page, 'pin_article', 'Port Virell');
  await expect(page.getByTestId('pin-preview-card')).toBeVisible();
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/atlas-hover-pin.png` });

  // ---- missing link + unlinked states
  await hoverPin(page, 'pin_missing', 'Missing link');
  await hoverPin(page, 'pin_unlinked', 'Unlinked pin');

  // ---- territory hover shows the faction
  await expect(async () => {
    const tp = await worldPoint(page, 1500, 850);
    await page.mouse.move(tp.x - 3, tp.y);
    await page.mouse.move(tp.x, tp.y);
    await expect(page.getByTestId('territory-card-title')).toHaveText('The Iron Compact', { timeout: 3000 });
  }).toPass({ timeout: 30_000 });
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/atlas-hover-territory.png` });

  // ---- set as hero
  // UI7: "Set as hero map" lives in the overlaid "Edit map ▾" menu.
  await page.getByTestId('atlas-edit-menu').click();
  await page.getByTestId('atlas-set-hero').click();
  await expect(page.getByTestId('atlas-set-hero')).toBeHidden();
  await page.getByTestId('atlas-edit-menu').click();
  await expect(page.getByTestId('atlas-set-hero')).toHaveAttribute('aria-disabled', 'true');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('atlas-set-hero')).toBeHidden();
  const ov = await scratch.api<{ explicit_hero_id: string }>('GET', `/atlas/worlds/${worldId}`);
  expect(ov.explicit_hero_id).toBe(parent.id);

  // ---- search places -> fly to the pin
  // Plan 12 S9: the search spans every map of the world - the pin's row, not the detail map's.
  await page.getByTestId('atlas-search').fill('virell');
  await page.locator('[data-testid="atlas-search-hit"][data-kind="pin"]').first().click();
  await expect(page.getByTestId('pin-preview-title')).toHaveText('Port Virell', { timeout: 5000 });

  // ---- open the detail map through its dashed outline (top edge), breadcrumb back
  await page.keyboard.press('0');
  await page.getByTestId('atlas-fit').click();
  await page.waitForTimeout(500);
  let ep = { x: 0, y: 0 };
  await expect(async () => {
    ep = await worldPoint(page, rect.x + rect.width / 2, rect.y);
    await page.mouse.move(ep.x - 3, ep.y);
    await page.mouse.move(ep.x, ep.y);
    await expect(page.getByTestId('pin-preview-title')).toHaveText('Virell Harbour', { timeout: 3000 });
  }).toPass({ timeout: 30_000 });
  // Plan 12 S9: a published detail map is flown into (seamless zoom), not opened on its own page.
  await page.mouse.click(ep.x, ep.y);
  await expect
    .poll(() => page.evaluate(() => (window.__wwAtlas as unknown as { seamless(): { rootId: string } }).seamless().rootId), { timeout: 20_000 })
    .toBe(child.id);
  await expect(page.getByTestId(`atlas-ladder-rung-${child.id}`)).toHaveAttribute('data-state', 'current');
  // Its own page still has the breadcrumb.
  await page.goto(scratch.worldUrl('/atlas/virell-harbour'));
  await expect(page).toHaveURL(/\/atlas\/virell-harbour/);
  // UI7: the breadcrumb is the header's eyebrow (ancestors only); the map itself is the title.
  await expect(page.getByTestId('atlas-breadcrumb')).toContainText('The Shattered Coast');
  await expect(page.getByTestId('atlas-crumb-0')).toHaveText('The Shattered Coast');
  await expect(page.getByTestId('atlas-hero-name')).toHaveText('Virell Harbour');
  await viewerReady(page);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/atlas-detail.png` });
  await page.getByTestId('atlas-crumb-0').click();
  await expect(page).toHaveURL(/\/atlas\/the-shattered-coast$/);
  await viewerReady(page);

  // ---- preview as players: the GM-only group and pin are gone
  // UI7: ONE GM / Players eye (same testid as the old toggle); the banner's "Back to GM" undoes it.
  await expect(page.getByTestId('atlas-player-toggle')).toHaveAttribute('data-view', 'gm');
  await page.getByTestId('atlas-player-toggle').click();
  await expect(page.getByTestId('atlas-player-toggle')).toHaveAttribute('data-view', 'players');
  await expect(page.getByTestId('atlas-player-toggle')).toHaveAttribute('aria-pressed', 'true');
  await viewerReady(page);
  await expect(page.getByTestId('atlas-legend')).not.toContainText('GM notes');
  expect(await page.evaluate(() => (window.__wwAtlas as unknown as { view(): { pins: Array<{ id: string }> } }).view().pins.map((p) => p.id))).not.toContain('pin_gm');
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/atlas-player.png` });
  await page.getByTestId('atlas-player-banner-exit').click();
  await expect(page.getByTestId('atlas-player-toggle')).toHaveAttribute('data-view', 'gm');
  await viewerReady(page);
  await expect(page.getByTestId('atlas-legend')).toContainText('GM notes');

  // ---- a pin click opens the article
  await hoverPin(page, 'pin_article', 'Port Virell');
  const ap2 = await pinPoint(page, 'pin_article');
  await page.mouse.click(ap2.x, ap2.y);
  await expect(page).toHaveURL(/\/manager\/entry\/port-virell/);
});

test('atlas page: empty state and a world-level battlemap', async ({ page, scratch }) => {
  await page.goto(scratch.worldUrl('/atlas'));
  await expect(page.getByTestId('atlas-empty')).toBeVisible();
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/atlas-empty.png` });
  // A battlemap outside any campaign (Q5), from the Atlas page.
  await page.getByTestId('atlas-new-battlemap').click();
  await page.getByTestId('new-map-name').fill('Crossroads Ambush');
  await page.getByTestId('new-map-create').click();
  await expect(page).toHaveURL(/\/editor\//);
  const rows = await scratch.api<{ items: Array<{ id: string; name: string; campaign_id: string | null; mode: string }> }>('GET', `/map-projects?world_id=${scratch.world.id}`);
  const bm = rows.items.find((r) => r.name === 'Crossroads Ambush');
  expect(bm?.mode).toBe('battlemap');
  expect(bm?.campaign_id).toBeNull();
  if (bm) scratch.track('map-projects', bm.id);
});

/** Plan/11 UI7 (W25-W27): the overlaid toolbar (Edit map ▾, Present), the "New map" tile and each
 * card's ⋮ menu - Rename / Duplicate / Save as template / Delete (which names the detail maps that
 * go too). Everything lands in the scratch world; the template is global, so it is tracked. */
test('atlas page: edit menu, present, new-map tile and card menus', async ({ page, scratch }) => {
  test.setTimeout(120_000);
  const worldId = scratch.world.id;
  const hero = await scratch.create('map-projects', { world_id: worldId, campaign_id: null, mode: 'atlas', name: 'Northreach', width: 2048, height: 1024, document: atlasDocument(2048, 1024) });
  await publishGeneratedRender(scratch.api, hero.id, 2048, 1024, { seed: 3 });
  const spare = await scratch.create('map-projects', { world_id: worldId, campaign_id: null, mode: 'atlas', name: 'Spare Map', width: 1024, height: 512, document: atlasDocument(1024, 512) });
  const doomed = await scratch.create('map-projects', { world_id: worldId, campaign_id: null, mode: 'atlas', name: 'Doomed Isle', width: 1024, height: 512, document: atlasDocument(1024, 512) });
  await scratch.create('map-projects', { world_id: worldId, campaign_id: null, mode: 'atlas', name: 'Doomed Cove', width: 1024, height: 512, parent_project_id: doomed.id, document: atlasDocument(1024, 512, { parent: { projectId: doomed.id, rect: { x: 100, y: 100, width: 400, height: 200 } } }) });
  await scratch.api('PUT', `/atlas/worlds/${worldId}/hero`, { project_id: hero.id });

  await page.goto(scratch.worldUrl('/atlas'));
  await expect(page.getByTestId('atlas-hero-name')).toHaveText('Northreach');
  await expect(page.getByTestId('atlas-hero-header')).toContainText(`Atlas of ${scratch.world.name}`);
  await viewerReady(page);

  // ---- Edit map ▾: open in editor, hero (already), full size; no "Publish now" on a fresh publish
  await page.getByTestId('atlas-edit-menu').click();
  await expect(page.getByTestId('atlas-edit-open')).toBeVisible();
  await expect(page.getByTestId('atlas-set-hero')).toHaveAttribute('aria-disabled', 'true');
  await expect(page.getByTestId('atlas-open-full')).toBeVisible();
  await expect(page.getByTestId('atlas-publish-now')).toHaveCount(0);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/atlas-edit-menu.png` });
  await page.keyboard.press('Escape');

  // ---- Present: the hero goes fullscreen with only zoom + the map key; leaving restores it
  await page.getByTestId('atlas-present').click();
  await expect(page.getByTestId('atlas-hero')).toHaveAttribute('data-presenting', 'true');
  await expect(page.getByTestId('atlas-edit-menu')).toBeHidden();
  await expect(page.getByTestId('atlas-hero-header')).toHaveCount(0);
  await expect(page.getByTestId('atlas-fit')).toBeVisible();
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/atlas-present.png` });
  await page.evaluate(() => document.exitFullscreen());
  await expect(page.getByTestId('atlas-hero')).not.toHaveAttribute('data-presenting', 'true');
  await expect(page.getByTestId('atlas-edit-menu')).toBeVisible();

  // ---- the "New map" tile is last and opens the new-map flow
  const cards = page.getByTestId('atlas-cards');
  await expect(cards.locator(':scope > *').last()).toHaveAttribute('data-testid', 'atlas-new-map');
  await page.getByTestId('atlas-new-map').click();
  await expect(page.getByTestId('new-map-dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('new-map-dialog')).toBeHidden();
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/atlas-cards.png`, fullPage: true });

  // ---- Rename…
  await page.getByTestId(`atlas-card-menu-${spare.id}`).click();
  await page.getByTestId('atlas-card-rename').click();
  await page.getByTestId('name-dialog-name').fill('Southmarch');
  await page.getByTestId('name-dialog-confirm').click();
  await expect(page.getByTestId(`atlas-card-${spare.id}`).getByTestId('atlas-card-name')).toHaveText('Southmarch');
  expect((await scratch.api<{ name: string }>('GET', `/map-projects/${spare.id}`)).name).toBe('Southmarch');

  // ---- Duplicate…
  await page.getByTestId(`atlas-card-menu-${spare.id}`).click();
  await page.getByTestId('atlas-card-duplicate').click();
  await expect(page.getByTestId('name-dialog-name')).toHaveValue('Southmarch (copy)');
  await page.getByTestId('name-dialog-confirm').click();
  await expect(page.getByTestId('atlas-card-name').filter({ hasText: 'Southmarch (copy)' })).toBeVisible();

  // ---- Save as template… (global row: tracked for cleanup)
  const tplName = `E2E atlas template ${Date.now()}`;
  await page.getByTestId(`atlas-card-menu-${spare.id}`).click();
  await page.getByTestId('atlas-card-template').click();
  await page.getByTestId('name-dialog-name').fill(tplName);
  await page.getByTestId('name-dialog-confirm').click();
  await expect(page.getByTestId('template-dialog')).toBeHidden();
  const tpls = await scratch.api<Array<{ id: string; name: string }>>('GET', '/map-templates');
  const tpl = tpls.find((t) => t.name === tplName);
  expect(tpl).toBeTruthy();
  if (tpl) scratch.track('map-templates', tpl.id);

  // ---- Delete… names the detail map that goes with it
  await page.getByTestId(`atlas-card-menu-${doomed.id}`).click();
  await page.getByTestId('atlas-card-delete').click();
  await expect(page.getByTestId('atlas-delete-children')).toContainText('Doomed Cove');
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/atlas-delete.png` });
  await page.getByTestId('atlas-delete-confirm').click();
  await expect(page.getByTestId(`atlas-card-${doomed.id}`)).toHaveCount(0);
  const rows = await scratch.api<{ items: Array<{ name: string }> }>('GET', `/map-projects?world_id=${worldId}`);
  expect(rows.items.map((r) => r.name).sort()).toEqual(['Northreach', 'Southmarch', 'Southmarch (copy)']);

  // ---- an unpublished map: "Publish now" is offered (it opens the editor, whose Back publishes)
  await page.getByTestId(`atlas-card-menu-${spare.id}`).click();
  await page.getByTestId('atlas-card-open').click();
  await expect(page.getByTestId('atlas-hero-name')).toHaveText('Southmarch');
  await page.getByTestId('atlas-edit-menu').click();
  await expect(page.getByTestId('atlas-publish-now')).toContainText('Not published yet');
  await expect(page.getByTestId('atlas-open-full')).toHaveCount(0);
});

test.describe('dark theme', () => {
  test.use({ colorScheme: 'dark' });
  test('atlas viewer: NPC, quest and faction cards in the dark theme', async ({ page, scratch }) => {
    test.setTimeout(90_000);
    const cid = scratch.campaign.id;
    const npc = await scratch.create('creatures', { campaign_id: cid, category: 'npc', name: 'Captain Mirelle Vos', slug: `mirelle-${Date.now()}`, profession: 'Harbour master', description: 'Weathered, sharp-eyed and owed favours by half the docks.' });
    const quest = await scratch.create('quests', { campaign_id: cid, name: 'The Drowned Bell', status: 'active', description: 'Recover the temple bell from the wreck before the storm season.' });
    const faction = await scratch.create('factions', { campaign_id: cid, name: 'Salt Wardens', faction_type: 'militia', color: '#3f7a3a', power: 3 });
    const pins = [
      { id: 'p_npc', layer: PIN_GROUPS.cities.id, x: 900, y: 500, link: { type: 'npc', id: npc.id } },
      { id: 'p_quest', layer: PIN_GROUPS.dungeons.id, x: 1200, y: 600, link: { type: 'quest', id: quest.id } },
      { id: 'p_faction', layer: PIN_GROUPS.cities.id, x: 1050, y: 380, link: { type: 'faction', id: faction.id }, glyph: 'castle' },
    ];
    const map = await scratch.create('map-projects', { world_id: scratch.world.id, campaign_id: null, mode: 'atlas', name: 'Saltmarch', width: 2048, height: 1024, document: atlasDocument(2048, 1024, { pins }) });
    await publishGeneratedRender(scratch.api, map.id, 2048, 1024, { seed: 21 });
    await page.goto(scratch.worldUrl(`/atlas/${map.slug ?? map.id}`));
    await viewerReady(page);
    for (const [id, title] of [['p_npc', 'Captain Mirelle Vos'], ['p_quest', 'The Drowned Bell'], ['p_faction', 'Salt Wardens']] as const) {
      await hoverPin(page, id, title);
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/atlas-dark-${id}.png` });
    }
    // The campaign chip on a campaign-scoped kind.
    await expect(page.getByTestId('pin-preview-card')).toContainText(String(scratch.campaign.name));
  });
});
