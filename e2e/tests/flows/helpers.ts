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
    // Konva reports MP21 ("drawImage ... width or height of 0") as a console.error.
    if (m.type() === 'warning' && !/konva/i.test(text)) return;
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

/** Viewport coordinates of every token on the (first) Konva stage, read from Konva itself -
 * tokens are the draggable Groups react-konva renders for each PlacedToken. */
export async function tokenScreenPoints(page: Page, stageIndex = 0): Promise<ScreenPoint[]> {
  return page.evaluate((index) => {
    const K = (window as unknown as { Konva?: { stages: KonvaStage[] } }).Konva;
    type KonvaNode = { getClassName(): string; draggable(): boolean; getAbsolutePosition(): { x: number; y: number }; isVisible(): boolean };
    type KonvaStage = { container(): HTMLElement; find(fn: (n: KonvaNode) => boolean): KonvaNode[] };
    const stage = K?.stages?.[index];
    if (!stage) return [];
    const rect = stage.container().getBoundingClientRect();
    return stage
      .find((n) => n.getClassName() === 'Group' && n.draggable() && n.isVisible())
      .map((n) => {
        const p = n.getAbsolutePosition();
        return { x: rect.left + p.x, y: rect.top + p.y };
      });
  }, stageIndex);
}

/** The visible map canvas box (the Konva container), for drawing on empty floor. */
export async function stageBox(page: Page, stageIndex = 0) {
  const box = await page.evaluate((index) => {
    const K = (window as unknown as { Konva?: { stages: { container(): HTMLElement }[] } }).Konva;
    const r = K?.stages?.[index]?.container().getBoundingClientRect();
    return r ? { x: r.left, y: r.top, width: r.width, height: r.height } : null;
  }, stageIndex);
  expect(box, 'no Konva stage on the page').not.toBeNull();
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
}

/** Puts the mouse over the middle of the map (Konva stacks one canvas per layer, so a plain
 * locator hover is "intercepted" by the layer above). */
export async function hoverMap(page: Page, stageIndex = 0) {
  const box = await stageBox(page, stageIndex);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
}

/** True once a Konva Image on the stage has a loaded, non-empty bitmap - i.e. the floor's
 * background actually rendered, not just an empty canvas. */
export async function backgroundLoaded(page: Page, stageIndex = 0): Promise<boolean> {
  return page.evaluate((index) => {
    type Img = { getClassName(): string; image(): HTMLImageElement | HTMLCanvasElement | undefined };
    const K = (window as unknown as { Konva?: { stages: { find(fn: (n: Img) => boolean): Img[] }[] } }).Konva;
    const stage = K?.stages?.[index];
    if (!stage) return false;
    return stage
      .find((n) => n.getClassName() === 'Image')
      .some((n) => {
        const img = n.image();
        if (!img) return false;
        const w = img instanceof HTMLImageElement ? img.naturalWidth : img.width;
        return w > 200;
      });
  }, stageIndex);
}

/** Number of explored cells in a stored fog mask (FogState.explored, bit-packed base64). */
export function exploredCells(fog: { explored?: string } | undefined | null): number {
  if (!fog?.explored) return 0;
  let n = 0;
  for (const byte of Buffer.from(fog.explored, 'base64')) for (let b = byte; b; b >>= 1) n += b & 1;
  return n;
}
