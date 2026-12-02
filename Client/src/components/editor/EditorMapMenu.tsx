/** The Map menu (Plan/11 §3.2, W3) - THE menu of things you do to the map itself.
 *
 * Before UI1 these were spread over a Map menu, a Detail map ▾, a Snapshots popover, an Export ▾
 * and a Wonderdraft chip, five of the top bar's fifteen slots. They are one menu now, in sections,
 * and every item is also in Ctrl+K. View state is NOT here - it is the view cluster on the canvas
 * and the View menu beside this one (D1 b).
 *
 * Items that can never apply to this map are hidden ("Make globe-ready" on a map that already is,
 * the detail-map parent items on a top-level map); items that could apply after an action stay
 * visible and disabled with the reason (U6). Key hints come from the keymap, never from a literal
 * here (T6, pinned by menuKeys.test.ts). */
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Divider from '@mui/material/Divider';
import ListItemIcon from '@mui/material/ListItemIcon';
import ListItemText from '@mui/material/ListItemText';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import Typography from '@mui/material/Typography';
import ArrowDropDownIcon from '@mui/icons-material/ArrowDropDown';
import AspectRatioIcon from '@mui/icons-material/AspectRatio';
import CasinoIcon from '@mui/icons-material/Casino';
import CheckIcon from '@mui/icons-material/Check';
import DownloadingIcon from '@mui/icons-material/Downloading';
import PublishIcon from '@mui/icons-material/Publish';
import ContentCopyIcon from '@mui/icons-material/ContentCopy';
import FileDownloadIcon from '@mui/icons-material/FileDownload';
import FileUploadIcon from '@mui/icons-material/FileUpload';
import FilterHdrIcon from '@mui/icons-material/FilterHdr';
import ForestIcon from '@mui/icons-material/Forest';
import LandscapeIcon from '@mui/icons-material/Landscape';
import TerrainIcon from '@mui/icons-material/Terrain';
import WhatshotIcon from '@mui/icons-material/Whatshot';
import WaterIcon from '@mui/icons-material/Water';
import CropIcon from '@mui/icons-material/Crop';
import CropFreeIcon from '@mui/icons-material/CropFree';
import DriveFileRenameOutlineIcon from '@mui/icons-material/DriveFileRenameOutline';
import HistoryIcon from '@mui/icons-material/History';
import LibraryAddIcon from '@mui/icons-material/LibraryAdd';
import OpenInNewIcon from '@mui/icons-material/OpenInNew';
import PublicIcon from '@mui/icons-material/Public';
import SummarizeIcon from '@mui/icons-material/Summarize';
import SyncIcon from '@mui/icons-material/Sync';
import WallpaperIcon from '@mui/icons-material/Wallpaper';
import { useEditorChromeStore } from '../../store/useEditorChromeStore';
import { su } from '../../theme/uiScale';
import { duplicateProject, saveAsTemplate } from '../../editor/io/docOps';
import { globeReadyHint, openCanvasSize, openGlobeReady, startCanvasCrop } from './canvasUi';
import { useDetailMapActions } from './detailMapActions';
import { openPushDialog, pullFromParent, useParentSyncBusy } from './parentSyncUi';
import { setPushUp } from '../../editor/io/parentSyncIo';
import { pushUpEnabled } from '../../editor/core/document/parentLink';
import { MenuKey, MenuSection } from './MenuBits';
import { NameDialog } from './ProjectOpsDialogs';
import { unexploredMenuItems } from './unexploredMenuItems';
import { pickTraceImage } from './traceUpload';
import { useEditor, useEditorVersion } from './EditorContext';
import { useEditorKeymap } from './editorKeymap';
import { openLandmassWizard } from '../../store/useLandmassWizardStore';
import { normalizeWorldgen } from '../../editor/core/worldgen/record';
import { waterSummaryLine } from '../../editor/core/worldgen/waterRecord';
import { regenerateWorldStage, type RegenerateStage } from '../../editor/core/worldgen/applyWorld';
import { hasElevation, placeMountainArt, plantForests } from '../../editor/core/worldgen/applyVegetation';
import { randomSeed } from '../../editor/core/procgen/landmass';
import { HeightMapImportDialog } from './HeightMapImportDialog';
import CastleIcon from '@mui/icons-material/Castle';
import { peopleRecordOf, settleWorld } from '../../editor/core/worldgen/applyPeople';
import { peopleSummaryText } from '../../editor/core/worldgen/people/record';
import { PeopleDialog } from './people/PeopleDialog';
import AutoAwesomeIcon from '@mui/icons-material/AutoAwesome';
import { magicRecordOf, removeMagic, weaveMagic } from '../../editor/core/worldgen/applyMagic';
import { magicRecordSummary } from '../../editor/core/worldgen/magic/record';
import type { MagicSettings } from '../../editor/core/worldgen/magic/types';
import { MagicDialog } from './magic/MagicDialog';
import LocationCityIcon from '@mui/icons-material/LocationCity';
import GridOnIcon from '@mui/icons-material/GridOn';
import { BattleGenDialog, type BattleGenRun } from './battlegen/BattleGenDialog';
import { battleRunOf, canvasSquares, generateBattleMap, removeBattleMap } from '../../editor/core/worldgen/applyBattle';
import { battleSummary, normalizeBattleSettings } from '../../editor/core/worldgen/battle/settings';
import { BATTLE_GEN_KINDS, type BattleGenKind } from '../../editor/core/worldgen/battle/types';
import { cityRecordOf, generateCity, removeCity } from '../../editor/core/worldgen/applyCity';
import { cityRecordSummary } from '../../editor/core/worldgen/city/record';
import type { CitySettings } from '../../editor/core/worldgen/city/types';
import { CityDialog } from './city/CityDialog';
import type { PeopleRun } from './people/peopleUi';
import { exportHeightMap, heightExportBlocker } from './heightMapExport';

