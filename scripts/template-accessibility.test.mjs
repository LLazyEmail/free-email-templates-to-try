// HTML, accessibility, and metadata checks for every catalog template,
// including the HTML documents inside downloadable ZIP archives.
//
//   node --test scripts/template-accessibility.test.mjs
//
// Node.js 20 or later; only built-in modules are used. The tests are read-only
// and need neither npm install nor network access. The file lives in scripts/,
// which scripts/build-catalog.mjs excludes from the published site.
//
// This collection contains templates written by their original authors. Older
// templates may lack accessibility metadata; LEGACY records those gaps as
// upper limits. Fixing a gap is always allowed. New templates must declare a
// language, a non-empty title, a character encoding, a mobile viewport, and
// alt text for every image (alt="" is valid for decorative images).

import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import {execFileSync} from 'node:child_process';
import os from 'node:os';
import {fileURLToPath} from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const EXCLUDED = new Set([
  '.git', '.github', '.docusaurus', '.cache-loader', 'node_modules', 'build',
  'docs', 'src', 'static', 'scripts', 'images',
]);

function ignored(name) {
  const parts = name.split('/');
  return parts.includes('__MACOSX') || parts.at(-1) === '.DS_Store' ||
    parts.at(-1).startsWith('._');
}

function discover(root = ROOT) {
  const out = [];
  function walk(rel) {
    const abs = path.join(root, rel);
    if (ignored(rel)) return;
    if (fs.statSync(abs).isDirectory()) {
      for (const child of fs.readdirSync(abs).sort()) walk(rel + '/' + child);
    } else if (/\.(html?|zip)$/i.test(rel)) {
      const source = rel.match(/^(.*)\/src\/(index\.html?)$/i);
      if (source && fs.existsSync(path.join(root, source[1], 'dist', source[2]))) return;
      out.push(rel);
    }
  }
  for (const name of fs.readdirSync(root).sort()) {
    if (!EXCLUDED.has(name)) walk(name);
  }
  return out.sort();
}

function zipHtml(buf) {
  let end = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50 &&
        i + 22 + buf.readUInt16LE(i + 20) === buf.length) {
      end = i;
      break;
    }
  }
  assert.notEqual(end, -1, 'ZIP end record is missing');
  const count = buf.readUInt16LE(end + 10);
  let offset = buf.readUInt32LE(end + 16);
  const docs = [];
  let total = 0;
  for (let i = 0; i < count; i++) {
    assert.equal(buf.readUInt32LE(offset), 0x02014b50, 'Invalid ZIP directory');
    const method = buf.readUInt16LE(offset + 10);
    const compressedSize = buf.readUInt32LE(offset + 20);
    const size = buf.readUInt32LE(offset + 24);
    const nameLength = buf.readUInt16LE(offset + 28);
    const extraLength = buf.readUInt16LE(offset + 30);
    const commentLength = buf.readUInt16LE(offset + 32);
    const local = buf.readUInt32LE(offset + 42);
    const name = buf.toString('utf8', offset + 46, offset + 46 + nameLength);
    offset += 46 + nameLength + extraLength + commentLength;
    if (!/\.html?$/i.test(name) || ignored(name)) continue;
    total += size;
    assert.ok(total <= 100 * 1024 * 1024, 'ZIP HTML exceeds 100 MB');
    assert.equal(buf.readUInt32LE(local), 0x04034b50, 'Invalid ZIP entry: ' + name);
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    assert.ok(start + compressedSize <= buf.length, 'Truncated ZIP entry: ' + name);
    const data = buf.subarray(start, start + compressedSize);
    assert.ok(method === 0 || method === 8, 'Unsupported ZIP compression: ' + name);
    const content = method === 0 ? data :
      zlib.inflateRawSync(data, {maxOutputLength: Math.max(size, 1)});
    assert.equal(content.length, size, 'Incorrect ZIP entry size: ' + name);
    docs.push({name, content});
  }
  return docs;
}

