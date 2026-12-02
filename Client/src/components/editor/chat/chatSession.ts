/** One map chat conversation's state, OUTSIDE React (Plan/11 §5.2): the composer's draft and
 * attachments, the scope and Preview-first switches, the dock's tab and the Activity filter.
 *
 * The dock mounts in a different slot per layout (inspector tab, column, full screen), so it
 * unmounts on every switch; keeping this here is what makes a switch lose nothing. UI9's live
 * chat adds the conversation and a running plan to the same object.
 *
 * One session per map project, kept for the tab's lifetime (a reopened map - a snapshot restore -
 * keeps its draft). No DOM here except the object URLs of attached pictures, created through an
 * injectable factory so node tests can run it. */
import type { ActivitySourceKind } from '../../../editor/core/automation/activityLog';
import { PlanPreview, type PlanGuard, type PlanRunner, type PreviewStatus } from '../../../editor/core/chat/planPreview';
import { blockedReason, createPlanGuard, guardedRunner, requestFor, requestedScopes, type ProtectedScopes, type WritesLookup } from '../../../editor/core/chat/planScope';
import { setChatPreviewBar } from './chatPreviewBus';
import { initialChatState, reduceChat, type ChatLiveState, type ChatLocalEvent } from './chatState';
import type { ChatAreaWire, ClientMessage, MapChatOptions, MapChatPlan, PermissionDecision, ServerMessage, WireImage } from './mapChatProtocol';

/** 'view' = a "Let Claude look" render of the map (no role chips; it is what it is). */
export type AttachmentRole = 'sketch' | 'reference' | 'mood' | 'view';
export const ATTACHMENT_ROLES: ReadonlyArray<{ id: AttachmentRole; label: string; hint: string }> = [
  { id: 'sketch', label: 'Sketch', hint: 'The land shape: the coastline is taken from the drawing' },
  { id: 'reference', label: 'Reference', hint: 'The layout: follow where things are' },
  { id: 'mood', label: 'Mood', hint: 'The palette and feel: theme and colours only' },
];

export type ChatScope = 'map' | 'visible' | 'selection';
export const CHAT_SCOPES: ReadonlyArray<{ id: ChatScope; label: string }> = [
  { id: 'map', label: 'Whole map' },
  { id: 'visible', label: 'Visible area' },
  { id: 'selection', label: 'Selection' },
];

export type DockTab = 'chat' | 'activity';

export const MAX_ATTACHMENTS = 4;
export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);
export const ATTACHMENT_RULE = 'Use PNG, JPEG or WebP up to 10 MB';

export interface ChatAttachment {
  id: string;
  name: string;
  size: number;
  type: string;
  /** An object URL for the thumbnail (revoked on remove). */
  url: string;
  role: AttachmentRole;
  /** The picked file, shrunk at send time. */
  blob?: Blob;
  /** Already wire-ready (a "Let Claude look" render). */
  wire?: Pick<WireImage, 'mediaType' | 'data'>;
}

/** What a live session needs from the page (Plan/11 UI9): the socket, the editor's registry and
 * the DOM helpers. Injected so the session stays testable in node; ChatDock builds the real one. */
export interface ChatClientLike {
  start(): void;
  stop(): void;
  retryNow(): void;
  send(msg: ClientMessage): boolean;
  readonly open: boolean;
}

export interface ChatLink {
  createClient(handlers: { onMessage(msg: ServerMessage): void; onOpen(): void; onClose(): void; onConnecting(): void }): ChatClientLike;
  /** A read-only registry query for the backend (`editor_query`). */
  query(name: string, args: Record<string, unknown>): Promise<unknown>;
  /** A plan's problems ([] = fine). */
  check(plan: MapChatPlan): string[];
  runner(): PlanRunner;
  summary(scope: ChatScope): string;
  vocabulary(): string;
  /** Settings › Map chat (null = Claude Code's own default). */
  model(): string | null;
  /** Shrink an attached picture for the wire (<= 1024 px). */
  shrink(blob: Blob): Promise<Pick<WireImage, 'mediaType' | 'data'>>;
  /** "Let Claude look": a 512 px render of the map. */
  look(): Promise<WireImage>;
  /** Refuse (or allow again) tool presses on the canvas. */
  guard(reason: string | null): void;
  notify(message: string, severity?: 'info' | 'success' | 'warning' | 'error'): void;
  /** Plan 12 S1: what commands write and what is protected right now. Without it plans run
   * unguarded (no effects line, nothing unticked) - the tests' fake links. */
  scope?(): { writesOf: WritesLookup; protectedNow: () => ProtectedScopes };
  /** Plan 12 S1: the Protect land switch as it applies now (sent with each message). */
  protectLand?(): boolean;
  /** Plan 12 S1: the area the editor's selection stands for, or null. */
  area?(): ChatAreaWire | null;
}