const REGEN_DONE: Record<RegenerateStage, string> = {
  world: 'World regenerated with a new seed',
  relief: 'Relief regenerated - your coast is unchanged',
  features: 'Volcanoes, rock and ores regenerated',
  water: 'Rivers and lakes regenerated - land and heights unchanged',
  climate: 'Climate and biomes regenerated - land, heights and rivers unchanged',
};

export function EditorMapMenu({ worldId, onNotice, onImportReport }: { worldId: string; onNotice: (msg: string, severity?: 'success' | 'info' | 'warning' | 'error') => void; onImportReport?: () => void }) {
  const editor = useEditor();
  useEditorVersion();
  const navigate = useNavigate();
  const keys = useEditorKeymap();
  const openHistory = useEditorChromeStore((s) => s.openHistory);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const close = () => setAnchor(null);
  const battle = editor.doc.mode === 'battlemap';
  // Phase 9: duplicate / save as template ask for a name first.
  const [naming, setNaming] = useState<'duplicate' | 'template' | null>(null);
  const detail = useDetailMapActions(editor, navigate, worldId, onNotice);
  const syncBusy = useParentSyncBusy(editor);
  // Plan 12 S2 / F12: the World section (atlas maps).
  const world = battle ? null : normalizeWorldgen(editor.doc.worldgen);
  const [importing, setImporting] = useState(false);
  const [worldBusy, setWorldBusy] = useState<'regen' | 'export' | 'forests' | 'mountains' | 'people' | 'magic' | 'city' | 'battle' | null>(null);
  // Plan 12 S13: Generate battle map (battlemaps).
  const [battleGenOpen, setBattleGenOpen] = useState(false);
  const battleRun = battle ? battleRunOf(editor) : null;
  const battleRunKind = battleRun && (BATTLE_GEN_KINDS as readonly string[]).includes(battleRun.kind) ? (battleRun.kind as BattleGenKind) : null;
  const battleRunLine = battleRunKind && battleRun ? battleSummary(battleRunKind, normalizeBattleSettings(battleRunKind, battleRun.settings as never)) : null;
  // Plan 12 S6: People and kingdoms.
  const [peopleOpen, setPeopleOpen] = useState(false);
  const peopleRecord = battle ? null : peopleRecordOf(editor);
  // Plan 12 S8: Magic.
  const [magicOpen, setMagicOpen] = useState(false);
  const magicRecord = battle ? null : magicRecordOf(editor);
  // Plan 12 S12: City or town.
  const [cityOpen, setCityOpen] = useState(false);
  const cityRecord = battle ? null : cityRecordOf(editor);
  const heightBlocker = battle ? null : heightExportBlocker(editor);
  const elevationReady = !battle && hasElevation(editor);

  // Plan 12 S4: forests / mountain art - each one undo step; the action explains a no-op itself.
  const runVegetation = async (kind: 'forests' | 'mountains') => {
    close();
    setWorldBusy(kind);
    try {
      const out = kind === 'forests' ? await plantForests(editor) : await placeMountainArt(editor);
      if (out.applied) editor.notify(out.message, 'success');
    } catch (e) {
      onNotice(`${kind === 'forests' ? 'Planting forests' : 'Placing mountains'} failed: ${e instanceof Error ? e.message : String(e)}`, 'error');
    } finally {
      setWorldBusy(null);
    }
  };

  // Plan 12 S6: the dialog gathers the settings; the run is here so closing it never orphans one.
  // The WorldgenProgressCard follows the run (Stop included); this reports the end.
  const settle = async (run: PeopleRun) => {
    setPeopleOpen(false);
    setWorldBusy('people');
    try {
      const out = await settleWorld(editor, { settings: run.settings, parts: run.parts ?? undefined, area: run.area, label: run.label });
      if (out.applied) editor.notify(out.message, 'success');
      else if (out.cancelled) editor.notify('Settling cancelled - nothing changed', 'info');
    } catch (e) {
      onNotice(`Settling the world failed: ${e instanceof Error ? e.message : String(e)}`, 'error');
    } finally {
      setWorldBusy(null);
    }
  };

  // Plan 12 S8: weave / remove magic - each one undo step; weaveMagic explains a no-op itself.
  const runMagic = async (settings: MagicSettings | null) => {
    setMagicOpen(false);
    setWorldBusy('magic');
    try {
      if (settings) {
        const out = await weaveMagic(editor, { settings });
        if (out.applied) editor.notify(out.message, 'success');
      } else if (await removeMagic(editor)) editor.notify('Removed the magic - undo brings it back', 'success');
    } catch (e) {
      onNotice(`${settings ? 'Weaving magic' : 'Removing magic'} failed: ${e instanceof Error ? e.message : String(e)}`, 'error');
    } finally {
      setWorldBusy(null);
    }
  };

  // Plan 12 S12: generate / remove the city - each one undo step; generateCity reports its own
  // result (editor.notify), so only a remove and a failure are said here.
  const runCity = async (settings: CitySettings | null) => {
    setCityOpen(false);
    setWorldBusy('city');
    try {
      if (settings) await generateCity(editor, { settings });
      else if (await removeCity(editor)) editor.notify('Removed the city - undo brings it back', 'success');
    } catch (e) {
      onNotice(`${settings ? 'Generating the city' : 'Removing the city'} failed: ${e instanceof Error ? e.message : String(e)}`, 'error');
    } finally {
      setWorldBusy(null);
    }
  };

  // Plan 12 S13: generate / remove a battle map - each one undo step; generateBattleMap reports its
  // own result, so only a remove and a failure are said here.
  const runBattle = async (run: BattleGenRun | null) => {
    setBattleGenOpen(false);
    setWorldBusy('battle');
    try {
      if (run) await generateBattleMap(editor, run.kind, run.settings);
      else if (await removeBattleMap(editor)) editor.notify('Removed the generated map - undo brings it back', 'success');
    } catch (e) {
      onNotice(`${run ? 'Generating the battle map' : 'Removing it'} failed: ${e instanceof Error ? e.message : String(e)}`, 'error');
    } finally {
      setWorldBusy(null);
    }
  };

  const regenerate = async (stage: RegenerateStage) => {
    close();
    setWorldBusy('regen');
    try {
      // The progress card follows the run (worldgenProgress); this only reports the end.
      const out = await regenerateWorldStage(editor, stage, stage === 'world' ? { newSeed: randomSeed() } : {});
      if (out.applied) {
        const s = out.record?.summary;
        const w = out.record?.water?.summary;
        const msg =
          stage === 'world' && s
            ? `${REGEN_DONE.world} - ${Math.round(s.landPct)}% land, ${s.continents} continent${s.continents === 1 ? '' : 's'}`
            : stage === 'water' && w
              ? `${REGEN_DONE.water} - ${waterSummaryLine(w)}`
              : REGEN_DONE[stage];
        editor.notify(msg, 'success');
      } else if (out.cancelled) editor.notify('Regenerate cancelled - nothing changed', 'info');
    } catch (e) {
      onNotice(`Regenerate failed: ${e instanceof Error ? e.message : String(e)}`, 'error');
    } finally {
      setWorldBusy(null);
    }
  };

  const exportHeights = async () => {
    close();
    setWorldBusy('export');
    try {
      const msg = await exportHeightMap(editor);
      if (msg) onNotice(msg, 'success');
    } catch (e) {
      onNotice(`Height map export failed: ${e instanceof Error ? e.message : String(e)}`, 'error');
    } finally {
      setWorldBusy(null);
    }
  };

  return (
    <>
      {importing && <HeightMapImportDialog editor={editor} onClose={() => setImporting(false)} />}
      {peopleOpen && <PeopleDialog editor={editor} onClose={() => setPeopleOpen(false)} onRun={(r) => void settle(r)} />}
      {magicOpen && <MagicDialog editor={editor} onClose={() => setMagicOpen(false)} onWeave={(s) => void runMagic(s)} onRemove={() => void runMagic(null)} />}
      {battleGenOpen && (
        <BattleGenDialog
          initial={battleRunKind && battleRun ? { kind: battleRunKind, settings: normalizeBattleSettings(battleRunKind, battleRun.settings as never) } : null}
          canvasSquares={canvasSquares(editor)}
          generated={battleRunLine}
          onClose={() => setBattleGenOpen(false)}
          onGenerate={(r) => void runBattle(r)}
          onRemove={() => void runBattle(null)}
        />
      )}
      {cityOpen && <CityDialog editor={editor} onClose={() => setCityOpen(false)} onGenerate={(s) => void runCity(s)} onRemove={() => void runCity(null)} />}
      {naming === 'duplicate' && (
        <NameDialog
          open
          testId="duplicate-dialog"
          title="Duplicate map"
          text="A full copy - layers, tiles, everything as saved - in this world. Your map stays open."
          initialName={`${editor.name} (copy)`}
          confirm="Duplicate"
          onClose={() => setNaming(null)}
          run={async (name) => {
            const copy = await duplicateProject(editor, name);
            editor.notify(`Copied to “${copy.name}” - find it with your other maps.`, 'success');
          }}
        />
      )}
      {naming === 'template' && (
        <NameDialog
          open
          testId="template-dialog"
          title="Save as template"
          text="Any world can start a new map from it (New map › From template). Later edits to this map don't change the template."
          initialName={editor.name}
          withDescription
          confirm="Save template"
          onClose={() => setNaming(null)}
          run={async (name, description) => {
            const t = await saveAsTemplate(editor, name, description || undefined);
            editor.notify(`Template “${t.name}” saved`, 'success');
          }}
        />
      )}
      {detail.progress && (
        <Box sx={{ position: 'fixed', top: su(56), left: '50%', transform: 'translateX(-50%)', zIndex: 1300, px: 2, py: 1, borderRadius: 2, bgcolor: 'editor.glass', backdropFilter: (t) => t.palette.editor.glassBlur, boxShadow: (t) => t.palette.editor.glassShadow }} data-testid="detail-progress">
          <Typography variant="caption">
            {detail.progress.message} {Math.round(detail.progress.progress * 100)}%
          </Typography>
        </Box>
      )}
      <Button size="small" onClick={(e) => setAnchor(e.currentTarget)} endIcon={<ArrowDropDownIcon />} data-testid="map-menu" aria-haspopup="menu">
        Map
      </Button>
      <Menu anchorEl={anchor} open={!!anchor} onClose={close} slotProps={{ paper: { sx: { minWidth: 280 } } }}>
        <MenuSection label="Map" first />
        <MenuItem
          data-testid="map-menu-rename"
          onClick={() => {
            close();
            // The rename IS the title button (one home per thing, §3.1); this is the menu's
            // way of pointing at it rather than a second rename.
            document.querySelector<HTMLElement>('[data-testid="editor-title-button"]')?.click();
          }}
        >
          <ListItemIcon>
            <DriveFileRenameOutlineIcon fontSize="small" />
          </ListItemIcon>
          <ListItemText primary="Rename…" />
        </MenuItem>
        <MenuItem
          data-testid="map-menu-duplicate"
          onClick={() => {
            close();
            setNaming('duplicate');
          }}
        >
          <ListItemIcon>
            <ContentCopyIcon fontSize="small" />
          </ListItemIcon>
          <ListItemText primary="Duplicate…" />
        </MenuItem>
        <MenuItem
          data-testid="map-menu-save-template"
          onClick={() => {
            close();
            setNaming('template');
          }}
        >
          <ListItemIcon>
            <LibraryAddIcon fontSize="small" />
          </ListItemIcon>
          <ListItemText primary="Save as template…" secondary="Start new maps from this one" />
        </MenuItem>
        <MenuItem
          data-testid="map-menu-snapshots"
          onClick={() => {
            close();
            openHistory();
          }}
        >
          <ListItemIcon>
            <HistoryIcon fontSize="small" />
          </ListItemIcon>
          <ListItemText primary="Snapshots…" secondary="Named copies of the map you can go back to" />
          <MenuKey k={keys.keyFor('history.open')} />
        </MenuItem>
        <MenuItem
          data-testid="map-menu-canvas-size"
          onClick={() => {
            close();
            openCanvasSize();
          }}
        >
          <ListItemIcon>
            <AspectRatioIcon fontSize="small" />
          </ListItemIcon>
          <ListItemText primary="Canvas size…" secondary={`${editor.doc.canvas.width.toLocaleString('en-US')} × ${editor.doc.canvas.height.toLocaleString('en-US')} px · grow, shrink or scale`} />
        </MenuItem>
        <MenuItem
          data-testid="map-menu-crop"
          onClick={() => {
            close();
            startCanvasCrop();
          }}
        >
          <ListItemIcon>
            <CropIcon fontSize="small" />
          </ListItemIcon>
          <ListItemText primary="Crop to a rectangle…" secondary="Drag the part to keep" />
        </MenuItem>
        {!battle && editor.doc.canvas.projection !== 'equirect' && (
          <MenuItem
            data-testid="map-menu-globe-ready"
            onClick={() => {
              close();
              openGlobeReady();
            }}
          >
            <ListItemIcon>
              <PublicIcon fontSize="small" />
            </ListItemIcon>
            <ListItemText primary="Make globe-ready…" secondary={globeReadyHint(editor.doc.canvas)} />
          </MenuItem>
        )}

        {/* Plan 12 S2 / F12: the world engine and height maps (atlas maps). An array, not a
            Fragment - MUI's Menu walks its direct children for focus. */}
        {!battle && [
          <Divider key="world-div" />,
          <MenuSection key="world-head" label="World" />,
          <MenuItem
            key="world-generate"
            data-testid="map-menu-generate-world"
            onClick={() => {
              close();
              openLandmassWizard();
            }}
          >
            <ListItemIcon>
              <TerrainIcon fontSize="small" />
            </ListItemIcon>
            <ListItemText primary="Generate world…" secondary={world ? `Seed ${world.settings.seed} · ${Math.round(world.summary.landPct)}% land · peaks to ${Math.round(world.summary.highestM).toLocaleString('en-US')} m` : 'Plates, coasts, mountains and heights from a seed'} />
            <MenuKey k={keys.keyFor('landmass.wizard')} />
          </MenuItem>,
          ...(world
            ? [
                <MenuItem key="world-regen-world" data-testid="map-menu-regen-world" disabled={!!worldBusy} onClick={() => void regenerate('world')} sx={{ pl: 4 }}>
                  <ListItemIcon>
                    <CasinoIcon fontSize="small" />
                  </ListItemIcon>
                  <ListItemText primary="Regenerate whole world, new seed" secondary="Same settings, a different world - coast included" />
                </MenuItem>,
                <MenuItem key="world-regen-relief" data-testid="map-menu-regen-relief" disabled={!!worldBusy} onClick={() => void regenerate('relief')} sx={{ pl: 4 }}>
                  <ListItemIcon>
                    <LandscapeIcon fontSize="small" />
                  </ListItemIcon>
                  <ListItemText primary="Regenerate relief only" secondary="New heights over the coast you have" />
                </MenuItem>,
                <MenuItem key="world-regen-features" data-testid="map-menu-regen-features" disabled={!!worldBusy} onClick={() => void regenerate('features')} sx={{ pl: 4 }}>
                  <ListItemIcon>
                    <WhatshotIcon fontSize="small" />
                  </ListItemIcon>
                  <ListItemText primary="Regenerate volcanoes, rock and ores" secondary="Land and heights stay as they are" />
                </MenuItem>,
                <MenuItem key="world-regen-water" data-testid="map-menu-regen-water" disabled={!!worldBusy} onClick={() => void regenerate('water')} sx={{ pl: 4 }}>
                  <ListItemIcon>
                    <WaterIcon fontSize="small" />
                  </ListItemIcon>
                  <ListItemText
                    primary="Regenerate rivers and lakes"
                    secondary={world.water ? `Now ${waterSummaryLine(world.water.summary)} - replaces the map's freshwater` : "Land and heights stay - replaces the map's freshwater"}
                  />
                </MenuItem>,
              ]
            : []),
          // Plan 12 S4: forests from the biomes (needs the climate record), mountain art from the
          // heights (any map with elevation).
          ...(world?.climate
            ? [
                <MenuItem key="world-forests" data-testid="map-menu-forests" disabled={!!worldBusy} onClick={() => void runVegetation('forests')} sx={{ pl: 4 }}>
                  <ListItemIcon>
                    <ForestIcon fontSize="small" />
                  </ListItemIcon>
                  <ListItemText primary="Plant forests from biomes" secondary={worldBusy === 'forests' ? 'Planting…' : `${Math.round(world.climate.forestPct)}% of the land is forest · replaces the Forests layer's trees`} />
                </MenuItem>,
              ]
            : []),
          ...(elevationReady
            ? [
                <MenuItem key="world-mountains" data-testid="map-menu-mountains" disabled={!!worldBusy} onClick={() => void runVegetation('mountains')} sx={world ? { pl: 4 } : undefined}>
                  <ListItemIcon>
                    <FilterHdrIcon fontSize="small" />
                  </ListItemIcon>
                  <ListItemText primary="Place mountains from height" secondary={worldBusy === 'mountains' ? 'Placing…' : 'Mountain and hill art facing down the slopes · replaces the Mountains layer\'s'} />
                </MenuItem>,
              ]
            : []),
          // Plan 12 S6: towns, roads, kingdoms and names - any atlas map with land (the dialog says
          // why not otherwise); a purpose-built dialog, one undo step per run.
          <MenuItem
            key="world-people"
            data-testid="map-menu-people"
            disabled={worldBusy === 'people'}
            onClick={() => {
              close();
              setPeopleOpen(true);
            }}
          >
            <ListItemIcon>
              <CastleIcon fontSize="small" />
            </ListItemIcon>
            <ListItemText primary="People and kingdoms…" secondary={worldBusy === 'people' ? 'Settling…' : peopleRecord ? peopleSummaryText(peopleRecord) : 'Towns, roads, kingdoms and names, from the land'} slotProps={{ secondary: { noWrap: true, sx: { maxWidth: su(300) } } }} />
          </MenuItem>,
          // Plan 12 S8: ley lines, wild / dead / planar zones, floating islands - one undo step.
          <MenuItem
            key="world-magic"
            data-testid="map-menu-magic"
            disabled={worldBusy === 'magic'}
            onClick={() => {
              close();
              setMagicOpen(true);
            }}
          >
            <ListItemIcon>
              <AutoAwesomeIcon fontSize="small" />
            </ListItemIcon>
            <ListItemText primary="Magic…" secondary={worldBusy === 'magic' ? 'Weaving…' : magicRecord ? magicRecordSummary(magicRecord) : 'Ley lines, wild and dead magic, floating islands'} slotProps={{ secondary: { noWrap: true, sx: { maxWidth: su(300) } } }} />
          </MenuItem>,
          // Plan 12 S12: streets, walls, districts, buildings and places - one undo step.
          <MenuItem
            key="world-city"
            data-testid="map-menu-city"
            disabled={worldBusy === 'city'}
            onClick={() => {
              close();
              setCityOpen(true);
            }}
          >
            <ListItemIcon>
              <LocationCityIcon fontSize="small" />
            </ListItemIcon>
            <ListItemText primary="City or town…" secondary={worldBusy === 'city' ? 'Building…' : cityRecord ? cityRecordSummary(cityRecord) : 'Streets, walls, districts and places'} slotProps={{ secondary: { noWrap: true, sx: { maxWidth: su(300) } } }} />
          </MenuItem>,
          <MenuItem
            key="world-import-height"
            data-testid="map-menu-import-height"
            onClick={() => {
              close();
              setImporting(true);
            }}
          >
            <ListItemIcon>
              <FileUploadIcon fontSize="small" />
            </ListItemIcon>
            <ListItemText primary="Import height map…" secondary="A grey picture as heights, and the coast if you like" />
          </MenuItem>,
          <MenuItem key="world-export-height" data-testid="map-menu-export-height" disabled={!!heightBlocker || worldBusy === 'export'} onClick={() => void exportHeights()}>
            <ListItemIcon>
              <FileDownloadIcon fontSize="small" />
            </ListItemIcon>
            <ListItemText primary="Export height map (16-bit PNG)" secondary={worldBusy === 'export' ? 'Encoding…' : (heightBlocker ?? 'For terrain tools; 0 is sea level')} />
          </MenuItem>,
        ]}

        {/* Plan 12 S13: the battle-map generators (dungeon, cave, wilderness, building, ship). */}
        {battle && [
          <Divider key="battle-gen-div" />,
          <MenuSection key="battle-gen-head" label="Generate" />,
          <MenuItem
            key="battle-gen"
            data-testid="map-menu-battle-gen"
            disabled={worldBusy === 'battle'}
            onClick={() => {
              close();
              setBattleGenOpen(true);
            }}
          >
            <ListItemIcon>
              <GridOnIcon fontSize="small" />
            </ListItemIcon>
            <ListItemText primary="Generate battle map…" secondary={worldBusy === 'battle' ? 'Laying out…' : (battleRunLine ?? 'Dungeon, cave, wilderness, building or ship')} slotProps={{ secondary: { noWrap: true, sx: { maxWidth: su(300) } } }} />
          </MenuItem>,
        ]}

        {!battle && <Divider />}
        {!battle && <MenuSection label="Detail maps" />}
        {!battle && (
          <MenuItem
            data-testid="detail-from-selection"
            disabled={!!detail.progress}
            onClick={() => {
              close();
              detail.fromSelection();
            }}
          >
            <ListItemIcon>
              <CropFreeIcon fontSize="small" />
            </ListItemIcon>
            <ListItemText primary="Map of an area…" secondary={detail.progress ? `${detail.progress.message} ${Math.round(detail.progress.progress * 100)}%` : 'A linked map of part of this one, at its true size'} />
          </MenuItem>
        )}
        {!battle && detail.hasParent && (
          <MenuItem
            data-testid="detail-open-parent"
            onClick={() => {
              close();
              detail.openParent();
            }}
          >
            <ListItemIcon>
              <OpenInNewIcon fontSize="small" />
            </ListItemIcon>
            <ListItemText primary="Open parent map" />
          </MenuItem>
        )}
        {!battle && detail.hasParent && (
          <MenuItem
            data-testid="detail-repull"
            disabled={!!detail.progress}
            onClick={() => {
              close();
              detail.repull();
            }}
          >
            <ListItemIcon>
              <SyncIcon fontSize="small" />
            </ListItemIcon>
            <ListItemText primary="Re-pull terrain from parent" secondary="Land, water and paint from the parent's saved map; paths, stamps and labels stay" />
          </MenuItem>
        )}
        {/* Plan 12 S5: edits flow down on open and go up on save; these are the manual routes. */}
        {!battle && detail.hasParent && (
          <MenuItem
            data-testid="parent-sync-pull"
            disabled={!!syncBusy}
            onClick={() => {
              close();
              void pullFromParent(editor);
            }}
          >
            <ListItemIcon>
              <DownloadingIcon fontSize="small" />
            </ListItemIcon>
            <ListItemText primary="Update from parent" secondary={syncBusy ?? "The map above's edits, where you haven't changed the same spot"} />
          </MenuItem>
        )}
        {!battle && detail.hasParent && (
          <MenuItem
            data-testid="parent-sync-push"
            disabled={!!syncBusy}
            onClick={() => {
              close();
              void openPushDialog(editor);
            }}
          >
            <ListItemIcon>
              <PublishIcon fontSize="small" />
            </ListItemIcon>
            <ListItemText primary="Push to parent…" secondary="Your edits into every map above, shrunk to fit" />
          </MenuItem>
        )}
        {!battle && detail.hasParent && (
          <MenuItem
            data-testid="parent-sync-auto"
            role="menuitemcheckbox"
            aria-checked={pushUpEnabled(editor.doc.parent)}
            onClick={() => setPushUp(editor, !pushUpEnabled(editor.doc.parent))}
          >
            <ListItemIcon>{pushUpEnabled(editor.doc.parent) ? <CheckIcon fontSize="small" /> : null}</ListItemIcon>
            <ListItemText primary="Update maps above automatically" secondary="On save, wherever nothing clashes" />
          </MenuItem>
        )}

        {/* Plan/10 GLB1: the Unexplored blackout (atlas maps). The brush and the preview are on
            the rail and the view cluster; these are the whole-map actions. */}
        {!battle && <Divider />}
        {!battle && <MenuSection label="Unexplored" />}
        {unexploredMenuItems(editor, close)}

        <Divider />
        <MenuSection label="Reference" />
        <MenuItem
          data-testid="map-menu-trace"
          onClick={() => {
            close();
            void pickTraceImage(editor);
          }}
        >
          <ListItemIcon>
            <WallpaperIcon fontSize="small" />
          </ListItemIcon>
          <ListItemText primary="Trace image…" secondary="A reference picture to trace over; never exported. Select it to change it" />
        </MenuItem>
        {onImportReport && (
          <MenuItem
            data-testid="map-menu-import-report"
            onClick={() => {
              close();
              onImportReport();
            }}
          >
            <ListItemIcon>
              <SummarizeIcon fontSize="small" />
            </ListItemIcon>
            <ListItemText primary="Wonderdraft import report" secondary="What came across, and what was substituted" />
          </MenuItem>
        )}
      </Menu>
    </>
  );
}
