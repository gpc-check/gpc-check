// End-to-end run of the real extension files in jsdom: content.js injects the
// adapters and page.js, talks to the real background.js through a fake
// browser.* API, then popup.js and report.js render the stored record.
// Takes ~16 s (the content script's real 15 s detection window).
//
//   npm i jsdom && node test/integration.js
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const { JSDOM, requestInterceptor, VirtualConsole } = require("jsdom");
const F = require("./fixtures.js");

const EXT = path.join(__dirname, "..", "extension");
const read = (f) => fs.readFileSync(path.join(EXT, f), "utf8");
const extUrl = (f) => `https://gpc-check.extension/${f}`;

// ---------------- fake extension runtime + real background ----------------
const storage = {};
const badges = {};
let listener = null;
const clone = (v) => (v === undefined ? v : JSON.parse(JSON.stringify(v)));
const storageListeners = [];
const fakeApi = {
  runtime: {
    getURL: extUrl,
    onMessage: { addListener: (fn) => (listener = fn) },
    sendMessage: (msg) => { throw new Error("set per tab"); },
  },
  storage: {
    local: {
      get: async (k) => (k == null ? clone(storage) : k in storage ? { [k]: clone(storage[k]) } : {}),
      set: async (o) => {
        for (const [k, v] of Object.entries(o)) {
          storage[k] = clone(v);
          storageListeners.forEach((fn) => fn({ [k]: { newValue: clone(v) } }, "local"));
        }
      },
      remove: async (k) => [].concat(k).forEach((x) => delete storage[x]),
    },
    onChanged: { addListener: (fn) => storageListeners.push(fn) },
  },
  action: {
    setBadgeText: async ({ tabId, text }) => ((badges[tabId] = badges[tabId] || {}).text = text),
    setBadgeBackgroundColor: async ({ tabId, color }) => ((badges[tabId] = badges[tabId] || {}).color = color),
  },
  // store() checks the tab still shows the snapshot's URL before writing.
  tabs: {
    onUpdated: { addListener() {} },
    onRemoved: { addListener() {} },
    get: async (id) => {
      if (!tabs[id]) throw new Error(`No tab with id: ${id}`);
      return { id, url: tabs[id].url };
    },
  },
};
const bgFetchLog = [];
const tabListeners = {};
const BG_JSON = { [F.DG_METADATA_URL]: F.DG_METADATA, [F.OSANO_DISCLOSURE_URL]: F.OSANO_DISCLOSURE };
// Only the CMP vendors' script and geolocation hosts, not their own websites.
const BLOCKED = /cookielaw\.org|geolocation\.onetrust\.com|cmp\.osano\.com/;
globalThis.browser = fakeApi;
globalThis.fetch = async (url) => {
  bgFetchLog.push(url);
  if (url in BG_JSON) return { ok: true, status: 200, json: async () => clone(BG_JSON[url]) };
  if (/gpc\.json$/.test(url)) return { ok: false, status: 404, text: async () => "" };
  if (BLOCKED.test(url)) throw new TypeError("Load failed");
  if (/cmplist/.test(url)) throw new TypeError("offline");
  return { ok: true, status: 200, json: async () => ({}), text: async () => "" };
};
require(path.join(EXT, "background.js"));
const A = require(path.join(EXT, "analyze.js"));

// ---------------- a page with the content script ----------------
// Extension files are served from disk; site scripts come back empty (the
// scenario sets the CMP globals itself).
const js = (body) => new Response(body, { headers: { "Content-Type": "application/javascript" } });
// fail: site script URLs whose load fails (the tag's error event fires).
const resources = (fail) => ({
  interceptors: [
    requestInterceptor((request) => {
      if (request.url.startsWith("https://gpc-check.extension/")) return js(read(request.url.split("/").pop()));
      if (fail && (typeof fail === "function" ? fail(request.url) : fail.test(request.url))) return new Response("", { status: 404 });
      return js("");
    }),
  ],
});

// head/body: extra markup; entries: exact resource-timing URLs on top of hosts.
function openTab(tabId, { url, scripts, hosts, blocked, fail, head = "", body = "", entries: exact = [], setup, isolatedGpc }) {
  const html = `<!doctype html><html><head>${head}${scripts.map((s) => `<script src="${s.src}"${s.attr || ""}></script>`).join("")}</head><body>${body}</body></html>`;
  const dom = new JSDOM(html, { url, runScripts: "dangerously", resources: resources(fail), pretendToBeVisual: true, virtualConsole: new VirtualConsole() });
  const w = dom.window;
  // jsdom delivers window.postMessage with event.source === null; browsers set it to the window.
  w.postMessage = (data) => setTimeout(() => w.dispatchEvent(new w.MessageEvent("message", { data: clone(data), source: w })), 0);
  w.browser = {
    runtime: {
      getURL: extUrl,
      sendMessage: (msg) => new Promise((res) => listener(clone(msg), { tab: { id: tabId } }, (v) => res(clone(v)))),
      onMessage: { addListener: (fn) => (tabListeners[tabId] = fn) },
    },
  };
  w.fetch = async (u) => {
    if (/gpc\.json$/.test(u)) return { ok: false, status: 404 };
    if (blocked && BLOCKED.test(u)) throw new w.TypeError("Load failed");
    return { ok: true, status: 0, type: "opaque" };
  };
  const entries = Object.entries(F.hostCounts(hosts)).flatMap(([h, n]) =>
    Array.from({ length: n }, (_, i) => ({ name: `https://${h}/asset-${i % 3}.js?x=${i}`, initiatorType: i % 2 ? "script" : "img" }))
  ).concat(exact.map((name) => ({ name, initiatorType: "script" })));
  w.PerformanceObserver = class {
    constructor(cb) { this.cb = cb; }
    observe() { this.cb({ getEntries: () => entries }); }
  };
  setup(w);
  w.eval(isolated(read("content.js"), w, isolatedGpc));
  return dom;
}

