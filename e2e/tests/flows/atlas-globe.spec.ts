import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateRawSync } from 'node:zlib';
import type { Page } from '@playwright/test';
import { API_URL, APP_BUILD_DIR, OWN_SERVERS } from '../../env';
import { test, expect } from './scratch';
import { PIN_GROUPS, atlasDocument, publishGeneratedRender } from '../atlasFixture';

/** Plan/10 GLB8: the Atlas page's globe, on a scratch world.
 *
 * A 2:1 globe map (projection 'equirect') with the right half under the Unexplored blackout (a
 * real mask tile on disk), a pin on each side and a detail map on each side, published as a GM
 * render and a player render (parchment over the right half). Then:
 *   1. The Flat | Globe switch shows on a globe map; Globe writes `?view=globe`, the globe draws
 *      the full texture, both pins show for the GM, the far side hides a pin.
 *   2. Opening the URL with `?view=globe` lands on the globe; drag rotates (with inertia), Home
 *      resets.
 *   3. Preview as players on the globe: the pin under the blackout is gone, and so is the detail
 *      map entirely under it (server-side, `/children?player=true`).
 *   4. Flat again: the URL loses `view`, the flat scene is back.
 *   5. The built AtlasViewer chunk stays editor-free.
 *
 * ATLAS_GLOBE_SHOTS=<dir> keeps screenshots (GM, players). */

const W = 4096;
const H = 2048;
const SHOTS = process.env.ATLAS_GLOBE_SHOTS;

type GlobeHandle = {
  scene: {
    mode: 'flat' | 'globe';
    settled(ms?: number): Promise<boolean>;
    pinScreenPoint(id: string): { x: number; y: number } | null;
    globe: { stats: { quality: string; textureWidth: number; textureHeight: number; pinsShown: number; outlinesShown: number }; camera: { lon: number; lat: number; zoom: number; moving: boolean } };
  };
  view(): { pins: Array<{ id: string }>; projection: string } | null;
};
const atlas = (page: Page) => page.evaluate(() => (window as unknown as { __wwAtlas: GlobeHandle }).__wwAtlas.scene.globe.stats);
const camera = (page: Page) => page.evaluate(() => {
  const c = (window as unknown as { __wwAtlas: GlobeHandle }).__wwAtlas.scene.globe.camera;
  return { lon: c.lon, lat: c.lat, zoom: c.zoom };
});

async function globeReady(page: Page) {
  await expect(page.getByTestId('atlas-viewer-canvas')).toBeVisible();
  await page.waitForFunction(() => (window as unknown as { __wwAtlas?: GlobeHandle }).__wwAtlas?.scene.mode === 'globe', null, { timeout: 20_000 });
  await page.waitForFunction(() => (window as unknown as { __wwAtlas: GlobeHandle }).__wwAtlas.scene.globe.stats.quality === 'full', null, { timeout: 30_000 });
  await page.waitForFunction(async () => (await (window as unknown as { __wwAtlas: GlobeHandle }).__wwAtlas.scene.settled(200)) === true, null, { timeout: 20_000 });
}

/** Raw-deflated 512x512 R8 mask tile, keyed like the editor's (sha256 of the stored bytes). */
function maskTile(fill: number): { body: Buffer; hash: string } {
  const body = deflateRawSync(Buffer.alloc(512 * 512, fill));
  return { body, hash: createHash('sha256').update(body).digest('hex') };
}

const UNEXPLORED_LAYER = { id: 'unexplored', kind: 'unexplored', name: 'Unexplored', visible: true, locked: false, opacity: 1, blend: 'normal', gmOnly: false, params: { style: 'parchment' } };

