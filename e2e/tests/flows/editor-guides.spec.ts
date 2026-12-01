import '../perf/perf'; // window.__wwEditor typing
import type { Page } from '@playwright/test';
import { test, expect } from './scratch';

/** Plan/11 UI4 part 2 (D11): smart guides and selection across layers, with the real mouse.
 *
 * - dragging a stamp whose edge comes within a few px of another one's lands EXACTLY on it, and
 *   `select.get` reports the magenta line it snapped to while the drag is still running;
 * - holding Alt turns that off (U11), so the same drag lands where the pointer put it;
 * - a selection that spans two stamps layers drags as one set and is ONE undo step.
 *
 * Writes go to a scratch world. */

type Batch = { ok: boolean; steps: number; error?: string; results: Array<{ name: string; ok: boolean; result?: any; error?: string }> };
declare global {
  interface Window {
    worldwatcher?: { automation?: { command(c: Array<{ name: string; args?: unknown }>, o?: { label?: string }): Promise<Batch>; document(s?: string[]): Promise<Record<string, any>> } };
  }
}

test.use({ channel: 'chromium', launchOptions: { args: ['--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu'] } });

async function seedConsent(page: Page) {
  await page.addInitScript(() => {
    if (!localStorage.getItem('worldwatcher-editor-ui'))
      localStorage.setItem('worldwatcher-editor-ui', JSON.stringify({ state: { rememberedConsent: 'allowed' }, version: 1 }));
  });
}

const run = async (page: Page, commands: Array<{ name: string; args?: unknown }>) => {
  const res = await page.evaluate((c) => window.worldwatcher!.automation!.command(c as never), commands);
  expect(res.error ?? null, JSON.stringify(res.results.find((r) => !r.ok) ?? null)).toBeNull();
  return res;
};
const one = async (page: Page, name: string, args: unknown = {}) => (await run(page, [{ name, args }])).results[0].result;
const historyLabels = async (page: Page) => {
  const h = (await page.evaluate(() => window.worldwatcher!.automation!.document(['history']))).history;
  return (h.labels as string[]).slice(0, h.cursor ?? h.labels.length);
};

/** World px -> page px over the editor canvas. */
const toPage = (page: Page, p: { x: number; y: number }) =>
  page.evaluate((w) => {
    const ed = window.__wwEditor!.editor;
    const s = ed.camera.worldToScreen(w);
    const r = (document.querySelector('[data-testid="editor-canvas"]') as HTMLCanvasElement).getBoundingClientRect();
    return { x: r.left + s.x, y: r.top + s.y, zoom: ed.camera.zoom as number };
  }, p);

const xOf = async (page: Page, layer: string, id: string) =>
  ((await one(page, 'objects.list', { layer })).objects as Array<{ id: string; x: number; y: number }>).find((o) => o.id === id)!;

/** The centre of one object's rect - where a press lands on it (art is small at atlas scale). */
async function centreOf(page: Page, layerId: string, id: string) {
  const s = await one(page, 'select.set', { layerId, ids: [id] });
  const b = s.bounds as { x: number; y: number; width: number; height: number };
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
}

