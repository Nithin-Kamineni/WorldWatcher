import '../perf/perf'; // window.__wwEditor typing
import type { Page } from '@playwright/test';
import { test, expect } from './scratch';
import { PX, openNewBattlemap, run } from './editorBattle';

/** Phase 7 walls and doors (editor/core/battle/walls.ts, wallActions.ts, tools/wallTool.ts,
 * render/WallRenderer.ts): W draws a room with the mouse (grid-snapped, closed by clicking the first
 * corner), D drops a door into a wall and cuts the wall around it in one undo step, undo / redo, the
 * renderer draws them, save + reload gives the same document, and "Auto-walls from map" appends a
 * wall-style path as a candidate that the right-click menu accepts. */

test.use({ channel: 'chromium', launchOptions: { args: ['--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu'] } });

async function toPage(page: Page, x: number, y: number): Promise<{ x: number; y: number }> {
  return page.evaluate(
    ([wx, wy]) => {
      const s = window.__wwEditor!.editor.camera.worldToScreen({ x: wx, y: wy });
      const r = (document.querySelector('[data-testid="editor-canvas"]') as HTMLCanvasElement).getBoundingClientRect();
      return { x: r.left + s.x, y: r.top + s.y };
    },
    [x, y] as const,
  );
}

const clickAt = async (page: Page, x: number, y: number, opts: { button?: 'left' | 'right' } = {}) => {
  const p = await toPage(page, x, y);
  await page.mouse.move(p.x, p.y);
  await page.mouse.click(p.x, p.y, opts);
  // Two clicks inside the double-click radius finish a wall; space them in time too.
  await page.waitForTimeout(60);
};

type Item = { id: string; layer: string; points: number[]; candidate?: string; open?: boolean; secret?: boolean };
const items = (page: Page) =>
  page.evaluate(() => {
    const d = window.__wwEditor!.editor.doc;
    const sort = (a: { id: string }, b: { id: string }) => (a.id < b.id ? -1 : 1);
    return { walls: [...d.walls].sort(sort) as Item[], doors: [...d.doors].sort(sort) as Item[] };
  });

const drawnCount = (page: Page) =>
  page.evaluate(async () => {
    const { editor, scene } = window.__wwEditor!;
    await editor.idle();
    await scene.walls.settled();
    return scene.walls.count as number;
  });

