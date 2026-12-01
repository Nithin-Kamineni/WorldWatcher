import '../perf/perf'; // window.__wwEditor typing
import type { Page } from '@playwright/test';
import { test, expect } from './scratch';

/** Phase 4 select/transform (ED4 scope d) with the real mouse: a marquee selects what
 * `select.set {bbox}` selects, dragging a selected stamp moves the set (one undo step), the
 * gizmo's rotate handle turns it (Shift = 15 deg steps), Ctrl+Z undoes it, and the properties
 * panel recolours a custom-colour stamp's first mask (one step). Stamps are placed through the
 * automation bridge's browser fallback; writes go to a scratch world. */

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

/** The centre of one object's rect (select it alone, read the box). Leaves it selected. */
async function objectCentre(page: Page, id: string) {
  const s = await one(page, 'select.set', { ids: [id] });
  return { x: s.bounds.x + s.bounds.width / 2, y: s.bounds.y + s.bounds.height / 2, top: s.bounds.y };
}

async function drag(page: Page, from: { x: number; y: number }, to: { x: number; y: number }, opts: { shift?: boolean } = {}) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  if (opts.shift) await page.keyboard.down('Shift');
  for (let i = 1; i <= 8; i++) await page.mouse.move(from.x + ((to.x - from.x) * i) / 8, from.y + ((to.y - from.y) * i) / 8);
  await page.mouse.up();
  if (opts.shift) await page.keyboard.up('Shift');
  await page.evaluate(() => window.__wwEditor!.editor.idle());
}

