/** The Unexplored layer in the editor (Plan/10 GLB1): ONE canvas-sized quad
 * (engine/shaders/unexplored.ts) in `EditorScene.overlaySlots.unexplored` - world space, above
 * the labels and the cartography overlays (so it covers names, compass and frame too), under the
 * trace-over image, the measure line and the pins.
 *
 *   - Mask: the layer's R8 store (1:4) drained on its 'render' channel and box-averaged into a 1:8
 *     texture (8K map -> 1024 x 512, 0.5 MB), only the tiles that changed. An empty mask draws
 *     nothing (the mesh is hidden).
 *   - Mode: the GM's veil (`gmOpacity`, dashed gold edge) unless "Preview as players" is on
 *     (core/unexplored/unexploredActions.ts `unexploredUi`), then opaque in its style - exactly
 *     what the player render bakes.
 *   - Exports choose explicitly (`exportMode`, set by EditorScene.exportUnexplored for the length
 *     of a pass): 'hidden' (the GM render and every plain export leave it out) or 'player' (the
 *     player render: opaque, even if the GM switched the layer's eye off).
 *   - Paper: Wonderdraft's "Paper" ground (`/editor-textures/ground/Paper`, bank fallback), a flat
 *     parchment until it lands; "Terra incognita" label: a canvas strip made on demand.
 *
 * Reads the editor; never writes to it. `settled()` for pixel tests. Context loss: `build()` makes
 * every GPU resource again from the CPU copies (mask bytes, paper bitmap, label canvas). */
import { BufferImageSource, CanvasSource, Container, ImageSource, Mesh, MeshGeometry, Shader, type TextureSource } from 'pixi.js';
import { tileCoords, type SparseMaskTiles } from '../../engine/maskTiles';
import { UNEXPLORED_GL_FRAGMENT, UNEXPLORED_GL_VERTEX, UNEXPLORED_STYLE_INDEX, UNEXPLORED_WGSL } from '../../engine/shaders/unexplored';
import { findUnexploredLayer, unexploredParams, type UnexploredParams } from '../core/document/unexplored';
import type { Layer } from '../core/document/types';
import type { Editor } from '../core/Editor';
import { unexploredUi } from '../core/unexplored/unexploredActions';
import { loadThemeTexture } from './themeTextures';

/** World px per mask-composite texel. */
const WORLD_PER_TEXEL = 8;
const PAPER_TEXTURE = 'Paper';
/** The label strip's size in world px and the spacing it repeats at. */
const LABEL_W = 1100;
const LABEL_H = 170;
const LABEL_SPACING: [number, number] = [2600, 1500];

type UniformGroupLike = { uniforms: Record<string, Float32Array>; update(): void };

export type UnexploredExportMode = 'hidden' | 'player';

/** The mask at 1:8, kept in step with its store (box average of the 1:4 store's 2x2 blocks). */
class MaskComposite {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array;
  source: BufferImageSource | null = null;

  constructor(canvasW: number, canvasH: number) {
    this.width = Math.max(1, Math.ceil(canvasW / WORLD_PER_TEXEL));
    this.height = Math.max(1, Math.ceil(canvasH / WORLD_PER_TEXEL));
    this.data = new Uint8Array(this.width * this.height);
  }

  update(store: SparseMaskTiles, keys: readonly number[] | null): void {
    const list = keys ?? [...store.keys()];
    const ts = store.tileSize;
    const f = Math.max(1, Math.round(WORLD_PER_TEXEL * store.scale)); // mask px per texel
    const per = Math.max(1, Math.floor(ts / f));
    for (const key of list) {
      const [tx, ty] = tileCoords(key);
      const tile = store.getTileByKey(key);
      const ox = tx * per;
      const oy = ty * per;
      for (let y = 0; y < per; y++) {
        const cy = oy + y;
        if (cy >= this.height) break;
        for (let x = 0; x < per; x++) {
          const cx = ox + x;
          if (cx >= this.width) break;
          let v = 0;
          if (tile) {
            let sum = 0;
            for (let j = 0; j < f; j++) {
              const row = (y * f + j) * ts + x * f;
              for (let i = 0; i < f; i++) sum += tile[row + i];
            }
            v = Math.round(sum / (f * f));
          }
          this.data[cy * this.width + cx] = v;
        }
      }
    }
    this.source?.update();
  }

  texture(): BufferImageSource {
    this.source ??= new BufferImageSource({ resource: this.data, width: this.width, height: this.height, format: 'r8unorm', scaleMode: 'linear', addressMode: 'clamp-to-edge' });
    return this.source;
  }

