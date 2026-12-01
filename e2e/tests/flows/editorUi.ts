import type { Page } from '@playwright/test';

/** Plan/11 UI2: the editor's right panel is three tabs (Tool · Layers · Style) rather than four
 * stacked panels, so a spec that reads the layer tree or a look / grid setting has to open its
 * tab first. One helper, so the next time a tab moves there is one place to change.
 *
 * The tab is remembered per map mode in `worldwatcher-editor-ui`, so clicking it is idempotent. */
export async function openInspectorTab(page: Page, tab: 'tool' | 'layers' | 'style'): Promise<void> {
  const button = page.getByTestId(`inspector-tab-${tab}`);
  if ((await button.getAttribute('aria-selected')) === 'true') return;
  await button.click();
}

/** Open the Style tab and one of its accordions (coast, water, land, freshwater, finish, grid). */
export async function openStyleSection(page: Page, section: 'coast' | 'water' | 'land' | 'freshwater' | 'finish' | 'grid'): Promise<void> {
  await openInspectorTab(page, 'style');
  const head = page.getByTestId(`style-section-${section}`);
  if ((await head.getAttribute('aria-expanded')) === 'true') return;
  await head.click();
}
