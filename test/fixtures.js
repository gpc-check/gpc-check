// Mock windows built from live captures of the CMP vendors' own websites, taken
// 2026-12-02 in a desktop browser (US, no GPC, no consent choice made). The
// data in test/snapshots/ is the real data, trimmed to the fields the
// extension reads:
//   onetrust-domaindata.json        onetrust.com, US ruleset from cdn.cookielaw.org
//   osano-disclosure.json           osano.com, Osano disclosure API (verbatim)
//   datagrail-banner.json           datagrail.io, DG_BANNER_API getters
//   datagrail-service-metadata.json datagrail.io, service-metadata.json
//   *-hosts.json                    resource hosts: request count + first 4 paths
//   detection-only-cmps.json        trustarc.com, cookiebot.com, usercentrics.com, didomi.io
//   ketch-*, termly-*, cookieyes-*, transcend-*, iubenda-*
//                                   captured 2026-12-06 in headless Firefox, GPC off and on;
//                                   see the section for these five below
const fs = require("fs");
const path = require("path");
const snap = (f) => JSON.parse(fs.readFileSync(path.join(__dirname, "snapshots", f), "utf8"));

// Minimal document: supports script[attr], script[attr*="x"], comma lists.
// others: non-script elements, e.g. { tag: "link", attrs: { rel, href } }.
function doc(scripts, others = []) {
  const els = [
    ...scripts.map((s) => ({ tag: "script", src: s.src || "", getAttribute: (n) => (s.attrs && s.attrs[n]) ?? (n === "src" ? s.src : null) })),
    ...others.map((o) => ({ tag: o.tag, getAttribute: (n) => (o.attrs && o.attrs[n]) ?? null })),
  ];
  const one = (sel) => {
    const m = /^(script|link|a)?(?:\[([\w-]+)(?:\*="([^"]*)")?\])?$/.exec(sel.trim());
    if (!m || (!m[1] && !m[2])) throw new Error(`unsupported selector ${sel}`);
    return els.filter((e) => {
      if (m[1] && e.tag !== m[1]) return false;
      if (!m[2]) return true;
      const v = e.getAttribute(m[2]);
      return v != null && v !== "" && (m[3] == null || String(v).includes(m[3]));
    });
  };
  const all = (sel) => sel.split(",").flatMap(one);
  return { querySelector: (s) => all(s)[0] || null, querySelectorAll: all };
}

// ---------------- datagrail.io / DataGrail ----------------
const DG = snap("datagrail-banner.json");
const DG_METADATA = snap("datagrail-service-metadata.json");
const DG_METADATA_URL = DG.config.trackingDetailsUrl;
const DG_HOSTS = snap("datagrail-hosts.json");
const DG_SCRIPT = "https://api.consentjs.datagrail.io/consent/3f3524a1-27bc-4b1f-9baa-76591e67c876/57ca7d0c-a82e-4c87-bd0e-293350f5542d/consent.js";
function datagrailWindow() {
  return {
    document: doc([{ src: DG_SCRIPT }]),
    DG_BANNER_API: {
      getCategories: () => JSON.parse(JSON.stringify(DG.categories)),
      getConsentPreferences: () => JSON.parse(JSON.stringify(DG.preferences)),
      getUSPrivacyString: () => DG.usPrivacyString,
      config: () => JSON.parse(JSON.stringify(DG.config)),
    },
  };
}

// datagrail.io on a network that blocks Google Tag Manager, which is what adds
// consent.js: no DataGrail tag, no DG_BANNER_API, only the dns-prefetch hint
// and the footer link that calls DG_BANNER_API (captured 2026-12-07).
const DG_GTM_BLOCKED = snap("datagrail-gtm-blocked.json");
function datagrailGtmBlockedWindow() {
  const c = DG_GTM_BLOCKED;
  return {
    document: doc(
      c.scripts.map((src) => ({ src })),
      [...c.links.map((l) => ({ tag: "link", attrs: { rel: l.rel, href: l.href } })), ...c.onclick.map((o) => ({ tag: o.tag, attrs: { id: o.id, onclick: o.onclick } }))]
    ),
  };
}

// ---------------- onetrust.com / OneTrust ----------------
// The SDK's GetDomainData() lists each group's first-party cookies and then the
// cookies of every declared host again in Group.Cookies (checked live); the
// CDN file has only the two source lists, so Cookies is rebuilt the same way.
const OT_DATA = snap("onetrust-domaindata.json");
const OT_HOSTS = snap("onetrust-hosts.json");
const OT_STUB = "https://cdn.cookielaw.org/scripttemplates/otSDKStub.js";
const OT_DOMAIN_SCRIPT = "fff8df06-1dd2-491b-88f6-01cae248cd17";
function onetrustDomainData() {
  const groups = JSON.parse(JSON.stringify(OT_DATA.Groups)).map((g) => ({ ...g, Cookies: [...g.FirstPartyCookies, ...g.Hosts.flatMap((h) => h.Cookies)] }));
  return { ConsentModel: { Name: OT_DATA.ConsentModel }, Groups: groups };
}
const onetrustDoc = () => doc([{ src: OT_STUB, attrs: { "data-domain-script": OT_DOMAIN_SCRIPT } }]);
function onetrustWindow({ active = ",1,2,3,4,", domainData = onetrustDomainData() } = {}) {
  return {
    document: onetrustDoc(),
    OneTrust: { GetDomainData: () => domainData, getGeolocationData: () => ({ country: "US", state: "DC", stateName: "District of Columbia" }) },
    OnetrustActiveGroups: active,
  };
}
const onetrustBlockedWindow = () => ({ document: onetrustDoc() });

// ---------------- osano.com / Osano ----------------
const OSANO_SCRIPT = "https://cmp.osano.com/2sUBzx7wRdAfu6J2kkS/8e547744-886f-4a9b-a90f-7e96a47aa604/osano.js";
const OSANO_DISCLOSURE_URL = "https://disclosure.api.osano.com/customer/2sUBzx7wRdAfu6J2kkS/config/8e547744-886f-4a9b-a90f-7e96a47aa604?language=en";
const OSANO_DISCLOSURE = snap("osano-disclosure.json");
const OSANO_HOSTS = snap("osano-hosts.json");
const osanoDoc = () => doc([{ src: OSANO_SCRIPT }]);
function osanoWindow() {
  return {
    document: osanoDoc(),
    Osano: {
      cm: {
        getConsent: () => ({ ANALYTICS: "ACCEPT", ESSENTIAL: "ACCEPT", MARKETING: "ACCEPT", OPT_OUT: "DENY", PERSONALIZATION: "ACCEPT", STORAGE: "ACCEPT" }),
        jurisdiction: "us-dc", consentModel: "implicit", cmpVersion: "2026.11.6",
      },
    },
  };
}
const osanoBlockedWindow = () => ({ document: osanoDoc() });

// ---------------- detection-only CMPs (IAB catch-all adapter) ----------------
// None of these four exposes __tcfapi or __gpp to a US visitor. A running SDK
// is represented by one member of its public API (not the whole SDK); an empty
// object is what a half-run loader leaves, which doesn't count as running.
const DETECTION_ONLY = snap("detection-only-cmps.json");
const SDK_MEMBER = {
  truste: () => ({ eu: {} }),
  Cookiebot: () => ({ consent: { necessary: true } }),
  UC_UI: () => ({ isInitialized: () => true }),
  Didomi: () => ({ getUserStatus: () => ({}) }),
};
function detectionOnlyWindow(id, { blocked = false, empty = false } = {}) {
  const c = DETECTION_ONLY[id];
  const w = { document: doc([{ src: c.script }]) };
  if (empty) w[c.global] = {};
  else if (!blocked) w[c.global] = SDK_MEMBER[c.global]();
  return w;
}

// ---------------- ketch.com, termly.io, cookieyes.com, transcend.io, iubenda.com ----------------
// Captured 2026-12-06 in headless Firefox 161 (fresh profile, US-DC, no
// consent choice), once with GPC on and once off, so the *-state.json files
// carry both answers each CMP's API gave. Inventories are trimmed copies of
// the CMP's own public file; for Transcend, the rules airgap.js embeds
// (the script itself is the vendor's code and is not kept).
const KETCH = snap("ketch-state.json");
const KETCH_CONFIG = snap("ketch-config.json");
const KETCH_HOSTS = snap("ketch-hosts.json");
const KETCH_HOSTS_GPC = snap("ketch-hosts-gpc.json"); // the same page, loaded with GPC on
const KETCH_SCRIPT = KETCH.script;
const KETCH_CONFIG_URL = "https://global.ketchcdn.com/web/v3/config/switchbitcorp/switchbit/production/default/en/config.json";
const ketchDoc = () => doc([{ src: KETCH_SCRIPT }]);
// The SDK answers ketch(command, callback). getEnvironment's answer was not
// captured; the adapter falls back to "production" without it.
function ketchWindow({ gpc = false, environment } = {}) {
  const s = gpc ? KETCH.gpcOn : KETCH.gpcOff;
  const answers = { getConsent: s.consent, getJurisdiction: s.jurisdiction };
  if (environment !== undefined) answers.getEnvironment = environment;
  return {
    document: ketchDoc(),
    semaphore: [],
    ketch: (cmd, cb) => {
      if (cmd in answers) cb(JSON.parse(JSON.stringify(answers[cmd])));
    },
  };
}
// boot.js ran but the SDK didn't: its stub only queues calls.
function ketchStubWindow() {
  const w = { document: ketchDoc(), semaphore: [["init", {}]] };
  w.ketch = (...args) => w.semaphore.push(args);
  return w;
}
const ketchBlockedWindow = () => ({ document: ketchDoc() });

const TERMLY = snap("termly-state.json");
const TERMLY_COOKIES = snap("termly-cookies.json");
const TERMLY_HOSTS = snap("termly-hosts.json");
const TERMLY_HOSTS_GPC = snap("termly-hosts-gpc.json"); // the same page, loaded with GPC on
const TERMLY_SCRIPT = TERMLY.script;
const TERMLY_COOKIES_URL = "https://app.termly.io/api/v1/snippets/websites/9598d17a-6c78-437c-83a3-52d50ae899fd/cookies?lang=en";
const termlyDoc = () => doc([{ src: TERMLY_SCRIPT }]);
function termlyWindow({ gpc = false } = {}) {
  const s = gpc ? TERMLY.gpcOn : TERMLY.gpcOff;
  return { document: termlyDoc(), Termly: { getConsentState: () => ({ ...s }) } };
}
const termlyBlockedWindow = () => ({ document: termlyDoc() });

const CY = snap("cookieyes-state.json");
const CY_STORE = snap("cookieyes-store.json");
const CY_HOSTS = snap("cookieyes-hosts.json");
const CY_HOSTS_GPC = snap("cookieyes-hosts-gpc.json"); // the same page, loaded with GPC on
const CY_SCRIPT = CY.script;
const cookieyesDoc = () => doc([{ src: CY_SCRIPT }]);
function cookieyesWindow({ gpc = false, respectGPC } = {}) {
  const s = gpc ? CY.gpcOn : CY.gpcOff;
  return {
    document: cookieyesDoc(),
    getCkyConsent: () => JSON.parse(JSON.stringify(s.consent)),
    cookieyes: {
      _ckyStore: {
        ...JSON.parse(JSON.stringify(CY_STORE)),
        _categories: JSON.parse(JSON.stringify(CY_STORE.categories)),
        _providersToBlock: JSON.parse(JSON.stringify(CY_STORE.providersToBlock)),
        _gpcStatus: s.gpcStatus,
        _bannerConfig: { respectGPC: respectGPC ?? s.respectGPC, activeLaw: s.activeLaw },
      },
    },
  };
}
const cookieyesBlockedWindow = () => ({ document: cookieyesDoc() });

const TR = snap("transcend-state.json");
const TR_RULES = snap("transcend-rules.json");
const TR_HOSTS = snap("transcend-hosts.json");
const TR_HOSTS_GPC = snap("transcend-hosts-gpc.json"); // the same page, loaded with GPC on
const TR_SCRIPT = TR.script;
const TR_AIRGAP_URL = TR.script;
// Stand-in for airgap.js: the real rule literals inside a minified-looking
// bundle, after a decoy "cookies:" like the ones the real bundle has.
const TR_AIRGAP_TEXT =
  `!function(){var rd="cookies",x={cookies:r};` +
  `var cfg={purposeMap:${JSON.stringify(TR_RULES.purposeMap)},regulatedPaths:${JSON.stringify(TR_RULES.regulatedPaths)},` +
  `cookies:${JSON.stringify(TR_RULES.cookies)}};}();`;
const transcendDoc = () => doc([{ src: TR_SCRIPT }]);
function transcendWindow({ gpc = false } = {}) {
  const s = gpc ? TR.gpcOn : TR.gpcOff;
  return {
    document: transcendDoc(),
    airgap: {
      getConsent: () => JSON.parse(JSON.stringify(s.consent)),
      getPurposeTypes: () => JSON.parse(JSON.stringify(TR.purposeTypes)),
      getPrivacySignals: () => new Set(s.privacySignals),
      getRegimes: () => new Set(s.regimes),
    },
  };
}
const transcendBlockedWindow = () => ({ document: transcendDoc() });

const IUB = snap("iubenda-state.json");
const IUB_POLICY = snap("iubenda-cookie-policy.json");
const IUB_HOSTS = snap("iubenda-hosts.json");
const IUB_HOSTS_GPC = snap("iubenda-hosts-gpc.json"); // the same page, loaded with GPC on
const IUB_SCRIPTS = IUB.scripts;
const IUB_CS_SCRIPT = IUB.scripts.find((s) => /iubenda_cs\.js$/.test(s));
const IUB_POLICY_URL = "https://www.iubenda.com/api/privacy-policy/252372/cookie-policy/no-markup";
const iubendaDoc = () => doc(IUB_SCRIPTS.map((src) => ({ src })));
function iubendaWindow({ gpc = false } = {}) {
  const s = gpc ? IUB.gpcOn : IUB.gpcOff;
  return {
    document: iubendaDoc(),
    _iub: {
      csConfiguration: { ...IUB.csConfiguration },
      cs: {
        api: {
          getPurposesState: () => ({ ...s.purposes }),
          gdprApplies: () => s.gdprApplies,
          ccpaApplies: () => s.ccpaApplies,
          isCcpaOptedOut: () => s.ccpaOptedOut,
          isPreferenceExpressed: () => s.preferenceExpressed,
        },
      },
    },
  };
}
const iubendaBlockedWindow = () => ({ document: iubendaDoc() });

// Turn { host: count } or { host: { n, paths } } into the content script's aggregate shape.
const agg = (hosts) =>
  Object.fromEntries(Object.entries(hosts).map(([h, v]) => {
    const n = typeof v === "number" ? v : v.n;
    const row = { n, types: { script: n }, paths: typeof v === "number" ? ["/"] : v.paths };
    if (typeof v === "object" && v.failed != null) row.failed = v.failed;
    return [h, row];
  }));
// { host: { n, paths } } -> { host: n }
const hostCounts = (hosts) => Object.fromEntries(Object.entries(hosts).map(([h, v]) => [h, typeof v === "number" ? v : v.n]));

// ---------------- GPC hidden from the page ----------------
// The two rules uBlock Origin's logger showed for a real site (here www.example.com):
//   www.example.com##+js(set-constant, navigator.globalPrivacyControl, false)
//   www.example.com##+js(set-constant, Navigator.prototype.globalPrivacyControl, false)
// set-constant installs a getter (and a no-op setter) on the owner object with
// Object.defineProperty. Applied to a jsdom window before the page's scripts run.
function uboHideGpc(w) {
  for (const owner of [w.Navigator.prototype, w.navigator]) {
    Object.defineProperty(owner, "globalPrivacyControl", { configurable: true, enumerable: true, get() { return false; }, set() {} });
  }
}
// The browser's own value as an isolated-world content script sees it (Safari's
// separate wrapper, Firefox's Xray): page redefinitions don't reach it. jsdom
// has one world, so the integration tests give content.js this object as its
// navigator.
const isolatedNavigator = (gpc) => ({ globalPrivacyControl: gpc });

// ---------------- Google Consent Mode ----------------
// consent-mode.json: the consent commands each CMP vendor's own site pushed to
// its dataLayer (as gtag Arguments objects), and Google's tag's own state
// (google_tag_data.ics.entries) for the Consent Mode keys. Captured 2026-12-08
// in headless Firefox 161, US, GPC on and off, Pi-hole off.
// consent-mode-blocked.json: the same sites with Pi-hole on (www.googletagmanager.com and www.google-analytics.com blocked).
const CM = snap("consent-mode.json").sites;
// consent-mode-blocked.json (Pi-hole on) is read on first use.
const cmPick = (site, { gpc = true, blocked = false } = {}) => (blocked ? snap("consent-mode-blocked.json").sites : CM)[site][gpc ? "gpcOn" : "gpcOff"];

// What page.js readConsentMode() returns for a captured site: the dataLayer
// commands, else the google_tag_data fallback. (Integration tests run page.js
// itself on cmSetup pages; this is for unit tests of analyze.js.)
function cmRaw(site, opts) {
  const c = cmPick(site, opts);
  const entries = c.dataLayer.map(([, command, p]) => ({ command, ...JSON.parse(JSON.stringify(p)) }));
  if (entries.length) return { source: "dataLayer", undocumented: false, dataLayer: "dataLayer", entries, truncated: false, tagState: !!c.ics };
  if (!c.ics) return null;
  const g = (v) => (v === true ? "granted" : v === false ? "denied" : undefined);
  const def = {}, upd = {};
  for (const [k, e] of Object.entries(c.ics)) {
    if (g(e.default)) def[k] = g(e.default);
    if (g(e.update)) upd[k] = g(e.update);
  }
  const out = [];
  if (Object.keys(def).length) out.push({ command: "default", ...def });
  if (Object.keys(upd).length) out.push({ command: "update", ...upd });
  return out.length ? { source: "google_tag_data", undocumented: true, dataLayer: null, entries: out, truncated: false, tagState: true } : null;
}

// Sets up a jsdom window the way the captured page left it: gtag() pushing
// Arguments objects to window.dataLayer, and google_tag_data.ics when the tag ran.
function cmSetup(site, opts) {
  const c = cmPick(site, opts);
  return (w) => {
    w.eval("window.dataLayer = window.dataLayer || []; function gtag(){ dataLayer.push(arguments); }");
    for (const args of c.dataLayer) w.gtag(...JSON.parse(JSON.stringify(args)));
    if (c.ics) w.google_tag_data = { ics: { entries: JSON.parse(JSON.stringify(c.ics)), active: true } };
  };
}

// ---------------- IAB TCF v2.2 ----------------
// tcf.json: the __tcfapi ping and first addEventListener answer on CMP vendors'
// own sites, captured from France (VPN). The TC string wasn't kept, only its
// length, so the rebuilt event carries a placeholder string of that length.
const TCF = snap("tcf.json");
// mode "normal": answers as captured. "stub": a stub that queues every call and
// never answers. "late": ping says loaded, but the event comes after lateMs.
// Returns { win, calls }: calls logs each command and each removed listenerId.
function tcfWindow(site, { gpc = true, mode = "normal", lateMs = 2000, scripts = [] } = {}) {
  const c = TCF.sites[site][gpc ? "gpcOn" : "gpcOff"];
  const calls = { commands: [], removed: [], queued: [] };
  const listeners = new Map();
  let next = 1;
  const event = () => {
    const { vendorConsentIds, vendorLIIds, tcStringLength, ...rest } = JSON.parse(JSON.stringify(c.event));
    const flags = (list) => Object.fromEntries((list || []).map((id) => [id, true]));
    return { ...rest, tcString: typeof tcStringLength === "number" ? "C".repeat(tcStringLength) : "", vendor: { consents: flags(vendorConsentIds), legitimateInterests: flags(vendorLIIds) } };
  };
  const win = {
    document: doc(scripts.map((src) => ({ src }))),
    __tcfapi(cmd, v, cb, param) {
      calls.commands.push(cmd);
      if (mode === "stub") return calls.queued.push(cmd);
      if (cmd === "ping") return cb(JSON.parse(JSON.stringify(c.ping)), true);
      if (cmd === "addEventListener") {
        const id = next++;
        listeners.set(id, cb);
        const fire = () => listeners.has(id) && cb({ ...event(), listenerId: id }, true);
        return mode === "late" ? setTimeout(fire, lateMs) : fire();
      }
      if (cmd === "removeEventListener") {
        calls.removed.push(param);
        return cb(listeners.delete(param));
      }
    },
  };
  return { win, calls, listeners };
}

module.exports = {
  TCF, tcfWindow,
  CM, cmRaw, cmSetup,
  doc, agg, hostCounts, uboHideGpc, isolatedNavigator,
  datagrailWindow, DG_METADATA, DG_METADATA_URL, DG_HOSTS, DG_SCRIPT, DG_GTM_BLOCKED, datagrailGtmBlockedWindow,
  onetrustWindow, onetrustBlockedWindow, onetrustDomainData, OT_HOSTS, OT_STUB, OT_DOMAIN_SCRIPT,
  osanoWindow, osanoBlockedWindow, OSANO_DISCLOSURE, OSANO_DISCLOSURE_URL, OSANO_HOSTS, OSANO_SCRIPT,
  DETECTION_ONLY, detectionOnlyWindow,
  KETCH, KETCH_CONFIG, KETCH_CONFIG_URL, KETCH_HOSTS, KETCH_HOSTS_GPC, KETCH_SCRIPT, ketchWindow, ketchStubWindow, ketchBlockedWindow,
  TERMLY, TERMLY_COOKIES, TERMLY_COOKIES_URL, TERMLY_HOSTS, TERMLY_HOSTS_GPC, TERMLY_SCRIPT, termlyWindow, termlyBlockedWindow,
  CY, CY_STORE, CY_HOSTS, CY_HOSTS_GPC, CY_SCRIPT, cookieyesWindow, cookieyesBlockedWindow,
  TR, TR_RULES, TR_HOSTS, TR_HOSTS_GPC, TR_SCRIPT, TR_AIRGAP_URL, TR_AIRGAP_TEXT, transcendWindow, transcendBlockedWindow,
  IUB, IUB_POLICY, IUB_POLICY_URL, IUB_HOSTS, IUB_HOSTS_GPC, IUB_SCRIPTS, IUB_CS_SCRIPT, iubendaWindow, iubendaBlockedWindow,
};