test('atlas globe: switch, ?view=globe, rotate, player preview hides what is under the blackout', async ({ page, scratch }) => {
  test.setTimeout(180_000);
  const worldId = scratch.world.id;
  const article = await scratch.create('articles', { world_id: worldId, category: 'settlement', name: 'Brightwater', body: '<p>A river port.</p>', visibility: 'player' });

  // Pins: one explored (lon ~ -30), one under the blackout (image x >= 2048, lon ~ +57), and one on
  // the far side of the home view (lon ~ -160).
  const pins = [
    { id: 'pin_seen', layer: PIN_GROUPS.cities.id, x: 1700, y: 900, link: { type: 'article', id: article.id } },
    { id: 'pin_hidden', layer: PIN_GROUPS.cities.id, x: 2700, y: 900 },
    { id: 'pin_far', layer: PIN_GROUPS.dungeons.id, x: 230, y: 1000 },
  ];
  const doc = atlasDocument(W, H, { pins, pinLayers: [...Object.values(PIN_GROUPS), UNEXPLORED_LAYER] }) as Record<string, any>;
  doc.canvas.projection = 'equirect';
  const map = await scratch.create('map-projects', { world_id: worldId, campaign_id: null, mode: 'atlas', name: 'Globe of Aster', width: W, height: H, document: doc });

  // The blackout: mask tile 1 (image x 2048..4095 at the 1:4 mask scale) fully hidden.
  const tile = maskTile(255);
  const put = await fetch(`${API_URL}/map-projects/${map.id}/tiles/${tile.hash}`, { method: 'PUT', headers: { 'content-type': 'application/octet-stream' }, body: tile.body });
  expect(put.ok, await put.text()).toBe(true);
  const fresh = await scratch.api<{ revision: number }>('GET', `/map-projects/${map.id}`);
  const patched = await fetch(`${API_URL}/map-projects/${map.id}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', 'If-Match': String(fresh.revision) },
    body: JSON.stringify({ document: { ...doc, raster: { ...doc.raster, tiles: [{ layer: 'unexplored', key: 1, hash: tile.hash }] } } }),
  });
  expect(patched.ok, await patched.text()).toBe(true);

  // Detail maps: one in the explored half, one entirely under the blackout.
  const childDoc = (rect: { x: number; y: number; width: number; height: number }) => atlasDocument(2048, 1024, { parent: { projectId: map.id, rect } });
  const known = await scratch.create('map-projects', { world_id: worldId, campaign_id: null, mode: 'atlas', name: 'Reedholm Vale', width: 2048, height: 1024, parent_project_id: map.id, document: childDoc({ x: 1300, y: 1100, width: 420, height: 260 }) });
  const secret = await scratch.create('map-projects', { world_id: worldId, campaign_id: null, mode: 'atlas', name: 'The Sunken Crown', width: 2048, height: 1024, parent_project_id: map.id, document: childDoc({ x: 2500, y: 600, width: 400, height: 260 }) });

  // Two renders (a blackout forces the split): the GM's, and the players' with parchment on the right.
  await publishGeneratedRender(scratch.api, map.id, W, H, { variant: 'gm', seed: 11 });
  await publishGeneratedRender(scratch.api, map.id, W, H, { variant: 'player', seed: 11, blackoutFromX: W / 2 });

  // Server rule (GLB8): the player read of /children drops the detail map under the blackout.
  const gmKids = await scratch.api<Array<{ id: string }>>('GET', `/atlas/projects/${map.id}/children`);
  expect(gmKids.map((k) => k.id).sort()).toEqual([known.id, secret.id].sort());
  const plKids = await scratch.api<Array<{ id: string }>>('GET', `/atlas/projects/${map.id}/children?player=true`);
  expect(plKids.map((k) => k.id)).toEqual([known.id]);

  // ---- 1. the switch, as the GM
  await page.goto(scratch.worldUrl(`/atlas/${map.slug ?? map.id}`));
  await expect(page.getByTestId('atlas-view-switch')).toBeVisible({ timeout: 20_000 });
  await page.waitForFunction(async () => (await (window as unknown as { __wwAtlas?: GlobeHandle }).__wwAtlas?.scene.settled(200)) === true, null, { timeout: 20_000 });
  expect(await page.evaluate(() => (window as unknown as { __wwAtlas: GlobeHandle }).__wwAtlas.scene.mode)).toBe('flat');
  await page.getByTestId('atlas-view-globe').click();
  await expect(page).toHaveURL(/[?&]view=globe/);
  await globeReady(page);
  const stats = await atlas(page);
  expect(stats.textureWidth).toBeGreaterThanOrEqual(4096);
  expect(stats.textureHeight * 2).toBe(stats.textureWidth);
  await expect(page.getByTestId('atlas-globe-home')).toBeVisible();
  await expect(page.getByTestId('atlas-globe-hint')).toBeVisible();
  // The GM sees both near-side pins; the one on the far side is hidden.
  const pt = (id: string) => page.evaluate((pid) => (window as unknown as { __wwAtlas: GlobeHandle }).__wwAtlas.scene.pinScreenPoint(pid), id);
  await expect.poll(() => pt('pin_seen')).not.toBeNull();
  expect(await pt('pin_hidden')).not.toBeNull();
  expect(await pt('pin_far')).toBeNull();
  await expect.poll(async () => (await atlas(page)).outlinesShown).toBe(2);
  // Hovering a pin on the globe shows its card (hit test through the projection).
  const box = (await page.getByTestId('atlas-viewer-canvas').boundingBox())!;
  await expect(async () => {
    const p = (await pt('pin_seen'))!;
    await page.mouse.move(box.x + p.x - 3, box.y + p.y - 14);
    await page.mouse.move(box.x + p.x, box.y + p.y - 14);
    await expect(page.getByTestId('pin-preview-title')).toHaveText('Brightwater', { timeout: 3000 });
  }).toPass({ timeout: 20_000 });
  await page.mouse.move(box.x + 8, box.y + box.height - 8);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/atlas-globe-gm.png` });

  // ---- 2. bookmarkable: ?view=globe opens on the globe; drag rotates, Home resets
  await page.goto(scratch.worldUrl(`/atlas/${map.slug ?? map.id}?view=globe`));
  await globeReady(page);
  await expect(page.getByTestId('atlas-view-globe')).toHaveAttribute('aria-pressed', 'true');
  const c0 = await camera(page);
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  for (let i = 1; i <= 16; i++) await page.mouse.move(cx + i * 14, cy + i * 2);
  await page.mouse.up();
  await page.waitForTimeout(700); // inertia settles
  const c1 = await camera(page);
  // Dragging right turns the globe east-to-west: the centre's longitude goes down.
  expect(((c0.lon - c1.lon + 540) % 360) - 180).toBeGreaterThan(10);
  // Now the far pin may be in view; Home brings the camera back.
  await page.getByTestId('atlas-globe-home').click();
  await expect.poll(async () => Math.abs((await camera(page)).lon - c0.lon), { timeout: 5000 }).toBeLessThan(0.05);
  // The wheel zooms in about the pointer.
  await page.mouse.move(cx, cy);
  await page.mouse.wheel(0, -400);
  await expect.poll(async () => (await camera(page)).zoom).toBeGreaterThan(1.5);
  if (SHOTS) {
    await page.mouse.move(box.x + 8, box.y + box.height - 8);
    await page.waitForFunction(async () => (await (window as unknown as { __wwAtlas: GlobeHandle }).__wwAtlas.scene.settled(200)) === true, null, { timeout: 20_000 });
    await page.screenshot({ path: `${SHOTS}/atlas-globe-zoomed.png` });
  }
  await page.getByTestId('atlas-globe-home').click();
  await expect.poll(async () => (await camera(page)).zoom, { timeout: 5000 }).toBeLessThan(1.01);

  // ---- 3. preview as players, still on the globe
  await page.getByTestId('atlas-player-toggle').click();
  await expect(page.getByTestId('atlas-player-banner')).toBeVisible();
  await expect(page).toHaveURL(/[?&]view=globe/);
  await globeReady(page);
  const viewPins = await page.evaluate(() => (window as unknown as { __wwAtlas: GlobeHandle }).__wwAtlas.view()!.pins.map((p) => p.id));
  expect(viewPins).not.toContain('pin_hidden');
  await expect.poll(() => pt('pin_seen')).not.toBeNull();
  expect(await pt('pin_hidden')).toBeNull();
  await expect.poll(async () => (await atlas(page)).outlinesShown).toBe(1);
  await page.mouse.move(box.x + 8, box.y + box.height - 8);
  await page.waitForFunction(async () => (await (window as unknown as { __wwAtlas: GlobeHandle }).__wwAtlas.scene.settled(200)) === true, null, { timeout: 20_000 });
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/atlas-globe-player.png` });
  await page.getByTestId('atlas-player-toggle').click();

  // ---- 4. back to flat
  await page.getByTestId('atlas-view-flat').click();
  await expect(page).not.toHaveURL(/view=globe/);
  await page.waitForFunction(() => (window as unknown as { __wwAtlas: GlobeHandle }).__wwAtlas.scene.mode === 'flat', null, { timeout: 10_000 });
  await expect(page.getByTestId('atlas-fit')).toBeVisible();
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/atlas-globe-back-to-flat.png` });
});

