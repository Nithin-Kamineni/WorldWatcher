import '../perf/perf'; // window.__wwEditor typing
import type { Page } from '@playwright/test';
import { API_URL } from '../../env';
import { test, expect, type Scratch } from './scratch';
import { run, seedConsent } from './editorBattle';

/** Plan/11 Session 10 - the two leftovers of Session 1 (UI1):
 *
 * 1. Publish ▾ > "Publish when I leave" (Plan/11 §3.7 item 6). Off: Back goes straight to the
 *    Atlas, no publish overlay, nothing rendered. The setting survives a reload.
 * 2. The status bar's governor warning is clickable (§3.8): the reason, what the step does, and
 *    "Restore quality", which brings the map back to full quality at once.
 *
 * Writes go to a scratch world. */

test.use({ channel: 'chromium', launchOptions: { args: ['--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu'] } });

type AutomationWindow = { worldwatcher?: { automation?: unknown } };

async function openNewAtlas(page: Page, scratch: Scratch, name: string): Promise<string> {
  await seedConsent(page);
  await page.goto(scratch.worldUrl('/atlas'));
  await page.waitForFunction(() => !!(window as unknown as AutomationWindow).worldwatcher?.automation, null, { timeout: 15_000 });
  const created = await run(page, 'project.create', { worldId: scratch.world.id, name, width: 2048, height: 1024 });
  scratch.track('map-projects', created.projectId as string);
  await page.waitForFunction(() => !!window.__wwEditor?.ready && window.__wwEditor.scene.framesRendered > 3, null, { timeout: 30_000 });
  return created.projectId as string;
}

test('publish when I leave: off means Back never publishes, and the switch is remembered', async ({ page, scratch }) => {
  test.setTimeout(120_000);
  const projectId = await openNewAtlas(page, scratch, 'E2E Publish On Leave');
  await run(page, 'landmass.generate', { pattern: 'pangaea', seed: 4242, waterLevel: 0.3 });

  // On by default (the behaviour before the switch existed).
  await page.getByTestId('export-options').click();
  const item = page.getByTestId('output-publish-on-leave');
  await expect(item).toHaveAttribute('data-checked', 'true');
  await item.click();
  // A switch: the menu stays open and shows the new state.
  await expect(item).toHaveAttribute('data-checked', 'false');
  await expect(item).toContainText('only when you press Publish');
  await page.keyboard.press('Escape');

  // Remembered across a reload (useEditorUiStore, persisted). Saved first, so the reload does not
  // open the crash-recovery dialog.
  await run(page, 'project.save', {});
  await page.reload();
  await page.waitForFunction(() => !!window.__wwEditor?.ready, null, { timeout: 30_000 });
  await page.getByTestId('export-options').click();
  await expect(page.getByTestId('output-publish-on-leave')).toHaveAttribute('data-checked', 'false');
  await page.keyboard.press('Escape');

  // Change the picture and leave: straight to the Atlas, no "Publishing before you go".
  await run(page, 'label.add', { text: 'Aldmark', x: 1000, y: 500, size: 90, select: false });
  await run(page, 'project.save', {});
  let overlaySeen = false;
  const watch = page.getByTestId('leave-publish').waitFor({ state: 'visible', timeout: 15_000 }).then(
    () => (overlaySeen = true),
    () => undefined,
  );
  await page.getByTestId('editor-back').click();
  await expect(page).toHaveURL(/\/atlas/, { timeout: 15_000 });
  await watch;
  expect(overlaySeen, 'the publish-on-leave overlay must not show with the switch off').toBe(false);
  const state = await (await fetch(`${API_URL}/map-projects/${projectId}/publish`)).json();
  expect(state.rendered_asset_id, 'nothing was rendered on the way out').toBeNull();
});

test('performance warning: click for the reason, Restore quality brings full quality back', async ({ page, scratch }) => {
  test.setTimeout(90_000);
  await openNewAtlas(page, scratch, 'E2E Restore Quality');
  await expect(page.getByTestId('status-governor')).toHaveCount(0);

  // What running out of graphics memory looks like to the governor.
  const down = await run(page, 'debug.allocationFailure', {});
  expect(down.step).toBe(3);
  const warning = page.getByTestId('status-governor');
  await expect(warning).toBeVisible();
  await expect(warning).toHaveAttribute('data-step', '3');
  await warning.click();
  const pop = page.getByTestId('status-governor-popover');
  await expect(pop).toBeVisible();
  await expect(page.getByTestId('status-governor-reason')).toContainText('A GPU allocation failed');
  await expect(pop).toContainText('half resolution');

  await page.getByTestId('status-governor-restore').click();
  await expect(page.getByTestId('status-governor-restored')).toBeVisible();
  await expect(page.getByTestId('status-governor')).toHaveCount(0);
  const after = await page.evaluate(() => {
    const g = window.__wwEditor!.scene.governor as unknown as { step: number; reason: string };
    return { step: g.step, reason: g.reason };
  });
  expect(after).toEqual({ step: 0, reason: 'Quality restored' });

  // The automation command is the same path.
  await page.keyboard.press('Escape');
  await run(page, 'debug.allocationFailure', {});
  await expect(page.getByTestId('status-governor')).toBeVisible();
  const restored = await run(page, 'quality.restore', {});
  expect(restored).toMatchObject({ step: 0, holding: true });
  await expect(page.getByTestId('status-governor')).toHaveCount(0);
});
