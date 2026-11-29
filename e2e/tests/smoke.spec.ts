import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { test, expect } from './base';

/** Every route in Client/src/routes/routes.tsx, loaded by slug AND by legacy UUID.
 * A route fails on: a blank #root, an uncaught page error, or a console error.
 * This is the check that would have caught the 2026-11-28 blank screen
 * ("504 Outdated Optimize Dep") that all four static gates missed.
 *
 * When you add a route to routes.tsx, add it here. */

type Row = { id: string; slug?: string | null } | null;
const here = path.dirname(fileURLToPath(import.meta.url));
const fx = JSON.parse(readFileSync(path.join(here, 'fixtures.json'), 'utf8')) as Record<
  'world' | 'campaign' | 'map' | 'note' | 'chat' | 'article' | 'project',
  Row
>;

/** Console noise that is not an app bug. Keep this list short and specific. */
const IGNORED_CONSOLE = [
  /Download the React DevTools/,
  /\[vite\]/,
  // a browser-only cache miss, not an app error
  /favicon\.ico/,
];

/** Routes whose page draws on a canvas and has no text by design. */
const CANVAS_ONLY = new Set(['map player view', 'map editor']);

type RouteCase = { name: string; path: (key: 'slug' | 'id') => string | null };

const seg = (row: Row, key: 'slug' | 'id') => (row ? (key === 'slug' ? (row.slug ?? row.id) : row.id) : null);

function campaignRoute(name: string, suffix: string): RouteCase {
  return {
    name,
    path: (k) => {
      const w = seg(fx.world, k);
      const c = seg(fx.campaign, k);
      return w && c ? `/w/${w}/c/${c}${suffix}` : null;
    },
  };
}
function worldRoute(name: string, suffix: string): RouteCase {
  return { name, path: (k) => (fx.world ? `/w/${seg(fx.world, k)}${suffix}` : null) };
}

const ROUTES: RouteCase[] = [
  { name: 'dashboard', path: () => '/dashboard' },
  // Dev-only Phase 0 spike; routed here because the e2e build sets VITE_EDITOR_SPIKE=1.
  // Fresh storage, so this loads the first-run hardware consent dialog over it.
  { name: 'editor spike', path: () => '/editor-spike?sprites=1000' },
  worldRoute('world root', ''),
  worldRoute('world home', '/home'),
  worldRoute('world manager', '/manager'),
  worldRoute('new article', '/manager/entry/new'),
  // The map editor (ED1). Draws on a canvas, so it is checked like the player view.
  { name: 'map editor', path: (k) => (fx.world && fx.project ? `/w/${seg(fx.world, k)}/editor/${seg(fx.project, k)}` : null) },
  { name: 'article', path: (k) => (fx.world && fx.article ? `/w/${seg(fx.world, k)}/manager/entry/${seg(fx.article, k)}` : null) },
  worldRoute('atlas', '/atlas'),
  // One atlas map in the light viewer (ED8). Canvas + overlays; skipped when the world has none.
  { name: 'atlas map', path: (k) => (fx.world && fx.atlasProject ? `/w/${seg(fx.world, k)}/atlas/${seg(fx.atlasProject, k)}` : null) },
  worldRoute('timeline', '/timeline'),
  worldRoute('compendium', '/compendium'),
  worldRoute('tools', '/tools'),
  worldRoute('world settings', '/settings'),
  campaignRoute('campaign root', ''),
  campaignRoute('campaign home', '/home'),
  campaignRoute('play', '/play'),
  campaignRoute('notes', '/notes'),
  campaignRoute('new note', '/notes/new'),
  { name: 'note', path: (k) => (fx.note ? campaignRoute('', `/notes/${seg(fx.note, k)}`).path(k) : null) },
  { name: 'chat', path: (k) => (fx.chat ? campaignRoute('', `/chats/${seg(fx.chat, k)}`).path(k) : null) },
  campaignRoute('tables', '/tables'),
  campaignRoute('encounters', '/encounters'),
  campaignRoute('maps', '/maps'),
  { name: 'map', path: (k) => (fx.map ? campaignRoute('', `/maps/${seg(fx.map, k)}`).path(k) : null) },
  { name: 'map player view', path: (k) => (fx.map ? campaignRoute('', `/maps/${seg(fx.map, k)}/player`).path(k) : null) },
  campaignRoute('campaign settings', '/settings'),
  campaignRoute('plots redirect', '/plots'),
  campaignRoute('quests redirect', '/quests'),
  campaignRoute('party redirect', '/party'),
];

/** Load a URL and collect every failure signal, waiting on the DOM rather than a timer. */
async function visit(page: Page, url: string, canvasOnly: boolean) {
  const problems: string[] = [];
  page.on('pageerror', (e) => problems.push(`uncaught: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const text = m.text();
    if (IGNORED_CONSOLE.some((re) => re.test(text))) return;
    problems.push(`console: ${text}`);
  });
  page.on('response', (r) => {
    // Vite's stale pre-bundle answer - the exact blank-screen cause from 2026-11-28.
    if (r.status() === 504) problems.push(`504 ${r.url()} - restart Vite with: npx vite --force`);
  });
  // In-flight request count, so "settled" means "no fetch pending" rather than a timer.
  // (networkidle waits a full 500 ms of silence and never fires with a polling page.)
  let inFlight = 0;
  const counted = (r: import('@playwright/test').Request) => ['fetch', 'xhr', 'script', 'document'].includes(r.resourceType());
  page.on('request', (r) => { if (counted(r)) inFlight++; });
  page.on('requestfinished', (r) => { if (counted(r)) inFlight--; });
  page.on('requestfailed', (r) => { if (counted(r)) inFlight--; });

  await page.goto(url, { waitUntil: 'domcontentloaded' });
  if (canvasOnly) {
    await expect(page.locator('canvas').first()).toBeVisible();
  } else {
    // The lazy page chunk has loaded and rendered something beyond an empty shell.
    await expect.poll(async () => (await page.locator('#root').innerText()).trim().length, { message: `#root stayed blank at ${url}` }).toBeGreaterThan(20);
  }
  // Let the page's fetches finish so a late error is still caught (capped at 3 s).
  await expect.poll(() => inFlight, { timeout: 3_000, intervals: [50] }).toBeLessThanOrEqual(0).catch(() => {});
  return problems;
}

/** Every route is loaded by slug. The legacy-UUID redirect runs through one resolver for
 * all of them, so by default it is checked on one route per entity kind; E2E_ALL_UUIDS=1
 * checks every route both ways. */
const UUID_SAMPLE = new Set(['world home', 'article', 'play', 'note', 'chat', 'map']);
const ALL_UUIDS = !!process.env.E2E_ALL_UUIDS;

for (const route of ROUTES) {
  const keys = ALL_UUIDS || UUID_SAMPLE.has(route.name) ? (['slug', 'id'] as const) : (['slug'] as const);
  for (const key of keys) {
    const url = route.path(key);
    test(`${route.name} (${key === 'slug' ? 'slug' : 'uuid'})`, async ({ page }) => {
      test.skip(!url, 'no fixture row for this route in the DB');
      const problems = await visit(page, url!, CANVAS_ONLY.has(route.name));
      expect(problems, problems.join('\n')).toEqual([]);
      if (key === 'id' && url!.includes('/w/') && fx.world?.slug) {
        // Legacy UUID links must end on the readable slug URL.
        await expect.poll(() => page.url()).not.toContain(fx.world!.id);
      }
    });
  }
}