test('atlas globe: the built viewer chunk stays editor-free', async () => {
  test.skip(!OWN_SERVERS, 'checks the suite’s own production build');
  const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..', APP_BUILD_DIR, 'assets');
  const viewer = readdirSync(dir).find((f) => /^AtlasViewer-.*\.js$/.test(f));
  expect(viewer, 'AtlasViewer chunk in the build').toBeTruthy();
  const text = readFileSync(path.join(dir, viewer!), 'utf8');
  const size = statSync(path.join(dir, viewer!)).size;
  console.log(`AtlasViewer chunk: ${viewer} ${(size / 1024).toFixed(1)} kB`);
  // The globe is in it (shared shader + maths), the editor is not.
  expect(text).toContain('ww-atlas-globe');
  // The chunk and the chunks it imports (except the app entry, which every page loads).
  const imported = [...text.matchAll(/from"\.\/([^"]+\.js)"/g)].map((m) => m[1]).filter((f) => !/^index-/.test(f));
  const all = [text, ...imported.map((f) => readFileSync(path.join(dir, f), 'utf8'))].join('\n');
  for (const marker of ['writeRaster', 'GlobeDirtyTiles', 'beginObjectStroke', 'EditorScene', 'ww-globe-map', 'editRasterAsync']) expect(all, `editor marker "${marker}"`).not.toContain(marker);
  // ~49 kB before GLB8 + the globe (shader, maths, AtlasGlobe): keep it light.
  expect(size).toBeLessThan(110 * 1024);
});
