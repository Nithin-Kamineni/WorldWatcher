import { useEffect, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import IconButton from '@mui/material/IconButton';
import ListSubheader from '@mui/material/ListSubheader';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import Stack from '@mui/material/Stack';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import AddIcon from '@mui/icons-material/Add';
import type { Layer } from '../../editor/core/document/types';
import { MATERIALS, MAX_MATERIALS, getMaterial, type MaterialDef } from '../../editor/core/paint/materials';
import { ensureMaterialSlot, materialsOf, setLayerMaterials, texturePaintLayer } from '../../editor/core/paint/texturePaintActions';
import { TEXTURE_BRUSH_ID } from '../../editor/core/tools/textureTools';
import { loadMaterialBitmap } from '../../editor/render/materialTextures';
import { su } from '../../theme/uiScale';
import { useEditor } from './EditorContext';
import { ToolField } from './ToolFields';

/** Texture brush extras (Plan/03 §5): soft / hard tip presets and the material picker for the
 * active texture layer. The picked material is a SLOT of the layer (its `material` option).
 *
 * Plan/11 UI2: the material slots are an essential ('materials'); the soft/hard preset shares the
 * 'tip' id with the custom-tip picker EditorToolOptions renders, so the two sit together under
 * More rather than counting twice. */
export function TexturePaintOptions({ toolId }: { toolId: string }) {
  const editor = useEditor();
  const layer = texturePaintLayer(editor);
  const o = editor.toolOptions(toolId);
  const hard = o.hardness >= 0.8;
  return (
    <Box sx={{ mt: 1 }} data-testid="texture-options">
      <ToolField id="tip">
        <Stack direction="row" sx={{ alignItems: 'center', gap: 1 }}>
          <Typography variant="caption">Tip</Typography>
          <ToggleButtonGroup
            size="small"
            exclusive
            value={hard ? 'hard' : 'soft'}
            onChange={(_, v: 'soft' | 'hard' | null) => v && editor.setToolOptions(toolId, { hardness: v === 'hard' ? 0.95 : 0.3 })}
          >
            <ToggleButton value="soft" sx={{ py: 0, px: 1, fontSize: 'caption.fontSize' }}>
              Soft
            </ToggleButton>
            <ToggleButton value="hard" sx={{ py: 0, px: 1, fontSize: 'caption.fontSize' }}>
              Hard
            </ToggleButton>
          </ToggleButtonGroup>
        </Stack>
      </ToolField>
      {toolId === TEXTURE_BRUSH_ID && (
        <ToolField id="materials">
          {layer ? (
            <MaterialPicker layer={layer} selected={Math.round(o.material ?? 0)} onPick={(slot) => editor.setToolOptions(toolId, { material: slot })} />
          ) : (
            <Typography variant="caption" color="text.secondary" component="div" sx={{ mt: 1 }}>
              Add a texture paint layer to paint materials.
            </Typography>
          )}
        </ToolField>
      )}
    </Box>
  );
}

/** The material list on an active texture layer's row: clicking a swatch picks the texture brush
 * with that material. */
export function LayerMaterials({ layer }: { layer: Layer }) {
  const editor = useEditor();
  const brushOn = editor.activeToolId === TEXTURE_BRUSH_ID;
  const selected = brushOn ? Math.round(editor.toolOptions(TEXTURE_BRUSH_ID).material ?? 0) : null;
  return (
    <Box sx={{ px: 1, pb: 0.5 }} onClick={(e) => e.stopPropagation()} data-testid={`layer-materials-${layer.id}`}>
      <MaterialPicker
        layer={layer}
        selected={selected}
        onPick={(slot) => {
          editor.setTool(TEXTURE_BRUSH_ID);
          editor.setToolOptions(TEXTURE_BRUSH_ID, { material: slot });
        }}
      />
    </Box>
  );
}

/** A texture layer's material slots as swatches, plus "add from the library". Right-click a
 * swatch to swap its material (the painted weights stay; they show the new material). Used by
 * the tool options and the layer panel. */
export function MaterialPicker({ layer, selected, onPick }: { layer: Layer; selected: number | null; onPick: (slot: number) => void }) {
  const editor = useEditor();
  const list = materialsOf(editor, layer);
  const [menu, setMenu] = useState<{ el: HTMLElement; replace: number | null } | null>(null);
  const choose = async (def: MaterialDef) => {
    const target = menu;
    setMenu(null);
    if (!target) return;
    if (target.replace === null) {
      const slot = await ensureMaterialSlot(editor, layer.id, def.id);
      if (slot >= 0) onPick(slot);
    } else {
      const next = [...list];
      next[target.replace] = def.id;
      await setLayerMaterials(editor, layer.id, next);
    }
  };
  const groups = [...new Set(MATERIALS.map((m) => m.group))];
  return (
    <Box sx={{ mt: 1 }} data-testid="material-picker">
      <Typography variant="caption" component="div">
        Material{selected !== null && list[selected] ? `: ${getMaterial(list[selected])?.name ?? list[selected]}` : ''}
      </Typography>
      <Stack direction="row" sx={{ flexWrap: 'wrap', gap: 0.5, mt: 0.5 }}>
        {list.map((id, slot) => (
          <Tooltip key={slot} title={`${getMaterial(id)?.name ?? id} - right-click to swap`}>
            <Box
              component="button"
              type="button"
              aria-label={`Material ${slot + 1}: ${getMaterial(id)?.name ?? id}`}
              aria-pressed={selected === slot}
              data-testid={`material-slot-${slot}`}
              onClick={(e: React.MouseEvent) => (e.stopPropagation(), onPick(slot))}
              onContextMenu={(e: React.MouseEvent<HTMLElement>) => {
                e.preventDefault();
                e.stopPropagation();
                setMenu({ el: e.currentTarget, replace: slot });
              }}
              sx={{
                p: 0,
                width: su(30),
                height: su(30),
                borderRadius: 0.5,
                cursor: 'pointer',
                border: 2,
                borderColor: selected === slot ? 'primary.main' : 'transparent',
                outline: '1px solid',
                outlineColor: 'divider',
                overflow: 'hidden',
                bgcolor: 'transparent',
              }}
            >
              <MaterialSwatch id={id} />
            </Box>
          </Tooltip>
        ))}
        {list.length < MAX_MATERIALS && (
          <Tooltip title="Add a material from the library">
            <IconButton size="small" aria-label="Add material" onClick={(e) => (e.stopPropagation(), setMenu({ el: e.currentTarget, replace: null }))} sx={{ width: su(30), height: su(30) }}>
              <AddIcon fontSize="small" />
            </IconButton>
          </Tooltip>
        )}
      </Stack>
      <Menu anchorEl={menu?.el ?? null} open={!!menu} onClose={() => setMenu(null)} onClick={(e) => e.stopPropagation()}>
        {groups.flatMap((g) => [
          <ListSubheader key={`h-${g}`} sx={{ lineHeight: su(28) + 'px' }}>
            {g}
          </ListSubheader>,
          ...MATERIALS.filter((m) => m.group === g).map((m) => (
            <MenuItem key={m.id} dense onClick={() => void choose(m)} data-testid={`material-option-${m.id}`}>
              <Box sx={{ width: su(20), height: su(20), mr: 1, borderRadius: 0.5, overflow: 'hidden', flexShrink: 0 }}>
                <MaterialSwatch id={m.id} />
              </Box>
              {m.name}
            </MenuItem>
          )),
        ])}
      </Menu>
      {list.length >= MAX_MATERIALS && (
        <Button size="small" disabled sx={{ mt: 0.5 }}>
          {MAX_MATERIALS} materials is the most a layer holds
        </Button>
      )}
    </Box>
  );
}

/** The material's texture scaled into a small canvas; its flat colour until it has loaded. */
export function MaterialSwatch({ id }: { id: string }) {
  const ref = useRef<HTMLCanvasElement | null>(null);
  const flat = getMaterial(id)?.flat ?? '#808080';
  useEffect(() => {
    let live = true;
    void loadMaterialBitmap(id).then((bmp) => {
      const c = ref.current;
      if (!live || !bmp || !c) return;
      const ctx = c.getContext('2d');
      // A 256 px crop: at swatch size the whole 1024² texture would read as its mean colour.
      ctx?.drawImage(bmp, 0, 0, Math.min(256, bmp.width), Math.min(256, bmp.height), 0, 0, c.width, c.height);
    });
    return () => {
      live = false;
    };
  }, [id]);
  return <canvas ref={ref} width={48} height={48} style={{ width: '100%', height: '100%', display: 'block', background: flat }} />;
}
