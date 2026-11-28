import { useState } from 'react';
import type { DragEvent } from 'react';
import Box from '@mui/material/Box';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import InputAdornment from '@mui/material/InputAdornment';
import IconButton from '@mui/material/IconButton';
import ListItemButton from '@mui/material/ListItemButton';
import ListItemText from '@mui/material/ListItemText';
import ListItemIcon from '@mui/material/ListItemIcon';
import Typography from '@mui/material/Typography';
import SearchIcon from '@mui/icons-material/Search';
import AddIcon from '@mui/icons-material/Add';
import FolderIcon from '@mui/icons-material/Folder';
import FolderOffIcon from '@mui/icons-material/FolderOffOutlined';
import EditIcon from '@mui/icons-material/EditOutlined';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutlined';
import CheckIcon from '@mui/icons-material/Check';
import CloseIcon from '@mui/icons-material/Close';
import type { ArticleFolder } from '../../types/article';
import { isFolderWithin } from '../../store/useArticleStore';
import { su } from '../../theme/uiScale';

/** Drag payloads (native HTML5 drag, the same mechanism as the Play page's pane swap and the
 * map's token drops). An article row/card sets ARTICLE_DRAG_MIME to its id; a folder row sets
 * FOLDER_DRAG_MIME. Custom MIME types so a stray text or file drag is never mistaken for one. */
export const ARTICLE_DRAG_MIME = 'application/x-ww-article';
export const FOLDER_DRAG_MIME = 'application/x-ww-article-folder';

/** Selection value for the "No folder" row - articles whose folderId is null. */
export const UNFILED_FOLDER = 'unfiled';

interface ArticleFolderTreeProps {
  worldId: string;
  folders: ArticleFolder[];
  /** A folder id, UNFILED_FOLDER, or null for "All articles". */
  selectedFolderId: string | null;
  onSelectFolder: (id: string | null) => void;
  search: string;
  onSearchChange: (value: string) => void;
  onAddFolder: (folder: ArticleFolder) => void;
  onRenameFolder: (id: string, name: string) => void;
  onDeleteFolder: (id: string) => void;
  /** Dropping an article on a folder (or on "No folder", as null). */
  onMoveArticle: (articleId: string, folderId: string | null) => void;
  /** Dropping a folder on another folder (or on "No folder" / the FOLDERS heading, as null =
   * top level). The store refuses a move into the folder's own subtree. */
  onMoveFolder: (folderId: string, parentId: string | null) => void;
  /** Articles directly in each folder, keyed by folder id ('' = no folder). */
  counts?: Record<string, number>;
}

/** Custom, user-defined folder tree for the Articles view (distinct from World Manager's
 * static People/Places/Factions/Codex groups): add / rename / delete at any depth, search,
 * and drag-and-drop (F2.3) - drop an article on a folder to file it, drop a folder on another
 * to nest it, drop either on "No folder" to take it back out. */