  destroyGpu(): void {
    this.source?.destroy();
    this.source = null;
  }
}

/** "Terra incognita" (or whatever the layer says) as a white-on-clear strip: the shader reads alpha. */
function labelCanvas(text: string): HTMLCanvasElement | OffscreenCanvas | null {
  const w = 1024;
  const h = Math.round((w * LABEL_H) / LABEL_W);
  let c: HTMLCanvasElement | OffscreenCanvas;
  if (typeof OffscreenCanvas !== 'undefined') c = new OffscreenCanvas(w, h);
  else if (typeof document !== 'undefined') {
    c = document.createElement('canvas');
    c.width = w;
    c.height = h;
  } else return null;
  const ctx = c.getContext('2d') as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
  if (!ctx) return null;
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  let size = Math.round(h * 0.62);
  const font = (px: number) => `italic ${px}px "IM Fell English", "IM Fell DW Pica", "Palatino Linotype", Georgia, serif`;
  ctx.font = font(size);
  while (size > 12 && ctx.measureText(text).width > w * 0.94) ctx.font = font((size -= 4));
  ctx.fillText(text, w / 2, h / 2);
  return c;
}

export class UnexploredRenderer {
  readonly editor: Editor;
  container = new Container({ label: 'unexplored' });
  /** Set by EditorScene.exportUnexplored for the length of an export pass; null = on screen. */
  exportMode: UnexploredExportMode | null = null;
  private mask: MaskComposite | null = null;
  private mesh: Mesh<MeshGeometry, Shader> | null = null;
  private shader: Shader | null = null;
  private geometry: MeshGeometry | null = null;
  private empty: BufferImageSource | null = null;
  private clear: BufferImageSource | null = null;
  private paperSource: ImageSource | null = null;
  private paperBitmap: ImageBitmap | null = null;
  private paperLoading = false;
  private labelSource: CanvasSource | null = null;
  private labelText = '';
  private canvasKey = '';
  private layer: Layer | null = null;
  private params: UnexploredParams | null = null;
  private lastDoc: unknown = null;
  private hasTiles = false;
  private built = false;

  constructor(editor: Editor) {
    this.editor = editor;
  }

  build(): void {
    this.container = new Container({ label: 'unexplored' });
    this.empty = new BufferImageSource({ resource: new Uint8Array([0, 0, 0, 0]), width: 2, height: 2, format: 'r8unorm', scaleMode: 'linear' });
    this.clear = new BufferImageSource({ resource: new Uint8Array([0, 0, 0, 0]), width: 1, height: 1, format: 'rgba8unorm', scaleMode: 'linear' });
    this.mesh = null;
    this.shader = null;
    this.geometry = null;
    this.paperSource = null;
    this.labelSource = null;
    this.labelText = '';
    this.canvasKey = '';
    this.lastDoc = null;
    this.layer = null;
    this.mask?.destroyGpu();
    this.built = true;
    // After a context loss: re-sample everything from the store.
    const layer = findUnexploredLayer(this.editor.doc);
    if (layer) this.editor.rasterFor(layer.id).markAllDirty();
  }

  teardown(): void {
    this.mask?.destroyGpu();
    this.container.destroy({ children: true });
    this.container = new Container({ label: 'unexplored' });
    this.paperSource?.destroy();
    this.paperSource = null;
    this.labelSource?.destroy();
    this.labelSource = null;
    this.empty?.destroy();
    this.clear?.destroy();
    this.empty = this.clear = null;
    this.mesh = null;
    this.shader = null;
    this.geometry?.destroy();
    this.geometry = null;
    this.canvasKey = '';
    this.built = false;
  }

  /** Containers drawing layer `id` (floor hiding, publish's hidden layers). */
  containersFor(id: string): Container[] {
    return this.layer && this.layer.id === id ? [this.container] : [];
  }

  /** GPU bytes held (mask composite + paper). */
  get gpuBytes(): number {
    return (this.mask?.source ? this.mask.width * this.mask.height : 0) + (this.paperSource ? this.paperSource.width * this.paperSource.height * 4 * 1.34 : 0);
  }

