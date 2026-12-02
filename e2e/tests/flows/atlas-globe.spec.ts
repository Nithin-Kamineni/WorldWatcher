import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateRawSync } from 'node:zlib';
import type { Page } from '@playwright/test';
import { API_URL, APP_BUILD_DIR, OWN_SERVERS } from '../../env';
import { test, expect, type Scratch } from './scratch';
import { PIN_GROUPS, REGION_LAYER, atlasDocument, publishGeneratedRender } from '../atlasFixture';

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
 * Plan/10 GLB-S3 adds: the "Unexplored 50%" legend + the player preview's hidden-count banner (both
 * server-counted), search fly-to, territory hover, Graticule / Lighting, cameras kept across the
 * preview toggle, a lost context on the globe, and New Map's "Generate land now".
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
    view: { scale: number; x: number; y: number };
    globe: {
      stats: { quality: string; textureWidth: number; textureHeight: number; pinsShown: number; outlinesShown: number };
      camera: { lon: number; lat: number; zoom: number; moving: boolean };
      lighting: boolean;
      graticule: boolean;
      project(x: number, y: number): { x: number; y: number; depth: number };
    };
  };
  view(): { pins: Array<{ id: string }>; projection: string } | null;
  viewSide(): 'gm' | 'player' | null;
  hoverAt(x: number, y: number): { kind: string; id: string } | null;
  host: { forceContextLoss(): void };
};
const atlas = (page: Page) => page.evaluate(() => (window as unknown as { __wwAtlas: GlobeHandle }).__wwAtlas.scene.globe.stats);
const camera = (page: Page) => page.evaluate(() => {
  const c = (window as unknown as { __wwAtlas: GlobeHandle }).__wwAtlas.scene.globe.camera;
  return { lon: c.lon, lat: c.lat, zoom: c.zoom };
});

const waitSide = (page: Page, side: 'gm' | 'player') =>
  page.waitForFunction((want) => (window as unknown as { __wwAtlas?: GlobeHandle }).__wwAtlas?.viewSide() === want, side, { timeout: 20_000 });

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

/** The globe map every test here uses: 4096x2048 equirect, the right half (image x >= 2048) under a
 * real Unexplored mask tile, three pins (explored, under the blackout, far side), two detail maps
 * (explored / entirely under the blackout), GM + player renders. `extra` adds territories or a far
 * pin link. */
async function makeGlobeMap(scratch: Scratch, extra: { regions?: unknown[]; farLink?: { type: string; id: string } } = {}) {
  const worldId = scratch.world.id;
  const article = await scratch.create('articles', { world_id: worldId, category: 'settlement', name: 'Brightwater', body: '<p>A river port.</p>', visibility: 'player' });

  // Pins: one explored (lon ~ -30), one under the blackout (image x >= 2048, lon ~ +57), and one on
  // the far side of the home view (lon ~ -160).
  const pins = [
    { id: 'pin_seen', layer: PIN_GROUPS.cities.id, x: 1700, y: 900, link: { type: 'article', id: article.id } },
    { id: 'pin_hidden', layer: PIN_GROUPS.cities.id, x: 2700, y: 900 },
    { id: 'pin_far', layer: PIN_GROUPS.dungeons.id, x: 230, y: 1000, ...(extra.farLink ? { link: extra.farLink } : {}) },
  ];
  const doc = atlasDocument(W, H, { pins, regions: extra.regions, pinLayers: [...Object.values(PIN_GROUPS), UNEXPLORED_LAYER] }) as Record<string, any>;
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
  return { map, article, known, secret };
}