export function ArticleFolderTree({
  worldId,
  folders,
  selectedFolderId,
  onSelectFolder,
  search,
  onSearchChange,
  onAddFolder,
  onRenameFolder,
  onDeleteFolder,
  onMoveArticle,
  onMoveFolder,
  counts,
}: ArticleFolderTreeProps) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingValue, setEditingValue] = useState('');
  const [addingParentId, setAddingParentId] = useState<string | null | 'root'>(null);
  const [addingValue, setAddingValue] = useState('');
  /** The drop target under the pointer: a folder id, or 'root' for No folder / the heading. */
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  /** The folder being dragged, if it is a folder - drop targets inside its own subtree refuse. */
  const [draggingFolderId, setDraggingFolderId] = useState<string | null>(null);

  const startAdd = (parentId: string | null) => {
    setAddingParentId(parentId ?? 'root');
    setAddingValue('');
  };
  const commitAdd = () => {
    const name = addingValue.trim();
    if (name) {
      onAddFolder({
        id: crypto.randomUUID(),
        worldId,
        parentId: addingParentId === 'root' ? null : addingParentId,
        name,
      });
    }
    setAddingParentId(null);
  };

  const startRename = (folder: ArticleFolder) => {
    setEditingId(folder.id);
    setEditingValue(folder.name);
  };
  const commitRename = () => {
    const name = editingValue.trim();
    if (editingId && name) onRenameFolder(editingId, name);
    setEditingId(null);
  };

  /** Whether a drag can land on `target` (a folder id, or null = top level / no folder). */
  const canDrop = (e: DragEvent, target: string | null): boolean => {
    const types = Array.from(e.dataTransfer.types);
    if (types.includes(ARTICLE_DRAG_MIME)) return true;
    if (!types.includes(FOLDER_DRAG_MIME)) return false;
    // dataTransfer data is unreadable during dragover; the dragged folder comes from state.
    if (!draggingFolderId) return false;
    return target === null || !isFolderWithin(folders, target, draggingFolderId);
  };

  const dropHandlers = (target: string | null) => ({
    onDragOver: (e: DragEvent) => {
      if (!canDrop(e, target)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      setDropTarget(target ?? 'root');
    },
    onDragLeave: () => setDropTarget((cur) => (cur === (target ?? 'root') ? null : cur)),
    onDrop: (e: DragEvent) => {
      e.preventDefault();
      setDropTarget(null);
      const articleId = e.dataTransfer.getData(ARTICLE_DRAG_MIME);
      const folderId = e.dataTransfer.getData(FOLDER_DRAG_MIME);
      if (articleId) onMoveArticle(articleId, target);
      else if (folderId && folderId !== target) onMoveFolder(folderId, target);
      setDraggingFolderId(null);
    },
  });

  const dropHighlight = (target: string | null) =>
    dropTarget === (target ?? 'root') ? { outline: 2, outlineColor: 'primary.main', outlineOffset: -2, bgcolor: 'action.hover' } : {};

  const countLabel = (key: string) => (counts && counts[key] ? counts[key] : null);

  const renderFolder = (folder: ArticleFolder, depth: number, seen: Set<string>) => {
    if (seen.has(folder.id)) return null;
    const nextSeen = new Set(seen).add(folder.id);
    const children = folders.filter((f) => f.parentId === folder.id).sort((a, b) => a.name.localeCompare(b.name));
    const isEditing = editingId === folder.id;
    const count = countLabel(folder.id);

    return (
      <Box key={folder.id}>
        {isEditing ? (
          <Stack direction="row" spacing={0.5} sx={{ pl: depth * 2, alignItems: 'center', py: 0.25 }}>
            <TextField
              size="small"
              autoFocus
              value={editingValue}
              onChange={(e) => setEditingValue(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') commitRename();
                if (e.key === 'Escape') setEditingId(null);
              }}
              fullWidth
            />
            <IconButton size="small" aria-label="Save folder name" onClick={commitRename}>
              <CheckIcon fontSize="small" />
            </IconButton>
            <IconButton size="small" aria-label="Cancel renaming" onClick={() => setEditingId(null)}>
              <CloseIcon fontSize="small" />
            </IconButton>
          </Stack>
        ) : (
          <ListItemButton
            selected={selectedFolderId === folder.id}
            onClick={() => onSelectFolder(folder.id)}
            draggable
            onDragStart={(e) => {
              e.dataTransfer.setData(FOLDER_DRAG_MIME, folder.id);
              e.dataTransfer.effectAllowed = 'move';
              setDraggingFolderId(folder.id);
            }}
            onDragEnd={() => {
              setDraggingFolderId(null);
              setDropTarget(null);
            }}
            {...dropHandlers(folder.id)}
            sx={{ borderRadius: 1.5, py: 0.4, pl: 1 + depth * 2, '& .folder-actions': { opacity: 0 }, '&:hover .folder-actions, &:focus-within .folder-actions': { opacity: 0.7 }, ...dropHighlight(folder.id) }}
          >
            <ListItemIcon sx={{ minWidth: su(28) }}>
              <FolderIcon fontSize="small" />
            </ListItemIcon>
            <ListItemText primary={folder.name} slotProps={{ primary: { variant: 'body2', noWrap: true } }} />
            {count !== null && (
              <Typography variant="caption" color="text.disabled" sx={{ mr: 0.5 }}>
                {count}
              </Typography>
            )}
            <Stack direction="row" className="folder-actions" sx={{ transition: 'opacity 120ms' }}>
              <IconButton size="small" aria-label={`Add a folder inside ${folder.name}`} onClick={(e) => { e.stopPropagation(); startAdd(folder.id); }}>
                <AddIcon sx={{ fontSize: su(14) }} />
              </IconButton>
              <IconButton size="small" aria-label={`Rename folder ${folder.name}`} onClick={(e) => { e.stopPropagation(); startRename(folder); }}>
                <EditIcon sx={{ fontSize: su(14) }} />
              </IconButton>
              <IconButton size="small" aria-label={`Delete folder ${folder.name}`} onClick={(e) => { e.stopPropagation(); onDeleteFolder(folder.id); }}>
                <DeleteOutlineIcon sx={{ fontSize: su(14) }} />
              </IconButton>
            </Stack>
          </ListItemButton>
        )}
        {children.map((child) => renderFolder(child, depth + 1, nextSeen))}
        {addingParentId === folder.id && (
          <Stack direction="row" spacing={0.5} sx={{ pl: (depth + 1) * 2, alignItems: 'center', py: 0.25 }}>
            <TextField
              size="small"
              autoFocus
              placeholder="Folder name"
              value={addingValue}
              onChange={(e) => setAddingValue(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') commitAdd();
                if (e.key === 'Escape') setAddingParentId(null);
              }}
              fullWidth
            />
            <IconButton size="small" aria-label="Create folder" onClick={commitAdd}>
              <CheckIcon fontSize="small" />
            </IconButton>
          </Stack>
        )}
      </Box>
    );
  };

  const q = search.trim().toLowerCase();
  const folderIds = new Set(folders.map((f) => f.id));
  // A search flattens the tree to the matching folders; otherwise roots are folders with no
  // parent, or whose parent is gone (never leave a folder unreachable).
  const rootFolders = (q
    ? folders.filter((f) => f.name.toLowerCase().includes(q))
    : folders.filter((f) => f.parentId === null || !folderIds.has(f.parentId))
  ).sort((a, b) => a.name.localeCompare(b.name));
  const unfiledCount = countLabel('');

  return (
    <Box>
      <TextField
        size="small"
        placeholder="Search folders…"
        value={search}
        onChange={(e) => onSearchChange(e.target.value)}
        fullWidth
        sx={{ mb: 1 }}
        slotProps={{ input: { startAdornment: <InputAdornment position="start"><SearchIcon sx={{ fontSize: su(16) }} /></InputAdornment> } }}
      />

      <Stack direction="row" sx={{ alignItems: 'center', justifyContent: 'space-between', mb: 0.5, borderRadius: 1.5, ...dropHighlight(null) }} {...dropHandlers(null)}>
        <Typography variant="caption" color="text.disabled" sx={{ px: 1 }}>
          FOLDERS
        </Typography>
        <IconButton size="small" aria-label="Add a top-level folder" onClick={() => startAdd(null)}>
          <AddIcon sx={{ fontSize: su(16) }} />
        </IconButton>
      </Stack>

      <ListItemButton selected={selectedFolderId === null} onClick={() => onSelectFolder(null)} sx={{ borderRadius: 1.5, py: 0.4 }}>
        <ListItemText primary="All articles" slotProps={{ primary: { variant: 'body2' } }} />
      </ListItemButton>
      <ListItemButton
        selected={selectedFolderId === UNFILED_FOLDER}
        onClick={() => onSelectFolder(UNFILED_FOLDER)}
        {...dropHandlers(null)}
        sx={{ borderRadius: 1.5, py: 0.4, ...dropHighlight(null) }}
      >
        <ListItemIcon sx={{ minWidth: su(28) }}>
          <FolderOffIcon fontSize="small" />
        </ListItemIcon>
        <ListItemText primary="No folder" slotProps={{ primary: { variant: 'body2' } }} />
        {unfiledCount !== null && (
          <Typography variant="caption" color="text.disabled" sx={{ mr: 0.5 }}>
            {unfiledCount}
          </Typography>
        )}
      </ListItemButton>

      {rootFolders.map((folder) => renderFolder(folder, 0, new Set()))}

      {addingParentId === 'root' && (
        <Stack direction="row" spacing={0.5} sx={{ pl: 1, alignItems: 'center', py: 0.25 }}>
          <TextField
            size="small"
            autoFocus
            placeholder="Folder name"
            value={addingValue}
            onChange={(e) => setAddingValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') commitAdd();
              if (e.key === 'Escape') setAddingParentId(null);
            }}
            fullWidth
          />
          <IconButton size="small" aria-label="Create folder" onClick={commitAdd}>
            <CheckIcon fontSize="small" />
          </IconButton>
        </Stack>
      )}

      <Typography variant="caption" color="text.disabled" sx={{ display: 'block', px: 1, mt: 1 }}>
        Drag an article onto a folder to file it, or a folder onto another to nest it.
      </Typography>
    </Box>
  );
}
