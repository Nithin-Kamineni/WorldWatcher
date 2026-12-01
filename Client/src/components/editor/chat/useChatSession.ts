import { useSyncExternalStore } from 'react';
import type { Editor } from '../../../editor/core/Editor';
import { chatSessionFor, type ChatSession } from './chatSession';

/** The map's chat session, re-rendering the caller on each session change (a tab switch, an
 * attachment, the scope) - never on typing, which the composer keeps to itself. */
export function useChatSession(editor: Editor): ChatSession {
  const session = chatSessionFor(editor.projectId);
  useSyncExternalStore(
    (cb) => session.subscribe(cb),
    () => session.version,
  );
  return session;
}
