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

/** A stored (uncompressed) .zip - enough for the server's zipfile reader. */
function zip(entries: Array<{ name: string; data: Buffer }>): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, 'utf8');
    const crc = crc32(e.data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(e.data.length, 18);
    local.writeUInt32LE(e.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(e.data.length, 20);
    central.writeUInt32LE(e.data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, name, e.data);
    centrals.push(central, name);
    offset += 30 + name.length + e.data.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

/** Plan/11 UI5: Upload ▾ > Pack (.zip) unpacks on the server into the custom library (folder =
 * pack, sub-folder = category guess), "Mine" lists only uploads, and a tile's ⋯ menu renames,
 * re-categorises and deletes (with a confirm). Everything uploaded is deleted afterwards. */
test('asset browser: a .zip pack upload, then Mine: rename, category, delete', async ({ page, scratch }) => {
  test.setTimeout(120_000);
  await page.addInitScript(() => {
    localStorage.setItem('worldwatcher-editor-ui', JSON.stringify({ state: { rememberedConsent: 'allowed' }, version: 1 }));
  });
  await page.goto(scratch.worldUrl('/atlas'));
  await page.waitForFunction(() => !!(window as any).worldwatcher?.automation, null, { timeout: 20_000 });
  const created = await run(page, [{ name: 'project.create', args: { worldId: scratch.world.id, name: 'E2E Mine', width: 1024, height: 1024 } }]);
  scratch.track('map-projects', created.results[0].result.projectId);
  await page.waitForFunction(() => !!window.__wwEditor?.ready, null, { timeout: 60_000 });

  const stamp = `e2ezip${Date.now()}`;
  const pack = `E2E Pack ${Date.now()}`;
  const ids = new Set<string>();
  try {
    await page.locator('body').click({ position: { x: 5, y: 5 } }).catch(() => {});
    await page.keyboard.press('a');
    const browser = page.getByTestId('asset-browser');
    await expect(browser).toBeVisible();

    const body = zip([
      { name: `${pack}/trees/${stamp}_oak.png`, data: png() },
      { name: `${pack}/trees/${stamp}_pine.png`, data: png() },
      { name: `${pack}/readme.txt`, data: Buffer.from('not a stamp') },
    ]);
    await page.getByTestId('asset-upload-zip-input').setInputFiles({ name: `${stamp}.zip`, mimeType: 'application/zip', buffer: body });
    await expect(browser.getByText(new RegExp(`2 stamps added to your uploads and picked: 2 to "${pack}", 1 other file skipped`))).toBeVisible({ timeout: 30_000 });
    const found = (await run(page, [{ name: 'asset.search', args: { query: stamp, sources: ['custom'] } }])).results[0].result;
    expect(found.total).toBe(2);
    for (const r of found.items as Array<{ id: string }>) ids.add(r.id);
    expect((await page.evaluate(() => window.__wwEditor!.editor.palette.assets as string[])).sort()).toEqual([...ids].sort());

    // Mine shows only uploads.
    await page.getByTestId('asset-view-mine').click();
    const search = browser.getByPlaceholder('Search stamps…');
    await search.fill(stamp);
    await expect(browser.getByTestId('asset-tile')).toHaveCount(2);
    const [first, second] = [...ids];

    // Rename.
    const tile = browser.locator(`[data-asset-id="${first}"]`);
    await tile.hover();
    await tile.getByTestId('asset-tile-menu').click();
    await page.getByTestId('asset-menu-rename').click();
    const newName = `${stamp} renamed`;
    await page.getByTestId('asset-rename-input').fill(newName);
    await page.getByTestId('asset-rename-save').click();
    await expect(page.getByTestId('asset-rename-dialog')).toBeHidden();
    await expect.poll(async () => (await (await fetch(`${API_URL}/editor-assets?source=custom&q=${encodeURIComponent('renamed')}&limit=200`)).json()).items.some((r: { id: string; name: string }) => r.id === first && r.name === newName)).toBe(true);

    // Category.
    await tile.hover();
    await tile.getByTestId('asset-tile-menu').click();
    await page.getByTestId('asset-menu-category').click();
    await page.getByTestId('asset-category-input').fill('e2e-category');
    await page.getByTestId('asset-category-save').click();
    await expect(page.getByTestId('asset-category-dialog')).toBeHidden();
    const batch = (await (await fetch(`${API_URL}/editor-assets/batch`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ids: [first] }) })).json()) as Array<{ category: string | null }>;
    expect(batch[0].category).toBe('e2e-category');

    // Delete asks first, then the tile goes.
    const other = browser.locator(`[data-asset-id="${second}"]`);
    await other.hover();
    await other.getByTestId('asset-tile-menu').click();
    await page.getByTestId('asset-menu-delete').click();
    await expect(page.getByTestId('asset-delete-dialog')).toBeVisible();
    await page.getByTestId('asset-delete-confirm').click();
    await expect(other).toBeHidden();
    await expect(browser.getByTestId('asset-tile')).toHaveCount(1);
  } finally {
    const left = (await (await fetch(`${API_URL}/editor-assets?source=custom&q=${encodeURIComponent(stamp)}&limit=200`)).json()) as { items: Array<{ id: string }> };
    for (const id of new Set([...ids, ...left.items.map((r) => r.id)])) await fetch(`${API_URL}/editor-assets/${id}`, { method: 'DELETE' });
  }
});
