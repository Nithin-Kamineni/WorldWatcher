// Converts PNG screenshots to WebP with Chromium's own encoder (no extra dependencies).
// Used by render-11.mjs / render-11-decisions.mjs, and on its own for any folder:
//   node Plan/mockups/webp.mjs <dir> [quality 0-1, default 0.9]     (deletes each PNG it converts)
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', '..');
const require = createRequire(path.join(root, 'e2e', 'package.json'));
const { chromium } = require('@playwright/test');

/** Encode PNG buffers as WebP in a headless page. Returns WebP buffers in the same order. */
export async function pngsToWebp(buffers, quality = 0.9, browser) {
  const own = !browser;
  browser ??= await chromium.launch();
  const page = await browser.newPage();
  const out = [];
  for (const buf of buffers) {
    const b64 = await page.evaluate(async ({ data, q }) => {
      const img = new Image();
      img.src = `data:image/png;base64,${data}`;
      await img.decode();
      const c = document.createElement('canvas');
      c.width = img.naturalWidth; c.height = img.naturalHeight;
      c.getContext('2d').drawImage(img, 0, 0);
      return c.toDataURL('image/webp', q).split(',')[1];
    }, { data: buf.toString('base64'), q: quality });
    out.push(Buffer.from(b64, 'base64'));
  }
  await page.close();
  if (own) await browser.close();
  return out;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dir = path.resolve(process.argv[2] ?? '.');
  const q = Number(process.argv[3] ?? 0.9);
  const files = fs.readdirSync(dir).filter((f) => f.toLowerCase().endsWith('.png'));
  const webps = await pngsToWebp(files.map((f) => fs.readFileSync(path.join(dir, f))), q);
  files.forEach((f, i) => {
    fs.writeFileSync(path.join(dir, f.replace(/\.png$/i, '.webp')), webps[i]);
    fs.unlinkSync(path.join(dir, f));
  });
  console.log(`converted ${files.length} PNG -> WebP in ${dir}`);
}
