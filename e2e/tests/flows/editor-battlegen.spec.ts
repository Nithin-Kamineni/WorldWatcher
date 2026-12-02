import '../perf/perf'; // window.__wwEditor typing
import type { Page } from '@playwright/test';
import { test, expect, type Scratch } from './scratch';

/** Plan 12 S13: battle-style generators and the other map kinds.
 *
 * On a scratch world:
 *   - a battlemap: dungeon / cave / wilderness / building / ship `.generate` each lay walls, doors and
 *     lights as ONE undo step, a re-run replaces (not doubles), a building and a ship get floors;
 *   - Map › Generate battle map… shows the live schematic, Generate replaces the last run;
 *   - the New map screen's Cave kind previews the generator and Create lays it out;
 *   - atlas kinds: hex terrain on a hex-crawl, a point-crawl, a sea chart, the Underdark, a planar diagram.
 * Writes go to the scratch world only. BATTLE_SHOTS=<dir> keeps screenshots; BATTLE_DARK=1 the dark set. */

type Batch = { ok: boolean; steps: number; error?: string; results: Array<{ name: string; ok: boolean; result?: any; error?: string }> };
type Bridge = { command(commands: Array<{ name: string; args?: unknown }>): Promise<Batch> };

test.use({ channel: 'chromium', colorScheme: process.env.BATTLE_DARK ? 'dark' : 'light', launchOptions: { args: ['--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu'] } });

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

const shots = process.env.BATTLE_SHOTS;
async function shot(page: Page, name: string, testId?: string) {
  if (!shots) return;
  const scheme = process.env.BATTLE_DARK ? 'dark' : 'light';
  await page.waitForTimeout(800);
  if (testId) await page.getByTestId(testId).first().screenshot({ path: `${shots}/${name}-${scheme}.png` });
  else await page.screenshot({ path: `${shots}/${name}-${scheme}.png` });
}

const labels = (page: Page) => page.evaluate(() => window.__wwEditor!.editor.history.snapshot().labels as string[]);
const ready = (page: Page) => page.waitForFunction(() => !!window.__wwEditor?.ready && window.__wwEditor.scene.framesRendered > 2, null, { timeout: 90_000 });
const docCounts = (page: Page) =>
  page.evaluate(() => {
    const d = window.__wwEditor!.editor.doc as any;
    const gen = (arr: Array<{ id: string }> | undefined) => (arr ?? []).filter((x) => /^bg[a-zA-Z]/.test(x.id)).length;
    return { walls: gen(d.walls), doors: gen(d.doors), lights: gen(d.lights), shapes: gen(d.shapes), labels: gen(d.labels), floors: (d.floors ?? []).length || 1, secret: (d.doors ?? []).filter((x: any) => x.secret).length };
  });

async function openProject(page: Page, scratch: Scratch, name: string, args: Record<string, unknown>) {
  await page.goto(scratch.worldUrl('/atlas'));
  await bridge(page);
  const created = await one(page, 'project.create', { worldId: scratch.world.id, name, ...args });
  scratch.track('map-projects', created.projectId as string);
  await ready(page);
  return created.projectId as string;
}

