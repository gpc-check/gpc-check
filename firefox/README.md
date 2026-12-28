# GPC Check for Firefox

The Firefox build of GPC Check (Manifest V3). It shows whether Global Privacy Control is being sent to the current site, whether the site's consent tooling recorded the opt-out, and what the site's consent manager (CMP) declares versus what the page loads. It is read-only: it never sends GPC itself. Firefox's own setting, or another extension, does the sending.

Version 1.2.2, same features and statuses as the Safari build. Generated from `extension/` by `node tools/build-firefox.js`; don't edit files here by hand, edit `extension/` or `tools/firefox/` and rebuild.

Requires Firefox 140 or later (desktop). MAIN-world content scripts need 128; `data_collection_permissions`, which addons.mozilla.org now requires, needs 140.

## Turn on GPC in Firefox

- Normal windows: GPC is off by default. Settings > Privacy & Security > "Tell websites not to sell or share my data". In the redesigned Settings (Firefox 152 and later) the checkbox is under **Additional protections**; before that it was under **Website Privacy Preferences**.
- Private windows: GPC is on by default.
- about:config: `privacy.globalprivacycontrol.enabled` (normal windows, default `false`) and `privacy.globalprivacycontrol.pbmode.enabled` (private windows, default `true`).

To run GPC Check in private windows, allow it there: about:addons > GPC Check > "Run in Private Windows".

## Load it (temporary, no signing)

1. Firefox: open `about:debugging#/runtime/this-firefox`.
2. Click **Load Temporary Add-on...** and pick `firefox/manifest.json` in the repo.
3. The add-on stays until Firefox quits. After editing and rebuilding, click **Reload** on its card.
4. Check access: about:addons > GPC Check > Permissions should show "Access your data for all websites" switched on. If it's off, the popup shows a **Grant access to all sites** button.
5. Pin the toolbar button: Extensions (puzzle) button > GPC Check > gear > Pin to Toolbar.

Or from a shell on the Mac (needs Node): `cd firefox && npx web-ext run` from the repo root opens a fresh Firefox profile with the add-on loaded.

## What differs from the Safari build

| Area | Safari | Firefox |
|---|---|---|
| Background | `service_worker` | `background.scripts` (non-persistent event page). Firefox does not support extension service workers. Same `background.js` file |
| Page-world scripts | `content.js` injects `cmp-schema.js`, the adapters and `page.js` as `<script src>` (listed in `web_accessible_resources`) | Declared in `manifest.json` as a second `content_scripts` entry with `"world": "MAIN"`; page CSP can't block them. No `web_accessible_resources`. The postMessage bridge is unchanged |
| Bridge start-up | `page.js` always loads after `content.js` | Firefox doesn't promise an order between the two entries, so `content.js` also reads `page.js`'s marker through `window.wrappedJSObject` |
| Page payloads | used as is | copied (JSON) into the content script before use, so nothing is held through a Firefox Xray wrapper |
| CMP blocked | repeat-fetch probe | same probe, plus an `error` listener on `<script>` tags: if the CMP's tag failed to load (ETP, content blocker, Pi-hole), the page side counts as failed. `probe.tag = "error"` in the raw JSON |
| Host access | Safari Settings > Extensions > Edit Websites | Granted at install (Firefox 127+) but revocable. The popup shows a **Grant access to all sites** button (`permissions.request`) when access is missing, and the diagnostics box has a "Host access" line |
| Help text | Safari settings paths | Firefox settings paths |
| Add-on id | bundle id `io.github.gpc-check.GPCCheck.Extension` | `gpc-check@gpc-check` (`browser_specific_settings.gecko`) |

Google Consent Mode and IAB TCF data (1.2.0) are read in the page world (`page.js`, `adapter-iab.js`), the same way on both builds.

