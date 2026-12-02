import '../perf/perf'; // window.__wwEditor typing
import type { Page } from '@playwright/test';
import { test, expect, type Scratch } from './scratch';

/** Plan 12 S12: cities and towns.
 *
 * On a scratch world:
 *   - a blank flat atlas map at street scale: `city.generate` lays its river and a town on it as ONE
 *     undo step "Generate city"; `city.info` reads back districts and points of interest with reasons;
 *   - Map › City or town… shows what is built, and Generate replaces it (one more step, not doubled);
 *   - a point of interest selected with the pin tool shows its card; "Make battle map" opens a new
 *     battlemap whose interior (walls, doors, lights) is generated on open;
 *   - a world map with a city pin: right-click > "Make a city map" opens a From-context child with a
 *     city generated on it, at street scale, and the pin links to it.
 * Writes go to the scratch world only. CITY_SHOTS=<dir> keeps screenshots; CITY_DARK=1 the dark set. */

type Batch = { ok: boolean; steps: number; error?: string; results: Array<{ name: string; ok: boolean; result?: any; error?: string }> };
type Bridge = { command(commands: Array<{ name: string; args?: unknown }>): Promise<Batch> };

test.use({ channel: 'chromium', colorScheme: process.env.CITY_DARK ? 'dark' : 'light', launchOptions: { args: ['--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu'] } });

async function seedConsent(page: Page) {
  await page.addInitScript(() => {
    if (!localStorage.getItem('worldwatcher-editor-ui'))
      localStorage.setItem('worldwatcher-editor-ui', JSON.stringify({ state: { rememberedConsent: 'allowed', editorTourSeen: true }, version: 2 }));
  });
}

const bridge = (page: Page) => page.waitForFunction(() => !!(window as unknown as { worldwatcher?: { automation?: unknown } }).worldwatcher?.automation, null, { timeout: 15_000 });
const batch = (page: Page, commands: Array<{ name: string; args?: unknown }>) =>
  page.evaluate((c) => (window as unknown as { worldwatcher: { automation: Bridge } }).worldwatcher.automation.command(c as never), commands);
async function one(page: Page, name: string, args?: unknown) {
  const res = await batch(page, [{ name, args }]);
  expect(res.ok, res.error ?? JSON.stringify(res.results.find((r) => !r.ok))).toBe(true);
  return res.results[0].result;
}

const shots = process.env.CITY_SHOTS;
async function shot(page: Page, name: string, testId?: string) {
  if (!shots) return;
  const scheme = process.env.CITY_DARK ? 'dark' : 'light';
  await page.waitForTimeout(800);
  if (testId) await page.getByTestId(testId).first().screenshot({ path: `${shots}/${name}-${scheme}.png` });
  else await page.screenshot({ path: `${shots}/${name}-${scheme}.png` });
}

const labels = (page: Page) => page.evaluate(() => window.__wwEditor!.editor.history.snapshot().labels as string[]);
const cityCounts = (page: Page) =>
  page.evaluate(() => {
    const d = window.__wwEditor!.editor.doc as any;
    const gen = (arr: Array<{ id: string }>, p: string) => arr.filter((x) => x.id.startsWith(p) && x.id.includes('.')).length;
    return { buildings: gen(d.shapes, 'ctb'), streets: gen(d.paths, 'cts'), pins: gen(d.pins, 'ctn'), districts: gen(d.regions, 'ctd'), record: !!d.city };
  });
const ready = (page: Page, projectId?: string) =>
  page.waitForFunction((id) => !!window.__wwEditor?.ready && window.__wwEditor.scene.framesRendered > 2 && (!id || window.__wwEditor.editor.projectId === id), projectId ?? null, { timeout: 90_000 });

/** Screen point of a pin's head on the canvas. */
async function pinHead(page: Page, pinId: string) {
  const pin = await page.evaluate((id) => (window.__wwEditor!.editor.doc as any).pins.find((p: { id: string }) => p.id === id), pinId);
  await one(page, 'camera.set', { centerX: pin.x, centerY: pin.y, zoom: 1 });
  await page.waitForTimeout(400);
  return page.evaluate(
    ([x, y]) => {
      const { editor } = window.__wwEditor!;
      const r = document.querySelector('canvas[data-testid="editor-canvas"]')!.getBoundingClientRect();
      const s = editor.camera.worldToScreen({ x, y });
      return { x: r.left + s.x, y: r.top + s.y - 17 };
    },
    [pin.x, pin.y] as const,
  );
}

