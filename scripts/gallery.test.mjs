import test, {before, after} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync, spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {htmlReferences, validateGallery, zipProblems} from './validate-gallery.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
let workspace;
let base;
let index = 0;

function runCatalog(root) {
  execFileSync(process.execPath, [path.join(root, 'scripts/build-catalog.mjs')], {
    cwd: root,
    stdio: 'pipe',
  });
}

function write(root, file, content) {
  const target = path.join(root, file);
  fs.mkdirSync(path.dirname(target), {recursive: true});
  fs.writeFileSync(target, content);
}

// Minimal stored ZIP, sufficient for deterministic archive fixtures.
function zip(name, content) {
  const filename = Buffer.from(name);
  const data = Buffer.from(content);
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  crc = (crc ^ 0xffffffff) >>> 0;

  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt32LE(crc, 14);
  local.writeUInt32LE(data.length, 18);
  local.writeUInt32LE(data.length, 22);
  local.writeUInt16LE(filename.length, 26);

  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt32LE(crc, 16);
  central.writeUInt32LE(data.length, 24);
  central.writeUInt32LE(data.length, 20);
  central.writeUInt16LE(filename.length, 28);

  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length + filename.length, 12);
  end.writeUInt32LE(local.length + filename.length + data.length, 16);
  return Buffer.concat([local, filename, data, central, filename, end]);
}

const doc = (body) => '<!doctype html><html><head></head><body>' + body + '</body></html>';

before(() => {
  workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'gallery-validation-'));
  base = path.join(workspace, 'base');
  // Copy the generator and any data files or helper modules it uses.
  fs.cpSync(path.join(ROOT, 'scripts'), path.join(base, 'scripts'), {recursive: true});
  const dir = '01 Food & Recipes/welcome (new)';
  write(base, dir + '/src/index.html', doc('<p>Source</p>'));
  write(base, dir + '/dist/index.html', doc(
    '<img src="logo.png"><link rel="stylesheet" href="style.css">' +
    '<img src="https://example.com/external.png"><a href="*|UNSUB|*">Unsubscribe</a>',
  ));
  write(base, dir + '/dist/logo.png', 'image fixture');
  write(base, dir + '/dist/style.css', 'body { background: url("logo.png"); }');
  write(base, 'archive.zip', zip('index.html', doc('<p>Archived email</p>')));
  write(base, 'images/intro.png', 'screenshot fixture');
  write(base, 'docs/intro.md', '<img src={require(\'../images/intro.png\').default} alt="Intro" />');
  runCatalog(base);
  fs.cpSync(path.join(base, 'static'), path.join(base, 'build'), {recursive: true});
  for (const entry of validateGallery(base).entries) {
    const href = '/free-email-templates-to-try/templates/' + entry.url;
    const page = path.join(base, 'build/catalog/' + entry.slug + '.html');
    fs.mkdirSync(path.dirname(page), {recursive: true});
    fs.appendFileSync(page, '<a href="' + href + '">Open</a>');
  }
});

after(() => {
  if (workspace) fs.rmSync(workspace, {recursive: true, force: true});
});

function fixture(t) {
  const root = path.join(workspace, 'case-' + ++index);
  fs.cpSync(base, root, {recursive: true});
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  return root;
}

function edit(root, file, change) {
  const target = path.join(root, file);
  const beforeText = fs.readFileSync(target, 'utf8');
  const afterText = change(beforeText);
  assert.notEqual(afterText, beforeText, 'fixture change must modify ' + file);
  fs.writeFileSync(target, afterText);
}

function expectError(root, pattern, options) {
  const result = validateGallery(root, options);
  assert.ok(
    result.errors.some((e) => pattern.test(e)),
    'Expected ' + pattern + ', received:\n' + result.errors.join('\n'),
  );
  return result;
}

const HTML = '01 Food & Recipes/welcome (new)/dist/index.html';
const PAGE = 'docs/catalog/food-and-recipes.md';

function firstRow(text) {
  return text.split('\n').find((line) => line.includes('pathname:///templates/'));
}

function changeRow(root, column, value) {
  edit(root, PAGE, (text) => {
    const header = text.split('\n').find((line) => line.startsWith('| Template |'));
    const i = header.split('|').slice(1, -1).map((c) => c.trim()).indexOf(column);
    assert.ok(i >= 0);
    const row = firstRow(text);
    const cells = row.split('|');
    cells[i + 1] = ' ' + value + ' ';
    return text.replace(row, cells.join('|'));
  });
}

