import '../perf/perf'; // window.__wwEditor typing
import fs from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { test, expect } from './scratch';

/** UI-redesign audit (not a gate): screenshots of the ATLAS map editor and the Atlas page, plus a
 * dump of every visible control per editor region (controls.json). Runs only with UI_AUDIT_DIR set,
 * so `npm run flows` skips it. Rerun after a redesign for the "after" shots:
 *
 *   $env:UI_AUDIT_DIR='<abs dir>'; npx playwright test tests/flows/ui-audit.spec.ts --project=flows
 *
 * Every step is best-effort: a failing step is recorded in steps.json and the run carries on.
 * Viewport 1600x900 (the flows project), default UI scale 0.6 (nothing in e2e overrides it). */

const OUT = process.env.UI_AUDIT_DIR;

type Batch = { ok: boolean; results: Array<{ name: string; ok: boolean; result?: any; error?: string }>; error?: string };
const run = async (page: Page, commands: Array<{ name: string; args?: unknown }>) => {
  const res = (await page.evaluate((c) => (window as any).worldwatcher.automation.command(c), commands)) as Batch;
  if (!res.ok) throw new Error(JSON.stringify(res).slice(0, 1500));
  return res.results.map((r) => r.result);
};
const one = async (page: Page, name: string, args?: unknown) => (await run(page, [{ name, args }]))[0];

async function settle(page: Page, extraMs = 600) {
  await page
    .evaluate(async () => {
      const h = window.__wwEditor;
      if (!h) return;
      const t = (p: unknown) => Promise.race([Promise.resolve(p), new Promise((r) => setTimeout(r, 8000))]);
      await t(h.editor.idle?.());
      await t(h.scene?.look?.settled?.());
      await t(h.scene?.fieldSettled?.());
      await t(h.scene?.texturePaint?.settled?.());
      await t(h.scene?.objects?.settled?.());
      await t(h.scene?.labels?.settled?.());
    })
    .catch(() => undefined);
  await page.waitForTimeout(extraMs);
}

