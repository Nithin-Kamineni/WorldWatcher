import { beforeEach, describe, expect, it } from 'vitest';
import { useEditorUiStore } from '../../../store/useEditorUiStore';
import { cycleChatLayout, leaveFullScreenChat, showChatAs, toggleChat } from './chatDockState';

// The store's persist middleware finds no localStorage in node and simply does not persist -
// these are the session actions behind Ctrl+J, the ✦ button, View ▾ and the palette.
const ui = () => useEditorUiStore.getState();

describe('map chat dock actions (Plan/11 §5.2)', () => {
  beforeEach(() => {
    useEditorUiStore.setState({ chatOpen: false, chatTabSelected: false, chatLayout: 'panel', chatPrevLayout: 'panel', panelsHidden: false });
  });

  it('toggle opens in the remembered layout and selects the Chat tab; again closes it', () => {
    toggleChat();
    expect(ui()).toMatchObject({ chatOpen: true, chatTabSelected: true, chatLayout: 'panel' });
    toggleChat();
    expect(ui()).toMatchObject({ chatOpen: false, chatTabSelected: false });
  });

  it('toggle brings a chat hidden behind another inspector tab forward instead of closing it', () => {
    toggleChat();
    ui().setChatTabSelected(false); // the DM clicked Layers
    toggleChat();
    expect(ui()).toMatchObject({ chatOpen: true, chatTabSelected: true });
  });

  it('toggle with the panels hidden (Tab) shows them rather than doing nothing visible', () => {
    toggleChat();
    ui().setPanelsHidden(true);
    toggleChat();
    expect(ui()).toMatchObject({ chatOpen: true, panelsHidden: false });
  });

  it('full screen remembers where it came from; Esc goes back', () => {
    showChatAs('column');
    showChatAs('full');
    expect(ui()).toMatchObject({ chatLayout: 'full', chatPrevLayout: 'column', chatOpen: true });
    leaveFullScreenChat();
    expect(ui().chatLayout).toBe('column');
    leaveFullScreenChat(); // not in full screen: nothing
    expect(ui().chatLayout).toBe('column');
  });

  it('the palette action opens first, then walks panel -> column -> full -> panel', () => {
    cycleChatLayout();
    expect(ui()).toMatchObject({ chatOpen: true, chatLayout: 'panel' });
    cycleChatLayout();
    expect(ui().chatLayout).toBe('column');
    cycleChatLayout();
    expect(ui().chatLayout).toBe('full');
    cycleChatLayout();
    expect(ui().chatLayout).toBe('panel');
  });
});
