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

export type AttachmentRole = 'sketch' | 'reference' | 'mood';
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
}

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
      next.push({ id: `a${++attachSeq}`, name: f.name || 'pasted image', size: f.size, type: f.type, url: this.urls.create(f), role: next.length ? 'reference' : 'sketch' });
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