test('atlas globe: switch, ?view=globe, rotate, player preview hides what is under the blackout', async ({ page, scratch }) => {
  test.setTimeout(180_000);
  const { map, known, secret } = await makeGlobeMap(scratch);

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

  // ---- Plan 12 S9: zooming the globe in as far as it goes settles into the flat map (a
  // crossfade, no page change), and zooming the flat map back out returns to the globe.
  await page.mouse.move(cx, cy);
  await expect(async () => {
    await page.mouse.wheel(0, -500);
    await page.waitForTimeout(60);
    expect(await page.evaluate(() => (window as unknown as { __wwAtlas: GlobeHandle }).__wwAtlas.scene.mode)).toBe('flat');
  }).toPass({ timeout: 20_000, intervals: [50] });
  await expect(page.getByTestId('atlas-view-flat')).toHaveAttribute('aria-pressed', 'true');
  await expect(async () => {
    await page.mouse.wheel(0, 500);
    await page.waitForTimeout(60);
    expect(await page.evaluate(() => (window as unknown as { __wwAtlas: GlobeHandle }).__wwAtlas.scene.mode)).toBe('globe');
  }).toPass({ timeout: 20_000, intervals: [50] });
  await page.getByTestId('atlas-globe-home').click();
  await expect.poll(async () => (await camera(page)).zoom, { timeout: 5000 }).toBeLessThan(1.01);

  // ---- 3. preview as players, still on the globe
  await page.getByTestId('atlas-player-toggle').click();
  await expect(page.getByTestId('atlas-player-banner')).toBeVisible();
  await expect(page).toHaveURL(/[?&]view=globe/);
  // GLB-S3: the toggle refetches in place - wait for the player read to land.
  await waitSide(page, 'player');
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

/** Share of pixels that differ by more than `tol` in any channel (decoded in the page). */
async function diffShare(page: Page, a: Buffer, b: Buffer, tol = 40): Promise<number> {
  return page.evaluate(
    async ([x, y, t]) => {
      const decode = async (b64: string) => {
        const bmp = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
        const c = new OffscreenCanvas(bmp.width, bmp.height);
        const g = c.getContext('2d')!;
        g.drawImage(bmp, 0, 0);
        return g.getImageData(0, 0, bmp.width, bmp.height).data;
      };
      const [p, q] = await Promise.all([decode(x as string), decode(y as string)]);
      if (p.length !== q.length) return 1;
      let n = 0;
      for (let i = 0; i < p.length; i += 4) if (Math.max(Math.abs(p[i] - q[i]), Math.abs(p[i + 1] - q[i + 1]), Math.abs(p[i + 2] - q[i + 2])) > (t as number)) n++;
      return n / (p.length / 4);
    },
    [a.toString('base64'), b.toString('base64'), tol] as const,
  );
}

type Win = { __wwAtlas: GlobeHandle; __mark?: unknown };
const settled = (page: Page) => page.waitForFunction(async () => (await (window as unknown as Win).__wwAtlas.scene.settled(200)) === true, null, { timeout: 20_000 });
const canvasShot = (page: Page) => page.getByTestId('atlas-viewer-canvas').screenshot();
const hoverAt = (page: Page, x: number, y: number) => page.evaluate(([sx, sy]) => (window as unknown as Win).__wwAtlas.hoverAt(sx, sy), [x, y] as const);
const project = (page: Page, x: number, y: number) => page.evaluate(([wx, wy]) => (window as unknown as Win).__wwAtlas.scene.globe.project(wx, wy), [x, y] as const);
const flatView = (page: Page) => page.evaluate(() => ({ ...(window as unknown as Win).__wwAtlas.scene.view }));

/** Plan/10 GLB-S3: the leftovers of the Atlas globe, on one map -
 *   1. the legend's "Unexplored 50%" row and the GM's "hides N ... from players" line, both from
 *      the server (the view's `unexplored`, the GM summary);
 *   2. search -> fly-to on the globe (a far-side pin comes round and opens its card);
 *   3. territory hover on the globe (hit test through the inverse projection);
 *   4. the Graticule 15° and Lighting toggles change the picture;
 *   5. the player preview keeps the globe camera AND the flat camera (no remount) and shows the
 *      "N pins ... are under unexplored land and hidden" banner;
 *   6. a lost WebGL context rebuilds the globe: same picture, same camera, pins still hit. */
test('atlas globe: unexplored legend + banner, search fly-to, territory hover, options, camera across preview, context loss', async ({ page, scratch }) => {
  test.setTimeout(240_000);
  const barrow = await scratch.create('articles', { world_id: scratch.world.id, category: 'location', name: 'Hollow Barrow', body: '<p>Old graves.</p>', visibility: 'player' });
  const regions = [
    // Explored, on the near side of the home view (lon ~ -49, lat ~ +33).
    { id: 'r_march', layer: REGION_LAYER.id, points: [1380, 500, 1580, 520, 1600, 780, 1400, 800], name: 'Reedholm March', colour: '#2e6ab0', borderWidth: 4, borderStyle: 'solid', innerOpacity: 0.2 },
    // Entirely under the blackout: players lose it (rule 8).
    { id: 'r_waste', layer: REGION_LAYER.id, points: [2600, 1200, 3000, 1200, 3000, 1500, 2600, 1500], name: 'Ashen Waste', colour: '#b03a2e', borderWidth: 4, borderStyle: 'solid', innerOpacity: 0.2 },
  ];
  const { map } = await makeGlobeMap(scratch, { regions, farLink: { type: 'article', id: barrow.id } });

  // The server's numbers first (the UI only shows them): half the globe's surface (whole columns),
  // and what rule 8 takes from players. A player read never carries the counts.
  const summary = await scratch.api<{ unexplored: { fraction: number; style: string }; hidden: Record<string, number> }>('GET', `/atlas/projects/${map.id}/unexplored/summary`);
  expect(summary.unexplored).toEqual({ fraction: 0.5, style: 'parchment' });
  expect(summary.hidden).toEqual({ pins: 1, labels: 0, territories: 1, detail_maps: 1 });
  const playerView = await scratch.api<Record<string, unknown>>('GET', `/atlas/projects/${map.id}/view?player=true`);
  expect(JSON.stringify(playerView)).not.toContain('detail_maps');

  await page.goto(scratch.worldUrl(`/atlas/${map.slug ?? map.id}?view=globe`));
  await globeReady(page);
  await waitSide(page, 'gm');
  const box = (await page.getByTestId('atlas-viewer-canvas').boundingBox())!;
  const pt = (id: string) => page.evaluate((pid) => (window as unknown as Win).__wwAtlas.scene.pinScreenPoint(pid), id);
  // Off the sphere, clear of every overlay (legend top-left, toolbar top-right, zoom bottom-right).
  const corner = () => page.mouse.move(box.x + box.width - 6, box.y + box.height / 2);
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;

  // ---- 1. legend: Unexplored 50%, and what it hides from players
  await expect(page.getByTestId('atlas-unexplored-percent')).toHaveText('50%');
  await expect(page.getByTestId('atlas-unexplored-hint')).toHaveText('Hides 1 pin, 1 territory and 1 detail map from players.');
  await expect(page.getByTestId('atlas-hidden-banner')).toHaveCount(0); // the banner is the player preview's

  // ---- 2. search fly-to: the far-side pin comes round to the front and opens its card
  expect(await pt('pin_far')).toBeNull();
  await page.getByTestId('atlas-search').fill('Hollow');
  await page.getByTestId('atlas-search-hit').first().click();
  // pin_far (230, 1000) = lon -159.8, lat +2.1; the camera eases there, zoomed in to >= 2.5.
  await expect
    .poll(async () => {
      const c = await camera(page);
      return Math.abs(((c.lon + 159.8 + 540) % 360) - 180);
    }, { timeout: 5000 })
    .toBeLessThan(0.5);
  const flown = await camera(page);
  expect(Math.abs(flown.lat - 2.1)).toBeLessThan(0.5);
  expect(flown.zoom).toBeGreaterThan(2.45); // the ease approaches 2.5 asymptotically (2.4999 seen)
  const far = await pt('pin_far');
  expect(far).not.toBeNull();
  expect(Math.abs(far!.x - box.width / 2)).toBeLessThan(box.width * 0.1);
  await expect(page.getByTestId('pin-preview-title')).toHaveText('Hollow Barrow', { timeout: 5000 });

  // ---- 3. territory hover on the globe
  await page.getByTestId('atlas-globe-home').click();
  await expect.poll(async () => (await camera(page)).zoom, { timeout: 5000 }).toBeLessThan(1.01);
  await settled(page);
  const march = await project(page, 1490, 650);
  expect(march.depth).toBeGreaterThan(0.2);
  expect(await hoverAt(page, march.x, march.y)).toEqual({ kind: 'territory', id: 'r_march' });
  await expect(async () => {
    await page.mouse.move(box.x + march.x - 4, box.y + march.y);
    await page.mouse.move(box.x + march.x, box.y + march.y);
    await expect(page.getByTestId('territory-card-title')).toHaveText('Reedholm March', { timeout: 2000 });
  }).toPass({ timeout: 15_000 });
  // The territory entirely under the blackout is still the GM's to hover.
  const waste = await project(page, 2800, 1350);
  expect(await hoverAt(page, waste.x, waste.y)).toEqual({ kind: 'territory', id: 'r_waste' });
  await corner();
  await expect(page.getByTestId('territory-card-title')).toHaveCount(0);

  // ---- 4. Graticule 15° and Lighting
  await settled(page);
  const plain = await canvasShot(page);
  await page.getByTestId('atlas-globe-graticule').click();
  await expect(page.getByTestId('atlas-globe-graticule')).toHaveAttribute('aria-pressed', 'true');
  expect(await page.evaluate(() => (window as unknown as Win).__wwAtlas.scene.globe.graticule)).toBe(true);
  await corner();
  await settled(page);
  expect(await diffShare(page, plain, await canvasShot(page), 12), 'the graticule draws lines').toBeGreaterThan(0.002);
  await page.getByTestId('atlas-globe-graticule').click();
  await page.getByTestId('atlas-globe-lighting').click();
  await expect(page.getByTestId('atlas-globe-lighting')).toHaveAttribute('aria-pressed', 'true');
  expect(await page.evaluate(() => (window as unknown as Win).__wwAtlas.scene.globe.lighting)).toBe(true);
  await corner();
  await settled(page);
  expect(await diffShare(page, plain, await canvasShot(page), 12), 'lighting shades the globe').toBeGreaterThan(0.01);
  await page.getByTestId('atlas-globe-lighting').click();
  await expect(page.getByTestId('atlas-globe-lighting')).toHaveAttribute('aria-pressed', 'false');

  // ---- 5. the player preview keeps the cameras (and the viewer: no remount)
  await page.mouse.move(cx, cy);
  await page.mouse.wheel(0, -300);
  await page.mouse.down();
  for (let i = 1; i <= 10; i++) await page.mouse.move(cx - i * 12, cy + i * 3);
  await page.mouse.up();
  await expect.poll(() => page.evaluate(() => (window as unknown as Win).__wwAtlas.scene.globe.camera.moving), { timeout: 5000 }).toBe(false);
  const before = await camera(page);
  expect(before.zoom).toBeGreaterThan(1.2);
  await page.evaluate(() => {
    const w = window as unknown as Win;
    w.__mark = w.__wwAtlas.scene;
  });
  await page.getByTestId('atlas-player-toggle').click();
  await waitSide(page, 'player');
  await expect(page.getByTestId('atlas-hidden-banner')).toHaveText('1 pin, 1 territory and 1 detail map are under unexplored land and hidden');
  await expect(page.getByTestId('atlas-unexplored-percent')).toHaveText('50%');
  await expect(page.getByTestId('atlas-unexplored-hint')).toContainText('Players see parchment here');
  await globeReady(page);
  expect(await page.evaluate(() => (window as unknown as Win).__mark === (window as unknown as Win).__wwAtlas.scene), 'same viewer, not a remount').toBe(true);
  const after = await camera(page);
  expect(Math.abs(after.lon - before.lon)).toBeLessThan(1e-6);
  expect(Math.abs(after.lat - before.lat)).toBeLessThan(1e-6);
  expect(Math.abs(after.zoom - before.zoom)).toBeLessThan(1e-6);
  expect(await page.evaluate(() => (window as unknown as Win).__wwAtlas.view()!.pins.map((p) => p.id))).not.toContain('pin_hidden');
  if (SHOTS) {
    await corner();
    await settled(page);
    await page.screenshot({ path: `${SHOTS}/atlas-globe-player-banner.png` });
  }

  // ... and the flat camera too: pan + zoom flat, toggle back to the GM view.
  await page.getByTestId('atlas-view-flat').click();
  await page.waitForFunction(() => (window as unknown as Win).__wwAtlas.scene.mode === 'flat', null, { timeout: 10_000 });
  await page.mouse.move(cx, cy);
  await page.mouse.wheel(0, -250);
  await page.mouse.down();
  for (let i = 1; i <= 8; i++) await page.mouse.move(cx + i * 10, cy + i * 6);
  await page.mouse.up();
  const flatBefore = await flatView(page);
  await page.getByTestId('atlas-player-toggle').click();
  await waitSide(page, 'gm');
  await expect(page.getByTestId('atlas-hidden-banner')).toHaveCount(0);
  await settled(page);
  const flatAfter = await flatView(page);
  expect(flatAfter.scale).toBeCloseTo(flatBefore.scale, 6);
  expect(flatAfter.x).toBeCloseTo(flatBefore.x, 3);
  expect(flatAfter.y).toBeCloseTo(flatBefore.y, 3);

  // ---- 6. a lost WebGL context rebuilds the globe from its CPU copy
  await page.getByTestId('atlas-view-globe').click();
  await globeReady(page);
  await page.getByTestId('atlas-globe-home').click();
  await expect.poll(async () => (await camera(page)).zoom, { timeout: 5000 }).toBeLessThan(1.01);
  await corner();
  await settled(page);
  const camBefore = await camera(page);
  const shotBefore = await canvasShot(page);
  await page.evaluate(() => document.querySelector('[data-testid="atlas-viewer-canvas"]')!.setAttribute('data-old', '1'));
  await page.evaluate(() => (window as unknown as Win).__wwAtlas.host.forceContextLoss());
  // A fresh Application = a fresh canvas.
  await page.waitForFunction(() => {
    const c = document.querySelector('[data-testid="atlas-viewer-canvas"]');
    return !!c && !c.hasAttribute('data-old');
  }, null, { timeout: 20_000 });
  await globeReady(page);
  await page.waitForTimeout(500);
  await settled(page);
  expect(await camera(page)).toEqual(camBefore);
  // The rebuilt texture streams in again from the pyramid; under load that can outlast settled(),
  // so wait for the picture to converge rather than sampling it once.
  await expect
    .poll(async () => diffShare(page, shotBefore, await canvasShot(page)), { message: 'the rebuilt globe matches the one before the loss', timeout: 20_000 })
    .toBeLessThan(0.03);
  const seen = await pt('pin_seen');
  expect(seen).not.toBeNull();
  expect(await hoverAt(page, seen!.x, seen!.y - 14)).toEqual({ kind: 'pin', id: 'pin_seen' });
});

/** Plan/10 GLB-S3, Plan 12 S1: New map > World (always a globe) creates the map AND its land - the
 * landmass wizard's own `landmass.generate`, run on the sphere once the editor opens, one undo
 * step, saved. */
test('new map: a World opens with land generated on the sphere', async ({ page, scratch }) => {
  test.setTimeout(120_000);
  await page.goto(scratch.worldUrl('/atlas'));
  await page.getByTestId('atlas-new-map').click();
  await expect(page.getByTestId('new-map-dialog')).toBeVisible();
  // The atlas New map opens on World, Earth-like (continents), previewed on a globe.
  await expect(page.getByTestId('new-map-kind-world')).toHaveAttribute('aria-current', 'true');
  await expect(page.getByTestId('new-map-preset-earth-like')).toHaveAttribute('aria-checked', 'true');
  // Since Plan 12 S2 a World runs the world engine (continents / spread / islands), not a landmass pattern.
  await expect(page.getByTestId('new-map-preview')).toHaveAttribute('data-shape', 'globe');
  await page.getByTestId('new-map-group-size').click();
  await page.getByTestId('new-map-px-4096').click();
  await page.getByTestId('new-map-name').fill('Generated Globe');
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/new-map-generate-land.png` });
  await page.getByTestId('new-map-create').click();
  await expect(page).toHaveURL(/\/editor\//);
  // The engine's toast can come and go while the stages run (Plan 12 S2-S4), so wait for the
  // generated (unsaved) map and save it, rather than for the toast's wording.
  await expect(page.getByTestId('save-status')).toHaveAttribute('data-status', /dirty|unsaved/, { timeout: 90_000 });
  await page.keyboard.press('Control+s');

  // Saved: the server's document is a globe with land tiles on its land layer.
  const rows = await scratch.api<{ items: Array<{ id: string; name: string }> }>('GET', `/map-projects?world_id=${scratch.world.id}`);
  const made = rows.items.find((r) => r.name === 'Generated Globe');
  expect(made).toBeTruthy();
  scratch.track('map-projects', made!.id);
  type Doc = { document: { canvas: { projection?: string }; groups: Array<{ layers: Array<{ id: string; kind: string }> }>; raster: { tiles: Array<{ layer: string }> } } };
  const landTiles = (p: Doc) => {
    const land = p.document.groups.flatMap((g) => g.layers).find((l) => l.kind === 'land');
    return p.document.raster.tiles.filter((t) => t.layer === land?.id).length;
  };
  await expect.poll(async () => landTiles(await scratch.api<Doc>('GET', `/map-projects/${made!.id}`)), { timeout: 30_000 }).toBeGreaterThan(0);
  expect((await scratch.api<Doc>('GET', `/map-projects/${made!.id}`)).document.canvas.projection).toBe('equirect');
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
