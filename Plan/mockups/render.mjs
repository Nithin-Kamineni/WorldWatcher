// Renders Plan/mockups/10-globe-and-blackout.html to Plan/screenshots/globe/*.png.
// Uses e2e/'s Playwright (its own node_modules). Run from the repo root:
//   node Plan/mockups/render.mjs
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', '..');
const require = createRequire(path.join(root, 'e2e', 'package.json'));
const { chromium } = require('@playwright/test');

const out = path.join(root, 'Plan', 'screenshots', 'globe');
fs.mkdirSync(out, { recursive: true });
const shots = [
  ['s1', '1-editor-blackout'], ['s2', '2-new-map-globe'], ['s3', '3-make-globe-ready'],
  ['s4', '4-editor-globe'], ['s5', '5-atlas-globe-player'], ['s6', '6-blackout-styles'],
];

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1700, height: 1000 } });
await page.goto(pathToFileURL(path.join(here, '10-globe-and-blackout.html')).href);
await page.waitForFunction(() => window.__ready === true, null, { timeout: 120_000 });
for (const [id, name] of shots) {
  await page.locator(`#${id}`).screenshot({ path: path.join(out, `${name}.png`) });
  console.log('wrote', path.join(out, `${name}.png`));
}
await browser.close();
