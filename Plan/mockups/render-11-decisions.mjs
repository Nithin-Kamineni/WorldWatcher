// Renders each decision of Plan/mockups/11-decisions.html to Plan/screenshots/ui-decisions/dNN.webp.
// Uses e2e/'s Playwright. Run from the repo root:  node Plan/mockups/render-11-decisions.mjs
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import { pngsToWebp } from './webp.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', '..');
const require = createRequire(path.join(root, 'e2e', 'package.json'));
const { chromium } = require('@playwright/test');
const out = path.join(root, 'Plan', 'screenshots', 'ui-decisions');
fs.mkdirSync(out, { recursive: true });

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1400, height: 900 }, colorScheme: 'light' });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
await page.goto(pathToFileURL(path.join(here, '11-decisions.html')).href);
await page.waitForFunction(() => window.__ready === true, null, { timeout: 60_000 });
await page.addStyleTag({ content: '.answers{display:none!important}' });
const n = await page.locator('section.dec').count();
for (let i = 1; i <= n; i++) {
  const file = path.join(out, `d${String(i).padStart(2, '0')}.png`);
  await page.locator(`#d${i}`).screenshot({ path: file });
  console.log('wrote', path.basename(file));
}
// Store WebP (about a tenth of the PNG size), never the PNGs.
const pngs = fs.readdirSync(out).filter((f) => f.endsWith('.png'));
const webps = await pngsToWebp(pngs.map((f) => fs.readFileSync(path.join(out, f))), 0.9, browser);
pngs.forEach((f, i) => { fs.writeFileSync(path.join(out, f.replace(/\.png$/, '.webp')), webps[i]); fs.unlinkSync(path.join(out, f)); });
await browser.close();
if (errors.length) { console.error(errors.join('\n')); process.exit(1); }
