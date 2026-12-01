/** The map chat dock's open / layout actions (Plan/11 UI8, §5.2). One home, so the top bar's ✦,
 * Ctrl+J, the View menu, the chat's own ⋯ and the palette's `chat.layout` all do the same thing.
 * State lives in useEditorUiStore (layout + width persisted, open state per session). */
import { CHAT_LAYOUTS, useEditorUiStore, type ChatLayout } from '../../../store/useEditorUiStore';

export const CHAT_LAYOUT_LABELS: Record<ChatLayout, { label: string; hint: string }> = {
  panel: { label: 'In the panel', hint: 'A Chat tab beside Tool · Layers · Style' },
  column: { label: 'Beside the map', hint: 'Its own column, the inspector stays' },
  full: { label: 'Full screen', hint: 'Chat on the left, the live map on the right · Esc returns' },
};

/** Open or close the chat in its current layout (Ctrl+J, the top bar's ✦). Opening also shows
 * the side panels if Tab had hidden them - otherwise the key would seem to do nothing. */
export function toggleChat(): void {
  const ui = useEditorUiStore.getState();
  if (ui.chatOpen && ui.panelsHidden) {
    ui.setPanelsHidden(false);
    ui.setChatTabSelected(true);
    return;
  }
  if (ui.chatOpen && ui.chatLayout === 'panel' && !ui.chatTabSelected) {
    // Open but behind another inspector tab: bring it forward rather than closing it unseen.
    ui.setChatTabSelected(true);
    return;
  }
  if (!ui.chatOpen && ui.panelsHidden) ui.setPanelsHidden(false);
  ui.setChatOpen(!ui.chatOpen);
}

/** Show the chat in this layout (opens it if closed). */
export function showChatAs(layout: ChatLayout): void {
  const ui = useEditorUiStore.getState();
  if (ui.panelsHidden) ui.setPanelsHidden(false);
  ui.setChatLayout(layout);
}

/** The palette's `chat.layout`: the next layout in the list (opens the chat if it was closed,
 * in its current layout). */
export function cycleChatLayout(): void {
  const ui = useEditorUiStore.getState();
  if (!ui.chatOpen) {
    showChatAs(ui.chatLayout);
    return;
  }
  const i = CHAT_LAYOUTS.indexOf(ui.chatLayout);
  showChatAs(CHAT_LAYOUTS[(i + 1) % CHAT_LAYOUTS.length]);
}

export function closeChat(): void {
  useEditorUiStore.getState().setChatOpen(false);
}

/** Esc in full screen: back to the layout the DM came from. */
export function leaveFullScreenChat(): void {
  const ui = useEditorUiStore.getState();
  if (ui.chatLayout === 'full') ui.setChatLayout(ui.chatPrevLayout === 'full' ? 'panel' : ui.chatPrevLayout);
}