/** Every visible control in the editor's four chrome regions, with the region boxes. */
async function dumpControls(page: Page) {
  return page.evaluate(() => {
    const root = document.querySelector('[data-testid="editor-page"]')!;
    const regions: Record<string, Element | null> = {
      topBar: root.querySelector(':scope > header'),
      rail: root.querySelector('nav[aria-label="Tools"]'),
      rightPanel: root.querySelector('aside'),
      statusBar: root.querySelector(':scope > footer'),
    };
    const sel = 'button, a[href], input, select, textarea, [role="button"], [role="tab"], [role="switch"], [role="slider"], [role="combobox"], [role="checkbox"], [role="radio"], [role="menuitem"], [role="spinbutton"]';
    const out: Record<string, unknown> = {};
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    for (const [name, el] of Object.entries(regions)) {
      if (!el) {
        out[name] = { missing: true };
        continue;
      }
      const rr = el.getBoundingClientRect();
      const seen = new Set<Element>();
      const controls: Array<Record<string, unknown>> = [];
      let hiddenOrClipped = 0;
      for (const c of Array.from(el.querySelectorAll(sel))) {
        // A control nested in another (an input inside a role=button wrapper) counts once.
        if ([...seen].some((s) => s.contains(c))) continue;
        const b = c.getBoundingClientRect();
        const cs = getComputedStyle(c);
        const visible = b.width > 0 && b.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none' && Number(cs.opacity) > 0.01;
        // Clipped by a scrolling ancestor (the right panel scrolls) or off screen.
        let clipped = b.bottom <= 0 || b.top >= vh || b.right <= 0 || b.left >= vw;
        for (let p = c.parentElement; p && p !== el.parentElement && !clipped; p = p.parentElement) {
          const ps = getComputedStyle(p);
          if (/(auto|scroll|hidden)/.test(ps.overflow + ps.overflowY + ps.overflowX)) {
            const pb = p.getBoundingClientRect();
            if (b.bottom <= pb.top + 1 || b.top >= pb.bottom - 1 || b.right <= pb.left + 1 || b.left >= pb.right - 1) clipped = true;
          }
        }
        if (!visible || clipped) {
          hiddenOrClipped++;
          continue;
        }
        seen.add(c);
        const tooltipHost = c.closest('[aria-label], [title]');
        controls.push({
          tag: c.tagName.toLowerCase(),
          role: c.getAttribute('role'),
          type: c.getAttribute('type'),
          text: ((c as HTMLElement).innerText || (c as HTMLInputElement).value || '').trim().replace(/\s+/g, ' ').slice(0, 80),
          ariaLabel: c.getAttribute('aria-label') ?? (tooltipHost && tooltipHost !== el ? tooltipHost.getAttribute('aria-label') : null),
          title: c.getAttribute('title') ?? c.closest('[title]')?.getAttribute('title') ?? null,
          testId: c.getAttribute('data-testid') ?? c.closest('[data-testid]')?.getAttribute('data-testid') ?? null,
          disabled: (c as HTMLButtonElement).disabled || c.getAttribute('aria-disabled') === 'true',
          pressed: c.getAttribute('aria-pressed') ?? c.getAttribute('aria-selected') ?? c.getAttribute('aria-checked'),
          box: { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height) },
        });
      }
      controls.sort((a: any, b: any) => a.box.y - b.box.y || a.box.x - b.box.x);
      const text = ((el as HTMLElement).innerText || '').replace(/\s+/g, ' ').trim();
      out[name] = {
        box: { x: Math.round(rr.x), y: Math.round(rr.y), w: Math.round(rr.width), h: Math.round(rr.height) },
        visibleControls: controls.length,
        hiddenOrClippedControls: hiddenOrClipped,
        scrollHeight: (el as HTMLElement).scrollHeight,
        clientHeight: (el as HTMLElement).clientHeight,
        textLength: text.length,
        text: text.slice(0, 1500),
        controls,
      };
    }
    // Text that overflows its box (ellipsis or clipped) anywhere in the chrome.
    const overflowing: Array<{ text: string; region: string; w: number; sw: number }> = [];
    for (const [name, el] of Object.entries(regions)) {
      if (!el) continue;
      for (const t of Array.from(el.querySelectorAll<HTMLElement>('*'))) {
        if (!t.childElementCount && t.innerText && t.scrollWidth > t.clientWidth + 1 && t.clientWidth > 0) overflowing.push({ region: name, text: t.innerText.trim().slice(0, 60), w: t.clientWidth, sw: t.scrollWidth });
      }
    }
    const canvas = document.querySelector('[data-testid="editor-canvas"]')?.getBoundingClientRect();
    return { viewport: { w: vw, h: vh }, canvas: canvas ? { x: Math.round(canvas.x), y: Math.round(canvas.y), w: Math.round(canvas.width), h: Math.round(canvas.height) } : null, regions: out, overflowing: overflowing.slice(0, 80) };
  });
}

async function findLand(page: Page, side: number, avoid: Array<{ x: number; y: number }> = []): Promise<{ x: number; y: number } | null> {
  return page.evaluate(
    ([s, av]) => {
      const { editor } = window.__wwEditor!;
      const land = editor.raster.get('land');
      if (!land) return null;
      const { width, height } = editor.doc.canvas;
      const step = Math.max(32, s / 8);
      for (let y = s; y < height - s; y += 128)
        for (let x = s; x < width - s; x += 128) {
          if (av.some((a) => Math.hypot(a.x - x, a.y - y) < s * 1.5)) continue;
          let ok = true;
          for (let dy = -s / 2; dy <= s / 2 && ok; dy += step) for (let dx = -s / 2; dx <= s / 2 && ok; dx += step) if (land.sample(x + dx, y + dy) < 250) ok = false;
          if (ok) return { x, y };
        }
      return null;
    },
    [side, avoid] as const,
  );
}

test.skip(!OUT, 'UI audit only: set UI_AUDIT_DIR');

