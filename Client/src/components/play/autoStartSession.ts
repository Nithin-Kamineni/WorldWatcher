import { SESSION_TEMPLATES } from '../../types/noteTemplates';
import type { Note, NoteFolder } from '../../types/note';
import type { SessionChat } from '../../types/sessionChat';

/** The session-prep note "Create a session note" makes: named for today, filed in the
 * campaign's protected Sessions folder, body from the first session template. Shared by the
 * setup screen's button and Run's auto-start, so both make the same note. */
export function buildSessionPrepNote(campaignId: string, campaignFolders: readonly NoteFolder[], id: string, now: Date): Note {
  const targetFolder = campaignFolders.find((f) => f.isDefault && f.defaultKind === 'session');
  const name = `Session — ${now.toISOString().slice(0, 10)}`;
  const ts = now.getTime();
  return {
    id,
    campaignId,
    folderId: targetFolder?.id ?? null,
    name,
    kind: 'session_prep',
    docType: 'text',
    body: SESSION_TEMPLATES[0].build(name),
    canvas: null,
    tags: [],
    createdAt: ts,
    updatedAt: ts,
  };
}

export type AutoStartPlan = { kind: 'existing'; noteId: string } | { kind: 'create' };

/** What "Run" starts when no session is running (checklist CK2): exactly what the setup screen
 * would have pre-selected - the most recently updated session-prep note - or, in a campaign
 * with none, a fresh one, which is what that screen's only button does. `sessionNotes` must
 * already be sorted most recent first, as the Play page sorts them. */
export function planAutoStart(sessionNotes: readonly Pick<Note, 'id'>[]): AutoStartPlan {
  return sessionNotes.length > 0 ? { kind: 'existing', noteId: sessionNotes[0].id } : { kind: 'create' };
}

/** The setup screen's default notes thread: the note's most recently touched chat, or none. */
export function pickDefaultChatId(chatsForNote: readonly Pick<SessionChat, 'id' | 'updatedAt'>[]): string | null {
  let best: Pick<SessionChat, 'id' | 'updatedAt'> | null = null;
  for (const chat of chatsForNote) if (!best || chat.updatedAt > best.updatedAt) best = chat;
  return best?.id ?? null;
}
