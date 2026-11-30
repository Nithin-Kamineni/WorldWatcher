import '../perf/perf'; // window.__wwEditor typing
import { deflateSync, crc32 } from 'node:zlib';
import { randomBytes } from 'node:crypto';
import type { Page } from '@playwright/test';
import { API_URL } from '../../env';
import { test, expect } from './scratch';

/** Phase 4 asset browser (ED4 a): A opens it, an uploaded PNG lands in the custom library and is
 * picked, clicking / Ctrl-clicking tiles fills the palette, a favourite shows in the Favourites
 * view, and asset.search ranks the upload (source "custom") ahead of the built-in art.
 * The uploaded stamp is deleted afterwards (the custom library is global, not per world). */

type Batch = { ok: boolean; results: Array<{ name: string; ok: boolean; result?: any; error?: string }>; error?: string };

const run = async (page: Page, commands: Array<{ name: string; args?: unknown }>) => {
  const res = (await page.evaluate((c) => (window as any).worldwatcher.automation.command(c), commands)) as Batch;
  expect(res.ok, JSON.stringify(res)).toBe(true);
  return res;
};

/** A real 24x24 RGBA PNG with random pixels (unique sha256 every run). */
function png(): Buffer {
  const w = 24;
  const h = 24;
  const raw = Buffer.alloc((w * 4 + 1) * h);
  const noise = randomBytes(w * h * 4);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 4 + 1)] = 0;
    noise.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4);
    for (let x = 0; x < w; x++) raw[y * (w * 4 + 1) + 1 + x * 4 + 3] = 255;
  }
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

test('asset browser: upload, pick, mix, favourite, ranked search', async ({ page, scratch }) => {
  test.setTimeout(120_000);
  await page.addInitScript(() => {
    localStorage.setItem('worldwatcher-editor-ui', JSON.stringify({ state: { rememberedConsent: 'allowed' }, version: 1 }));
  });
  await page.goto(scratch.worldUrl('/atlas'));
  await page.waitForFunction(() => !!(window as any).worldwatcher?.automation, null, { timeout: 20_000 });
  const created = await run(page, [{ name: 'project.create', args: { worldId: scratch.world.id, name: 'E2E Assets', width: 1024, height: 1024 } }]);
  scratch.track('map-projects', created.results[0].result.projectId);
  await page.waitForFunction(() => !!window.__wwEditor?.ready, null, { timeout: 60_000 });

  const name = `e2e-stamp-${Date.now()}`;
  let uploadedId: string | null = null;
  try {
    // A toggles the drawer.
    await page.locator('body').click({ position: { x: 5, y: 5 } }).catch(() => {});
    await page.keyboard.press('a');
    const browser = page.getByTestId('asset-browser');
    await expect(browser).toBeVisible();
    // The built-in catalogue loads (when this PC has the Wonderdraft art seeded).
    const builtIn = (await run(page, [{ name: 'asset.search', args: { sources: ['wonderdraft'], limit: 2 } }])).results[0].result;

    // Upload through the hidden input (the same path a drop takes).
    await page.getByTestId('asset-upload-input').setInputFiles({ name: `${name}.png`, mimeType: 'image/png', buffer: png() });
    await expect(browser.getByText(/added to your uploads and picked/)).toBeVisible({ timeout: 20_000 });
    const mine = (await run(page, [{ name: 'asset.search', args: { query: name } }])).results[0].result;
    expect(mine.total).toBe(1);
    uploadedId = mine.items[0].id as string;
    expect(mine.items[0].sourceKind).toBe('custom');
    expect(await page.evaluate(() => window.__wwEditor!.editor.palette.assets)).toEqual([uploadedId]);
    await expect(page.getByTestId('asset-picked-count')).toHaveText('1 picked');

    // Search narrows the grid to it; its thumbnail is served.
    await browser.getByPlaceholder('Search stamps…').fill(name);
    const tile = browser.locator(`[data-asset-id="${uploadedId}"]`);
    await expect(tile).toBeVisible();
    await expect(browser.getByTestId('asset-tile')).toHaveCount(1);
    // The thumbnail is fetched after the tile renders (slower in the shell): wait for it to decode.
    await expect.poll(() => tile.locator('img').evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0), { timeout: 15_000 }).toBe(true);

    // Favourite it; the Favourites view shows it.
    await tile.hover();
    await tile.getByTestId('asset-favorite').click();
    await browser.getByPlaceholder('Search stamps…').fill('');
    await page.getByTestId('asset-view-favorites').click();
    await expect(browser.locator(`[data-asset-id="${uploadedId}"]`)).toBeVisible();
    const fav = (await run(page, [{ name: 'asset.search', args: { favoritesOnly: true, query: name } }])).results[0].result;
    expect(fav.items[0].isFavorite).toBe(true);
    await page.getByRole('button', { name: 'All', exact: true }).click();

    if (builtIn.total > 0) {
      // Click = one stamp; Ctrl-click = add to a mix. The grid is paged from the server and shows
      // the map's art style by default (Plan/09): "All styles" + a search finds any built-in stamp.
      const wd = builtIn.items[0].id as string;
      // Name + set, as a user would type it: a bare "hill_01" also matches thousands of ink hills.
      const wdName = `${String(builtIn.items[0].set ?? '').replace(/[-_]+/g, ' ')} ${builtIn.items[0].name as string}`.trim();
      const search = browser.getByPlaceholder('Search stamps…');
      await search.fill(name);
      await browser.locator(`[data-asset-id="${uploadedId}"]`).click();
      await browser.getByTestId('asset-style-all').click();
      await search.fill(wdName);
      await browser.locator(`[data-asset-id="${wd}"]`).click({ modifiers: ['Control'] });
      expect(await page.evaluate(() => window.__wwEditor!.editor.palette.assets)).toEqual([uploadedId, wd]);
      await expect(page.getByTestId('asset-picked-count')).toHaveText('2 picked');
      // Source priority: the upload ranks ahead of the built-in art.
      const all = (await run(page, [{ name: 'asset.search', args: { sources: ['custom', 'wonderdraft'], limit: 500 } }])).results[0].result;
      const ids = (all.items as Array<{ id: string; sourceKind: string }>).map((r) => r.id);
      expect(ids.indexOf(uploadedId)).toBeGreaterThanOrEqual(0);
      expect(ids.indexOf(uploadedId)).toBeLessThan(ids.indexOf(wd) === -1 ? Infinity : ids.indexOf(wd));
      await search.fill('');
    }

    await page.keyboard.press('Escape');
    await page.locator('body').click({ position: { x: 5, y: 5 } }).catch(() => {});
    await page.keyboard.press('a');
    await expect(browser).toBeHidden();
  } finally {
    // By name too, so a failure between the upload and reading its id still cleans up.
    const left = (await (await fetch(`${API_URL}/editor-assets?source=custom&q=${encodeURIComponent(name)}`)).json()) as { items: Array<{ id: string }> };
    for (const id of new Set([...(uploadedId ? [uploadedId] : []), ...left.items.map((r) => r.id)])) await fetch(`${API_URL}/editor-assets/${id}`, { method: 'DELETE' });
  }
});