test('UI audit: atlas editor + Atlas page screenshots', async ({ page, scratch }) => {
  test.setTimeout(900_000);
  fs.mkdirSync(OUT!, { recursive: true });
  const steps: Array<{ step: string; ok: boolean; ms: number; error?: string; note?: string }> = [];
  const step = async (name: string, fn: () => Promise<string | void>) => {
    const t0 = Date.now();
    try {
      const note = await fn();
      steps.push({ step: name, ok: true, ms: Date.now() - t0, ...(note ? { note } : {}) });
    } catch (e) {
      steps.push({ step: name, ok: false, ms: Date.now() - t0, error: String(e instanceof Error ? e.message : e).slice(0, 600) });
      await page.keyboard.press('Escape').catch(() => undefined);
      await page.keyboard.press('Escape').catch(() => undefined);
    }
    fs.writeFileSync(path.join(OUT!, 'steps.json'), JSON.stringify(steps, null, 2));
  };
  const shot = (name: string) => page.screenshot({ path: path.join(OUT!, `${name}.png`) });
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`console: ${m.text().slice(0, 300)}`);
  });
  const closeMenus = async () => {
    await page.keyboard.press('Escape');
    await page.waitForTimeout(250);
  };

  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto(scratch.worldUrl('/atlas'));
  await page.waitForFunction(() => !!(window as any).worldwatcher?.automation, null, { timeout: 30_000 });

  const article = await scratch.create('articles', {
    world_id: scratch.world.id,
    category: 'settlement',
    name: 'Port Virell',
    body: '<p>A salt-stained harbour town where the river meets the sea, ruled by a council of ship captains.</p>',
    visibility: 'player',
  });

  let projectId = '';
  let projectSlug = '';
  let pinIds: string[] = [];

  await step('01 empty atlas map', async () => {
    const p = await one(page, 'project.create', { worldId: scratch.world.id, name: 'UI Audit Continent', mode: 'atlas' });
    projectId = p.projectId;
    projectSlug = p.slug ?? p.projectId;
    scratch.track('map-projects', projectId);
    await page.waitForFunction(() => !!window.__wwEditor?.ready && window.__wwEditor.scene.framesRendered > 2, null, { timeout: 60_000 });
    await one(page, 'camera.fit', {});
    await settle(page, 1200);
    const empty = await page.getByText(/all sea/i).first().isVisible().catch(() => false);
    await shot('01-editor-empty-atlas');
    return empty ? 'empty-map card visible' : 'empty-map card text "all sea" NOT found';
  });

  const did: string[] = [];
  await step('02 populate map', async () => {
    await one(page, 'landmass.generate', { pattern: 'continent', seed: 7 });
    did.push('landmass');
    const tryCmd = async (label: string, cmds: Array<{ name: string; args?: unknown }>) => {
      try {
        const r = await run(page, cmds);
        did.push(label);
        return r;
      } catch (e) {
        did.push(`${label} FAILED (${String(e).slice(0, 160)})`);
        return null;
      }
    };
    await tryCmd('elevation', [{ name: 'elevation.generate', args: { seed: 3 } }, { name: 'elevation.display', args: { contours: true, hillshade: 0.6 } }]);
    const { w, h } = await page.evaluate(() => ({ w: window.__wwEditor!.editor.doc.canvas.width as number, h: window.__wwEditor!.editor.doc.canvas.height as number }));
    const a = await findLand(page, 900);
    const b = a ? await findLand(page, 700, [a]) : null;
    const c = a && b ? await findLand(page, 700, [a, b]) : null;
    if (a) await tryCmd('lake', [{ name: 'lake.add', args: { x: a.x, y: a.y, size: 380, seed: 9 } }]);
    if (b && c) await tryCmd('river', [{ name: 'river.add', args: { points: [b, { x: (b.x + c.x) / 2 + 150, y: (b.y + c.y) / 2 }, c], seed: 11, width: 28 } }]);
    // Symbols: a stamps layer, trees + mountains scattered in two land patches.
    const layer = await tryCmd('stamps layer', [{ name: 'layer.add', args: { kind: 'stamps', name: 'Symbols' } }]);
    if (layer) {
      const trees = await tryCmd('tree search', [{ name: 'asset.search', args: { categories: ['trees'], limit: 6 } }]);
      const mts = await tryCmd('mountain search', [{ name: 'asset.search', args: { categories: ['mountains'], limit: 6 } }]);
      const patch = (p: { x: number; y: number }, r: number) => [0, 1, 2, 3, 4, 5].map((i) => ({ x: Math.round(p.x + r * Math.cos((i * Math.PI) / 3)), y: Math.round(p.y + r * Math.sin((i * Math.PI) / 3)) }));
      let tIds = ((trees?.[0]?.items ?? []) as Array<{ id: string }>).slice(0, 4).map((t) => t.id);
      let mIds = ((mts?.[0]?.items ?? []) as Array<{ id: string }>).slice(0, 4).map((t) => t.id);
      if (!tIds.length) tIds = (((await tryCmd('tree query', [{ name: 'asset.search', args: { query: 'tree', limit: 6 } }]))?.[0]?.items ?? []) as Array<{ id: string }>).slice(0, 4).map((t) => t.id);
      if (!mIds.length) mIds = (((await tryCmd('mountain query', [{ name: 'asset.search', args: { query: 'mountain', limit: 6 } }]))?.[0]?.items ?? []) as Array<{ id: string }>).slice(0, 4).map((t) => t.id);
      did.push(`${tIds.length} tree / ${mIds.length} mountain assets`);
      const f1 = (await findLand(page, 900, [a, b, c].filter(Boolean) as Array<{ x: number; y: number }>)) ?? (await findLand(page, 500)) ?? { x: Math.round(w * 0.3), y: Math.round(h * 0.6) };
      const f2 = (await findLand(page, 700, [a, b, c, f1].filter(Boolean) as Array<{ x: number; y: number }>)) ?? { x: Math.round(w * 0.5), y: Math.round(h * 0.45) };
      if (tIds.length) await tryCmd('forest scatter', [{ name: 'asset.pick', args: { ids: tIds } }, { name: 'scatter.fill', args: { region: 'polygon', polygon: patch(f1, 520), seed: 7, density: 0.7 } }]);
      if (mIds.length) await tryCmd('mountain scatter', [{ name: 'asset.pick', args: { ids: mIds } }, { name: 'scatter.fill', args: { region: 'polygon', polygon: patch(f2, 480), seed: 8, density: 0.5 } }]);
    }
    const mid = (await findLand(page, 400)) ?? { x: w / 2, y: h / 2 };
    await tryCmd('labels', [
      { name: 'label.add', args: { text: 'The Kingdom of Aster', x: Math.round(w * 0.5), y: Math.round(h * 0.42), preset: 'country', select: false } },
      { name: 'label.add', args: { text: 'The Shimmering Sea', x: Math.round(w * 0.12), y: Math.round(h * 0.18), preset: 'water', curve: -0.3, select: false } },
      { name: 'label.add', args: { text: 'Port Virell', x: mid.x, y: mid.y + 120, preset: 'city', select: false } },
      { name: 'label.add', args: { text: 'Greyfen', x: Math.round(mid.x + 600), y: Math.round(mid.y - 300), preset: 'town', select: false } },
    ]);
    await tryCmd('territory', [
      {
        name: 'territory.add',
        args: {
          points: [
            { x: Math.round(w * 0.38), y: Math.round(h * 0.3) },
            { x: Math.round(w * 0.6), y: Math.round(h * 0.28) },
            { x: Math.round(w * 0.64), y: Math.round(h * 0.55) },
            { x: Math.round(w * 0.42), y: Math.round(h * 0.6) },
          ],
          coastSnap: true,
          landOnly: true,
          colour: '#8a3b2e',
        },
      },
    ]);
    const pins = await tryCmd('pins', [
      { name: 'pin.add', args: { x: mid.x, y: mid.y, link: { type: 'article', id: article.id } } },
      { name: 'pin.add', args: { x: Math.round(mid.x + 600), y: Math.round(mid.y - 400) } },
      { name: 'pin.add', args: { x: Math.round(w * 0.55), y: Math.round(h * 0.65) } },
    ]);
    pinIds = (pins ?? []).map((p: any) => p?.id).filter(Boolean);
    await tryCmd('compass', [{ name: 'compass.add', args: { x: Math.round(w * 0.9), y: Math.round(h * 0.8), size: Math.round(h * 0.12), select: false } }]);
    await tryCmd('scale bar', [{ name: 'scaleBar.add', args: { x: Math.round(w * 0.05), y: Math.round(h * 0.93) } }]);
    await tryCmd('select tool', [{ name: 'tool.set', args: { toolId: 'select' } }]);
    await one(page, 'camera.fit', {});
    await one(page, 'project.save').catch(() => undefined);
    await settle(page, 1500);
    await page.mouse.move(5, 895);
    await shot('02-editor-mid-work');
    return did.join('; ');
  });

  await step('controls.json', async () => {
    const dump = await dumpControls(page);
    fs.writeFileSync(path.join(OUT!, 'controls.json'), JSON.stringify(dump, null, 2));
    const r = dump.regions as Record<string, any>;
    return Object.entries(r).map(([k, v]) => `${k}: ${v.visibleControls} controls, ${v.box?.w}x${v.box?.h}`).join('; ');
  });

  await step('03 asset browser', async () => {
    await page.getByTestId('editor-canvas').focus();
    await page.keyboard.press('a');
    await page.waitForTimeout(1500);
    await shot('03-asset-browser');
    await page.keyboard.press('a');
    await page.waitForTimeout(300);
  });

  const cats = ['land', 'paint', 'water', 'symbols', 'text', 'relief', 'overlays', 'pins'];
  let n = 4;
  for (const cat of cats) {
    if (n > 8) break;
    const num = String(n).padStart(2, '0');
    await step(`${num} tool category ${cat}`, async () => {
      const btn = page.getByRole('navigation', { name: 'Tools' }).getByTestId(`toolcat-${cat}`);
      if (!(await btn.isVisible())) throw new Error(`toolcat-${cat} not on the rail`);
      await btn.click();
      await page.waitForTimeout(700);
      await page.mouse.move(800, 450);
      await page.waitForTimeout(300);
      await shot(`${num}-tool-${cat}`);
      n++;
    });
  }

  await step('09 map menu', async () => {
    await one(page, 'tool.set', { toolId: 'select' }).catch(() => undefined);
    await page.getByTestId('map-menu').click();
    await page.waitForTimeout(500);
    await shot('09-map-menu');
    await closeMenus();
  });
  await step('10 view menu', async () => {
    await page.getByTestId('view-menu').click();
    await page.waitForTimeout(500);
    await shot('10-view-menu');
    await closeMenus();
  });
  await step('12 snapshots popover', async () => {
    await page.getByTestId('snapshots-button').click();
    await expect(page.getByTestId('snapshots-popover')).toBeVisible();
    await page.waitForTimeout(500);
    await shot('12-snapshots-popover');
    await closeMenus();
  });
  await step('12b export options menu', async () => {
    await page.getByTestId('export-options').click();
    await page.waitForTimeout(400);
    await shot('12b-export-options-menu');
    await closeMenus();
  });
  await step('13 command palette', async () => {
    await page.getByTestId('editor-canvas').focus();
    await page.keyboard.press('Control+k');
    await page.waitForTimeout(800);
    if (!(await page.getByRole('dialog').first().isVisible().catch(() => false))) await one(page, 'palette.open');
    await page.waitForTimeout(600);
    await shot('13-command-palette');
    await closeMenus();
  });
  await step('19 shortcuts sheet', async () => {
    await page.getByTestId('editor-canvas').focus();
    await page.keyboard.press('Shift+Slash');
    await page.waitForTimeout(900);
    const open = await page.getByRole('dialog').first().isVisible().catch(() => false);
    await shot('19-shortcuts-sheet');
    await closeMenus();
    return open ? 'dialog open' : '"?" opened no dialog';
  });
  await step('11 publish', async () => {
    await page.getByTestId('publish-button').click();
    await expect(page.getByTestId('publish-card')).toBeVisible({ timeout: 15_000 });
    await page.waitForTimeout(1500);
    await shot('11a-publish-in-progress');
    await expect(page.getByTestId('publish-chip')).toHaveAttribute('data-need', 'current', { timeout: 240_000 });
    await page.waitForTimeout(500);
    await shot('11b-publish-done');
  });

  await step('18 dark mode editor', async () => {
    await one(page, 'project.save').catch(() => undefined);
    await page.evaluate(() => window.__wwEditor!.editor.idle());
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.reload();
    await page.waitForFunction(() => !!window.__wwEditor?.ready && window.__wwEditor.scene.framesRendered > 2, null, { timeout: 60_000 });
    await one(page, 'camera.fit', {}).catch(() => undefined);
    await settle(page, 2000);
    await page.mouse.move(5, 895);
    await shot('18-editor-dark');
    await page.emulateMedia({ colorScheme: 'light' });
  });

  let globeSlug = '';
  await step('14 globe view', async () => {
    await page.goto(scratch.worldUrl('/atlas'));
    await page.waitForFunction(() => !!(window as any).worldwatcher?.automation, null, { timeout: 30_000 });
    const g = await one(page, 'project.create', { worldId: scratch.world.id, name: 'UI Audit Globe', width: 4096, height: 2048, projection: 'equirect' });
    scratch.track('map-projects', g.projectId);
    globeSlug = g.slug ?? g.projectId;
    await page.waitForFunction(() => !!window.__wwEditor?.ready && window.__wwEditor.scene.framesRendered > 2, null, { timeout: 60_000 });
    await one(page, 'landmass.generate', { pattern: 'continent', seed: 1234 });
    await one(page, 'label.add', { text: 'Aster', x: 2048, y: 900, preset: 'country', select: false }).catch(() => undefined);
    await one(page, 'pin.add', { x: 2200, y: 1000 }).catch(() => undefined);
    await settle(page, 500);
    await page.getByTestId('globe-switch-globe').click();
    await one(page, 'globe.show');
    await page.waitForTimeout(2000);
    await page.mouse.move(5, 895);
    await shot('14-editor-globe');
    await page.getByTestId('globe-switch-flat').click().catch(() => undefined);
    await page.waitForTimeout(500);
    await one(page, 'project.publish', { wait: true });
  });

  await step('15 Atlas page', async () => {
    // The flat map is the hero, so /atlas shows it big with the globe map as a card.
    await page.goto(scratch.worldUrl('/atlas'));
    await page.waitForFunction(() => !!(window as any).worldwatcher?.automation, null, { timeout: 30_000 }).catch(() => undefined);
    await one(page, 'atlas.setHero', { worldId: scratch.world.id, projectId }).catch(() => undefined);
    await page.goto(scratch.worldUrl('/atlas'));
    await expect(page.getByTestId('atlas-viewer-canvas')).toBeVisible({ timeout: 30_000 });
    await page.waitForFunction(() => !!(window as any).__wwAtlas, null, { timeout: 20_000 });
    await page.waitForFunction(async () => (await (window as any).__wwAtlas.scene.settled(300)) === true, null, { timeout: 30_000 });
    await page.waitForTimeout(800);
    await shot('15-atlas-page');
  });

  await step('17 pin preview card', async () => {
    const id = pinIds[0];
    if (!id) throw new Error('no linked pin was placed');
    await expect(async () => {
      await page.waitForFunction((pid) => !!(window as any).__wwAtlas?.scene.pinScreenPoint(pid), id, { timeout: 10_000 });
      const p = await page.evaluate((pid) => (window as any).__wwAtlas.scene.pinScreenPoint(pid), id);
      const box = (await page.getByTestId('atlas-viewer-canvas').boundingBox())!;
      await page.mouse.move(box.x + p.x - 3, box.y + p.y - 14);
      await page.mouse.move(box.x + p.x, box.y + p.y - 14);
      await expect(page.getByTestId('pin-preview-card')).toBeVisible({ timeout: 3000 });
    }).toPass({ timeout: 30_000 });
    await page.waitForTimeout(500);
    await shot('17-atlas-pin-preview');
  });

  await step('15b Atlas page (globe map, flat)', async () => {
    await page.goto(scratch.worldUrl(`/atlas/${globeSlug}`));
    await expect(page.getByTestId('atlas-viewer-canvas')).toBeVisible({ timeout: 30_000 });
    await page.waitForFunction(async () => (await (window as any).__wwAtlas?.scene.settled(300)) === true, null, { timeout: 30_000 });
    await page.waitForTimeout(500);
    await shot('15b-atlas-page-globe-map-flat');
  });

  await step('16 Atlas page globe view', async () => {
    await page.getByTestId('atlas-view-globe').click();
    await page.waitForFunction(() => (window as any).__wwAtlas?.scene.mode === 'globe', null, { timeout: 20_000 });
    await page.waitForFunction(() => (window as any).__wwAtlas.scene.globe.stats.quality === 'full', null, { timeout: 30_000 }).catch(() => undefined);
    await page.waitForFunction(async () => (await (window as any).__wwAtlas.scene.settled(300)) === true, null, { timeout: 20_000 });
    await page.waitForTimeout(800);
    await shot('16-atlas-page-globe');
  });

  fs.writeFileSync(path.join(OUT!, 'steps.json'), JSON.stringify({ steps, errors: [...new Set(errors)].slice(0, 60) }, null, 2));
});
