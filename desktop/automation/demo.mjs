#!/usr/bin/env node
// A scripted AI session through the automation bridge alone (Plan/07 "Phase 1b" exit):
// read the schema -> create a map in a scratch world -> generate a landmass (the Phase 2 wizard)
// -> paint ground materials, a colour tint, a lake and a river (Phase 3) -> scatter a forest of
// tree stamps and a mountain ridge (Phase 4) -> labels, cartouche, frame, compass, scale bar (Phase 6) -> screenshot -> save ->
// export -> then (Phase 7) a two-room battlemap with walls, a door and a torch -> sent to a campaign
// map -> a token whose sight stops at the wall -> the door opened -> a re-send that keeps the token
// and the fog -> map library -> Universal VTT export -> summary. `--seed <n>` picks the continent;
// `--no-battlemap` skips the Phase 7 part.
// Phase 9 adds a snapshot + restore, a region export, a remapped hotkey, a soak sample and a map
// started from the Continent template (`--no-phase9` skips them; a command not registered yet is
// reported and skipped).
//
// Needs WorldWatcher Desktop running with Settings > Automation switched on.
//
//   node desktop/automation/demo.mjs [--keep] [--size 4096x2048] [--out <dir>]
//        [--port 17890] [--token <hex> | --token-file <automation.json>] [--api http://localhost:8009/api]
//
// The token and port are read from <userData>/automation.json (%APPDATA%\WorldWatcher by default).
// The scratch world (and the map in it) is deleted afterwards unless --keep.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const flag = (name) => argv.includes(`--${name}`);
const opt = (name) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
};

function fail(message) {
  console.error(`\n[demo] ${message}`);
  process.exit(1);
}

// ------------------------------------------------------------------ connection settings

function findSettingsFile() {
  if (opt('token-file')) return opt('token-file');
  const appData = process.env.APPDATA ?? path.join(os.homedir(), 'AppData', 'Roaming');
  const candidates = [process.env.WW_USER_DATA_DIR, path.join(appData, 'WorldWatcher'), path.join(appData, 'WorldWatcher Desktop'), path.join(appData, 'worldwatcher-desktop')]
    .filter(Boolean)
    .map((d) => path.join(d, 'automation.json'));
  return candidates.find((f) => existsSync(f)) ?? null;
}

const settingsFile = findSettingsFile();
const stored = settingsFile ? JSON.parse(readFileSync(settingsFile, 'utf8')) : {};
const token = opt('token') ?? process.env.WW_AUTOMATION_TOKEN ?? stored.token;
const port = Number(opt('port') ?? stored.port ?? 17890);
if (!token) fail('No token: start WorldWatcher Desktop once (it writes automation.json), or pass --token / --token-file.');
const BRIDGE = `http://127.0.0.1:${port}/automation`;

function apiBase() {
  if (opt('api')) return opt('api').replace(/\/$/, '');
  try {
    const env = readFileSync(path.join(here, '..', '..', 'Client', '.env'), 'utf8');
    const line = env.split(/\r?\n/).find((l) => l.startsWith('VITE_API_BASE_URL='));
    if (line) return line.slice('VITE_API_BASE_URL='.length).trim().replace(/\/$/, '');
  } catch {
    /* fall through */
  }
  return 'http://localhost:8009/api';
}
const API = apiBase();

// ------------------------------------------------------------------ HTTP helpers

const auth = { Authorization: `Bearer ${token}` };

async function bridge(method, route, body, timeoutMs) {
  const url = `${BRIDGE}${route}${timeoutMs ? `${route.includes('?') ? '&' : '?'}timeoutMs=${timeoutMs}` : ''}`;
  const res = await fetch(url, { method, headers: body ? { ...auth, 'Content-Type': 'application/json' } : auth, body: body ? JSON.stringify(body) : undefined });
  const type = res.headers.get('content-type') ?? '';
  if (type.startsWith('image/')) {
    if (!res.ok) throw new Error(`${route} -> ${res.status}`);
    return Buffer.from(await res.arrayBuffer());
  }
  const json = await res.json().catch(() => ({}));
  if (!res.ok || json.ok === false) throw new Error(`${method} ${route} -> ${res.status}: ${json.error ?? JSON.stringify(json)}`);
  return json.result;
}

const command = (commands, label, timeoutMs) => bridge('POST', '/command', { commands, label }, timeoutMs);
const documentQuery = (select) => bridge('GET', `/document?select=${select.join(',')}`);

