/** The map chat wire contract (Plan/11 UI9, §5.10): the editor <-> backend WebSocket
 * `/ws/map-chat/{projectId}`. Mirrored by `Server/app/services/map_chat/protocol.py` - change one,
 * change both.
 *
 * How it runs: the backend drives the LOCAL Claude Code CLI (the same stream-json protocol the
 * Claude Agent SDK wraps - the backend's venv is Python 3.9 and the Python SDK needs 3.10+, so the
 * backend speaks it directly). Claude may call ONLY WorldWatcher's tools (a stdio MCP server the
 * backend writes per turn); it never edits the map. Its one "write" is `propose_plan`, which the
 * backend forwards here as a `plan` message and the EDITOR validates (`registry.check`) - the
 * validation errors go straight back to Claude as the tool result, so it fixes them in the same turn.
 *
 * One WS per open dock. Each user message is one Claude Code turn (one process), resumed by
 * session id, so a refinement remembers the plan it made. */

/** Why the chat can't talk to Claude right now (W23's lower box), or 'ready'. */
export type MapChatStatusState = 'ready' | 'checking' | 'not_installed' | 'not_signed_in' | 'usage_limit' | 'offline' | 'stopped' | 'disabled';

export interface MapChatStatus {
  state: MapChatStatusState;
  /** People-facing text (W23 wording). */
  message: string;
  /** usage_limit: when it resets (epoch seconds), when Claude Code reported it. */
  resetsAt?: number | null;
  /** Claude Code's version, when found. */
  version?: string | null;
  /** The account Claude Code is signed in with (claude.ai / api key ...), when known. */
  authMethod?: string | null;
}

/** A picture attached to a user message, as sent (already shrunk to <= 1024 px long edge). */
export interface WireImage {
  /** Stable within the chat: 'img1', 'img2', ... assigned by the server on receipt. */
  id?: string;
  name: string;
  role: 'sketch' | 'reference' | 'mood' | 'view';
  mediaType: 'image/png' | 'image/jpeg' | 'image/webp';
  /** base64, no data: prefix. */
  data: string;
}

/** One automation call, exactly what `registry.runBatch` takes. */
export interface PlanCommand {
  name: string;
  args?: Record<string, unknown>;
}

export interface PlanStep {
  /** What the DM reads ("Raise an archipelago, rough coast"). */
  label: string;
  commands: PlanCommand[];
  /** Optional: Claude's one-line reason. */
  note?: string;
}

/** Plan/11 UI10 (option 4, D21): per-chat switches. `generators` = Claude may write and run its own
 * Python scripts in the chat's scratch folder (every run asked first, unless `allowPython`). */
export interface MapChatOptions {
  generators: boolean;
  /** "Allow python in this chat": runs stop asking (still sandboxed in the scratch folder). */
  allowPython: boolean;
}

export const DEFAULT_CHAT_OPTIONS: MapChatOptions = { generators: false, allowPython: false };

/** An image a script wrote (a PNG in the scratch folder), served for `land.fromImage` & co. */
export interface ScriptOutput {
  name: string;
  /** `/api/map-chat/masks/<chat>/<file>` - put it in a `land.fromImage` / `elevation.fromImage` step. */
  url: string;
  width: number;
  height: number;
}

export type ScriptRunStatus = 'asking' | 'running' | 'ok' | 'failed' | 'denied' | 'timeout' | 'blocked';

/** One run of a script Claude wrote (or of a saved generator), shown as a card in the chat. */
export interface ScriptRun {
  runId: string;
  /** The file in the scratch folder (`gen_rivers.py`). */
  script: string;
  /** What the DM was asked to allow: `python gen_rivers.py --seed 3`. */
  command: string;
  status: ScriptRunStatus;
  exitCode?: number | null;
  ms?: number;
  /** The last lines the script printed (stdout + stderr), trimmed. */
  output?: string;
  outputs?: ScriptOutput[];
  /** Set when the run was a saved generator (its slug); no Allow / Deny is asked for those. */
  generator?: string;
  /** The sandbox refused something (a write outside the folder, the network...): what. */
  blocked?: string;
}

/** A script kept with "Save as a generator" - a WorldWatcher tool Claude can run without writing code. */
export interface SavedGenerator {
  slug: string;
  name: string;
  description: string;
  /** The entry script's file name. */
  script: string;
  /** Every file kept with it (the entry script first). */
  files: string[];
  createdAt: string;
}

export interface MapChatPlan {
  /** Server-assigned, unique per chat. */
  planId: string;
  title: string;
  steps: PlanStep[];
}

/** One stored message of a conversation (`map_chat_sessions.messages`). */
export interface StoredChatMessage {
  role: 'user' | 'assistant';
  text: string;
  at: string;
  /** user: attachment names + roles (the pictures themselves are not kept in the row). */
  images?: Array<{ id: string; name: string; role: string }>;
  /** assistant: the plan it proposed, if any. */
  plan?: MapChatPlan;
  /** assistant (UI10): the scripts run during this turn, in order. */
  runs?: ScriptRun[];
  /** What the DM did with that plan (sent back with `record`): kept / discarded and which steps. */
  outcome?: { planId: string; action: 'kept' | 'kept-separate' | 'discarded'; steps: number[] } | null;
}

export interface ChatSummaryRow {
  id: string;
  title: string;
  updatedAt: string;
  messages: number;
  appliedPlans: number;
}

