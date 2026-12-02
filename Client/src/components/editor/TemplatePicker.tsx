import { useEffect, useRef, useState } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Chip from '@mui/material/Chip';
import CircularProgress from '@mui/material/CircularProgress';
import IconButton from '@mui/material/IconButton';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import DeleteIcon from '@mui/icons-material/Delete';
import { assetThumbUrl } from '../../api/client';
import { deleteMapTemplate } from '../../api/resources/mapProjects';
import type { TemplateRow } from '../../editor/core/automation/docopsCommands';
import type { MapMode } from '../../editor/core/document/types';
import { listTemplates, onTemplatesChanged } from '../../editor/io/docOps';
import { su } from '../../theme/uiScale';

export type TemplatePick = { kind: 'saved'; id: string; name: string };

const fmt = (w: number, h: number) => `${w.toLocaleString('en-US')} × ${h.toLocaleString('en-US')}`;

/** New map > My templates (Plan 12 S1, P4): the user's own saved templates only (global, any
 * world, both modes unless `mode` is given), as picture cards. The built-in recipes are presets
 * and starting layouts on the New map screen now. Saved templates show their thumbnail. */
export function TemplatePicker({ mode, value, onChange, onCount }: { mode?: MapMode; value: TemplatePick | null; onChange: (pick: TemplatePick | null) => void; onCount?: (n: number) => void }) {
  const [saved, setSaved] = useState<TemplateRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const countRef = useRef(onCount);
  useEffect(() => {
    countRef.current = onCount;
  }, [onCount]);
  useEffect(() => onTemplatesChanged(() => setVersion((v) => v + 1)), []);
  useEffect(() => {
    let live = true;
    setSaved(null);
    listTemplates(mode)
      .then((rows) => {
        if (!live) return;
        setSaved(rows);
        countRef.current?.(rows.length);
      })
      .catch((e: unknown) => {
        if (!live) return;
        setSaved([]);
        setError(e instanceof Error ? e.message : String(e));
      });
    return () => {
      live = false;
    };
  }, [mode, version]);

  const card = (t: TemplateRow) => {
    const pick: TemplatePick = { kind: 'saved', id: t.id, name: t.name };
    const selected = value?.id === t.id;
    const thumb = t.thumbnailAssetId ? assetThumbUrl(t.thumbnailAssetId, 480) : null;
    return (
      <Box
        key={t.id}
        component="button"
        type="button"
        role="radio"
        aria-checked={selected}
        data-testid={`template-saved-${t.id}`}
        onClick={() => onChange(selected ? null : pick)}
        sx={{
          position: 'relative',
          p: 0,
          border: 2,
          borderColor: selected ? 'primary.main' : 'divider',
          borderRadius: 1.5,
          overflow: 'hidden',
          bgcolor: 'background.paper',
          color: 'inherit',
          font: 'inherit',
          textAlign: 'left',
          cursor: 'pointer',
          boxShadow: selected ? 4 : 0,
          transition: 'border-color 120ms, box-shadow 120ms, transform 120ms',
          '&:hover': { borderColor: selected ? 'primary.main' : 'text.secondary', transform: 'translateY(-1px)' },
          '&:hover .tpl-delete': { opacity: 1 },
        }}
      >
        <Box sx={{ height: su(120), bgcolor: 'atlas.parchment', background: thumb ? `center / cover no-repeat url(${thumb})` : undefined }} />
        <Box sx={{ p: 1 }}>
          <Typography variant="subtitle2" noWrap>
            {t.name}
          </Typography>
          <Typography variant="caption" color="text.secondary" sx={{ display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden', minHeight: '2.6em' }}>
            {t.description || `${fmt(t.width, t.height)} px · your template`}
          </Typography>
        </Box>
        <Chip size="small" label={t.mode === 'battlemap' ? 'Battle map' : 'Atlas'} sx={{ position: 'absolute', top: 6, left: 6, bgcolor: 'rgba(0,0,0,0.55)', color: '#fff' }} />
        <Tooltip title="Delete this template">
          <IconButton
            className="tpl-delete"
            size="small"
            component="span"
            aria-label={`Delete template ${t.name}`}
            onClick={(e) => {
              e.stopPropagation();
              void deleteMapTemplate(t.id).then(() => {
                if (value?.id === t.id) onChange(null);
                setVersion((v) => v + 1);
              });
            }}
            sx={{ position: 'absolute', top: 4, right: 4, opacity: 0, bgcolor: 'rgba(0,0,0,0.55)', color: '#fff', '&:hover': { bgcolor: 'rgba(0,0,0,0.8)' } }}
          >
            <DeleteIcon fontSize="small" />
          </IconButton>
        </Tooltip>
      </Box>
    );
  };

  return (
    <Box>
      <Box role="radiogroup" aria-label="Template" sx={{ display: 'grid', gridTemplateColumns: `repeat(auto-fill, minmax(${su(230)}px, 1fr))`, gap: 1.25 }}>
        {saved?.map(card)}
      </Box>
      {saved === null && (
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mt: 1 }}>
          <CircularProgress size={14} />
          <Typography variant="caption" color="text.secondary">
            Loading your templates…
          </Typography>
        </Box>
      )}
      {saved?.length === 0 && !error && (
        <Typography variant="body2" color="text.secondary" sx={{ display: 'block', mt: 1 }}>
          No templates yet. In the editor, Map › Save as template keeps a finished map here to start new ones from.
        </Typography>
      )}
      {error && (
        <Alert severity="warning" sx={{ mt: 1 }}>
          Your templates could not be loaded: {error}
        </Alert>
      )}
    </Box>
  );
}
