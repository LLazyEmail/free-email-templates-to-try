#!/usr/bin/env node
// Validates the generated gallery using only Node.js built-ins.
// Usage: node scripts/build-catalog.mjs && node scripts/validate-gallery.mjs [--built]
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import {fileURLToPath} from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SOURCE_PREFIX =
  'https://github.com/LLazyEmail/free-email-templates-to-try/blob/main/';
const BASE_PATH = '/free-email-templates-to-try/';
const TOOLING = new Set([
  '.git', '.github', '.docusaurus', 'node_modules', 'build', 'docs',
  'src', 'static', 'scripts', 'package.json', 'package-lock.json',
]);

// Known missing assets in existing third-party templates are warnings.
// Any other missing local asset fails validation.
export const KNOWN_MISSING_ASSETS = {
  '04 Lifestyle/luxuryDaily.html': ['webfonts/2FDB35_1_0.woff'],
  '01 Food & Recipes/click-your-treat-and-earn-3x-points/dist/index.html': [
    'images/102819_HalloweenPickYourTreat_bg-gradient-1x.jpg',
    'images/102819_HalloweenPickYourTreat_bg-round-table-1x.jpg',
  ],
};

const crcTable = Array.from({length: 256}, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const byte of buf) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// GitHub Pages paths are case-sensitive.
function exactFile(base, relative) {
  if (!relative || relative.includes('\0') || relative.includes('\\')) return null;
  const parts = relative.split('/');
  if (parts.some((p) => p === '..' || p === '')) return null;
  try {
    let current = base;
    for (const part of parts) {
      if (part === '.') continue;
      if (!fs.readdirSync(current).includes(part)) return null;
      current = path.join(current, part);
    }
    const realBase = fs.realpathSync(base);
    if (!fs.realpathSync(current).startsWith(realBase + path.sep)) return null;
    return fs.statSync(current).isFile() ? current : null;
  } catch {
    return null;
  }
}

function walk(base, relative = '') {
  const dir = path.join(base, relative);
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const entry of fs.readdirSync(dir, {withFileTypes: true})) {
    const rel = relative ? relative + '/' + entry.name : entry.name;
    if (entry.isDirectory()) out.push(...walk(base, rel));
    else out.push(rel);
  }
  return out;
}

function decode(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

function splitRow(line) {
  const text = line.trim();
  const parts = text.split(/(?<!\\)\|/);
  if (text.startsWith('|')) parts.shift();
  if (text.endsWith('|') && !text.endsWith('\\|')) parts.pop();
  return parts.map((p) => p.trim().replace(/\\\|/g, '|'));
}

function decodeEntities(text) {
  return text.replace(/&(#x[0-9a-f]+|#\d+|amp|quot|apos|lt|gt);/gi, (match, entity) => {
    const named = {amp: '&', quot: '"', apos: "'", lt: '<', gt: '>'};
    if (entity[0] === '#') {
      const hex = entity[1].toLowerCase() === 'x';
      const n = parseInt(entity.slice(hex ? 2 : 1), hex ? 16 : 10);
      return n <= 0x10ffff ? String.fromCodePoint(n) : match;
    }
    return named[entity.toLowerCase()] ?? match;
  });
}

function tags(html) {
  const out = [];
  const re = /<([a-z][\w:-]*)\b((?:"[^"]*"|'[^']*'|[^'">])*)>/gi;
  for (const m of html.replace(/<!--[\s\S]*?-->/g, '').matchAll(re)) {
    const attrs = Object.create(null);
    for (const a of m[2].matchAll(/([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g)) {
      const name = a[1].toLowerCase();
      if (!(name in attrs)) attrs[name] = decodeEntities(a[2] ?? a[3] ?? a[4] ?? '');
    }
    out.push({tag: m[1].toLowerCase(), attrs});
  }
  return out;
}

function cssReferences(css) {
  const refs = [];
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, '');
  for (const m of clean.matchAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*?))\s*\)/gi))
    refs.push(m[1] ?? m[2] ?? m[3] ?? '');
  for (const m of clean.matchAll(/@import\s+(?:"([^"]+)"|'([^']+)')/gi))
    refs.push(m[1] ?? m[2]);
  return refs.map((r) => r.trim()).filter(Boolean);
}