test('repository gallery is valid', () => {
  runCatalog(ROOT);
  const built = process.env.GALLERY_VALIDATE_BUILT === '1';
  const result = validateGallery(ROOT, {built});
  assert.deepEqual(result.errors, []);
  assert.ok(result.entries.length > 0);
});

test('every tracked gallery template is published and catalog coverage is complete', () => {
  // Compare against the source checkout so an omitted template cannot pass
  // simply because the generator failed to copy it.
  const tracked = execFileSync('git', ['-C', ROOT, 'ls-files', '-z'], {encoding: 'utf8'})
    .split('\0').filter(Boolean);
  const result = validateGallery(ROOT);
  const listed = new Set(result.entries.map((e) => e.file));
  for (const file of tracked) {
    if (!/\.(?:html?|zip)$/i.test(file)) continue;
    const parts = file.split('/');
    if (parts.some((p) => p === '__MACOSX' || p === '.DS_Store')) continue;
    if (['.github', 'docs', 'src', 'static', 'scripts'].includes(parts[0])) continue;
    const source = file.match(/^(.*)\/src\/(index\.html?)$/i);
    const expected = source && tracked.includes(source[1] + '/dist/' + source[2])
      ? source[1] + '/dist/' + source[2]
      : file;
    assert.ok(listed.has(expected), 'Tracked template is missing from catalog: ' + file);
    assert.ok(fs.existsSync(path.join(ROOT, 'static/templates', file)), 'Tracked template was not copied: ' + file);
  }
});

test('valid fixture supports encoded paths, thumbnail columns and built output', (t) => {
  const root = fixture(t);
  const result = validateGallery(root, {built: true});
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.warnings, []);
  assert.deepEqual(result.entries.map((e) => e.file).sort(), [HTML, 'archive.zip'].sort());

  write(root, 'static/screenshots/welcome.jpg', 'thumbnail');
  edit(root, PAGE, (text) => text.replace('| Template |', '| Template | Thumbnail |')
    .replace('| --- |', '| --- | --- |')
    .replace(firstRow(text), (row) => row.replace(
      /^\| ([^|]+) \|/,
      '| $1 | [![Preview](@site/static/screenshots/welcome.jpg)](pathname:///templates/x) |',
    )));
  assert.deepEqual(validateGallery(root).errors, []);

  fs.rmSync(path.join(root, 'static/screenshots/welcome.jpg'));
  expectError(root, /missing or invalid thumbnail/);
});

test('missing generated catalog fails with instructions', (t) => {
  const root = fixture(t);
  fs.rmSync(path.join(root, 'docs/catalog'), {recursive: true});
  expectError(root, /Generated catalog is missing/);
});

test('missing preview and missing source files fail', (t) => {
  const root = fixture(t);
  fs.rmSync(path.join(root, 'static/templates', HTML));
  expectError(root, /published preview does not exist/);
  fs.rmSync(path.join(root, HTML));
  expectError(root, /source file does not exist/);
});

test('missing or invalid metadata fails', (t) => {
  const root = fixture(t);
  edit(root, PAGE, (text) => text.replace(/^title: .*$/m, 'title: ""'));
  expectError(root, /missing category title/);
  changeRow(root, 'Template', '');
  expectError(root, /empty template name/);
  changeRow(root, 'Type', 'PDF');
  expectError(root, /invalid template type/);
  changeRow(root, 'Source', 'none');
  expectError(root, /source link does not match/);
  changeRow(root, 'Preview', '');
  expectError(root, /missing or invalid preview link/);
});

test('duplicate, omitted and unsafe catalog entries fail', (t) => {
  const root = fixture(t);
  const original = fs.readFileSync(path.join(root, PAGE), 'utf8');
  const row = firstRow(original);
  write(root, PAGE, original.replace(row, row + '\n' + row));
  expectError(root, /duplicate template/);
  write(root, PAGE, original.replace(row + '\n', ''));
  expectError(root, /Template is missing from the catalog/);
  expectError(root, /declared template count/);
  write(root, PAGE, original.split('pathname:///templates/').join('pathname:///templates/../'));
  expectError(root, /published preview does not exist/);
});

test('empty HTML and stale published copies fail', (t) => {
  const root = fixture(t);
  write(root, 'static/templates/' + HTML, doc('<p>Stale</p>'));
  expectError(root, /published copy differs from source/);
  write(root, HTML, '<style>body { color: red; }</style>');
  runCatalog(root);
  expectError(root, /empty or non-HTML template/);
});

