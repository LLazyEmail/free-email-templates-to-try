#!/usr/bin/env node
// Writes ATTRIBUTION.md from scripts/sources.json.
// Run `npm run attribution` after editing sources.json and commit the result.

import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const sources = JSON.parse(
  fs.readFileSync(path.join(ROOT, 'scripts/sources.json'), 'utf8'),
);

const rows = (status) =>
  Object.entries(sources)
    .filter(([, v]) => v.status === status)
    .sort(([a], [b]) => a.localeCompare(b));
const cell = (s) => String(s ?? '').replace(/\|/g, '\\|');

const table = (entries) =>
  [
    '| Template (file or folder) | Credit | Source | Licence as stated | Evidence |',
    '| --- | --- | --- | --- | --- |',
    ...entries.map(
      ([key, v]) =>
        `| ${cell(key)} | ${cell(v.credit)} | ${v.url ? `<${v.url}>` : '-'} | ${cell(v.licence) || '-'} | ${cell(v.evidence)} |`,
    ),
  ].join('\n');

const stated = rows('stated');
const hints = rows('hint');
const unknown = rows('unknown');

const out = `# Attribution

The templates in this repository were not created by LLazyEmail. All credit goes to the developers and companies that made and shared them.

This file is generated from [\`scripts/sources.json\`](./scripts/sources.json) by \`npm run attribution\`. It records only what the repository itself shows (a README, a licence file, an HTML comment, a note inside a zip). Where nothing is recorded the template is listed as **unknown**; nothing here is guessed.

**Licences have not been audited.** "Licence as stated" quotes what a file in the repository says; it is not a legal check. Brand names and logos in the templates belong to their owners.

To correct or add a source, edit \`scripts/sources.json\` and run \`npm run attribution\`.

## Source recorded (${stated.length})

${table(stated)}

## Hint only, unconfirmed (${hints.length})

${table(hints)}

## Unknown (${unknown.length})

No source or licence is recorded for these. If you know where one came from, please open an issue.

${unknown.map(([k, v]) => `- ${k}${v.evidence && !v.evidence.startsWith('No source') ? ` (${v.evidence})` : ''}`).join('\n')}
`;
fs.writeFileSync(path.join(ROOT, 'ATTRIBUTION.md'), out);
console.log(`ATTRIBUTION.md: ${stated.length} stated, ${hints.length} hint, ${unknown.length} unknown`);