/** The plans' outcome as `record` sends it. */
export type PlanOutcomeAction = 'kept' | 'kept-separate' | 'discarded';

export const APPLYING_GUARD = 'Map chat is applying a plan - Stop it or wait';
export const PREVIEWING_GUARD = 'Map chat is previewing a plan - Keep or Discard it first';

/** Why a file can't be attached, or null. Pure. */
export function attachmentProblem(file: { type: string; size: number }, alreadyAttached: number): string | null {
  if (alreadyAttached >= MAX_ATTACHMENTS) return `Up to ${MAX_ATTACHMENTS} pictures per message`;
  if (!IMAGE_TYPES.has(file.type) || file.size > MAX_ATTACHMENT_BYTES) return ATTACHMENT_RULE;
  return null;
}

/** Image files out of a paste / drop / file picker (anything else is ignored, not refused). */
export function imageFiles(list: FileList | null | undefined): File[] {
  return list ? Array.from(list).filter((f) => f.type.startsWith('image/')) : [];
}

/** "1.2 MB", "340 KB". */
export function formatBytes(n: number): string {
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(n / 1024))} KB`;
}

export interface UrlFactory {
  create(file: Blob): string;
  revoke(url: string): void;
}

const browserUrls: UrlFactory = {
  create: (file) => (typeof URL !== 'undefined' && URL.createObjectURL ? URL.createObjectURL(file) : ''),
  revoke: (url) => {
    if (url && typeof URL !== 'undefined' && URL.revokeObjectURL) URL.revokeObjectURL(url);
  },
};

let attachSeq = 0;

/** Identity of a chat area (the chip's ✕ dismisses exactly this one). */
export const areaWireKey = (a: ChatAreaWire): string => `${a.x},${a.y},${a.width},${a.height}|${a.label}`;

export class ChatSession {
  readonly projectId: string;
  private readonly urls: UrlFactory;
  /** The composer's text. Written quietly on every keystroke (the composer owns its own render);
   * `draftEpoch` bumps only when something ELSE replaces it (a suggestion chip), which is the one
   * time the composer must re-read it. */
  draft = '';
  draftEpoch = 0;
  attachments: ChatAttachment[] = [];
  /** The last refused file's reason, shown under the attachments until the next attach. */
  attachError: string | null = null;
  scope: ChatScope = 'map';
  previewFirst = true;
  tab: DockTab = 'chat';
  /** Activity filter: an empty list = every source. */
  activityFilter: ActivitySourceKind[] = [];
  version = 0;
  private listeners = new Set<() => void>();

  constructor(projectId: string, urls: UrlFactory = browserUrls) {
    this.projectId = projectId;
    this.urls = urls;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }

  private changed(): void {
    this.version++;
    for (const l of [...this.listeners]) l();
  }

  /** Typing: no notification (the composer renders its own field). */
  setDraftQuietly(text: string): void {
    this.draft = text;
  }

  /** Replace the draft from outside the composer (a suggestion chip). */
  replaceDraft(text: string): void {
    this.draft = text;
    this.draftEpoch++;
    this.changed();
  }

  /** Attach pictures; returns how many were taken. The first refusal's reason is kept. */
  addFiles(files: ReadonlyArray<File | (Blob & { name: string })>): number {
    let taken = 0;
    let problem: string | null = null;
    const next = [...this.attachments];
    for (const f of files) {
      const why = attachmentProblem(f, next.length);
      if (why) {
        problem ??= why;
        continue;
      }
      next.push({ id: `a${++attachSeq}`, name: f.name || 'pasted image', size: f.size, type: f.type, url: this.urls.create(f), role: next.length ? 'reference' : 'sketch', blob: f });
      taken++;
    }
    this.attachments = next;
    this.attachError = problem;
    this.changed();
    return taken;
  }

  removeAttachment(id: string): void {
    const a = this.attachments.find((x) => x.id === id);
    if (!a) return;
    this.urls.revoke(a.url);
    this.attachments = this.attachments.filter((x) => x.id !== id);
    this.attachError = null;
    this.changed();
  }

  setRole(id: string, role: AttachmentRole): void {
    this.attachments = this.attachments.map((a) => (a.id === id ? { ...a, role } : a));
    this.changed();
  }

  setScope(scope: ChatScope): void {
    this.scope = scope;
    this.changed();
  }

  /** Plan 12 S1: the area the ✕ on the chip dismissed (its key); the next selection shows again. */
  dismissedArea = '';

  /** The area a send attaches: the selection's, unless the DM dismissed that one. */
  currentArea(): ChatAreaWire | null {
    const a = this.link?.area?.() ?? null;
    return a && areaWireKey(a) !== this.dismissedArea ? a : null;
  }

  dismissArea(area: ChatAreaWire): void {
    this.dismissedArea = areaWireKey(area);
    this.changed();
  }

  setPreviewFirst(on: boolean): void {
    this.previewFirst = on;
    this.changed();
  }

  setTab(tab: DockTab): void {
    if (this.tab === tab) return;
    this.tab = tab;
    this.changed();
  }

  setActivityFilter(kinds: ActivitySourceKind[]): void {
    this.activityFilter = kinds;
    this.changed();
  }

  // ------------------------------------------------------------------ live chat (UI9)

  /** The conversation, the Claude Code status and the running turn (chatState.ts). */
  live: ChatLiveState = initialChatState();
  /** Thumbnails of pictures sent from this tab, by server image id (the row keeps names only). */
  thumbs = new Map<string, string>();
  /** Set while "Let Claude look" renders. */
  looking = false;
  private link: ChatLink | null = null;
  private client: ChatClientLike | null = null;
  private readonly previews = new Map<string, PlanPreview>();
  private readonly previewStatus = new Map<string, PreviewStatus>();
  /** Keep as separate steps, remembered from the click to the 'kept' status it leads to. */
  private readonly keepSeparate = new Set<string>();
  /** Preview first off: keep as soon as the preview lands. */
  private readonly autoKeep = new Set<string>();
  private readonly pendingRecords: ClientMessage[] = [];
  /** A reply to a message sent from this tab is awaited (Preview-first-off applies only those). */
  private awaitingReply = false;
  /** Thumbnail urls of the last send, waiting for the server's image ids. */
  private sentThumbs: string[] = [];

  private dispatch(ev: ServerMessage | ChatLocalEvent): void {
    const next = reduceChat(this.live, ev);
    if (next === this.live) return;
    this.live = next;
    this.changed();
  }

  /** Open the socket (the dock mounted). Idempotent per link. */
  connect(link: ChatLink): void {
    if (this.link === link && this.client) return;
    this.disconnect();
    this.link = link;
    this.client = link.createClient({
      onConnecting: () => this.dispatch({ type: '$connecting' }),
      onOpen: () => {
        this.dispatch({ type: '$open' });
        this.client?.send({ type: 'hello', chatId: this.live.chat?.id ?? null });
        while (this.pendingRecords.length && this.client?.open) this.client.send(this.pendingRecords.shift()!);
      },
      onClose: () => this.dispatch({ type: '$closed' }),
      onMessage: (msg) => this.onServer(msg),
    });
    this.client.start();
  }

  /** Close the socket (the dock unmounted). A running preview stays: the canvas bar owns it. */
  disconnect(): void {
    this.client?.stop();
    this.client = null;
    if (this.live.connection !== 'idle') {
      this.live = { ...reduceChat(this.live, { type: '$closed' }), connection: 'idle' };
      this.changed();
    }
  }

  get connected(): boolean {
    return !!this.client?.open;
  }

  private sendMsg(msg: ClientMessage): boolean {
    return !!this.client?.send(msg);
  }

  private onServer(msg: ServerMessage): void {
    if (msg.type === 'query') {
      void this.answerQuery(msg.requestId, msg.name, msg.args);
      return;
    }
    if (msg.type === 'validate') {
      let problems: string[];
      try {
        problems = this.link ? this.link.check(msg.plan) : ['The editor is not ready'];
      } catch (e) {
        problems = [e instanceof Error ? e.message : String(e)];
      }
      this.sendMsg({ type: 'query_result', requestId: msg.requestId, ok: true, result: problems });
      return;
    }
    if (msg.type === 'user_message' && this.sentThumbs.length) {
      (msg.message.images ?? []).forEach((img, i) => {
        const url = this.sentThumbs[i];
        if (url && img.id) this.thumbs.set(img.id, url);
      });
      this.sentThumbs = [];
    }
    this.dispatch(msg);
    if (msg.type === 'assistant_message' || msg.type === 'turn_error' || msg.type === 'turn_done') {
      const auto = this.awaitingReply && !this.previewFirst;
      this.awaitingReply = false;
      if (msg.type === 'assistant_message' && msg.message.plan && auto) this.applyPlan(msg.message.plan, { autoKeep: true });
    }
  }

  private async answerQuery(requestId: string, name: string, args: Record<string, unknown>): Promise<void> {
    try {
      if (!this.link) throw new Error('The editor is not ready');
      const result = await this.link.query(name, args ?? {});
      this.sendMsg({ type: 'query_result', requestId, ok: true, result });
    } catch (e) {
      this.sendMsg({ type: 'query_result', requestId, ok: false, error: e instanceof Error ? e.message : String(e) });
    }
  }

  /** Whether Send has something to send and somewhere to send it. */
  canSend(draft = this.draft): boolean {
    return !!(draft.trim() || this.attachments.length) && !this.live.turn && this.live.connection === 'open' && this.live.status.state === 'ready';
  }

  /** Send the composer's text and pictures (Enter / ➤). Resolves false when nothing was sent. */
  async send(): Promise<boolean> {
    const link = this.link;
    const text = this.draft.trim();
    if (!link || !this.canSend()) return false;
    const attachments = this.attachments;
    this.dispatch({ type: '$sending', chatId: this.live.chat?.id ?? null });
    let images: WireImage[];
    try {
      images = await Promise.all(
        attachments.map(async (a) => {
          const wire = a.wire ?? (a.blob ? await link.shrink(a.blob) : null);
          if (!wire) throw new Error(`Could not read ${a.name}`);
          return { name: a.name, role: a.role, mediaType: wire.mediaType, data: wire.data };
        }),
      );
    } catch (e) {
      this.dispatch({ type: 'turn_error', chatId: this.live.chat?.id ?? '', message: e instanceof Error ? e.message : String(e) });
      return false;
    }
    const area = this.currentArea();
    const msg: ClientMessage = {
      type: 'send',
      chatId: this.live.chat?.id ?? null,
      text,
      images,
      scope: this.scope,
      summary: link.summary(this.scope),
      vocabulary: link.vocabulary(),
      model: link.model(),
      ...(link.protectLand ? { protectLand: link.protectLand() } : {}),
      ...(area ? { area } : {}),
    };
    if (!this.sendMsg(msg)) {
      this.dispatch({ type: 'turn_error', chatId: this.live.chat?.id ?? '', message: "Not connected to WorldWatcher - your message wasn't sent. It is still in the box." });
      return false;
    }
    this.awaitingReply = true;
    // Sent: clear the composer. The thumbnails stay alive for the bubble.
    this.sentThumbs = attachments.map((a) => a.url);
    this.attachments = [];
    this.attachError = null;
    this.replaceDraft('');
    return true;
  }

  /** Stop the running turn (nothing on the map changes). */
  stop(): void {
    this.sendMsg({ type: 'stop' });
  }

  /** Retry in W23: re-check Claude Code (and reconnect now if the socket is down). */
  retry(): void {
    if (!this.client) return;
    if (!this.client.open) this.client.retryNow();
    else {
      this.dispatch({ type: 'status', status: { state: 'checking', message: 'Checking Claude Code on this PC…' } });
      this.sendMsg({ type: 'status' });
    }
  }

  newChat(): void {
    if (this.sendMsg({ type: 'new_chat' })) this.awaitingReply = false;
  }

  openChat(chatId: string): void {
    this.sendMsg({ type: 'open_chat', chatId });
  }

  listChats(): void {
    this.sendMsg({ type: 'list_chats' });
  }

  deleteChat(chatId: string): void {
    if (this.sendMsg({ type: 'delete_chat', chatId })) this.sendMsg({ type: 'list_chats' });
  }

  // ------------------------------------------------------------------ generators (UI10)

  /** Change the open chat's switches (optimistic; the server answers with `options`). False when
   * there is no chat or no socket - nothing changes then. */
  setOptions(options: Partial<MapChatOptions>): boolean {
    const chatId = this.live.chat?.id;
    if (!chatId || !this.sendMsg({ type: 'set_options', chatId, options })) return false;
    this.dispatch({ type: '$options', options });
    return true;
  }

  /** Allow / Deny / "Allow python in this chat" for a pending script run. Nothing runs before this. */
  answerPermission(requestId: string, decision: PermissionDecision): boolean {
    const p = this.live.permission;
    if (!p || p.requestId !== requestId || p.answer) return false;
    if (!this.sendMsg({ type: 'query_result', requestId, ok: true, result: { decision } })) return false;
    this.dispatch({ type: '$answered', requestId, decision });
    if (decision === 'allow-always') this.dispatch({ type: '$options', options: { allowPython: true } });
    return true;
  }

  /** Runs kept with "Save as a generator" in this tab: runId -> the generator's name. */
  readonly savedRuns = new Map<string, string>();

  /** A run was saved as a generator: its card says "Saved as <name>". */
  markSaved(runId: string, name: string): void {
    this.savedRuns.set(runId, name);
    this.changed();
  }

  /** "Let Claude look": attach one small render of the map (role 'view'). */
  async look(): Promise<void> {
    const link = this.link;
    if (!link || this.looking) return;
    if (this.attachments.length >= MAX_ATTACHMENTS) {
      this.attachError = `Up to ${MAX_ATTACHMENTS} pictures per message`;
      this.changed();
      return;
    }
    this.looking = true;
    this.changed();
    try {
      const img = await link.look();
      const url = `data:${img.mediaType};base64,${img.data}`;
      const size = Math.round((img.data.length * 3) / 4);
      this.attachments = [...this.attachments.filter((a) => a.role !== 'view'), { id: `a${++attachSeq}`, name: img.name, size, type: img.mediaType, url, role: 'view', wire: { mediaType: img.mediaType, data: img.data } }];
      this.attachError = null;
    } catch (e) {
      this.attachError = e instanceof Error ? e.message : String(e);
    } finally {
      this.looking = false;
      this.changed();
    }
  }

  // ------------------------------------------------------------------ plans

  /** The local preview of a plan (made on first use; one per planId for the tab's lifetime). */
  previewFor(plan: MapChatPlan): PlanPreview | null {
    let p = this.previews.get(plan.planId);
    if (p) return p;
    if (!this.link) return null;
    let runner = this.link.runner();
    let guard: PlanGuard | null = null;
    const scope = this.link.scope?.();
    if (scope) {
      // Plan 12 S1: what each step writes vs what the DM's message asked for, and what is
      // protected. The runner refuses a protected write whatever the card says.
      const req = requestFor(this.live.chat?.messages ?? [], plan.planId);
      guard = createPlanGuard({ writesOf: scope.writesOf, requested: req ? requestedScopes(req.text, req.images) : 'all', protectedNow: scope.protectedNow });
      runner = guardedRunner(runner, (calls) => blockedReason(calls, scope.writesOf, scope.protectedNow()));
    }
    p = new PlanPreview(plan, runner, { guard });
    this.previews.set(plan.planId, p);
    this.previewStatus.set(plan.planId, p.status);
    const preview = p;
    p.subscribe(() => this.onPreview(plan, preview));
    return p;
  }

  /** The preview that is applying or previewing now, if any (one at a time). */
  activePreview(): PlanPreview | null {
    for (const p of this.previews.values()) if (p.status === 'applying' || p.status === 'previewing') return p;
    return null;
  }

  /** Preview (or, with Preview first off, apply and keep) a plan. */
  applyPlan(plan: MapChatPlan, opts: { autoKeep?: boolean } = {}): void {
    let p = this.previewFor(plan);
    if (!p) return;
    if (p.status === 'discarded' || p.status === 'stopped') {
      // Preview again: a fresh preview of the same plan (the old one is finished).
      this.previews.delete(plan.planId);
      this.keepSeparate.delete(plan.planId);
      p = this.previewFor(plan);
      if (!p) return;
    }
    const busy = this.activePreview();
    if (busy && busy !== p) {
      this.link?.notify('Another map chat plan is still previewing - keep or discard it first', 'warning');
      return;
    }
    if (p.status === 'applying' || p.status === 'previewing') return;
    if (opts.autoKeep ?? !this.previewFirst) this.autoKeep.add(plan.planId);
    p.start();
  }

  keepPlan(plan: MapChatPlan, separate = false): void {
    const p = this.previews.get(plan.planId);
    if (!p || p.status !== 'previewing') return;
    if (separate) this.keepSeparate.add(plan.planId);
    void p.keep(separate ? { separate: true } : undefined);
  }

  discardPlan(plan: MapChatPlan): void {
    const p = this.previews.get(plan.planId);
    if (!p) return;
    void p.discard();
  }

  private onPreview(plan: MapChatPlan, p: PlanPreview): void {
    const prev = this.previewStatus.get(plan.planId);
    const status = p.status;
    this.previewStatus.set(plan.planId, status);
    if (status !== prev) {
      if (status === 'previewing' && this.autoKeep.has(plan.planId)) {
        this.autoKeep.delete(plan.planId);
        void p.keep();
      } else if (status === 'failed' || status === 'stopped' || status === 'discarded') this.autoKeep.delete(plan.planId);
      if (status === 'kept' || status === 'discarded') this.record(plan, p, status === 'discarded' ? 'discarded' : this.keepSeparate.has(plan.planId) ? 'kept-separate' : 'kept');
    }
    this.syncCanvas();
    this.changed();
  }

  private record(plan: MapChatPlan, p: PlanPreview, action: PlanOutcomeAction): void {
    const steps = p
      .steps()
      .filter((s) => s.ticked && s.state !== 'skipped')
      .map((s) => s.index);
    const chatId = this.live.chat?.id;
    this.dispatch({ type: '$outcome', planId: plan.planId, outcome: { planId: plan.planId, action, steps } });
    if (!chatId) return;
    const msg: ClientMessage = { type: 'record', chatId, planId: plan.planId, action, steps };
    if (!this.sendMsg(msg)) this.pendingRecords.push(msg);
  }

  /** The canvas bar and the press guard follow the active preview. */
  private syncCanvas(): void {
    const p = this.activePreview();
    this.link?.guard(p ? (p.status === 'applying' ? APPLYING_GUARD : PREVIEWING_GUARD) : null);
    if (!p) {
      setChatPreviewBar(this.projectId, null);
      return;
    }
    const steps = p.steps();
    const running = steps.findIndex((s) => s.state === 'running');
    const plan = p.plan as MapChatPlan;
    setChatPreviewBar(this.projectId, {
      title: plan.title,
      status: p.status === 'applying' ? 'applying' : 'previewing',
      step: running >= 0 ? running + 1 : steps.filter((s) => s.state === 'done').length,
      total: steps.filter((s) => s.ticked).length,
      keep: () => this.keepPlan(plan),
      discard: () => this.discardPlan(plan),
      stop: () => p.stop(),
    });
  }
}

const sessions = new Map<string, ChatSession>();

/** The session of a map project (made on first use). */
export function chatSessionFor(projectId: string): ChatSession {
  let s = sessions.get(projectId);
  if (!s) {
    s = new ChatSession(projectId);
    sessions.set(projectId, s);
  }
  return s;
}
