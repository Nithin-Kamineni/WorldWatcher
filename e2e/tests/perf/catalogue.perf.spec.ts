import type { Page } from '@playwright/test';
import { API_URL } from '../../env';
import { test, expect } from '../flows/scratch';
import { writePerf } from './perf';

/** Plan/09 §5.6 catalogue perf: with the Forgotten Adventures + ink imports seeded (~40k stamp
 * rows), the editor must open as fast as before and the asset browser must stay instant.
 *  - open a battlemap: <= 4 s to the first interactive frame (Plan/04 §6, as editor.perf);
 *  - asset browser: first tiles <= 1.5 s after A;
 *  - typing a search: grid updated <= 800 ms after the last key (150 ms debounce included);
 *  - the API itself: a ranked page <= 250 ms (113 ms alone, ~170 ms right after the other perf
 *    specs on this laptop), the facets <= 150 ms (cached per filter set server-side).
 * The editor must never fetch the whole catalogue (no `limit=5000` list call). */

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

/** First (cold) request per URL - reported, not asserted. */
const coldMs: Record<string, number> = {};

async function timeFetch(url: string, n = 7): Promise<number> {
  const ms: number[] = [];
  for (let i = 0; i < n; i++) {
    const t0 = performance.now();
    const res = await fetch(url, { headers: { 'Accept-Encoding': 'gzip' } });
    await res.arrayBuffer();
    ms.push(performance.now() - t0);
  }
  coldMs[url] = Math.round(ms[0]);
  return median(ms.slice(1)); // first is a warm-up (facets: the server's per-filter cache)
}

async function openEditor(page: Page, url: string): Promise<number> {
  const t0 = Date.now();
  await page.goto(url);
  await page.waitForFunction(() => !!window.__wwEditor?.ready && window.__wwEditor.scene.framesRendered > 2, null, { timeout: 60_000 });
  return Date.now() - t0;
}

test('stamp catalogue: open time, browser, search, API', async ({ page, scratch }) => {
  test.setTimeout(180_000);
  const facets = (await (await fetch(`${API_URL}/editor-assets/facets?kind=stamp&include_hidden=true`)).json()) as { total: number };
  test.skip(facets.total < 10_000, `only ${facets.total} stamps seeded - nothing to measure`);

  await page.addInitScript(() => {
    localStorage.setItem('worldwatcher-editor-ui', JSON.stringify({ state: { rememberedConsent: 'allowed' }, version: 1 }));
  });
  const bigLists: string[] = [];
  page.on('request', (r) => {
    if (/\/editor-assets\?/.test(r.url()) && /limit=5000/.test(r.url())) bigLists.push(r.url());
  });

  const created = await scratch.create('map-projects', {
    world_id: scratch.world.id,
    mode: 'battlemap',
    name: 'E2E Perf Catalogue',
    width: 4200,
    height: 2800,
    document: { schemaVersion: 1, mode: 'battlemap', canvas: { width: 4200, height: 2800 } },
  });
  const url = scratch.worldUrl(`/editor/${created.slug ?? created.id}`);
  const openMs = await openEditor(page, url);

  await page.locator('body').click({ position: { x: 5, y: 5 } }).catch(() => {});
  const t1 = Date.now();
  await page.keyboard.press('a');
  const browser = page.getByTestId('asset-browser');
  await expect(browser.getByTestId('asset-tile').first()).toBeVisible({ timeout: 20_000 });
  const browserMs = Date.now() - t1;

  const search = browser.getByPlaceholder('Search stamps…');
  const searches: Record<string, number> = {};
  for (const q of ['table', 'barrel', 'torch', 'crate']) {
    const before = await browser.getByTestId('asset-tile').first().getAttribute('data-asset-id');
    const t = Date.now();
    await search.fill(q);
    await expect
      .poll(async () => {
        const first = browser.getByTestId('asset-tile').first();
        return (await first.getAttribute('data-asset-id')) !== before && new RegExp(q, 'i').test((await first.getAttribute('title')) ?? '');
      }, { timeout: 10_000, intervals: [10] })
      .toBe(true);
    searches[q] = Date.now() - t;
  }

  const apiPageMs = await timeFetch(`${API_URL}/editor-assets?kind=stamp&q=table&mode=battlemap&prefer_style=fa-painted,generated-painted&style=fa-painted,generated-painted&limit=120`);
  const apiBrowseMs = await timeFetch(`${API_URL}/editor-assets?kind=stamp&mode=battlemap&prefer_style=fa-painted&style=fa-painted&limit=120&offset=2400`);
  const apiFacetsMs = await timeFetch(`${API_URL}/editor-assets/facets?kind=stamp&style=fa-painted,generated-painted`);
  const apiFacetsQMs = await timeFetch(`${API_URL}/editor-assets/facets?kind=stamp&q=table`);

  const searchMax = Math.max(...Object.values(searches));
  writePerf(`catalogue-${test.info().project.name}`, { stamps: facets.total, openMs, browserMs, searches, apiPageMs, apiBrowseMs, apiFacetsMs, apiFacetsQMs, coldMs, bigLists });

  expect(bigLists, 'the editor must not load the whole catalogue').toEqual([]);
  expect(openMs, 'open a battlemap').toBeLessThanOrEqual(4000);
  expect(browserMs, 'asset browser first tiles').toBeLessThanOrEqual(1500);
  expect(searchMax, 'search to grid').toBeLessThanOrEqual(800);
  expect(apiPageMs, 'ranked page API').toBeLessThanOrEqual(250);
  expect(apiBrowseMs, 'deep browse page API').toBeLessThanOrEqual(250);
  expect(apiFacetsMs, 'facets API').toBeLessThanOrEqual(150);
  expect(apiFacetsQMs, 'facets API with a query').toBeLessThanOrEqual(150);
});
