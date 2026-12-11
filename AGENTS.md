# Guidance for AI coding agents

This repository is a collection of free third-party HTML email templates plus a Docusaurus site that publishes them as a browsable gallery: https://llazyemail.github.io/free-email-templates-to-try/

Roadmap and task list: [issue #17](https://github.com/LLazyEmail/free-email-templates-to-try/issues/17). Work on this repo should map to one of the issues linked there.

## Layout

| Path | What it is |
| --- | --- |
| `01 Food & Recipes`, `02 Startups`, `04 Lifestyle`, `05 Vouchful`, `07 Unfiltered`, `08 Ecommerce`, `09 Billing` | Template folders. A numbered folder is a catalog category. The numbers are only sort keys (there is no 03 or 06). |
| Other folders, `*.html` and `*.zip` at the root | Templates that are not in a numbered folder. They are listed under **Miscellaneous**. |
| `images/` | Screenshots used by the README. |
| `scripts/build-catalog.mjs` | Generates `static/templates/` and `docs/catalog/` on every `npm start` and `npm run build`. |
| `docs/intro.md` | Hand-written intro page of the site. |
| `docusaurus.config.js`, `sidebars.js`, `src/`, `static/img/` | Docusaurus site configuration. |
| `.github/workflows/` | `test-deploy.yml` (build on pull requests) and `deploy.yml` (publish to GitHub Pages from `main`). Both call reusable workflows from `LLazyEmail/documentation-actions`. |

`docs/catalog/` and `static/templates/` are generated and git-ignored. Never commit them and never edit them by hand.

## Commands

```bash
npm ci
npm run catalog   # regenerate docs/catalog/ and static/templates/ only
npm run build     # catalog + Docusaurus production build into build/
npm start         # dev server
```

A change is not done until `npm run build` succeeds. The site is configured with `onBrokenLinks: 'throw'`.

## Do

- Keep PRs small and single-purpose, and open them as **drafts** against `main`.
- Keep existing content in place. Extend or annotate it; mark legacy parts instead of removing them.
- Update the README (and `docs/intro.md` when visitors need to know) in the same PR as the change.
- Put `Closes #N` in the PR body and add `Co-authored-by: petroved <arthur.tkachenko.netweight@gmail.com>` to commits made for Arthur Tkachenko.
- If a PR depends on another, start its body with `Merge after #X`.

## Don't

- Don't merge or close PRs, create tags or releases, or push to `main`.
- Don't enable or change GitHub Pages or other repo settings; ask a human.
- Don't delete third-party templates. Their licences have not been audited, and that decision belongs to the owner. See the attribution issue (#14).
- Don't claim a template's author or licence unless the source is known. Write "unknown" instead.
- Don't add a package token or any secret to the repo.

## Where this is going

The gallery will gain screenshots (#13), credits and sources (#14) and a "Built with our generator" page fed by HTML rendered by `generate-template` (#15). The gallery only consumes HTML files, so it needs no package registry access.
