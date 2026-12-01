/** The live map chat's conversation state (Plan/11 UI9) as a PURE reducer: every backend message
 * (mapChatProtocol.ts `ServerMessage`) and the few local events (connecting, sending, a recorded
 * plan outcome) fold into one `ChatLiveState`. ChatSession owns the instance; the dock only reads
 * it. Unit-tested in chatState.test.ts. */
import type { ChatSummaryRow, MapChatPlan, MapChatStatus, ServerMessage, StoredChat, StoredChatMessage } from './mapChatProtocol';

export type ChatConnection = 'idle' | 'connecting' | 'open' | 'closed';

/** A turn in flight: from "send" until the reply (or an error / Stop). */
export interface ChatTurn {
  /** null until the server stored the user message (a brand-new chat has no id yet). */
  chatId: string | null;
  /** The shimmer line ("Reading your sketch…", "Planning…"). */
  thinking: string;
  /** Streaming reply text so far (whole text, not a delta). */
  text: string;
  /** A plan Claude proposed this turn, while the editor checks it. */
  plan?: MapChatPlan;
}

export interface ChatLiveState {
  connection: ChatConnection;
  status: MapChatStatus;
  chat: StoredChat | null;
  /** ⋯ › Chat history; null until asked. */
  chats: ChatSummaryRow[] | null;
  turn: ChatTurn | null;
  /** The last turn's failure ("Stopped", "Claude Code exited"), until the next send. */
  turnError: string | null;
}

export type ChatLocalEvent =
  | { type: '$connecting' }
  | { type: '$open' }
  | { type: '$closed' }
  | { type: '$sending'; chatId: string | null }
  | { type: '$outcome'; planId: string; outcome: NonNullable<StoredChatMessage['outcome']> };

export const CHECKING_STATUS: MapChatStatus = { state: 'checking', message: 'Checking Claude Code on this PC…' };

export function initialChatState(): ChatLiveState {
  return { connection: 'idle', status: CHECKING_STATUS, chat: null, chats: null, turn: null, turnError: null };
}

function touch(chat: StoredChat, messages: StoredChatMessage[]): StoredChat {
  const last = messages[messages.length - 1];
  return { ...chat, messages, updatedAt: last?.at ?? chat.updatedAt };
}

/** A chat to append to: the open one when the ids match, else a fresh shell (the server sends the
 * whole chat on hello / new / open, so a mismatch is a brand-new chat it just created). */
function chatFor(state: ChatLiveState, chatId: string, at: string): StoredChat {
  if (state.chat && state.chat.id === chatId) return state.chat;
  return { id: chatId, projectId: state.chat?.projectId ?? '', title: 'New chat', messages: [], createdAt: at, updatedAt: at };
}

/** Fold one event into the state. Pure: returns `state` itself when nothing changed. */
export function reduceChat(state: ChatLiveState, msg: ServerMessage | ChatLocalEvent): ChatLiveState {
  switch (msg.type) {
    case '$connecting':
      return { ...state, connection: 'connecting' };
    case '$open':
      return { ...state, connection: 'open' };
    case '$closed':
      // A turn can't finish without the socket: the server ends the Claude Code process too.
      return { ...state, connection: 'closed', turn: null, turnError: state.turn ? 'The connection to WorldWatcher dropped during the reply. Your map is fine.' : state.turnError };
    case '$sending':
      return { ...state, turn: { chatId: msg.chatId, thinking: 'Sending…', text: '' }, turnError: null };
    case '$outcome': {
      if (!state.chat) return state;
      let hit = false;
      const messages = state.chat.messages.map((m) => {
        if (m.plan?.planId !== msg.planId) return m;
        hit = true;
        return { ...m, outcome: msg.outcome };
      });
      return hit ? { ...state, chat: { ...state.chat, messages } } : state;
    }
    case 'status':
      return { ...state, status: msg.status };
    case 'chat': {
      const turn = state.turn && state.turn.chatId && state.turn.chatId !== msg.chat.id ? null : state.turn;
      return { ...state, chat: msg.chat, turn };
    }
    case 'chats':
      return { ...state, chats: msg.chats };
    case 'user_message': {
      const chat = chatFor(state, msg.chatId, msg.message.at);
      const turn: ChatTurn = { chatId: msg.chatId, thinking: state.turn?.thinking && state.turn.thinking !== 'Sending…' ? state.turn.thinking : 'Reading your message…', text: state.turn?.text ?? '' };
      return { ...state, chat: touch(chat, [...chat.messages, msg.message]), turn };
    }
    case 'thinking':
      return { ...state, turn: { chatId: msg.chatId, text: state.turn?.text ?? '', ...(state.turn?.plan ? { plan: state.turn.plan } : {}), thinking: msg.text } };
    case 'assistant_text':
      return { ...state, turn: { chatId: msg.chatId, thinking: state.turn?.thinking ?? 'Writing…', ...(state.turn?.plan ? { plan: state.turn.plan } : {}), text: msg.text } };
    case 'plan':
      return { ...state, turn: { chatId: msg.chatId, thinking: 'Checking the plan…', text: state.turn?.text ?? '', plan: msg.plan } };
    case 'assistant_message': {
      const chat = chatFor(state, msg.chatId, msg.message.at);
      return { ...state, chat: touch(chat, [...chat.messages, msg.message]), turn: null, turnError: null };
    }
    case 'turn_error':
      return { ...state, turn: null, turnError: msg.message, ...(msg.status ? { status: msg.status } : {}) };
    case 'turn_done':
      return state.turn ? { ...state, turn: null } : state;
    case 'query':
    case 'validate':
      return state;
  }
  return state;
}

/** "Steps 3-9", "Step 4", "Steps 3, 5 and 7-8" - 0-based indices in, 1-based words out. Pure. */
export function stepRangeText(indices: readonly number[]): string {
  const sorted = [...new Set(indices)].sort((a, b) => a - b).map((i) => i + 1);
  if (!sorted.length) return '';
  const runs: string[] = [];
  let start = sorted[0];
  let prev = start;
  for (const n of [...sorted.slice(1), Number.NaN]) {
    if (n === prev + 1) {
      prev = n;
      continue;
    }
    runs.push(start === prev ? `${start}` : `${start}-${prev}`);
    start = prev = n;
  }
  const list = runs.length > 1 ? `${runs.slice(0, -1).join(', ')} and ${runs[runs.length - 1]}` : runs[0];
  return `${sorted.length > 1 ? 'Steps' : 'Step'} ${list}`;
}
