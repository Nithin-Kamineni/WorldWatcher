import type { Page } from '@playwright/test';
import { test, expect } from './scratch';
import { atlasDocument, publishGeneratedRender } from '../atlasFixture';

/** Plan 12 S9: seamless zoom on the Atlas page. A world with a kingdom inside it and a town inside
 * that, each published through the real export job. Wheel-zooming into the kingdom crossfades it in
 * and re-roots the camera there (its pins take over, the ladder says where you are); searching a
 * label on the town flies through every level to it; a ladder rung flies back out; Present's living
 * atlas switch turns the moving water and clouds on. Everything is in a scratch world.
 * `SEAMLESS_SHOTS=<dir>` writes screenshots for the review. */

const SHOTS = process.env.SEAMLESS_SHOTS;

type Seam = { rootId: string; focusId: string; nodes: string[]; ladder: Array<{ id: string; name: string; state: string }>; camera: { scale: number; aspect: number; x: number; y: number } };
type Handle = {
  scene: { settled(ms?: number): Promise<boolean>; shownLayers(): Array<{ id: string; alpha: number; ready: boolean }>; pinScreenPoint(id: string): { x: number; y: number } | null; mode: string };
  seamless(): Seam;
};
const seam = (page: Page) => page.evaluate(() => (window as unknown as { __wwAtlas: Handle }).__wwAtlas.seamless());

async function viewerReady(page: Page) {
  await expect(page.getByTestId('atlas-viewer-canvas')).toBeVisible();
  await page.waitForFunction(() => !!(window as unknown as { __wwAtlas?: Handle }).__wwAtlas, null, { timeout: 15_000 });
  await page.waitForFunction(async () => (await (window as unknown as { __wwAtlas: Handle }).__wwAtlas.scene.settled(200)) === true, null, { timeout: 20_000 });
}

function labelsLayer(doc: ReturnType<typeof atlasDocument>, labels: unknown[]) {
  doc.groups.find((g) => g.id === 'labels')!.layers.push({ id: 'town_names', kind: 'labels', name: 'Town names', visible: true, locked: false, opacity: 1, blend: 'normal', gmOnly: false, params: {} });
  (doc as { labels: unknown[] }).labels = labels;
  return doc;
}

