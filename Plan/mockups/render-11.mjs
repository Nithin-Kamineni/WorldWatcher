// Renders Plan/mockups/11-ui-redesign.html to Plan/screenshots/ui-proposed/*.webp (1600x900, UI scale 0.6).
// Uses e2e/'s Playwright (its own node_modules). Run from the repo root:
//   node Plan/mockups/render-11.mjs
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import { pngsToWebp } from './webp.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', '..');
const require = createRequire(path.join(root, 'e2e', 'package.json'));
const { chromium } = require('@playwright/test');

const out = path.join(root, 'Plan', 'screenshots', 'ui-proposed');
fs.mkdirSync(out, { recursive: true });
// [hash, file, colour scheme]
const shots = [
  ['', '01-editor-at-rest', 'light'], ['empty', '02-editor-empty-map', 'light'], ['labels', '03-tool-labels-selection', 'light'],
  ['layers', '04-layers-tab', 'light'], ['style', '05-style-tab', 'light'], ['territory', '06-territory-edit', 'light'],
  ['assets', '07-asset-browser', 'light'], ['globe', '08-globe', 'light'], ['players', '09-players-preview', 'light'],
  ['palette', '10-palette-picker', 'light'], ['chat-soon', '11-chat-coming-soon', 'light'], ['chat-empty', '12-chat-empty', 'light'],
  ['chat-composing', '13-chat-composing', 'light'], ['chat-plan', '14-chat-plan', 'light'], ['chat-done', '15-chat-done', 'light'],
  ['chat-error', '16-chat-error', 'light'], ['chat-offline', '17-chat-offline', 'light'], ['chat-activity', '18-chat-activity', 'light'],
  ['atlas', '19-atlas-page', 'light'], ['atlas-players', '20-atlas-players', 'light'], ['', '21-editor-dark', 'dark'], ['chat-plan', '22-chat-plan-dark', 'dark'],
  ['layout-beside', '23-chat-beside-the-map', 'light'], ['layout-full', '24-chat-full-screen', 'light'], ['view-menu', '25-view-menu', 'light'], ['elevation', '26-elevation-tool', 'light'],
];

const browser = await chromium.launch();
const errors = [];
for (const [hash, name, scheme] of shots) {
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 }, colorScheme: scheme });
  page.on('pageerror', (e) => errors.push(`${name}: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`${name}: ${m.text()}`); });
  await page.goto(pathToFileURL(path.join(here, '11-ui-redesign.html')).href + (hash ? `#${hash}` : ''));
  await page.waitForFunction(() => window.__ready === true, null, { timeout: 60_000 });
  await page.waitForTimeout(300);
  await page.locator('#app').screenshot({ path: path.join(out, `${name}.png`) });
  console.log('wrote', name);
  await page.close();
}
// Store WebP (about a tenth of the PNG size), never the PNGs.
const pngs = fs.readdirSync(out).filter((f) => f.endsWith('.png'));
const webps = await pngsToWebp(pngs.map((f) => fs.readFileSync(path.join(out, f))), 0.9, browser);
pngs.forEach((f, i) => { fs.writeFileSync(path.join(out, f.replace(/\.png$/, '.webp')), webps[i]); fs.unlinkSync(path.join(out, f)); });
await browser.close();
if (errors.length) { console.error(errors.join('\n')); process.exit(1); }
