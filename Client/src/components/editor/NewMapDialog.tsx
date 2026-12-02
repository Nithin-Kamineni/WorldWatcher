import Dialog from '@mui/material/Dialog';
import type { MapMode } from '../../editor/core/document/types';
import { initialKind } from '../../editor/core/newmap/mapKinds';
import { useEffectiveHardware } from '../../store/useEditorUiStore';
import { NewMapScreen } from './newmap/NewMapScreen';

/** New map (Plan 12 S1): one full-screen-ish dialog holding the New map screen - kind rail,
 * settings, live preview (components/editor/newmap/). `defaultMode` picks the kind it opens on:
 * atlas -> World, battlemap -> Dungeon level. 8K by default (4K on the Low hardware profile). */
export function NewMapDialog({
  open,
  onClose,
  worldId,
  campaignId = null,
  defaultMode = 'atlas',
}: {
  open: boolean;
  onClose: () => void;
  worldId: string;
  campaignId?: string | null;
  defaultMode?: MapMode;
}) {
  const { profile } = useEffectiveHardware();
  const pxLong = profile.defaultMapSize === 4096 ? 4096 : 8192;
  return (
    <Dialog
      open={open}
      onClose={onClose}
      maxWidth={false}
      fullWidth
      data-testid="new-map-dialog"
      aria-label="New map"
      slotProps={{ paper: { sx: { width: 'min(1280px, 96vw)', height: 'min(820px, 92vh)', maxWidth: 'none', maxHeight: 'none', m: 0, overflow: 'hidden', borderRadius: 2 } } }}
    >
      {open && <NewMapScreen onClose={onClose} worldId={worldId} campaignId={campaignId} defaultKind={initialKind(defaultMode)} pxLong={pxLong} />}
    </Dialog>
  );
}
