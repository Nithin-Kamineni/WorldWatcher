/** The first-run 2-second micro-benchmark (Plan/04 §2.1): feeds `pickProfile`.
 *
 * GPU half (~1.5 s): draw a 20k-sprite batch into an off-screen 1024² canvas as fast as it will
 * go, forcing a GPU sync every frame (a 1-pixel readPixels on WebGL, onSubmittedWorkDone on
 * WebGPU) so it measures the GPU, not how fast commands can be queued.
 * CPU half (~0.1 s): one 1024² Euclidean distance transform - the kind of job the editor's
 * workers will run.
 *
 * It yields to the event loop between frames, so the consent dialog's spinner keeps turning. */
import { Application, Container, Sprite, Texture } from 'pixi.js';
import { squaredDistanceTransform } from './distanceField';
import type { BenchmarkResult, RendererPreference } from './hardware';

const GPU_MS = 1500;
const SPRITES = 20000;

interface GlLike {
  gl?: WebGL2RenderingContext;
}
interface GpuLike {
  gpu?: { device?: { queue: { onSubmittedWorkDone(): Promise<void> } } };
}

export async function runBenchmark(preference: RendererPreference): Promise<BenchmarkResult> {
  const t0 = performance.now();
  const app = new Application();
  let spritesPerMs = 0;
  try {
    await app.init({ preference, width: 1024, height: 1024, powerPreference: 'high-performance', antialias: false, autoStart: false });
    const layer = new Container({ isRenderGroup: true });
    app.stage.addChild(layer);
    let seed = 1;
    const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (let i = 0; i < SPRITES; i++) {
      const s = new Sprite(Texture.WHITE);
      s.position.set(rand() * 1024, rand() * 1024);
      s.scale.set(2 + rand() * 6);
      s.tint = (rand() * 0xffffff) | 0;
      s.alpha = 0.5;
      layer.addChild(s);
    }
    const gl = (app.renderer as unknown as GlLike).gl;
    const queue = (app.renderer as unknown as GpuLike).gpu?.device?.queue;
    const px = new Uint8Array(4);
    // Warm-up frame: shader compile and first upload are not what we're measuring.
    app.render();
    if (gl) gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    else await queue?.onSubmittedWorkDone();

    const start = performance.now();
    let frames = 0;
    while (performance.now() - start < GPU_MS) {
      layer.rotation += 0.001; // one transform change, so nothing can be skipped as unchanged
      app.render();
      if (gl) gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
      else await queue?.onSubmittedWorkDone();
      frames++;
      if (frames % 4 === 0) await new Promise((r) => setTimeout(r, 0));
    }
    spritesPerMs = (frames * SPRITES) / (performance.now() - start);
  } catch {
    spritesPerMs = 0;
  } finally {
    try {
      app.destroy(true, { children: true });
    } catch {
      /* nothing to free */
    }
  }

  const c0 = performance.now();
  const n = 1024;
  squaredDistanceTransform(n, n, (i) => i % 9973 === 0);
  const cpuTaskMs = performance.now() - c0;

  return { renderer: preference, spritesPerMs, cpuTaskMs, durationMs: performance.now() - t0 };
}
