# GPC Check

A Safari Web Extension (Manifest V3) that shows whether Global Privacy Control is being sent to the current site, whether the site's consent tooling recorded the opt-out, and what the site's consent manager (CMP) declares versus what the page loads. It is read-only: it never sends GPC itself. Safari's own setting, or another extension, does the sending.

Version 1.2.3.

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

Google Consent Mode (shown, not scored): the consent state the page gave Google's tags, for `ad_storage`, `analytics_storage`, `ad_user_data`, `ad_personalization`, `functionality_storage`, `personalization_storage` and `security_storage`. Read from the `consent` `default` / `update` commands in `window.dataLayer` (or the layer named by `?l=` on the gtag.js / gtm.js URL); `gtag()` pushes an Arguments object, a hand-written push an array, and both are read. Only those commands and keys are kept (plus `region` and `wait_for_update`); nothing else in the data layer is read or stored. Region-scoped defaults are listed as written, not resolved, because Google picks the region from the visitor's IP; a key whose regional default differs from the global one and has no update shows as `region-dependent` and isn't counted toward the finding. Page values are read defensively: each property once, only checked strings and numbers kept, at most 5,000 entries scanned. Commands are folded as Google applies them (per key, the last global default and the last update win; the first 20 region-scoped defaults are kept as written), so no effective value is dropped. The report says when the read was incomplete, including a data layer too long to scan with no consent commands in the part scanned. The popup line names its source ("from the dataLayer" or "from Google's tag (undocumented)"). Only when the data layer has no consent commands does it fall back to `google_tag_data.ics.entries` (Google's tag's own state, undocumented, labelled so in the report). On their own sites, Cookiebot, CookieYes and Usercentrics set the default outside the data layer (Google's tag shows a default, most likely from a Google Tag Manager template) and leave only the update there; DataGrail and Ketch leave nothing there. The reverse also happens: termly.io with GPC off pushes a denied default to the data layer, then updates to granted outside it, so the data-layer reading shows denied while Google's tag has granted. The report says that changes made outside the data layer aren't reflected. With GPC sent and the CMP running, `ad_storage`, `ad_user_data` or `ad_personalization` still `granted` is a warning finding (`consent_mode_granted`); it never changes the status. If a Google tag script (`googletagmanager.com`, `google-analytics.com`) failed to load and Google's tag left no consent state of its own (`google_tag_data.ics` absent: only its presence is checked when the data layer has commands), it is an info note instead (`consent_mode_granted_tag_blocked`).

IAB TCF v2.2 (shown, not scored: TCF is the EU framework and has no US opt-out field). When the IAB catch-all sees `__tcfapi` and a `ping` says the CMP is loaded, it calls `addEventListener`, takes the first answer (the current state), and calls `removeEventListener` with its `listenerId` (`getTCData` is deprecated in 2.2). Shown: `gdprApplies`, CMP and event status, whether a TC string exists (and its length; the string itself is never kept or decoded), purpose consents and legitimate interests (1-11), special feature opt-ins (1-2), and how many vendors have consent or legitimate interest. A stub that queues calls and never answers gets no listener: its ping times out (1.5 s) and the report says the API never reported it was loaded. An answer after the timeout removes its own listener. Of 16 CMP vendors' own sites captured from France, only sourcepoint.com and sirdata.com run TCF; with no choice made both show no purpose consents yet (Sirdata declares legitimate interest for purposes 2 and 7-11), the same with GPC on or off.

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

- `manifest.json`: MV3 manifest
- `cmp-schema.js`: normalized schema, buckets, adapter registry (page world, background, report, Node)
- `adapter-onetrust.js`, `adapter-datagrail.js`, `adapter-osano.js`, `adapter-ketch.js`, `adapter-transcend.js`, `adapter-termly.js`, `adapter-cookieyes.js`, `adapter-iubenda.js`, `adapter-iab.js`: one CMP each (page world)
- `page.js`: runs in the page's JS world; reads GPC, `__uspapi`, `__gpp`, the Google Consent Mode commands in the data layer, and runs the adapters (the IAB one also reads TCF TC data)
- `content.js`: injects the page scripts, counts loaded hosts, reads first-party cookies (names and whether each was set or changed during the load; values are kept only for the consent cookies), probes a CMP script that never started, sends 7 snapshots over 15 seconds
- `analyze.js`: registrable domains, declared-vs-loaded matching, CMP status, bucket table, findings, CSV (background, report, Node)
- `background.js`: GPC scoring, `gpc.json`, inventory cache, record assembly, badge. It carries bundled copies of `cmp-schema.js` and `analyze.js` between the `BUNDLE` markers so the worker is one self-contained file; after editing either of those, run `node tools/bundle-background.js`
- `popup.html`, `popup.js`: popup (status, CMP badge, bucket table, findings, GPC signals)
- `report.html`, `report.js`: full report in a new tab (Categories, Loaded hosts, Cookies, Raw JSON; CSV and JSON export)

## Tests

From the repo root:

```sh
node test/run.js                              # adapters + scoring against saved snapshots, no dependencies
npm i jsdom && node test/integration.js       # real content/page/background/popup/report in jsdom, about 16 s
```

## Build for Safari (macOS)

The Xcode project already exists at `xcode/GPC Check/` in this repo. Do not re-run `safari-web-extension-converter`: it resets the bundle IDs (`io.github.gpc-check.GPCCheck`, `io.github.gpc-check.GPCCheck.Extension`).

1. Copy changed files into `GPC Check Extension/Resources/`. New files must also be added in Xcode: drag them into the "GPC Check Extension > Resources" group with "Add to target: GPC Check Extension" checked.
2. Clean (Cmd+Shift+K), then Run (Cmd+R). The host app opens; quit it.
3. Safari > Settings > Developer: check "Allow unsigned extensions" (resets each time Safari quits, unless signed with a Developer ID).
4. Safari > Settings > Extensions: enable GPC Check, then Edit Websites > Allow on every website.
5. Safari > Settings > Advanced > Privacy: check "Use Global Privacy Control".

## Known limits

- Client-side only. A site can honor GPC on its servers without any trace here.
- Many sites apply GPC only to visitors geolocated to states that require it.
- "Declared" is the CMP's own list. A vendor can be declared under a different domain than the one it loads from.
- The tracker list and the suffix list are short and built in; they are not EasyList or the Public Suffix List.
- OneTrust category IDs vary by site; C0001 to C0005 use the default mapping, anything else is mapped by its label.
- Not in this version: a fired-while-off timeline, and inventories for TrustArc, Cookiebot, Usercentrics and Didomi.
- Google Consent Mode is read from the data layer's consent commands (or, failing that, Google's undocumented tag state). A CMP that changes consent another way, such as a Google Tag Manager template, isn't reflected.
- The page can see and spoof the postMessage channel. Acceptable for a diagnostic tool, not for evidence in a dispute.