test.describe('battle-style generators and other kinds', () => {
  test.setTimeout(420_000);

  test('every battle generator on a battlemap, re-run replaces, the dialog', async ({ page, scratch }) => {
    await seedConsent(page);
    await openProject(page, scratch, 'E2E Battle', { mode: 'battlemap', squaresX: 40, squaresY: 30 });

    // ---- dungeon: one step, walls + doors + lights, a re-run replaces
    const before = (await labels(page)).length;
    const d1 = await one(page, 'dungeon.generate', { seed: 7, rooms: 10, traps: 2, secretDoors: 0.3 });
    expect(d1.applied).toBe(true);
    const after = await labels(page);
    expect(after.length).toBe(before + 1);
    expect(after.at(-1)).toMatch(/Generate dungeon/);
    const dc = await docCounts(page);
    expect(dc.walls).toBeGreaterThan(0); // merged into long polylines
    expect(dc.doors).toBeGreaterThan(3);
    await one(page, 'camera.fit');
    await shot(page, 'battle-dungeon');
    await one(page, 'dungeon.generate', { seed: 7 });
    const dc2 = await docCounts(page);
    expect(dc2.walls).toBe(dc.walls);
    expect(dc2.doors).toBe(dc.doors);

    // ---- cave, wilderness: walls / props on the same map, each replacing the last
    await one(page, 'cave.generate', { seed: 3, water: 0.6, fungus: 0.6 });
    const cc = await docCounts(page);
    expect(cc.walls).toBeGreaterThan(0);
    await one(page, 'camera.fit');
    await shot(page, 'battle-cave');
    await one(page, 'wilderness.generate', { seed: 5, scene: 'ruin' });
    expect((await one(page, 'battlemap.info')).kind).toBe('wilderness');
    await one(page, 'camera.fit');
    await shot(page, 'battle-wilderness');

    // ---- building: a floor per storey + cellar; ship: decks as floors
    await one(page, 'building.generate', { seed: 11, use: 'inn', widthSq: 14, heightSq: 10, storeys: 2, cellar: true });
    expect((await docCounts(page)).floors).toBe(3);
    await one(page, 'ship.generate', { seed: 2, vessel: 'brig', decks: 2 });
    const sc = await docCounts(page);
    expect(sc.floors).toBeGreaterThanOrEqual(3);
    expect(sc.walls).toBeGreaterThan(0);
    await one(page, 'camera.fit');
    await shot(page, 'battle-ship');

    // ---- the dialog: kind chips, a live schematic, Generate replaces (one more step)
    const n0 = (await labels(page)).length;
    await page.getByTestId('map-menu').click();
    await page.getByTestId('map-menu-battle-gen').click();
    await expect(page.getByTestId('battle-gen-dialog')).toBeVisible();
    await expect(page.getByTestId('battle-gen-current')).toContainText(/Brig/);
    await page.getByTestId('battle-gen-kind-dungeon').click();
    await expect(page.getByTestId('battle-gen-preview')).toHaveAttribute('data-view', 'battle-gen');
    await expect(page.getByTestId('battle-gen-preview-summary')).toContainText(/rooms/);
    await shot(page, 'battle-dialog', 'battle-gen-dialog');
    await page.getByTestId('battle-gen-generate').click();
    await expect(page.getByTestId('battle-gen-dialog')).toBeHidden({ timeout: 30_000 });
    await expect.poll(async () => (await labels(page)).length, { timeout: 30_000 }).toBe(n0 + 1);
    expect((await one(page, 'battlemap.info')).kind).toBe('dungeon');

    // ---- remove: one step, nothing generated left
    await one(page, 'battlemap.remove');
    const rc = await docCounts(page);
    expect(rc.walls + rc.doors + rc.lights + rc.shapes).toBe(0);
  });

  test('New map: a generated cave, previewed then created', async ({ page, scratch }) => {
    await seedConsent(page);
    await page.goto(scratch.worldUrl('/atlas'));
    await page.getByTestId('atlas-new-battlemap').click();
    await page.getByTestId('new-map-kind-cave').click();
    await expect(page.getByTestId('new-map-preset-caverns')).toHaveAttribute('aria-checked', 'true');
    await expect(page.getByTestId('new-map-preview')).toHaveAttribute('data-view', 'battle-gen');
    await page.getByTestId('new-map-preset-grotto').click();
    await page.getByTestId('new-map-group-battle-gen').click();
    await expect(page.getByTestId('battle-cave-water')).toBeVisible();
    await expect(page.getByTestId('new-map-battle-summary')).toContainText(/water/);
    await shot(page, 'new-map-cave', 'new-map-dialog');
    await page.getByTestId('new-map-name').fill('E2E Grotto');
    await page.getByTestId('new-map-create').click();
    await expect(page).toHaveURL(/\/editor\//);
    await page.waitForFunction(() => !!window.__wwEditor?.ready, null, { timeout: 60_000 });
    scratch.track('map-projects', await page.evaluate(() => window.__wwEditor!.editor.projectId as string));
    await expect.poll(async () => (await docCounts(page)).walls, { timeout: 90_000 }).toBeGreaterThan(0);
    await expect.poll(() => labels(page), { timeout: 30_000 }).toContain('New map: Cave');
  });

  test('atlas kinds: hex terrain, point-crawl, sea chart, Underdark, planar diagram', async ({ page, scratch }) => {
    await seedConsent(page);
    const count = () =>
      page.evaluate(() => {
        const d = window.__wwEditor!.editor.doc as any;
        return { shapes: d.shapes.length, paths: d.paths.length, pins: d.pins.length, labels: d.labels.length, regions: d.regions.length };
      });

    // hex-crawl: land + a hex grid, then one terrain per hex
    await openProject(page, scratch, 'E2E Hexes', { width: 2048, height: 1365, units: 'mi', perPixel: 0.0586 });
    await one(page, 'landmass.generate', { pattern: 'uniform', roughness: 0.5, detail: 5, waterLevel: 0.3, seed: 9, invert: false });
    await one(page, 'grid.set', { kind: 'hex', hexOrientation: 'flat', pxPerSquare: 102, visible: true });
    await one(page, 'hexcrawl.terrain', { seed: 9 });
    expect((await count()).shapes).toBeGreaterThan(50);
    await one(page, 'camera.fit');
    await shot(page, 'kind-hexcrawl');

    // point-crawl on a blank sheet
    await openProject(page, scratch, 'E2E Points', { width: 2048, height: 1365, units: 'mi', perPixel: 0.03 });
    await one(page, 'pointcrawl.generate', { seed: 4 });
    const pc = await count();
    expect(pc.pins).toBeGreaterThan(4);
    expect(pc.paths).toBeGreaterThan(4);
    await one(page, 'camera.fit');
    await shot(page, 'kind-pointcrawl');

    // sea chart over an archipelago
    await openProject(page, scratch, 'E2E Chart', { width: 2048, height: 1365, units: 'mi', perPixel: 0.6 });
    await one(page, 'landmass.generate', { pattern: 'archipelago', roughness: 0.6, detail: 5, waterLevel: 0.62, seed: 12, invert: false });
    await one(page, 'seachart.generate', { seed: 12 });
    expect((await count()).labels).toBeGreaterThan(10);
    await one(page, 'camera.fit');
    await shot(page, 'kind-seachart');

    // the Underdark: caverns as land, sites
    await openProject(page, scratch, 'E2E Underdark', { width: 2048, height: 1365, units: 'mi', perPixel: 0.15 });
    await one(page, 'underdark.generate', { seed: 21 });
    const ud = await page.evaluate(() => ({ land: (window.__wwEditor!.editor.raster.get('land')?.tileCount as number | undefined) ?? 0, pins: (window.__wwEditor!.editor.doc as any).pins.length }));
    expect(ud.land).toBeGreaterThan(0);
    expect(ud.pins).toBeGreaterThan(2);
    await one(page, 'camera.fit');
    await shot(page, 'kind-underdark');

    // the planar diagram: the Great Wheel
    await openProject(page, scratch, 'E2E Planes', { width: 2048, height: 2048 });
    await one(page, 'planar.generate', { seed: 1, layout: 'great-wheel' });
    const pl = await count();
    expect(pl.shapes).toBeGreaterThan(15);
    expect(pl.labels).toBeGreaterThan(15);
    await one(page, 'camera.fit');
    await shot(page, 'kind-planar');
  });
});
