/** Owns the Pixi Application for one canvas host element, and makes context loss routine
 * (charter S4).
 *
 * WHY "REBUILD" RATHER THAN "RESTORE". WebGL can restore a lost context and Pixi re-uploads
 * what it still holds, but WebGPU has no restore at all - a lost device is gone. So both paths
 * do the same thing: throw the Application away, make a fresh one on a fresh canvas, and ask
 * the scene to build itself again from its document (CPU-side tiles, sprite lists, camera).
 * The scene must therefore never keep anything ONLY on the GPU. That one rule is what makes
 * "Graphics restarted, nothing was lost" true.
 *
 * `forceContextLoss()` exists so e2e can prove it (WEBGL_lose_context / device.destroy()). */
import { Application, type ApplicationOptions, type Renderer } from 'pixi.js';
import type { RendererPreference } from './hardware';

export interface PixiHostOptions {
  preference: RendererPreference;
  /** Called with every new Application: the first, and each one after a loss. */
  build: (app: Application, info: { rebuild: boolean }) => void | Promise<void>;
  /** Called before the old Application is torn down (stop tickers, drop GPU refs). */
  teardown?: (app: Application) => void;
  onLost?: (reason: string) => void;
  onRebuilt?: () => void;
  /** Extra Application options (background etc.). */
  appOptions?: Partial<ApplicationOptions>;
}

interface WebGlRendererLike {
  gl?: WebGL2RenderingContext;
}
interface WebGpuRendererLike {
  gpu?: { device?: GPUDeviceLike };
}
interface GPUDeviceLike {
  lost: Promise<{ reason?: string; message?: string }>;
  destroy(): void;
}

export class PixiHost {
  app: Application | null = null;
  /** 'webgpu' | 'webgl' - what Pixi actually gave us, which may differ from the preference. */
  rendererName: string = 'none';
  private destroyed = false;
  private rebuilding = false;
  private generation = 0;
  private cleanup: Array<() => void> = [];

  private readonly host: HTMLElement;
  private readonly opts: PixiHostOptions;

  constructor(host: HTMLElement, opts: PixiHostOptions) {
    this.host = host;
    this.opts = opts;
  }

  async start(): Promise<void> {
    await this.create(false);
  }

  private async create(rebuild: boolean): Promise<void> {
    const gen = ++this.generation;
    const app = new Application();
    await app.init({
      preference: this.opts.preference,
      powerPreference: 'high-performance',
      antialias: false,
      autoDensity: true,
      resolution: Math.min(2, window.devicePixelRatio || 1),
      resizeTo: this.host,
      background: '#1b2a3a',
      // A lost WebGL context must not be held onto by preserveDrawingBuffer etc.
      preserveDrawingBuffer: false,
      ...this.opts.appOptions,
    });
    if (this.destroyed || gen !== this.generation) {
      app.destroy(true, { children: true, texture: true, textureSource: true });
      return;
    }
    this.app = app;
    this.rendererName = app.renderer.name;
    app.canvas.style.display = 'block';
    app.canvas.style.touchAction = 'none';
    this.host.appendChild(app.canvas);
    this.watchForLoss(app.renderer, app.canvas, gen);
    await this.opts.build(app, { rebuild });
  }

  private watchForLoss(renderer: Renderer, canvas: HTMLCanvasElement, gen: number): void {
    const onLost = (reason: string) => {
      if (this.destroyed || gen !== this.generation || this.rebuilding) return;
      void this.rebuild(reason);
    };
    const glLost = (e: Event) => {
      e.preventDefault();
      onLost('WebGL context lost');
    };
    canvas.addEventListener('webglcontextlost', glLost);
    this.cleanup.push(() => canvas.removeEventListener('webglcontextlost', glLost));
    const device = (renderer as unknown as WebGpuRendererLike).gpu?.device;
    if (device) {
      void device.lost.then((info) => {
        // destroy() on our own teardown also resolves this; the generation check ignores it.
        onLost(`WebGPU device lost${info?.message ? `: ${info.message}` : ''}`);
      });
    }
  }

  private async rebuild(reason: string): Promise<void> {
    this.rebuilding = true;
    this.opts.onLost?.(reason);
    this.disposeApp();
    try {
      await this.create(true);
      this.opts.onRebuilt?.();
    } finally {
      this.rebuilding = false;
    }
  }

  private disposeApp(): void {
    for (const fn of this.cleanup) fn();
    this.cleanup = [];
    const app = this.app;
    this.app = null;
    if (!app) return;
    this.generation++; // anything still pending from the old app is now stale
    try {
      this.opts.teardown?.(app);
    } catch {
      /* the scene's teardown must not block the rebuild */
    }
    try {
      app.canvas.remove();
      app.destroy(true, { children: true, texture: true, textureSource: true });
    } catch {
      /* destroying on a lost context can throw inside the driver layer; the canvas is gone either way */
    }
  }

  /** Drop the GPU context on purpose (e2e and the spike's button). */
  forceContextLoss(): void {
    forceRendererContextLoss(this.app?.renderer);
  }

  destroy(): void {
    this.destroyed = true;
    this.disposeApp();
  }
}

/** Drop a renderer's GPU context on purpose: WEBGL_lose_context on WebGL, device.destroy() on
 * WebGPU. The PixiHost that owns it sees the loss and rebuilds (scene code that holds only its
 * Application - EditorScene for `debug.loseContext` - uses this rather than reaching for the host). */
export function forceRendererContextLoss(renderer: Renderer | null | undefined): void {
  if (!renderer) return;
  const gl = (renderer as unknown as WebGlRendererLike).gl;
  if (gl) {
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return;
  }
  (renderer as unknown as WebGpuRendererLike).gpu?.device?.destroy();
}