function decodeEntities(value) {
  const named = {amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', nbsp: ' '};
  return value.replace(/&(#x[\da-f]+|#\d+|amp|quot|apos|lt|gt|nbsp);/gi, (whole, entity) => {
    if (entity[0] !== '#') return named[entity.toLowerCase()];
    const code = entity[1].toLowerCase() === 'x' ?
      parseInt(entity.slice(2), 16) : Number(entity.slice(1));
    return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}

function parse(html) {
  // Outlook conditional comments are not shown by the browser preview.
  const clean = html.replace(/<!--[\s\S]*?-->/g, '');
  const markup = clean.replace(/<(script|style)\b([^>]*)>[\s\S]*?<\/\1\s*>/gi,
    (_, tag, attrs) => '<' + tag + attrs + '></' + tag + '>');
  const elements = [];
  for (const m of markup.matchAll(/<([a-z][\w:-]*)\b((?:"[^"]*"|'[^']*'|[^'">])*)>/gi)) {
    const attrs = Object.create(null);
    const attribute = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>]+)))?/g;
    for (const a of m[2].matchAll(attribute)) {
      const key = a[1].toLowerCase();
      if (!Object.hasOwn(attrs, key)) attrs[key] = decodeEntities(a[2] ?? a[3] ?? a[4] ?? '');
    }
    elements.push({tag: m[1].toLowerCase(), attrs});
  }
  const titles = [...markup.matchAll(/<title\b[^>]*>([\s\S]*?)<\/title\s*>/gi)]
    .map((m) => decodeEntities(m[1]).trim());
  return {clean, markup, elements, titles};
}

const entries = discover();
const documents = [];
for (const entry of entries) {
  const content = fs.readFileSync(path.join(ROOT, entry));
  const files = /\.zip$/i.test(entry) ?
    zipHtml(content).map((d) => ({name: entry + '!' + d.name, content: d.content})) :
    [{name: entry, content}];
  for (const file of files) {
    const html = new TextDecoder('utf-8', {fatal: true}).decode(file.content);
    documents.push({entry, name: file.name, content: file.content, html, ...parse(html)});
  }
}

