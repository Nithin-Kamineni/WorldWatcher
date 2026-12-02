/** Plan/10 §4.8 automation: the Globe view (GLB5/GLB6). View state only - nothing here writes the
 * document or records an undo step. What needs the GPU (waiting for the texture, a screenshot)
 * goes through the scene's `GlobeSurface` (editor/render/GlobeView.ts); without one (node tests)
 * those parts are skipped or refused. */
import type { Editor } from '../Editor';
import type { PointerSample } from '../tools/types';
import { formatLonLat, type GlobeCamera } from '../globe/globeMath';
import { globeAvailable, globeShown, globeSurface, globeUi, hideGlobe, setGlobeOptions, showGlobe } from '../globe/globeState';
import { AutomationError, type CommandRegistry } from './registry';
import { S } from './schema';

const NO_GLOBE = 'This map has no globe view: only 2:1 equirectangular atlas maps do (canvas.makeGlobeReady pads a map to 2:1).';
const NOT_SHOWN = 'The globe is not showing - run globe.show first.';

const LON = S.num('Longitude in degrees (-180..180, east positive).', { minimum: -360, maximum: 360 });
const LAT = S.num('Latitude in degrees (-90..90, north positive).', { minimum: -90, maximum: 90 });
const ZOOM = S.num('Globe zoom: 1 = the whole globe; the most is ~1/12 of the circumference across the screen.', { minimum: 1, maximum: 1000 });

function cameraInfo(cam: GlobeCamera) {
  return { lon: cam.lon, lat: cam.lat, zoom: cam.zoom, maxZoom: cam.maxZoom(), radiusPx: cam.radius(), centre: formatLonLat({ lon: cam.lon, lat: cam.lat }, 1) };
}

export function globeStateOf(ed: Editor) {
  const ui = globeUi(ed);
  return {
    available: globeAvailable(ed),
    shown: globeShown(ed),
    camera: cameraInfo(ui.camera),
    graticule: ui.graticule,
    lighting: ui.lighting,
    texture: globeSurface(ed)?.stats() ?? null,
  };
}

function needGlobe(ed: Editor): void {
  if (!globeAvailable(ed)) throw new AutomationError(NO_GLOBE);
}

