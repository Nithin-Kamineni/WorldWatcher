import type { Page } from '@playwright/test';
import { expect, type Scratch } from './scratch';

/** Shared setup for the money-flow specs (checklist R10). Everything here writes ONLY into the
 * scratch world/campaign the `scratch` fixture creates and deletes - never the DM's data. */

type Row = { id: string; slug?: string | null; [k: string]: unknown };
type LibraryFloor = { id: string; width: number | null; height: number | null };
type LibraryItem = Row & { name: string; floors: LibraryFloor[] };

/** A library map copied into the scratch campaign (POST /map-library/{id}/add-to-campaign), so
 * no real map is ever touched. Prefers a single-floor landscape map: a tall one leaves most of
 * a 1600x900 window empty. */
export async function addScratchMap(scratch: Scratch, name = 'E2E Battle Map'): Promise<Row & { primary_floor_id: string }> {
  const page = await scratch.api<{ items: LibraryItem[] }>('GET', '/map-library?limit=60&tags=floors:single');
  const pick =
    page.items.find((m) => m.floors.length === 1 && (m.floors[0].width ?? 0) >= (m.floors[0].height ?? 1)) ??
    page.items.find((m) => m.floors.length >= 1);
  if (!pick) throw new Error('The map library is empty - seed it (Database/Maintainance/scripts/seed_map_library.py).');
  const map = await scratch.api<Row & { primary_floor_id: string }>('POST', `/map-library/${pick.id}/add-to-campaign`, {
    campaign_id: scratch.campaign.id,
    name,
  });
  scratch.track('maps', map.id);
  return map;
}

/** A compendium creature (campaign-less, so nothing is written to it) with a stat block. */
export async function compendiumCreature(scratch: Scratch, name = 'Goblin'): Promise<Row & { hit_points: number }> {
  const page = await scratch.api<{ items: (Row & { name: string; campaign_id: string | null; hit_points: number | null })[] }>(
    'GET',
    `/creatures?q=${encodeURIComponent(name)}&limit=100`,
  );
  const hit =
    page.items.find((c) => c.name === name && !c.campaign_id && (c.hit_points ?? 0) > 0) ??
    page.items.find((c) => !c.campaign_id && (c.hit_points ?? 0) > 0);
  if (!hit) throw new Error(`No compendium creature like "${name}"`);
  return hit as Row & { hit_points: number };
}

/** A fixed encounter in the scratch campaign with `quantity` copies of one compendium creature. */
export async function scratchEncounter(scratch: Scratch, quantity = 3, name = 'E2E Goblin Ambush') {
  const creature = await compendiumCreature(scratch);
  const encounter = await scratch.create('encounters', {
    campaign_id: scratch.campaign.id,
    name,
    resolution_type: 'fixed',
    status: 'ready',
  });
  await scratch.api('POST', `/encounters/${encounter.id}/creatures`, { creature_id: creature.id, quantity });
  return { encounter, creature };
}

/** Console errors / uncaught exceptions during a test. `problems()` is the list so far. */
export function watchConsole(page: Page, ignore: RegExp[] = []) {
  const found: string[] = [];
  const ignored = [/Download the React DevTools/, /favicon\.ico/, ...ignore];
  page.on('pageerror', (e) => found.push(`uncaught: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() !== 'error' && m.type() !== 'warning') return;
    const text = m.text();
    if (m.type() === 'warning') return;
    if (ignored.some((re) => re.test(text))) return;
    found.push(`${m.type()}: ${text}`);
  });
  return { problems: () => [...found] };
}

/** The DM page's screen-reader token list (MapTokenScreenReaderList) - the DOM view of what
 * is on the canvas: one <li> per token with its HP and conditions. */
export function tokenList(page: Page) {
  return page.locator('section[aria-label^="Tokens on"] li');
}

export type ScreenPoint = { x: number; y: number };

/** Viewport coordinates of every token on the play map, asked of the Pixi view itself; its
 * canvas is [data-testid=play-map-canvas]. */
export async function tokenScreenPoints(page: Page, stageIndex = 0): Promise<ScreenPoint[]> {
  return page.evaluate((index) => {
    const pm = (window as unknown as { __wwPlayMap?: { view: { tokenScreenPoints(): Array<{ x: number; y: number }> } } }).__wwPlayMap;
    const pc = document.querySelectorAll('[data-testid="play-map-canvas"]')[index] as HTMLElement | undefined;
    if (!pm || !pc) return [];
    const r = pc.getBoundingClientRect();
    return pm.view.tokenScreenPoints().map((p) => ({ x: r.left + p.x, y: r.top + p.y }));
  }, stageIndex);
}

/** The visible map canvas box, for drawing on empty floor. */
export async function stageBox(page: Page, stageIndex = 0) {
  const box = await page.evaluate((index) => {
    const pc = document.querySelectorAll('[data-testid="play-map-canvas"]')[index] as HTMLElement | undefined;
    const r = pc?.getBoundingClientRect();
    return r ? { x: r.left, y: r.top, width: r.width, height: r.height } : null;
  }, stageIndex);
  expect(box, 'no map canvas on the page').not.toBeNull();
  return box!;
}

/** The floor row as the server has it (tokens, initiative and fog live in raw_data). */
export async function getFloor(scratch: Scratch, mapId: string, floorId: string) {
  const floors = await scratch.api<(Row & { raw_data: Record<string, unknown> | null })[]>('GET', `/maps/${mapId}/floors`);
  return floors.find((f) => f.id === floorId)!;
}

/** Waits for the map page's canvas and the token list to exist. */
export async function openMap(page: Page, url: string) {
  await page.goto(url);
  await expect(page.locator('canvas').first()).toBeVisible();
  await expect(page.locator('section[aria-label^="Tokens on"]')).toBeAttached();
  await waitForMapCanvas(page);
}

/** The Pixi play map exists and has drawn (it starts asynchronously, a frame or two after the
 * page). */
export async function waitForMapCanvas(page: Page) {
  await page.waitForFunction(
    () =>
      !!document.querySelector('[data-testid="play-map-canvas"]') &&
        ((window as unknown as { __wwPlayMap?: { view: { framesRendered: number } } }).__wwPlayMap?.view.framesRendered ?? 0) > 0,
    null,
    { timeout: 20_000 },
  );
}

/** Puts the mouse over the middle of the map. */
export async function hoverMap(page: Page, stageIndex = 0) {
  const box = await stageBox(page, stageIndex);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
}

/** True once the floor's background has actually rendered, not just an empty canvas. */
export async function backgroundLoaded(page: Page, stageIndex = 0): Promise<boolean> {
  return page.evaluate((index) => {
    const pm = (window as unknown as { __wwPlayMap?: { view: { backgroundReady(): boolean } } }).__wwPlayMap;
    return !!pm && !!document.querySelectorAll('[data-testid="play-map-canvas"]')[index] && pm.view.backgroundReady();
  }, stageIndex);
}

/** Number of explored cells in a stored fog mask (FogState.explored, bit-packed base64). */
export function exploredCells(fog: { explored?: string } | undefined | null): number {
  if (!fog?.explored) return 0;
  let n = 0;
  for (const byte of Buffer.from(fog.explored, 'base64')) for (let b = byte; b; b >>= 1) n += b & 1;
  return n;
}