const metas = (doc) => doc.elements.filter((e) => e.tag === 'meta').map((e) => e.attrs);
function charsets(doc) {
  return metas(doc).flatMap((m) => {
    if (m.charset !== undefined) return [m.charset.trim()];
    const match = (m.content ?? '').match(/\bcharset\s*=\s*["']?\s*([\w-]+)/i);
    return match ? [match[1]] : [];
  });
}
const viewports = (doc) => metas(doc)
  .filter((m) => (m.name ?? '').toLowerCase() === 'viewport')
  .map((m) => (m.content ?? '').trim());

function accessibilityGaps(doc) {
  const gaps = {};
  const add = (key, count = 1) => { if (count) gaps[key] = count; };
  const roots = doc.elements.filter((e) => e.tag === 'html');
  add('language', roots.some((e) => (e.attrs.lang ?? e.attrs['xml:lang'] ?? '').trim()) ? 0 : 1);
  add('title', doc.titles.some(Boolean) ? 0 : 1);
  add('charset', charsets(doc).length ? 0 : 1);
  add('viewport', viewports(doc).some(Boolean) ? 0 : 1);
  add('imageAlt', doc.elements.filter((e) => e.tag === 'img' && e.attrs.alt === undefined).length);
  add('replacement', [...doc.html].filter((c) => c === '\uFFFD').length);
  add('control', [...doc.html].filter((c) => {
    const n = c.charCodeAt(0);
    return n < 32 && ![9, 10, 12, 13].includes(n);
  }).length);
  return gaps;
}

function checkAll(check) {
  const problems = [];
  for (const doc of documents) {
    for (const problem of check(doc)) problems.push(doc.name + ': ' + problem);
  }
  assert.deepEqual(problems, []);
}

function activeContent(doc) {
  const problems = [];
  for (const {tag, attrs} of doc.elements) {
    if (['script', 'iframe', 'object', 'embed', 'base', 'form'].includes(tag))
      problems.push('active or embedded content: <' + tag + '>');
    if (tag === 'meta' && (attrs['http-equiv'] ?? '').trim().toLowerCase() === 'refresh')
      problems.push('automatic meta refresh');
    for (const [key, value] of Object.entries(attrs)) {
      if (/^on[a-z]+$/i.test(key)) problems.push('inline event handler: ' + key);
      if (['href', 'src', 'action', 'formaction', 'xlink:href', 'background'].includes(key)) {
        const url = value.replace(/[\u0000-\u0020\u007f]/g, '');
        if (/^(?:javascript|vbscript|file):/i.test(url) || /^data:text\/html/i.test(url))
          problems.push('unsupported URL scheme in ' + key);
      }
    }
  }
  return problems;
}

function accessibilityAttributeProblems(doc) {
  const problems = [];
  const ids = new Set(doc.elements.map((e) => e.attrs.id).filter(Boolean));
  for (const {tag, attrs} of doc.elements) {
    for (const key of ['lang', 'xml:lang']) {
      if (attrs[key] !== undefined) {
        // RFC 5646 syntax, including private-use labels (x-...) used by
        // some of the older email templates.
        if (!/^[a-z]{1,8}(?:-[a-z0-9]{1,8})*$/i.test(attrs[key]))
          problems.push('invalid ' + key + ': ' + attrs[key]);
      }
    }
    if (attrs.dir !== undefined && !/^(ltr|rtl|auto)$/i.test(attrs.dir))
      problems.push('invalid text direction: ' + attrs.dir);
    if (attrs.role !== undefined && !attrs.role.trim())
      problems.push('empty role on <' + tag + '>');
    if (attrs['aria-label'] !== undefined && !attrs['aria-label'].trim())
      problems.push('empty aria-label on <' + tag + '>');
    if (attrs['aria-hidden'] !== undefined && !/^(true|false|undefined)$/i.test(attrs['aria-hidden']))
      problems.push('invalid aria-hidden: ' + attrs['aria-hidden']);
    for (const key of ['aria-labelledby', 'aria-describedby', 'aria-controls', 'aria-owns']) {
      if (attrs[key] === undefined) continue;
      const refs = attrs[key].trim().split(/\s+/).filter(Boolean);
      if (!refs.length) problems.push('empty ' + key);
      for (const ref of refs) if (!ids.has(ref)) problems.push(key + ' refers to missing id ' + ref);
    }
    if (attrs.tabindex !== undefined && !/^-?\d+$/.test(attrs.tabindex.trim()))
      problems.push('invalid tabindex: ' + attrs.tabindex);
    for (const key of ['colspan', 'rowspan']) {
      if (attrs[key] !== undefined && !/^\d+$/.test(attrs[key].trim()))
        problems.push('invalid ' + key + ': ' + attrs[key]);
    }
  }
  return problems;
}

// Existing gaps in third-party templates, recorded as maximum counts.
const LEGACY = new Map(Object.entries({
  "01 Food & Recipes/click-your-treat-and-earn-3x-points/dist/index.html": {imageAlt: 1},
  "01 Food & Recipes/food/index.html": {language: 1, title: 1},
  "01 Food & Recipes/food2/index.html": {language: 1, title: 1},
  "01 Food & Recipes/lavva-recipes/index.html": {language: 1, title: 1},
  "01 Food & Recipes/yummly-weekly-menu/index.html": {language: 1, viewport: 1, imageAlt: 1},
  "02 Startups/canva/index.html": {title: 1},
  "02 Startups/dribbble-jobs/index.html": {language: 1, title: 1, imageAlt: 6},
  "02 Startups/uber/codepen/index.html": {language: 1, title: 1, charset: 1, viewport: 1, imageAlt: 7},
  "02 Startups/uber/index.html": {language: 1, title: 1, charset: 1, viewport: 1, imageAlt: 7},
  "02 Startups/welcome-to-taskrabbit2/dist/index.html": {imageAlt: 4},
  "04 Lifestyle/luxuryDaily.html": {language: 1, title: 1, charset: 1, viewport: 1, imageAlt: 21},
  "07 Unfiltered/designing-for-social-good-with-kate-hanisian-of-design-impact.zip!designing-for-social-good-with-kate-hanisian-of-design-impact/src/index.html": {language: 1, title: 1, charset: 1},
  "07 Unfiltered/dog-days-of-summer-sale.zip!dog-days-of-summer-sale/src/index.html": {language: 1},
  "07 Unfiltered/email-template-explorational2.zip!email-template-explorational/dist/index.html": {imageAlt: 1},
  "07 Unfiltered/email-template-explorational2.zip!email-template-explorational/src/index.html": {language: 1, imageAlt: 1},
  "07 Unfiltered/know-if-your-app-is-down-before-your-users.zip!know-if-your-app-is-down-before-your-users/src/index.html": {language: 1},
  "07 Unfiltered/meet-photoshop-camera.zip!meet-photoshop-camera/src/index.html": {language: 1},
  "07 Unfiltered/memory-optimized-droplets-are-generally-available.zip!memory-optimized-droplets-are-generally-available/dist/index.html": {imageAlt: 1},
  "07 Unfiltered/memory-optimized-droplets-are-generally-available.zip!memory-optimized-droplets-are-generally-available/src/index.html": {language: 1, imageAlt: 1},
  "07 Unfiltered/new-smart-layouts-in-platforma-website-wireframes.zip!new-smart-layouts-in-platforma-website-wireframes/src/index.html": {language: 1},
  "07 Unfiltered/responsive-email-template2.zip!responsive-email-template/dist/index.html": {viewport: 1, imageAlt: 4},
  "07 Unfiltered/responsive-email-template2.zip!responsive-email-template/src/index.html": {language: 1, title: 1, charset: 1, viewport: 1, imageAlt: 4},
  "07 Unfiltered/smiles-davis-getting-back-into-venmo-here-s-a-refresher.zip!smiles-davis-getting-back-into-venmo-here-s-a-refresher/src/index.html": {language: 1},
  "07 Unfiltered/the-incredible-new-16-inch-macbook-pro-is-here.zip!the-incredible-new-16-inch-macbook-pro-is-here/src/index.html": {language: 1},
  "07 Unfiltered/track-all-of-your-data-not-just-web-by-diversifying-sources.zip!track-all-of-your-data-not-just-web-by-diversifying-sources/src/index.html": {language: 1},
  "07 Unfiltered/tricks-to-help-you-this-halloween.zip!tricks-to-help-you-this-halloween/dist/index.html": {imageAlt: 3},
  "07 Unfiltered/tricks-to-help-you-this-halloween.zip!tricks-to-help-you-this-halloween/src/index.html": {language: 1, title: 1, imageAlt: 3},
  "07 Unfiltered/we-marketing-and-creative-teams.zip!we-marketing-and-creative-teams/dist/index.html": {imageAlt: 1},
  "07 Unfiltered/we-marketing-and-creative-teams.zip!we-marketing-and-creative-teams/src/index.html": {imageAlt: 1},
  "07 Unfiltered/your-highway-101-road-trip-atlas.zip!your-highway-101-road-trip-atlas/src/index.html": {title: 1},
  "08 Ecommerce/Eart.html": {language: 1, imageAlt: 14},
  "08 Ecommerce/aillea.html": {language: 1, title: 1, replacement: 264},
  "08 Ecommerce/ecommerce-html-template/ecommerce-email-template/index.html": {language: 1, title: 1},
  "08 Ecommerce/email-template-mailchimp.html": {language: 1, imageAlt: 2},
  "08 Ecommerce/molekule.html": {imageAlt: 2},
  "09 Billing/amazon.html": {language: 1, title: 1, viewport: 1, imageAlt: 4},
  "09 Billing/google.html": {language: 1, title: 1},
  "09 Billing/stripe.html": {imageAlt: 1},
  "09 Billing/thread.html": {language: 1, title: 1, imageAlt: 4},
  "09 Billing/waffle-day.html": {language: 1, charset: 1, imageAlt: 1},
  "brewery.zip!brewery/Brewery.html": {language: 1, charset: 1, imageAlt: 24},
  "chess/index.html": {language: 1, title: 1, imageAlt: 1},
  "dispatch/confirm.html": {language: 1},
  "dispatch/invite.html": {language: 1},
  "dispatch/invoice.html": {language: 1},
  "dispatch/ping.html": {language: 1},
  "dispatch/progress.html": {language: 1},
  "dispatch/reignite.html": {language: 1},
  "dispatch/survey.html": {language: 1},
  "dispatch/upsell.html": {language: 1},
  "dispatch/welcome.html": {language: 1},
  "emailoctopus-templates-master.zip!emailoctopus-templates-master/abacus/blog.html": {language: 1},
  "emailoctopus-templates-master.zip!emailoctopus-templates-master/abacus/product.html": {language: 1},
  "emailoctopus-templates-master.zip!emailoctopus-templates-master/abacus/re-opt-in.html": {language: 1},
  "emailoctopus-templates-master.zip!emailoctopus-templates-master/abacus/transactional.html": {language: 1},
  "emailoctopus-templates-master.zip!emailoctopus-templates-master/karakol/blog.html": {language: 1, control: 2},
  "emailoctopus-templates-master.zip!emailoctopus-templates-master/karakol/product.html": {language: 1, imageAlt: 1},
  "emailoctopus-templates-master.zip!emailoctopus-templates-master/karakol/transactional.html": {language: 1},
  "emailoctopus-templates-master.zip!emailoctopus-templates-master/plain/re-opt-in.html": {language: 1},
  "emailoctopus-templates-master.zip!emailoctopus-templates-master/wayfair/blog.html": {language: 1},
  "emailoctopus-templates-master.zip!emailoctopus-templates-master/wayfair/newsletter.html": {language: 1, imageAlt: 1},
  "emailoctopus-templates-master.zip!emailoctopus-templates-master/wayfair/transactional.html": {language: 1},
  "get-early-access-to-mulan/dist/index.html": {imageAlt: 1},
  "grammarly-blackfriday.html": {imageAlt: 5},
  "happy-birthday-to-youuu/dist/index.html": {viewport: 1, imageAlt: 1},
  "jobboards/beefree-sdmil4iy58m (1).zip!beefree-sdmil4iy58m.html": {title: 1},
  "jobboards/beefree-sdmil4iy58m (2).zip!beefree-sdmil4iy58m.html": {title: 1, imageAlt: 30},
  "jobboards/beefree-sdmil4iy58m.zip!beefree-sdmil4iy58m.html": {title: 1},
  "program-subscription.zip!program-subscription/Program Subscription.html": {language: 1, charset: 1, imageAlt: 1},
  "publication.zip!publication/Publication.html": {language: 1, charset: 1, imageAlt: 12},
  "recipes.zip!recipes/Recipes.html": {language: 1, charset: 1, imageAlt: 5},
  "remarkable.html": {language: 1},
  "responsive-email-master/simple.html": {language: 1, title: 1},
  "tech-devices.zip!tech-devices/Tech Devices.html": {language: 1, charset: 1, imageAlt: 9},
  "version-release.zip!version-release/Version Release.html": {language: 1, charset: 1, imageAlt: 7},
}));

function regressions(doc, legacy = LEGACY) {
  const allowed = legacy.get(doc.name) ?? {};
  return Object.entries(accessibilityGaps(doc)).flatMap(([key, count]) =>
    count > (allowed[key] ?? 0) ?
      [key + ': ' + count + ' occurrence(s), allowed ' + (allowed[key] ?? 0)] : []);
}

function metadataProblems(doc) {
  const problems = [];
  const declarations = charsets(doc);
  for (const charset of declarations) {
    if (charset.toLowerCase() !== 'utf-8')
      problems.push('declared charset is not UTF-8: ' + charset);
  }
  const allowedViewports = new Map([
    // These archived source/distribution versions predate the responsive
    // device-width viewport used by the rest of the collection.
    ['07 Unfiltered/know-if-your-app-is-down-before-your-users.zip!know-if-your-app-is-down-before-your-users/dist/index.html',
      'width = 375, initial-scale = -1'],
    ['07 Unfiltered/know-if-your-app-is-down-before-your-users.zip!know-if-your-app-is-down-before-your-users/src/index.html',
      'width = 375, initial-scale = -1'],
  ]);
  for (const viewport of viewports(doc)) {
    if (allowedViewports.has(doc.name) && viewport === allowedViewports.get(doc.name)) continue;
    const width = viewport.match(/(?:^|[,;\s])width\s*=\s*([^,;\s]+)/i)?.[1];
    if (!width || (width.toLowerCase() !== 'device-width' && !/^[1-9]\d*$/.test(width)))
      problems.push('viewport has no valid width: ' + viewport);
    for (const m of viewport.matchAll(/(?:^|[,;\s])(initial-scale|minimum-scale|maximum-scale)\s*=\s*([^,;\s]+)/gi)) {
      const scale = Number(m[2]);
      if (!Number.isFinite(scale) || scale <= 0)
        problems.push('viewport has invalid ' + m[1] + ': ' + m[2]);
    }
  }
  for (const title of doc.titles) {
    if (/<\/?[a-z][^>]*>/i.test(title)) problems.push('title contains HTML markup');
  }
  return problems;
}

test('every catalog entry, including each ZIP, provides HTML documents', () => {
  assert.ok(entries.length > 0, 'No templates found');
  const covered = new Set(documents.map((d) => d.entry));
  assert.deepEqual(entries.filter((e) => !covered.has(e)), []);
  assert.equal(new Set(documents.map((d) => d.name)).size, documents.length);
});

test('all templates are readable UTF-8 HTML documents', () => {
  checkAll((doc) => {
    const problems = [];
    if (!/<(?:html|body|table|div|center|main|p)\b/i.test(doc.markup))
      problems.push('no recognizable HTML content');
    if (!doc.markup.replace(/<[^>]*>/g, '').trim() &&
        !doc.elements.some((e) => e.tag === 'img'))
      problems.push('no readable content or images');
    return problems;
  });
});

test('accessibility metadata does not regress and new templates are accessible', () => {
  checkAll((doc) => regressions(doc));
});

test('legacy accessibility baseline contains only existing documents', () => {
  const names = new Set(documents.map((d) => d.name));
  assert.deepEqual([...LEGACY.keys()].filter((name) => !names.has(name)), [],
    'Remove or update baseline entries for deleted or renamed templates');
});

test('declared character encodings, titles, and viewports are consistent', () => {
  checkAll(metadataProblems);
});

test('language, direction, table, and ARIA attributes are valid', () => {
  checkAll(accessibilityAttributeProblems);
});

test('images declare an image source', () => {
  checkAll((doc) => doc.elements
    .filter((e) => e.tag === 'img')
    .filter((e) => !e.attrs.src?.trim() && !e.attrs.srcset?.trim())
    .map(() => 'image has neither src nor srcset'));
});

test('templates do not introduce scripts, redirects, or unsupported URLs', () => {
  checkAll((doc) => {
    const problems = activeContent(doc);
    if (/^07 Unfiltered\/designing-for-social-good-with-kate-hanisian-of-design-impact\.zip!designing-for-social-good-with-kate-hanisian-of-design-impact\/(?:dist|src)\/index\.html$/.test(doc.name)) {
      const index = problems.indexOf('active or embedded content: <script>');
      if (index !== -1) problems.splice(index, 1); // One existing third-party script.
    }
    return problems;
  });
});

test('generated catalog metadata groups and names every template correctly', (t) => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'template-accessibility-'));
  t.after(() => fs.rmSync(temp, {recursive: true, force: true}));
  // Copy catalog inputs and helper scripts, leaving dependencies and generated
  // output behind so the test does not change the working tree.
  const omitted = new Set(['.git', '.docusaurus', '.cache-loader', 'node_modules',
    'build', 'docs/catalog', 'static/templates']);
  for (const name of fs.readdirSync(ROOT)) {
    fs.cpSync(path.join(ROOT, name), path.join(temp, name), {
      recursive: true,
      filter: (src) => !omitted.has(path.relative(ROOT, src).split(path.sep).join('/')),
    });
  }
  execFileSync(process.execPath, [path.join(temp, 'scripts/build-catalog.mjs')], {encoding: 'utf8'});

  const dir = path.join(temp, 'docs/catalog');
  const found = [];
  const positions = [];
  for (const page of fs.readdirSync(dir).filter((f) => f.endsWith('.md'))) {
    const text = fs.readFileSync(path.join(dir, page), 'utf8');
    const front = text.match(/^---\n([\s\S]*?)\n---\n/);
    assert.ok(front, page + ': missing front matter');
    const title = JSON.parse(front[1].match(/^title: (.+)$/m)?.[1] ?? 'null');
    const position = Number(front[1].match(/^sidebar_position: (\d+)$/m)?.[1]);
    assert.ok(typeof title === 'string' && title.trim(), page + ': empty title');
    assert.ok(Number.isInteger(position) && position > 0, page + ': invalid sidebar position');
    positions.push(position);

    const rows = text.split('\n').filter((line) => line.startsWith('|') && line.includes('pathname:///templates/'));
    const count = text.match(/^(\d+) templates?\. /m);
    assert.ok(count, page + ': missing template count');
    assert.equal(Number(count[1]), rows.length, page + ': incorrect template count');
    const labels = new Set();
    for (const row of rows) {
      const cells = row.slice(1, -1).split(/(?<!\\)\|/).map((c) => c.trim());
      const label = cells[0];
      const encoded = row.match(/pathname:\/\/\/templates\/([^()\s]+)/)?.[1];
      assert.ok(encoded, page + ': missing template link');
      const file = encoded.split('/').map(decodeURIComponent).join('/');
      const top = file.includes('/') ? file.split('/')[0] : '';
      const expected = /^\d+\s/.test(top) ? top.replace(/^\d+\s+/, '') : 'Miscellaneous';
      assert.equal(title, expected, file + ': wrong catalog category');
      assert.ok(label && !/[<>{}]/.test(label) && !/\.html?$/i.test(label),
        file + ': unreadable template label: ' + label);
      // The same basename may be used for an HTML file and a downloadable ZIP.
      const typedLabel = label + '\0' + cells[1];
      assert.ok(!labels.has(typedLabel), page + ': duplicate display name: ' + label);
      labels.add(typedLabel);
      found.push(file);
    }
  }
  assert.deepEqual(found.sort(), [...entries].sort());
  assert.deepEqual(positions.sort((a, b) => a - b), positions.map((_, i) => i + 1));
});