  /** Per frame: structure when the doc changed, the mask's dirty tiles, the mode. Cheap when idle. */
  update(): void {
    if (!this.built || !this.empty) return;
    const doc = this.editor.doc;
    const key = `${doc.canvas.width}x${doc.canvas.height}`;
    if (key !== this.canvasKey) {
      this.canvasKey = key;
      this.mask?.destroyGpu();
      this.mask = new MaskComposite(doc.canvas.width, doc.canvas.height);
      this.geometry = new MeshGeometry({ positions: new Float32Array([0, 0, doc.canvas.width, 0, doc.canvas.width, doc.canvas.height, 0, doc.canvas.height]), uvs: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]), indices: new Uint32Array([0, 1, 2, 0, 2, 3]) });
      this.mesh?.destroy();
      this.mesh = null;
      this.shader = null;
      this.lastDoc = null;
      const layer = findUnexploredLayer(doc);
      if (layer) this.editor.rasterFor(layer.id).markAllDirty();
    }
    if (doc !== this.lastDoc) {
      this.lastDoc = doc;
      const layer = findUnexploredLayer(doc) ?? null;
      if (layer !== this.layer) {
        if (!layer || layer.id !== this.layer?.id) this.editor.raster.get(layer?.id ?? '')?.markAllDirty();
        this.layer = layer;
        this.params = layer ? unexploredParams(layer) : null;
        if (this.params?.style === 'parchment') this.ensurePaper();
        this.syncLabel();
      }
    }
    if (!this.layer || !this.mask) {
      this.container.visible = false;
      return;
    }
    const store = this.editor.raster.get(this.layer.id);
    if (store) {
      const keys = store.drain('render');
      if (keys.length) {
        this.mask.update(store, keys);
        if (this.shader && this.shader.resources.uMask !== this.mask.texture()) this.bindMask();
      }
      this.hasTiles = store.tileCount > 0;
    } else this.hasTiles = false;
    if (!this.hasTiles) {
      this.container.visible = false;
      return;
    }
    this.ensureMesh();
    this.writeUniforms();
    // The floor hider never touches atlas layers; the eye toggle hides it on screen only.
    this.container.visible = this.exportMode === 'player' ? true : this.exportMode === 'hidden' ? false : this.layer.visible;
  }

  /** On screen: the GM's veil, or opaque when previewing as players. */
  private playerLook(): boolean {
    if (this.exportMode === 'player') return true;
    return unexploredUi(this.editor).preview;
  }

  private ensureMesh(): void {
    if (this.mesh || !this.geometry || !this.mask || !this.empty || !this.clear) return;
    const mask = this.mask.texture();
    const paper: TextureSource = this.paperSource ?? this.clear;
    const label: TextureSource = this.labelSource ?? this.clear;
    this.shader = Shader.from({
      gl: { vertex: UNEXPLORED_GL_VERTEX, fragment: UNEXPLORED_GL_FRAGMENT, name: 'ww-unexplored' },
      gpu: { vertex: { entryPoint: 'mainVert', source: UNEXPLORED_WGSL }, fragment: { entryPoint: 'mainFrag', source: UNEXPLORED_WGSL }, name: 'ww-unexplored' },
      resources: {
        uMask: mask,
        uMaskSampler: mask.style,
        uPaper: paper,
        uPaperSampler: paper.style,
        uLabel: label,
        uLabelSampler: label.style,
        ueUniforms: {
          uParams: { value: new Float32Array([0, 0, 0.5, 0.55]), type: 'vec4<f32>' },
          uMaskInfo: { value: new Float32Array(4), type: 'vec4<f32>' },
          uPaperInfo: { value: new Float32Array([1024, 0, LABEL_W, LABEL_H]), type: 'vec4<f32>' },
          uParams2: { value: new Float32Array([0, LABEL_SPACING[0], LABEL_SPACING[1], 1 / WORLD_PER_TEXEL]), type: 'vec4<f32>' },
          uWrap: { value: new Float32Array(4), type: 'vec4<f32>' },
        },
      },
    });
    this.mesh = new Mesh({ geometry: this.geometry, shader: this.shader });
    this.mesh.eventMode = 'none';
    this.container.addChild(this.mesh);
    this.bindMask();
  }

  private bindMask(): void {
    if (!this.shader || !this.mask) return;
    const src = this.mask.texture();
    this.shader.resources.uMask = src;
    this.shader.resources.uMaskSampler = src.style;
  }

  private writeUniforms(): void {
    const sh = this.shader;
    const p = this.params;
    const mask = this.mask;
    if (!sh || !p || !mask) return;
    const g = sh.resources.ueUniforms as UniformGroupLike;
    const u = g.uniforms;
    // Plan/10 GLB7: a globe map wraps the blackout's noise, paper, hatching and label tiling at the
    // seam (the label spacing snapped so W is a whole number of labels), and its mask filters across it.
    const canvas = this.editor.doc.canvas;
    const wrapW = canvas.projection === 'equirect' ? canvas.width : 0;
    const spacingX = wrapW > 0 ? wrapW / Math.max(1, Math.round(wrapW / LABEL_SPACING[0])) : LABEL_SPACING[0];
    const maskSrc = mask.texture();
    const addressU = wrapW > 0 && mask.width * WORLD_PER_TEXEL === wrapW ? 'repeat' : 'clamp-to-edge';
    if (maskSrc.style.addressModeU !== addressU) {
      maskSrc.style.addressModeU = addressU;
      maskSrc.style.update();
    }
    const vals: Array<[Float32Array, number[]]> = [
      [u.uParams, [UNEXPLORED_STYLE_INDEX[p.style], this.playerLook() ? 1 : 0, p.edge, p.gmOpacity]],
      [u.uMaskInfo, [1 / (WORLD_PER_TEXEL * mask.width), 1 / (WORLD_PER_TEXEL * mask.height), 1 / mask.width, 1 / mask.height]],
      [u.uPaperInfo, [this.paperBitmap?.width ?? 1024, this.paperSource ? 1 : 0, LABEL_W, LABEL_H]],
      [u.uParams2, [p.label && this.labelSource ? 1 : 0, spacingX, LABEL_SPACING[1], 1 / WORLD_PER_TEXEL]],
      [u.uWrap, [wrapW, 512, 0, 0]],
    ];
    let changed = false;
    for (const [arr, next] of vals) {
      for (let i = 0; i < 4; i++) {
        if (arr[i] !== next[i]) {
          arr[i] = next[i];
          changed = true;
        }
      }
    }
    if (changed) g.update();
    const paper: TextureSource = this.paperSource ?? this.clear!;
    if (sh.resources.uPaper !== paper) {
      sh.resources.uPaper = paper;
      sh.resources.uPaperSampler = paper.style;
    }
    const label: TextureSource = this.labelSource ?? this.clear!;
    if (sh.resources.uLabel !== label) {
      sh.resources.uLabel = label;
      sh.resources.uLabelSampler = label.style;
    }
  }

  private ensurePaper(): void {
    if (this.paperSource) return;
    if (this.paperBitmap) {
      this.makePaperSource(this.paperBitmap);
      return;
    }
    if (this.paperLoading) return;
    this.paperLoading = true;
    void loadThemeTexture('ground', PAPER_TEXTURE).then((bitmap) => {
      this.paperLoading = false;
      if (!bitmap) return;
      this.paperBitmap = bitmap; // the CPU copy (a rebuild re-uploads it without fetching)
      if (this.built) this.makePaperSource(bitmap);
    });
  }

  private makePaperSource(bitmap: ImageBitmap): void {
    this.paperSource = new ImageSource({ resource: bitmap, addressMode: 'repeat', scaleMode: 'linear', mipmapFilter: 'linear', autoGenerateMipmaps: true, maxAnisotropy: 4, alphaMode: 'no-premultiply-alpha' });
  }

  private syncLabel(): void {
    const text = this.params?.label ?? '';
    if (text === this.labelText) return;
    this.labelText = text;
    this.labelSource?.destroy();
    this.labelSource = null;
    if (!text) return;
    const canvas = labelCanvas(text);
    if (canvas) this.labelSource = new CanvasSource({ resource: canvas as HTMLCanvasElement, scaleMode: 'linear', addressMode: 'clamp-to-edge', autoGenerateMipmaps: true, mipmapFilter: 'linear' });
  }

  /** Export: the pass's mode (EditorScene.exportUnexplored), restored after. */
  beginRegionRender(mode: UnexploredExportMode): () => void {
    this.exportMode = mode;
    this.update();
    return () => {
      this.exportMode = null;
      this.update();
    };
  }

  /** The scene reflects the document (pixel tests); waits for the paper texture when it is wanted. */
  async settled(): Promise<void> {
    if (this.params?.style === 'parchment' && !this.paperSource) {
      const bitmap = await loadThemeTexture('ground', PAPER_TEXTURE);
      if (bitmap && !this.paperSource && this.built) {
        this.paperBitmap = bitmap;
        this.makePaperSource(bitmap);
      }
    }
    this.update();
    await new Promise((r) => requestAnimationFrame(() => r(null)));
  }
}