export function registerGlobeCommands(r: CommandRegistry): void {
  r.register<{ lon?: number; lat?: number; zoom?: number; wait?: boolean }>({
    name: 'globe.show',
    title: 'Show the globe',
    description:
      "Switch the editor to the Globe view (Flat | Globe, Alt+G) - equirectangular atlas maps only. Centres on the flat view's centre at about its scale unless lon / lat / zoom are given. By default waits until the globe texture reflects the whole map. Returns { shown, ms, camera, texture }.",
    args: S.obj({ lon: LON, lat: LAT, zoom: ZOOM, wait: S.bool('Wait for the globe texture to be up to date (default true).') }),
    run: async (ctx, a) => {
      const ed = ctx.editor();
      needGlobe(ed);
      const t0 = Date.now();
      showGlobe(ed, ctx.host.viewSize(), { lon: a.lon, lat: a.lat, zoom: a.zoom });
      if (a.wait !== false) await globeSurface(ed)?.settled();
      return { ...globeStateOf(ed), ms: Date.now() - t0 };
    },
  });

  r.register<{ here?: boolean }>({
    name: 'globe.hide',
    title: 'Back to the flat view',
    description: 'Switch back to the flat view. `here`: put the flat view on the globe\'s centre point at the globe\'s scale ("Open flat view here"); otherwise the flat view comes back where it was.',
    args: S.obj({ here: S.bool('Open the flat view at the globe\'s centre (default false).') }),
    run: (ctx, a) => {
      const ed = ctx.editor();
      hideGlobe(ed, { here: !!a.here });
      const c = ed.camera;
      return { shown: globeShown(ed), flatCamera: { x: c.x, y: c.y, zoom: c.zoom } };
    },
  });

  r.register<{ lon: number; lat: number; zoom?: number; ease?: boolean }>({
    name: 'globe.lookAt',
    title: 'Point the globe',
    description: 'Turn the globe so (lon, lat) is in the centre, north up; `zoom` 1 = the whole globe. `ease` animates there like a double-click; default jumps. The globe must be showing.',
    args: S.obj({ lon: LON, lat: LAT, zoom: ZOOM, ease: S.bool('Animate (default false: jump).') }, ['lon', 'lat']),
    run: (ctx, a) => {
      const ed = ctx.editor();
      needGlobe(ed);
      if (!globeShown(ed)) throw new AutomationError(NOT_SHOWN);
      const cam = globeUi(ed).camera;
      if (a.ease) cam.easeTo(a.lon, a.lat, a.zoom ?? cam.zoom);
      else cam.lookAt(a.lon, a.lat, a.zoom);
      return cameraInfo(cam);
    },
  });

  r.register<{ x: number; y: number }>({
    name: 'globe.pointer',
    title: 'Globe point under the pointer',
    description:
      'Where a canvas point (CSS px from the canvas\'s top-left, like a pointer event) lands on the globe: { onGlobe, x, y } in image px plus { lon, lat }, or { onGlobe: false } off the sphere. What the pin / label tools receive there - for tests and scripted placement.',
    args: S.obj({ x: S.num('Canvas x, CSS px.'), y: S.num('Canvas y, CSS px.') }, ['x', 'y']),
    run: (ctx, a) => {
      const ed = ctx.editor();
      needGlobe(ed);
      if (!globeShown(ed)) throw new AutomationError(NOT_SHOWN);
      const cam = globeUi(ed).camera;
      const ll = cam.screenToLonLat(a.x, a.y);
      if (!ll) return { onGlobe: false };
      const p = cam.screenToImage(a.x, a.y, ed.doc.canvas.width, ed.doc.canvas.height)!;
      return { onGlobe: true, x: p.x, y: p.y, lon: ll.lon, lat: ll.lat };
    },
  });

  r.register<{ tool: string; points: Array<{ x: number; y: number }>; options?: Record<string, number>; pressure?: number }>({
    name: 'globe.stroke',
    title: 'Drag a tool on the globe',
    description:
      'Run a globe tool (land brush, coast, colour / texture brush, freshwater, unexplored, stamp, scatter, eyedropper ...) along canvas points (CSS px from the canvas\'s top-left, like pointer events) on the Globe view: pointer down on the first point, a move per point, up on the last. One point = a click (a stamp). Points off the sphere are skipped, as a real drag holds its last point. The tool sees exactly what it would from the mouse: image px through the globe\'s projector, so dabs follow the globe rules (ellipse by latitude, split across the seam - one undo step). `options` sets the tool\'s options first. Returns { tool, samples, image: [{x, y}] }.',
    args: S.obj(
      {
        tool: S.str('Tool id (e.g. landBrush, landEraser, raiseCoast, colourBrush, textureBrush, freshwaterBrush, unexploredHide, unexploredReveal, stamp, scatter).'),
        points: S.arr(S.obj({ x: S.num('Canvas x, CSS px.'), y: S.num('Canvas y, CSS px.') }, ['x', 'y']), 'Canvas points, in order.'),
        options: { type: 'object', description: 'Tool options to set first (size, hardness, strength, ...).', additionalProperties: { type: 'number' } },
        pressure: S.num('Pen pressure 0..1 (default: a mouse, full).', { minimum: 0, maximum: 1 }),
      },
      ['tool', 'points'],
    ),
    run: async (ctx, a) => {
      const ed = ctx.editor();
      needGlobe(ed);
      if (!globeShown(ed)) throw new AutomationError(NOT_SHOWN);
      const tool = ed.tools.get(a.tool);
      if (!tool) throw new AutomationError(`No tool "${a.tool}".`);
      if (!tool.globe) throw new AutomationError(`"${tool.label}" works in the flat view only.`);
      if (!a.points.length) throw new AutomationError('Give at least one point.');
      if (ed.activeTool?.id !== tool.id) ed.setTool(tool.id);
      if (a.options) ed.setToolOptions(tool.id, a.options);
      const cam = globeUi(ed).camera;
      const { width, height } = ed.doc.canvas;
      const samples: Array<PointerSample> = [];
      let t = performance.now();
      for (const p of a.points) {
        const w = cam.screenToImage(p.x, p.y, width, height);
        if (!w) continue;
        t += 16;
        samples.push({ x: w.x, y: w.y, sx: p.x, sy: p.y, pressure: a.pressure ?? 0.5, pointerType: a.pressure === undefined ? 'mouse' : 'pen', time: t, button: 0, shift: false, alt: false, ctrl: false });
      }
      if (!samples.length) throw new AutomationError('No point is on the globe.');
      ed.pointerDown(samples[0]);
      for (const s of samples.slice(1)) ed.pointerMove(s);
      ed.pointerUp(samples[samples.length - 1]);
      // A click tool (stamp) places asynchronously (its layer may be added first).
      await new Promise((r) => setTimeout(r, 0));
      await ed.idle();
      return { tool: tool.id, samples: samples.length, image: samples.map((s) => ({ x: s.x, y: s.y })) };
    },
  });

  r.register<Record<string, never>>({
    name: 'globe.screenshot',
    title: 'Screenshot the globe',
    description: 'The globe as drawn (starfield, globe, projected pins - no DOM chrome) as a PNG data URL: { dataUrl, width, height }. The globe must be showing.',
    args: S.obj({}),
    run: async (ctx) => {
      const ed = ctx.editor();
      needGlobe(ed);
      if (!globeShown(ed)) throw new AutomationError(NOT_SHOWN);
      const surface = globeSurface(ed);
      if (!surface) throw new AutomationError('The globe is not drawing (graphics not started).');
      await surface.settled();
      const dataUrl = await surface.screenshot();
      const cam = globeUi(ed).camera;
      return { dataUrl, width: cam.width, height: cam.height };
    },
  });

  r.register<{ graticule?: boolean; lighting?: boolean }>({
    name: 'globe.options',
    title: 'Globe options',
    description: 'Globe view options: the 15° graticule (equator brighter) and the day / night lighting. Returns the state.',
    args: S.obj({ graticule: S.bool('Show the graticule.'), lighting: S.bool('Day / night terminator and lit atmosphere.') }),
    run: (ctx, a) => {
      const ed = ctx.editor();
      setGlobeOptions(ed, a);
      return globeStateOf(ed);
    },
  });

  r.register<Record<string, never>>({
    name: 'globe.state',
    writes: [],
    title: 'Globe state',
    description: 'Whether the map has a globe and it shows, the globe camera (lon, lat, zoom), options and the globe texture (size, dirty tiles, last update / full redraw ms, GPU bytes, pins shown).',
    args: S.obj({}),
    run: (ctx) => globeStateOf(ctx.editor()),
  });
}
