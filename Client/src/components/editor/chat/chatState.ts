/** The live map chat's conversation state (Plan/11 UI9) as a PURE reducer: every backend message
 * (mapChatProtocol.ts `ServerMessage`) and the few local events (connecting, sending, a recorded
 * plan outcome) fold into one `ChatLiveState`. ChatSession owns the instance; the dock only reads
 * it. Unit-tested in chatState.test.ts. */
import { DEFAULT_CHAT_OPTIONS, type ChatSummaryRow, type MapChatOptions, type MapChatPlan, type MapChatStatus, type PermissionDecision, type ScriptRun, type ServerMessage, type StoredChat, type StoredChatMessage } from './mapChatProtocol';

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
  /** UI10: scripts run during this turn, live (the assistant_message's `runs` replace them). */
  runs?: ScriptRun[];
}

/** UI10: Claude asked to run a script; nothing runs until the DM answers. */
export interface PendingPermission {
  requestId: string;
  chatId: string;
  run: ScriptRun;
  code: string;
  codeTruncated: boolean;
  /** Set once answered: the card shows the answer until the run's own card replaces it. */
  answer?: PermissionDecision;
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
  /** UI10: the open chat's switches (DEFAULT_CHAT_OPTIONS until the server says otherwise). */
  options: MapChatOptions;
  /** UI10: a script waiting for Allow / Deny. */
  permission: PendingPermission | null;
}

export type ChatLocalEvent =
  | { type: '$connecting' }
  | { type: '$open' }
  | { type: '$closed' }
  | { type: '$sending'; chatId: string | null }
  | { type: '$outcome'; planId: string; outcome: NonNullable<StoredChatMessage['outcome']> }
  /** UI10: an optimistic switch change (set_options is on its way). */
  | { type: '$options'; options: Partial<MapChatOptions> }
  /** UI10: the DM answered a permission request. */
  | { type: '$answered'; requestId: string; decision: PermissionDecision };

export const CHECKING_STATUS: MapChatStatus = { state: 'checking', message: 'Checking Claude Code on this PC…' };

export function initialChatState(): ChatLiveState {
  return { connection: 'idle', status: CHECKING_STATUS, chat: null, chats: null, turn: null, turnError: null, options: DEFAULT_CHAT_OPTIONS, permission: null };
}

/** A stored options record with every field filled (an older server sends none). Pure. */
export function chatOptions(o: Partial<MapChatOptions> | null | undefined): MapChatOptions {
  return { generators: o?.generators === true, allowPython: o?.allowPython === true };
}

/** Insert, or replace (same runId), a run - keeping the order. Pure. */
export function upsertRun(runs: readonly ScriptRun[] | undefined, run: ScriptRun): ScriptRun[] {
  const list = runs ?? [];
  const i = list.findIndex((r) => r.runId === run.runId);
  if (i < 0) return [...list, run];
  const next = [...list];
  next[i] = run;
  return next;
}

/** The turn with only `patch` changed (its plan and runs kept). */
function turnWith(state: ChatLiveState, chatId: string | null, patch: Partial<ChatTurn>): ChatTurn {
  const t = state.turn;
  return { chatId, thinking: t?.thinking ?? 'Writing…', text: t?.text ?? '', ...(t?.plan ? { plan: t.plan } : {}), ...(t?.runs ? { runs: t.runs } : {}), ...patch };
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
      // A pending permission goes with it (the server takes silence as Deny).
      return { ...state, connection: 'closed', turn: null, permission: null, turnError: state.turn ? 'The connection to WorldWatcher dropped during the reply. Your map is fine.' : state.turnError };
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
    case '$options':
      return { ...state, options: { ...state.options, ...msg.options } };
    case '$answered':
      return state.permission?.requestId === msg.requestId ? { ...state, permission: { ...state.permission, answer: msg.decision } } : state;
    case 'status':
      return { ...state, status: msg.status };
    case 'chat': {
      const other = !!state.chat && state.chat.id !== msg.chat.id;
      const turn = state.turn && state.turn.chatId && state.turn.chatId !== msg.chat.id ? null : state.turn;
      const permission = state.permission && state.permission.chatId !== msg.chat.id ? null : state.permission;
      // Another chat brings its own switches; the same chat without any keeps the (optimistic) ones.
      const options = msg.chat.options || other ? chatOptions(msg.chat.options) : state.options;
      return { ...state, chat: msg.chat, turn, permission, options };
    }
    case 'options':
      if (state.chat && state.chat.id !== msg.chatId) return state;
      return { ...state, options: chatOptions(msg.options) };
    case 'permission':
      return { ...state, permission: { requestId: msg.requestId, chatId: msg.chatId, run: msg.run, code: msg.code, codeTruncated: msg.codeTruncated } };
    case 'script_run': {
      // The run's own card replaces its permission card.
      const permission = state.permission && state.permission.run.runId === msg.run.runId ? null : state.permission;
      if (state.turn && (!state.turn.chatId || state.turn.chatId === msg.chatId)) return { ...state, permission, turn: { ...state.turn, chatId: msg.chatId, runs: upsertRun(state.turn.runs, msg.run) } };
      // A late update to a run of a finished turn: replace it on its stored message.
      if (state.chat?.id === msg.chatId) {
        let hit = false;
        const messages = state.chat.messages.map((m) => {
          if (!m.runs?.some((r) => r.runId === msg.run.runId)) return m;
          hit = true;
          return { ...m, runs: upsertRun(m.runs, msg.run) };
        });
        if (hit) return { ...state, permission, chat: { ...state.chat, messages } };
      }
      // Not this chat's, or no turn to show it on (a run only happens inside a turn): ignore it.
      return permission === state.permission ? state : { ...state, permission };
    }
    case 'chats':
      return { ...state, chats: msg.chats };
    case 'user_message': {
      const chat = chatFor(state, msg.chatId, msg.message.at);
      const turn: ChatTurn = { chatId: msg.chatId, thinking: state.turn?.thinking && state.turn.thinking !== 'Sending…' ? state.turn.thinking : 'Reading your message…', text: state.turn?.text ?? '' };
      return { ...state, chat: touch(chat, [...chat.messages, msg.message]), turn };
    }
    case 'thinking':
      return { ...state, turn: turnWith(state, msg.chatId, { thinking: msg.text }) };
    case 'assistant_text':
      return { ...state, turn: turnWith(state, msg.chatId, { text: msg.text }) };
    case 'plan':
      return { ...state, turn: turnWith(state, msg.chatId, { thinking: 'Checking the plan…', plan: msg.plan }) };
    case 'assistant_message': {
      const chat = chatFor(state, msg.chatId, msg.message.at);
      // The stored `runs` are the truth; an older server that stores none keeps the live ones.
      const live = state.turn?.runs;
      const message = live?.length && !msg.message.runs ? { ...msg.message, runs: live } : msg.message;
      return { ...state, chat: touch(chat, [...chat.messages, message]), turn: null, turnError: null, permission: null };
    }
    case 'turn_error':
      return { ...state, turn: null, permission: null, turnError: msg.message, ...(msg.status ? { status: msg.status } : {}) };
    case 'turn_done':
      return state.turn || state.permission ? { ...state, turn: null, permission: null } : state;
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