// jsdom has one JS world. A tab with isolatedGpc runs content.js with its own
// navigator, as the browser's isolated world would, so a page-world override
// doesn't reach it.
function isolated(src, w, gpc) {
  if (gpc === undefined) return src;
  w.__gpcCheckIsolatedNavigator = F.isolatedNavigator(gpc);
  return `((navigator) => {\n${src}\n})(window.__gpcCheckIsolatedNavigator);`;
}

const osanoScripts = [{ src: F.OSANO_SCRIPT }];
const onetrustScripts = [{ src: F.OT_STUB, attr: ` data-domain-script="${F.OT_DOMAIN_SCRIPT}"` }];
const dgScripts = [{ src: F.DG_SCRIPT }];
const OT = "https://www.onetrust.com/";
const OS = "https://www.osano.com/";
const DG = "https://www.datagrail.io/";
const later = (ms, fn) => setTimeout(fn, ms);

const tabs = {
  1: { url: DG, scripts: dgScripts, hosts: F.DG_HOSTS,
       setup: (w) => later(500, () => (w.DG_BANNER_API = F.datagrailWindow().DG_BANNER_API)) },
  2: { url: OT, scripts: onetrustScripts, hosts: F.OT_HOSTS,
       setup: (w) => later(6000, () => Object.assign(w, { OneTrust: F.onetrustWindow().OneTrust, OnetrustActiveGroups: ",1,2,3,4," })) }, // loads late
  3: { url: OS, scripts: osanoScripts, hosts: F.OSANO_HOSTS,
       setup: (w) => later(2500, () => (w.Osano = F.osanoWindow().Osano)) },
  4: { url: OT, scripts: onetrustScripts, hosts: F.OT_HOSTS, blocked: true, setup() {} },
  5: { url: OS, scripts: osanoScripts, hosts: F.OSANO_HOSTS, blocked: true, setup() {} },
  6: { url: "https://www.example.com/", scripts: [{ src: "https://www.googletagmanager.com/gtm.js" }], hosts: { "www.example.com": 9, "www.googletagmanager.com": 2, "connect.facebook.net": 1 },
       setup: (w) => Object.defineProperty(w.navigator, "globalPrivacyControl", { value: true }) },
  // GPC on and Targeting (group 4) off. One targeting cookie is left from an earlier visit, one is set during the load.
  7: { url: OT, scripts: onetrustScripts, hosts: F.OT_HOSTS,
       setup: (w) => {
         Object.defineProperty(w.navigator, "globalPrivacyControl", { value: true });
         w.document.cookie = "_rdt_uuid=old";
         later(1000, () => {
           Object.assign(w, { OneTrust: F.onetrustWindow().OneTrust, OnetrustActiveGroups: ",1,2,3," });
           w.document.cookie = "_gcl_aw=new";
         });
       } },
};

// datagrail.io on a network that blocks Google Tag Manager (and Matomo): GTM is
// what adds DataGrail's consent.js, so there is never a DataGrail tag.
const DGB = F.DG_GTM_BLOCKED;
const dgbTab = () => {
  const { "www.googletagmanager.com": gtm, ...rest } = DGB.hosts;
  return {
    url: DGB.url,
    scripts: DGB.scripts.map((src) => ({ src })),
    hosts: rest,
    entries: DGB.scripts.filter((u) => /googletagmanager/.test(u)), // a failed request still gets an entry
    fail: /googletagmanager\.com|matomo\.cloud/,
    head: DGB.links.map((l) => `<link rel="${l.rel}" href="${l.href}">`).join(""),
    body: DGB.onclick.map((o) => `<${o.tag} id="${o.id}" href="#" onclick="${o.onclick}">My Privacy Choices</${o.tag}>`).join(""),
    setup: (w) => Object.defineProperty(w.navigator, "globalPrivacyControl", { value: true }),
  };
};
tabs[12] = dgbTab();
// The same tracker script requested twice: the first load fails, the retry loads.
// One failure doesn't make the host "never loaded".
{
  const PIXEL = "https://connect.facebook.net/en_US/fbevents.js";
  let first = true;
  tabs[13] = {
    url: "https://www.example.com/",
    scripts: [{ src: PIXEL }, { src: PIXEL }],
    hosts: { "www.example.com": 3 },
    entries: [PIXEL, PIXEL],
    fail: (u) => u === PIXEL && first && !(first = false),
    setup: (w) => Object.defineProperty(w.navigator, "globalPrivacyControl", { value: true }),
  };
}

// A site in Firefox with a uBlock Origin set-constant rule: GPC on in the browser, hidden
// from the page by set-constant. OneTrust loads and reports it saw no GPC.
tabs[9] = { url: OT, scripts: onetrustScripts, hosts: F.OT_HOSTS, isolatedGpc: true,
  setup: (w) => {
    F.uboHideGpc(w);
    later(1000, () => Object.assign(w, { OneTrust: F.onetrustWindow().OneTrust, OnetrustActiveGroups: ",1,2,3,4," }));
  } };
// Normal on and off with the isolated read in place: both worlds agree.
tabs[10] = { url: "https://www.example.com/", scripts: [], hosts: { "www.example.com": 3 }, isolatedGpc: true,
  setup: (w) => Object.defineProperty(w.Navigator.prototype, "globalPrivacyControl", { configurable: true, get: () => true }) };
tabs[11] = { url: "https://www.example.com/", scripts: [], hosts: { "www.example.com": 3 }, isolatedGpc: false,
  setup: (w) => Object.defineProperty(w.Navigator.prototype, "globalPrivacyControl", { configurable: true, get: () => false }) };

