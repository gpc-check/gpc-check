# GPC Check

A browser extension for Safari and Firefox that shows whether [Global Privacy Control](https://globalprivacycontrol.org) is being sent to the site you're on, whether the site's consent manager recorded the opt-out, and what that consent manager declares compared with what the page actually loads.

It only reads. It never sends GPC itself (Safari's own setting or another extension does that), and nothing it observes leaves your browser.

Current version: 1.2.0. Supported consent managers: OneTrust, DataGrail, Osano, Ketch, Transcend, Termly, CookieYes, iubenda, plus an IAB TCF/GPP catch-all. It also shows the Google Consent Mode state the page gave Google's tags and, on EU pages, the IAB TCF consent data (both shown, not scored).

## Layout

| Path | What it is |
|---|---|
| `extension/` | Source of truth: the Safari Web Extension (Manifest V3). Full docs in [`extension/README.md`](extension/README.md) |
| `xcode/GPC Check/` | Xcode project that wraps the extension in a macOS app. `GPC Check Extension/Resources/` is a copy of `extension/` |
| `firefox/` | Firefox build, generated from `extension/` by `tools/build-firefox.js` |
| `tools/` | Firefox build script, background bundler, icon builder (`tools/icons/`) |
| `test/` | Node tests against saved snapshots, plus jsdom integration tests |
| `docs/` | Privacy policy, published with GitHub Pages |

## Tests

```sh
npm test                      # adapters + scoring, no dependencies
npm install
npm run test:integration      # Safari build in jsdom, about 16 s
npm run test:firefox          # Firefox build in jsdom
```

## Building

Safari: open `xcode/GPC Check/GPC Check.xcodeproj`, Clean (Cmd+Shift+K), Run (Cmd+R). Do not re-run `safari-web-extension-converter`; it resets the bundle IDs. See `extension/README.md` for enabling the extension in Safari.

Firefox: `npm run build:firefox`, then load `firefox/manifest.json` from `about:debugging`.

Icons: `python3 tools/icons/build.py` (needs Pillow and numpy) regenerates every icon from `tools/icons/gpc-mark.svg`. Then sync the Xcode copy and rebuild Firefox.

## Privacy

GPC Check collects no data, and nothing is sent to the developer. Checks run in your browser. To do them, it makes a few requests of its own, without cookies: to the site you are viewing, to that site's consent manager, and to the IAB's public list of consent managers. The policy lists each one: https://gpc-check.github.io/gpc-check/ (source in [`docs/`](docs/index.html)).

## Contact

Bugs and questions: open an issue, or email gpc-check@proton.me.

## License

MIT, except the Global Privacy Control mark.

The GPC mark used in the icons (`tools/icons/gpc-mark.svg` and the images built from it) belongs to the Global Privacy Control project. It is not covered by the MIT license. GPC Check is an independent project, not affiliated with or endorsed by the Global Privacy Control project.