async function openBlank(page: Page, scratch: Scratch, name: string, args: Record<string, unknown>) {
  await page.goto(scratch.worldUrl('/atlas'));
  await bridge(page);
  const created = await one(page, 'project.create', { worldId: scratch.world.id, name, ...args });
  scratch.track('map-projects', created.projectId as string);
  await ready(page);
  return created.projectId as string;
}

test.describe('cities', () => {
  test.setTimeout(420_000);

  test('generate, re-generate from the dialog, a place card, battle map from a building', async ({ page, scratch }) => {
    await seedConsent(page);
    // 4096 x 2731 px at 0.4 m / px: a 1.6 km town map
    await openBlank(page, scratch, 'E2E Town', { width: 4096, height: 2731, units: 'km', perPixel: 0.0004 });

    const before = (await labels(page)).length;
    const gen = await one(page, 'city.generate', { size: 'town', site: 'river', defences: 'walls', landmarks: 2, seed: 4242 });
    expect(gen.applied).toBe(true);
    expect(gen.buildings).toBeGreaterThan(150);
    const after = await labels(page);
    expect(after.length).toBe(before + 1);
    expect(after.at(-1)).toMatch(/Generate city/);
    const info = await one(page, 'city.info');
    expect(info.city).toBe(true);
    expect(info.districts.length).toBeGreaterThan(2);
    expect(info.places.length).toBeGreaterThan(2);
    for (const p of info.places) expect(p.why.length).toBeGreaterThan(5);
    const ground = await page.evaluate(() => ({ rivers: (window.__wwEditor!.editor.doc as any).rivers?.length ?? 0 }));
    expect(ground.rivers).toBe(1);
    const first = await cityCounts(page);
    await one(page, 'camera.fit');
    await shot(page, 'city-town');

    // ---- the dialog: shows the city, Generate replaces it (one more step, not doubled)
    await page.getByTestId('map-menu').click();
    await page.getByTestId('map-menu-city').click();
    await expect(page.getByTestId('city-dialog')).toBeVisible();
    await expect(page.getByTestId('city-summary')).toContainText('buildings');
    await shot(page, 'city-dialog', 'city-dialog');
    await page.getByTestId('city-generate').click();
    await expect(page.getByTestId('city-dialog')).toBeHidden({ timeout: 30_000 });
    await expect.poll(async () => (await labels(page)).length, { timeout: 30_000 }).toBe(before + 2);
    const second = await cityCounts(page);
    expect(second.buildings).toBe(first.buildings); // same settings and seed: the same town, replaced
    expect(second.streets).toBe(first.streets);

    // ---- a point of interest: its card, then a battle map of its building
    const place = info.places.find((p: { kind: string }) => !/den|fence|haunted/i.test(p.kind)) ?? info.places[0];
    await one(page, 'tool.set', { toolId: 'pin' });
    const head = await pinHead(page, place.pinId);
    await page.mouse.click(head.x, head.y);
    await expect(page.getByTestId('city-poi-card')).toBeVisible({ timeout: 10_000 });
    // the place's name heads the pin card (an unlinked place); its card says why it is there
    await expect(page.getByTestId('pin-options')).toContainText(place.name);
    await expect(page.getByTestId('city-poi-card')).toContainText(place.why);
    await shot(page, 'city-poi-card', 'city-poi-card');
    const cityId = await page.evaluate(() => window.__wwEditor!.editor.projectId);
    await page.getByTestId('city-poi-battlemap').click();
    await page.waitForFunction((id) => !!window.__wwEditor?.ready && window.__wwEditor.editor.projectId !== id && (window.__wwEditor.editor.doc as any).walls.length > 0, cityId, { timeout: 90_000 });
    const interior = await page.evaluate(() => {
      const d = window.__wwEditor!.editor.doc as any;
      return { id: window.__wwEditor!.editor.projectId, mode: d.mode, walls: d.walls.length, doors: d.doors.length, lights: d.lights.length, rooms: d.labels.length, last: window.__wwEditor!.editor.history.snapshot().labels.at(-1) };
    });
    scratch.track('map-projects', interior.id);
    expect(interior).toMatchObject({ mode: 'battlemap' });
    expect(interior.doors).toBeGreaterThan(0);
    expect(interior.lights).toBeGreaterThan(0);
    expect(interior.rooms).toBeGreaterThan(0);
    // the recipe's step closes once the generator has written everything
    await expect.poll(() => page.evaluate(() => window.__wwEditor!.editor.history.snapshot().labels.at(-1) ?? ''), { timeout: 30_000 }).toMatch(/interior/i);
    await one(page, 'camera.fit');
    await shot(page, 'city-interior');
  });

  test('a city pin on a world map: Make a city map opens a generated city at street scale', async ({ page, scratch }) => {
    await seedConsent(page);
    await openBlank(page, scratch, 'E2E Kingdom', { width: 4096, height: 2048, units: 'mi', perPixel: 0.5 });
    await one(page, 'landmass.generate', { pattern: 'continent', waterLevel: 0.35, seed: 31 });
    // a city pin on land near the middle
    const spot = await page.evaluate(() => {
      const { editor } = window.__wwEditor!;
      const land = (editor as any).raster.get((editor.doc as any).groups.flatMap((g: any) => g.layers).find((l: any) => l.kind === 'land').id);
      const ts = land.tileSize;
      for (let r = 0; r < 1500; r += 40)
        for (let a = 0; a < 12; a++) {
          const x = 2048 + Math.cos(a) * r;
          const y = 1024 + Math.sin(a) * r;
          const mx = Math.floor(x * land.scale);
          const my = Math.floor(y * land.scale);
          const t = land.getTileByKey(Math.floor(my / ts) * 65536 + Math.floor(mx / ts));
          if (t && t[(my % ts) * ts + (mx % ts)] > 200) return { x, y };
        }
      return { x: 2048, y: 1024 };
    });
    const pin = await one(page, 'pin.add', { x: spot.x, y: spot.y, glyph: 'city' });
    const pinId = pin.id as string;
    await one(page, 'tool.set', { toolId: 'pin' });
    const head = await pinHead(page, pinId);
    const parentId = await page.evaluate(() => window.__wwEditor!.editor.projectId);
    await page.mouse.click(head.x, head.y, { button: 'right' });
    await expect(page.getByTestId('pin-menu-make-city')).toBeVisible({ timeout: 10_000 });
    await page.getByTestId('pin-menu-make-city').click();
    await page.waitForFunction((id) => !!window.__wwEditor?.ready && window.__wwEditor.editor.projectId !== id && !!(window.__wwEditor.editor.doc as any).city, parentId, { timeout: 120_000 });
    const child = await page.evaluate(() => {
      const d = window.__wwEditor!.editor.doc as any;
      return { id: window.__wwEditor!.editor.projectId, parent: d.parent?.projectId, mode: d.parent?.mode, units: d.canvas.units, buildings: Object.keys(d.city.buildings).length };
    });
    scratch.track('map-projects', child.id);
    expect(child.parent).toBe(parentId);
    expect(child.mode).toBe('context');
    expect(child.buildings).toBeGreaterThan(10);
    // street scale: well under 5 m a pixel
    expect(child.units.name).toBe('km');
    expect(child.units.perPixel * 1000).toBeLessThan(5);
    await one(page, 'camera.fit');
    await shot(page, 'city-from-pin');
  });
});