test('select: marquee, drag-move, rotate handle, undo, recolour a custom-colour stamp', async ({ page, scratch }) => {
  test.setTimeout(120_000);
  await seedConsent(page);
  await page.goto(scratch.worldUrl('/atlas'));
  await page.waitForFunction(() => !!window.worldwatcher?.automation, null, { timeout: 15_000 });
  const created = await run(page, [{ name: 'project.create', args: { worldId: scratch.world.id, name: 'E2E Select Isle', width: 4096, height: 2048 } }]);
  scratch.track('map-projects', created.results[0].result.projectId as string);
  await page.waitForFunction(() => !!window.__wwEditor?.ready, null, { timeout: 30_000 });

  // Stamps from the catalogue: any plain one, and one with custom-colour masks.
  const found = await one(page, 'asset.search', { limit: 500 });
  const items = found.items as Array<{ id: string; customColours: number; width: number; height: number }>;
  const plain = items.find((a) => a.customColours === 0 && a.width <= 400 && a.height <= 400);
  const coloured = items.find((a) => a.customColours > 0) ?? (await one(page, 'asset.search', { limit: 500, offset: 500 })).items.find((a: { customColours: number }) => a.customColours > 0);
  test.skip(!plain || !coloured, 'The editor_assets catalogue needs a plain stamp and a custom-colour stamp (seed_editor_assets.py).');

  const layerId = (await one(page, 'objects.layer.add', { name: 'E2E Symbols' })).layerId as string;
  const place: Array<{ name: string; args: unknown }> = [];
  for (let j = 0; j < 3; j++) for (let i = 0; i < 4; i++) place.push({ name: 'stamp.place', args: { asset: plain!.id, x: 900 + i * 420, y: 700 + j * 420, layer: layerId } });
  place.push({ name: 'stamp.place', args: { asset: coloured!.id, x: 3200, y: 1500, layer: layerId } });
  const placed = await run(page, place);
  const ids = placed.results.map((r) => r.result.id as string);
  const flagId = ids[ids.length - 1];
  await run(page, [{ name: 'camera.fit' }]);

  // V picks the select tool; its panel shows.
  await page.keyboard.press('v');
  await expect(page.getByTestId('tool-select')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('object-properties')).toBeVisible();

  // Marquee over the first two rows: the same ids select.set {bbox} picks.
  const rect = { x: 700, y: 200, width: 1800, height: 820 };
  const expected = (await one(page, 'select.set', { bbox: rect })).ids as string[];
  expect(expected.length).toBeGreaterThan(0);
  await one(page, 'select.clear');
  const a = await toPage(page, { x: rect.x, y: rect.y });
  const b = await toPage(page, { x: rect.x + rect.width, y: rect.y + rect.height });
  await drag(page, a, b);
  const marqueed = await one(page, 'select.get');
  expect([...(marqueed.ids as string[])].sort()).toEqual([...expected].sort());
  await expect(page.getByTestId('object-selection-summary')).toContainText(`${expected.length} object`);

  // Plan/11 UI4 (D11): a second stamps layer joins the selection, and the card says how many
  // layers it spans rather than naming one of them.
  const second = (await one(page, 'objects.layer.add', { name: 'E2E Towns' })).layerId as string;
  const townId = (await one(page, 'stamp.place', { asset: plain!.id, x: 3400, y: 400, layer: second })).id as string;
  const spanning = await one(page, 'select.set', { allLayers: true, ids: [...expected, townId] });
  expect((spanning.layers as Array<{ layerId: string }>).length).toBe(2);
  await expect(page.getByTestId('object-selection-summary')).toContainText('2 layers');
  await one(page, 'select.set', { layerId, ids: expected });
  await expect(page.getByTestId('object-selection-summary')).not.toContainText('2 layers');

  // Drag one selected stamp: the whole set moves, one "Move N objects" step.
  const grab = await objectCentre(page, expected[0]);
  await one(page, 'select.set', { ids: expected });
  const before = await one(page, 'objects.list', { layer: layerId });
  const xOf = (list: any, id: string) => list.objects.find((o: any) => o.id === id).x as number;
  const from = await toPage(page, grab);
  await drag(page, from, { x: from.x + 120, y: from.y });
  const moved = await one(page, 'objects.list', { layer: layerId });
  for (const id of expected) expect(xOf(moved, id) - xOf(before, id)).toBeCloseTo(120 / from.zoom, 0);
  expect((await historyLabels(page)).at(-1)).toBe(`Move ${expected.length} objects`);

  // The rotate handle (26 px above the box's top edge + 4 px pad): Shift-drag a quarter turn.
  const sel = await one(page, 'select.get');
  const c = { x: sel.bounds.x + sel.bounds.width / 2, y: sel.bounds.y + sel.bounds.height / 2 };
  const top = await toPage(page, { x: c.x, y: sel.bounds.y });
  const centre = await toPage(page, c);
  await drag(page, { x: top.x, y: top.y - 30 }, { x: centre.x + 250, y: centre.y + 3 }, { shift: true });
  const turned = await one(page, 'objects.list', { layer: layerId });
  for (const id of expected) expect(turned.objects.find((o: any) => o.id === id).rotation).toBeCloseTo(90, 3);
  expect((await historyLabels(page)).at(-1)).toBe(`Rotate ${expected.length} objects`);

  // Ctrl+Z: back to the moved state, rotation gone.
  await page.keyboard.press('Control+z');
  await page.evaluate(() => window.__wwEditor!.editor.idle());
  const undone = await one(page, 'objects.list', { layer: layerId });
  for (const id of expected) expect(undone.objects.find((o: any) => o.id === id).rotation).toBe(0);
  expect((await historyLabels(page)).at(-1)).toBe(`Move ${expected.length} objects`);

  // Click the custom-colour stamp, set its first mask colour in the panel: one step.
  const fc = await objectCentre(page, flagId);
  await one(page, 'select.clear');
  const fp = await toPage(page, fc);
  await page.mouse.click(fp.x, fp.y);
  expect((await one(page, 'select.get')).ids).toEqual([flagId]);
  const steps = (await historyLabels(page)).length;
  const input = page.getByTestId('obj-colour-0');
  await expect(input).toBeVisible();
  await input.fill('#ff0000');
  await input.blur();
  await page.evaluate(() => window.__wwEditor!.editor.idle());
  const flag = (await one(page, 'objects.list', { layer: layerId })).objects.find((o: any) => o.id === flagId);
  expect(flag.colours?.[0]).toBe('#ff0000');
  const labels = await historyLabels(page);
  expect(labels).toHaveLength(steps + 1);
  expect(labels.at(-1)).toBe('Custom colour 1 (1 object)');
});