// ---------------- Google Consent Mode ----------------
// Pages set up from the vendor sites' own captures (test/snapshots/consent-mode.json):
// gtag() pushing Arguments objects, and google_tag_data where Google's tag ran.
const gpcOn = (w) => Object.defineProperty(w.navigator, "globalPrivacyControl", { value: true });
// transcend.io, GPC on: Transcend records the opt-out, Consent Mode ad keys stay granted.
tabs[14] = { url: "https://transcend.io/", scripts: [{ src: F.TR_SCRIPT }], hosts: F.TR_HOSTS_GPC,
  setup: (w) => {
    gpcOn(w);
    F.cmSetup("transcend", { gpc: true })(w);
    later(500, () => (w.airgap = F.transcendWindow({ gpc: true }).airgap));
  } };
// osano.com, GPC on: default then update, ads denied.
tabs[15] = { url: OS, scripts: osanoScripts, hosts: F.OSANO_HOSTS,
  setup: (w) => {
    gpcOn(w);
    F.cmSetup("osano", { gpc: true })(w);
    later(500, () => (w.Osano = F.osanoWindow().Osano));
  } };
// datagrail.io, GPC on: nothing in the dataLayer, only Google's tag's own state.
tabs[16] = { url: DG, scripts: dgScripts, hosts: F.DG_HOSTS,
  setup: (w) => {
    gpcOn(w);
    F.cmSetup("datagrail", { gpc: true })(w);
    later(500, () => (w.DG_BANNER_API = F.datagrailWindow().DG_BANNER_API));
  } };
// Synthetic: gtag.js with ?l= renames the data layer; a hand-written array push;
// the site's own data (an email address) in the same data layer must not be read.
tabs[17] = { url: "https://www.example.com/", scripts: [{ src: "https://www.googletagmanager.com/gtag/js?id=G-TEST000&l=siteLayer" }], hosts: { "www.example.com": 3 },
  setup: (w) => {
    w.siteLayer = [
      { event: "login", user_email: "visitor@example.com" },
      ["consent", "default", { ad_storage: "denied", ad_user_data: "denied", ad_personalization: "denied", analytics_storage: "granted", region: ["US-CA"], wait_for_update: 500, user_email: "visitor@example.com" }],
    ];
  } };

// transcend.io, GPC on, Pi-hole on: the inline default is in the dataLayer but
// Google's tag script fails to load (failed URL from the open-network capture).
tabs[18] = { url: "https://transcend.io/", scripts: [{ src: F.TR_SCRIPT }, { src: "https://www.googletagmanager.com/gtag/js?id=AW-803277969" }], hosts: F.TR_HOSTS_GPC,
  entries: ["https://www.googletagmanager.com/gtag/js?id=AW-803277969"], fail: /googletagmanager\.com/,
  setup: (w) => {
    gpcOn(w);
    F.cmSetup("transcend", { gpc: true, blocked: true })(w);
    later(500, () => (w.airgap = F.transcendWindow({ gpc: true }).airgap));
  } };

// Synthetic, hostile page values (from the Codex review): getters that answer
// differently on a second read, an overridden array method on a region list, a
// params object whose getter hands back the site's own data, then 60 granted
// updates and a final denied one.
tabs[19] = { url: "https://www.example.com/", scripts: [], hosts: { "www.example.com": 3 },
  setup: (w) => {
    w.eval(`
      const secret = { user_email: "visitor@example.com" };
      let n = 0;
      const flip = { 0: "consent", length: 3 };
      Object.defineProperty(flip, 1, { get: () => (n++ % 2 ? secret : "default") });
      Object.defineProperty(flip, 2, { get: () => ({ ad_storage: "denied" }) });
      const region = ["US-CA"];
      region.filter = () => [secret];
      region.slice = () => [secret];
      region.map = () => [secret];
      const params = { analytics_storage: "denied", region };
      Object.defineProperty(params, "ad_user_data", { get: () => (n++ % 2 ? "denied" : secret) });
      window.dataLayer = [flip, ["consent", "default", params]];
      for (let i = 0; i < 60; i++) dataLayer.push(["consent", "update", { ad_personalization: "granted" }]);
      dataLayer.push(["consent", "update", { ad_personalization: "denied" }]);
    `);
  } };
// Synthetic: a sparse dataLayer whose length is 2^32 - 1 must not hang the page.
tabs[20] = { url: "https://www.example.com/", scripts: [], hosts: { "www.example.com": 3 },
  setup: (w) => {
    w.eval(`window.dataLayer = [["consent", "default", { ad_storage: "denied" }]]; dataLayer.length = 4294967295;`);
  } };

// Synthetic (Codex second pass): an ad_storage denial, then 40 analytics-only
// updates; the denial must still be the value now, with no warning.
tabs[21] = { url: "https://www.example.com/", scripts: [], hosts: { "www.example.com": 3 },
  setup: (w) => {
    gpcOn(w);
    w.eval(`
      window.dataLayer = [["consent", "default", { ad_storage: "granted", analytics_storage: "denied" }], ["consent", "update", { ad_storage: "denied" }]];
      for (let i = 0; i < 40; i++) dataLayer.push(["consent", "update", { analytics_storage: i % 2 ? "granted" : "denied" }]);
    `);
  } };
// Synthetic: 5,000 ordinary events before the first consent command, nothing for Google's tag.
tabs[22] = { url: "https://www.example.com/", scripts: [], hosts: { "www.example.com": 3 },
  setup: (w) => {
    w.eval(`
      window.dataLayer = [];
      for (let i = 0; i < 5000; i++) dataLayer.push({ event: "scroll" });
      dataLayer.push(["consent", "default", { ad_storage: "denied" }]);
    `);
  } };

