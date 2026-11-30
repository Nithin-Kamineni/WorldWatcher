import '../perf/perf'; // window.__wwEditor typing
import type { Page } from '@playwright/test';
import { test, expect } from './scratch';

/** Plan/10 GLB5 / GLB6 (Session 1): the editor's Globe view on a scratch world. A new 2:1 globe map
 * (project.create projection 'equirect'), a generated landmass, switch to Globe (the top-bar
 * switch), rotate it with a real middle-drag, place a pin at a point picked through globe.pointer,
 * check flat-only tools are greyed and picking one by key goes back to Flat, Alt+G toggles, save,
 * reload - the pin is where it was put and draws on the globe again. */

type Batch = { ok: boolean; steps: number; error?: string; results: Array<{ name: string; ok: boolean; result?: any; error?: string }> };
type Bridge = { command(commands: Array<{ name: string; args?: unknown }>): Promise<Batch>; document(select?: string[]): Promise<Record<string, any>> };

test.use({ channel: 'chromium', launchOptions: { args: ['--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu'] } });

async function seedConsent(page: Page) {
  await page.addInitScript(() => {
    if (!localStorage.getItem('worldwatcher-editor-ui'))
      localStorage.setItem('worldwatcher-editor-ui', JSON.stringify({ state: { rememberedConsent: 'allowed' }, version: 1 }));
  });
}

const bridge = (page: Page) => page.waitForFunction(() => !!(window as unknown as { worldwatcher?: { automation?: unknown } }).worldwatcher?.automation, null, { timeout: 15_000 });

async function run(page: Page, commands: Array<{ name: string; args?: unknown }>): Promise<Batch> {
  const res = await page.evaluate(
    (c) => (window as unknown as { worldwatcher: { automation: Bridge } }).worldwatcher.automation.command(c as never),
    commands,
  );
  expect(res.ok, res.error).toBe(true);
  return res;
}
const one = async (page: Page, name: string, args?: unknown) => (await run(page, [{ name, args }])).results[0].result;
const query = (page: Page, select: string[]) => page.evaluate((s) => (window as unknown as { worldwatcher: { automation: Bridge } }).worldwatcher.automation.document(s), select);