Unchanged (standard APIs Firefox 140 supports; covered by the jsdom tests and checked in Firefox): `storage.local` (inventory cache, `tab:<id>` records), `tabs.sendMessage` (popup ping), `action.setBadgeText` / `setBadgeBackgroundColor`, blob downloads from the report page (`<a download>` with a blob URL), `PerformanceObserver` with `buffered: true` at `document_start`, content-script `fetch` (Firefox MV3 makes it in the page's context, like Safari).

## Enhanced Tracking Protection

- **Standard** (default): tracker blocking is off in normal windows, on in private windows. Firefox exempts known consent managers from blocking in Standard private windows.
- **Strict**: tracker, social, cryptominer, fingerprinting and email-tracker lists all block in normal and private windows, and consent managers are not exempt.
- When ETP blocks a CMP script, GPC Check reports **CMP blocked** (BLK), not "No CMP": the CMP's script tag is on the page, its global never appears, and the tag's load error or the repeat fetch fails.
- **Loaded counts drop under ETP Strict.** Blocked requests never complete, so they don't reach the `PerformanceObserver` and aren't counted as loaded hosts. A host that is declared but blocked shows Loaded 0. That reflects what the page actually loaded in this browser, not what the site would load elsewhere.
- Osano's inventory still loads when `cmp.osano.com` is blocked (the disclosure API is on another host), so the category table can appear in the CMP blocked state with State "Unknown".

## Statuses

| Badge | Status | Rule |
|---|---|---|
| OFF | GPC is off | `navigator.globalPrivacyControl` is not `true` in the page, and the extension's own content script doesn't read `true` either |
| HID | GPC hidden from page | The browser has GPC on (the content script reads `true`; if it can't read it, the page's property was replaced), but the page doesn't see `true`, typically because another extension replaced the property. Overrides every other status; the CMP's state is not judged |
| ✓ | Opt-out recorded | At least one opted-out signal and no not-opted-out signal |
| ✕ | Opt-out not recorded | At least one not-opted-out signal and no opted-out signal |
| ! | Mixed signals | Both kinds present; or a not-opted-out signal while iubenda (US rules applying) has sale, sharing and targeted ads all off |
| D | Declared only | No consent state, but `/.well-known/gpc.json` says `"gpc": true` |
| ? | No response detected | No consent state, no declaration |
| BLK | CMP blocked | CMP script tag on the page, its global never appears, and requesting the same URL fails; or the page refers to a CMP (e.g. DataGrail added by Google Tag Manager) whose script never loads while a script on the page failed. Overrides every status except HID |
| 0 | No CMP | GPC sent, no CMP found after 15 s, at least one known tracker host loaded. Replaces "No response detected" only |
| … | Couldn't read page | Page script didn't respond |

Badge colors: `#137333` recorded, `#C5221F` not recorded, `#C2410C` mixed, `#1A73E8` declared, `#B06000` no response, `#5E35B1` CMP blocked, `#A50E0E` No CMP, `#AD1457` GPC hidden, `#6E6E73` off/unknown.

GPC signals checked: US Privacy string (`__uspapi` or `usprivacy` cookie, 3rd char), GPP parsed sections or decoded string (`SaleOptOut`, `SharingOptOut`, `TargetedAdvertisingOptOut`: 1 = opted out, 2 = not), OneTrust `OptanonConsent` (`isGpcEnabled`, `groups`), `OTGPPConsent`, `OneTrustWPCCPAGoogleOptOut`, DataGrail's own record (`getConsentPreferences().action` is `"GPC"`), Ketch's own record (a purpose's consent `source` is `"plugins.gpc"`), Transcend's own record (`airgap.getPrivacySignals()` holds `GPC` and a purpose set to opt out on GPC is off), and `/.well-known/gpc.json`. Only `isGpcEnabled` and the DataGrail, Ketch and Transcend records count as the CMP's own opt-out record; OneTrust `groups` are shown, not scored. Termly, CookieYes and iubenda turn categories off on GPC (when the site enables it) but keep no record of why, so their state is shown, not scored. One exception: when US rules apply and iubenda's US opt-outs (`s`, `sh`, `adv` in `getPurposesState()`) are all off while a US Privacy or GPP signal says not opted out (iubenda's own US Privacy string stays `1YN-` with GPC on), the status is Mixed signals rather than Opt-out not recorded. On their own they never make an opt-out recorded. Osano, TrustArc, Cookiebot, Usercentrics, Didomi and other IAB catch-all CMPs keep no GPC record that GPC Check reads, so they show up only through the US Privacy or GPP strings they publish.

## CMP adapters

Each adapter is one file exposing `detect(win)`, `readState(win)` and `readInventory(win, fetchJson)`, all returning the schema in `cmp-schema.js`.

| CMP | Detect | State | Inventory | Declared count |
|---|---|---|---|---|
| OneTrust | `script[data-domain-script]`, then `OneTrust.GetDomainData()` | `OnetrustActiveGroups`, `Status: "always active"` | `Groups` (BRANCH groups become the parent), `Cookies`, `Hosts` | cookies (hosts shown beside it) |
| DataGrail | `DG_BANNER_API` | `getConsentPreferences().cookieOptions` | `getCategories()` + `config().trackingDetailsUrl` (`service-metadata.json`) | services |
| Osano | `Osano.cm`, script `cmp.osano.com/<customer>/<config>/osano.js` | `Osano.cm.getConsent()`, `jurisdiction`, `consentModel` | `disclosure.api.osano.com/customer/<customer>/config/<config>?language=en` | items (cookies + scripts + localStorage) |
| Ketch | `ketch()` with an empty `semaphore` queue (the boot.js stub queues until the SDK loads), script `global.ketchcdn.com/web/v3/config/<org>/<property>/boot.js` | `ketch("getConsent")` purposes and `source`, `ketch("getJurisdiction")` | `global.ketchcdn.com/web/v3/config/<org>/<property>/<environment>/<jurisdiction>/en/config.json`: purposes with their cookies | cookies |
| Transcend | `airgap.getConsent`, script `transcend-cdn.com/cm/<bundle>/airgap.js` | `airgap.getConsent()` (`Auto` shown as on), `getPurposeTypes()`, `getPrivacySignals()`, `getRegimes()` | the rules inside `airgap.js` (`purposeMap` host -> purposes, `cookies` name or regex -> purposes), fetched as text and parsed, never run | items (cookies + hosts) |
| Termly | `Termly.getConsentState`, script `app.termly.io/resource-blocker/<website>` (or `embed.min.js` with `data-website-uuid`) | `Termly.getConsentState()` (`do_not_sell` kept aside) | `app.termly.io/api/v1/snippets/websites/<website>/cookies?lang=en`; needs only the script path, so it loads even when the script is blocked | cookies |
| CookieYes | `getCkyConsent`, script `cdn-cookieyes.com/client_data/<site>/script.js` | `getCkyConsent()`, `activeLaw` as the model; `_gpcStatus` and the site's `respectGPC` setting shown | the running script's `_ckyStore._categories` (cookies) and `_providersToBlock` (hosts); no public file, so none when blocked | cookies (hosts shown beside it) |
| iubenda | `_iub.cs.api.getPurposesState`, scripts `cdn.iubenda.com/cs/…/iubenda_cs.js` and `cs.iubenda.com/cookie-solution/confs/js/<policy>.js` | `getPurposesState()`: purposes 1-5 plus US opt-outs `s`, `sh`, `adv`; `gdprApplies`/`ccpaApplies` as the jurisdiction | the published cookie policy, `www.iubenda.com/api/privacy-policy/<policy>/cookie-policy/no-markup`: purpose headings, services with their company, and the cookie names under "Trackers duration" | cookies |
| IAB catch-all | `__tcfapi` / `__gpp` | ping `cmpId`, named from the IAB CMP list (fetched and cached 7 days; short built-in fallback); TCF v2.2 TC data via `addEventListener` / `removeEventListener` (shown, not scored) | none | n/a |

The catch-all also recognises TrustArc, Cookiebot, Usercentrics and Didomi script tags by name so they can be reported as present or blocked. They have no inventory until their adapters are written.

Buckets: Strictly necessary, Performance, Functional, Targeting/Advertising, Social media, Other. The site's own label is always shown next to the bucket. A bucket the CMP doesn't have reads "not a category on this CMP".

## Declared vs loaded

- `content.js` runs at `document_start` and counts resource requests per host with a `PerformanceObserver` (one small record per host, never one per request; it includes up to four sample addresses without query strings, for rules that match on a path).
- The background matches loaded hosts to the inventory: Osano script-rule regexes first, then exact host, then parent domain / registrable domain. `matchedBy` in the report says which.
- Registrable domains use a compact built-in suffix list (`co.uk`, `com.au`, `cloudfront.net`, ...), not the full Public Suffix List.
- A declaration for one host on a shared domain (`www.google.com`) does not cover its siblings (`analytics.google.com`).
- Third-party hosts with no declaration are flagged `undeclared`; the ones on the built-in tracker list are listed first. First-party hosts and the CMP's own hosts are never flagged.
- DataGrail declares services by tag name, not host, so its Loaded column is `n/a` and nothing is flagged undeclared.

Inventories are cached per site (hostname) for 24 hours in `storage.local` under `inv:<host>`, shared by all tabs.

## Files

Same files as `extension/` (see that README); in this folder:

- copied unchanged: `cmp-schema.js`, `adapter-*.js`, `page.js`, `analyze.js`, `background.js`, `popup.html`, `report.html`, `report.js`, `icons/`
- patched by `tools/build-firefox.js`: `content.js`, `popup.js`
- Firefox-only: `manifest.json`, `README.md` (sources in `tools/firefox/`)

## Tests

From the repo root:

```sh
node tools/build-firefox.js                           # regenerate firefox/
node test/run.js                                      # adapters + scoring (shared files)
npm i jsdom && node test/integration-firefox.js       # firefox/ end to end in jsdom, about 16 s
npx web-ext lint --source-dir firefox                 # 0 errors expected
```

## Known limits

- Client-side only. A site can honor GPC on its servers without any trace here.
- Firefox blocks extensions on addons.mozilla.org and some Mozilla pages; GPC Check reads nothing there.
- Many sites apply GPC only to visitors geolocated to states that require it.
- "Declared" is the CMP's own list. A vendor can be declared under a different domain than the one it loads from.
- The tracker list and the suffix list are short and built in; they are not EasyList or the Public Suffix List.
- OneTrust category IDs vary by site; C0001 to C0005 use the default mapping, anything else is mapped by its label.
- Not in this version: a fired-while-off timeline, and inventories for TrustArc, Cookiebot, Usercentrics and Didomi.
- Google Consent Mode is read from the data layer's consent commands (or, failing that, Google's undocumented tag state). A CMP that changes consent another way, such as a Google Tag Manager template, isn't reflected.
- The page can see and spoof the postMessage channel. Acceptable for a diagnostic tool, not for evidence in a dispute.
