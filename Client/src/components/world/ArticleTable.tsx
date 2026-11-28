import { useState } from 'react';
import Box from '@mui/material/Box';
import Table from '@mui/material/Table';
import TableHead from '@mui/material/TableHead';
import TableBody from '@mui/material/TableBody';
import TableRow from '@mui/material/TableRow';
import TableCell from '@mui/material/TableCell';
import TableSortLabel from '@mui/material/TableSortLabel';
import TableContainer from '@mui/material/TableContainer';
import Paper from '@mui/material/Paper';
import Chip from '@mui/material/Chip';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import IconButton from '@mui/material/IconButton';
import Tooltip from '@mui/material/Tooltip';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import Divider from '@mui/material/Divider';
import EditIcon from '@mui/icons-material/EditOutlined';
import DriveFileMoveIcon from '@mui/icons-material/DriveFileMoveOutlined';
import { articleTemplate, type Article, type ArticleFolder } from '../../types/article';
import { getArticleCategoryIcon } from './articleIcons';
import { ARTICLE_DRAG_MIME } from './ArticleFolderTree';
import { getFolderPath, getFolderTreeOrder } from '../../store/useArticleStore';
import { formatRelativeTime } from '../../utils/formatRelativeTime';
import { su } from '../../theme/uiScale';

type SortKey = 'name' | 'category' | 'folder' | 'updatedAt';

interface ArticleTableProps {
  articles: Article[];
  folders: ArticleFolder[];
  onOpen: (articleId: string) => void;
  /** Enables "Move to folder" on every row, and makes rows draggable onto ArticleFolderTree
   * (F2.3). Omitted, the table is read-only as before. */
  onMoveToFolder?: (articleId: string, folderId: string | null) => void;
}

export function ArticleTable({ articles, folders, onOpen, onMoveToFolder }: ArticleTableProps) {
  const [sortKey, setSortKey] = useState<SortKey>('updatedAt');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  const [moveMenu, setMoveMenu] = useState<{ anchor: HTMLElement; article: Article } | null>(null);

  const folderName = (id: string | null) => (id && folders.some((f) => f.id === id) ? getFolderPath(folders, id) : '—');
  const moveTo = (folderId: string | null) => {
    if (moveMenu && onMoveToFolder && moveMenu.article.folderId !== folderId) onMoveToFolder(moveMenu.article.id, folderId);
    setMoveMenu(null);
  };

  const sorted = [...articles].sort((a, b) => {
    let cmp = 0;
    if (sortKey === 'name') cmp = a.name.localeCompare(b.name);
    else if (sortKey === 'category') cmp = articleTemplate(a.category).label.localeCompare(articleTemplate(b.category).label);
    else if (sortKey === 'folder') cmp = folderName(a.folderId).localeCompare(folderName(b.folderId));
    else cmp = a.updatedAt - b.updatedAt;
    return sortDir === 'asc' ? cmp : -cmp;
  });

  const toggleSort = (key: SortKey) => {
    if (sortKey === key) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortKey(key);
      setSortDir('asc');
    }
  };

  const headCell = (key: SortKey, label: string) => (
    <TableCell>
      <TableSortLabel active={sortKey === key} direction={sortKey === key ? sortDir : 'asc'} onClick={() => toggleSort(key)}>
        {label}
      </TableSortLabel>
    </TableCell>
  );

  return (
    <Box>
      {sorted.length === 0 ? (
        <Typography variant="body2" color="text.secondary">
          No articles here yet.
        </Typography>
      ) : (
        <TableContainer component={Paper} variant="outlined" sx={{ borderRadius: 2 }}>
          <Table size="small">
            <TableHead>
              <TableRow>
                {headCell('name', 'Name')}
                {headCell('category', 'Type')}
                {headCell('folder', 'Folder')}
                <TableCell>Tags</TableCell>
                {headCell('updatedAt', 'Updated')}
                <TableCell align="right" />
              </TableRow>
            </TableHead>
            <TableBody>
              {sorted.map((article) => {
                const template = articleTemplate(article.category);
                return (
                  <TableRow
                    key={article.id}
                    hover
                    sx={{ cursor: 'pointer' }}
                    onClick={() => onOpen(article.id)}
                    draggable={!!onMoveToFolder}
                    onDragStart={(e) => {
                      e.dataTransfer.setData(ARTICLE_DRAG_MIME, article.id);
                      e.dataTransfer.effectAllowed = 'move';
                    }}
                  >
                    <TableCell sx={{ fontWeight: 600 }}>{article.name}</TableCell>
                    <TableCell>
                      <Stack direction="row" spacing={0.75} sx={{ alignItems: 'center' }}>
                        <Box sx={{ display: 'flex', fontSize: su(16) }}>{getArticleCategoryIcon(template.icon)}</Box>
                        {template.label}
                      </Stack>
                    </TableCell>
                    <TableCell>{folderName(article.folderId)}</TableCell>
                    <TableCell>
                      <Stack direction="row" spacing={0.5} sx={{ flexWrap: 'wrap', gap: 0.5 }}>
                        {article.tags.slice(0, 3).map((tag) => (
                          <Chip key={tag} label={tag} size="small" sx={{ height: su(18), fontSize: su(10) }} />
                        ))}
                      </Stack>
                    </TableCell>
                    <TableCell>{formatRelativeTime(article.updatedAt)}</TableCell>
                    <TableCell align="right" sx={{ whiteSpace: 'nowrap' }}>
                      {onMoveToFolder && (
                        <Tooltip title="Move to folder">
                          <IconButton
                            size="small"
                            aria-label={`Move ${article.name} to a folder`}
                            onClick={(e) => { e.stopPropagation(); setMoveMenu({ anchor: e.currentTarget, article }); }}
                          >
                            <DriveFileMoveIcon fontSize="small" />
                          </IconButton>
                        </Tooltip>
                      )}
                      <IconButton aria-label="Edit" size="small" onClick={(e) => { e.stopPropagation(); onOpen(article.id); }}>
                        <EditIcon fontSize="small" />
                      </IconButton>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </TableContainer>
      )}
      <Menu anchorEl={moveMenu?.anchor} open={moveMenu !== null} onClose={() => setMoveMenu(null)}>
        <MenuItem selected={moveMenu?.article.folderId === null} onClick={() => moveTo(null)}>
          (no folder)
        </MenuItem>
        {folders.length > 0 && <Divider />}
        {getFolderTreeOrder(folders).map(({ folder, depth }) => (
          <MenuItem key={folder.id} selected={moveMenu?.article.folderId === folder.id} onClick={() => moveTo(folder.id)} sx={{ pl: 2 + depth * 2 }}>
            {folder.name}
          </MenuItem>
        ))}
      </Menu>
    </Box>
  );
}