test.describe('cities on the New map screen', () => {
  test.setTimeout(300_000);

  test('the City kind previews the plan and Create lays the city out', async ({ page, scratch }) => {
    await seedConsent(page);
    await page.goto(scratch.worldUrl('/atlas'));
    await page.getByTestId('atlas-new-map').first().click();
    await expect(page.getByTestId('new-map-dialog')).toBeVisible();
    await page.getByTestId('new-map-kind-city').click();
    const preview = page.getByTestId('new-map-preview');
    await expect(preview).toHaveAttribute('data-view', 'city');
    await expect.poll(async () => Number((await preview.getAttribute('data-buildings')) ?? 0), { timeout: 30_000 }).toBeGreaterThan(100);
    await shot(page, 'city-new-map', 'new-map-dialog');
    await page.getByTestId('new-map-name').fill('E2E New City');
    await page.getByTestId('new-map-create').click();
    await expect(page).toHaveURL(/\/editor\//);
    await page.waitForFunction(() => !!window.__wwEditor?.ready, null, { timeout: 60_000 });
    scratch.track('map-projects', await page.evaluate(() => window.__wwEditor!.editor.projectId as string));
    await expect.poll(() => page.evaluate(() => window.__wwEditor!.editor.history.snapshot().labels as string[]), { timeout: 120_000 }).toContain('New map: City');
    const made = await cityCounts(page);
    expect(made.record).toBe(true);
    expect(made.buildings).toBeGreaterThan(100);
  });
});
