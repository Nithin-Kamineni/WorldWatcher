import { useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import List from '@mui/material/List';
import ListItemButton from '@mui/material/ListItemButton';
import ListItemIcon from '@mui/material/ListItemIcon';
import ListItemText from '@mui/material/ListItemText';
import Paper from '@mui/material/Paper';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import AddIcon from '@mui/icons-material/Add';
import RouteIcon from '@mui/icons-material/Route';
import AccountTreeIcon from '@mui/icons-material/AccountTreeOutlined';
import { useNoteStore } from '../../store/useNoteStore';
import { PLOT_OUTLINE_TAG, seedPlotOutline, type TreeCanvas } from '../../types/noteCanvas';
import type { Note } from '../../types/note';
import { formatRelativeTime } from '../../utils/formatRelativeTime';
import { su } from '../../theme/uiScale';
import { notePath } from '../../routes/paths';

/** The Notes page's Plots tab (checklist F2.1): the campaign's story outlines - Acts, Chapters
 * and Scenes - as tree notes tagged `plot`. Built on the tree document type rather than a new
 * subsystem, so an outline gets the tree editor (add, drag, auto-arrange, undo, keyboard), saving,
 * search and edit history for free, and still shows up in Folders like any other note. */
export function PlotOutlinesSection({ worldId, campaignId }: { worldId: string; campaignId: string }) {
  const navigate = useNavigate();
  const allNotes = useNoteStore((s) => s.notes);
  const ensureSeeded = useNoteStore((s) => s.ensureSeeded);
  const addNote = useNoteStore((s) => s.addNote);

  useEffect(() => {
    void ensureSeeded(campaignId);
  }, [campaignId, ensureSeeded]);

  const outlines = allNotes
    .filter((n) => n.campaignId === campaignId && n.docType === 'tree' && n.tags.includes(PLOT_OUTLINE_TAG))
    .sort((a, b) => b.updatedAt - a.updatedAt);

  const open = (noteId: string) => navigate(notePath(worldId, campaignId, noteId));

  const create = () => {
    const name = outlines.length === 0 ? 'Main plot' : `Plot ${outlines.length + 1}`;
    const now = Date.now();
    const note: Note = {
      id: crypto.randomUUID(),
      campaignId,
      folderId: null,
      name,
      kind: null,
      docType: 'tree',
      body: '',
      canvas: seedPlotOutline(name),
      tags: [PLOT_OUTLINE_TAG],
      createdAt: now,
      updatedAt: now,
    };
    addNote(note);
    open(note.id);
  };

  const sceneCount = (note: Note) => {
    const canvas = note.canvas as TreeCanvas | null;
    return canvas?.nodes.filter((n) => /^scene\b/i.test(n.subtitle) || /^scene\b/i.test(n.title)).length ?? 0;
  };

  return (
    <Stack spacing={2}>
      <Stack direction="row" spacing={2} sx={{ alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap' }}>
        <Box sx={{ maxWidth: su(640) }}>
          <Typography variant="h6" sx={{ fontWeight: 700 }}>
            Plot outlines
          </Typography>
          <Typography variant="body2" color="text.secondary">
            Break the story into Acts, Chapters and Scenes. Each new scene starts with Goal, Hook, Stakes and Beats.
          </Typography>
        </Box>
        <Button variant="contained" startIcon={<AddIcon />} onClick={create}>
          New plot outline
        </Button>
      </Stack>

      {outlines.length === 0 ? (
        <Paper variant="outlined" sx={{ p: 4, textAlign: 'center', borderStyle: 'dashed' }}>
          <RouteIcon sx={{ fontSize: su(48), color: 'text.disabled', mb: 1 }} />
          <Typography variant="body2" color="text.secondary">
            No plot outlines yet. Start one and it opens with Act 1, Chapter 1 and Scene 1 ready to grow.
          </Typography>
        </Paper>
      ) : (
        <Paper variant="outlined">
          <List disablePadding>
            {outlines.map((note) => {
              const scenes = sceneCount(note);
              return (
                <ListItemButton key={note.id} onClick={() => open(note.id)} divider>
                  <ListItemIcon sx={{ minWidth: su(40) }}>
                    <AccountTreeIcon color="primary" />
                  </ListItemIcon>
                  <ListItemText
                    primary={note.name}
                    secondary={`${scenes} scene${scenes === 1 ? '' : 's'} · edited ${formatRelativeTime(note.updatedAt)}`}
                  />
                </ListItemButton>
              );
            })}
          </List>
        </Paper>
      )}
    </Stack>
  );
}
