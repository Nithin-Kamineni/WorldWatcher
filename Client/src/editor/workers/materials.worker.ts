/** Generates procedural floor materials off the main thread (materialGen.ts, ~100-500 ms each at
 * 1024²) and hands them back as ImageBitmaps - GPU-uploadable and outside the JS heap, so the
 * page-lifetime cache costs no heap. */
import { expose, transfer } from 'comlink';
import { generateMaterial, MATERIAL_TEXTURE_SIZE } from '../core/paint/materialGen';
import type { GeneratedMaterialId } from '../core/paint/materials';

const api = {
  async generate(id: GeneratedMaterialId, size = MATERIAL_TEXTURE_SIZE): Promise<ImageBitmap> {
    const rgba = generateMaterial(id, size);
    const bitmap = await createImageBitmap(new ImageData(rgba as Uint8ClampedArray<ArrayBuffer>, size, size), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
    return transfer(bitmap, [bitmap]);
  },
};

export type MaterialsWorkerApi = typeof api;
expose(api);
