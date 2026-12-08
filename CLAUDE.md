# GPC Check — notes for Claude Code

Safari + Firefox MV3 extension that reports whether Global Privacy Control is sent, whether the site's consent manager (CMP) recorded it, and what the CMP declares vs. what the page loads. Read-only; nothing leaves the browser.

## Layout

| Path | Role |
|---|---|
| `extension/` | Source of truth (Safari, MV3) |
| `xcode/GPC Check/GPC Check Extension/Resources/` | The copy Safari actually loads. Must match `extension/` byte for byte |
| `xcode/GPC Check/` | Xcode project (app + extension targets) |
| `firefox/` | Generated from `extension/` by `tools/build-firefox.js`. Firefox-only overrides live in `tools/firefox/` |
| `tools/` | `bundle-background.js`, `build-firefox.js`, `icons/build.py` (icons from the GPC mark) |
| `test/` | `run.js` (unit, no deps), `integration*.js` (jsdom), `fixtures.js`, `snapshots/` |
| `docs/` | Privacy policy, served by GitHub Pages from `main` /docs |

`background.js` contains a generated bundle of `cmp-schema.js` + `analyze.js` between the `BUNDLE` markers. Edit those two files, then rerun the bundler. Never hand-edit inside the markers.

## Build and test

Run in this order from the repo root before anything lands in `extension/`:

```sh
node tools/bundle-background.js
node test/run.js
node test/integration.js
node tools/build-firefox.js
node test/integration-firefox.js
```

Integration tests need `jsdom` (`npm install`). jsdom runs are slow; allow ~3 minutes.

## Dual-copy rule (Safari)

Every file changed or added in `extension/` is copied to `xcode/GPC Check/GPC Check Extension/Resources/`. Verify:

```sh
diff -rq extension "xcode/GPC Check/GPC Check Extension/Resources"
```

No output = in sync. Use `cmp` for single files.

- New files: list them for the maintainer to add to the "GPC Check Extension > Resources" group in Xcode (target: GPC Check Extension). Do not edit `project.pbxproj`.
- Never run `safari-web-extension-converter`. It resets the hand-set bundle IDs.
- Do not run `xcodebuild` unless asked. The maintainer builds Safari in Xcode.

## Firefox

- Firefox changes go in `firefox/` (or `tools/firefox/` + the build script) only.
- If a Firefox fix also applies to Safari, list it separately and ask before touching `extension/`.
- Loaded unsigned via `about:debugging`.

## Before submitting to Firefox (AMO) or Apple

Review everything since the last release tag (`git diff <last tag>..HEAD`) and report the results to the maintainer before they submit. Do this unasked whenever a submission, release or version bump comes up.

- Every doc claim matches the code: the READMEs (statuses table, badge colours, "GPC signals checked", CMP adapters), the privacy policy in `docs/`, and the store notes. Check them against `analyze.js`, `background.js` and `adapter-*.js`.
- The version is the same everywhere it's set: `extension/manifest.json`, `VERSION` in `extension/background.js` (outside the `BUNDLE` markers), `extension/README.md`, `tools/firefox/manifest.json` and `README.md`, `package.json`, `package-lock.json`, root `README.md`. The maintainer sets the Xcode version.
- The full build and test sequence above passes, integration tests included (Node 22.19 or later).
- `diff -rq extension "xcode/GPC Check/GPC Check Extension/Resources"` prints nothing, and `firefox/` is rebuilt from the current `extension/`.
- No personal details, absolute local paths or secrets in the diff.
- Say plainly what was not checked.

Review your own edits against the code before reporting them as done.

## Conventions

- Plain JS, no framework, no runtime dependencies. Dev dependency is jsdom only.
- One adapter per CMP: `extension/adapter-<cmp>.js`. Unknown/IAB CMPs go through `adapter-iab.js`.
- Test against saved fixtures in `test/` before touching live behavior. Prefer fixtures built from real captures over invented data.
- Test sites and fixtures: use the CMP vendors' own websites (e.g. onetrust.com, osano.com, datagrail.io), not sites of companies that merely use a CMP.
- A CMP script that fails to load must report "blocked", never "no CMP".
- UI: no vendor logos. CMPs are shown as a text badge only.
- No personal email or contact details anywhere in the repo. The only contact address is the project's: gpc-check@proton.me.
- No absolute local paths in committed files.
- Don't commit or push without asking.