test('globe view: new globe map, landmass, rotate, pin through globe.pointer, reload keeps it', async ({ page, scratch }) => {
  test.setTimeout(180_000);
  await seedConsent(page);
  await page.goto(scratch.worldUrl('/atlas'));
  await bridge(page);

  // A 2:1 globe map (4096 x 2048 keeps the flow quick) with a generated landmass.
  const created = await one(page, 'project.create', { worldId: scratch.world.id, name: 'E2E Globe World', width: 4096, height: 2048, projection: 'equirect' });
  scratch.track('map-projects', created.projectId as string);
  await page.waitForFunction(() => !!window.__wwEditor?.ready && window.__wwEditor.scene.framesRendered > 2, null, { timeout: 60_000 });
  await one(page, 'landmass.generate', { pattern: 'continent', seed: 1234 });
  const W = 4096;
  const H = 2048;

  // Flat by default; the switch exists only on globe maps.
  const state0 = await one(page, 'globe.state');
  expect(state0).toMatchObject({ available: true, shown: false });
  await expect(page.getByTestId('globe-switch')).toBeVisible();

  // Switch with the top bar, then wait for the texture.
  await page.getByTestId('globe-switch-globe').click();
  await expect(page.getByTestId('globe-controls')).toBeVisible();
  const shown = await one(page, 'globe.show'); // already showing: waits for the texture
  expect(shown.shown).toBe(true);
  expect(shown.texture.textureWidth).toBeGreaterThanOrEqual(2048);
  expect(shown.texture.textureHeight * 2).toBe(shown.texture.textureWidth);
  expect(shown.texture.fullDraws).toBeGreaterThanOrEqual(1);
  expect(shown.texture.dirtyTiles).toBe(0);

  // Flat-only tools are greyed; pin / label / select (and, since Session 2, the brushes) are not.
  // (AU7: the rail shows categories; a category's tools are in the options panel's strip.)
  await page.evaluate(() => (window as any).__wwEditor.editor.setTool('landBrush'));
  await expect(page.getByTestId('tool-lasso')).toHaveAttribute('data-flat-only', 'true');
  await expect(page.getByTestId('toolcat-pins')).not.toHaveAttribute('data-flat-only', 'true');
  await expect(page.getByTestId('tool-landBrush')).not.toHaveAttribute('data-flat-only', 'true');

  // Rotate with a real middle-drag (drags rotate whatever the tool).
  const box = (await page.getByTestId('editor-canvas').boundingBox())!;
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  const lon0 = shown.camera.lon as number;
  await page.mouse.move(cx, cy);
  await page.mouse.down({ button: 'middle' });
  for (let i = 1; i <= 20; i++) await page.mouse.move(cx - i * 12, cy + i * 3);
  await page.mouse.up({ button: 'middle' });
  await page.waitForTimeout(800); // inertia settles
  const rotated = await one(page, 'globe.state');
  expect(Math.abs(((rotated.camera.lon - lon0 + 540) % 360) - 180)).toBeGreaterThan(5);

  // Pick the pin tool by key (stays on the globe), then place a pin at a globe point.
  await page.getByTestId('editor-canvas').focus();
  await page.keyboard.press('n');
  expect((await one(page, 'globe.state')).shown).toBe(true);
  const at = await one(page, 'globe.pointer', { x: box.width * 0.55, y: box.height * 0.45 });
  expect(at.onGlobe).toBe(true);
  expect(at.x).toBeGreaterThanOrEqual(0);
  expect(at.x).toBeLessThan(W);
  expect(at.y).toBeGreaterThanOrEqual(0);
  expect(at.y).toBeLessThan(H);
  const placed = await run(page, [{ name: 'pin.add', args: { x: at.x, y: at.y } }]);
  expect(placed.steps).toBe(1);
  await expect.poll(async () => (await one(page, 'globe.state')).texture.pinsShown, { timeout: 5_000 }).toBeGreaterThanOrEqual(1);
  // Off the sphere is nothing.
  expect(await one(page, 'globe.pointer', { x: 2, y: 2 })).toEqual({ onGlobe: false });

  // A screenshot of the globe (the starfield corner is dark, the centre is the map).
  const shot = await one(page, 'globe.screenshot');
  expect(String(shot.dataUrl)).toMatch(/^data:image\/png;base64,/);
  // GLOBE_SHOTS_DIR=<dir> keeps the picture (and a full-page one) to look at.
  if (process.env.GLOBE_SHOTS_DIR) {
    const fs = await import('node:fs');
    fs.mkdirSync(process.env.GLOBE_SHOTS_DIR, { recursive: true });
    fs.writeFileSync(`${process.env.GLOBE_SHOTS_DIR}/globe.png`, Buffer.from(String(shot.dataUrl).split(',')[1], 'base64'));
    await page.screenshot({ path: `${process.env.GLOBE_SHOTS_DIR}/globe-page.png` });
  }

  // Picking a flat-only tool by key goes back to Flat; Alt+G comes back to the globe.
  await page.keyboard.press('l');
  await expect.poll(async () => (await one(page, 'globe.state')).shown).toBe(false);
  await page.keyboard.press('Alt+g');
  await expect.poll(async () => (await one(page, 'globe.state')).shown).toBe(true);
  // "Open flat view here" centres the flat view on the globe's centre point.
  await page.getByTestId('globe-open-flat').click();
  await expect.poll(async () => (await one(page, 'globe.state')).shown).toBe(false);

  // Save, reload: the pin is there, at the same image point, and on the globe again.
  await run(page, [{ name: 'project.save' }]);
  await page.reload();
  await bridge(page);
  await expect.poll(async () => (await query(page, ['editorOpen'])).editorOpen, { timeout: 30_000 }).toBe(true);
  await page.waitForFunction(() => !!window.__wwEditor?.ready && window.__wwEditor.scene.framesRendered > 2, null, { timeout: 60_000 });
  const listed = await one(page, 'pin.list');
  const pins = listed.pins as Array<{ x: number; y: number }>;
  expect(pins).toHaveLength(1);
  expect(pins[0].x).toBeCloseTo(at.x, 3);
  expect(pins[0].y).toBeCloseTo(at.y, 3);
  await one(page, 'globe.show', { lon: at.lon, lat: at.lat, zoom: 2 });
  const back = await one(page, 'globe.state');
  expect(back.texture.pinsShown).toBeGreaterThanOrEqual(1);
  const centre = await one(page, 'globe.pointer', { x: box.width / 2, y: box.height / 2 });
  expect(Math.abs(centre.x - at.x)).toBeLessThan(2);
  expect(Math.abs(centre.y - at.y)).toBeLessThan(2);
});
