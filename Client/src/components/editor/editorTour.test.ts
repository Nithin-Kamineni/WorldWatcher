/** Plan/11 UI6: the tour's 8 steps all point at real things. The overlay silently skips a step whose
 * target isn't on screen, so a renamed testid would just make the tour shorter - this pins each
 * target to the component that renders it, by source scan (node-only tests, no DOM). */
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../store/useEditorUiStore', () => ({ useEditorUiStore: { getState: () => ({ setEditorTourSeen: () => {} }) } }));
vi.mock('../../store/useTutorialStore', () => ({ useTutorialStore: { getState: () => ({ startTour: () => {} }) } }));

import { editorTourSteps, shouldAutoStartTour } from './editorTour';
import { TOUR_TARGETS, TOUR_TARGET_SOURCES } from './tourTargets';

const SOURCES = import.meta.glob(['./*.tsx', '../../pages/EditorPage.tsx'], { query: '?raw', import: 'default', eager: true }) as Record<string, string>;

const KEY_OF = new Map(Object.entries(TOUR_TARGETS).map(([k, v]) => [v as string, k]));

describe('editor tour', () => {
  for (const mode of ['atlas', 'battlemap'] as const) {
    it(`${mode}: 8 steps, each a known target`, () => {
      const steps = editorTourSteps(mode);
      expect(steps).toHaveLength(8);
      for (const s of steps) {
        expect(KEY_OF.has(s.id), s.id).toBe(true);
        expect(s.targetSelector).toBe(`[data-tour="${s.id}"], [data-testid="${s.id}"]`);
        expect(s.title.length).toBeGreaterThan(0);
      }
      expect(new Set(steps.map((s) => s.id)).size).toBe(8);
      // Step 2 advances when the DM picks a group.
      expect(steps[1].advanceOnClick).toBe(true);
    });
  }

  it('follows the plan order (atlas publishes, a battlemap sends)', () => {
    const order = ['editor-canvas', 'editor-rail', 'inspector-tab-tool', 'inspector-tab-layers', 'inspector-tab-style', 'view-cluster'];
    expect(editorTourSteps('atlas').map((s) => s.id)).toEqual([...order, 'publish-button', 'status-palette']);
    expect(editorTourSteps('battlemap').map((s) => s.id)).toEqual([...order, 'send-to-map', 'status-palette']);
  });

  it('every target is rendered by its component', () => {
    for (const [target, file] of Object.entries(TOUR_TARGET_SOURCES)) {
      const src = SOURCES[file];
      expect(src, `${file} is in the glob`).toBeTypeOf('string');
      const key = KEY_OF.get(target)!;
      const literal = new RegExp(`data-(tour|testid)="${target}"`).test(src);
      const viaConstant = src.includes(`TOUR_TARGETS.${key}`);
      expect(literal || viaConstant, `${target} in ${file}`).toBe(true);
    }
  });

  it('auto-starts only when unseen and not under webdriver', () => {
    expect(shouldAutoStartTour(false, false)).toBe(true);
    expect(shouldAutoStartTour(true, false)).toBe(false);
    expect(shouldAutoStartTour(false, true)).toBe(false);
  });
});
