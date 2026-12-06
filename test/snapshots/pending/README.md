# Pending CMP captures

Raw captures for the next five adapters (iubenda, CookieYes, Termly, Ketch, Transcend). No adapter reads them yet, and no test loads them. When an adapter is written, trim its files to the fields the adapter reads and move them up into `test/snapshots/`, like the existing ones.

Captured 2026-12-06 from each CMP vendor's own website, US (DC), no consent choice made.

## Files per CMP

- `<cmp>-gpc-on.json` / `<cmp>-gpc-off.json`: page state 12 s after load, in headless Firefox 161 with a fresh profile and `privacy.globalprivacycontrol.enabled` set to true or false, so both `navigator.globalPrivacyControl` and the `Sec-GPC` header were real. Each holds first-party cookies, CMP-related localStorage, script URLs, resource hosts (request count + first 4 paths, the `*-hosts.json` format), `__uspapi` and `__gpp` ping results, and the CMP's own API answers.
- The rest is the CMP's own config or inventory source, fetched without cookies. The `.js` files are the vendors' own scripts: they are ignored by git (see `.gitignore`) and exist only in the local checkout where they were captured. Recapture them from the URLs below if they are missing.

| CMP | Inventory source | Other |
|---|---|---|
| iubenda | `cookie-policy.json` (`iubenda.com/api/privacy-policy/252372/cookie-policy/no-markup`, HTML inside JSON) | `conf.js` (site config) |
| CookieYes | `script.js` (categories and cookies are embedded); `audit-table-*.json` (cookie descriptions, no categories) | `config-*.json` (has `respectGPC`), `banner.js` |
| Termly | `cookies.json` (`app.termly.io/api/v1/snippets/websites/<id>/cookies?lang=en`) | `resource-blocker.js` (embeds the consent config, incl. `enable_gpc`) |
| Ketch | `config.json` (`global.ketchcdn.com/web/v3/config/<org>/<property>/production/<jurisdiction>/en/config.json`) | `boot.js` |
| Transcend | `airgap.js` (embeds `purposeMap`, `regulatedPaths`, `cookies`) | |

## What GPC changed (on vs off)

| CMP | Own record of GPC | State change |
|---|---|---|
| Ketch | `getConsent` → `isGpcEnabled: true`, every purpose `source: "plugins.gpc"` | analytics, ads, personalization → false |
| Transcend | `getPrivacySignals()` → `["GPC"]` | `SaleOfInfo` → false; others stay `Auto` |
| Termly | none (`do_not_sell` stays false) | all non-essential categories → false |
| iubenda | none | `s`, `sh`, `adv` → false (also in cookie `_iub_cs-s1-uspr`); US Privacy string stays `1YN-`; GPP stayed a stub (`signalStatus: "not ready"`) |
| CookieYes | `_gpcStatus: true` only | none: `respectGPC` is false on cookieyes.com, so GPC is detected and ignored |
