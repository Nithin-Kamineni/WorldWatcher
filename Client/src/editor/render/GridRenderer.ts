/** The map grid (Phase 6, Plan/03 §8): square, flat hex or pointy hex over the canvas.
 *
 * ONE mesh - a quad over the whole canvas - drawn by the grid shader (engine/shaders/grid.ts),
 * which works out each pixel's distance to the nearest line in image px and anti-aliases with
 * fwidth. A pan or zoom costs nothing here: no geometry is regenerated, the GPU just rasterises
 * the same quad through the new camera. Uniforms change only when the grid spec (document or the
 * grid panel's live preview) changes; idle frames are two identity compares.
 *
 * Slot: `gridUnder` (look root, above territories, under objects) unless `aboveObjects`, then
 * `gridOver` (above the graded map, under the labels). Export: EditorScene.renderRegion hides both
 * slots when the grid isn't exported. Context loss: teardown drops the mesh, build makes it again
 * from the document (nothing lives only on the GPU). */
import { Mesh, MeshGeometry, Shader, type Container } from 'pixi.js';
import { GRID_GL_FRAGMENT, GRID_GL_VERTEX, GRID_WGSL } from '../../engine/shaders/grid';
import { hexToRgb } from '../../engine/shaders/tint';
import type { Editor } from '../core/Editor';
import type { GridSpec } from '../core/document/types';
import { gridShaderParams } from '../core/overlay/grid';
import { effectiveGrid, gridPreviewState, gridShown } from '../core/overlay/gridActions';

interface GridUniformGroup {
  uniforms: { uKind: number; uSize: number; uOrigin: Float32Array; uLineWidth: number; uColour: Float32Array };
  update(): void;
}

export class GridRenderer {
  private readonly editor: Editor;
  private slots: { under: Container; over: Container } | null = null;
  private mesh: Mesh<MeshGeometry, Shader> | null = null;
  private shader: Shader | null = null;
  private geometry: MeshGeometry | null = null;
  private geomSize = '';
  private lastGrid: GridSpec | null = null;
  private lastPreview = -1;
  /** Bumped whenever the uniforms change (tests / perf can watch it). */
  version = 0;

  constructor(editor: Editor) {
    this.editor = editor;
  }

  build(under: Container, over: Container): void {
    this.slots = { under, over };
    this.shader = Shader.from({
      gl: { vertex: GRID_GL_VERTEX, fragment: GRID_GL_FRAGMENT, name: 'ww-grid' },
      gpu: { vertex: { entryPoint: 'mainVert', source: GRID_WGSL }, fragment: { entryPoint: 'mainFrag', source: GRID_WGSL }, name: 'ww-grid' },
      resources: {
        gridUniforms: {
          uKind: { value: 0, type: 'f32' },
          uSize: { value: 1, type: 'f32' },
          uOrigin: { value: new Float32Array(2), type: 'vec2<f32>' },
          uLineWidth: { value: 1, type: 'f32' },
          uColour: { value: new Float32Array(4), type: 'vec4<f32>' },
        },
      },
    });
    this.geomSize = '';
    this.syncGeometry();
    this.mesh = new Mesh({ geometry: this.geometry!, shader: this.shader });
    this.mesh.label = 'grid';
    this.mesh.visible = false;
    this.lastGrid = null;
    this.lastPreview = -1;
    this.update();
  }

  teardown(): void {
    this.mesh?.destroy();
    this.mesh = null;
    this.shader?.destroy();
    this.shader = null;
    this.geometry?.destroy();
    this.geometry = null;
    this.slots = null;
  }

  /** Per frame: cheap when nothing changed. */
  update(): void {
    const mesh = this.mesh;
    if (!mesh || !this.slots) return;
    const docGrid = this.editor.doc.canvas.grid;
    const pv = gridPreviewState(this.editor).version;
    this.syncGeometry();
    if (docGrid === this.lastGrid && pv === this.lastPreview) return;
    this.lastGrid = docGrid;
    this.lastPreview = pv;
    const g = effectiveGrid(this.editor);
    const p = gridShaderParams(g);
    const show = gridShown(g) && p.kind !== 0 && g.opacity > 0;
    const parent = g.aboveObjects ? this.slots.over : this.slots.under;
    if (mesh.parent !== parent) parent.addChild(mesh);
    mesh.visible = show;
    const u = (this.shader!.resources.gridUniforms as GridUniformGroup).uniforms;
    u.uKind = show ? p.kind : 0;
    u.uSize = p.size;
    u.uOrigin[0] = p.originX;
    u.uOrigin[1] = p.originY;
    u.uLineWidth = g.lineWidth;
    const [r, gg, b] = hexToRgb(g.colour);
    u.uColour[0] = r;
    u.uColour[1] = gg;
    u.uColour[2] = b;
    u.uColour[3] = g.opacity;
    (this.shader!.resources.gridUniforms as GridUniformGroup).update();
    this.version++;
  }

  /** The grid has no async work: it is settled once the latest spec is in its uniforms. */
  async settled(): Promise<void> {
    this.update();
  }

  /** Whether the grid draws right now (and in which slot) - for tests. */
  get state(): { visible: boolean; slot: 'under' | 'over' | null } {
    const m = this.mesh;
    if (!m || !this.slots) return { visible: false, slot: null };
    return { visible: m.visible, slot: m.parent === this.slots.over ? 'over' : m.parent === this.slots.under ? 'under' : null };
  }

  private syncGeometry(): void {
    const { width, height } = this.editor.doc.canvas;
    const key = `${width}x${height}`;
    if (key === this.geomSize && this.geometry) return;
    this.geomSize = key;
    const positions = new Float32Array([0, 0, width, 0, width, height, 0, height]);
    if (this.geometry) {
      const buf = this.geometry.getBuffer('aPosition');
      buf.data = positions;
      buf.update();
      return;
    }
    this.geometry = new MeshGeometry({ positions, uvs: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]), indices: new Uint32Array([0, 1, 2, 0, 2, 3]) });
  }
}