test('atlas seamless zoom: crossfade + re-root, search and fly, ladder, living atlas', async ({ page, scratch }) => {
  test.setTimeout(240_000);
  const worldId = scratch.world.id;
  const W = 4096;
  const H = 2048;
  // World -> kingdom (a 512x256 crop drawn at 4096x2048 = 8x) -> town (a 512x256 crop of the
  // kingdom at 2048x1024 = 4x): world to town is 1:32 per px.
  const kRect = { x: 1600, y: 600, width: 512, height: 256 };
  const tRect = { x: 1800, y: 800, width: 512, height: 256 };
  const world = await scratch.create('map-projects', { world_id: worldId, campaign_id: null, mode: 'atlas', name: 'Aerth', width: W, height: H, document: atlasDocument(W, H) });
  const kingdom = await scratch.create('map-projects', {
    world_id: worldId,
    campaign_id: null,
    mode: 'atlas',
    name: 'Varn',
    width: W,
    height: H,
    parent_project_id: world.id,
    document: atlasDocument(W, H, { parent: { projectId: world.id, rect: kRect }, pins: [{ id: 'pin_varn', layer: 'pins_cities', x: 2048, y: 1024 }] }),
  });
  const town = await scratch.create('map-projects', {
    world_id: worldId,
    campaign_id: null,
    mode: 'atlas',
    name: 'Lowmarch',
    width: 2048,
    height: 1024,
    parent_project_id: kingdom.id,
    document: labelsLayer(atlasDocument(2048, 1024, { parent: { projectId: kingdom.id, rect: tRect } }), [
      { id: 'lbl_saltmere', layer: 'town_names', text: 'Saltmere', x: 1200, y: 400, font: 'IM Fell DW Pica', size: 40, colour: '#222222' },
    ]),
  });
  await publishGeneratedRender(scratch.api, world.id, W, H, { seed: 21 });
  await publishGeneratedRender(scratch.api, kingdom.id, W, H, { seed: 22 });
  await publishGeneratedRender(scratch.api, town.id, 2048, 1024, { seed: 23 });

  await page.goto(scratch.worldUrl('/atlas'));
  await expect(page.getByTestId('atlas-hero-name')).toHaveText('Aerth');
  await viewerReady(page);
  await expect.poll(async () => (await seam(page)).nodes, { timeout: 15_000 }).toContain(kingdom.id);
  expect((await seam(page)).rootId).toBe(world.id);

  // ---- wheel into the kingdom: it crossfades in and the camera re-roots there
  const box = (await page.getByTestId('atlas-viewer-canvas').boundingBox())!;
  const kc = await page.evaluate(([cx, cy]) => {
    const s = (window as unknown as { __wwAtlas: Handle }).__wwAtlas.seamless().camera;
    return { x: cx * s.scale * s.aspect + s.x, y: cy * s.scale + s.y };
  }, [kRect.x + kRect.width / 2, kRect.y + kRect.height / 2]);
  await page.mouse.move(box.x + kc.x, box.y + kc.y);
  let sawFade = false;
  await expect(async () => {
    await page.mouse.wheel(0, -90);
    await page.waitForTimeout(80);
    const s = await seam(page);
    if (process.env.SEAM_DEBUG) console.log(JSON.stringify({ r: s.rootId === kingdom.id, l: s.ladder.map((x) => x.state), sc: s.camera.scale, layers: await page.evaluate(() => (window as unknown as { __wwAtlas: Handle }).__wwAtlas.scene.shownLayers()) }));
    if (s.ladder.some((r) => r.id === kingdom.id && r.state === 'fading')) sawFade = true;
    expect(s.rootId).toBe(kingdom.id);
  }).toPass({ timeout: 40_000, intervals: [100] });
  expect(sawFade, 'the kingdom faded in before it took over').toBe(true);
  await expect(page.getByTestId('atlas-ladder')).toBeVisible();
  await expect(page.getByTestId(`atlas-ladder-rung-${kingdom.id}`)).toHaveAttribute('data-state', 'current');
  await expect(page.getByTestId(`atlas-ladder-rung-${world.id}`)).toHaveAttribute('data-state', 'above');
  // The kingdom's own pin draws once it is the root.
  await page.waitForFunction(() => !!(window as unknown as { __wwAtlas: Handle }).__wwAtlas.scene.pinScreenPoint('pin_varn'), null, { timeout: 15_000 });
  // Re-rooted: the camera numbers stay small.
  expect((await seam(page)).camera.scale).toBeLessThan(8);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/seamless-kingdom.png` });

  // ---- search a label two levels down and fly there
  await page.getByTestId('atlas-search').fill('saltm');
  const hit = page.getByTestId('atlas-search-hit').filter({ hasText: 'Saltmere' }).first();
  await expect(hit).toBeVisible({ timeout: 10_000 });
  await expect(hit).toContainText('Aerth › Varn › Lowmarch');
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/seamless-search.png` });
  await hit.click();
  await expect.poll(async () => (await seam(page)).rootId, { timeout: 20_000 }).toBe(town.id);
  await expect(page.getByTestId(`atlas-ladder-rung-${town.id}`)).toHaveAttribute('data-state', 'current');
  await viewerReady(page);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/seamless-town.png` });

  // ---- a ladder rung flies back out to the world
  await page.getByTestId(`atlas-ladder-rung-${world.id}`).click();
  await expect.poll(async () => (await seam(page)).rootId, { timeout: 20_000 }).toBe(world.id);
  await viewerReady(page);

  // ---- Present: the living atlas is off by default and turns on from the zoom column
  await page.getByTestId('atlas-present').click();
  await expect(page.getByTestId('atlas-hero')).toHaveAttribute('data-presenting', 'true');
  const living = page.getByTestId('atlas-living-toggle');
  await expect(living).toHaveAttribute('aria-pressed', 'false');
  await page.waitForTimeout(3500);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/seamless-present.png` });
  await living.click();
  await expect(living).toHaveAttribute('aria-pressed', 'true');
  await page.waitForTimeout(1200);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/seamless-living.png` });
  await living.click();
  await expect(living).toHaveAttribute('aria-pressed', 'false');
  await page.evaluate(() => document.exitFullscreen());
  await expect(page.getByTestId('atlas-hero')).not.toHaveAttribute('data-presenting', 'true');
});
