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
const fs = require("fs");
const path = require("path");
const snap = (f) => JSON.parse(fs.readFileSync(path.join(__dirname, "snapshots", f), "utf8"));

// Minimal document: supports script[attr], script[attr*="x"], comma lists.
function doc(scripts) {
  const els = scripts.map((s) => ({ src: s.src || "", getAttribute: (n) => (s.attrs && s.attrs[n]) ?? (n === "src" ? s.src : null) }));
  const one = (sel) => {
    const m = /^script(?:\[([\w-]+)(?:\*="([^"]*)")?\])?$/.exec(sel.trim());
    if (!m) throw new Error(`unsupported selector ${sel}`);
    return els.filter((e) => {
      if (!m[1]) return true;
      const v = e.getAttribute(m[1]);
      return v != null && v !== "" && (m[2] == null || String(v).includes(m[2]));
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

// Turn { host: count } or { host: { n, paths } } into the content script's aggregate shape.
const agg = (hosts) =>
  Object.fromEntries(Object.entries(hosts).map(([h, v]) => {
    const n = typeof v === "number" ? v : v.n;
    return [h, { n, types: { script: n }, paths: typeof v === "number" ? ["/"] : v.paths }];
  }));
// { host: { n, paths } } -> { host: n }
const hostCounts = (hosts) => Object.fromEntries(Object.entries(hosts).map(([h, v]) => [h, typeof v === "number" ? v : v.n]));

module.exports = {
  doc, agg, hostCounts,
  datagrailWindow, DG_METADATA, DG_METADATA_URL, DG_HOSTS, DG_SCRIPT,
  onetrustWindow, onetrustBlockedWindow, onetrustDomainData, OT_HOSTS, OT_STUB, OT_DOMAIN_SCRIPT,
  osanoWindow, osanoBlockedWindow, OSANO_DISCLOSURE, OSANO_DISCLOSURE_URL, OSANO_HOSTS, OSANO_SCRIPT,
  DETECTION_ONLY, detectionOnlyWindow,
};
