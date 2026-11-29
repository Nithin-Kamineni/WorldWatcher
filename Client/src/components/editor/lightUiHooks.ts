import { useSyncExternalStore } from 'react';
import { lightUi, subscribeLightUi } from '../../editor/core/battle/lightActions';

/** Re-render on light tool UI changes (selection, menu, draft options, preview) - never ghost moves. */
export function useLightUiVersion(editor: object): number {
  return useSyncExternalStore(
    (cb) => subscribeLightUi(editor, cb),
    () => lightUi(editor).version,
  );
}
