#!/usr/bin/env node
// Takes a thumbnail screenshot of every HTML template into static/screenshots/.
// Output is generated on every build and is git-ignored.
//
// A template that fails to render is listed at the end, never fatal. If the
// Playwright browser is not installed (for example on a laptop), the script
// prints how to install it and exits 0, and the catalog shows no thumbnails.
//   npx playwright install chromium

import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const OUT = path.join(ROOT, 'static/screenshots');
const WIDTH = 640; // email width
const HEIGHT = 900; // top of the email only
const SKIP_ROOT = new Set([
  '.git', '.github', '.docusaurus', 'node_modules', 'build', 'docs', 'src',
  'static', 'scripts', 'package.json', 'package-lock.json',
  'docusaurus.config.js', 'sidebars.js', '.gitignore', 'README.md', 'LICENSE',
  'AGENTS.md', 'ATTRIBUTION.md',
]);
const SKIP_ANYWHERE = new Set(['__MACOSX', '.DS_Store']);

// Must stay in sync with thumbnailName() in build-catalog.mjs.
export const thumbnailName = (file) =>
  `${file.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}.jpg`;

function walk(dir, rel = '') {
  const out = [];
  for (const e of fs.readdirSync(dir, {withFileTypes: true})) {
    if (SKIP_ANYWHERE.has(e.name)) continue;
    const relPath = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...walk(path.join(dir, e.name), relPath));
    else if (/\.html?$/i.test(e.name)) out.push(relPath);
  }
  return out;
}

// Same selection rule as build-catalog.mjs: prefer dist/ over src/.
const files = fs
  .readdirSync(ROOT, {withFileTypes: true})
  .filter((e) => !SKIP_ROOT.has(e.name) && !SKIP_ANYWHERE.has(e.name))
  .flatMap((e) => (e.isDirectory() ? walk(path.join(ROOT, e.name), e.name) : [e.name]))
  .filter((f) => /\.html?$/i.test(f))
  .filter((f) => {
    const m = f.match(/^(.*)\/src\/(index\.html?)$/i);
    return !(m && fs.existsSync(path.join(ROOT, m[1], 'dist', m[2])));
  })
  .sort((a, b) => a.localeCompare(b));

let chromium;
try {
  ({chromium} = await import('playwright'));
} catch {
  console.warn('Screenshots skipped: the "playwright" package is not installed (npm ci).');
  process.exit(0);
}

let browser;
try {
  browser = await chromium.launch();
} catch (err) {
  console.warn(
    'Screenshots skipped: Chromium is not installed. Run `npx playwright install chromium`.',
  );
  process.exit(0);
}

fs.rmSync(OUT, {recursive: true, force: true});
fs.mkdirSync(OUT, {recursive: true});

const context = await browser.newContext({viewport: {width: WIDTH, height: HEIGHT}});
const failed = [];
let done = 0;
for (const file of files) {
  const page = await context.newPage();
  try {
    await page.goto(pathToFileURL(path.join(ROOT, file)).href, {
      waitUntil: 'domcontentloaded',
      timeout: 15000,
    });
    // Remote images can be slow or gone; wait a little, then shoot anyway.
    await page.waitForLoadState('load', {timeout: 5000}).catch(() => {});
    await page.screenshot({
      path: path.join(OUT, thumbnailName(file)),
      type: 'jpeg',
      quality: 70,
      clip: {x: 0, y: 0, width: WIDTH, height: HEIGHT},
    });
    done += 1;
  } catch (err) {
    failed.push(`${file}: ${String(err.message).split('\n')[0]}`);
  } finally {
    await page.close();
  }
}
await browser.close();

console.log(`Screenshots: ${done} of ${files.length} templates -> static/screenshots/`);
if (failed.length) {
  console.warn(`Could not render ${failed.length}:`);
  for (const f of failed) console.warn(`  - ${f}`);
}
