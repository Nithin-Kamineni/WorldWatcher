import FormControlLabel from '@mui/material/FormControlLabel';
import Switch from '@mui/material/Switch';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import { pathBlocksSight, shapeBlocksSight, type PathItem, type ShapeItem } from '../../editor/core/document/vector';
import { setBlocksSight } from '../../editor/core/battle/autoWalls';
import { useEditor } from './EditorContext';

/** Phase 7: "Blocks sight" for the selected path / shape on a battlemap - what "Auto-walls from
 * map" (the wall tool's options) turns into wall candidates. On by default for the wall and cliff
 * styles. One undo step per toggle. Renders nothing on an atlas or with nothing selected. */
export function BlocksSightSwitch({ coll, item }: { coll: 'paths' | 'shapes'; item: PathItem | ShapeItem | null | undefined }) {
  const editor = useEditor();
  if (editor.doc.mode !== 'battlemap' || !item) return null;
  const on = coll === 'paths' ? pathBlocksSight(item as PathItem) : shapeBlocksSight(item as ShapeItem);
  return (
    <Tooltip title="Auto-walls (wall tool, W) makes walls along it. On by default for stone walls and cliff edges." placement="left">
      <FormControlLabel
        control={<Switch size="small" checked={on} onChange={(e) => void setBlocksSight(editor, coll, item.id, e.target.checked)} slotProps={{ input: { 'aria-label': 'Blocks sight' } }} data-testid={`${coll}-blocks-sight`} />}
        label={<Typography variant="caption">Blocks sight</Typography>}
      />
    </Tooltip>
  );
}
