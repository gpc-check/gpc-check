// Firefox variant of test/integration.js: runs the generated firefox/ files in
// jsdom. The MAIN-world scripts listed in firefox/manifest.json are evaluated in
// the page (no <script src> injection), content.js talks to the real
// background.js through a fake browser.* API, then popup.js and report.js render.
// Adds Firefox cases: page.js running before content.js, a CMP <script> blocked
// by Enhanced Tracking Protection, and missing host access in the popup.
// Takes ~16 s.
//
//   node tools/build-firefox.js && npm i jsdom && node test/integration-firefox.js
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const { JSDOM, requestInterceptor, VirtualConsole } = require("jsdom");
const F = require("./fixtures.js");

const EXT = path.join(__dirname, "..", "firefox");
const MANIFEST = JSON.parse(fs.readFileSync(path.join(EXT, "manifest.json"), "utf8"));
const MAIN_WORLD = MANIFEST.content_scripts.find((c) => c.world === "MAIN").js;
const ISOLATED = MANIFEST.content_scripts.find((c) => !c.world).js;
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

// ---------------- a page with the content script ----------------
// Extension files are served from disk; site scripts come back empty (the
// scenario sets the CMP globals itself).
const js = (body) => new Response(body, { headers: { "Content-Type": "application/javascript" } });
const extRequests = [];
const resources = (etp) => ({
  interceptors: [
    requestInterceptor((request) => {
      if (request.url.startsWith("https://gpc-check.extension/")) extRequests.push(request.url);
      if (etp && etp.test(request.url)) return new Response("", { status: 404 }); // the tag's load fails
      return js("");
    }),
  ],
});

// head/body: extra markup; entries: exact resource-timing URLs on top of hosts.
function openTab(tabId, { url, scripts, hosts, blocked, etp, pageFirst, head = "", body = "", entries: exact = [], setup, isolatedGpc }) {
  const html = `<!doctype html><html><head>${head}${scripts.map((s) => `<script src="${s.src}"${s.attr || ""}></script>`).join("")}</head><body>${body}</body></html>`;
  const dom = new JSDOM(html, { url, runScripts: "dangerously", resources: resources(etp), pretendToBeVisual: true, virtualConsole: new VirtualConsole() });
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
  const runPage = () => MAIN_WORLD.forEach((f) => w.eval(read(f)));
  const runContent = () => ISOLATED.forEach((f) => w.eval(isolated(read(f), w, isolatedGpc)));
  if (pageFirst) {
    // page.js runs and announces itself before content.js exists; content.js
    // has to find it through window.wrappedJSObject (Firefox).
    w.wrappedJSObject = w;
    runPage();
    setTimeout(runContent, 50);
  } else {
    runContent();
    runPage();
  }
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
  7: { url: OT, scripts: onetrustScripts, hosts: F.OT_HOSTS, etp: /cookielaw\.org/, setup() {} }, // ETP blocks the tag; repeat fetch not blocked
  8: { url: DG, scripts: dgScripts, hosts: F.DG_HOSTS, pageFirst: true,
       setup: (w) => later(500, () => (w.DG_BANNER_API = F.datagrailWindow().DG_BANNER_API)) },
  6: { url: "https://www.example.com/", scripts: [{ src: "https://www.googletagmanager.com/gtm.js" }], hosts: { "www.example.com": 9, "www.googletagmanager.com": 2, "connect.facebook.net": 1 },
       setup: (w) => Object.defineProperty(w.navigator, "globalPrivacyControl", { value: true }) },
};

// osano.com, GPC on, with its captured Google Consent Mode commands: page.js reads
// them in the MAIN world and the content script copies the payload.
tabs[14] = { url: OS, scripts: osanoScripts, hosts: F.OSANO_HOSTS,
  setup: (w) => {
    Object.defineProperty(w.navigator, "globalPrivacyControl", { value: true });
    F.cmSetup("osano", { gpc: true })(w);
    later(500, () => (w.Osano = F.osanoWindow().Osano));
  } };

// sirdata.com from France: its captured __tcfapi answers, read by the IAB
// adapter in the MAIN world.
const tcfSirdata = F.tcfWindow("sirdata");
tabs[15] = { url: "https://www.sirdata.com/", scripts: [], hosts: { "www.sirdata.com": 3 },
  setup: (w) => {
    w.__tcfapi = tcfSirdata.win.__tcfapi;
  } };

// A site in Firefox with a uBlock Origin set-constant rule: GPC on in the browser, hidden
// from the page by set-constant. OneTrust loads and reports it saw no GPC.
tabs[9] = { url: OT, scripts: onetrustScripts, hosts: F.OT_HOSTS, isolatedGpc: true,
  setup: (w) => {
    F.uboHideGpc(w);
    later(1000, () => Object.assign(w, { OneTrust: F.onetrustWindow().OneTrust, OnetrustActiveGroups: ",1,2,3,4," }));
  } };
