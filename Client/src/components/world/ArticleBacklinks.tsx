import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import Box from '@mui/material/Box';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import ButtonBase from '@mui/material/ButtonBase';
import Skeleton from '@mui/material/Skeleton';
import NoteIcon from '@mui/icons-material/StickyNote2Outlined';
import ChatIcon from '@mui/icons-material/ChatBubbleOutlineOutlined';
import { listArticleBacklinks } from '../../api/resources/articles';
import { apiArticleBacklinkToBacklink } from '../../api/adapters';
import { articleTemplate, type ArticleBacklink, type ArticleCategory } from '../../types/article';
import { getArticleCategoryIcon } from './articleIcons';
import { formatRelativeTime } from '../../utils/formatRelativeTime';
import { su } from '../../theme/uiScale';
import { articlePath, campaignPath, notePath } from '../../routes/paths';

interface ArticleBacklinksProps {
  worldId: string;
  articleId: string;
  /** Refetch trigger - the article's linked entity (type:id), since relinking it changes what
   * counts as a mention of it. Not updatedAt: a canvas article saves every few hundred ms. */
  linkKey: string;
}

/** The article page's "Linked" panel (F2.4): every article, note and session chat in the
 * world whose body @-mentions this article - as a place, or through the NPC / creature /
 * spell / faction it documents. Fetched from the server (GET /articles/{id}/backlinks)
 * because notes and chats are campaign-scoped and are not in memory on a world page. */
export function ArticleBacklinks({ worldId, articleId, linkKey }: ArticleBacklinksProps) {
  const navigate = useNavigate();
  const [links, setLinks] = useState<ArticleBacklink[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setFailed(false);
    listArticleBacklinks(articleId)
      .then((rows) => {
        if (!cancelled) setLinks(rows.map(apiArticleBacklinkToBacklink));
      })
      .catch(() => {
        if (!cancelled) {
          setLinks([]);
          setFailed(true);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [articleId, linkKey]);

  const open = (link: ArticleBacklink) => {
    const returnTo = encodeURIComponent(articlePath(worldId, articleId));
    if (link.kind === 'article') navigate(articlePath(worldId, link.id, `?returnTo=${returnTo}`));
    else if (link.kind === 'note' && link.campaignId) navigate(notePath(worldId, link.campaignId, link.id));
    else if (link.kind === 'chat' && link.campaignId) navigate(campaignPath(worldId, link.campaignId, '/play'));
  };

  const iconFor = (link: ArticleBacklink) => {
    if (link.kind === 'note') return <NoteIcon />;
    if (link.kind === 'chat') return <ChatIcon />;
    const template = articleTemplate(link.category as ArticleCategory);
    return getArticleCategoryIcon(template?.icon ?? '');
  };

  const kindLabel = (link: ArticleBacklink) => {
    if (link.kind === 'note') return 'Note';
    if (link.kind === 'chat') return link.count && link.count > 1 ? `Session chat · ${link.count} mentions` : 'Session chat';
    return articleTemplate(link.category as ArticleCategory)?.label ?? 'Article';
  };

  if (links === null) {
    return (
      <Stack spacing={0.75} sx={{ mt: 0.5 }}>
        <Skeleton variant="rounded" height={su(40)} />
        <Skeleton variant="rounded" height={su(40)} />
      </Stack>
    );
  }

  if (links.length === 0) {
    return (
      <Typography variant="body2" color="text.secondary">
        {failed ? "Couldn't load what links here." : 'Nothing mentions this yet. @-mention it from a note, a chat or another article.'}
      </Typography>
    );
  }

  return (
    <Stack spacing={0.5} sx={{ mt: 0.5 }}>
      {links.map((link) => (
        <ButtonBase
          key={`${link.kind}-${link.id}`}
          onClick={() => open(link)}
          sx={{
            display: 'flex',
            alignItems: 'flex-start',
            gap: 1,
            p: 0.75,
            borderRadius: 1.5,
            textAlign: 'left',
            justifyContent: 'flex-start',
            '&:hover': { bgcolor: 'action.hover' },
          }}
        >
          <Box sx={{ display: 'flex', color: 'text.secondary', pt: 0.25, '& svg': { fontSize: su(18) } }}>{iconFor(link)}</Box>
          <Box sx={{ minWidth: 0, flexGrow: 1 }}>
            <Typography variant="body2" noWrap sx={{ fontWeight: 600 }}>
              {link.name}
            </Typography>
            <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>
              {kindLabel(link)} · {formatRelativeTime(link.updatedAt)}
            </Typography>
            {link.snippet && (
              <Typography
                variant="caption"
                color="text.secondary"
                sx={{ display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden', fontStyle: 'italic' }}
              >
                {link.snippet}
              </Typography>
            )}
          </Box>
        </ButtonBase>
      ))}
    </Stack>
  );
}