test('missing HTML, CSS and incorrectly cased assets fail', (t) => {
  const root = fixture(t);
  fs.rmSync(path.join(root, 'static/templates/01 Food & Recipes/welcome (new)/dist/logo.png'));
  expectError(root, /missing local asset: logo\.png/);

  runCatalog(root);
  write(root, 'static/templates/01 Food & Recipes/welcome (new)/dist/style.css',
    'body { background: url(Logo.png); }');
  expectError(root, /style\.css: missing local asset: Logo\.png/);

  write(root, HTML, doc('<img src="../../../../outside.png"><img src="%ZZ.png">'));
  runCatalog(root);
  expectError(root, /asset path leaves the gallery/);
  expectError(root, /invalid URL encoding/);
});

test('only explicitly known legacy asset problems become warnings', (t) => {
  const root = fixture(t);
  write(root, HTML, '<table><tr><td><img src="legacy.png"></td></tr></table>');
  runCatalog(root);
  expectError(root, /missing local asset: legacy\.png/);
  const result = validateGallery(root, {knownMissingAssets: {[HTML]: ['legacy.png']}});
  assert.deepEqual(result.errors, []);
  assert.equal(result.warnings.length, 2);
});

test('external links, data URLs, comments and email placeholders are ignored or collected correctly', (t) => {
  const root = fixture(t);
  write(root, HTML, doc(
    '<!-- <img src="comment.png"> -->' +
    '<img src="//cdn.example.com/a.png">' +
    '<img src="data:image/png;base64,AAAA">' +
    '<img src="*|IMAGE|*"><img src="{{ image }}">' +
    '<img srcset="https://example.com/a.png 1x, https://example.com/b.png 2x">',
  ));
  runCatalog(root);
  assert.deepEqual(validateGallery(root).errors, []);
  assert.ok(!htmlReferences(fs.readFileSync(path.join(root, HTML), 'utf8')).refs.includes('comment.png'));
  write(root, HTML, doc('<img srcset="logo.png 1x, absent.png 2x">'));
  runCatalog(root);
  expectError(root, /missing local asset: absent\.png/);
});

test('corrupt archives and archives without HTML fail', (t) => {
  const root = fixture(t);
  assert.deepEqual(zipProblems(zip('index.html', doc('<p>Hello</p>'))), []);
  const corrupted = zip('index.html', doc('<p>Hello</p>'));
  corrupted[30 + 'index.html'.length + 20] ^= 1;
  assert.ok(zipProblems(corrupted).some((p) => /corrupt ZIP entry/.test(p)));
  assert.ok(zipProblems(zip('../index.html', doc('x'))).some((p) => /unsafe ZIP entry/.test(p)));
  assert.ok(zipProblems(zip('readme.txt', 'hello')).some((p) => /no readable HTML/.test(p)));
  write(root, 'archive.zip', 'not a zip');
  runCatalog(root);
  expectError(root, /archive\.zip: invalid ZIP archive/);
});

test('missing introduction screenshots and published tooling fail', (t) => {
  const root = fixture(t);
  fs.rmSync(path.join(root, 'images/intro.png'));
  expectError(root, /docs\/intro\.md: missing screenshot/);
  write(root, 'static/templates/scripts/gallery.test.mjs', '// test');
  expectError(root, /Non-template file copied into the gallery/);
  write(root, 'static/templates/__MACOSX/file', 'metadata');
  expectError(root, /__MACOSX/);
});

test('built site must contain every preview link and asset', (t) => {
  const root = fixture(t);
  write(root, 'build/catalog/food-and-recipes.html', '<html></html>');
  expectError(root, /missing preview link/, {built: true});
  fs.rmSync(path.join(root, 'build/templates', HTML));
  expectError(root, /Build is missing template asset/, {built: true});
  fs.rmSync(path.join(root, 'build/catalog/miscellaneous.html'));
  expectError(root, /Build is missing catalog page/, {built: true});
});

test('command-line validator exits nonzero for a broken gallery', (t) => {
  const root = fixture(t);
  const run = () => spawnSync(process.execPath, [path.join(root, 'scripts/validate-gallery.mjs')], {
    encoding: 'utf8',
    env: {...process.env, GITHUB_ACTIONS: 'false'},
  });
  assert.equal(run().status, 0);
  fs.rmSync(path.join(root, 'static/templates', HTML));
  const failed = run();
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /published preview does not exist/);
});
