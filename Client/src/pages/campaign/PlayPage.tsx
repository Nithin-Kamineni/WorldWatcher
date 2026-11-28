import { useEffect, useRef, useState } from 'react';
import { Navigate, useSearchParams } from 'react-router-dom';
import { useRouteIds } from '../../routes/useRouteIds';
import { SectionLayout } from '../../components/shell/SectionLayout';
import { SessionRunnerSetupScreen } from '../../components/play/SessionRunnerSetupScreen';
import { SessionRunnerWorkspace } from '../../components/play/SessionRunnerWorkspace';
import { useNoteStore, getNotesForCampaign, getFoldersForCampaign } from '../../store/useNoteStore';
import { usePlayUiStore, getPlayState } from '../../store/usePlayUiStore';
import { useSessionChatStore, getChatsForNote } from '../../store/useSessionChatStore';
import { buildSessionPrepNote, pickDefaultChatId, planAutoStart } from '../../components/play/autoStartSession';
import { RouteFallback } from '../../routes/RouteFallback';
import type { Note } from '../../types/note';

/** The session-runner screen - everything a DM needs on-screen while actually running a
 * session. First asks which session-prep document to run and (optionally) which DM notes chat
 * to use (SessionRunnerSetupScreen), then hands off to the fully layout-editable workspace
 * (SessionRunnerWorkspace) - see usePlayUiStore for the picked session and usePlayLayoutStore/
 * usePlayItemsStore for everything about the workspace's own arrangement. No breadcrumbs here
 * (issues.txt main-page point 1) - "back to setup"/layout controls live in TopBar while a
 * session is active (see TopBar.tsx). */
export function PlayPage() {
  const { worldId, campaignId } = useRouteIds();

  const notes = useNoteStore((s) => s.notes);
  const ensureNotesSeeded = useNoteStore((s) => s.ensureSeeded);
  const byCampaignId = usePlayUiStore((s) => s.byCampaignId);
  const startSession = usePlayUiStore((s) => s.startSession);
  const notesLoaded = useNoteStore((s) => !!campaignId && s.loadedCampaignIds.includes(campaignId));
  const [searchParams, setSearchParams] = useSearchParams();
  /** `?run=1` - set by every "Run" button (useRunCampaign). Run means "put me in a running
   * session", so with none running it starts one with the setup screen's own defaults rather
   * than stopping on that screen (checklist CK2). A plain visit to /play still shows it. */
  const wantsRun = searchParams.get('run') === '1';
  const [autoStarting, setAutoStarting] = useState(false);
  const autoStartedFor = useRef<string | null>(null);

  /** Notes failed to load - Run then falls back to the setup screen (and its own error states)
   * instead of waiting on a progress bar forever. */
  const [notesFailed, setNotesFailed] = useState(false);

  useEffect(() => {
    if (!campaignId) return;
    setNotesFailed(false);
    void ensureNotesSeeded(campaignId).then(() => {
      if (!useNoteStore.getState().loadedCampaignIds.includes(campaignId)) setNotesFailed(true);
    });
  }, [campaignId, ensureNotesSeeded]);

  useEffect(() => {
    if (!wantsRun || !campaignId || !notesLoaded) return;
    // Drop the flag first (replace), so Back or a refresh never re-runs it.
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.delete('run');
        return next;
      },
      { replace: true },
    );
    // Guarded per campaign: StrictMode runs effects twice, and two runs would make two notes.
    if (autoStartedFor.current === campaignId) return;
    autoStartedFor.current = campaignId;

    const noteState = useNoteStore.getState();
    const campaignSessionNotes = sortedSessionNotes(getNotesForCampaign(noteState.notes, campaignId));
    const running = getPlayState(usePlayUiStore.getState().byCampaignId, campaignId).sessionNoteId;
    if (running && campaignSessionNotes.some((n) => n.id === running)) return;

    const plan = planAutoStart(campaignSessionNotes);
    if (plan.kind === 'create') {
      const note = buildSessionPrepNote(campaignId, getFoldersForCampaign(noteState.folders, campaignId), crypto.randomUUID(), new Date());
      noteState.addNote(note);
      startSession(campaignId, note.id, null);
      return;
    }
    // The setup screen would pre-select the note's latest thread, so look its threads up first.
    setAutoStarting(true);
    const chatStore = useSessionChatStore.getState();
    void chatStore
      .fetchChatsForNote(campaignId, plan.noteId)
      .catch(() => undefined)
      .then(() => {
        const chats = getChatsForNote(useSessionChatStore.getState().chats, plan.noteId);
        startSession(campaignId, plan.noteId, pickDefaultChatId(chats));
        setAutoStarting(false);
      });
  }, [wantsRun, campaignId, notesLoaded, setSearchParams, startSession]);

  if (!worldId || !campaignId) return <Navigate to="/dashboard" replace />;

  const campaignNotes = getNotesForCampaign(notes, campaignId);
  const sessionNotes = sortedSessionNotes(campaignNotes);
  // Whiteboards and content trees too, wherever they are filed: a clue board or a faction tree
  // is exactly what a DM wants beside the initiative tracker (N10).
  const switchableNotes = campaignNotes
    .filter((n) => n.kind === 'session_prep' || n.kind === 'narrative' || n.docType !== 'text')
    .sort((a, b) => b.updatedAt - a.updatedAt);

  const playState = getPlayState(byCampaignId, campaignId);
  const sessionNote = sessionNotes.find((n) => n.id === playState.sessionNoteId);

  return (
    <SectionLayout worldId={worldId} campaignId={campaignId} disableContentPadding={!!sessionNote}>
      {/* While Run is starting a session, the setup screen would only flash past. */}
      {((wantsRun && !notesFailed) || autoStarting) && !sessionNote ? (
        <RouteFallback />
      ) : sessionNote ? (
        <SessionRunnerWorkspace
          worldId={worldId}
          campaignId={campaignId}
          sessionNote={sessionNote}
          switchableNotes={switchableNotes}
          chatId={playState.chatId}
        />
      ) : (
        <SessionRunnerSetupScreen
          worldId={worldId}
          campaignId={campaignId}
          sessionNotes={sessionNotes}
          onComplete={(noteId, chatId) => startSession(campaignId, noteId, chatId)}
        />
      )}
    </SectionLayout>
  );
}

function sortedSessionNotes(campaignNotes: Note[]): Note[] {
  return campaignNotes.filter((n) => n.kind === 'session_prep').sort((a, b) => b.updatedAt - a.updatedAt);
}