async function api(method, route, body) {
  const res = await fetch(`${API}${route}`, { method, headers: body ? { 'Content-Type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined });
  if (!res.ok) throw new Error(`${method} ${route} -> ${res.status} ${await res.text()}`);
  return res.status === 204 ? null : res.json();
}

// ------------------------------------------------------------------ shapes

/** Small deterministic PRNG, so every run paints the same island. */
function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A wobbly closed outline around (cx, cy): radius r, aspect, a few harmonics of noise. */
function outline(cx, cy, r, aspect, seed, n = 96) {
  const rand = rng(seed);
  const harmonics = Array.from({ length: 5 }, (_, i) => ({ k: i + 2, amp: (rand() * 0.18) / (i + 1), phase: rand() * Math.PI * 2 }));
  return Array.from({ length: n + 1 }, (_, i) => {
    const a = (i / n) * Math.PI * 2;
    const wobble = 1 + harmonics.reduce((s, h) => s + h.amp * Math.sin(h.k * a + h.phase), 0);
    return { x: Math.round(cx + Math.cos(a) * r * wobble), y: Math.round(cy + Math.sin(a) * r * aspect * wobble) };
  });
}

/** Fill a blob with concentric strokes of one brush size: what a person does with a big brush. */
function fillStrokes(cx, cy, r, aspect, brush, seed, layerId) {
  const strokes = [];
  for (let rr = r, i = 0; rr > 0; rr -= brush * 0.4, i++) strokes.push({ name: 'stroke', args: { ...(layerId ? { layerId } : {}), points: outline(cx, cy, rr, aspect, seed + i), size: brush, hardness: 0.7 } });
  strokes.push({ name: 'stroke', args: { ...(layerId ? { layerId } : {}), points: [{ x: cx, y: cy }], size: brush, hardness: 0.7 } });
  return strokes;
}

// ------------------------------------------------------------------ the session

const t0 = Date.now();
const step = (m) => console.log(`[demo ${((Date.now() - t0) / 1000).toFixed(1).padStart(5)} s] ${m}`);
const [W, H] = (opt('size') ?? '8192x4096').split('x').map(Number);
const outDir = opt('out') ?? path.join(os.tmpdir(), 'worldwatcher-automation-demo');
mkdirSync(outDir, { recursive: true });

let world = null;
let projectId = null;
let exportAssetId = null;
// Phase 7 battlemap part.
let battleProjectId = null;
let battleMapId = null;
let libraryMapId = null;
const extraAssetIds = [];
const summary = {};
try {
  const health = await fetch(`${BRIDGE}/health`).then((r) => r.json()).catch(() => null);
  if (!health?.ok) fail(`The bridge is not answering at ${BRIDGE}. Start WorldWatcher Desktop and switch on Settings > Automation (settings file: ${settingsFile ?? 'not found'}).`);

  const schema = await bridge('GET', '/schema');
  step(`schema: API v${schema.version}, ${schema.commands.length} commands (${schema.commands.map((c) => c.name).join(', ')})`);

  world = await api('POST', '/worlds', { name: `Automation demo ${new Date().toISOString().slice(0, 19).replace('T', ' ')}` });
  step(`scratch world "${world.name}" (${world.id})`);

  const created = await command([{ name: 'project.create', args: { worldId: world.id, name: 'Automation Demo Isle', width: W, height: H } }], undefined, 180_000);
  projectId = created.results[0].result.projectId;
  step(`created + opened map ${projectId} (${W}x${H})`);
  await command([{ name: 'camera.fit', args: {} }]);

  // Phase 2: the landmass wizard writes the atlas land layer (one per map) in one undo step,
  // generated in a worker from a seed, so every run makes the same continent.
  const brush = Math.round(Math.max(W, H) / 12);
  const land = await command([{ name: 'landmass.generate', args: { pattern: 'continent', seed: Number(opt('seed') ?? 1291) } }], 'Generate the landmass', 300_000);
  const gen = land.results[0].result;
  step(`landmass: wizard, ${JSON.stringify(gen)}`);

  // Phase 3: ground materials on a texture layer (multi-material splat: grass, dry grass, sand,
  // rock blend where the strokes cross), a colour tint, then a lake and a river. One batch each.
  const ground = await command(
    [
      { name: 'layer.add', args: { kind: 'texturePaint', name: 'Ground' } },
      ...[
        ['grass', 0.5, 0.5, 0.16, 0.7],
        ['dry-grass', 0.62, 0.42, 0.08, 0.7],
        ['sand', 0.38, 0.62, 0.07, 0.6],
        ['rock', 0.56, 0.32, 0.05, 0.9],
      ].flatMap(([material, cx, cy, r, aspect], i) => fillStrokes(W * cx, H * cy, W * r, aspect, Math.round(brush * 0.5), 90 + i).map((s) => ({ name: 'splat.paint', args: { ...s.args, material, hardness: undefined } }))),
    ],
    'Paint the ground',
    300_000,
  );
  step(`ground: texture layer ${ground.results[0].result.layerId}, ${ground.results.length - 1} material strokes`);
  await command([{ name: 'colour.paint', args: { colour: '#6b8f3e', opacity: 0.35, size: Math.round(brush * 0.8), points: outline(W * 0.47, H * 0.52, W * 0.08, 0.7, 7) } }], 'Tint the lowlands', 120_000);
  step('colour: lowland tint on the ground-colour layer');
  const lake = await command([{ name: 'lake.add', args: { x: Math.round(W * 0.53), y: Math.round(H * 0.47), size: Math.round(W * 0.04), seed: 11 } }], 'Add a lake', 120_000);
  const river = await command(
    [{ name: 'river.add', args: { points: [{ x: W * 0.53, y: H * 0.47 }, { x: W * 0.47, y: H * 0.58 }, { x: W * 0.4, y: H * 0.7 }, { x: W * 0.3, y: H * 0.86 }].map((p) => ({ x: Math.round(p.x), y: Math.round(p.y) })), seed: 5 } }],
    'Add a river',
    120_000,
  );
  step(`freshwater: lake ${JSON.stringify(lake.results[0].result)}, river ${river.results[0].result.length} px (worker: ${river.results[0].result.worker})`);

  // One batch = one undo step: the new layer becomes the active one, so the strokes after it
  // need no layerId.
  // The forest is scattered trees (Phase 4): a stamps layer, the catalogue's tree stamps in the
  // palette and an area fill of a forest-shaped outline, land only - deterministic from the seed.
  // Mountains go along a ridge with the scatter brush. Without tree stamps in the catalogue
  // (seed_editor_assets.py not run) it falls back to the Phase 3 tint.
  const trees = (await command([{ name: 'asset.search', args: { categories: ['trees'], limit: 4 } }])).results[0].result.items.map((t) => t.id);
  const peaks = (await command([{ name: 'asset.search', args: { categories: ['mountains'], limit: 3 } }])).results[0].result.items.map((t) => t.id);
  let forestLayer = null;
  if (trees.length) {
    const forest = await command(
      [
        { name: 'layer.add', args: { kind: 'stamps', name: 'Forest' } },
        { name: 'scatter.fill', args: { region: 'polygon', polygon: outline(W * 0.42, H * 0.45, W * 0.1, 0.8, 42), clip: 'land', assets: trees, seed: 42, density: 0.85 } },
        ...(peaks.length ? [{ name: 'scatter.stroke', args: { points: outline(W * 0.6, H * 0.4, W * 0.06, 0.4, 7, 12).slice(0, 7), size: Math.round(brush * 0.5), clip: 'land', assets: peaks, seed: 7, rate: 2 } }] : []),
      ],
      'Plant a forest',
      300_000,
    );
    forestLayer = forest.results[0].result.layerId;
    const fill = forest.results[1].result;
    step(`forest: stamps layer ${forest.results[0].result.layerId}, ${fill.placed} trees (${fill.backend}, ${fill.computeMs} ms)${peaks.length ? `, ${forest.results[2].result.placed} mountains` : ''} - one undo step`);
  } else {
    const forest = await command(
      [
        { name: 'colour.addLayer', args: { target: 'land', name: 'Forest', colour: '#2f5d34' } },
        ...fillStrokes(W * 0.42, H * 0.45, W * 0.1, 0.8, Math.round(brush * 0.6), 42).map((s) => ({ name: 'colour.paint', args: { points: s.args.points, size: s.args.size, colour: '#2f5d34', opacity: 0.55, tip: 'cloud' } })),
      ],
      'Plant a forest',
      300_000,
    );
    step(`forest: no tree stamps in the catalogue - tinted instead (layer ${forest.results[0].result.layerId})`);
  }

  // Phase 4 stamps: a few big hand-placed mountains and towns (stamp.place, one undo step), then
  // a selection of trees transformed (select.set + transform.apply) with the select tool showing
  // its gizmo - screenshots zoomed out and zoomed in.
  const bigPeaks = (await command([{ name: 'asset.search', args: { query: 'mountain', categories: ['mountains'], limit: 5 } }])).results[0].result.items.map((t) => t.id);
  const towns = (await command([{ name: 'asset.search', args: { query: 'colored town', categories: ['symbols'], limit: 6 } }])).results[0].result.items.map((t) => t.id);
  const townSpots = [[0.5, 0.56], [0.45, 0.62], [0.58, 0.52], [0.38, 0.5], [0.55, 0.62]];
  const placeTowns = towns.length
    ? await command(
        [
          { name: 'objects.layer.add', args: { name: 'Towns' } },
          ...bigPeaks.slice(0, 4).map((asset, i) => ({ name: 'stamp.place', args: { asset, x: Math.round(W * (0.64 + i * 0.025)), y: Math.round(H * (0.33 + (i % 2) * 0.03)), scale: 1.6 } })),
          ...townSpots.map(([fx, fy], i) => ({ name: 'stamp.place', args: { asset: towns[i % towns.length], x: Math.round(W * fx), y: Math.round(H * fy), scale: 1.2 } })),
        ],
        'Place mountains and towns',
        120_000,
      )
    : null;
  if (placeTowns) step(`stamps: ${Math.min(4, bigPeaks.length)} mountains + ${townSpots.length} towns placed (layer ${placeTowns.results[0].result.layerId ?? '?'})`);

  // Phase 5: roads between the towns (path.add, a gentle bend through a midpoint, one undo step
  // for the network), a coastal kingdom snapped to the coast with a second territory overlapping
  // it (territory.add with coastSnap) - the higher sort order hides the lower one inside itself.
  const P = (fx, fy) => [Math.round(W * fx), Math.round(H * fy)];
  const roadPairs = [[0, 1], [0, 2], [0, 3], [0, 4], [2, 4]];
  const roads = await command(
    roadPairs.map(([a, b], i) => {
      const [ax, ay] = townSpots[a];
      const [bx, by] = townSpots[b];
      const bend = (i % 2 ? 1 : -1) * 0.012;
      return { name: 'path.add', args: { points: [...P(ax, ay), ...P((ax + bx) / 2 + bend, (ay + by) / 2 - bend), ...P(bx, by)], style: 'dashed', colour: '#3b2a1a', width: Math.max(3, Math.round(W / 2048) * 2), roughness: 0.35 } };
    }),
    'Roads between the towns',
    60_000,
  );
  const roadIds = roads.results.map((r) => r.result.id);
  step(`roads: ${roadIds.length} paths between the towns (${roadIds.join(', ')}) - one undo step`);
  const kingdom = outline(W * 0.47, H * 0.56, W * 0.16, 0.9, 11, 24).slice(0, 24);
  const march = outline(W * 0.6, H * 0.47, W * 0.07, 1, 23, 12).slice(0, 12);
  const terr = await command(
    [
      { name: 'territory.add', args: { name: 'Kingdom of Aster', points: kingdom, coastSnap: true, landOnly: true, snapRadius: Math.round(W / 12), colour: '#b03a2e', borderWidth: Math.max(4, Math.round(W / 1024)), borderStyle: 'dash', innerOpacity: 0.22, smoothing: 0.5 } },
      { name: 'territory.add', args: { name: 'Eastern March', points: march, coastSnap: true, landOnly: true, snapRadius: Math.round(W / 24), colour: '#2e6fb0', borderWidth: Math.max(4, Math.round(W / 1024)), borderStyle: 'solid', innerOpacity: 0.25, smoothing: 0.5, sort: 1 } },
      { name: 'territory.list', args: {} },
    ],
    'Territories',
    60_000,
  );
  const terrList = terr.results[2].result;
  step(`territories: ${terrList.territories.map((t) => `${t.name} (${t.area.text})`).join('; ')}; snapped ${terr.results[0].result.snapped ?? '?'} + ${terr.results[1].result.snapped ?? '?'} points`);
  summary.paths = { roads: roadIds.length, territories: terrList };

  const save = async (name) => {
    const png = await bridge('GET', '/screenshot');
    const file = path.join(outDir, name);
    writeFileSync(file, png);
    step(`screenshot: ${file} (${png.length} bytes)`);
    return file;
  };
  await command([{ name: 'camera.fit', args: {} }]);
  await new Promise((r) => setTimeout(r, 1500));
  const shotOut = await save('demo-zoomed-out.png');

  if (forestLayer) {
    const fx = W * 0.42;
    const fy = H * 0.45;
    const box = { x: Math.round(fx - W * 0.04), y: Math.round(fy - H * 0.05), width: Math.round(W * 0.06), height: Math.round(H * 0.08) };
    const sel = await command([{ name: 'select.set', args: { layerId: forestLayer, bbox: box } }]);
    const selected = sel.results[0].result;
    await command([{ name: 'transform.apply', args: { rotate: 25, scale: 1.3, dx: Math.round(W * 0.01) } }], 'Transform the selection', 120_000);
    await command([{ name: 'tool.set', args: { toolId: 'select' } }, { name: 'camera.fit', args: { ...box, padding: 48 } }]);
    await new Promise((r) => setTimeout(r, 1500));
    step(`selection: ${selected.count} trees selected, rotated 25 deg, scaled 1.3x, moved`);
    await save('demo-selection.png');
  }
  const t = townSpots[0];
  await command([{ name: 'camera.set', args: { centerX: Math.round(W * t[0]), centerY: Math.round(H * t[1]), zoom: 1 } }]);
  await new Promise((r) => setTimeout(r, 1500));
  await save('demo-zoomed-in.png');

  // Phase 5: a road being edited - a point inserted and dragged, the edit tool showing its gizmo.
  if (roadIds.length) {
    const id = roadIds[0];
    const [ax, ay] = townSpots[0];
    const [bx, by] = townSpots[1];
    await command([{ name: 'path.insertPoint', args: { id, after: 0, x: Math.round(W * (ax * 0.75 + bx * 0.25)), y: Math.round(H * (ay * 0.75 + by * 0.25)) } }], 'Insert a road point');
    await command([{ name: 'path.movePoint', args: { id, index: 1, x: Math.round(W * (ax * 0.75 + bx * 0.25) + W * 0.01), y: Math.round(H * (ay * 0.75 + by * 0.25)) } }], 'Move a road point');
    const pad = 0.03;
    const box = { x: Math.round(W * (Math.min(ax, bx) - pad)), y: Math.round(H * (Math.min(ay, by) - pad * 2)), width: Math.round(W * (Math.abs(bx - ax) + pad * 2)), height: Math.round(H * (Math.abs(by - ay) + pad * 4)) };
    await command([{ name: 'tool.set', args: { toolId: 'pathEdit' } }, { name: 'path.select', args: { id, point: 1 } }, { name: 'camera.fit', args: { ...box, padding: 64 } }]);
    await new Promise((r) => setTimeout(r, 1500));
    step(`path edit: road ${id} got a new point and it was dragged (gizmo on screen)`);
    await save('demo-path-edit.png');
    await command([{ name: 'path.select', args: { id: null } }, { name: 'tool.set', args: { toolId: 'select' } }]);
  }
  await command([{ name: 'camera.fit', args: {} }]);

  // Phase 6: names and cartography. Town names and the kingdom names come from the name generator
  // (random tables tagged names:<kind>, seeded - same names every run); the kingdom's label is
  // fitted to its territory (the curve is copied once into the label's own spline), the sea gets a
  // sagging arc, and a title cartouche, a frame, a compass rose over rhumb lines and a scale bar
  // finish the map. One undo step per batch.
  const roll = async (kind, seed, count, fallback) => {
    try {
      const r = (await command([{ name: 'name.generate', args: { kind, seed, count } }])).results[0].result;
      return r.names?.length ? r.names : [r.text];
    } catch (e) {
      step(`names: ${kind} generator unavailable (${e.message}) - fixed names instead`);
      return fallback;
    }
  };
  // Small tables repeat: roll plenty, keep distinct names, prefer ones without a "(gloss)".
  const townPool = await roll('settlement', 61, 40, ['Highcastle', 'Brindle', 'Oakmere', 'Saltby', 'Wren Ford']);
  const distinct = [...new Set(townPool.map((n) => n.trim()))];
  const townNames = [...distinct.filter((n) => !n.includes('(')), ...distinct.filter((n) => n.includes('('))].slice(0, townSpots.length);
  for (const f of ['Highcastle', 'Brindle', 'Oakmere', 'Saltby', 'Wren Ford']) if (townNames.length < townSpots.length && !townNames.includes(f)) townNames.push(f);
  const [kingdomName] = await roll('country', 7, 1, ['Aster']);
  const [marchName] = await roll('region', 11, 1, ['Eastern March']);
  const [seaName] = await roll('water', 5, 1, ['The Sapphire Sea']);
  const named = await command(
    [
      ...townSpots.map(([fx, fy], i) => ({ name: 'label.add', args: { text: townNames[i % townNames.length], x: Math.round(W * fx), y: Math.round(H * (fy - 0.028)), preset: i === 0 ? 'city' : 'town', select: false } })),
      { name: 'label.add', args: { text: `Kingdom of ${kingdomName}`, x: Math.round(W * 0.47), y: Math.round(H * 0.6), preset: 'country', letterSpacing: 0.06, select: false } },
      { name: 'label.add', args: { text: marchName, x: Math.round(W * 0.6), y: Math.round(H * 0.44), preset: 'region', curve: 0.2, select: false } },
      { name: 'label.add', args: { text: seaName, x: Math.round(W * 0.16), y: Math.round(H * 0.3), preset: 'water', curve: -0.25, select: false } },
    ],
    'Name the map',
    60_000,
  );
  const labelIds = named.results.map((r) => r.result.id);
  const kingdomLabel = labelIds[townSpots.length];
  const kingdomTerr = terr.results[0].result.id;
  await command([{ name: 'label.fitToPath', args: { id: kingdomLabel, target: kingdomTerr } }], 'Curve the kingdom name along its territory');
  step(`labels: ${townSpots.length} towns (${townNames.join(', ')}), "Kingdom of ${kingdomName}" fitted to its territory, "${marchName}", "${seaName}"`);

  const styles = (await command([{ name: 'overlay.styles', args: {} }])).results[0].result;
  const compass = styles.compasses?.[0]?.id ?? '';
  const carto = await command(
    [
      { name: 'box.add', args: { cx: Math.round(W * 0.5), cy: Math.round(H * 0.085), width: Math.round(W * 0.3), height: Math.round(H * 0.085), texture: 'fancy_paper' } },
      { name: 'label.add', args: { text: 'The Isle of Aster', x: Math.round(W * 0.5), y: Math.round(H * 0.085), preset: 'country', select: false } },
      { name: 'frame.set', args: { texture: 'celtic_dotted' } },
      { name: 'windrose.add', args: { x: Math.round(W * 0.86), y: Math.round(H * 0.78), outerRadius: Math.round(W * 0.7), divisions: 16, circles: 1 } },
      { name: 'compass.add', args: { x: Math.round(W * 0.86), y: Math.round(H * 0.78), assetId: compass } },
      { name: 'scaleBar.add', args: { x: Math.round(W * 0.06), y: Math.round(H * 0.92) } },
    ],
    'Cartouche, frame, compass and scale bar',
    60_000,
  );
  const bar = carto.results[5].result.item;
  step(`cartography: title cartouche, frame (celtic_dotted), rhumb lines + compass (${compass || 'built-in rose'}), scale bar ${bar.segments} x ${bar.segmentUnits} ${styles.units.label} (${Math.round(bar.lengthPx)} px)`);
  summary.labels = { towns: townNames, kingdom: kingdomName, march: marchName, sea: seaName };

  await command([{ name: 'select.clear', args: {} }, { name: 'tool.set', args: { toolId: 'select' } }, { name: 'camera.fit', args: {} }]);
  await new Promise((r) => setTimeout(r, 2500));
  await save('demo-named-map.png');
  // The kingdom name along its territory, and the town names, close up.
  await command([{ name: 'camera.fit', args: { x: Math.round(W * 0.3), y: Math.round(H * 0.38), width: Math.round(W * 0.36), height: Math.round(H * 0.34), padding: 32 } }]);
  await new Promise((r) => setTimeout(r, 2000));
  await save('demo-labels-zoomed-in.png');
  // A label being edited in place: caret in the text, the gizmo on screen (framed wide enough).
  const editId = labelIds[0];
  const [ex0, ey0] = townSpots[0];
  await command([{ name: 'tool.set', args: { toolId: 'label' } }, { name: 'label.edit', args: { id: editId, text: `${townNames[0]} Keep` } }, { name: 'camera.fit', args: { x: Math.round(W * (ex0 - 0.08)), y: Math.round(H * (ey0 - 0.1)), width: Math.round(W * 0.16), height: Math.round(H * 0.14), padding: 48 } }]);
  await new Promise((r) => setTimeout(r, 2000));
  await save('demo-label-editing.png');
  await command([{ name: 'label.edit', args: { end: 'commit' } }, { name: 'tool.set', args: { toolId: 'select' } }]);
  step(`label edit: "${townNames[0]}" -> "${townNames[0]} Keep" typed in place, committed (one undo step)`);
  await command([{ name: 'camera.fit', args: {} }]);

  const shot = shotOut;

  // ---------------------------------------------------------------- Phase 8: atlas mode
  // Real entities to link to (reference, never duplicate): a campaign with an NPC and a faction,
  // and world articles for the towns. Pins store links; the names shown are the entities' LIVE names.
  const campaign = await api('POST', '/campaigns', { world_id: world.id, name: 'Demo campaign' });
  const faction = await api('POST', '/factions', { campaign_id: campaign.id, name: `Crown of ${kingdomName}`, faction_type: 'kingdom', color: '#2f5d8a' });
  const npc = await api('POST', '/creatures', { campaign_id: campaign.id, category: 'npc', name: 'Mirela Voss', slug: `mirela-voss-${Date.now().toString(36)}`, profession: 'Spymaster', description: 'Keeps the crown\'s secrets.' });
  const articles = [];
  for (const [i, name] of townNames.entries()) {
    articles.push(await api('POST', '/articles', { world_id: world.id, category: 'location', name, visibility: i === 0 ? 'player' : 'gm', body: `<p>${name}, ${i === 0 ? 'the royal seat' : 'a market town'} of ${kingdomName}.</p>` }));
  }
  step(`entities: campaign "${campaign.name}", faction "${faction.name}", NPC "${npc.name}", ${articles.length} town articles`);

  const groups = await command(
    [
      { name: 'pinGroup.add', args: { name: 'Cities', colour: '#b23a2a', glyph: 'city' } },
      { name: 'pinGroup.add', args: { name: 'GM notes', colour: '#2f5d62', glyph: 'note', gmOnly: true } },
    ],
    'Pin groups',
  );
  const [cities, gmNotes] = groups.results.map((r) => r.result.id);
  const pinCmds = townSpots.map(([fx, fy], i) => ({ name: 'pin.add', args: { x: Math.round(W * fx), y: Math.round(H * fy), group: cities, link: { type: 'article', id: articles[i].id } } }));
  pinCmds.push({ name: 'pin.add', args: { x: Math.round(W * 0.52), y: Math.round(H * 0.58), group: cities, link: { type: 'npc', id: npc.id }, gmOnly: true } });
  pinCmds.push({ name: 'pin.add', args: { x: Math.round(W * 0.62), y: Math.round(H * 0.48), group: gmNotes, link: { type: 'faction', id: faction.id } } });
  pinCmds.push({ name: 'territory.linkFaction', args: { id: kingdomTerr, factionId: faction.id } });
  const pins = await command(pinCmds, 'Pins on the towns + the kingdom linked to its faction', 60_000);
    const resolved = (await command([{ name: 'link.resolve', args: { refresh: true, timeoutMs: 10000 } }])).results[0].result.links;
  // The territory's colour once the faction resolved (territory.linkFaction answers before that).
  const linkedColour = resolved.find((l) => l.type === 'faction')?.colour ?? '?';
  step(`pins: ${townSpots.length} town pins linked to articles, a GM-only NPC pin, a GM-only "GM notes" group; kingdom -> "${faction.name}" (${linkedColour}); live names: ${resolved.map((l) => l.name ?? l.state).join(', ')}`);
  summary.atlas = { pins: pinCmds.length - 1, faction: faction.name, territoryColour: linkedColour };
  await command([{ name: 'camera.fit', args: { x: Math.round(W * 0.3), y: Math.round(H * 0.38), width: Math.round(W * 0.4), height: Math.round(H * 0.32), padding: 32 } }]);
  await new Promise((r) => setTimeout(r, 2500));
  await save('demo-pins-and-faction.png');
  await command([{ name: 'camera.fit', args: {} }]);

  // Detail map of the capital: crop -> child project at 8K, opened, breadcrumb back.
  const [cx0, cy0] = townSpots[0];
  const detail = (await command([{ name: 'detail.create', args: { rect: { x: Math.round(W * (cx0 - 0.06)), y: Math.round(H * (cy0 - 0.08)), width: Math.round(W * 0.12), height: Math.round(H * 0.12) }, name: townNames[0], resolution: '8k' } }], 'Detail map', 600_000)).results[0].result;
  step(`detail map: "${townNames[0]}" ${detail.width}x${detail.height} (project ${detail.projectId})`);

  // Publish (GM render + player render without the GM-only group), then the Atlas page.
  const pub = (await command([{ name: 'project.publish', args: { wait: true } }], undefined, 900_000)).results[0].result;
  for (const a of [pub.renderedAssetId, pub.playerAssetId]) if (a && !extraAssetIds.includes(a)) extraAssetIds.push(a);
  step(`published: ${pub.steps?.join(', ') ?? ''} (gm ${pub.renderedAssetId}, player ${pub.playerAssetId}, ${pub.ms} ms)`);
  await command([{ name: 'atlas.setHero', args: { worldId: world.id, projectId } }]);
  await command([{ name: 'project.open', args: { projectId: detail.projectId } }], undefined, 180_000);
  await command([{ name: 'camera.fit', args: {} }]);
  await new Promise((r) => setTimeout(r, 2500));
  await save('demo-detail-map.png');
  await command([{ name: 'project.save' }], undefined, 300_000);
  await command([{ name: 'project.open', args: { projectId } }], undefined, 180_000);
  await command([{ name: 'app.navigate', args: { to: 'atlas', worldId: world.id, rest: '?preview=gm' } }]);
  await new Promise((r) => setTimeout(r, 4000));
  await save('demo-atlas-page.png');
  await command([{ name: 'app.navigate', args: { to: 'atlas', worldId: world.id, rest: '?preview=players' } }]);
  await new Promise((r) => setTimeout(r, 4000));
  await save('demo-atlas-players.png');
  const playerView = await api('GET', `/atlas/projects/${projectId}/view?player=true`);
  const gmPinGone = !playerView.pins.some((p) => p.link?.id === npc.id || p.layer === gmNotes);
  step(`player preview: ${playerView.pins.length} pins visible, GM-only NPC pin and "GM notes" group absent: ${gmPinGone}`);
  if (!gmPinGone) throw new Error('a GM-only pin reached the player view');
  summary.atlas.playerPins = playerView.pins.length;
  await command([{ name: 'app.navigate', args: { to: 'atlas', worldId: world.id, rest: '?preview=gm' } }]);

  // Import the user's Wonderdraft backup map, if this PC has one.
  const wdMaps = await api('GET', '/wonderdraft/maps').catch(() => null);
  const wdList = Array.isArray(wdMaps) ? wdMaps : (wdMaps?.maps ?? []);
  const wdFile = wdList.map((m) => m.path).filter(Boolean).sort().at(-1);
  if (wdFile) {
    const imp = (await command([{ name: 'project.importWonderdraft', args: { path: wdFile, worldId: world.id } }], undefined, 600_000)).results[0].result;
    step(`wonderdraft import: ${path.basename(wdFile)} -> project ${imp.projectId}; ${typeof imp.report?.summary === 'string' ? imp.report.summary : JSON.stringify(imp.report?.summary ?? imp.report?.counts ?? {})}`);
    await command([{ name: 'project.open', args: { projectId: imp.projectId } }], undefined, 180_000);
    await command([{ name: 'camera.fit', args: {} }]);
    await new Promise((r) => setTimeout(r, 3000));
    await save('demo-wonderdraft-import.png');
    summary.atlas.wonderdraft = { file: path.basename(wdFile), projectId: imp.projectId };
    await command([{ name: 'project.open', args: { projectId } }], undefined, 180_000);
  } else step('wonderdraft import: no .wonderdraft_map found on this PC - skipped');

  const saved = await command([{ name: 'project.save' }], undefined, 300_000);
  step(`saved: revision ${saved.results[0].result.revision}`);

  const exported = await command([{ name: 'project.export' }], undefined, 900_000);
  const ex = exported.results[0].result;
  exportAssetId = ex.assetId;
  step(`exported: asset ${ex.assetId} ${ex.width}x${ex.height}, ${ex.pyramidLevels} pyramid levels, ${ex.ms} ms -> ${ex.url}`);

  const doc = await documentQuery(['project', 'layers', 'history', 'save']);
  Object.assign(summary, {
    project: doc.project,
    save: doc.save.status,
    layers: doc.layers.filter((l) => l.raster).map((l) => `${l.name} (${l.tiles} tiles)`),
    history: doc.history.labels,
    screenshot: shot,
    export: ex.url,
  });

  // ---------------------------------------------------------------------------------------------
  // Phase 9: snapshot + restore, a map started from a built-in template, a region export, a hotkey
  // remapped through the bridge, and a soak sample. Each step needs its commands registered: a
  // missing one is reported and skipped, never fatal (`--no-phase9` skips the lot).
  if (!flag('no-phase9')) {
    const names = new Set(schema.commands.map((c) => c.name));
    const p9 = (summary.phase9 = {});
    const optional = async (label, needs, fn) => {
      const missing = needs.filter((n) => !names.has(n));
      if (missing.length) {
        step(`phase 9 ${label}: SKIPPED - not registered: ${missing.join(', ')}`);
        p9[label] = { skipped: missing };
        return;
      }
      try {
        p9[label] = (await fn()) ?? 'ok';
      } catch (e) {
        step(`phase 9 ${label}: FAILED - ${e instanceof Error ? e.message.split('\n')[0] : String(e)}`);
        p9[label] = { error: e instanceof Error ? e.message : String(e) };
      }
    };
    const labelCount = async () => ((r) => r.total ?? r.labels?.length ?? null)((await command([{ name: 'label.list', args: {} }])).results[0].result);

    // Snapshot, change something, restore: the change is gone, and the server kept an automatic
    // "Before restoring" snapshot that would bring it back.
    await optional('snapshot', ['snapshot.create', 'snapshot.restore', 'snapshot.list'], async () => {
      const before = await labelCount();
      const snap = (await command([{ name: 'snapshot.create', args: { name: 'Demo: before the volcano' } }], undefined, 300_000)).results[0].result;
      await command([{ name: 'label.add', args: { text: 'Mount Doomish', x: Math.round(W * 0.6), y: Math.round(H * 0.36), preset: 'terrain', select: false } }], 'A volcano label');
      const withLabel = await labelCount();
      await command([{ name: 'snapshot.restore', args: { id: snap.id } }], undefined, 300_000);
      const after = await labelCount();
      const list = (await command([{ name: 'snapshot.list', args: {} }])).results[0].result;
      const autos = (Array.isArray(list) ? list : (list.snapshots ?? [])).filter((s) => s.auto).map((s) => s.name);
      step(`snapshot "${snap.name}": labels ${before} -> ${withLabel} (added one) -> restored ${after}; automatic: ${autos.join('; ') || 'none'}`);
      if (after !== before) throw new Error(`restore left ${after} labels, expected ${before}`);
      return { snapshot: snap.id, labels: { before, withLabel, after }, automatic: autos };
    });

    // A region export: the capital and its surroundings at 2x.
    await optional('regionExport', ['project.export'], async () => {
      const [cx, cy] = [W * 0.5, H * 0.56];
      const region = { x: Math.round(cx - W * 0.06), y: Math.round(cy - H * 0.06), width: Math.round(W * 0.12), height: Math.round(H * 0.12) };
      const ex = (await command([{ name: 'project.export', args: { region, scale: 2 } }], undefined, 900_000)).results[0].result;
      if (ex.assetId) extraAssetIds.push(ex.assetId);
      step(`region export: ${region.width}x${region.height} px at 2x -> ${ex.width}x${ex.height}, ${ex.ms} ms -> ${ex.url}`);
      if (ex.width !== region.width * 2) throw new Error(`expected ${region.width * 2} px wide, got ${ex.width}`);
      return { region, width: ex.width, height: ex.height, url: ex.url };
    });

    // A remapped hotkey through the bridge: the wizard's binding on a spare chord, read back from
    // hotkey.list, then put back to its default (it persists on this PC otherwise).
    await optional('hotkey', ['hotkey.set', 'hotkey.list', 'hotkey.reset'], async () => {
      const rows = (await command([{ name: 'hotkey.list', args: { mode: 'atlas' } }])).results[0].result;
      const target = rows.find((r) => /landmass|wizard/i.test(`${r.id} ${r.label}`)) ?? rows.find((r) => r.atlas !== null);
      const key = 'Ctrl+Alt+J';
      const set = (await command([{ name: 'hotkey.set', args: { command: target.id, key, mode: 'atlas' } }])).results[0].result;
      const live = (await command([{ name: 'hotkey.list', args: { customisedOnly: true } }])).results[0].result.find((r) => r.id === target.id);
      await command([{ name: 'hotkey.reset', args: { command: target.id } }]);
      const back = (await command([{ name: 'hotkey.list', args: { mode: 'atlas' } }])).results[0].result.find((r) => r.id === target.id);
      step(`hotkey: "${target.label}" ${target.atlas || '(none)'} -> ${set.atlas} (hotkey.list says ${live?.atlas}), reset -> ${back?.atlas || '(none)'}`);
      if (live?.atlas !== key) throw new Error(`hotkey.list shows ${live?.atlas}, expected ${key}`);
      return { command: target.id, default: target.atlas, remapped: set.atlas, reset: back?.atlas };
    });

    // A short soak sample: what the hour-long soak reads every 30 s (heap after GC when the shell
    // runs with WW_EXPOSE_GC=1, GPU cache vs budget, tiles, undo, governor, frames).
    await optional('soakSample', ['soak.sample'], async () => {
      const s = (await command([{ name: 'soak.sample', args: { gc: true } }])).results[0].result;
      const mb = (b) => (typeof b === 'number' ? `${Math.round(b / 1048576)} MB` : 'n/a');
      step(`soak sample: heap ${mb(s.heap?.usedBytes)}${s.heap?.afterGc ? ' (after GC)' : ''}, GPU ${mb(s.gpu?.bytes)} of ${mb(s.gpu?.budget)}, tiles ${s.tiles?.count ?? 'n/a'} (${mb(s.tiles?.bytes)}), undo ${mb(s.undo?.ramBytes)} RAM / ${mb(s.undo?.diskBytes)} disk, governor step ${s.governor?.step}, ${s.governor?.contextLosses ?? 0} context losses, frames p95 ${s.frames?.intervalP95 ?? 'n/a'} ms, ${s.domNodes} DOM nodes (${s.renderer})`);
      return { heapMb: s.heap ? Math.round(s.heap.usedBytes / 1048576) : null, gpuMb: s.gpu ? Math.round(s.gpu.bytes / 1048576) : null, governor: s.governor?.step ?? null, renderer: s.renderer };
    });

    // A new map from the Continent built-in (a recipe of automation commands over a blank map),
    // screenshotted, then back to the demo map. It lives in the scratch world (deleted at the end).
    await optional('template', ['template.list', 'template.start'], async () => {
      const list = (await command([{ name: 'template.list', args: { mode: 'atlas' } }])).results[0].result;
      const builtin = list.find((t) => t.builtin && /continent/i.test(`${t.id} ${t.name}`)) ?? list.find((t) => t.builtin);
      const made = (await command([{ name: 'template.start', args: { builtin: builtin.id, name: 'Demo from template', worldId: world.id } }], undefined, 600_000)).results[0].result;
      await command([{ name: 'camera.fit', args: {} }]);
      await new Promise((r) => setTimeout(r, 2500));
      await save('demo-template-continent.png');
      step(`template: "${builtin.name}" -> new map ${made.projectId} (${list.length} templates listed)`);
      await command([{ name: 'project.open', args: { projectId } }], undefined, 180_000);
      return { builtin: builtin.id, projectId: made.projectId };
    });
  }

  // ---------------------------------------------------------------------------------------------
  // Phase 7: a two-room battlemap (walls, a door, a light) -> sent to a campaign map -> a token on
  // the map page whose sight stops at the wall -> the door opened -> a re-send that keeps the
  // token and the explored fog -> saved to the map library -> a Universal VTT export.
  if (!flag('no-battlemap')) {
    const sq = 140;
    const bm = await command(
      [{ name: 'project.create', args: { worldId: world.id, campaignId: campaign.id, name: 'Demo Crypt', mode: 'battlemap', squaresX: 20, squaresY: 10, pxPerSquare: sq } }],
      undefined,
      180_000,
    );
    battleProjectId = bm.results[0].result.projectId;
    step(`battlemap: created + opened ${battleProjectId} (20 x 10 squares at ${sq} px)`);
    // Room A (squares 1-9) and room B (9-18) share the wall at x = 9 squares; a door in the middle
    // of it, a torch in room A. Corners are on square corners, so they land on the play map's grid.
    const s = (n) => n * sq;
    const rooms = await command(
      [
        { name: 'wall.add', args: { points: [s(1), s(1), s(9), s(1), s(9), s(9), s(1), s(9)], closed: true } },
        { name: 'wall.add', args: { points: [s(9), s(1), s(18), s(1), s(18), s(9), s(9), s(9)] } },
        { name: 'door.add', args: { x: s(9), y: s(5) } },
        { name: 'light.add', args: { x: s(5) - sq / 2, y: s(5) - sq / 2, bright: 20, dim: 40, colour: '#ffb35c', flicker: 'torch' } },
        { name: 'camera.fit', args: {} },
      ],
      'Two rooms, a door and a torch',
      60_000,
    );
    const door = rooms.results[2].result;
    step(`battlemap: 2 walls, door ${door.id} at [${door.points.join(', ')}], torch ${rooms.results[3].result.id} - one undo step`);
    const bmShot = await save('battlemap-editor.png');

    const send1 = (await command([{ name: 'project.sendToMap', args: { campaignId: campaign.id, mapName: 'Demo Crypt' } }], undefined, 900_000)).results[0].result;
    if (send1.status !== 'ok') throw new Error(`send: ${JSON.stringify(send1)}`);
    battleMapId = send1.mapId;
    const floor = send1.floors[0];
    for (const f of send1.floors) if (f.assetId) extraAssetIds.push(f.assetId);
    step(`sent: map ${send1.mapId} (created ${send1.createdMap}), floor ${floor.id} <- editor floor ${floor.editorFloorId}`);

    // A token in room A, fog on: its line of sight stops at the shared wall and the closed door.
    const mapFloor = await api('GET', `/map-floors/${floor.id}`);
    const stage = mapFloor.raw_data?.authoredStage;
    const k = stage?.fitScale ?? 18 / sq;
    const fitX = stage ? (stage.width - mapFloor.width * k) / 2 : 0;
    const fitY = stage ? (stage.height - mapFloor.height * k) / 2 : 0;
    const token = await api('POST', `/map-floors/${floor.id}/tokens`, { name: 'Scout', x: fitX + s(3) * k, y: fitY + s(5) * k, size: 18 * 0.9 });
    const long = Math.max(mapFloor.width, mapFloor.height);
    const fog = { enabled: true, cols: Math.max(1, Math.round((mapFloor.width / long) * 120)), rows: Math.max(1, Math.round((mapFloor.height / long) * 120)), explored: '' };
    await api('PATCH', `/map-floors/${floor.id}`, { raw_data: { ...mapFloor.raw_data, fog } });
    await command([{ name: 'app.navigate', args: { to: 'maps', worldId: world.id, campaignId: campaign.id, rest: `/${send1.mapId}` } }]);
    // Don't trust the navigate: a page that can't find the map redirects. Wait until the map page is
    // really up with its background drawn, or fail.
    let at = null;
    for (let i = 0; i < 60; i++) {
      at = (await command([{ name: 'app.location', args: {} }])).results[0].result;
      if (/\/maps\/[^/]+$/.test(at.path) && at.playMap.backgroundReady) break;
      await new Promise((r) => setTimeout(r, 500));
    }
    if (!(/\/maps\/[^/]+$/.test(at.path) && at.playMap.backgroundReady)) throw new Error(`map page did not open: ${JSON.stringify(at)}`);
    await new Promise((r) => setTimeout(r, 2500)); // fog sweep + debounce
    const closedShot = await save('battlemap-map-door-closed.png');
    step(`map page: token "${token.name}" at stage (${token.x.toFixed(1)}, ${token.y.toFixed(1)}); fog on - sight stops at the wall (${path.basename(closedShot)})`);

    const opened = (mapFloor.doors ?? []).map((d) => (d.id === door.id ? { ...d, open: true } : d));
    await api('PATCH', `/map-floors/${floor.id}`, { doors: opened });
    await new Promise((r) => setTimeout(r, 3000));
    const openShot = await save('battlemap-map-door-open.png');
    step(`door opened on the map page - sight passes into room B (${path.basename(openShot)})`);

    // Re-send from the editor: tokens and the explored fog stay; the door keeps its open state.
    await command([{ name: 'app.navigate', args: { to: 'editor', projectId: battleProjectId } }], undefined, 180_000);
    await command([{ name: 'light.add', args: { x: s(14) - sq / 2, y: s(5) - sq / 2, bright: 10, dim: 20, colour: '#8fb6ff', flicker: 'pulse' } }], 'A second light');
    const send2 = (await command([{ name: 'project.sendToMap', args: {} }], undefined, 900_000)).results[0].result;
    if (send2.status !== 'ok') throw new Error(`re-send: ${JSON.stringify(send2)}`);
    for (const f of send2.floors) if (f.assetId) extraAssetIds.push(f.assetId);
    const after = await api('GET', `/map-floors/${floor.id}`);
    const tokensAfter = await api('GET', `/map-floors/${floor.id}/tokens`);
    const keptToken = tokensAfter.some((t) => t.id === token.id);
    const keptFog = after.raw_data?.fog?.enabled === true;
    const doorStill = (after.doors ?? []).find((d) => d.id === door.id)?.open === true;
    step(`re-sent: same map ${send2.mapId === send1.mapId}, token kept ${keptToken}, fog kept ${keptFog}, door still open ${doorStill}, lights now ${after.lighting?.lights?.length ?? 0}`);
    if (!keptToken || !keptFog) throw new Error('re-send lost the token or the fog');

    const lib = (await command([{ name: 'project.saveToLibrary', args: { addTags: ['site:crypt', 'encounter:ambush'] } }], undefined, 900_000)).results[0].result;
    libraryMapId = lib.mapId ?? lib.libraryMapId ?? null;
    for (const f of lib.floors ?? []) if (f.assetId) extraAssetIds.push(f.assetId);
    step(`library: saved as ${libraryMapId} (${JSON.stringify(lib.tags ?? [])})`);

    const vtt = (await command([{ name: 'vtt.export', args: { pxPerGrid: 100 } }], undefined, 900_000)).results[0].result.files[0];
    step(`vtt: ${vtt.fileName} ${vtt.width}x${vtt.height}, ${vtt.bytes} bytes, ${JSON.stringify(vtt.summary)} -> ${vtt.url}`);

    summary.battlemap = { project: battleProjectId, map: send1.mapId, floor: floor.id, token: token.id, keptToken, keptFog, doorStill, library: libraryMapId, vtt: vtt.fileName, screenshots: [bmShot, closedShot, openShot] };
  }
} catch (e) {
  console.error(`\n[demo] FAILED: ${e instanceof Error ? e.message : String(e)}`);
  process.exitCode = 1;
} finally {
  if (!flag('keep') && world) {
    // Leave the editor first, so it doesn't autosave into a deleted project.
    await command([{ name: 'app.navigate', args: { to: 'home' } }]).catch(() => undefined);
    if (projectId) await api('DELETE', `/map-projects/${projectId}`).catch((e) => console.warn(`[demo] cleanup: ${e.message}`));
    if (battleProjectId) await api('DELETE', `/map-projects/${battleProjectId}`).catch((e) => console.warn(`[demo] cleanup: ${e.message}`));
    // The library map has no campaign, so the world delete would leave it behind.
    if (libraryMapId) await api('DELETE', `/map-library/${libraryMapId}`).catch((e) => console.warn(`[demo] cleanup: ${e.message}`));
    if (battleMapId) await api('DELETE', `/maps/${battleMapId}`).catch(() => undefined);
    // An export is an asset, not part of the world: deleting the world leaves it (and its PNG +
    // pyramid on disk) behind, so delete it explicitly.
    for (const a of extraAssetIds) if (a !== exportAssetId) await api('DELETE', `/assets/${a}`).catch(() => undefined);
    if (exportAssetId) await api('DELETE', `/assets/${exportAssetId}`).catch((e) => console.warn(`[demo] cleanup: ${e.message}`));
    await api('DELETE', `/worlds/${world.id}`).catch((e) => console.warn(`[demo] cleanup: ${e.message}`));
    // A world delete cascades to everything in it (alembic b4f9e2a7c3d1): its campaigns, maps and
    // map projects - including any made from a template - and sweeps their tile folders. Check it.
    const left = await fetch(`${API}/worlds/${world.id}`).then((r) => r.status).catch(() => 0);
    const projectsLeft = await api('GET', `/map-projects?world_id=${world.id}`).then((p) => p.items?.length ?? 0).catch(() => 0);
    if (left !== 404 || projectsLeft) console.warn(`[demo] cleanup: the world answers ${left} and ${projectsLeft} map projects are left`);
    step(`scratch world, maps and exports deleted${left === 404 && !projectsLeft ? ' (verified: nothing left)' : ''} (pass --keep to keep them)`);
  } else if (world) step(`kept: world ${world.id}, map ${projectId}`);
}

if (!process.exitCode) {
  console.log('\n=== Automation demo summary ===');
  console.log(JSON.stringify(summary, null, 2));
}
