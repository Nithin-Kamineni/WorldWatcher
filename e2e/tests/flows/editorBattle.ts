/** Shared setup for the Phase 7 battlemap flows (editor-send, editor-floors): a battlemap in the
 * scratch campaign opened in the editor, automation, and walls written through the editor's one
 * vector write path. Not a spec - importing a spec would register its tests twice. */
import '../perf/perf'; // window.__wwEditor typing
import type { Page } from '@playwright/test';
import { expect, type Scratch } from './scratch';

export const PX = 140;

type Batch = { ok: boolean; error?: string; results: Array<{ ok: boolean; result?: any; error?: string }> };
type AutomationWindow = { worldwatcher?: { automation?: { command(commands: Array<{ name: string; args?: unknown }>): Promise<Batch> } } };

export async function seedConsent(page: Page) {
  await page.addInitScript(() => {
    if (!localStorage.getItem('worldwatcher-editor-ui'))
      localStorage.setItem('worldwatcher-editor-ui', JSON.stringify({ state: { rememberedConsent: 'allowed' }, version: 1 }));
  });
}

export const run = async (page: Page, name: string, args?: unknown) => {
  const res = await page.evaluate((c) => (window as unknown as AutomationWindow).worldwatcher!.automation!.command(c as never), [{ name, args }]);
  expect(res.ok, res.error ?? JSON.stringify(res.results.find((r) => !r.ok))).toBe(true);
  return res.results[0].result;
};

/** A battlemap in the scratch campaign, open in the editor. */
export async function openNewBattlemap(page: Page, scratch: Scratch, name: string, squaresX = 10, squaresY = 5): Promise<string> {
  await seedConsent(page);
  await page.goto(scratch.campaignUrl('/maps'));
  await page.waitForFunction(() => !!(window as unknown as AutomationWindow).worldwatcher?.automation, null, { timeout: 15_000 });
  const created = await run(page, 'project.create', { worldId: scratch.world.id, campaignId: scratch.campaign.id, name, mode: 'battlemap', squaresX, squaresY, pxPerSquare: PX });
  const projectId = created.projectId as string;
  scratch.track('map-projects', projectId);
  await page.waitForFunction(() => !!window.__wwEditor?.ready, null, { timeout: 30_000 });
  return projectId;
}

/** Walls and doors straight through the editor's one write path (the wall tools' own target). */
export async function addWalls(page: Page, walls: Array<{ id: string; points: number[] }>, doors: Array<{ id: string; points: number[] }>) {
  await page.evaluate(
    async ([w, d]) => {
      const { editor } = window.__wwEditor!;
      // The shown floor's walls layer (a layer without `floor` is on the first floor).
      const first = editor.doc.floors?.[0]?.id ?? 'f1';
      const layers = editor.doc.groups.flatMap((g: { layers: Array<{ id: string; kind: string; floor?: string }> }) => g.layers);
      const layer = layers.find((l: { kind: string; floor?: string }) => l.kind === 'walls' && (l.floor ?? first) === editor.activeFloorId).id;
      if (w.length) await editor.editVector('walls', 'Walls', { put: w.map((x) => ({ ...x, layer })), remove: [] });
      if (d.length) await editor.editVector('doors', 'Doors', { put: d.map((x) => ({ ...x, layer })), remove: [] });
    },
    [walls, doors] as const,
  );
}

export async function settleAll(page: Page) {
  await page.evaluate(async () => {
    const { editor, scene } = window.__wwEditor!;
    await editor.idle();
    for (const k of ['look', 'texturePaint', 'objects', 'paths', 'shapes', 'regions', 'labels', 'overlays']) await scene[k]?.settled?.();
  });
}