export function htmlReferences(html) {
  const refs = [];
  const stylesheets = new Set();
  let base = null;
  for (const {tag, attrs: a} of tags(html)) {
    const add = (v) => {
      if (v !== undefined && v.trim()) refs.push(v.trim());
    };
    if (tag === 'base' && a.href !== undefined && base === null) base = a.href;
    if (['img', 'script', 'iframe', 'source', 'audio', 'video', 'input', 'embed'].includes(tag))
      add(a.src);
    if (tag === 'video') add(a.poster);
    if (['body', 'table', 'td', 'th', 'tr'].includes(tag)) add(a.background);
    if (tag === 'object') add(a.data);
    if (tag === 'link') {
      const rel = a.rel ?? '';
      if (/(?:^|\s)(?:stylesheet|icon|preload|apple-touch-icon)(?:\s|$)/i.test(rel))
        add(a.href);
      if (/(?:^|\s)stylesheet(?:\s|$)/i.test(rel) && a.href)
        stylesheets.add(a.href.trim());
    }
    if (['img', 'source'].includes(tag) && a.srcset && !a.srcset.trim().startsWith('data:')) {
      for (const candidate of a.srcset.split(',')) add(candidate.trim().split(/\s+/)[0]);
    }
    if (a.style) refs.push(...cssReferences(a.style));
  }
  for (const m of html.replace(/<!--[\s\S]*?-->/g, '').matchAll(/<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi))
    refs.push(...cssReferences(m[1]));
  return {refs: [...new Set(refs)], stylesheets, base};
}

// External, inline, fragment-only and email-provider URLs are not local files.
function localReference(ref) {
  const value = ref.trim();
  if (
    !value ||
    value.startsWith('#') ||
    value.startsWith('//') ||
    /^[a-z][a-z0-9+.-]*:/i.test(value) ||
    /(?:\*\|.*?\|\*|\{\{.*?\}\}|%%.*?%%)/.test(value) ||
    value.includes('${')
  )
    return null;
  const clean = value.split(/[?#]/, 1)[0];
  if (!clean) return null;
  return {path: decode(clean)};
}

function resolveLocal(from, ref) {
  let resolved;
  if (ref.startsWith('/')) {
    const prefix = BASE_PATH + 'templates/';
    if (!ref.startsWith(prefix)) return null;
    resolved = path.posix.normalize(ref.slice(prefix.length));
  } else {
    resolved = path.posix.normalize(path.posix.join(path.posix.dirname(from), ref));
  }
  if (resolved === '..' || resolved.startsWith('../') || resolved.startsWith('/'))
    return null;
  return resolved;
}

function isHtml(html) {
  const clean = html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '');
  return /<(?:html|body|table|div|p|h[1-6]|center|main|section|article|span|img|a|tr|td)\b[^>]*>/i.test(clean);
}

export function zipProblems(buf) {
  try {
    let end = -1;
    for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) {
      if (
        buf.readUInt32LE(i) === 0x06054b50 &&
        i + 22 + buf.readUInt16LE(i + 20) === buf.length
      ) {
        end = i;
        break;
      }
    }
    if (end < 0) return ['invalid ZIP archive'];
    if (buf.readUInt16LE(end + 4) || buf.readUInt16LE(end + 6))
      return ['multi-part ZIP archives are not supported'];
    const count = buf.readUInt16LE(end + 10);
    let offset = buf.readUInt32LE(end + 16);
    const problems = [];
    let htmlCount = 0;
    let total = 0;
    for (let i = 0; i < count; i++) {
      if (buf.readUInt32LE(offset) !== 0x02014b50)
        return ['invalid ZIP central directory'];
      const flags = buf.readUInt16LE(offset + 8);
      const method = buf.readUInt16LE(offset + 10);
      const checksum = buf.readUInt32LE(offset + 16);
      const compressed = buf.readUInt32LE(offset + 20);
      const size = buf.readUInt32LE(offset + 24);
      const nameLen = buf.readUInt16LE(offset + 28);
      const local = buf.readUInt32LE(offset + 42);
      const name = buf.toString('utf8', offset + 46, offset + 46 + nameLen);
      offset += 46 + nameLen + buf.readUInt16LE(offset + 30) + buf.readUInt16LE(offset + 32);
      const parts = name.split('/');
      if (name.startsWith('/') || name.includes('\\') || parts.includes('..') || /^[a-z]:/i.test(name)) {
        problems.push('unsafe ZIP entry: ' + name);
        continue;
      }
      if (name.endsWith('/')) continue;
      if (flags & 1) {
        problems.push('encrypted ZIP entry: ' + name);
        continue;
      }
      total += size;
      if (total > 100 * 1024 * 1024)
        return ['ZIP archive exceeds 100 MB uncompressed'];
      if (buf.readUInt32LE(local) !== 0x04034b50) {
        problems.push('invalid ZIP entry: ' + name);
        continue;
      }
      const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
      if (start + compressed > buf.length) {
        problems.push('truncated ZIP entry: ' + name);
        continue;
      }
      const data = buf.subarray(start, start + compressed);
      let content;
      if (method === 0) content = data;
      else if (method === 8)
        content = zlib.inflateRawSync(data, {maxOutputLength: Math.max(size, 1)});
      else {
        problems.push('unsupported ZIP compression: ' + name);
        continue;
      }
      if (content.length !== size || crc32(content) !== checksum) {
        problems.push('corrupt ZIP entry: ' + name);
        continue;
      }
      if (
        /\.html?$/i.test(name) &&
        !parts.includes('__MACOSX') &&
        !path.posix.basename(name).startsWith('._')
      ) {
        if (isHtml(content.toString('utf8'))) htmlCount++;
        else problems.push('ZIP entry is not HTML: ' + name);
      }
    }
    if (!htmlCount) problems.push('ZIP archive contains no readable HTML template');
    return problems;
  } catch (error) {
    return ['unreadable ZIP archive: ' + error.message];
  }
}

