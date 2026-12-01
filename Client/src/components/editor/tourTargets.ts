/** Where the editor tour points (Plan/11 UI6). Each value is a `data-tour` or `data-testid` that a
 * chrome component renders; the components import these constants rather than retyping the
 * string, and `editorTour.test.ts` checks that every step's target is one of them AND that each
 * one is actually written by the component named here - so renaming a testid can't quietly leave
 * the tour pointing at nothing (it skips a step whose target isn't on screen, which hides the
 * breakage). */
export const TOUR_TARGETS = {
  canvas: 'editor-canvas',
  rail: 'editor-rail',
  toolTab: 'inspector-tab-tool',
  layersTab: 'inspector-tab-layers',
  styleTab: 'inspector-tab-style',
  viewCluster: 'view-cluster',
  publish: 'publish-button',
  sendToMap: 'send-to-map',
  palette: 'status-palette',
} as const;

export type TourTarget = (typeof TOUR_TARGETS)[keyof typeof TOUR_TARGETS];

/** The component file that renders each target (for the unit test's source scan). */
export const TOUR_TARGET_SOURCES: Record<TourTarget, string> = {
  'editor-canvas': '../../pages/EditorPage.tsx',
  'editor-rail': './EditorToolRail.tsx',
  'inspector-tab-tool': './EditorInspector.tsx',
  'inspector-tab-layers': './EditorInspector.tsx',
  'inspector-tab-style': './EditorInspector.tsx',
  'view-cluster': './EditorViewCluster.tsx',
  'publish-button': './EditorPublish.tsx',
  'send-to-map': './EditorBattlemapSend.tsx',
  'status-palette': './EditorStatusBar.tsx',
};
