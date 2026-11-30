import { useEffect, useState } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Chip from '@mui/material/Chip';
import CircularProgress from '@mui/material/CircularProgress';
import IconButton from '@mui/material/IconButton';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import AutoAwesomeIcon from '@mui/icons-material/AutoAwesome';
import DeleteIcon from '@mui/icons-material/Delete';
import { assetThumbUrl } from '../../api/client';
import { deleteMapTemplate } from '../../api/resources/mapProjects';
import type { TemplateRow } from '../../editor/core/automation/docopsCommands';
import type { MapMode } from '../../editor/core/document/types';
import { BUILTIN_TEMPLATES } from '../../editor/core/templates/builtins';
import { listTemplates, onTemplatesChanged } from '../../editor/io/docOps';
import { su } from '../../theme/uiScale';

export type TemplatePick = { kind: 'builtin'; id: string; name: string } | { kind: 'saved'; id: string; name: string };

const fmt = (w: number, h: number) => `${w.toLocaleString('en-US')} × ${h.toLocaleString('en-US')}`;

/** New map > From template (Phase 9): the 4 built-ins for this mode, then the user's own templates
 * (global, any world), as picture cards. Saved templates show their thumbnail when they have one. */
export function TemplatePicker({ mode, value, onChange }: { mode: MapMode; value: TemplatePick | null; onChange: (pick: TemplatePick | null) => void }) {
  const [saved, setSaved] = useState<TemplateRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  useEffect(() => onTemplatesChanged(() => setVersion((v) => v + 1)), []);
  useEffect(() => {
    let live = true;
    setSaved(null);
    listTemplates(mode)
      .then((rows) => live && setSaved(rows))
      .catch((e: unknown) => {
        if (!live) return;
        setSaved([]);
        setError(e instanceof Error ? e.message : String(e));
      });
    return () => {
      live = false;
    };
  }, [mode, version]);

  const builtins = BUILTIN_TEMPLATES.filter((t) => t.mode === mode);
  const card = (key: string, pick: TemplatePick, title: string, sub: string, art: { swatch?: string; thumb?: string | null }, badge?: string, onDelete?: () => void) => {
    const selected = value?.kind === pick.kind && value.id === pick.id;
    return (
      <Box
        key={key}
        component="button"
        type="button"
        role="radio"
        aria-checked={selected}
        data-testid={`template-${pick.kind}-${pick.id}`}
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
        <Box sx={{ height: su(120), background: art.thumb ? `center / cover no-repeat url(${art.thumb})` : art.swatch ?? 'linear-gradient(135deg, #556 0%, #889 100%)' }} />
        <Box sx={{ p: 1 }}>
          <Typography variant="subtitle2" noWrap>
            {title}
          </Typography>
          <Typography variant="caption" color="text.secondary" sx={{ display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden', minHeight: '2.6em' }}>
            {sub}
          </Typography>
        </Box>
        {badge && <Chip size="small" icon={<AutoAwesomeIcon />} label={badge} sx={{ position: 'absolute', top: 6, left: 6, bgcolor: 'rgba(0,0,0,0.55)', color: '#fff', '& .MuiChip-icon': { color: '#ffd666' } }} />}
        {onDelete && (
          <Tooltip title="Delete this template">
            <IconButton
              className="tpl-delete"
              size="small"
              component="span"
              aria-label={`Delete template ${title}`}
              onClick={(e) => {
                e.stopPropagation();
                onDelete();
              }}
              sx={{ position: 'absolute', top: 4, right: 4, opacity: 0, bgcolor: 'rgba(0,0,0,0.55)', color: '#fff', '&:hover': { bgcolor: 'rgba(0,0,0,0.8)' } }}
            >
              <DeleteIcon fontSize="small" />
            </IconButton>
          </Tooltip>
        )}
      </Box>
    );
  };

  return (
    <Box>
      <Box role="radiogroup" aria-label="Template" sx={{ display: 'grid', gridTemplateColumns: `repeat(auto-fill, minmax(${su(230)}px, 1fr))`, gap: 1.25 }}>
        {builtins.map((t) => card(t.id, { kind: 'builtin', id: t.id, name: t.name }, t.name, t.description, { swatch: t.swatch }, 'Built-in'))}
        {saved?.map((t) =>
          card(t.id, { kind: 'saved', id: t.id, name: t.name }, t.name, t.description || `${fmt(t.width, t.height)} px · your template`, { thumb: t.thumbnailAssetId ? assetThumbUrl(t.thumbnailAssetId, 480) : null }, undefined, () => {
            void deleteMapTemplate(t.id).then(() => {
              if (value?.id === t.id) onChange(null);
              setVersion((v) => v + 1);
            });
          }),
        )}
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
        <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 1 }}>
          Your own templates show up here - in the editor, Map › Save as template.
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