function checkAssets(file, html, published, known, errors, warnings) {
  const initial = htmlReferences(html);
  let baseFile = file;
  if (initial.base !== null && initial.base.trim()) {
    const base = localReference(initial.base);
    if (base === null) return; // Relative assets use an external base URL.
    let dir = null;
    if (base.path !== null) {
      try {
        const baseUrl = new URL(file.split('/').map(encodeURIComponent).join('/'), 'https://gallery.invalid/' + BASE_PATH.slice(1) + 'templates/');
        const resolved = new URL(initial.base, baseUrl);
        const prefix = BASE_PATH + 'templates/';
        if (resolved.pathname.startsWith(prefix)) {
          const pathname = decode(resolved.pathname.slice(prefix.length));
          if (pathname !== null) {
            dir = pathname.endsWith('/') || !pathname ? pathname : path.posix.dirname(pathname);
          }
        }
      } catch {
        dir = null;
      }
    }
    if (dir === null) {
      errors.push(file + ': invalid base URL: ' + initial.base);
      return;
    }
    baseFile = path.posix.join(dir, '__base__');
  }

  const visited = new Set([file]);
  const queue = [{file, refs: initial.refs}];
  while (queue.length) {
    const item = queue.shift();
    for (const ref of item.refs) {
      const local = localReference(ref);
      if (!local) continue;
      const from = item.file === file ? baseFile : item.file;
      const target = local.path === null ? null : resolveLocal(from, local.path);
      const found = target ? exactFile(published, target) : null;
      if (!found) {
        const reason = local.path === null ? 'invalid URL encoding' :
          target ? 'missing local asset' : 'asset path leaves the gallery';
        const message = item.file + ': ' + reason + ': ' + ref;
        if (Object.hasOwn(known, item.file) && known[item.file].includes(ref))
          warnings.push(message);
        else errors.push(message);
        continue;
      }
      const stylesheet =
        /\.css$/i.test(target) || (item.file === file && initial.stylesheets.has(ref));
      if (stylesheet && !visited.has(target)) {
        visited.add(target);
        queue.push({
          file: target,
          refs: [...new Set(cssReferences(fs.readFileSync(found, 'utf8')))],
        });
      }
    }
  }
}