// Normal on and off with the isolated read in place: both worlds agree.
// datagrail.io on a network that blocks Google Tag Manager, which adds DataGrail's consent.js.
{
  const D = F.DG_GTM_BLOCKED;
  const { "www.googletagmanager.com": gtm, ...rest } = D.hosts;
  tabs[12] = {
    url: D.url,
    scripts: D.scripts.map((src) => ({ src })),
    hosts: rest,
    entries: D.scripts.filter((u) => /googletagmanager/.test(u)),
    etp: /googletagmanager\.com|matomo\.cloud/,
    head: D.links.map((l) => `<link rel="${l.rel}" href="${l.href}">`).join(""),
    body: D.onclick.map((o) => `<${o.tag} id="${o.id}" href="#" onclick="${o.onclick}">My Privacy Choices</${o.tag}>`).join(""),
    setup: (w) => Object.defineProperty(w.navigator, "globalPrivacyControl", { value: true }),
  };
}
tabs[10] = { url: "https://www.example.com/", scripts: [], hosts: { "www.example.com": 3 }, isolatedGpc: true,
  setup: (w) => Object.defineProperty(w.Navigator.prototype, "globalPrivacyControl", { configurable: true, get: () => true }) };
tabs[11] = { url: "https://www.example.com/", scripts: [], hosts: { "www.example.com": 3 }, isolatedGpc: false,
  setup: (w) => Object.defineProperty(w.Navigator.prototype, "globalPrivacyControl", { configurable: true, get: () => false }) };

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