// ---------------- IAB TCF ----------------
// sirdata.com from France: its captured __tcfapi answers (fixture window).
const tcfSirdata = F.tcfWindow("sirdata");
tabs[23] = { url: "https://www.sirdata.com/", scripts: [], hosts: { "www.sirdata.com": 3 },
  setup: (w) => {
    gpcOn(w);
    w.__tcfapi = tcfSirdata.win.__tcfapi;
  } };
// A TCF stub that queues calls and never answers.
const tcfStub = F.tcfWindow("sourcepoint", { mode: "stub" });
tabs[24] = { url: "https://www.example.com/", scripts: [], hosts: { "www.example.com": 3 },
  setup: (w) => {
    w.__tcfapi = tcfStub.win.__tcfapi;
  } };

const counts = (rec) => rec.buckets.filter((b) => b.present).map((b) => b.categories.reduce((a, c) => a + c.declared.count, 0)).join("/");
let failed = 0;
const check = (name, fn) => {
  try {
    fn();
    console.log(`ok   ${name}`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${name}\n     ${e.message}`);
  }
};

async function renderPage(file, script, tabId, search = "", tabUrl) {
  const dom = new JSDOM(read(file).replace(/<script src="[^"]+"><\/script>/g, ""), { url: extUrl(file) + search, runScripts: "outside-only", pretendToBeVisual: true });
  const w = dom.window;
  w.browser = {
    ...fakeApi,
    runtime: { ...fakeApi.runtime, sendMessage: (msg) => new Promise((res) => listener(clone(msg), {}, (v) => res(clone(v)))) },
    tabs: {
      query: async () => [{ id: tabId, url: tabUrl !== undefined ? tabUrl : (tabs[tabId] || { url: "https://nothing.example/" }).url }],
      create: async () => {},
      reload: async () => {},
      sendMessage: (id, msg) => new Promise((res, rej) => (tabListeners[id] ? tabListeners[id](msg, {}, res) : rej(new Error("no content script")))),
    },
  };
  if (file === "report.html") {
    w.eval(read("cmp-schema.js"));
    w.eval(read("analyze.js"));
  }
  w.eval(read(script));
  await new Promise((r) => setTimeout(r, 200));
  return w.document;
}

(async () => {
  const doms = Object.entries(tabs).map(([id, t]) => openTab(Number(id), t));
  const midway = new Promise((r) => setTimeout(() => r(clone(storage)), 4000));
  const mid = await midway;
  await new Promise((r) => setTimeout(r, 13500));
  const rec = (id) => storage[`tab:${id}`];

  check("mid-run (4 s): onetrust.com's late OneTrust is 'pending', not blocked or missing", () => {
    assert.equal(mid["tab:2"].cmp.status, "pending");
    assert.notEqual(mid["tab:2"].result.status, "cmp_blocked");
    assert.equal(mid["tab:6"].cmp.status, "pending");
  });
  check("datagrail.io end to end: DataGrail via SDK, 10/117/27/312/82, inventory fetched by the background", () => {
    assert.equal(rec(1).cmp.label, "DataGrail · via SDK");
    assert.equal(counts(rec(1)), "10/117/27/312/82");
    assert.ok(rec(1).findings.some((f) => /Bing Ads: 2 declared items filed under Functional/.test(f.text)));
    assert.equal(bgFetchLog.filter((u) => u === F.DG_METADATA_URL).length, 1);
  });
  check("datagrail.io with GTM blocked end to end: 'DataGrail · blocked', GTM not a loaded host", () => {
    const r = rec(12);
    assert.equal(r.cmp.label, "DataGrail · blocked");
    assert.equal(r.result.status, "cmp_blocked");
    assert.deepEqual(r.raw.failedScripts, ["https://www.googletagmanager.com/gtm.js", "https://cdn.matomo.cloud/datagrail.matomo.cloud/matomo.js"]);
    assert.ok(!r.loaded.hosts.some((h) => h.host === "www.googletagmanager.com"));
    assert.deepEqual(r.loaded.failed.map((h) => h.host), ["www.googletagmanager.com"]);
    assert.ok(!r.findings.some((f) => f.code === "no_cmp"));
    assert.ok(r.findings.some((f) => f.code === "cmp_blocked" && /dns-prefetch hint for api\.consentjs\.datagrail\.io/.test(f.text)));
  });
  check("a failed request followed by a successful retry still counts as loaded", () => {
    const r = rec(13);
    assert.deepEqual(r.raw.resources["connect.facebook.net"].failed, 1);
    const h = r.loaded.hosts.find((x) => x.host === "connect.facebook.net");
    assert.ok(h, JSON.stringify(r.loaded.failed));
    assert.equal(h.requests, 1);
    assert.equal(r.loaded.failed.length, 0);
  });
  check("mid-run (4 s): datagrail.io with GTM blocked is 'pending', not 'No CMP'", () => {
    assert.equal(mid["tab:12"].cmp.status, "pending");
  });
  check("onetrust.com end to end: OneTrust found on a later pass, Targeting 27 cookies · 9 hosts, LinkedIn undeclared", () => {
    assert.equal(rec(2).cmp.label, "OneTrust · via SDK");
    const c4 = rec(2).buckets.find((b) => b.bucket === "targeting").categories.find((c) => c.key === "4");
    assert.equal(c4.parent, null);
    assert.equal(c4.declared.text, "27 cookies · 9 hosts");
    assert.equal(rec(2).buckets.find((b) => b.bucket === "social").categories[0].declared.count, 0);
    assert.ok(rec(2).loaded.hosts.find((h) => h.host === "snap.licdn.com").undeclared);
  });
  check("osano.com end to end: Osano via SDK, 14/12/6/16, 90 requests aggregated to one row", () => {
    assert.equal(rec(3).cmp.label, "Osano · via SDK");
    assert.equal(counts(rec(3)), "14/12/6/16");
    const www = rec(3).loaded.hosts.find((h) => h.host === "www.osano.com");
    assert.equal(www.requests, 90);
    assert.ok(rec(3).raw.resources["www.osano.com"].paths.length <= 4);
    assert.equal(rec(3).cmp.jurisdiction, "us-dc");
  });
  check("Blocker on: onetrust.com and osano.com both end as 'CMP blocked' with the BLK badge", () => {
    for (const id of [4, 5]) {
      assert.equal(rec(id).result.status, "cmp_blocked");
      assert.equal(rec(id).result.label, "CMP blocked");
      assert.deepEqual(rec(id).cmp.probe, { page: "fail", ext: "fail" });
      assert.equal(badges[id].text, "BLK");
    }
    assert.equal(rec(4).cmp.label, "OneTrust · blocked");
    assert.equal(rec(5).cmp.label, "Osano · blocked");
  });
  check("No CMP: GPC on, trackers load, no CMP after 15 s", () => {
    assert.equal(rec(6).gpcSent, true);
    assert.equal(rec(6).result.status, "no_cmp");
    assert.equal(rec(6).cmp.label, "No CMP");
  });
  check("inventory cached per site, not per tab: one fetch for two osano.com tabs", () => {
    assert.equal(bgFetchLog.filter((u) => u === F.OSANO_DISCLOSURE_URL).length, 1);
    assert.equal(counts(rec(5)), "14/12/6/16");
    assert.ok(storage["inv:www.osano.com"] && storage["inv:www.onetrust.com"] && storage["inv:www.datagrail.io"]);
    assert.ok(Date.now() - storage["inv:www.osano.com"].ts < 20000);
  });

  check("Consent Mode end to end: transcend.io GPC on -> recorded, plus the 'still granted' warning", () => {
    const r = rec(14);
    assert.equal(r.cmp.label, "Transcend · via SDK");
    assert.equal(r.result.status, "recorded");
    assert.equal(r.consentMode.source, "dataLayer");
    assert.equal(r.consentMode.line, "ads granted, analytics granted (default only)");
    assert.ok(r.findings.some((f) => f.code === "consent_mode_granted" && f.level === "warn"), JSON.stringify(r.findings));
    assert.ok(A.toCsv(r).includes(",consent_mode,,,ad_user_data,granted,"));
  });
  check("Consent Mode end to end: osano.com GPC on, default then update, ads denied, no finding", () => {
    const r = rec(15);
    assert.deepEqual(r.consentMode.keys.analytics_storage, { default: "denied", regions: [], update: "granted", value: "granted" });
    assert.equal(r.consentMode.line, "ads denied, analytics granted (updated)");
    assert.ok(!r.findings.some((f) => f.code === "consent_mode_granted"));
    assert.equal(r.raw.page.consentMode.entries[0].wait_for_update, 500);
  });
  check("Consent Mode end to end: datagrail.io reads google_tag_data only because the dataLayer has nothing", () => {
    const r = rec(16);
    assert.equal(r.consentMode.source, "google_tag_data");
    assert.equal(r.consentMode.undocumented, true);
    assert.equal(r.consentMode.line, "ads denied, analytics denied (updated)");
  });
  check("Consent Mode end to end: onetrust.com has none; renamed data layer read, the site's other data not", () => {
    assert.equal(rec(2).consentMode, null);
    assert.equal(rec(2).raw.page.consentMode, null);
    const r = rec(17);
    assert.equal(r.consentMode.dataLayer, "siteLayer");
    assert.deepEqual(r.consentMode.keys.ad_storage.regions, [{ region: ["US-CA"], value: "denied" }]);
    assert.ok(!JSON.stringify(r).includes("visitor@example.com"), "nothing else from the data layer is kept");
    assert.ok(!JSON.stringify(r.raw.page.consentMode).includes("user_email"));
  });

  check("Consent Mode end to end, Pi-hole on: Google's tag failed to load, so 'granted' is an info note, not a warning", () => {
    const r = rec(18);
    assert.equal(r.result.status, "recorded");
    assert.ok(!r.findings.some((f) => f.code === "consent_mode_granted"));
    assert.ok(r.findings.some((f) => f.code === "consent_mode_granted_tag_blocked" && f.level === "info"), JSON.stringify(r.findings));
  });

  check("Consent Mode with hostile page values: only checked strings kept, latest update wins, nothing else from the page", () => {
    const r = rec(19);
    const raw = JSON.stringify(r);
    assert.ok(!raw.includes("visitor@example.com"), "site data leaked into the record");
    assert.ok(!raw.includes("user_email"));
    const cm = r.consentMode;
    assert.equal(cm.keys.ad_personalization.value, "denied", "the 61st update still counts");
    assert.equal(cm.updates, 61);
    assert.equal(cm.truncated, false, "updates are folded per key, none dropped");
    // content.js reads several times, so the flipping getter's entry is either read as "default" or skipped.
    assert.ok(!cm.keys.ad_storage || cm.keys.ad_storage.default === "denied", JSON.stringify(cm.keys.ad_storage));
    assert.equal(cm.keys.analytics_storage.default, null, "region list with overridden methods: still read as US-CA only");
    assert.deepEqual(cm.keys.analytics_storage.regions, [{ region: ["US-CA"], value: "denied" }]);
    assert.ok(["other", "denied"].includes(cm.keys.ad_user_data.regions[0].value));
    assert.ok(!r.raw.page.consentMode.error);
  });
  check("Consent Mode: a 2^32-1 length sparse dataLayer is scanned within budget, marked truncated", () => {
    const r = rec(20);
    assert.equal(r.consentMode.keys.ad_storage.value, "denied");
    assert.equal(r.consentMode.truncated, true);
    assert.equal(r.final, true, "the page finished its checks");
  });

  const popupCm = await renderPage("popup.html", "popup.js", 14);
  check("popup: one Consent Mode line, the warning among the findings", () => {
    const lines = [...popupCm.querySelectorAll("p.summary")].map((p) => p.textContent);
    assert.ok(lines.includes("Google Consent Mode, from the dataLayer: ads granted, analytics granted (default only)."), lines.join("\n"));
    assert.ok([...popupCm.querySelectorAll("ul.findings li")].some((li) => /Google Consent Mode still has/.test(li.textContent)));
  });
  const reportCm = await renderPage("report.html", "report.js", 16, "?tab=16");
  check("report: Consent Mode section with the undocumented label, JSON export has it", () => {
    const sec = reportCm.getElementById("consent-mode");
    assert.equal(sec.hidden, false);
    assert.match(sec.textContent, /undocumented internal/);
    const rows = [...sec.querySelectorAll("tr")].map((tr) => [...tr.children].map((td) => td.textContent).join(" | "));
    assert.equal(rows[0], "Key | Default | Region defaults | Update | Now");
    assert.ok(rows.includes("ad_storage | denied | – | denied | denied"), rows.join("\n"));
    assert.equal(JSON.parse(reportCm.querySelector("#tab-raw pre").textContent).googleConsentMode.source, "google_tag_data");
  });
  const reportNoCm = await renderPage("report.html", "report.js", 2, "?tab=2");
  check("Consent Mode: a key's last update survives many later updates to other keys", () => {
    const cm = rec(21).consentMode;
    assert.deepEqual(cm.keys.ad_storage, { default: "granted", regions: [], update: "denied", value: "denied" });
    assert.equal(cm.keys.analytics_storage.value, "granted");
    assert.equal(cm.updates, 41);
    assert.ok(!rec(21).findings.some((f) => /consent_mode/.test(f.code)));
  });
  check("Consent Mode: a data layer longer than the scan budget with nothing found is 'incomplete', not 'none'", () => {
    const cm = rec(22).consentMode;
    assert.ok(cm, "not null");
    assert.equal(cm.truncated, true);
    assert.deepEqual(cm.keys, {});
    assert.equal(cm.line, null);
  });
  check("TCF end to end: sirdata.com read through page.js, every listener removed, GPC status unchanged", () => {
    const r = rec(23);
    assert.equal(r.tcf.state, "read");
    assert.deepEqual(r.tcf.purposeLegitimateInterests, [2, 7, 8, 9, 10, 11]);
    assert.equal(r.tcf.line, "GDPR applies, 0 of 11 purposes consented, 0 vendors consented");
    assert.equal(tcfSirdata.listeners.size, 0, "no listener left on the page after every pass");
    assert.ok(tcfSirdata.calls.removed.length >= 1);
    assert.ok(!tcfSirdata.calls.commands.includes("getTCData"));
    assert.ok(!JSON.stringify(r).includes("CCCCCCCC"), "TC string not kept");
    assert.equal(r.result.gpcStatus, "no_signal", "TCF doesn't score");
  });
  check("TCF end to end: a stub that never answers is 'not ready', with only pings queued", () => {
    assert.equal(rec(24).tcf.state, "not_ready");
    assert.ok(tcfStub.calls.queued.every((c) => c === "ping"), tcfStub.calls.queued.join());
  });
  const popupTcf = await renderPage("popup.html", "popup.js", 23);
  check("popup: one TCF line", () => {
    const lines = [...popupTcf.querySelectorAll("p.summary")].map((p) => p.textContent);
    assert.ok(lines.includes("IAB TCF: GDPR applies, 0 of 11 purposes consented, 0 vendors consented."), lines.join("\n"));
  });
  const reportTcf = await renderPage("report.html", "report.js", 23, "?tab=23");
  check("report: TCF section with purposes and legitimate interests; JSON export has it", () => {
    const sec = reportTcf.getElementById("tcf");
    assert.equal(sec.hidden, false);
    const rows = [...sec.querySelectorAll("tr")].map((tr) => [...tr.children].map((td) => td.textContent).join(" | "));
    assert.ok(rows.includes("GDPR applies | yes"), rows.join("\n"));
    assert.ok(rows.includes("TC string | present (72 characters)"), rows.join("\n"));
    assert.ok(rows.includes("7. Measure advertising performance | no | yes"), rows.join("\n"));
    assert.ok(rows.includes("Vendors with legitimate interest | 3"), rows.join("\n"));
    assert.equal(JSON.parse(reportTcf.querySelector("#tab-raw pre").textContent).iabTcf.state, "read");
  });
  check("report: no TCF section on a page without __tcfapi (onetrust.com)", () => {
    assert.equal(reportNoCm.getElementById("tcf").hidden, true);
  });

  const reportLong = await renderPage("report.html", "report.js", 22, "?tab=22");
  check("report: too-long data layer says the state is unknown", () => {
    assert.match(reportLong.getElementById("consent-mode").textContent, /too long to scan in full/);
    assert.doesNotMatch(reportLong.getElementById("consent-mode").textContent, /No Consent Mode state found/);
  });
  const reportCut = await renderPage("report.html", "report.js", 20, "?tab=20");
  check("report says when consent commands were left out", () => {
    assert.match(reportCut.getElementById("consent-mode").textContent, /not every consent command was read/);
    assert.match(reportCut.getElementById("consent-mode").textContent, /isn't reflected here/);
  });
  check("report: onetrust.com says no Consent Mode was found", () => {
    assert.match(reportNoCm.getElementById("consent-mode").textContent, /No Consent Mode state found/);
  });

  const popup = await renderPage("popup.html", "popup.js", 2);
  check("popup renders: status, CMP badge, bucket table", () => {
    assert.equal(popup.getElementById("cmp").textContent, "OneTrust · via SDK");
    assert.equal(popup.getElementById("label").textContent, "GPC is off");
    const rows = [...popup.querySelectorAll("main > table tr")].map((tr) => [...tr.children].map((td) => td.textContent).join(" | "));
    assert.equal(rows[0], "Bucket | Site's label | State | Declared | Loaded");
    assert.ok(rows.includes("Performance | Performance Cookies | On | 27 | 1"), rows.join("\n"));
    assert.ok(rows.includes("Targeting/Advertising | Targeting Cookies | On | 27 | 11"), rows.join("\n"));
    assert.ok(rows.includes(" | Sale, sharing and targeting advertisement | Off | 0 | 0"), rows.join("\n"));
    assert.ok(rows.includes("Social media | Social Media Cookies | Off | 0 | 0"), rows.join("\n"));
  });
  check("popup: focus before any click or key is dropped (Safari focuses Recheck on open), Tab focus works after a key", () => {
    const doc = popup, w = doc.defaultView, btn = doc.getElementById("recheck");
    btn.focus();
    assert.notEqual(doc.activeElement, btn, "auto-focus was kept");
    assert.equal(doc.body.scrollTop, 0);
    doc.dispatchEvent(new w.KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
    btn.focus();
    assert.equal(doc.activeElement, btn, "focus after a key press was dropped");
  });
  const popupT = await renderPage("popup.html", "popup.js", 1);
  check("popup says 'not a category on this CMP' for datagrail.io's missing Social bucket", () => {
    const rows = [...popupT.querySelectorAll("main > table tr")].map((tr) => [...tr.children].map((td) => td.textContent).join(" | "));
    assert.ok(rows.includes("Social media | not a category on this CMP"), rows.join("\n"));
    assert.ok(rows.includes("Functional | Functional | On | 27 | n/a"), rows.join("\n"));
  });
  const popupG = await renderPage("popup.html", "popup.js", 12);
  check("popup: datagrail.io with GTM blocked shows DataGrail blocked, not 'No CMP'", () => {
    assert.equal(popupG.getElementById("cmp").textContent, "DataGrail · blocked");
    assert.equal(popupG.getElementById("label").textContent, "CMP blocked");
    assert.ok(/DataGrail's script never loaded/.test(popupG.body.textContent), popupG.body.textContent);
    assert.ok(!/No consent manager/.test(popupG.body.textContent));
  });
  check("popup: privacy policy link in the footer", () => {
    assert.equal(popup.getElementById("privacy").href, "https://gpc-check.github.io/gpc-check/");
  });

  const popupB = await renderPage("popup.html", "popup.js", 4);
  check("popup blocked state", () => {
    assert.equal(popupB.getElementById("label").textContent, "CMP blocked");
    assert.equal(popupB.getElementById("cmp").className, "chip warn");
    assert.ok(/blocked/.test(popupB.querySelector("main .summary").textContent));
    const state = [...popupB.querySelectorAll("main > table tr")].slice(1).map((tr) => tr.children[2].textContent);
    assert.ok(state.includes("Unknown"), "cached categories shown, state unknown while blocked");
  });
  // A tab the extension can't access has no URL but can still hold an older page's record.
  const popupNoAccess = await renderPage("popup.html", "popup.js", 2, "", null);
  check("popup on a site it can't access says so, not the tab's older record", () => {
    assert.equal(popupNoAccess.getElementById("label").textContent, "No access to this site");
    assert.equal(popupNoAccess.getElementById("host").textContent, "");
    assert.ok(popupNoAccess.getElementById("cmp").hidden, "no CMP chip from the old record");
    assert.ok(/^Safari hasn't given GPC Check access to this website/.test(popupNoAccess.querySelector("main .empty").textContent));
  });
  const popupOther = await renderPage("popup.html", "popup.js", 2, "", "https://www.example.com/");
  check("popup ignores a stored record for a different site than the tab's", () => {
    assert.equal(popupOther.getElementById("label").textContent, "No data yet");
    assert.equal(popupOther.getElementById("host").textContent, "www.example.com");
    assert.ok(popupOther.getElementById("cmp").hidden);
  });
  const popupNone = await renderPage("popup.html", "popup.js", 99);
  check("popup with no record says which half isn't answering", () => {
    const t = popupNone.getElementById("diag").textContent;
    assert.ok(/Background: running v\d+\.\d+\.\d+, \d+ snapshots received\./.test(t), t);
    assert.ok(/Page script: not answering \(Error: no content script\)/.test(t), t);
  });
  const ping = await new Promise((res) => tabListeners[2]({ type: "ping" }, {}, res));
  check("content ping: 7 passes, all stored, bridge ready, no error", () => {
    assert.equal(ping.passes, 7);
    assert.equal(ping.acked, 7);
    assert.equal(ping.pageReady, true);
    assert.equal(ping.lastError, null);
  });
  const report = await renderPage("report.html", "report.js", 1, "?tab=1");
  check("report renders: three tabs, Bing UET listed under Functional, export buttons", () => {
    const text = report.getElementById("tab-categories").textContent;
    assert.ok(/Functional/.test(text) && /Bing - UET/.test(text));
    assert.ok(/×2/.test(text) && /×3/.test(text), "repeated tags collapsed");
    assert.ok(report.getElementById("tab-hosts").querySelectorAll("tr").length === Object.keys(F.DG_HOSTS).length + 1);
    assert.equal(JSON.parse(report.querySelector("#tab-raw pre").textContent).cmp.name, "DataGrail");
    assert.deepEqual([...report.querySelectorAll("#meta button")].map((b) => b.textContent), ["Export CSV", "Export JSON"]);
    assert.ok(/Bing Ads: 2/.test(report.getElementById("findings").textContent));
  });
  const reportM = await renderPage("report.html", "report.js", 2, "?tab=2");
  check("report Loaded hosts: snap.licdn.com flagged undeclared on onetrust.com", () => {
    const row = [...reportM.querySelectorAll("#tab-hosts tr")].find((tr) => tr.children[0].textContent === "snap.licdn.com");
    assert.ok(/undeclared/.test(row.children[4].textContent) && /social/.test(row.children[4].textContent));
    const adobe = [...reportM.querySelectorAll("#tab-hosts tr")].find((tr) => tr.children[0].textContent === "assets.adobedtm.com");
    assert.equal(adobe.children[2].textContent, "Targeting/Advertising · Targeting Cookies");
  });

  const reportOff = await renderPage("report.html", "report.js", 7, "?tab=7");
  check("report 'Loaded while opted out': hosts and cookies listed, Categories count highlighted", () => {
    const box = reportOff.getElementById("offload");
    assert.equal(box.hidden, false);
    assert.ok(/GPC was sent/.test(box.textContent) && /Targeting Cookies/.test(box.textContent));
    const rows = [...box.querySelectorAll("tr")].map((tr) => [...tr.children].map((td) => td.textContent));
    assert.ok(rows.some((r) => r[0] === "assets.adobedtm.com" && /Targeting Cookies/.test(r[2])), JSON.stringify(rows.slice(0, 4)));
    assert.ok(rows.some((r) => r[0] === "_gcl_aw" && r[2] === "Set during this load"));
    assert.ok(rows.some((r) => r[0] === "_rdt_uuid" && r[2] === "Already there at page start"));
    assert.ok(reportOff.querySelectorAll("#tab-categories td.hot").length >= 2, "group 4 host and cookie counts highlighted");
    const adobe = [...reportOff.querySelectorAll("#tab-hosts tr")].find((tr) => tr.children[0].textContent === "assets.adobedtm.com");
    assert.ok(/category off/.test(adobe.children[4].textContent));
    assert.ok(/_gcl_aw/.test(reportOff.getElementById("tab-cookies").textContent));
    assert.ok(/Still loaded with/.test(reportOff.getElementById("findings").textContent));
  });
  check("report with nothing off keeps the section hidden (datagrail.io, all on)", () => {
    assert.equal(report.getElementById("offload").hidden, true);
  });

  // ---------------- GPC hidden from the page (uBO set-constant) ----------------
  check("GPC hidden: browser sends GPC, uBO-style getters make the page see false -> 'hidden', CMP not judged", () => {
    const r = rec(9);
    assert.equal(r.result.status, "hidden");
    assert.equal(r.result.label, "GPC hidden from page");
    assert.equal(r.gpcSent, true, "gpcSent stays truthful: the browser sent it");
    assert.equal(r.gpcPage, false);
    assert.equal(r.raw.page.gpc, false, "page.js read the replaced property");
    assert.deepEqual(r.raw.gpcIsolated, { present: true, value: true });
    assert.deepEqual(r.raw.page.gpcDescriptor, { proto: "script getter", own: "script getter" });
    const ev = Object.fromEntries(r.result.evidence.map((e) => [e.source, e.value]));
    assert.equal(ev["navigator.globalPrivacyControl (page)"], "false");
    assert.equal(ev["navigator.globalPrivacyControl (browser)"], "true");
    assert.ok(!r.result.evidence.some((e) => /^OneTrust|US Privacy|GPP/.test(e.source)), "consent signals not evaluated");
    assert.equal(r.cmp.label, "OneTrust · via SDK", "the CMP is still named");
    assert.equal(badges[9].text, "HID");
  });
  check("GPC normal on and off unchanged with the isolated read: both worlds agree", () => {
    assert.equal(rec(10).gpcSent, true);
    assert.notEqual(rec(10).result.status, "hidden");
    assert.notEqual(rec(10).result.status, "off");
    assert.equal(rec(11).result.status, "off");
    assert.equal(rec(11).gpcSent, false);
    assert.equal(rec(11).result.label, "GPC is off");
    for (const id of [1, 2, 3, 6, 7]) assert.notEqual(rec(id).result.status, "hidden", `tab ${id}`);
    assert.equal(rec(2).result.status, "off");
    assert.equal(rec(7).gpcSent, true);
  });
  const popupH = await renderPage("popup.html", "popup.js", 9);
  check("popup 'GPC hidden from page': label, summary, what to do, no turn-on instructions", () => {
    assert.equal(popupH.getElementById("label").textContent, "GPC hidden from page");
    assert.ok(/replaced the page's navigator\.globalPrivacyControl/.test(popupH.querySelector("main .summary").textContent));
    const howto = [...popupH.querySelectorAll("main .howto")].map((d) => d.textContent).join(" ");
    assert.ok(/content blocker/.test(howto), howto);
    assert.ok(!/Turn it on in/.test(howto), "not told to turn GPC on");
    assert.ok(![...popupH.querySelectorAll("ul.findings li")].some((li) => /^GPC hidden from page\./.test(li.textContent)), "summary not repeated as a finding");
    assert.equal(popupH.querySelectorAll("main img").length, 0, "text only");
  });
  const reportH = await renderPage("report.html", "report.js", 9, "?tab=9");
  check("report 'GPC hidden from page': chips, finding, export", () => {
    const chips = [...reportH.querySelectorAll("#meta .chip")].map((c) => c.textContent);
    assert.ok(chips.includes("GPC hidden from page"), chips.join(" | "));
    assert.ok(chips.includes("GPC sent: yes"), chips.join(" | "));
    assert.ok(chips.includes("Page sees GPC: false"), chips.join(" | "));
    assert.ok(/^GPC hidden from page\./.test(reportH.querySelector("#findings li").textContent));
  });

  doms.forEach((d) => d.window.close());
  console.log(failed ? `\n${failed} FAILED` : "\nall passed");
  process.exit(failed ? 1 : 0);
})();