export function validateGallery(
  root = ROOT,
  {built = false, knownMissingAssets = KNOWN_MISSING_ASSETS} = {},
) {
  const errors = [];
  const warnings = [];
  const error = (message) => errors.push(message);
  const catalogDir = path.join(root, 'docs/catalog');
  const published = path.join(root, 'static/templates');
  const entries = [];
  const seen = new Set();

  if (!fs.existsSync(catalogDir) || !fs.existsSync(published)) {
    return {
      entries,
      errors: ['Generated catalog is missing; run node scripts/build-catalog.mjs first.'],
      warnings,
    };
  }

  for (const page of fs.readdirSync(catalogDir).filter((f) => f.endsWith('.md')).sort()) {
    const location = 'docs/catalog/' + page;
    const slug = page.replace(/\.md$/, '');
    const text = fs.readFileSync(path.join(catalogDir, page), 'utf8');
    const front = text.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
    const title = front?.[1].match(/^title:\s*(.*?)\s*$/m)?.[1];
    if (!title || /^(?:""|''|null|~)$/.test(title))
      error(location + ': missing category title');

    let columns = null;
    let count = 0;
    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!line.trim().startsWith('|')) {
        columns = null;
        continue;
      }
      const cells = splitRow(line);
      if (!columns) {
        columns = cells;
        const missing = ['Template', 'Type', 'Preview', 'Source'].filter((n) => !columns.includes(n));
        if (missing.length) error(location + ': missing columns: ' + missing.join(', '));
        continue;
      }
      if (cells.every((c) => /^:?-+:?$/.test(c))) continue;
      count++;
      const where = location + ':' + (i + 1);
      if (cells.length !== columns.length) {
        error(where + ': row has ' + cells.length + ' cells; expected ' + columns.length);
        continue;
      }
      const field = (name) => cells[columns.indexOf(name)] ?? '';
      const name = field('Template');
      const type = field('Type');
      if (!name) error(where + ': empty template name');
      if (type !== 'HTML' && type !== 'zip')
        error(where + ': invalid template type "' + type + '"');

      const preview = field('Preview').match(/^\[(Open|Download)\]\(pathname:\/\/\/templates\/([^()\s]+)\)$/);
      if (!preview) {
        error(where + ': missing or invalid preview link');
        continue;
      }
      const file = decode(preview[2]);
      if (!file) {
        error(where + ': invalid preview URL encoding');
        continue;
      }
      if (seen.has(file)) error(where + ': duplicate template: ' + file);
      seen.add(file);
      entries.push({file, slug, name, type, url: preview[2]});

      if (
        (type === 'HTML' && (!/\.html?$/i.test(file) || preview[1] !== 'Open')) ||
        (type === 'zip' && (!/\.zip$/i.test(file) || preview[1] !== 'Download'))
      )
        error(where + ': type or preview action does not match ' + file);

      const source = field('Source').match(/^\[GitHub\]\(([^()\s]+)\)$/)?.[1] ?? '';
      if (!source.startsWith(SOURCE_PREFIX) || decode(source.slice(SOURCE_PREFIX.length)) !== file)
        error(where + ': source link does not match ' + file);

      for (const m of field('Thumbnail').matchAll(/!\[([^\]]*)\]\(([^()\s]+)\)/g)) {
        if (!m[1].trim()) error(where + ': thumbnail has empty alternative text');
        const image = m[2];
        if (
          !image.startsWith('@site/static/') ||
          !exactFile(path.join(root, 'static'), decode(image.slice('@site/static/'.length)))
        )
          error(where + ': missing or invalid thumbnail: ' + image);
      }

      const original = exactFile(root, file);
      const copy = exactFile(published, file);
      if (!original) error(where + ': source file does not exist: ' + file);
      if (!copy) error(where + ': published preview does not exist: ' + file);
      if (!original || !copy) continue;
      const data = fs.readFileSync(copy);
      if (!data.equals(fs.readFileSync(original)))
        error(where + ': published copy differs from source: ' + file);

      if (type === 'zip') {
        for (const problem of zipProblems(data)) error(file + ': ' + problem);
      } else if (type === 'HTML') {
        const html = data.toString('utf8');
        if (!isHtml(html)) {
          error(file + ': empty or non-HTML template');
          continue;
        }
        const clean = html.replace(/<!--[\s\S]*?-->/g, '');
        if (!/<html\b/i.test(clean) || !/<\/html\s*>/i.test(clean) ||
            !/<body\b/i.test(clean) || !/<\/body\s*>/i.test(clean))
          warnings.push(file + ': HTML fragment or incomplete document structure');
        checkAssets(file, html, published, knownMissingAssets, errors, warnings);
      }
    }
    const declared = text.match(/^(\d+) templates?\. This page is generated/m);
    if (!declared || Number(declared[1]) !== count)
      error(location + ': declared template count does not match its ' + count + ' rows');

    if (built) {
      const builtPage = ['catalog/' + slug + '.html', 'catalog/' + slug + '/index.html']
        .map((candidate) => exactFile(path.join(root, 'build'), candidate))
        .find(Boolean);
      if (!builtPage) {
        error('Build is missing catalog page: ' + slug);
      } else {
        const links = new Set(
          tags(fs.readFileSync(builtPage, 'utf8'))
            .filter((t) => t.tag === 'a' && t.attrs.href !== undefined)
            .map((t) => decode(t.attrs.href)),
        );
        for (const entry of entries.filter((e) => e.slug === slug)) {
          if (!links.has(BASE_PATH + 'templates/' + entry.file))
            error('Built catalog page ' + slug + ' is missing preview link: ' + entry.file);
        }
      }
    }
  }

  if (!entries.length) error('Catalog contains no templates');

  const publishedFiles = walk(published);
  const publishedSet = new Set(publishedFiles);
  for (const file of publishedFiles) {
    const parts = file.split('/');
    if (TOOLING.has(parts[0]) || parts.some((p) => p === '__MACOSX' || p === '.DS_Store'))
      error('Non-template file copied into the gallery: ' + file);
    if (/\.(?:html?|zip)$/i.test(file)) {
      const source = file.match(/^(.*)\/src\/(index\.html?)$/i);
      const replaced = source && publishedSet.has(source[1] + '/dist/' + source[2]);
      if (replaced && seen.has(file))
        error('Duplicate source version listed instead of dist: ' + file);
      else if (!replaced && !seen.has(file))
        error('Template is missing from the catalog: ' + file);
    }
    if (built) {
      const destination = exactFile(path.join(root, 'build/templates'), file);
      if (!destination) error('Build is missing template asset: ' + file);
      else if (!fs.readFileSync(destination).equals(fs.readFileSync(path.join(published, file))))
        error('Build differs from generated template asset: ' + file);
    }
  }

  const intro = path.join(root, 'docs/intro.md');
  if (fs.existsSync(intro)) {
    const text = fs.readFileSync(intro, 'utf8');
    for (const m of text.matchAll(/<img\b[^>]*\bsrc=\{require\(['"]([^'"]+)['"]\)[^}]*\}[^>]*>/g)) {
      const relative = path.posix.normalize(path.posix.join('docs', m[1]));
      if (!exactFile(root, relative))
        error('docs/intro.md: missing screenshot: ' + m[1]);
      if (!/\balt=(?:"[^"]+"|'[^']+')/.test(m[0]))
        error('docs/intro.md: screenshot has no alternative text: ' + m[1]);
    }
  }

  return {entries, errors, warnings: [...new Set(warnings)]};
}

function annotation(message) {
  return message.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args.some((a) => a !== '--built')) {
    console.error('Usage: node scripts/validate-gallery.mjs [--built]');
    process.exitCode = 2;
  } else {
    const result = validateGallery(ROOT, {built: args.includes('--built')});
    const ci = process.env.GITHUB_ACTIONS === 'true';
    for (const warning of result.warnings)
      console.log(ci ? '::warning::' + annotation(warning) : 'Warning: ' + warning);
    for (const problem of result.errors)
      console.error(ci ? '::error::' + annotation(problem) : 'Error: ' + problem);
    console.log(
      'Gallery validation: ' + result.entries.length + ' templates, ' +
      result.errors.length + ' errors, ' + result.warnings.length + ' warnings.',
    );
    if (result.errors.length) process.exitCode = 1;
  }
}