const fixture = (html, name = 'new-template.html') => ({name, html, ...parse(html)});
const accessible = '<!doctype html><html lang="uk"><head><title>Newsletter</title>' +
  '<meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
  '</head><body><h1>Hello</h1><img src="logo.png" alt="Logo"><img src="line.png" alt=""></body></html>';

test('parser ignores comments and CSS markup and accepts decorative images', () => {
  const doc = fixture(accessible.replace('</head>',
    '<!-- <img src="hidden.png"> --><style>/* <script><\/script> */</style></head>'));
  assert.deepEqual(regressions(doc), []);
  assert.deepEqual(metadataProblems(doc), []);
  assert.deepEqual(activeContent(doc), []);
  assert.equal(doc.elements.filter((e) => e.tag === 'img').length, 2);
});

test('validation detects missing accessibility metadata and broken references', () => {
  const bad = fixture('<html><head><meta charset="windows-1251">' +
    '<meta name="viewport" content="initial-scale=0"></head>' +
    '<body dir="sideways"><img src="a.png"><p aria-labelledby="absent">Text</p></body></html>');
  assert.deepEqual(Object.keys(accessibilityGaps(bad)), ['language', 'title', 'imageAlt']);
  assert.equal(metadataProblems(bad).length, 3);
  assert.equal(accessibilityAttributeProblems(bad).length, 2);
  const legacy = fixture('<html><body><img src="a.png"><img src="b.png"></body></html>');
  const improved = new Map([[legacy.name, {language: 1, title: 1, charset: 1, viewport: 1, imageAlt: 1}]]);
  assert.deepEqual(regressions(legacy, improved), ['imageAlt: 2 occurrence(s), allowed 1']);
});

test('validation detects active content including encoded URL schemes', () => {
  const doc = fixture(accessible.replace('</body>',
    '<script src="x.js"><\/script><a href="java&#115;cript:alert(1)">Link</a>' +
    '<img src="x.png" alt="" onerror="alert(1)"></body>'));
  assert.equal(activeContent(doc).length, 3);
});
