import { lazy, Suspense } from 'react';
import type { ChatLayout } from '../../../store/useEditorUiStore';

/** Plan/11 UI8: the map chat is its own chunk, fetched the first time it opens - a closed chat
 * costs the editor nothing, not even its code. Every slot (inspector tab, column, full screen)
 * mounts it through here. */
const ChatDock = lazy(() => import('./ChatDock').then((m) => ({ default: m.ChatDock })));

export function LazyChatDock({ layout }: { layout: ChatLayout }) {
  return (
    <Suspense fallback={null}>
      <ChatDock layout={layout} />
    </Suspense>
  );
}