export interface StoredChat {
  id: string;
  projectId: string;
  title: string;
  /** UI10: absent on a server older than UI10 = DEFAULT_CHAT_OPTIONS. */
  options?: MapChatOptions;
  messages: StoredChatMessage[];
  createdAt: string;
  updatedAt: string;
}

/** Plan 12 S1: an area of the map the DM pointed at (editor/core/chat/chatArea.ts), image px. */
export interface ChatAreaWire {
  x: number;
  y: number;
  width: number;
  height: number;
  /** 'the territory “Varn”', '12 selected stamps'. */
  label: string;
}

// ------------------------------------------------------------------ editor -> backend

export type ClientMessage =
  /** First message on connect: open this chat (or the newest one of the map; none = a new chat). */
  | { type: 'hello'; chatId?: string | null }
  /** Re-check Claude Code (Retry in W23). */
  | { type: 'status' }
  | {
      type: 'send';
      chatId?: string | null;
      text: string;
      images: WireImage[];
      scope: 'map' | 'visible' | 'selection';
      /** Compact map summary (query.ts keys as text): canvas, layers, theme, counts, place names. */
      summary: string;
      /** The map-chat vocabulary (chatVocabulary.ts) as text: sent with every send; the server puts it
       * in the system prompt of a NEW Claude session only. */
      vocabulary: string;
      /** Settings > Map chat: a model name, or null for Claude Code's own default. */
      model?: string | null;
      /** Plan 12 S1: the map's Protect land switch as it applies now (absent = unknown/off). The
       * server adds "[Protect land: on]" to the turn so Claude does not plan land changes. */
      protectLand?: boolean;
      /** Plan 12 S1 ("point at it"): the DM's selection as a rectangle, image px. Claude keeps every
       * change inside it. */
      area?: ChatAreaWire | null;
    }
  /** Stop the running turn (the Claude Code process is ended; nothing on the map changes). */
  | { type: 'stop' }
  /** The reply to a backend `query` / `validate`. */
  | { type: 'query_result'; requestId: string; ok: boolean; result?: unknown; error?: string }
  | { type: 'new_chat' }
  | { type: 'open_chat'; chatId: string }
  | { type: 'list_chats' }
  | { type: 'delete_chat'; chatId: string }
  /** What the DM did with a plan, stored on that assistant message. */
  | { type: 'record'; chatId: string; planId: string; action: 'kept' | 'kept-separate' | 'discarded'; steps: number[] }
  /** UI10: change the open chat's switches (a chat with no row yet keeps them until its first send). */
  | { type: 'set_options'; chatId: string; options: Partial<MapChatOptions> };

/** UI10: the answer to a `permission` request, sent as `query_result.result`. */
export type PermissionDecision = 'allow' | 'deny' | 'allow-always';

// ------------------------------------------------------------------ backend -> editor

export type ServerMessage =
  | { type: 'status'; status: MapChatStatus }
  /** The open chat (after hello / new_chat / open_chat), whole. */
  | { type: 'chat'; chat: StoredChat }
  | { type: 'chats'; chats: ChatSummaryRow[] }
  /** The user message was stored (with server image ids). */
  | { type: 'user_message'; chatId: string; message: StoredChatMessage }
  /** A turn started: show "Thinking" with this line ("Reading your sketch…", "Planning…"). */
  | { type: 'thinking'; chatId: string; text: string }
  /** Streaming assistant text so far for this turn (the whole text, not a delta). */
  | { type: 'assistant_text'; chatId: string; text: string }
  /** Claude proposed a plan. The editor must reply `validate`-style: the backend also sends a
   * `validate` request for it and waits for the answer before telling Claude. */
  | { type: 'plan'; chatId: string; plan: MapChatPlan }
  /** The backend asks the editor something and waits for `query_result` with the same requestId:
   * `query` = run a READ-ONLY registry command (chatVocabulary.ts READ_ONLY_QUERIES), result = its
   * result; `validate` = check a plan's commands (`registry.check`), result = string[] of problems. */
  | { type: 'query'; requestId: string; name: string; args: Record<string, unknown> }
  | { type: 'validate'; requestId: string; plan: MapChatPlan }
  /** UI10: Claude wants to run a script. Ask the DM (Allow / Deny / Allow python in this chat) and
   * answer with `query_result {ok: true, result: {decision}}`. Nothing runs until then; no answer
   * within 5 minutes = denied. `code` is the script (at most 20k chars, `codeTruncated` if more). */
  | { type: 'permission'; requestId: string; chatId: string; run: ScriptRun; code: string; codeTruncated: boolean }
  /** UI10: a script run started / changed / finished (same runId = replace the card). */
  | { type: 'script_run'; chatId: string; run: ScriptRun }
  /** UI10: the chat's switches as stored (after set_options, or the backend turned allowPython on). */
  | { type: 'options'; chatId: string; options: MapChatOptions }
  /** The turn ended: the assistant message as stored. */
  | { type: 'assistant_message'; chatId: string; message: StoredChatMessage }
  /** The turn ended without a reply (stopped / failed). `status` set when it was a setup problem. */
  | { type: 'turn_error'; chatId: string; message: string; status?: MapChatStatus }
  | { type: 'turn_done'; chatId: string };

/** The WS path, relative to VITE_WS_BASE_URL (which already ends in /ws). */
export function mapChatWsPath(projectId: string): string {
  return `/map-chat/${encodeURIComponent(projectId)}`;
}
