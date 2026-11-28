import { describe, expect, it } from 'vitest';
import { buildSessionPrepNote, pickDefaultChatId, planAutoStart } from './autoStartSession';
import type { NoteFolder } from '../../types/note';

function folder(over: Partial<NoteFolder>): NoteFolder {
  return { id: 'f', campaignId: 'c1', parentId: null, name: 'F', isDefault: false, defaultKind: null, createdAt: 0, updatedAt: 0, ...over };
}

describe('planAutoStart', () => {
  it('runs the most recent session note when there is one', () => {
    expect(planAutoStart([{ id: 'newest' }, { id: 'older' }])).toEqual({ kind: 'existing', noteId: 'newest' });
  });

  it('creates a session note in a campaign that has none', () => {
    expect(planAutoStart([])).toEqual({ kind: 'create' });
  });
});

describe('pickDefaultChatId', () => {
  it('picks the most recently touched thread, or none', () => {
    expect(pickDefaultChatId([{ id: 'a', updatedAt: 1 }, { id: 'b', updatedAt: 5 }, { id: 'c', updatedAt: 3 }])).toBe('b');
    expect(pickDefaultChatId([])).toBeNull();
  });
});

describe('buildSessionPrepNote', () => {
  const now = new Date('2026-11-28T12:00:00Z');

  it('files a dated session-prep note in the protected Sessions folder', () => {
    const folders = [folder({ id: 'narr', isDefault: true, defaultKind: 'narrative' }), folder({ id: 'sess', isDefault: true, defaultKind: 'session' })];
    const note = buildSessionPrepNote('c1', folders, 'n1', now);
    expect(note).toMatchObject({ id: 'n1', campaignId: 'c1', folderId: 'sess', kind: 'session_prep', docType: 'text', name: 'Session — 2026-11-28' });
    expect(note.createdAt).toBe(now.getTime());
    expect(note.body.length).toBeGreaterThan(0);
  });

  it('falls back to no folder when the Sessions folder is missing', () => {
    expect(buildSessionPrepNote('c1', [folder({ defaultKind: 'session', isDefault: false })], 'n1', now).folderId).toBeNull();
  });
});