let hostGranted = true;
async function renderPage(file, script, tabId, search = "", tabUrl) {
  const dom = new JSDOM(read(file).replace(/<script src="[^"]+"><\/script>/g, ""), { url: extUrl(file) + search, runScripts: "outside-only", pretendToBeVisual: true });
  const w = dom.window;
  w.browser = {
    ...fakeApi,
    runtime: { ...fakeApi.runtime, sendMessage: (msg) => new Promise((res) => listener(clone(msg), {}, (v) => res(clone(v)))) },
    permissions: {
      contains: async ({ origins }) => (hostGranted ? true : !origins.includes("https://*/*") && !origins.some((o) => o.startsWith("https://www.onetrust.com"))),
      request: async () => (hostGranted = true),
    },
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
  await new Promise((r) => setTimeout(r, 300));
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
  check("datagrail.io with GTM blocked (Firefox): 'DataGrail · blocked', GTM not a loaded host", () => {
    const r = rec(12);
    assert.equal(r.cmp.label, "DataGrail · blocked");
    assert.equal(r.result.status, "cmp_blocked");
    assert.ok(!r.loaded.hosts.some((h) => h.host === "www.googletagmanager.com"));
    assert.deepEqual(r.loaded.failed.map((h) => h.host), ["www.googletagmanager.com"]);
    assert.ok(!r.findings.some((f) => f.code === "no_cmp"));
  });
  check("datagrail.io end to end: DataGrail via SDK, 10/117/27/312/82, inventory fetched by the background", () => {
    assert.equal(rec(1).cmp.label, "DataGrail · via SDK");
    assert.equal(counts(rec(1)), "10/117/27/312/82");
    assert.ok(rec(1).findings.some((f) => /Bing Ads: 2 declared items filed under Functional/.test(f.text)));
    assert.equal(bgFetchLog.filter((u) => u === F.DG_METADATA_URL).length, 1);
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
  check("Google Consent Mode (Firefox): osano.com default then update read through the MAIN-world page script", () => {
    const r = rec(14);
    assert.equal(r.consentMode.source, "dataLayer");
    assert.equal(r.consentMode.line, "ads denied, analytics granted (updated)");
    assert.ok(!r.findings.some((f) => f.code === "consent_mode_granted"));
    assert.equal(rec(2).consentMode, null, "onetrust.com: none");
  });
  check("IAB TCF (Firefox): sirdata.com TC data read in the MAIN world, listeners removed", () => {
    const r = rec(15);
    assert.equal(r.tcf.state, "read");
    assert.deepEqual(r.tcf.purposeLegitimateInterests, [2, 7, 8, 9, 10, 11]);
    assert.equal(tcfSirdata.listeners.size, 0);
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

  check("Firefox manifest: event page, MAIN-world entry, gecko id, no injection", () => {
    assert.deepEqual(MANIFEST.background, { scripts: ["background.js"] });
    assert.equal(MANIFEST.web_accessible_resources, undefined);
    assert.deepEqual(MAIN_WORLD, ["cmp-schema.js", "adapter-onetrust.js", "adapter-datagrail.js", "adapter-osano.js", "adapter-ketch.js", "adapter-transcend.js", "adapter-termly.js", "adapter-cookieyes.js", "adapter-iubenda.js", "adapter-iab.js", "page.js"]);
    assert.equal(MANIFEST.browser_specific_settings.gecko.id, "gpc-check@gpc-check");
    assert.equal(extRequests.length, 0, `content.js requested extension files: ${extRequests.join(", ")}`);
    assert.ok(!/createElement\("script"\)/.test(read("content.js")));
  });
  check("page.js before content.js: bridge still ready, datagrail.io end to end", () => {
    assert.equal(rec(8).cmp.label, "DataGrail · via SDK");
    assert.equal(counts(rec(8)), "10/117/27/312/82");
  });
  check("ETP blocks OneTrust's <script> (repeat fetch not blocked): 'CMP blocked', not 'No CMP'", () => {
    assert.equal(rec(7).result.status, "cmp_blocked");
    assert.equal(rec(7).cmp.label, "OneTrust · blocked");
    assert.equal(rec(7).cmp.probe.tag, "error");
    assert.equal(rec(7).cmp.probe.page, "fail");
    assert.equal(badges[7].text, "BLK");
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
  check("popup GPC-off help points at Firefox settings; host access granted shows no button", () => {
    assert.ok(/Firefox Settings > Privacy & Security > "Tell websites not to sell or share my data"/.test(popup.querySelector(".howto").textContent));
    assert.equal(popup.getElementById("access"), null);
  });
  const popupT = await renderPage("popup.html", "popup.js", 1);
  check("popup says 'not a category on this CMP' for datagrail.io's missing Social bucket", () => {
    const rows = [...popupT.querySelectorAll("main > table tr")].map((tr) => [...tr.children].map((td) => td.textContent).join(" | "));
    assert.ok(rows.includes("Social media | not a category on this CMP"), rows.join("\n"));
    assert.ok(rows.includes("Functional | Functional | On | 27 | n/a"), rows.join("\n"));
  });
  const popupB = await renderPage("popup.html", "popup.js", 4);
  check("popup blocked state", () => {
    assert.equal(popupB.getElementById("label").textContent, "CMP blocked");
    assert.equal(popupB.getElementById("cmp").className, "chip warn");
    assert.ok(/blocked/.test(popupB.querySelector("main .summary").textContent));
    const state = [...popupB.querySelectorAll("main > table tr")].slice(1).map((tr) => tr.children[2].textContent);
    assert.ok(state.includes("Unknown"), "cached categories shown, state unknown while blocked");
  });
  hostGranted = false;
  const popupNoAccess = await renderPage("popup.html", "popup.js", 2);
  check("popup without host access: grant button, diagnostics say so", () => {
    assert.equal(popupNoAccess.getElementById("grant").textContent, "Grant access to all sites");
    assert.ok(/doesn't have access to this site/.test(popupNoAccess.getElementById("access").textContent));
  });
  const popupNoAccess2 = await renderPage("popup.html", "popup.js", 99);
  check("diagnostics box: host access missing line", () => {
    const t = popupNoAccess2.getElementById("diag").textContent;
    assert.ok(/Host access: granted for this site only, not for all sites\./.test(t), t);
  });
  popupNoAccess.getElementById("grant").click();
  await new Promise((r) => setTimeout(r, 50));
  check("grant button calls permissions.request", () => assert.equal(hostGranted, true));
  // A tab the extension can't access has no URL but can still hold an older page's record.
  const popupNoUrl = await renderPage("popup.html", "popup.js", 2, "", null);
  check("popup on a site it can't access says so, not the tab's older record", () => {
    assert.equal(popupNoUrl.getElementById("label").textContent, "No access to this site");
    assert.equal(popupNoUrl.getElementById("host").textContent, "");
    assert.ok(popupNoUrl.getElementById("cmp").hidden, "no CMP chip from the old record");
    assert.ok(/^Firefox hasn't given GPC Check access to this website/.test(popupNoUrl.querySelector("main .empty").textContent));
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
    assert.ok(/Host access: granted for all sites\./.test(t), t);
  });
  check("popup: focus before any click or key is dropped (Safari focuses Recheck on open), Tab focus works after a key", () => {
    const doc = popupNone, w = doc.defaultView, btn = doc.getElementById("recheck");
    btn.focus();
    assert.notEqual(doc.activeElement, btn, "auto-focus was kept");
    assert.equal(doc.body.scrollTop, 0);
    doc.dispatchEvent(new w.KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
    btn.focus();
    assert.equal(doc.activeElement, btn, "focus after a key press was dropped");
  });
  const ping = await new Promise((res) => tabListeners[2]({ type: "ping" }, {}, res));
  const ping8 = await new Promise((res) => tabListeners[8]({ type: "ping" }, {}, res));
  check("content ping (page.js first): bridge ready via wrappedJSObject, no error", () => {
    assert.equal(ping8.pageReady, true);
    assert.equal(ping8.acked, 7);
    assert.equal(ping8.lastError, null);
  });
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
    for (const id of [1, 2, 3, 6, 7, 8]) assert.notEqual(rec(id).result.status, "hidden", `tab ${id}`);
    assert.equal(rec(2).result.status, "off");
    assert.equal(rec(6).gpcSent, true);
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
