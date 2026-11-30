import { useEffect, type ReactNode } from 'react';
import Box from '@mui/material/Box';
import Divider from '@mui/material/Divider';
import IconButton from '@mui/material/IconButton';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import AutoAwesomeIcon from '@mui/icons-material/AutoAwesome';
import CollectionsIcon from '@mui/icons-material/Collections';
import { landLayerId } from '../../editor/core/procgen/applyLandmass';
import { openLandmassWizard } from '../../store/useLandmassWizardStore';
import { toggleAssetBrowser, useAssetBrowserStore } from '../../store/useAssetBrowserStore';
import { categoriesFor, categoryOf, lastToolIn, rememberTool } from '../../editor/core/tools/toolCategories';
import { globeShown, leaveGlobeFor, toolOnGlobe } from '../../editor/core/globe/globeState';
import { useEditorKeymap, withKey } from './editorKeymap';
import { EDITOR_RAIL_WIDTH } from '../../theme/layout';
import { su } from '../../theme/uiScale';
import { useEditor, useEditorVersion } from './EditorContext';
import { CategoryIcon } from './ToolIcon';

/** Left tool rail (Plan/06 §1; regrouped AU7, 2026-11-30). One button per CATEGORY - land, water,
 * paint, symbols, ... - like Wonderdraft's mode bar; the category's own tools sit in a strip at the
 * top of the options panel (EditorToolStrip). Clicking a category returns to the tool last used in
 * it. Hotkeys still pick any tool directly. */
export function EditorToolRail() {
  const editor = useEditor();
  useEditorVersion();
  const keys = useEditorKeymap();
  const cats = categoriesFor(editor);
  const onGlobe = globeShown(editor);
  const assetsOpen = useAssetBrowserStore((s) => s.open);
  const active = editor.activeToolId;
  const activeCat = categoryOf(active, cats);
  // Remember the tool per category however it was picked (strip, hotkey, palette, automation).
  useEffect(() => {
    if (activeCat) rememberTool(editor, activeCat.id, active);
  }, [editor, active, activeCat]);

  return (
    <Box
      component="nav"
      aria-label="Tools"
      data-tour="editor-rail"
      sx={{ width: EDITOR_RAIL_WIDTH, flex: '0 0 auto', minHeight: 0, overflowY: 'auto', overflowX: 'hidden', scrollbarWidth: 'none', '& > *': { flexShrink: 0 }, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 0.5, py: 1, borderRight: 1, borderColor: 'editor.chromeBorder', bgcolor: 'editor.chrome' }}
    >
      {cats.map((cat) => {
        const isActive = activeCat?.id === cat.id;
        const flatOnly = onGlobe && cat.tools.every((id) => !toolOnGlobe(editor.tools.get(id)!));
        const names = cat.tools.map((id) => withKey(editor.tools.get(id)!.label, keys.toolKey(id)));
        return (
          <RailButton
            key={cat.id}
            testId={`toolcat-${cat.id}`}
            label={cat.label}
            active={isActive}
            dim={flatOnly}
            onClick={() => {
              const id = isActive ? active : lastToolIn(editor, cat);
              const tool = editor.tools.get(id)!;
              leaveGlobeFor(editor, tool);
              editor.setTool(id);
            }}
            tip={
              <Box>
                <Typography variant="body2" sx={{ fontWeight: 600 }}>
                  {cat.label}
                </Typography>
                <Typography variant="caption" component="div">
                  {cat.hint}
                </Typography>
                <Typography variant="caption" component="div" sx={{ mt: 0.5, opacity: 0.8 }}>
                  {names.join(' · ')}
                </Typography>
              </Box>
            }
            icon={<CategoryIcon id={cat.id} label={cat.label} />}
          />
        );
      })}
      <Divider flexItem sx={{ my: 0.5 }} />
      <RailButton
        testId="tool-asset-browser"
        label={withKey('Asset browser', keys.keyFor('assets.toggle'))}
        active={false}
        highlight={assetsOpen}
        onClick={toggleAssetBrowser}
        tip={
          <Box>
            <Typography variant="body2" sx={{ fontWeight: 600 }}>
              {withKey('Asset browser', keys.keyFor('assets.toggle'))}
            </Typography>
            <Typography variant="caption">Open or close the stamp and symbol browser.</Typography>
          </Box>
        }
        icon={<CollectionsIcon fontSize="small" />}
      />
      {landLayerId(editor) && (
        <RailButton
          testId="tool-landmass-wizard"
          label={withKey('Landmass wizard', keys.keyFor('landmass.wizard'))}
          active={false}
          onClick={openLandmassWizard}
          tip={
            <Box>
              <Typography variant="body2" sx={{ fontWeight: 600 }}>
                {withKey('Landmass wizard', keys.keyFor('landmass.wizard'))}
              </Typography>
              <Typography variant="caption">Generate a continent, islands or a pangaea from a seed.</Typography>
            </Box>
          }
          icon={<AutoAwesomeIcon fontSize="small" />}
        />
      )}
    </Box>
  );
}

function RailButton({ testId, label, active, highlight, dim, onClick, tip, icon }: { testId: string; label: string; active: boolean; highlight?: boolean; dim?: boolean; onClick: () => void; tip: ReactNode; icon: ReactNode }) {
  return (
    <Tooltip placement="right" title={tip}>
      <IconButton
        aria-label={label}
        aria-pressed={active}
        data-testid={testId}
        data-flat-only={dim || undefined}
        onClick={onClick}
        sx={{
          opacity: dim ? 0.38 : 1,
          width: su(40),
          height: su(40),
          borderRadius: 1.5,
          color: active ? 'primary.contrastText' : highlight ? 'primary.main' : 'text.secondary',
          bgcolor: active ? 'primary.main' : 'transparent',
          '&:hover': { bgcolor: active ? 'primary.dark' : 'action.hover' },
        }}
      >
        {icon}
      </IconButton>
    </Tooltip>
  );
}