test('walls: draw a room with W, a door with D, undo / redo, reload; auto-walls candidates', async ({ page, scratch }) => {
  test.setTimeout(180_000);
  await openNewBattlemap(page, scratch, 'E2E Walls', 10, 6);
  await run(page, 'camera.fit', {});

  // --- W: a 4 x 3 square room, clicked slightly off the grid (it snaps), closed on the first corner.
  await page.keyboard.press('w');
  await expect(page.getByTestId('tool-wall')).toHaveAttribute('aria-pressed', 'true');
  const corners: Array<[number, number]> = [
    [PX + 9, PX - 7],
    [5 * PX - 6, PX + 8],
    [5 * PX + 4, 4 * PX - 5],
    [PX - 8, 4 * PX + 6],
  ];
  for (const [x, y] of corners) await clickAt(page, x, y);
  await expect(page.getByTestId('wall-draft-count')).toContainText('4 points');
  await clickAt(page, PX + 2, PX + 2); // the first corner: closes the room
  await expect.poll(async () => (await items(page)).walls.length).toBe(1);
  const room = (await items(page)).walls[0];
  expect(room.points).toEqual([PX, PX, 5 * PX, PX, 5 * PX, 4 * PX, PX, 4 * PX, PX, PX]);
  expect(await drawnCount(page)).toBe(1);

  // --- D: a door in the top wall, one square wide, centred on the nearest edge midpoint.
  await page.keyboard.press('Escape'); // deselect the new room
  await page.keyboard.press('d');
  await expect(page.getByTestId('tool-door')).toHaveAttribute('aria-pressed', 'true');
  const stepsBefore = await page.evaluate(() => window.__wwEditor!.editor.history.snapshot().cursor);
  await clickAt(page, 3 * PX - 20, PX + 3);
  await expect.poll(async () => (await items(page)).doors.length).toBe(1);
  let now = await items(page);
  expect(now.doors[0].points).toEqual([2.5 * PX, PX, 3.5 * PX, PX]);
  // The room opened around the door: one wall from one side of the door round to the other.
  expect(now.walls).toHaveLength(1);
  expect(now.walls[0].points.slice(0, 2)).toEqual([3.5 * PX, PX]);
  expect(now.walls[0].points.slice(-2)).toEqual([2.5 * PX, PX]);
  expect(await page.evaluate(() => window.__wwEditor!.editor.history.snapshot().cursor)).toBe(stepsBefore + 1);
  expect(await drawnCount(page)).toBe(2);

  // --- Undo puts the closed room back, redo the door again.
  await page.keyboard.press('Control+z');
  await expect.poll(async () => (await items(page)).doors.length).toBe(0);
  expect((await items(page)).walls[0].points).toEqual(room.points);
  await page.keyboard.press('Control+y');
  await expect.poll(async () => (await items(page)).doors.length).toBe(1);

  // --- Right-click the door: make it secret.
  await clickAt(page, 3 * PX, PX, { button: 'right' });
  await page.getByTestId('wallmenu-toggle-secret').click();
  await expect.poll(async () => (await items(page)).doors[0].secret).toBe(true);
  await expect(page.locator('.MuiBackdrop-root')).toHaveCount(0);

  // --- Auto-walls from map: a stone-wall path becomes a candidate; running it again adds nothing.
  await run(page, 'path.add', { points: [6 * PX, PX, 9 * PX, PX], style: 'wall', sharp: true });
  await page.keyboard.press('w');
  await page.getByTestId('auto-walls-geometry').click();
  await expect.poll(async () => (await items(page)).walls.filter((w) => w.candidate).length).toBe(1);
  const cand = (await items(page)).walls.find((w) => w.candidate)!;
  expect(cand).toMatchObject({ candidate: 'geometry', points: [6 * PX, PX, 9 * PX, PX] });
  await expect(page.getByTestId('wall-candidates')).toContainText('1 to review');
  await page.getByTestId('auto-walls-geometry').click();
  await page.waitForTimeout(300);
  expect((await items(page)).walls.filter((w) => w.candidate)).toHaveLength(1);
  // Accept it from the right-click menu.
  await clickAt(page, 7.5 * PX, PX, { button: 'right' });
  await page.getByTestId('wallmenu-accept').click();
  await expect.poll(async () => (await items(page)).walls.filter((w) => w.candidate).length).toBe(0);
  expect(await drawnCount(page)).toBe(3);

  // A picture for review (walls, the secret door, the accepted wall; the wall tool's chrome).
  await expect(page.locator('.MuiBackdrop-root')).toHaveCount(0);
  await page.keyboard.press('Shift+W');
  await clickAt(page, 5 * PX, 2.5 * PX);
  await expect(page.getByTestId('wall-selected')).toContainText('points');
  await page.screenshot({ path: test.info().outputPath('walls.png') });

  // --- Detect walls from render: the real render -> /api/wall-detect -> opencv candidates.
  const detected = await run(page, 'autoWalls.fromRender', { mode: 'painted', sensitivity: 60 });
  expect(detected.added).toBeGreaterThanOrEqual(0);
  expect((await items(page)).walls.filter((w) => w.candidate).every((w) => w.candidate === 'opencv')).toBe(true);
  expect(await drawnCount(page)).toBe(3 + (detected.added as number));

  // --- Save, reload: the same walls and doors.
  const doc = await items(page);
  const saved = await run(page, 'project.save');
  expect(saved).toMatchObject({ saved: true });
  await page.reload();
  await page.waitForFunction(() => !!window.__wwEditor?.ready, null, { timeout: 30_000 });
  now = await items(page);
  expect(now).toEqual(doc);
  expect(await drawnCount(page)).toBe(3 + (detected.added as number));
});
