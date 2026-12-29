# Gallery validation

The validation tests use Node.js's built-in test runner (Node 20 or later) and
need no installed dependencies or network access.

From the repository root:

```sh
node --test scripts/gallery.test.mjs
node scripts/validate-gallery.mjs
```

The tests regenerate `docs/catalog/` and `static/templates/`, validate the
repository's gallery, and run regression tests against isolated temporary
fixtures. These generated directories are git-ignored.

To also verify the rendered catalog pages and files produced by Docusaurus:

```sh
npm run build
node scripts/validate-gallery.mjs --built
```

The validator checks catalog metadata, unique entries, preview and source
links, copied files, HTML content, local HTML and CSS assets, downloadable ZIP
archives, and the screenshots on the introduction page. External URLs and
email-provider placeholders are not fetched. The optional built-site check
also verifies that the rendered pages retain the gallery's base path.

Three missing assets in existing third-party templates are listed in
`KNOWN_MISSING_ASSETS` in `scripts/validate-gallery.mjs` and reported as
warnings. Other missing local assets fail validation. Older HTML fragments and
documents missing closing tags remain warnings; empty or non-HTML files fail.

`.github/workflows/gallery-validation.yml` runs the dependency-free tests and
validator on pull requests, pushes to `main`, and manual dispatch. The existing
Test deployment workflow continues to build the Docusaurus site.

These files live under `scripts/`, which the catalog generator already excludes
from the published site.