test('guides: a near-miss snaps, Alt turns it off, and two layers drag as one step', async ({ page, scratch }) => {
  test.setTimeout(120_000);
  await seedConsent(page);
  await page.goto(scratch.worldUrl('/atlas'));
  await page.waitForFunction(() => !!window.worldwatcher?.automation, null, { timeout: 15_000 });
  const created = await run(page, [{ name: 'project.create', args: { worldId: scratch.world.id, name: 'E2E Guides', width: 4096, height: 2048 } }]);
  scratch.track('map-projects', created.results[0].result.projectId as string);
  await page.waitForFunction(() => !!window.__wwEditor?.ready, null, { timeout: 30_000 });

  const found = await one(page, 'asset.search', { limit: 500 });
  const plain = (found.items as Array<{ id: string; customColours: number; width: number; height: number }>).find((a) => a.customColours === 0 && a.width <= 400 && a.height <= 400);
  test.skip(!plain, 'The editor_assets catalogue needs a plain stamp (seed_editor_assets.py).');

  const trees = (await one(page, 'objects.layer.add', { name: 'E2E Trees' })).layerId as string;
  const towns = (await one(page, 'objects.layer.add', { name: 'E2E Towns' })).layerId as string;
  // A reference stamp to line up with, and the one that will be dragged.
  const refId = (await one(page, 'stamp.place', { asset: plain!.id, x: 1600, y: 700, layer: trees })).id as string;
  const movedId = (await one(page, 'stamp.place', { asset: plain!.id, x: 1000, y: 1400, layer: trees })).id as string;
  const townId = (await one(page, 'stamp.place', { asset: plain!.id, x: 2600, y: 1400, layer: towns })).id as string;
  await run(page, [{ name: 'camera.fit' }]);
  await page.keyboard.press('v');
  await expect(page.getByTestId('tool-select')).toHaveAttribute('aria-pressed', 'true');

  // --- 1. A drag that stops 5 px short of the reference lands exactly on it.
  const centre = await centreOf(page, trees, movedId);
  const grab = await toPage(page, centre);
  const target = await toPage(page, { x: centre.x + 605, y: centre.y });
  await page.mouse.move(grab.x, grab.y);
  await page.mouse.down();
  for (let i = 1; i <= 6; i++) await page.mouse.move(grab.x + ((target.x - grab.x) * i) / 6, grab.y);
  // While the pointer is still down, the selection reports the line it is snapped to. The drag
  // applies once per animation frame, so let one go by first.
  await page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
  const mid = await one(page, 'select.get');
  expect((mid.guides as Array<{ axis: string; kind: string }>).length, JSON.stringify(mid.guides)).toBeGreaterThan(0);
  expect((mid.guides as Array<{ axis: string }>).some((g) => g.axis === 'x')).toBe(true);
  await page.mouse.up();
  await page.evaluate(() => window.__wwEditor!.editor.idle());
  const snapped = await xOf(page, trees, movedId);
  const ref = await xOf(page, trees, refId);
  expect(snapped.x).toBeCloseTo(ref.x, 3);
  expect((await one(page, 'select.get')).guides).toEqual([]);
  expect((await historyLabels(page)).at(-1)).toBe('Move 1 object');

  // --- 2. The same drag with Alt held does not snap.
  await run(page, [{ name: 'history.undo' }]);
  await page.evaluate(() => window.__wwEditor!.editor.idle());
  await one(page, 'select.set', { layerId: trees, ids: [movedId] });
  await page.mouse.move(grab.x, grab.y);
  await page.keyboard.down('Alt');
  await page.mouse.down();
  for (let i = 1; i <= 6; i++) await page.mouse.move(grab.x + ((target.x - grab.x) * i) / 6, grab.y);
  await page.mouse.up();
  await page.keyboard.up('Alt');
  await page.evaluate(() => window.__wwEditor!.editor.idle());
  const free = await xOf(page, trees, movedId);
  expect(Math.abs(free.x - ref.x)).toBeGreaterThan(0.5);
  expect(Math.abs(free.x - ref.x)).toBeLessThan(20);
  await run(page, [{ name: 'history.undo' }]);
  await page.evaluate(() => window.__wwEditor!.editor.idle());

  // --- 3. Across layers: one drag, one undo step, both layers moved.
  const movedCentre = await centreOf(page, trees, movedId);
  const sel = await one(page, 'select.set', { allLayers: true, ids: [movedId, townId] });
  expect((sel.layers as Array<{ layerId: string }>).map((l) => l.layerId).sort()).toEqual([trees, towns].sort());
  const before = { moved: await xOf(page, trees, movedId), town: await xOf(page, towns, townId) };
  const steps = (await historyLabels(page)).length;
  const from = await toPage(page, movedCentre);
  await page.keyboard.down('Alt'); // no guides: this is about the two layers moving together
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  for (let i = 1; i <= 6; i++) await page.mouse.move(from.x + (140 * i) / 6, from.y + (70 * i) / 6);
  await page.mouse.up();
  await page.keyboard.up('Alt');
  await page.evaluate(() => window.__wwEditor!.editor.idle());
  const after = { moved: await xOf(page, trees, movedId), town: await xOf(page, towns, townId) };
  const dx = after.moved.x - before.moved.x;
  expect(dx).toBeGreaterThan(50);
  expect(after.town.x - before.town.x).toBeCloseTo(dx, 3);
  expect(after.town.y - before.town.y).toBeCloseTo(after.moved.y - before.moved.y, 3);
  const labels = await historyLabels(page);
  expect(labels).toHaveLength(steps + 1);
  expect(labels.at(-1)).toBe('Move 2 objects');

  // One Ctrl+Z puts both layers back.
  await page.keyboard.press('Control+z');
  await page.evaluate(() => window.__wwEditor!.editor.idle());
  const undone = { moved: await xOf(page, trees, movedId), town: await xOf(page, towns, townId) };
  expect(undone.moved.x).toBeCloseTo(before.moved.x, 3);
  expect(undone.town.x).toBeCloseTo(before.town.x, 3);
});
