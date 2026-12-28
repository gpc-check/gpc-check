// node test/run.js   (from the project root; no dependencies)
const assert = require("assert");
const path = require("path");
const ext = (f) => require(path.join(__dirname, "..", "extension", f));
const S = ext("cmp-schema.js");
["adapter-onetrust.js", "adapter-datagrail.js", "adapter-osano.js", "adapter-ketch.js", "adapter-transcend.js", "adapter-termly.js", "adapter-cookieyes.js", "adapter-iubenda.js", "adapter-iab.js"].forEach(ext);
const A = ext("analyze.js");
const B = ext("background.js");
const F = require("./fixtures.js");

let n = 0;
const test = async (name, fn) => {
  try {
    await fn();
    n++;
    console.log(`ok   ${name}`);
  } catch (e) {
    console.log(`FAIL ${name}\n     ${e.message}`);
    process.exitCode = 1;
  }
};
// Known extension bugs: reported, not counted as failures, until fixed.
let todos = 0;
const todo = async (name, fn) => {
  try {
    await fn();
    console.log(`FIXED ${name} (known bug now passes: change todo to test)`);
    process.exitCode = 1;
  } catch (e) {
    todos++;
    console.log(`todo ${name}\n     ${e.message}`);
  }
};

// Same selection order as page.js readCmp().
const VENDORS = ["onetrust", "datagrail", "osano", "ketch", "transcend", "termly", "cookieyes", "iubenda"];
async function pageCmp(win) {
  const det = Object.fromEntries([...VENDORS, "iab"].map((id) => [id, S.adapters[id].detect(win)]));
  const id = VENDORS.find((v) => det[v].ready) || VENDORS.find((v) => det[v].found) || (det.iab.found ? "iab" : null);
  if (!id) {
    for (const v of VENDORS) {
      const h = S.adapters[v].hints ? S.adapters[v].hints(win) : [];
      if (h.length) return { adapter: v, name: S.adapters[v].name, found: false, ready: false, expected: true, hints: h.slice(0, 4), via: null, scriptUrl: null, ids: {}, state: null, iab: null };
    }
    return { adapter: null, found: false, ready: false };
  }
  const d = det[id];
  const out = { adapter: id, name: (d.ids && d.ids.vendorName) || S.adapters[id].name, found: d.found, ready: d.ready, via: d.via, scriptUrl: d.scriptUrl, ids: d.ids, state: null, iab: null };
  if (d.ready) out.state = await S.adapters[id].readState(win);
  if (det.iab.via === "IAB API") {
    const s = id === "iab" && out.state ? out.state : await S.adapters.iab.readState(win);
    out.iab = s ? s.extra : null;
  }
  return out;
}
const fetcher = (map) => async (url) => {
  if (!(url in map)) throw new Error(`unexpected fetch ${url}`);
  return JSON.parse(JSON.stringify(map[url]));
};
async function record({ win, url, hosts, fetchMap = {}, probes = {}, final = true, gpc = false, usp = null, withInventory = true, jar, cookies = {}, failedScripts, consentMode }) {
  const cmp = await pageCmp(win);
  const host = new URL(url).hostname;
  let inv = null;
  if (withInventory && cmp.adapter && cmp.adapter !== "iab" && (cmp.ready || cmp.adapter === "osano" || cmp.adapter === "termly")) {
    const inventory = await S.adapters[cmp.adapter].readInventory(win, fetcher(fetchMap));
    if (inventory) inv = { ts: Date.now(), adapter: cmp.adapter, ids: cmp.ids, inventory: JSON.parse(JSON.stringify(inventory)) };
  }
  const snap = { url, origin: new URL(url).origin, host, ts: Date.now(), elapsed: 15000, final, page: { gpc, usp, gpp: null, cmp, ...(consentMode !== undefined ? { consentMode } : {}) }, probes, failedScripts, resources: F.agg(hosts), jar, cookies };
  return B.buildRecord(snap, { status: 404, gpc: null }, inv, null);
}
const counts = (rec) => Object.fromEntries(rec.buckets.map((b) => [b.bucket, b.categories.reduce((a, c) => a + c.declared.count, 0)]));
const cat = (rec, key) => rec.buckets.flatMap((b) => b.categories.map((c) => ({ ...c, bucket: b.bucket }))).find((c) => c.key === key);
const host = (rec, h) => rec.loaded.hosts.find((x) => x.host === h);

// Loads background.js in a fresh context with mocked extension APIs and fetch,
// so the real message routes can be driven.
function loadBackground({ tabs = {}, fetch = async () => ({ ok: true }), timer = setTimeout } = {}) {
  const vm = require("vm");
  const fs = require("fs");
  const file = path.join(__dirname, "..", "extension", "background.js");
  const store = {};
  const none = { addListener() {} };
  const chrome = {
    runtime: { onMessage: none },
    tabs: {
      onUpdated: none,
      onRemoved: none,
      get: async (id) => {
        if (!tabs[id]) throw new Error(`No tab with id: ${id}`);
        return { id, ...tabs[id] };
      },
    },
    storage: {
      local: {
        get: async (k) => (k == null ? { ...store } : k in store ? { [k]: JSON.parse(JSON.stringify(store[k])) } : {}),
        set: async (o) => Object.assign(store, JSON.parse(JSON.stringify(o))),
        remove: async (ks) => [].concat(ks).forEach((k) => delete store[k]),
      },
    },
    action: { setIcon: async () => {}, setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {} },
  };
  const ctx = { chrome, fetch, URL, AbortSignal, console, setTimeout: timer, clearTimeout, module: { exports: {} }, require };
  vm.runInNewContext(fs.readFileSync(file, "utf8"), ctx, { filename: file });
  return { B: ctx.module.exports, store, tabs };
}
const bgSnap = (url, cmp = null) => ({
  url,
  origin: new URL(url).origin,
  host: new URL(url).hostname,
  ts: 1,
  final: true,
  page: { gpc: true, usp: null, gpp: null, cmp },
  gpcJsonPage: { status: 404, gpc: null },
  probes: {},
  resources: {},
  cookies: {},
});

(async () => {
  await test("registrable domain", () => {
    const r = A.registrable;
    assert.equal(r("www.onetrust.com"), "onetrust.com");
    assert.equal(r("mboxedge35.tt.omtrdc.net"), "omtrdc.net");
    assert.equal(r("shop.example.co.uk"), "example.co.uk");
    assert.equal(r("a.b.example.com.au"), "example.com.au");
    assert.equal(r("d111abcdef8.cloudfront.net"), "d111abcdef8.cloudfront.net");
    assert.equal(r("x.y.github.io"), "y.github.io");
    assert.equal(r("ca-f37.ecs.us-east-2.on.aws"), "ca-f37.ecs.us-east-2.on.aws");
    assert.equal(r(".demdex.net"), "demdex.net");
    assert.equal(r("192.168.0.1"), "192.168.0.1");
    assert.notEqual(r("a.co.uk"), r("b.co.uk"));
  });

  // ---- datagrail.io ----
  const DG_URL = "https://www.datagrail.io/";
  const dgRecord = () => record({ win: F.datagrailWindow(), url: DG_URL, hosts: F.DG_HOSTS, fetchMap: { [F.DG_METADATA_URL]: F.DG_METADATA } });

  await test("datagrail.io: DataGrail via SDK, 10/117/27/312 services", async () => {
    const rec = await dgRecord();
    assert.equal(rec.cmp.label, "DataGrail · via SDK");
    assert.equal(rec.cmp.status, "detected");
    assert.equal(rec.cmp.model, "optout");
    const c = counts(rec);
    assert.deepEqual([c.necessary, c.performance, c.functional, c.targeting, c.social], [10, 117, 27, 312, 0]);
    assert.equal(rec.buckets.find((b) => b.bucket === "social").note, "not a category on this CMP");
    assert.equal(cat(rec, "dg-category-marketing").siteLabel, "Marketing");
    assert.equal(cat(rec, "dg-category-marketing").declared.text, "312 services");
    assert.equal(cat(rec, "dg-category-essential").alwaysOn, true);
    assert.equal(cat(rec, "dg-category-functional").on, true);
    assert.equal(cat(rec, "dg-category-functional").loaded, null, "DataGrail has no host-level declarations");
  });

  await test("datagrail.io: Bing Ads surfaced under Functional", async () => {
    const rec = await dgRecord();
    const bing = rec.findings.find((f) => f.code === "ad_vendor_misfiled" && f.bucket === "functional" && /Bing Ads/.test(f.text));
    assert.ok(bing && /2 declared items/.test(bing.text), JSON.stringify(rec.findings));
    assert.ok(rec.findings.some((f) => f.code === "no_host_matching"));
    assert.ok(!rec.findings.some((f) => f.code === "undeclared_trackers"), "no undeclared flags without host declarations");
    assert.ok(!rec.findings.some((f) => f.bucket === "necessary" && f.code === "ad_vendor_misfiled"));
  });

  await test("datagrail.io: services with no category don't become a category named \"null\"", async () => {
    const rec = await dgRecord();
    const bad = rec.buckets.flatMap((b) => b.categories).filter((c) => c.key === "null" || c.siteLabel === "null");
    assert.equal(bad.length, 0, `82 uncategorized services filed under ${JSON.stringify(bad.map((c) => [c.key, c.siteLabel]))}`);
    const un = cat(rec, "dg-uncategorized");
    assert.equal(un.siteLabel, "Uncategorized");
    assert.equal(un.declared.text, "82 services");
  });

  // ---- onetrust.com ----
  const OT_URL = "https://www.onetrust.com/";
  const otRecord = (o = {}) => record({ win: F.onetrustWindow(), url: OT_URL, hosts: F.OT_HOSTS, ...o });

  await test("onetrust.com: OneTrust via SDK, four cookie groups, Social empty", async () => {
    const rec = await otRecord();
    assert.equal(rec.cmp.label, "OneTrust · via SDK");
    assert.equal(rec.cmp.status, "detected");
    assert.equal(rec.cmp.model, "opt-out");
    assert.equal(rec.cmp.jurisdiction, "us-dc");
    const c4 = cat(rec, "4");
    assert.equal(c4.bucket, "targeting");
    assert.equal(c4.siteLabel, "Targeting Cookies");
    assert.equal(c4.declared.text, "27 cookies · 9 hosts");
    assert.equal(c4.on, true);
    assert.equal(c4.parent, null);
    assert.equal(cat(rec, "1").declared.text, "21 cookies · 2 hosts");
    assert.equal(cat(rec, "1").alwaysOn, true);
    assert.equal(cat(rec, "2").declared.text, "27 cookies · 1 host");
    assert.equal(cat(rec, "3").declared.text, "19 cookies · 5 hosts");
    assert.equal(cat(rec, "6").bucket, "targeting");
    assert.equal(cat(rec, "6").on, false, "not in OnetrustActiveGroups");
    assert.equal(cat(rec, "5").bucket, "social");
    assert.equal(cat(rec, "5").declared.count, 0);
    assert.equal(cat(rec, "7").bucket, "other");
  });

  await test("onetrust.com: declared vs loaded, LinkedIn and Reddit pixels undeclared", async () => {
    const rec = await otRecord();
    const li = host(rec, "snap.licdn.com");
    assert.ok(li.undeclared && li.tracker && li.social);
    assert.ok(host(rec, "alb.reddit.com").undeclared);
    assert.equal(host(rec, "assets.adobedtm.com").matchedBy, "host");
    assert.deepEqual(host(rec, "assets.adobedtm.com").categories, ["4"]);
    assert.equal(host(rec, "bat.bing.com").matchedBy, "domain");
    assert.equal(host(rec, "ws.zoominfo.com").matchedBy, "host", "declared as \".ws.zoominfo.com \"");
    assert.deepEqual(host(rec, "u.clarity.ms").categories, ["3"]);
    assert.deepEqual(host(rec, "cdn.bizible.com").categories, ["2"]);
    assert.ok(host(rec, "www.googletagmanager.com").undeclared);
    assert.ok(!host(rec, "www.onetrust.com").undeclared && !host(rec, "smetrics.onetrust.com").undeclared, "first-party is never undeclared");
    assert.ok(!host(rec, "cdn.cookielaw.org").undeclared, "the CMP's own host is not flagged");
    assert.equal(cat(rec, "4").loaded, 11);
    assert.ok(rec.findings.some((f) => f.code === "social_undeclared" && /Social media category is empty, but alb\.reddit\.com, snap\.licdn\.com/.test(f.text)));
    assert.ok(rec.findings.some((f) => f.code === "undeclared_trackers" && /^6 tracker hosts/.test(f.text)));
    assert.ok(rec.findings.some((f) => f.code === "recorder_misfiled" && f.bucket === "functional" && /Microsoft Clarity/.test(f.text)));
    assert.equal(rec.loaded.hosts[0].undeclared && rec.loaded.hosts[0].tracker, true, "undeclared trackers sort first");
  });

  // The onetrust.com capture has no branch group, no always-active category
  // besides Strictly Necessary, and no host declared in two groups. These
  // variants of it cover those shapes.
  await test("OneTrust variants: branch parent, always-on Performance, host in two groups", async () => {
    const dd = F.onetrustDomainData();
    const g = (id) => dd.Groups.find((x) => x.OptanonGroupId === id);
    dd.Groups.push({ OptanonGroupId: "BG1", GroupName: "Do Not Sell or Share", Type: "BRANCH", Status: "active", FirstPartyCookies: [], Hosts: [], Cookies: [] });
    g("4").Parent = "BG1";
    g("2").Status = "always active";
    g("4").Hosts.push(JSON.parse(JSON.stringify(g("3").Hosts.find((h) => h.HostName === "clarity.ms"))));
    const rec = await record({ win: F.onetrustWindow({ active: ",1,2,3,", domainData: dd }), url: OT_URL, hosts: F.OT_HOSTS, gpc: true });
    assert.deepEqual(cat(rec, "4").parent, { key: "BG1", label: "Do Not Sell or Share" });
    assert.ok(!rec.buckets.some((b) => b.categories.some((c) => c.key === "BG1")), "branch is a parent, not a category");
    assert.equal(cat(rec, "2").alwaysOn, true);
    assert.ok(rec.findings.some((f) => f.code === "always_on" && f.bucket === "performance"));
    assert.deepEqual(host(rec, "u.clarity.ms").categories.sort(), ["3", "4"]);
    const clarity = rec.offLoaded.hosts.find((h) => h.host === "u.clarity.ms");
    assert.deepEqual(clarity.alsoOn, ["3"], "shared host kept but marked as also-on");
    assert.equal(rec.offLoaded.totals.hosts, rec.offLoaded.hosts.filter((h) => !h.alsoOn.length).length);
  });

  // ---- osano.com ----
  const OS_URL = "https://www.osano.com/";
  const osFetch = { [F.OSANO_DISCLOSURE_URL]: F.OSANO_DISCLOSURE };

  await test("osano.com: Osano via SDK, 14/12/6/16", async () => {
    const rec = await record({ win: F.osanoWindow(), url: OS_URL, hosts: F.OSANO_HOSTS, fetchMap: osFetch });
    assert.equal(rec.cmp.label, "Osano · via SDK");
    assert.deepEqual(counts(rec), { necessary: 14, performance: 12, functional: 6, targeting: 16, social: 0 });
    assert.equal(cat(rec, "MARKETING").declared.text, "16 items (15 cookies, 1 script)");
    assert.equal(cat(rec, "ESSENTIAL").declared.text, "14 items (12 cookies, 2 localStorage)");
    assert.equal(rec.cmp.jurisdiction, "us-dc");
    assert.equal(rec.cmp.model, "implicit");
    assert.equal(rec.buckets.find((b) => b.bucket === "social").note, "not a category on this CMP");
    assert.equal(host(rec, "www.osano.com").requests, 90);
    assert.ok(host(rec, "compass.osano.com").firstParty);
    assert.equal(rec.loaded.hosts.length, Object.keys(F.OSANO_HOSTS).length, "one row per host, not per request");
  });

  await test("osano.com: full-URL script rule matches the loaded script's host", async () => {
    const rec = await record({ win: F.osanoWindow(), url: OS_URL, hosts: F.OSANO_HOSTS, fetchMap: osFetch });
    const dub = host(rec, "www.dubcdn.com");
    assert.equal(dub.matchedBy, "script rule", "rule is https://www.dubcdn.com/analytics/script.conversion-tracking.js");
    assert.deepEqual(dub.buckets, ["targeting"]);
    assert.ok(!dub.undeclared);
    assert.equal(cat(rec, "MARKETING").loaded, 1);
    const plain = { categories: [{ key: "M", bucket: "targeting", hosts: [], cookies: [], scripts: [{ rule: "http" }], storage: [], services: [] }] };
    assert.equal(A.matchLoaded(plain, F.agg({ "cdn.example.net": 1 }), "www.example.com").hosts[0].matchedBy, null, "scheme is added only for rules written as URLs");
  });

  await test("Blocker on: onetrust.com is 'CMP blocked', not 'No CMP'", async () => {
    const probes = { [F.OT_STUB]: { page: "fail", ext: "fail" } };
    const rec = await record({ win: F.onetrustBlockedWindow(), url: OT_URL, hosts: F.OT_HOSTS, probes });
    assert.equal(rec.cmp.status, "blocked");
    assert.equal(rec.cmp.label, "OneTrust · blocked");
    assert.equal(rec.result.status, "cmp_blocked");
    assert.equal(rec.result.label, "CMP blocked");
    assert.equal(rec.result.gpcStatus, "off");
    assert.equal(rec.buckets, null);
    assert.ok(rec.findings.some((f) => f.code === "cmp_blocked"));
    const gpcOn = await record({ win: F.onetrustBlockedWindow(), url: OT_URL, hosts: F.OT_HOSTS, probes, gpc: true });
    assert.equal(gpcOn.result.status, "cmp_blocked");
  });

  await test("Blocker on with OneTrust's cookie from an earlier visit: says so instead of contradicting itself", async () => {
    const probes = { [F.OT_STUB]: { page: "fail", ext: "fail" } };
    const optanon = { isGpcEnabled: "1", groups: { 1: "1", 2: "0", 3: "0", 4: "0" } };
    const rec = await record({ win: F.onetrustBlockedWindow(), url: OT_URL, hosts: F.OT_HOSTS, probes, gpc: true, cookies: { optanon } });
    assert.equal(rec.result.status, "cmp_blocked");
    assert.equal(rec.result.gpcStatus, "recorded");
    assert.equal(rec.result.gpcLabel, "Opt-out recorded on an earlier visit");
    assert.ok(/blocked on this load/.test(rec.result.summary) && /earlier visit says the opt-out was recorded then/.test(rec.result.summary), rec.result.summary);
    assert.ok(!/nothing here shows/.test(rec.result.summary));
    const ev = (src) => rec.result.evidence.find((e) => e.source === src);
    assert.equal(ev("OneTrust isGpcEnabled").meaning, "OneTrust applied GPC (saved on an earlier visit)");
    assert.ok(/\(saved on an earlier visit\)$/.test(ev("OneTrust groups").meaning));
    assert.equal(ev("navigator.globalPrivacyControl").meaning, "Sent", "live signals unmarked");
    const off = await record({ win: F.onetrustBlockedWindow(), url: OT_URL, hosts: F.OT_HOSTS, probes, gpc: true, cookies: { optanon: { isGpcEnabled: "0" } } });
    assert.ok(/says you weren't opted out then/.test(off.result.summary));
    // A live API answer (here the USP API) is from this load: keep the plain blocked summary.
    const live = await record({ win: F.onetrustBlockedWindow(), url: OT_URL, hosts: F.OT_HOSTS, probes, gpc: true, usp: { uspString: "1YYN" }, cookies: { optanon } });
    assert.ok(/nothing here shows/.test(live.result.summary));
    assert.equal(live.result.gpcLabel, "Opt-out recorded");
    // Not blocked: the cookie evidence is shown as is.
    const ran = await record({ win: F.onetrustWindow(), url: OT_URL, hosts: F.OT_HOSTS, gpc: true, cookies: { optanon } });
    assert.notEqual(ran.result.status, "cmp_blocked");
    assert.equal(ran.result.evidence.find((e) => e.source === "OneTrust isGpcEnabled").meaning, "OneTrust applied GPC");
  });

  await test("Blocker on: osano.com is 'CMP blocked' and still gets its inventory", async () => {
    const rec = await record({ win: F.osanoBlockedWindow(), url: OS_URL, hosts: F.OSANO_HOSTS, probes: { [F.OSANO_SCRIPT]: { page: "fail", ext: "fail" } }, fetchMap: osFetch });
    assert.equal(rec.cmp.label, "Osano · blocked");
    assert.equal(rec.result.status, "cmp_blocked");
    assert.deepEqual(counts(rec), { necessary: 14, performance: 12, functional: 6, targeting: 16, social: 0 });
    assert.equal(cat(rec, "MARKETING").on, null, "state unknown when the CMP never ran");
  });

  await test("tag present, still loading: pending, then 'never started' if the probe succeeds", async () => {
    const mid = await record({ win: F.onetrustBlockedWindow(), url: OT_URL, hosts: F.OT_HOSTS, final: false });
    assert.equal(mid.cmp.status, "pending");
    assert.notEqual(mid.result.status, "cmp_blocked");
    const end = await record({ win: F.onetrustBlockedWindow(), url: OT_URL, hosts: F.OT_HOSTS, probes: { [F.OT_STUB]: { page: "ok", ext: "ok" } } });
    assert.equal(end.cmp.status, "not_initialized");
    assert.notEqual(end.result.status, "cmp_blocked");
  });

  // ---- ketch.com, termly.io, cookieyes.com, transcend.io, iubenda.com (captured with GPC off and on) ----
  const evOf = (rec, src) => rec.result.evidence.find((e) => e.source === src);
  const KE_URL = "https://www.ketch.com/";
  const keFetch = { [F.KETCH_CONFIG_URL]: F.KETCH_CONFIG };

  await test("ketch.com, GPC off: Ketch via SDK, 31/28/0/14 cookies, nothing recorded", async () => {
    const rec = await record({ win: F.ketchWindow(), url: KE_URL, hosts: F.KETCH_HOSTS, fetchMap: keFetch, usp: { uspString: "1---" } });
    assert.equal(rec.cmp.label, "Ketch · via SDK");
    assert.equal(rec.cmp.jurisdiction, "default");
    assert.deepEqual(counts(rec), { necessary: 31, performance: 28, functional: 0, targeting: 14, social: 0 });
    assert.ok(cat(rec, "coreprodserv").alwaysOn, "disclosure purpose is always on");
    assert.equal(cat(rec, "persads").on, true);
    assert.equal(rec.result.gpcStatus, "off");
    assert.ok(!evOf(rec, "Ketch GPC"));
  });

  await test("ketch.com, GPC on: Ketch's own record (source plugins.gpc) counts as recorded", async () => {
    const rec = await record({ win: F.ketchWindow({ gpc: true }), url: KE_URL, hosts: F.KETCH_HOSTS_GPC, fetchMap: keFetch, gpc: true, usp: { uspString: "1---" } });
    assert.equal(rec.result.gpcStatus, "recorded");
    assert.equal(evOf(rec, "Ketch GPC").meaning, "Ketch recorded the opt-out from GPC");
    for (const k of ["persads", "bizsiteanalytics", "personzation"]) assert.equal(cat(rec, k).on, false, k);
    assert.equal(cat(rec, "coreprodserv").on, true);
    const st = await S.adapters.ketch.readState(F.ketchWindow({ gpc: true }));
    assert.equal(st.extra.isGpcEnabled, true);
    assert.equal(st.gpcApplied, true);
    assert.equal((await S.adapters.ketch.readState(F.ketchWindow())).gpcApplied, null);
  });

  await test("Ketch: config URL from the script path, the SDK's environment and jurisdiction; only plain codes", async () => {
    const urls = [];
    const grab = async (u) => (urls.push(u), F.KETCH_CONFIG);
    await S.adapters.ketch.readInventory(F.ketchWindow(), grab);
    await S.adapters.ketch.readInventory(F.ketchWindow({ environment: { code: "staging" } }), grab);
    assert.deepEqual(urls, [F.KETCH_CONFIG_URL, F.KETCH_CONFIG_URL.replace("/production/", "/staging/")]);
    assert.ok(urls.every((u) => B.INVENTORY_URLS.some((re) => re.test(u))));
    assert.equal(S.adapters.ketch.inventoryUrl({ org: "a", property: "b", environment: "production", jurisdiction: "../x" }), null);
    const bad = await S.adapters.ketch.readInventory(F.ketchWindow(), async () => ({ nope: 1 }));
    assert.ok(bad.incomplete, "a config without purposes isn't cached");
  });

  await test("Ketch: boot.js stub without the SDK is not running; blocked script is 'CMP blocked'", async () => {
    const d = S.adapters.ketch.detect(F.ketchStubWindow());
    assert.equal(d.found, true);
    assert.equal(d.ready, false);
    assert.equal(await S.adapters.ketch.readState(F.ketchStubWindow()), null);
    const rec = await record({ win: F.ketchBlockedWindow(), url: KE_URL, hosts: F.KETCH_HOSTS, probes: { [F.KETCH_SCRIPT]: { page: "fail", ext: "fail" } }, gpc: true });
    assert.equal(rec.cmp.label, "Ketch · blocked");
    assert.equal(rec.result.status, "cmp_blocked");
  });

  const TE_URL = "https://termly.io/";
  const teFetch = { [F.TERMLY_COOKIES_URL]: F.TERMLY_COOKIES };

  await test("termly.io, GPC off: Termly via SDK, 64 cookies, '#' wildcards become globs", async () => {
    const rec = await record({ win: F.termlyWindow(), url: TE_URL, hosts: F.TERMLY_HOSTS, fetchMap: teFetch });
    assert.equal(rec.cmp.label, "Termly · via SDK");
    assert.deepEqual(counts(rec), { necessary: 10, performance: 46, functional: 0, targeting: 6, social: 0, other: 2 });
    assert.ok(cat(rec, "essential").alwaysOn);
    assert.equal(cat(rec, "advertising").on, true, "opt-out model: on until the visitor says no");
    const inv = await S.adapters.termly.readInventory(F.termlyWindow(), fetcher(teFetch));
    const ga = inv.categories.flatMap((c) => c.cookies).find((c) => c.name === "_ga_#");
    assert.equal(ga.rule, "_ga_*");
    assert.ok(!inv.categories.some((c) => c.key === "prefix"), "the empty 'prefix' list is not a category");
  });

  await test("termly.io, GPC on: categories off, no CMP record of GPC (do_not_sell stays false)", async () => {
    const rec = await record({ win: F.termlyWindow({ gpc: true }), url: TE_URL, hosts: F.TERMLY_HOSTS_GPC, fetchMap: teFetch, gpc: true });
    assert.equal(rec.result.gpcStatus, "no_signal");
    for (const k of ["advertising", "analytics", "performance", "social_networking"]) assert.equal(cat(rec, k).on, false, k);
    assert.ok(!rec.findings.some((f) => f.code === "loaded_while_off"), "with GPC on, termly.io loaded nothing from the off categories");
    const st = await S.adapters.termly.readState(F.termlyWindow({ gpc: true }));
    assert.equal(st.extra.doNotSell, false);
    assert.ok(!st.categories.some((c) => c.key === "do_not_sell"));
  });

  await test("Termly blocked: 'CMP blocked', and the cookie list still loads from the UUID in the script path", async () => {
    const rec = await record({ win: F.termlyBlockedWindow(), url: TE_URL, hosts: F.TERMLY_HOSTS, fetchMap: teFetch, probes: { [F.TERMLY_SCRIPT]: { page: "fail", ext: "fail" } } });
    assert.equal(rec.cmp.label, "Termly · blocked");
    assert.equal(rec.result.status, "cmp_blocked");
    assert.deepEqual(counts(rec), { necessary: 10, performance: 46, functional: 0, targeting: 6, social: 0, other: 2 });
    assert.equal(cat(rec, "advertising").on, null);
  });

  const CY_URL = "https://www.cookieyes.com/";

  await test("cookieyes.com: CookieYes via SDK, categories and blocked-provider hosts from the running script", async () => {
    const rec = await record({ win: F.cookieyesWindow(), url: CY_URL, hosts: F.CY_HOSTS });
    assert.equal(rec.cmp.label, "CookieYes · via SDK");
    assert.equal(rec.cmp.model, "GDPR");
    assert.deepEqual(counts(rec), { necessary: 8, performance: 33, functional: 14, targeting: 13, social: 0 });
    assert.equal(cat(rec, "analytics").declared.text, "25 items (18 cookies, 7 hosts)");
    const inv = await S.adapters.cookieyes.readInventory(F.cookieyesWindow());
    const hostsOf = (k) => inv.categories.find((c) => c.key === k).hosts.map((h) => h.host);
    assert.ok(hostsOf("analytics").includes("hotjar.com"));
    assert.ok(hostsOf("functional").includes("intercom.io") && hostsOf("functional").includes("widget.intercom.io"), "'host/path|host' alternatives split into hosts");
    assert.ok(hostsOf("functional").includes("linkedin.com"), "leading dot dropped");
    assert.ok(!host(rec, "cdn-cookieyes.com").undeclared, "the CMP's own host is never undeclared");
  });

  await test("cookieyes.com, GPC on: GPC seen but not followed (respectGPC off on their own site)", async () => {
    const rec = await record({ win: F.cookieyesWindow({ gpc: true }), url: CY_URL, hosts: F.CY_HOSTS_GPC, gpc: true });
    assert.equal(rec.result.gpcStatus, "no_signal");
    const st = await S.adapters.cookieyes.readState(F.cookieyesWindow({ gpc: true }));
    assert.equal(st.extra.gpcSeen, true);
    assert.equal(st.extra.respectGPC, false);
    assert.equal(st.gpcApplied, null);
    const blocked = await record({ win: F.cookieyesBlockedWindow(), url: CY_URL, hosts: F.CY_HOSTS, probes: { [F.CY_SCRIPT]: { page: "fail", ext: "fail" } } });
    assert.equal(blocked.cmp.label, "CookieYes · blocked");
    assert.equal(blocked.result.status, "cmp_blocked");
  });

  const TR_URL = "https://transcend.io/";
  const trFetch = { [F.TR_AIRGAP_URL]: F.TR_AIRGAP_TEXT };

  await test("transcend.io, GPC off: Transcend via SDK, rules read from airgap.js text", async () => {
    const rec = await record({ win: F.transcendWindow(), url: TR_URL, hosts: F.TR_HOSTS, fetchMap: trFetch });
    assert.equal(rec.cmp.label, "Transcend · via SDK");
    assert.deepEqual(counts(rec), { necessary: 87, performance: 98, functional: 21, targeting: 126, social: 0 });
    assert.equal(cat(rec, "SaleOfInfo").siteLabel, "Sale of personal information");
    assert.equal(cat(rec, "Advertising").on, true, "'Auto' (no choice made) shows as on");
    assert.equal(host(rec, "connect.facebook.net").matchedBy, "host");
    assert.ok(!evOf(rec, "Transcend GPC"));
  });

  await test("transcend.io, GPC on: privacy signal GPC with SaleOfInfo off is Transcend's own record", async () => {
    const rec = await record({ win: F.transcendWindow({ gpc: true }), url: TR_URL, hosts: F.TR_HOSTS_GPC, fetchMap: trFetch, gpc: true });
    assert.equal(rec.result.gpcStatus, "recorded");
    assert.equal(evOf(rec, "Transcend GPC").value, "applied");
    assert.equal(cat(rec, "SaleOfInfo").on, false);
    assert.equal(cat(rec, "Advertising").on, true, "only purposes set to opt out on GPC change");
    const st = await S.adapters.transcend.readState(F.transcendWindow({ gpc: true }));
    assert.equal(st.extra.privacySignals, "GPC");
    assert.equal(st.extra.gpcPurposes, "SaleOfInfo");
    const w = F.transcendWindow({ gpc: true });
    w.airgap.getConsent = () => ({ purposes: { SaleOfInfo: "Auto" } });
    assert.equal((await S.adapters.transcend.readState(w)).gpcApplied, null, "signal seen but nothing switched off is not a record");
  });

  await test("Transcend: rule extraction skips decoy 'cookies:', fails cleanly on other text", async () => {
    const r = S.adapters.transcend.rulesFrom(F.TR_AIRGAP_TEXT);
    assert.equal(r.cookies.length, F.TR_RULES.cookies.length);
    assert.equal(Object.keys(r.purposeMap).length, Object.keys(F.TR_RULES.purposeMap).length);
    assert.equal(S.adapters.transcend.rulesFrom("var a={purposeMap:{\"x\":[1,}"), null);
    assert.equal(S.adapters.transcend.rulesFrom(null), null);
    const inv = await S.adapters.transcend.readInventory(F.transcendWindow(), async () => "no rules here");
    assert.ok(inv.incomplete);
    const blocked = await record({ win: F.transcendBlockedWindow(), url: TR_URL, hosts: F.TR_HOSTS, probes: { [F.TR_SCRIPT]: { page: "fail", ext: "fail" } } });
    assert.equal(blocked.cmp.label, "Transcend · blocked");
  });

  const IU_URL = "https://www.iubenda.com/en/";
  const iuFetch = { [F.IUB_POLICY_URL]: F.IUB_POLICY };

  await test("iubenda.com, GPC off: iubenda via SDK, cookie policy parsed into purposes, services and cookies", async () => {
    const rec = await record({ win: F.iubendaWindow(), url: IU_URL, hosts: F.IUB_HOSTS, fetchMap: iuFetch, usp: { uspString: "1YN-" } });
    assert.equal(rec.cmp.label, "iubenda · via SDK");
    assert.equal(rec.cmp.jurisdiction, "GDPR, US");
    assert.deepEqual(counts(rec), { necessary: 39, performance: 17, functional: 6, targeting: 116, social: 0 });
    assert.equal(cat(rec, "4").siteLabel, "Measurement");
    const inv = await S.adapters.iubenda.readInventory(F.iubendaWindow(), fetcher(iuFetch));
    const m = inv.categories.find((c) => c.key === "4");
    assert.ok(m.services.some((s) => s.name === "Google Analytics 4" && s.vendor === "Google Ireland Limited"));
    assert.deepEqual(m.cookies.filter((c) => c.name.startsWith("_ga")).map((c) => [c.name, c.rule]), [["_ga", null], ["_ga_*", "_ga_*"]]);
    assert.ok(inv.categories.find((c) => c.key === "1").cookies.some((c) => c.name === "_iubenda_session"), "technical trackers list");
  });

  await test("iubenda.com, GPC on: US opt-outs off but the US Privacy string still says not opted out", async () => {
    const rec = await record({ win: F.iubendaWindow({ gpc: true }), url: IU_URL, hosts: F.IUB_HOSTS_GPC, fetchMap: iuFetch, gpc: true, usp: { uspString: "1YN-" } });
    assert.equal(rec.result.gpcStatus, "mixed", "US opt-outs off against a not-opted-out US Privacy string");
    assert.ok(rec.result.evidence.some((e) => e.source === "iubenda US opt-outs (s, sh, adv)" && e.value === "off, off, off"));
    const st = await S.adapters.iubenda.readState(F.iubendaWindow({ gpc: true }));
    assert.deepEqual(st.extra.usOptOuts, { s: false, sh: false, adv: false });
    assert.equal(st.extra.ccpaApplies, true);
    for (const k of ["s", "sh", "adv"]) assert.equal(st.categories.find((c) => c.key === k).on, false, k);
    assert.equal(st.gpcApplied, null);
    const off = await S.adapters.iubenda.readState(F.iubendaWindow());
    for (const k of ["s", "sh", "adv"]) assert.equal(off.categories.find((c) => c.key === k).on, true, k);
    const blocked = await record({ win: F.iubendaBlockedWindow(), url: IU_URL, hosts: F.IUB_HOSTS, probes: { [F.IUB_CS_SCRIPT]: { page: "fail", ext: "fail" } } });
    assert.equal(blocked.cmp.label, "iubenda · blocked");
    assert.equal(blocked.result.status, "cmp_blocked");
    assert.equal(S.adapters.iubenda.parsePolicy("<h2>No trackers section</h2>"), null);
  });

  await test("background allow-list: the five new inventory sources, and nothing near them", () => {
    const ok = (u) => B.INVENTORY_URLS.some((re) => re.test(u));
    for (const u of [F.KETCH_CONFIG_URL, F.TERMLY_COOKIES_URL, F.TR_AIRGAP_URL, F.IUB_POLICY_URL]) assert.ok(ok(u), u);
    assert.ok(!ok("https://global.ketchcdn.com/web/v3/config/a/b/c/d/e/config.json?x=1"));
    assert.ok(!ok("https://global.ketchcdn.com/web/v3/config/a/b/c/d/config.json"));
    assert.ok(!ok("https://global.ketchcdn.com.evil.com/web/v3/config/a/b/c/d/e/config.json"));
    assert.ok(!ok("https://app.termly.io/api/v1/snippets/websites/not-a-uuid/cookies?lang=en"));
    assert.ok(!ok("https://transcend-cdn.com/cm/9a1b/airgap.js"));
    assert.ok(!ok("https://transcend-cdn.com/cm/e0d8c73f-0369-4ab4-b9ee-fa9922f76842/ui.js"));
    assert.ok(!ok("https://www.iubenda.com/api/privacy-policy/252372/no-markup"));
    assert.ok(!ok("https://www.iubenda.com/api/privacy-policy/1/../../x/cookie-policy/no-markup"));
  });

  await test("background fetch: airgap.js comes back as capped text, JSON sources as JSON", async () => {
    const body = "var a={purposeMap:{}};";
    const bg = loadBackground({
      fetch: async (url) => ({ ok: true, status: 200, url, headers: { get: () => null }, text: async () => body, json: async () => ({ purposes: [] }) }),
    });
    const r = (u) => bg.B.route({ type: "fetchJson", url: u }, { tab: { id: 1, url: "https://transcend.io/" } });
    assert.deepEqual(await r(F.TR_AIRGAP_URL), { ok: true, data: body });
    assert.deepEqual((await r(F.KETCH_CONFIG_URL)).data, { purposes: [] });
    const big = loadBackground({ fetch: async (url) => ({ ok: true, status: 200, url, headers: { get: () => "9000000" }, text: async () => body }) });
    const res = await big.B.route({ type: "fetchJson", url: F.TR_AIRGAP_URL }, { tab: { id: 1, url: "https://transcend.io/" } });
    assert.equal(res.ok, false);
  });

  await test("IAB fallback names iubenda (123) and Ketch (340), the cmpIds their GPP stubs reported", () => {
    assert.equal(A.IAB_CMP_FALLBACK[123], "iubenda");
    assert.equal(A.IAB_CMP_FALLBACK[340], "Ketch");
  });

  // ---- TrustArc, Cookiebot, Usercentrics, Didomi (detection only) ----
  for (const [id, name] of [["trustarc", "TrustArc"], ["cookiebot", "Cookiebot"], ["usercentrics", "Usercentrics"], ["didomi", "Didomi"]]) {
    const c = F.DETECTION_ONLY[id];
    const site = new URL(c.url).hostname.replace(/^www\./, "");
    await test(`${site}: ${name} detected from its script and global; blocked when the script fails`, async () => {
      const rec = await record({ win: F.detectionOnlyWindow(id), url: c.url, hosts: c.hosts });
      assert.equal(rec.cmp.label, `${name} · via SDK`);
      assert.equal(rec.cmp.status, "detected");
      assert.notEqual(rec.result.status, "no_cmp");
      const blocked = await record({ win: F.detectionOnlyWindow(id, { blocked: true }), url: c.url, hosts: c.hosts, probes: { [c.script]: { page: "fail", ext: "fail" } }, gpc: true });
      assert.equal(blocked.cmp.label, `${name} · blocked`);
      assert.equal(blocked.cmp.status, "blocked");
      assert.equal(blocked.result.status, "cmp_blocked");
      const loading = await record({ win: F.detectionOnlyWindow(id, { blocked: true }), url: c.url, hosts: c.hosts, final: false });
      assert.equal(loading.cmp.status, "pending");
    });
  }

  await test("usercentrics.com / cookiebot.com: US Privacy string read as evidence", async () => {
    const uc = F.DETECTION_ONLY.usercentrics;
    const ucRec = await record({ win: F.detectionOnlyWindow("usercentrics"), url: uc.url, hosts: uc.hosts, gpc: true, usp: { uspString: uc.uspString } });
    assert.equal(uc.uspString, "1-N-");
    assert.ok(ucRec.result.evidence.some((e) => e.source === "US Privacy string" && e.value === "1-N-"), JSON.stringify(ucRec.result.evidence));
    assert.equal(ucRec.result.status, "not_recorded", "GPC sent, opt-out flag still N");
    const cb = F.DETECTION_ONLY.cookiebot;
    const cbRec = await record({ win: F.detectionOnlyWindow("cookiebot"), url: cb.url, hosts: cb.hosts, gpc: true, usp: { uspString: cb.uspString } });
    assert.equal(cb.uspString, "1---");
    assert.notEqual(cbRec.result.status, "not_recorded", "'-' means not applicable, not a refusal");
    assert.notEqual(cbRec.result.status, "recorded");
  });

  // ---- datagrail.io with Google Tag Manager blocked (real capture, 2026-12-07) ----
  // GTM adds DataGrail's consent.js, so a blocked GTM leaves no DataGrail tag.
  const DGB = F.DG_GTM_BLOCKED;
  const dgbHosts = () => {
    const h = { ...DGB.hosts };
    h["www.googletagmanager.com"] = { n: h["www.googletagmanager.com"], paths: ["/gtm.js"], failed: 1 };
    return h;
  };
  await test("datagrail.io, GTM blocked: hints name DataGrail, nothing detects it", () => {
    const w = F.datagrailGtmBlockedWindow();
    assert.equal(S.adapters.datagrail.detect(w).found, false);
    assert.deepEqual(S.adapters.datagrail.hints(w), ["a dns-prefetch hint for api.consentjs.datagrail.io", "a link that calls DG_BANNER_API"]);
    assert.deepEqual(S.adapters.datagrail.hints({ document: F.doc([{ src: "https://www.googletagmanager.com/gtm.js" }]) }), []);
  });
  await test("datagrail.io, GTM blocked: 'DataGrail · blocked', never 'No CMP'", async () => {
    const rec = await record({ win: F.datagrailGtmBlockedWindow(), url: DGB.url, hosts: dgbHosts(), gpc: true, failedScripts: DGB.failedScripts });
    assert.equal(rec.cmp.status, "blocked");
    assert.equal(rec.cmp.label, "DataGrail · blocked");
    assert.equal(rec.cmp.name, "DataGrail");
    assert.equal(rec.cmp.expected, true);
    assert.equal(rec.result.status, "cmp_blocked");
    assert.ok(!rec.findings.some((f) => f.code === "no_cmp"), JSON.stringify(rec.findings));
    const f = rec.findings.find((x) => x.code === "cmp_blocked");
    assert.ok(/refers to DataGrail \(a dns-prefetch hint for api\.consentjs\.datagrail\.io; a link that calls DG_BANNER_API\)/.test(f.text), f.text);
    assert.ok(/2 scripts on the page failed to load \(www\.googletagmanager\.com, cdn\.matomo\.cloud\)/.test(f.text), f.text);
  });
  await test("datagrail.io, GTM blocked: GTM's failed request isn't a loaded tracker host", async () => {
    const rec = await record({ win: F.datagrailGtmBlockedWindow(), url: DGB.url, hosts: dgbHosts(), gpc: true, failedScripts: DGB.failedScripts });
    assert.equal(host(rec, "www.googletagmanager.com"), undefined);
    assert.deepEqual(rec.loaded.failed.map((h) => h.host), ["www.googletagmanager.com"]);
    assert.equal(rec.loaded.failed[0].tracker, true);
    assert.equal(rec.loaded.totals.trackers, 0);
    assert.equal(rec.loaded.totals.failed, 1);
    assert.ok(rec.findings.some((x) => x.code === "hosts_failed" && /1 host never loaded .*: www\.googletagmanager\.com\./.test(x.text)), JSON.stringify(rec.findings));
  });
  await test("datagrail.io, GTM blocked: 'checking…' until the last pass", async () => {
    const rec = await record({ win: F.datagrailGtmBlockedWindow(), url: DGB.url, hosts: dgbHosts(), gpc: true, failedScripts: DGB.failedScripts, final: false });
    assert.equal(rec.cmp.status, "pending");
    assert.equal(rec.cmp.label, "Looking for a CMP…");
  });
  await test("hints but no failed script: 'expected, never loaded', not 'No CMP'", async () => {
    const hosts = { ...DGB.hosts, "connect.facebook.net": 1 };
    const rec = await record({ win: F.datagrailGtmBlockedWindow(), url: DGB.url, hosts, gpc: true, failedScripts: [] });
    assert.equal(rec.cmp.status, "not_loaded");
    assert.equal(rec.cmp.label, "DataGrail · expected, never loaded");
    assert.notEqual(rec.result.status, "no_cmp");
    assert.notEqual(rec.result.status, "cmp_blocked");
    assert.ok(rec.findings.some((x) => x.code === "cmp_not_loaded"));
  });
  await test("DataGrail running: hints don't change anything", async () => {
    const rec = await record({ win: F.datagrailWindow(), url: "https://www.datagrail.io/", hosts: F.DG_HOSTS, fetchMap: { [F.DG_METADATA_URL]: F.DG_METADATA } });
    assert.equal(rec.cmp.label, "DataGrail · via SDK");
    assert.equal(rec.cmp.expected, false);
  });
  await test("failed requests: a host is dropped only when every request failed", () => {
    const m = A.matchLoaded(null, F.agg({ "www.example.com": 5, "www.googletagmanager.com": { n: 3, paths: ["/gtm.js"], failed: 1 }, "connect.facebook.net": { n: 2, paths: ["/x"], failed: 2 } }), "www.example.com");
    assert.equal(m.hosts.find((h) => h.host === "www.googletagmanager.com").requests, 2);
    assert.equal(m.hosts.find((h) => h.host === "connect.facebook.net"), undefined);
    assert.deepEqual(m.failed.map((h) => h.host), ["connect.facebook.net"]);
    assert.equal(m.totals.trackers, 1);
    assert.equal(m.totals.requests, 7);
  });
  await test("No CMP: a tracker whose only request failed doesn't count", async () => {
    const bare = { document: F.doc([{ src: "https://www.googletagmanager.com/gtm.js" }]) };
    const hosts = { "www.example.com": 20, "www.googletagmanager.com": { n: 1, paths: ["/gtm.js"], failed: 1 } };
    const rec = await record({ win: bare, url: "https://www.example.com/", hosts, gpc: true, failedScripts: ["https://www.googletagmanager.com/gtm.js"] });
    assert.equal(rec.cmp.status, "none");
    assert.notEqual(rec.result.status, "no_cmp");
  });

  await test("No CMP: only after 15 s, only with trackers, only replaces 'no response'", async () => {
    const bare = { document: F.doc([{ src: "https://www.googletagmanager.com/gtm.js" }]) };
    const hosts = { "www.example.com": 20, "www.googletagmanager.com": 2, "connect.facebook.net": 1 };
    const early = await record({ win: bare, url: "https://www.example.com/", hosts, final: false, gpc: true });
    assert.equal(early.cmp.status, "pending");
    const on = await record({ win: bare, url: "https://www.example.com/", hosts, gpc: true });
    assert.equal(on.cmp.status, "none_trackers");
    assert.equal(on.result.status, "no_cmp");
    const off = await record({ win: bare, url: "https://www.example.com/", hosts, gpc: false });
    assert.equal(off.result.status, "off");
    assert.equal(off.cmp.label, "No CMP");
    const clean = await record({ win: bare, url: "https://www.example.com/", hosts: { "www.example.com": 20, "fonts.googleapis.com": 1 }, gpc: true });
    assert.equal(clean.cmp.status, "none");
    assert.equal(clean.result.status, "no_signal");
  });

  await test("IAB catch-all: cmpId from ping, named script tags", async () => {
    const win = {
      document: F.doc([]),
      __tcfapi: (cmd, v, cb) => cb({ cmpId: 28, cmpVersion: 1, cmpStatus: "loaded", gdprApplies: false }, true),
      __gpp: (cmd, cb) => cb({ cmpId: 28, cmpStatus: "loaded", gppVersion: "1.1" }, true),
    };
    const rec = await record({ win, url: "https://www.example.com/", hosts: {} });
    assert.equal(rec.cmp.label, "OneTrust · via IAB API");
    assert.equal(rec.cmp.iabCmpId, 28);
    const unknown = await record({ win: { document: F.doc([]), __tcfapi: (c, v, cb) => cb({ cmpId: 9999 }, true) }, url: "https://www.example.com/", hosts: {} });
    assert.equal(unknown.cmp.label, "IAB CMP #9999 · via IAB API");
    const ta = { document: F.doc([{ src: "https://consent.trustarc.com/notice?domain=x.com" }]) };
    const blocked = await record({ win: ta, url: "https://www.example.com/", hosts: {}, probes: { "https://consent.trustarc.com/notice?domain=x.com": { page: "fail", ext: "fail" } } });
    assert.equal(blocked.cmp.label, "TrustArc · blocked");
  });

  await test("v0.2 GPC scoring unchanged; state overlay reflects opt-out", async () => {
    const win = F.onetrustWindow({ active: ",1," });
    const cmp = await pageCmp(win);
    const snap = { url: OT_URL, origin: "https://www.onetrust.com", host: "www.onetrust.com", ts: 1, final: true, page: { gpc: true, usp: { uspString: "1YYN" }, gpp: null, cmp }, probes: {}, resources: {}, cookies: { optanon: { isGpcEnabled: "1", groups: { 4: "0" } } } };
    const inventory = await S.adapters.onetrust.readInventory(win);
    const rec = B.buildRecord(snap, null, { ts: 1, adapter: "onetrust", ids: cmp.ids, inventory }, null);
    assert.equal(rec.result.status, "recorded");
    assert.equal(cat(rec, "4").on, false);
    assert.equal(cat(rec, "1").on, true, "always active stays on");
  });

  await test("CSV export: header, one row per category/host/finding, injection-safe", async () => {
    const rec = await record({ win: F.onetrustWindow(), url: OT_URL, hosts: { ...F.OT_HOSTS, "=evil.example": 1 } });
    const lines = A.toCsv(rec).split("\r\n");
    assert.equal(lines[0], A.CSV_COLS.join(","));
    const cats = rec.buckets.reduce((a, b) => a + b.categories.length + (b.present ? 0 : 1), 0);
    assert.equal(lines.length, 1 + cats + rec.loaded.hosts.length + rec.findings.length);
    assert.ok(lines.some((l) => /,category,Targeting\/Advertising,Targeting Cookies,4,on,27 cookies · 9 hosts,/.test(l)), lines.filter((l) => /,category,/.test(l)).join("\n"));
    assert.ok(lines.some((l) => /,host,,,,,,,snap\.licdn\.com,1,,tracker; social; undeclared,/.test(l)), lines.find((l) => /licdn/.test(l)));
    assert.ok(lines.some((l) => l.includes(",'=evil.example,")));
    assert.ok(lines.every((l) => l.startsWith(`${OT_URL},`) || l === lines[0]));
  });

  await test("cookie rules: exact, glob, regex, OneTrust prefix", () => {
    const inv = (source, cookies) => ({ source, categories: [{ key: "M", siteLabel: "Ads", cookies, hosts: [], scripts: [], storage: [], services: [] }] });
    const names = (r) => r.rows.filter((x) => x.categories.length).map((x) => x.name).sort();
    const jar = ["_fbp", "_ga", "_ga_ABC", "a.b", "axb", "_gcl_au", "xbounceClientVisit1"].map((name) => ({ name, status: "new" }));
    assert.deepEqual(names(A.matchCookies(inv("osano", [{ name: "^_fbp$", rule: "^_fbp$" }, { name: "a.b", rule: "a.b" }]), jar, "www.x.com")), ["_fbp", "a.b"]);
    assert.deepEqual(names(A.matchCookies(inv("dg", [{ name: "_ga*", rule: "_ga*" }]), jar, "www.x.com")), ["_ga", "_ga_ABC"]);
    assert.deepEqual(names(A.matchCookies(inv("OneTrust.GetDomainData()", [{ name: "_gcl_au", host: "x.com", rule: null }, { name: "_ga_XYZ", host: "x.com", rule: "_ga_" }]), jar, "www.x.com")), ["_ga_ABC", "_gcl_au"]);
    assert.deepEqual(names(A.matchCookies(inv("OneTrust.GetDomainData()", [{ name: "_fbp", host: "facebook.com", thirdParty: true }]), jar, "www.x.com")), [], "third-party declarations aren't matched against the page's jar");
  });

  await test("onetrust.com, Targeting off: hosts and cookies that still loaded are listed", async () => {
    const jar = [
      { name: "_gcl_aw", status: "new" },
      { name: "_rdt_uuid", status: "present" },
      { name: "_clck", status: "new" },
      { name: "random", status: "new" },
    ];
    const rec = await record({ win: F.onetrustWindow({ active: ",1,2,3," }), url: OT_URL, hosts: F.OT_HOSTS, gpc: true, jar });
    const ol = rec.offLoaded;
    assert.deepEqual(ol.offCategories.map((c) => c.key).sort(), ["4", "5", "6", "7"]);
    const adobe = ol.hosts.find((h) => h.host === "assets.adobedtm.com");
    assert.ok(adobe && adobe.alsoOn.length === 0, "adobedtm is declared only under group 4");
    assert.equal(ol.totals.hosts, ol.hosts.filter((h) => !h.alsoOn.length).length);
    assert.equal(ol.totals.hosts, 11);
    assert.ok(!ol.hosts.some((h) => h.host === "snap.licdn.com"), "undeclared hosts aren't attributed to a category");
    assert.deepEqual(ol.cookies.map((c) => [c.name, c.status]), [["_gcl_aw", "new"], ["_rdt_uuid", "present"]]);
    assert.equal(ol.totals.cookiesNew, 1);
    assert.equal(cat(rec, "4").loadedCookies, 2);
    assert.equal(cat(rec, "2").loadedCookies, 1);
    const f = rec.findings.find((x) => x.code === "loaded_while_off");
    assert.ok(f && f.level === "bad" && /assets\.adobedtm\.com/.test(f.text) && /_gcl_aw/.test(f.text), f && f.text);
    const lines = A.toCsv(rec).split("\r\n");
    assert.ok(lines.some((l) => /,host,.*assets\.adobedtm\.com,.*category off;/.test(l)));
    assert.ok(lines.some((l) => /,cookie,.*category off; set this load,.*,_gcl_aw$/.test(l)), lines.filter((l) => /,cookie,/.test(l)).join("\n"));
  });

  await test("onetrust.com, Targeting on: nothing flagged, no finding", async () => {
    const rec = await otRecord({ jar: [{ name: "_gcl_aw", status: "new" }] });
    assert.ok(!rec.offLoaded.offCategories.some((c) => c.key === "4"));
    assert.equal(rec.offLoaded.totals.hosts + rec.offLoaded.totals.cookies, 0);
    assert.ok(!rec.findings.some((x) => x.code === "loaded_while_off"));
  });

  await test("osano.com, Marketing denied: Osano cookie regexes", async () => {
    const win = F.osanoWindow();
    win.Osano.cm.getConsent = () => ({ ESSENTIAL: "ACCEPT", STORAGE: "ACCEPT", ANALYTICS: "DENY", MARKETING: "DENY", PERSONALIZATION: "DENY", OPT_OUT: "ACCEPT" });
    const jar = [{ name: "_gcl_au", status: "new" }, { name: "li_fat_id", status: "changed" }, { name: "hubspotutk", status: "new" }, { name: "__hs_opt_out", status: "new" }, { name: "_gcl_au_x", status: "new" }];
    const rec = await record({ win, url: OS_URL, hosts: F.OSANO_HOSTS, gpc: true, jar, fetchMap: osFetch });
    const ol = rec.offLoaded;
    assert.deepEqual(ol.offCategories.map((c) => c.key).sort(), ["ANALYTICS", "MARKETING", "PERSONALIZATION"]);
    assert.deepEqual(ol.cookies.map((c) => c.name).sort(), ["_gcl_au", "hubspotutk", "li_fat_id"]);
    assert.ok(!ol.cookies.some((c) => c.name === "__hs_opt_out"), "__hs_opt_out is Essential");
    assert.ok(!ol.cookies.some((c) => c.name === "_gcl_au_x"), "^_gcl_au$ is anchored");
  });

  await test("background fetch allow-list", () => {
    const ok = (u) => B.INVENTORY_URLS.some((re) => re.test(u));
    assert.ok(ok(F.OSANO_DISCLOSURE_URL));
    assert.ok(ok("https://api.consentjs.datagrail.io/a/b/service-metadata.json"));
    assert.ok(!ok("https://example.com/service-metadata.json"));
    assert.ok(!ok("https://api.consentjs.datagrail.io.evil.com/a/b/service-metadata.json"));
    assert.ok(!ok("https://disclosure.api.osano.com/customer/a/config/b?language=en&x=https://evil"));
    assert.ok(!ok("https://192.168.0.1/admin"));
  });

  await test("background fetch allow-list accepts datagrail.io's one-segment service-metadata URL", () => {
    assert.ok(B.INVENTORY_URLS.some((re) => re.test(F.DG_METADATA_URL)), F.DG_METADATA_URL);
  });

  // ---- hardening against hostile pages ----
  await test("page-supplied rules that backtrack badly are refused, real ones still compile", async () => {
    for (const r of ["(a+)+$", "(a|a)*", "(x+x+)+y", "((a)+)+", "(a*)*", "(.*a){20}", "(\\w+\\s?)*$", "(a)\\1", "x".repeat(301)]) assert.equal(A.safeRegExp(r), null, r);
    for (const r of ["^_fbp$", "criteo\\.com", "^(_ga|_gid)$", "(?:foo|bar)\\.js", "a{2,3}b", "[(+*]x"]) assert.ok(A.safeRegExp(r), r);
    for (const r of F.OSANO_DISCLOSURE.map((x) => x.rule).filter(Boolean)) assert.ok(A.safeRegExp(r), r);
    const evil = { source: "x", categories: [{ key: "M", bucket: "targeting", hosts: [], cookies: [{ name: "(a+)+$", rule: "(a+)+$" }], scripts: [{ rule: "(a+)+$" }], storage: [], services: [] }] };
    const t = Date.now();
    A.matchLoaded(evil, { "x.test": { n: 1, types: {}, paths: ["/" + "a".repeat(40) + "!"] } }, "www.example.com");
    A.matchCookies(evil, [{ name: "a".repeat(40) + "!", status: "new" }], "www.example.com");
    assert.ok(Date.now() - t < 100, `took ${Date.now() - t} ms`);
  });

  await test("inventory category keys can't reach Object.prototype; bad inventories aren't cached", async () => {
    const inv = { source: "x", categories: [{ key: "__proto__", bucket: "targeting", hosts: [{ host: "x.test" }], cookies: [], scripts: [], storage: [], services: [] }] };
    const m = A.matchLoaded(inv, { "x.test": { n: 1, types: {}, paths: ["/"] } }, "www.example.com");
    assert.ok(!Object.prototype.hasOwnProperty("hosts") && !Object.prototype.hasOwnProperty("requests"));
    assert.equal(m.perCategory.__proto__.hosts, 1, "kept as an ordinary key");
    const bg = loadBackground({ tabs: { 1: { url: "https://www.example.com/" } } });
    const put = (inventory) => bg.B.route({ type: "inventory", site: "www.example.com", adapter: "osano", ids: {}, inventory }, { tab: { id: 1, url: "https://www.example.com/" } });
    assert.equal((await put(inv)).ok, false);
    assert.equal((await put({ source: "x", categories: [{ key: "M", hosts: [], cookies: [], scripts: [], storage: [], services: [] }] })).ok, true);
    // Shapes that used to pass a looser check and then crash scoring: they are
    // normalised (missing lists empty, bad items dropped, declared rebuilt).
    for (const inventory of [
      { categories: [{ key: "x" }] },
      { categories: [{ key: "x", hosts: [null, 7, { host: 5 }, { host: "ok.test" }], cookies: [], scripts: [], services: [], storage: [] }] },
      { categories: [{ key: "x", hosts: "nope", cookies: [{ name: { toString: null } }], declared: "lots" }] },
    ]) {
      assert.equal((await put(inventory)).ok, true);
      const hit = bg.store["inv:www.example.com"];
      const c = hit.inventory.categories[0];
      assert.ok(Array.isArray(c.hosts) && Array.isArray(c.cookies) && Array.isArray(c.scripts) && Array.isArray(c.services) && Array.isArray(c.storage));
      assert.ok(c.hosts.every((h) => typeof h.host === "string"));
      assert.ok(Number.isFinite(c.declared.count) && typeof c.declared.text === "string");
      const cmp = { adapter: "osano", name: "Osano", found: true, ready: true, via: "SDK", scriptUrl: null, ids: {}, state: null };
      const rec = B.buildRecord({ ...bgSnap("https://www.example.com/", cmp), resources: F.agg({ "ok.test": 1 }) }, null, hit, null);
      assert.ok(rec.buckets, "scores without throwing");
    }
    // A damaged entry already in storage is evicted and asked for again.
    bg.store["inv:www.example.com"] = { ts: Date.now(), adapter: "osano", ids: {}, inventory: { categories: [{ key: "__proto__" }] } };
    const need = await bg.B.route({ type: "inventoryNeeded", site: "www.example.com", adapter: "osano", ids: {} }, { tab: { id: 1, url: "https://www.example.com/" } });
    assert.equal(need.needed, true);
    assert.ok(!("inv:www.example.com" in bg.store));
  });

  await test("snapshot route says when the write was dropped", async () => {
    const a = "https://www.example.com/a";
    const bg = loadBackground({ tabs: {} });
    assert.deepEqual(await bg.B.route({ type: "snapshot", snapshot: bgSnap(a) }, { tab: { id: 1, url: a }, url: a }), { ok: false, dropped: true });
  });

  await test("GPP decoding is bounded: a tiny page-set cookie can't expand into millions of ids", () => {
    for (const bad of ["DBAB9VVVVVVVVg", "DBAB" + "V".repeat(9000)]) assert.throws(() => B.decodeGpp(bad), bad.slice(0, 20));
    const t = Date.now();
    const r = B.evaluate({ page: { gpc: true, usp: null, gpp: null, cmp: null }, cookies: { otGpp: "DBAB9VVVVVVVVg" } }, null);
    assert.ok(Date.now() - t < 100);
    assert.ok(r.evidence.some((e) => e.source === "GPP string" && /couldn't be decoded/.test(e.meaning)));
  });

  await test("GPP: only sections that apply to the visitor are scored", () => {
    const ev = (gpp) => B.evaluate({ page: { gpc: true, usp: null, gpp, cmp: null }, cookies: {} }, null);
    const none = ev({ applicableSections: [-1], signalStatus: "ready", sections: { usca: { SaleOptOut: 1 } } });
    assert.notEqual(none.status, "recorded");
    assert.ok(none.evidence.some((e) => e.source === "GPP applicableSections"));
    const ca = ev({ applicableSections: [8], signalStatus: "ready", sections: { usca: { SaleOptOut: 1 }, usnat: { SaleOptOut: 2 } } });
    assert.equal(ca.status, "recorded", "usnat doesn't apply, so it can't make this mixed");
    assert.ok(ca.evidence.some((e) => e.source === "GPP usnat.SaleOptOut" && /not counted/.test(e.meaning)));
    assert.notEqual(ev({ applicableSections: [8], signalStatus: "not ready", sections: { usca: { SaleOptOut: 1 } } }).status, "recorded");
    assert.equal(ev({ applicableSections: null, sections: { usca: { SaleOptOut: 1 } } }).status, "recorded", "unknown applicability: counted as before");
  });

  await test("OneTrust: host cookies stay third-party; unknown consent isn't 'off'", async () => {
    const inv = await S.adapters.onetrust.readInventory(F.onetrustWindow());
    const c4 = inv.categories.find((c) => c.key === "4");
    const rdt = c4.cookies.find((c) => c.name === "_rdt_uuid" && c.thirdParty === false);
    assert.ok(rdt, "first-party _rdt_uuid stays first-party");
    const hostCookies = c4.cookies.filter((c) => c.host && !/onetrust\.com$/.test(c.host));
    assert.ok(hostCookies.length && hostCookies.every((c) => c.thirdParty), JSON.stringify(hostCookies.filter((c) => !c.thirdParty).slice(0, 3)));
    const dd = F.onetrustDomainData();
    const g4 = dd.Groups.find((g) => g.OptanonGroupId === "4");
    g4.Hosts.push({ HostName: "ads.other.test", DisplayName: "ads.other.test", Cookies: [{ Name: "id", Host: "ads.other.test" }] });
    g4.Cookies.push({ Name: "id", Host: "ads.other.test" });
    const inv2 = await S.adapters.onetrust.readInventory(F.onetrustWindow({ domainData: dd }));
    const m = A.matchCookies(inv2, [{ name: "id", status: "new" }], "www.onetrust.com");
    assert.ok(!m.rows.some((r) => r.name === "id" && r.categories.length), "another site's 'id' cookie doesn't match a first-party 'id'");
    const w = F.onetrustWindow();
    delete w.OnetrustActiveGroups;
    const st = await S.adapters.onetrust.readState(w);
    assert.equal(st.categories.find((c) => c.key === "4").on, null);
    assert.equal(st.categories.find((c) => c.key === "1").on, true, "always active is still on");
    const rec = await record({ win: w, url: "https://www.onetrust.com/", hosts: F.OT_HOSTS, jar: [{ name: "_gcl_aw", status: "new" }] });
    assert.equal(cat(rec, "4").on, null);
    assert.ok(!rec.findings.some((f) => f.code === "loaded_while_off"));
  });

  await test("'Loaded while opted out': cookies already there at page start don't make the finding", async () => {
    const win = F.onetrustWindow({ active: ",1,2,3," });
    const hosts = { "www.onetrust.com": F.OT_HOSTS["www.onetrust.com"] };
    const old = await record({ win, url: "https://www.onetrust.com/", hosts, jar: [{ name: "_rdt_uuid", status: "present" }] });
    assert.equal(old.offLoaded.cookies.length, 1, "still listed");
    assert.ok(!old.findings.some((f) => f.code === "loaded_while_off"));
    const set = await record({ win, url: "https://www.onetrust.com/", hosts, jar: [{ name: "_rdt_uuid", status: "present" }, { name: "_gcl_aw", status: "changed" }] });
    const f = set.findings.find((x) => x.code === "loaded_while_off");
    assert.ok(f && /1 cookie set during this load \(_gcl_aw\)/.test(f.text), f && f.text);
  });

  await test("cached inventory is used only for the same CMP configuration", async () => {
    const win = F.osanoWindow();
    const cmp = await pageCmp(win);
    const inventory = await S.adapters.osano.readInventory(win, fetcher({ [F.OSANO_DISCLOSURE_URL]: F.OSANO_DISCLOSURE }));
    const snap = { url: OS_URL, origin: "https://www.osano.com", host: "www.osano.com", ts: 1, final: true, page: { gpc: false, usp: null, gpp: null, cmp }, probes: {}, resources: F.agg(F.OSANO_HOSTS), cookies: {} };
    const same = B.buildRecord(snap, null, { ts: 1, adapter: "osano", ids: cmp.ids, inventory }, null);
    assert.ok(same.buckets);
    const other = B.buildRecord(snap, null, { ts: 1, adapter: "osano", ids: { ...cmp.ids, configId: "OLD" }, inventory }, null);
    assert.equal(other.buckets, null, "different ids: not this site's current inventory");
  });

  await test("background inventory fetch: failures aren't reused, successes shared 5 s, redirects must stay allowed, requests have deadlines", async () => {
    let calls = 0;
    const opts = [];
    const bg = loadBackground({ fetch: async (url, o) => (calls++, opts.push(o), { ok: false, status: 503, url }) });
    const r = (u) => bg.B.route({ type: "fetchJson", url: u }, { tab: { id: 1, url: "https://www.osano.com/" } });
    assert.equal((await r(F.OSANO_DISCLOSURE_URL)).ok, false);
    await new Promise((res) => setTimeout(res, 0));
    await r(F.OSANO_DISCLOSURE_URL);
    assert.equal(calls, 2, "a failed fetch is retried for real");
    let okCalls = 0;
    const timers = [];
    const okBg = loadBackground({
      fetch: async (url) => (okCalls++, { ok: true, status: 200, url, json: async () => ({ error: "temporary" }) }),
      timer: (fn, ms) => (ms >= 1000 ? timers.push({ fn, ms }) : setTimeout(fn, ms)),
    });
    const r2 = (u) => okBg.B.route({ type: "fetchJson", url: u }, { tab: { id: 1, url: "https://www.osano.com/" } });
    await Promise.all([r2(F.OSANO_DISCLOSURE_URL), r2(F.OSANO_DISCLOSURE_URL)]);
    assert.equal(okCalls, 1, "two requests in flight together share one fetch");
    await r2(F.OSANO_DISCLOSURE_URL);
    assert.equal(okCalls, 1, "a tab asking just after it settles reuses it");
    const share = timers.find((t) => t.ms <= 5000);
    assert.ok(share, "success is shared for at most 5 s");
    share.fn();
    await r2(F.OSANO_DISCLOSURE_URL);
    assert.equal(okCalls, 2, "after the window a settled answer (even a malformed 200) isn't reused");
    assert.ok(opts.every((o) => o.signal), "deadline set");
    const moved = loadBackground({ fetch: async () => ({ ok: true, status: 200, url: "https://evil.example/x.json", json: async () => [] }) });
    const res = await moved.B.route({ type: "fetchJson", url: F.OSANO_DISCLOSURE_URL }, { tab: { id: 1, url: "https://www.osano.com/" } });
    assert.equal(res.ok, false);
    const slow = loadBackground({ fetch: async () => { const e = new Error("t"); e.name = "TimeoutError"; throw e; } });
    const p = await slow.B.route({ type: "probe", url: "https://cdn.cookielaw.org/scripttemplates/otSDKStub.js" }, { tab: { id: 1, url: "https://www.onetrust.com/" }, url: "https://www.onetrust.com/" });
    assert.equal(p.result, null, "a probe that times out is unknown, not blocked");
  });

  await test("content script: script-tag errors, deadlines, inventory reset on route change", () => {
    const src = require("fs").readFileSync(path.join(__dirname, "..", "extension", "content.js"), "utf8");
    assert.ok(/failedScripts\.add\(t\.src\)/.test(src) && /probes\[url\]\.tag = "error"/.test(src), "Safari has the script error signal");
    assert.ok(/gpc\.json", \{[^}]*signal: deadline\(/.test(src), "gpc.json has a deadline");
    assert.ok(/fetch\(url, \{ mode: "no-cors"[^}]*signal: deadline\(/.test(src), "probe has a deadline");
    assert.ok(/resetInventory\(\);\s*passes\(\)/.test(src), "route change resets the inventory state");
    assert.ok(/if \(gen !== invGen\) return;/.test(src) && /gen === invGen && res && res\.ok\) invDone = true/.test(src), "older work can't mark a newer configuration done; done only once stored");
    assert.ok(/if \(id !== invFor\)/.test(src), "a new CMP configuration on the same URL resets too");
    assert.ok(/const p = probes\[t\.src\];\s*if \(p\) \{\s*p\.page = "fail";/.test(src), "a script error after the probe still updates it");
    assert.ok(!/\.slice\(0, 65536\)/.test(src) && /readCapped\(res, 65536\)/.test(src), "gpc.json is size-capped without truncating");
    const ff = require("fs").readFileSync(path.join(__dirname, "..", "firefox", "content.js"), "utf8");
    assert.equal((ff.match(/failedScripts\.add/g) || []).length, 1, "Firefox gets it from extension/, once");
  });

  await test("inventory labels: CMP markup reduced to text; an empty parent label falls back to its key", async () => {
    const bg = loadBackground({ tabs: { 1: { url: "https://www.example.com/" } } });
    const step = 'Step 1: <span style="color:black"><strong>To opt-out of</strong></span> Online Info &amp; <span style="color:black"><strong>sharing</strong></span>&nbsp;click&#x21;';
    const inventory = {
      source: "<b>OneTrust</b>",
      categories: [
        { key: "C0004", siteLabel: "<p>Marketing &lt;Tech&gt;</p>", bucket: "targeting", parent: { key: "SPD_BG", label: step }, hosts: [], cookies: [], scripts: [], storage: [], services: [] },
        { key: "C0020", siteLabel: "Affiliate Marketing", bucket: "other", parent: { key: "BG149", label: "<br>" }, hosts: [], cookies: [], scripts: [], storage: [], services: [] },
      ],
    };
    const res = await bg.B.route({ type: "inventory", site: "www.example.com", adapter: "onetrust", ids: {}, inventory }, { tab: { id: 1, url: "https://www.example.com/" } });
    assert.equal(res.ok, true);
    const saved = bg.store["inv:www.example.com"].inventory;
    assert.equal(saved.source, "OneTrust");
    assert.equal(saved.categories[0].siteLabel, "Marketing <Tech>");
    assert.equal(saved.categories[0].parent.label, "Step 1: To opt-out of Online Info & sharing click!");
    assert.equal(saved.categories[1].parent.label, "BG149");
    const src = require("fs").readFileSync(path.join(__dirname, "..", "extension", "report.js"), "utf8");
    assert.ok(/c\.parent\.label !== c\.parent\.key/.test(src), "report omits a parent label that only repeats the key");
  });

  await test("CSV: tab- and space-prefixed formulas are neutralised", async () => {
    // Category labels come from the page's CMP data.
    const dd = F.onetrustDomainData();
    dd.Groups.find((g) => g.OptanonGroupId === "2").GroupName = "\t=1+1";
    dd.Groups.find((g) => g.OptanonGroupId === "3").GroupName = " =2+2";
    const rec = await record({ win: F.onetrustWindow({ domainData: dd }), url: OT_URL, hosts: {} });
    const labels = rec.buckets.flatMap((b) => (b.categories || []).map((c) => c.siteLabel));
    assert.ok(labels.includes("=1+1") && labels.includes("=2+2"), "the inventory trims label whitespace");
    let csv = A.toCsv(rec);
    assert.ok(!/,=1\+1/.test(csv) && /'=1\+1/.test(csv), "trimmed formula still escaped");
    // The CSV writer itself must still catch whitespace-prefixed formulas.
    const cats = rec.buckets.flatMap((b) => b.categories || []);
    cats.find((c) => c.siteLabel === "=1+1").siteLabel = "\t=1+1";
    cats.find((c) => c.siteLabel === "=2+2").siteLabel = " =2+2";
    csv = A.toCsv(rec);
    assert.ok(!/,\t=1\+1/.test(csv) && /'\t=1\+1/.test(csv), "tab");
    assert.ok(/' =2\+2/.test(csv), "leading space");
  });

  await test("URL script rules use the scheme the resource actually loaded with", () => {
    const inv = { source: "x", categories: [{ key: "M", bucket: "targeting", hosts: [], cookies: [], scripts: [{ rule: "^https://x\\.test/a\\.js" }], storage: [], services: [] }] };
    const one = (urls, paths = ["/a.js"]) => A.matchLoaded(inv, { "x.test": { n: 1, types: {}, paths, urls } }, "www.example.com").hosts[0].matchedBy;
    assert.equal(one(["https://x.test/a.js"]), "script rule");
    assert.equal(one(["http://x.test/a.js"]), null, "an https rule doesn't match an http load");
    assert.equal(one(undefined), "script rule", "older snapshots: https assumed");
    const mixed = { source: "x", categories: [{ key: "M", bucket: "targeting", hosts: [], cookies: [], scripts: [{ rule: "^http://cdn\\.example\\.net/secure\\.js$" }], storage: [], services: [] }] };
    const agg = { "cdn.example.net": { n: 2, types: {}, paths: ["/plain.js", "/secure.js"], urls: ["http://cdn.example.net/plain.js", "https://cdn.example.net/secure.js"] } };
    assert.equal(A.matchLoaded(mixed, agg, "www.example.com").hosts[0].matchedBy, null, "scheme and path are not recombined");
  });

  await test("IAB readiness belongs to the API function that answered", () => {
    const win = { document: F.doc([]), __tcfapi: (c, v, cb) => cb({ cmpStatus: "loaded", cmpId: 28 }, true) };
    assert.equal(S.adapters.iab.detect(win).ready, true);
    win.__tcfapi = () => {}; // replaced by a stub that queues and never answers
    assert.equal(S.adapters.iab.detect(win).ready, false);
    delete win.__tcfapi;
    S.adapters.iab.detect(win);
    let late;
    win.__tcfapi = (c, v, cb) => (late = cb);
    assert.equal(S.adapters.iab.detect(win).ready, false);
    const old = late;
    win.__tcfapi = () => {};
    S.adapters.iab.detect(win);
    old({ cmpStatus: "loaded", cmpId: 28 });
    assert.equal(S.adapters.iab.detect(win).ready, false, "an answer from a function no longer installed is ignored");
  });

  await test("gpc.json: an oversized answer is inconclusive, so the background checks it too", async () => {
    const calls = [];
    const a = "https://www.example.com/";
    const bg = loadBackground({ tabs: { 1: { url: a } }, fetch: async (url) => (calls.push(url), { ok: true, status: 200, headers: { get: () => null }, text: async () => '{"gpc":true}' }) });
    const snap = { ...bgSnap(a), gpcJsonPage: { status: 200, gpc: null, note: "larger than 64 KB, not read", inconclusive: true, via: "page" } };
    await bg.B.route({ type: "snapshot", snapshot: snap }, { tab: { id: 1, url: a }, url: a });
    assert.ok(calls.some((u) => /gpc\.json$/.test(u)), "background fetched it itself");
    assert.equal(bg.store["tab:1"].gpcJson.gpc, true);
    const big = loadBackground({ tabs: { 1: { url: a } }, fetch: async () => ({ ok: true, status: 200, headers: { get: () => "999999" }, text: async () => "x" }) });
    await big.B.route({ type: "snapshot", snapshot: snap }, { tab: { id: 1, url: a }, url: a });
    assert.equal(big.store["tab:1"].gpcJson.gpc, null);
  });

  await test("report counts only cookies set during this load as loaded while off", async () => {
    const rec = await record({ win: F.onetrustWindow({ active: ",1,2,3," }), url: OT_URL, hosts: {}, jar: [{ name: "_rdt_uuid", status: "present" }, { name: "_gcl_aw", status: "new" }] });
    assert.equal(cat(rec, "4").loadedCookies, 2);
    assert.equal(cat(rec, "4").setCookies, 1);
    const src = require("fs").readFileSync(path.join(__dirname, "..", "extension", "report.js"), "utf8");
    assert.ok(/const strict = ol\.totals\.hosts \+ ol\.totals\.cookiesNew;/.test(src));
    assert.ok(/c\.setCookies == null \? c\.loadedCookies : c\.setCookies/.test(src));
  });

  await test("one rule budget per record: checked before every test, shared by hosts and cookies, capped patterns reported", async () => {
    assert.equal(A.safeRegExp("a*" + "a{16}".repeat(13) + "b"), null, "fixed repeats count toward the pattern's weight");
    const slow = { source: "x", categories: [{ key: "M", bucket: "targeting", hosts: [], scripts: [], cookies: Array.from({ length: 500 }, () => ({ name: "z", rule: "a*a{16}a{16}a{16}a{16}b" })) }] };
    let t = Date.now();
    const m = A.matchCookies(slow, [{ name: "a".repeat(300), status: "new" }, { name: "a".repeat(299), status: "new" }], "www.x.com");
    assert.ok(Date.now() - t < 500, `took ${Date.now() - t} ms`);
    assert.equal(m.rulesStopped, true);
    const hosts = {};
    for (let i = 0; i < 300; i++) hosts[`h${i}.test`] = { n: 1, types: {}, paths: ["/" + "a".repeat(119)], urls: [`https://h${i}.test/` + "a".repeat(119)] };
    const many = { source: "x", categories: [{ key: "M", bucket: "targeting", hosts: [], cookies: [], scripts: Array.from({ length: 2000 }, (_, i) => ({ rule: `a*a{15}a{15}a{15}${i}$` })) }] };
    const b = A.ruleBudget();
    t = Date.now();
    const ml = A.matchLoaded(many, hosts, "www.x.com", b);
    A.matchCookies(slow, [{ name: "a".repeat(300), status: "new" }], "www.x.com", b);
    assert.ok(Date.now() - t < 600, `shared budget took ${Date.now() - t} ms`);
    assert.ok(b.capped && b.stopped && ml.rulesStopped);
    assert.equal(ml.hosts.filter((h) => h.undeclared).length, 0, "hosts whose rules weren't all tried aren't called undeclared");
  });

  await test("the pattern cap never drops plain cookie names, and a cut-short match is reported", async () => {
    const names = { source: "x", categories: [{ key: "M", bucket: "targeting", hosts: [], scripts: [], cookies: Array.from({ length: 600 }, (_, i) => ({ name: `cookie${i}` })) }] };
    const m = A.matchCookies(names, [{ name: "cookie599", status: "new" }], "www.x.com");
    assert.deepEqual(m.rows[0].categories, ["M"]);
    assert.equal(m.rulesStopped, false);
    const pats = { source: "x", categories: [{ key: "M", bucket: "targeting", hosts: [], scripts: [], cookies: Array.from({ length: 600 }, (_, i) => ({ name: `^p${i}$` })) }] };
    assert.equal(A.matchCookies(pats, [{ name: "p1", status: "new" }], "www.x.com").rulesStopped, true, "past 500 patterns: capped, and said so");
    const win = F.osanoWindow();
    const cmp = await pageCmp(win);
    const inventory = { source: "x", categories: [{ key: "MARKETING", bucket: "targeting", siteLabel: "M", hosts: [], cookies: [], storage: [], services: [], scripts: Array.from({ length: 600 }, (_, i) => ({ rule: `^nomatch${i}\\.test/` })), declared: { count: 600, text: "600" } }] };
    const rec = B.buildRecord({ url: OS_URL, origin: "https://www.osano.com", host: "www.osano.com", ts: 1, final: true, page: { gpc: false, usp: null, gpp: null, cmp }, probes: {}, resources: F.agg({ "ad.doubleclick.net": 1 }), cookies: {} }, null, { ts: 1, adapter: "osano", ids: cmp.ids, inventory }, null);
    assert.ok(rec.findings.some((f) => f.code === "rules_stopped"));
    assert.ok(!rec.loaded.hosts.find((h) => h.host === "ad.doubleclick.net").undeclared, "not called undeclared when rules were skipped");
  });

  await test("a cached inventory is returned and stored in its clean shape", async () => {
    const a = "https://www.example.com/";
    const bg = loadBackground({ tabs: { 1: { url: a } } });
    bg.store["inv:www.example.com"] = { ts: Date.now(), adapter: "osano", ids: {}, inventory: { categories: [{ key: "ads" }] } };
    const need = await bg.B.route({ type: "inventoryNeeded", site: "www.example.com", adapter: "osano", ids: {} }, { tab: { id: 1, url: a } });
    assert.equal(need.needed, false);
    const c = bg.store["inv:www.example.com"].inventory.categories[0];
    for (const k of ["services", "hosts", "scripts", "cookies", "storage"]) assert.ok(Array.isArray(c[k]), k);
    const src = require("fs").readFileSync(path.join(__dirname, "..", "extension", "report.js"), "utf8");
    assert.ok(/for \(const s of list\(cat\.services\)\)/.test(src) && /list\(cat\.storage\)/.test(src), "report guards each list");
  });

  await test("content script: an older configuration's request doesn't block the new one", () => {
    const src = require("fs").readFileSync(path.join(__dirname, "..", "extension", "content.js"), "utf8");
    assert.ok(/invBusy === invGen/.test(src) && /invBusy = gen;/.test(src) && /if \(invBusy === gen\) invBusy = null;/.test(src));
  });

  await test("full-URL rules see only URLs that loaded, not an invented root", () => {
    const inv = (rule) => ({ source: "x", categories: [{ key: "M", bucket: "targeting", hosts: [], cookies: [], scripts: [{ rule }], storage: [], services: [] }] });
    const agg = { "tracker.example": { n: 1, types: {}, paths: ["/collect"], urls: ["https://tracker.example/collect"] } };
    assert.equal(A.matchLoaded(inv("^https://tracker[.]example/$"), agg, "www.x.com").hosts[0].matchedBy, null);
    assert.equal(A.matchLoaded(inv("^https://tracker[.]example/collect$"), agg, "www.x.com").hosts[0].matchedBy, "script rule");
    assert.equal(A.matchLoaded(inv("tracker\\.example"), agg, "www.x.com").hosts[0].matchedBy, "script rule", "host rules still match");
  });

  await test("snapshot is stored only while the tab still shows that page", async () => {
    const a = "https://www.example.com/a";
    const bg = loadBackground({ tabs: { 1: { url: a } } });
    const sender = (id) => ({ tab: { id, url: a }, url: a });
    assert.equal((await bg.B.route({ type: "snapshot", snapshot: bgSnap(a) }, sender(1))).ok, true);
    assert.equal(bg.store["tab:1"].url, a);
    delete bg.store["tab:1"];
    bg.tabs[1].url = "https://www.example.com/b";
    await bg.B.route({ type: "snapshot", snapshot: bgSnap(a) }, sender(1));
    assert.ok(!("tab:1" in bg.store), "tab moved to another page: write dropped");
    await bg.B.route({ type: "snapshot", snapshot: bgSnap(a) }, sender(2));
    assert.ok(!("tab:2" in bg.store), "tab closed: write dropped");
  });

  await test("inventory re-score is dropped once the tab has moved on", async () => {
    const a = "https://www.example.com/a";
    const cmp = { adapter: "osano", name: "Osano", found: true, ready: true, via: "SDK", scriptUrl: null, ids: {}, state: null };
    const inventory = { source: "test", unit: "items", note: null, categories: [] };
    const msg = { type: "inventory", site: "www.example.com", adapter: "osano", ids: {}, inventory };
    const sender = { tab: { id: 1, url: a }, url: a };
    const bg = loadBackground({ tabs: { 1: { url: a } } });
    await bg.B.route({ type: "snapshot", snapshot: bgSnap(a, cmp) }, sender);
    assert.equal(bg.store["tab:1"].cmp.inventory, null);
    assert.equal((await bg.B.route(msg, sender)).ok, true);
    assert.ok(bg.store["tab:1"].cmp.inventory, "same page: re-scored with the inventory");
    const moved = loadBackground({ tabs: { 1: { url: a } } });
    await moved.B.route({ type: "snapshot", snapshot: bgSnap(a, cmp) }, sender);
    moved.tabs[1].url = "https://www.example.com/b";
    await moved.B.route(msg, sender);
    assert.equal(moved.store["tab:1"].cmp.inventory, null, "moved: old record not rewritten");
  });

  await test("probe route refuses page-supplied URLs outside CMP hosts and the page's site", async () => {
    const calls = [];
    const bg = loadBackground({ fetch: async (url, opts) => (calls.push({ url, opts }), { ok: true }) });
    const page = "https://www.onetrust.com/products/";
    const probe = (url, from = page) => bg.B.route({ type: "probe", url }, { tab: { id: 1, url: from }, url: from });
    const rejected = [
      "http://127.0.0.1:8080/admin?x=1",
      "https://127.0.0.1/",
      "https://2130706433/",
      "https://0x7f.1/",
      "https://0.0.0.0/",
      "https://10.0.0.1/",
      "https://172.16.5.4/",
      "https://192.168.1.1/",
      "https://169.254.169.254/latest/meta-data/",
      "https://[::1]/",
      "https://[fd00::1]/",
      "https://[fe80::1]/",
      "https://[::ffff:127.0.0.1]/",
      "https://localhost/x.js",
      "https://localhost./x.js",
      "https://printer.local/x.js",
      "https://intranet/x.js",
      "http://cdn.cookielaw.org/scripttemplates/otSDKStub.js",
      "https://example.com/x.js",
      "https://cookielaw.org.example.com/x.js",
      "https://user:pw@cdn.cookielaw.org/x.js",
      "file:///etc/hosts",
      "not a url",
      42,
    ];
    for (const url of rejected) assert.equal((await probe(url)).result, null, `should reject ${url}`);
    assert.equal(calls.length, 0, `fetched: ${calls.map((c) => c.url).join(", ")}`);
    const allowed = [
      "https://cdn.cookielaw.org/scripttemplates/otSDKStub.js",
      "https://cmp.osano.com/abc/def/osano.js",
      "https://consentjs.datagrail.io/x/y/consent.js",
      "https://consent.trustarc.com/notice?domain=x.com",
      "https://static.onetrust.com/own.js",
    ];
    for (const url of allowed) assert.equal((await probe(url)).result, "ok", `should allow ${url}`);
    assert.equal(calls.length, allowed.length);
    assert.ok(calls.every((c) => c.opts.redirect === "error" && c.opts.credentials === "omit"));
    assert.equal((await probe("http://www.example.com/cmp.js", "http://www.example.com/")).result, "ok", "http page may probe its own http script");
    assert.equal((await probe("https://cdn.example.com/cmp.js", "https://www.example.com/")).result, "ok", "page's own registrable domain");
    const failing = loadBackground({ fetch: async () => { throw new TypeError("redirect"); } });
    assert.equal((await failing.B.route({ type: "probe", url: allowed[0] }, { tab: { id: 1, url: page }, url: page })).result, "fail");
  });

  await test("inventory fetch failure is marked incomplete and not cached", async () => {
    const fail = async () => {
      throw new Error("HTTP 503");
    };
    const osanoWin = { document: F.doc([{ src: "https://cmp.osano.com/abc/def/osano.js" }]) };
    const os = await S.adapters.osano.readInventory(osanoWin, fail);
    assert.equal(os.incomplete, true);
    assert.ok(/Couldn't load/.test(os.note));
    const odd = await S.adapters.osano.readInventory(osanoWin, async () => ({ not: "a list" }));
    assert.equal(odd.incomplete, true);
    const fine = await S.adapters.osano.readInventory(osanoWin, async () => []);
    assert.ok(!fine.incomplete);
    const dgWin = {
      document: F.doc([]),
      DG_BANNER_API: { getCategories: () => [], config: () => ({ trackingDetailsUrl: "https://api.consentjs.datagrail.io/a/b/service-metadata.json" }) },
    };
    const dg = await S.adapters.datagrail.readInventory(dgWin, fail);
    assert.equal(dg.incomplete, true);
    assert.ok(!(await S.adapters.datagrail.readInventory(dgWin, async () => ({ consent_services: [] }))).incomplete);
    assert.equal((await S.adapters.datagrail.readInventory(dgWin, async () => ({}))).incomplete, true, "no consent_services list");
    assert.equal((await S.adapters.datagrail.readInventory(dgWin, async () => ({ error: "temporarily unavailable" }))).incomplete, true);
    const noUrl = { document: F.doc([]), DG_BANNER_API: { getCategories: () => [], config: () => ({ dgCustomerId: "c" }) } };
    assert.equal((await S.adapters.datagrail.readInventory(noUrl, async () => ({ consent_services: [] }))).incomplete, true, "no metadata URL yet: not cached as complete");
    const bg = loadBackground({ tabs: { 1: { url: "https://www.osano.com/" } } });
    const res = await bg.B.route({ type: "inventory", site: "www.osano.com", adapter: "osano", ids: {}, inventory: os }, { tab: { id: 1, url: "https://www.osano.com/" } });
    assert.equal(res.ok, false);
    assert.ok(!Object.keys(bg.store).some((k) => k.startsWith("inv:")), "nothing cached");
  });

  await test("DataGrail GPC acknowledgment and its US Privacy string count as evidence", () => {
    const state = (extra, gpcApplied) => ({ categories: [], jurisdiction: null, model: null, gpcApplied, extra });
    const snap = (st, page = {}) => ({ page: { gpc: true, usp: null, gpp: null, cmp: { adapter: "datagrail", name: "DataGrail", state: st }, ...page }, cookies: {} });
    const applied = B.evaluate(snap(state({ usp: null, action: "GPC" }, true)), null);
    assert.equal(applied.status, "recorded");
    assert.ok(applied.evidence.some((e) => e.source === "DataGrail GPC" && e.value === "applied"));
    const uspOnly = B.evaluate(snap(state({ usp: "1YYN", action: null }, null)), null);
    assert.equal(uspOnly.status, "recorded");
    assert.ok(uspOnly.evidence.some((e) => e.source === "US Privacy string (DataGrail)" && e.value === "1YYN"));
    const conflict = B.evaluate(snap(state({ usp: "1YYN" }, true), { usp: { uspString: "1YYN" } }), null);
    assert.ok(conflict.evidence.some((e) => e.source === "US Privacy string"), "page's own string wins over the CMP's");
    assert.ok(!conflict.evidence.some((e) => e.source === "US Privacy string (DataGrail)"));
    const mixed = B.evaluate(snap(state({ usp: null }, true), { usp: { uspString: "1NNN" } }), null);
    assert.equal(mixed.status, "mixed");
    assert.equal(B.evaluate(snap(state({ usp: null, action: null }, null)), null).status, "no_signal");
  });

  await test("iubenda's US opt-outs only turn 'not recorded' into 'mixed'", () => {
    const off = { s: false, sh: false, adv: false };
    const ev = (usOptOuts, usp, { ccpaApplies = true, adapter = "iubenda", gpc = true } = {}) =>
      B.evaluate({
        page: {
          gpc, usp: usp ? { uspString: usp } : null, gpp: null,
          cmp: { adapter, name: "iubenda", state: { categories: [], jurisdiction: null, model: null, gpcApplied: null, extra: { usOptOuts, ccpaApplies } } },
        },
        cookies: {},
      }, null);
    assert.equal(ev(off, "1YN-").status, "mixed");
    assert.equal(ev(off, "1YY-").status, "recorded");
    assert.equal(ev(off, null).status, "no_signal", "never an opt-out record on its own");
    assert.equal(ev({ s: false, sh: true, adv: false }, "1YN-").status, "not_recorded", "all three must be off");
    assert.equal(ev(off, "1YN-", { ccpaApplies: false }).status, "not_recorded", "US rules don't apply");
    assert.equal(ev(off, "1YN-", { adapter: "termly" }).status, "not_recorded", "iubenda only");
    assert.equal(ev({ s: "false", sh: 0, adv: null }, "1YN-").status, "not_recorded", "non-boolean values ignored");
    assert.ok(!ev({ s: "false", sh: 0, adv: null }, "1YN-").evidence.some((e) => /iubenda/.test(e.source)));
    assert.equal(ev(off, "1YN-", { gpc: false }).status, "off");
    const onRow = ev({ s: true, sh: true, adv: true }, "1YN-").evidence.find((e) => /iubenda/.test(e.source));
    assert.equal(onRow.value, "on, on, on");
  });

  await test("IAB stub is not a ready CMP; a known script behind it is probed and reported blocked", async () => {
    const stubTcf = (cmd, v, cb) => cb({ gdprApplies: undefined, cmpLoaded: false, cmpStatus: "stub", apiVersion: "2.0" }, true);
    const stubGpp = (cmd, cb) => {
      const d = { gppVersion: "1.1", cmpStatus: "stub", signalStatus: "not ready", cmpId: 0 };
      if (cb) cb(d, true);
      return d;
    };
    const src = "https://consent.trustarc.com/notice?domain=trustarc.com";
    const win = { document: F.doc([{ src }]), __tcfapi: stubTcf, __gpp: stubGpp };
    const d = S.adapters.iab.detect(win);
    assert.equal(d.found, true);
    assert.equal(d.ready, false);
    assert.equal(d.scriptUrl, src);
    const rec = await record({ win, url: "https://www.trustarc.com/", hosts: {}, probes: { [src]: { page: "fail", ext: "fail" } } });
    assert.equal(rec.cmp.label, "TrustArc · blocked");
    assert.equal(rec.result.status, "cmp_blocked");
    const bare = { document: F.doc([]), __tcfapi: stubTcf };
    assert.equal(S.adapters.iab.detect(bare).ready, false, "stub with no known script");
    let status = "stub";
    const later = { document: F.doc([]), __tcfapi: (c, v, cb) => cb({ cmpId: 28, cmpStatus: status }, true) };
    assert.equal(S.adapters.iab.detect(later).ready, false);
    status = "loaded";
    assert.equal(S.adapters.iab.detect(later).ready, true, "ready once ping reports loaded");
    let answer;
    const async = { document: F.doc([]), __gpp: (c, cb) => (answer = () => cb({ cmpId: 5, cmpStatus: "loaded", signalStatus: "ready" }, true)) };
    assert.equal(S.adapters.iab.detect(async).ready, false, "no answer yet");
    answer();
    assert.equal(S.adapters.iab.detect(async).ready, true, "late ping answer counts on the next pass");
    const sdk = { document: F.doc([{ src }]), __tcfapi: stubTcf, truste: { eu: {} } };
    assert.equal(S.adapters.iab.detect(sdk).ready, true, "vendor global counts as ready");
    const empty = { document: F.doc([{ src }]), __tcfapi: stubTcf, truste: {} };
    assert.equal(S.adapters.iab.detect(empty).ready, false, "an empty vendor object is not a running SDK");
    let st = "loaded";
    const swap = { document: F.doc([]), __gpp: (c, cb) => cb({ cmpId: 5, cmpStatus: st, signalStatus: st === "loaded" ? "ready" : "not ready" }, true) };
    assert.equal(S.adapters.iab.detect(swap).ready, true);
    st = "stub";
    assert.equal(S.adapters.iab.detect(swap).ready, false, "readiness follows the latest ping");
  });

  await test("gpc.json is fetched without cookies or referrer", () => {
    const src = require("fs").readFileSync(path.join(__dirname, "..", "extension", "content.js"), "utf8");
    const call = src.match(/fetch\("\/\.well-known\/gpc\.json",\s*\{[^}]*\}/);
    assert.ok(call, "gpc.json fetch not found");
    assert.ok(/credentials:\s*"omit"/.test(call[0]) && /referrerPolicy:\s*"no-referrer"/.test(call[0]), call[0]);
  });

  await test("toolbar icon for every status, and every icon file exists", () => {
    const fs = require("fs");
    const root = path.join(__dirname, "..", "extension");
    for (const status of Object.keys(B.STATUS)) {
      assert.ok(B.ICON_STATE[status], `no icon state for ${status}`);
      for (const p of Object.values(B.iconPaths(B.ICON_STATE[status])))
        assert.ok(fs.existsSync(path.join(root, p)), `missing ${p}`);
    }
    const m = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));
    for (const p of [...Object.values(m.icons), ...Object.values(m.action.default_icon)])
      assert.ok(fs.existsSync(path.join(root, p)), `missing ${p}`);
  });

  // ---------------- GPC hidden from the page ----------------
  // page.gpc: what page.js read; gpcIsolated: what content.js read in its own world.
  const NATIVE = { proto: "native getter", own: "none" };
  const UBO = { proto: "script getter", own: "script getter" }; // set-constant on both owners
  const gpcSnap = (pageGpc, iso, descriptor = NATIVE, cmp = null) => {
    const s = bgSnap("https://www.example.com/", cmp);
    s.page = { ...s.page, gpc: pageGpc, gpcDescriptor: descriptor };
    // Opt-out signals that must not be judged while GPC is hidden.
    s.cookies = { usprivacy: "1YNN" };
    if (iso !== undefined) s.gpcIsolated = iso;
    return s;
  };

  await test("GPC hidden: browser true, page false (uBO set-constant) -> 'hidden', CMP not judged, gpcSent true", () => {
    const rec = B.buildRecord(gpcSnap(false, { present: true, value: true }, UBO), { status: 404, gpc: null }, null, null);
    assert.equal(rec.result.status, "hidden");
    assert.equal(rec.gpcStatus, "hidden");
    assert.equal(rec.result.label, "GPC hidden from page");
    assert.equal(rec.result.summary, B.STATUS.hidden.summary);
    assert.ok(/another extension or script replaced the page's navigator\.globalPrivacyControl/.test(rec.result.summary));
    assert.ok(/Sec-GPC/.test(rec.result.summary), "summary says the header can't be checked");
    assert.equal(rec.gpcSent, true, "the browser did send GPC");
    assert.equal(rec.gpcPage, false);
    const ev = Object.fromEntries(rec.result.evidence.map((e) => [e.source, e.value]));
    assert.equal(ev["navigator.globalPrivacyControl (page)"], "false");
    assert.equal(ev["navigator.globalPrivacyControl (browser)"], "true");
    assert.ok(/script/.test(ev["Page property definition"]));
    assert.equal(ev["Sec-GPC request header"], "not checked");
    assert.ok(!rec.result.evidence.some((e) => /US Privacy/.test(e.source)), "consent signals not evaluated");
    assert.equal(rec.findings[0].code, "gpc_hidden");
    assert.equal(B.ICON_STATE.hidden, "unknown");
    // Quoted cells can hold commas (the finding's text).
    const cells = (line) => [...line.matchAll(/("(?:[^"]|"")*"|[^,]*)(,|$)/g)].map((m) => m[1]).slice(0, A.CSV_COLS.length);
    const csv = A.toCsv(rec).split("\r\n");
    const cols = csv[0].split(",");
    assert.equal(cols.indexOf("gpc_page"), cols.indexOf("gpc_sent") + 1);
    const row = cells(csv[1]);
    assert.equal(row[cols.indexOf("row_type")], "finding");
    assert.equal(row[cols.indexOf("gpc_sent")], "yes");
    assert.equal(row[cols.indexOf("gpc_status")], "hidden");
    assert.equal(row[cols.indexOf("gpc_page")], "no");
  });

  await test("GPC hidden: page undefined counts too; a blocked CMP doesn't override 'hidden'", () => {
    const r = B.evaluate(gpcSnap(null, { present: true, value: true }, { proto: "native getter", own: "value" }), null);
    assert.equal(r.status, "hidden");
    assert.equal(A.overallStatus("hidden", "blocked"), "hidden");
    assert.equal(A.overallStatus("hidden", "none_trackers"), "hidden");
  });

  await test("GPC hidden fallback: no isolated value, page property replaced -> 'hidden', unconfirmed, gpcSent unknown", () => {
    const rec = B.buildRecord(gpcSnap(false, { present: false, value: null }, UBO), null, null, null);
    assert.equal(rec.result.status, "hidden");
    assert.equal(rec.gpcSent, null);
    assert.ok(/couldn't read the browser's own GPC setting/.test(rec.result.summary), rec.result.summary);
    assert.equal(rec.result.evidence.find((e) => e.source === "navigator.globalPrivacyControl (browser)").value, "not readable");
    // Older snapshots (no gpcIsolated) behave the same way.
    assert.equal(B.evaluate(gpcSnap(false, undefined, UBO), null).status, "hidden");
  });

  await test("GPC normal cases unchanged: on, off, off with built-in getter, and page-only GPC from another extension", () => {
    const on = B.buildRecord(gpcSnap(true, { present: true, value: true }), null, null, null);
    assert.notEqual(on.gpcStatus, "hidden");
    assert.equal(on.gpcStatus, "not_recorded", "1YNN still judged when GPC is visible");
    assert.equal(on.gpcSent, true);
    assert.deepEqual(on.result.evidence[0], { source: "navigator.globalPrivacyControl", value: "true", meaning: "Sent" });
    const off = B.buildRecord(gpcSnap(false, { present: true, value: false }), null, null, null);
    assert.equal(off.result.status, "off");
    assert.equal(off.gpcSent, false);
    assert.deepEqual(off.result.evidence[0], { source: "navigator.globalPrivacyControl", value: "false", meaning: "Not sent" });
    // Browser without the property in either world, nothing replaced.
    const none = B.buildRecord(gpcSnap(null, { present: false, value: null }, { proto: "none", own: "none" }), null, null, null);
    assert.equal(none.result.status, "off");
    assert.equal(none.gpcSent, null);
    // A GPC extension that sets it in the page (and sends the header itself) while the browser setting is off.
    const pageOnly = B.buildRecord(gpcSnap(true, { present: true, value: false }, { proto: "native getter", own: "value" }), null, null, null);
    assert.equal(pageOnly.gpcStatus, "not_recorded");
    assert.equal(pageOnly.gpcSent, true);
    // Snapshots from before this change: no gpcIsolated, no descriptor.
    const old = bgSnap("https://www.example.com/");
    assert.equal(B.buildRecord(old, null, null, null).gpcSent, true);
    old.page.gpc = false;
    assert.equal(B.buildRecord(old, null, null, null).result.status, "off");
  });


  // ---------------- Google Consent Mode ----------------
  await test("Consent Mode from each vendor site's own capture, GPC on and off (dataLayer first, google_tag_data only when it has nothing)", () => {
    const line = (site, gpc) => {
      const cm = A.consentMode(F.cmRaw(site, { gpc }));
      return cm ? `${cm.source}: ${cm.line}` : "none";
    };
    const want = {
      cookiebot: ["dataLayer: ads denied, analytics denied (updated)", "dataLayer: ads granted, analytics granted (updated)"],
      cookieyes: ["dataLayer: ads denied, analytics denied (updated)", "dataLayer: ads denied, analytics denied (updated)"],
      datagrail: ["google_tag_data: ads denied, analytics denied (updated)", "google_tag_data: ads granted, analytics granted (default only)"],
      didomi: ["dataLayer: ads denied, analytics denied (default only)", "dataLayer: ads denied, analytics denied (default only)"],
      iubenda: ["dataLayer: ads denied, analytics denied (default only)", "dataLayer: ads granted, analytics granted (default only)"],
      ketch: ["google_tag_data: ads denied, analytics denied (default only)", "google_tag_data: ads granted, analytics granted (default only)"],
      onetrust: ["none", "none"],
      osano: ["dataLayer: ads denied, analytics granted (updated)", "dataLayer: ads granted, analytics granted (updated)"],
      termly: ["dataLayer: ads denied, analytics denied (default only)", "dataLayer: ads denied, analytics denied (default only)"],
      transcend: ["dataLayer: ads granted, analytics granted (default only)", "dataLayer: ads granted, analytics granted (default only)"],
      usercentrics: ["dataLayer: ads denied, analytics denied (updated)", "dataLayer: ads granted, analytics granted (updated)"],
    };
    for (const [site, [on, off]] of Object.entries(want)) {
      assert.equal(line(site, true), on, `${site} GPC on`);
      assert.equal(line(site, false), off, `${site} GPC off`);
    }
  });

  await test("Consent Mode details: osano.com default then update, cookiebot.com update with no dataLayer default, datagrail.io labelled undocumented", () => {
    const os = A.consentMode(F.cmRaw("osano", { gpc: true }));
    assert.deepEqual(os.keys.analytics_storage, { default: "denied", regions: [], update: "granted", value: "granted" });
    assert.deepEqual([os.defaults, os.updates, os.undocumented], [1, 1, false]);
    // The default was set through Google Tag Manager, not the dataLayer; the dataLayer still has the update, so it is the source.
    const cb = A.consentMode(F.cmRaw("cookiebot", { gpc: true }));
    assert.deepEqual(cb.keys.ad_storage, { default: null, regions: [], update: "denied", value: "denied" });
    const dg = A.consentMode(F.cmRaw("datagrail", { gpc: true }));
    assert.equal(dg.undocumented, true);
    assert.ok(!("dg-category-marketing" in dg.keys), "only Consent Mode keys");
  });

  await test("transcend.io, GPC on: Transcend recorded the opt-out, Consent Mode ad keys still granted -> warn finding, status unchanged", async () => {
    const consentMode = F.cmRaw("transcend", { gpc: true });
    const rec = await record({ win: F.transcendWindow({ gpc: true }), url: TR_URL, hosts: F.TR_HOSTS_GPC, fetchMap: trFetch, gpc: true, consentMode });
    assert.equal(rec.result.gpcStatus, "recorded");
    assert.equal(rec.result.status, "recorded", "shown, not scored");
    const f = rec.findings.find((x) => x.code === "consent_mode_granted");
    assert.ok(f, JSON.stringify(rec.findings));
    assert.equal(f.level, "warn");
    assert.equal(f.text, "GPC was sent and Transcend ran, but Google Consent Mode still has ad_storage, ad_user_data, ad_personalization granted by default, with no update (dataLayer). Shown only; it doesn't change the GPC result.");
    assert.equal(rec.consentMode.line, "ads granted, analytics granted (default only)");
    // The same record without Consent Mode scores the same.
    const plain = await record({ win: F.transcendWindow({ gpc: true }), url: TR_URL, hosts: F.TR_HOSTS_GPC, fetchMap: trFetch, gpc: true });
    assert.deepEqual([plain.result.status, plain.result.evidence], [rec.result.status, rec.result.evidence]);
  });

  await test("Consent Mode finding only with GPC sent and the CMP running: not with GPC off, not with the CMP blocked, not when ads are denied", async () => {
    const off = await record({ win: F.transcendWindow(), url: TR_URL, hosts: F.TR_HOSTS, fetchMap: trFetch, consentMode: F.cmRaw("transcend", { gpc: false }) });
    assert.ok(!off.findings.some((x) => x.code === "consent_mode_granted"));
    assert.ok(off.consentMode, "still shown with GPC off");
    const blocked = await record({ win: F.transcendBlockedWindow(), url: TR_URL, hosts: F.TR_HOSTS, gpc: true, probes: { [F.TR_SCRIPT]: { page: "fail", ext: "fail" } }, consentMode: F.cmRaw("transcend", { gpc: true }) });
    assert.equal(blocked.cmp.status, "blocked");
    assert.ok(!blocked.findings.some((x) => x.code === "consent_mode_granted"));
    const os = await record({ win: F.osanoWindow(), url: "https://www.osano.com/", hosts: F.OSANO_HOSTS, gpc: true, consentMode: F.cmRaw("osano", { gpc: true }), withInventory: false });
    assert.equal(os.cmp.status, "detected");
    assert.ok(!os.findings.some((x) => x.code === "consent_mode_granted"), "ads denied after the update");
  });

  await test("Consent Mode: no Consent Mode, records from before 1.2.0, and page values that aren't Consent Mode", () => {
    assert.equal(A.consentMode(F.cmRaw("onetrust", { gpc: false })), null, "onetrust.com: Google's tag loaded, never given consent");
    assert.equal(A.consentMode(null), null);
    assert.equal(A.consentMode({ entries: [] }), null);
    // Junk from the page: unknown commands, non-string values, keys that aren't Consent Mode.
    const cm = A.consentMode({ source: "dataLayer", dataLayer: "dataLayer", entries: [
      { command: "set", ad_storage: "granted" },
      { command: "default", ad_storage: true, analytics_storage: "denied", social_storage: "granted", region: "US" },
      "x", null,
    ] });
    assert.deepEqual(Object.keys(cm.keys), ["analytics_storage"]);
    assert.equal(cm.keys.analytics_storage.default, "denied", "a region that isn't a list is ignored, not applied");
    const old = bgSnap("https://www.example.com/");
    const rec = B.buildRecord(old, null, null, null);
    assert.equal(rec.consentMode, null);
    assert.ok(!A.toCsv(rec).includes("consent_mode"));
  });

  await test("Pi-hole on (Google's tag hosts blocked), vendor sites' own captures: what is still readable", () => {
    const line = (site) => {
      const cm = A.consentMode(F.cmRaw(site, { gpc: true, blocked: true }));
      return cm ? `${cm.source}: ${cm.line}` : "none";
    };
    // DataGrail is added by Google Tag Manager, so with GTM blocked there is nothing at all.
    assert.equal(line("datagrail"), "none");
    // Osano's update never came; only the inline default is left.
    assert.equal(line("osano"), "dataLayer: ads denied, analytics denied (default only)");
    // Google's tag still ran on Ketch's site (from a host Pi-hole doesn't block).
    assert.equal(line("ketch"), "google_tag_data: ads denied, analytics denied (default only)");
    assert.equal(line("transcend"), "dataLayer: ads granted, analytics granted (default only)");
  });

  await test("Consent Mode granted but Google's tag script failed to load: info, not a warning (transcend.io with Pi-hole on; failed tag URL from the open-network page)", async () => {
    const consentMode = F.cmRaw("transcend", { gpc: true, blocked: true });
    const failedScripts = ["https://www.googletagmanager.com/gtag/js?id=AW-803277969"];
    const rec = await record({ win: F.transcendWindow({ gpc: true }), url: TR_URL, hosts: F.TR_HOSTS_GPC, fetchMap: trFetch, gpc: true, consentMode, failedScripts });
    assert.ok(!rec.findings.some((x) => x.code === "consent_mode_granted"));
    const f = rec.findings.find((x) => x.code === "consent_mode_granted_tag_blocked");
    assert.equal(f.level, "info");
    assert.match(f.text, /Google's tag script failed to load on this page, so nothing read it/);
    // No failed Google script (the tag was never added): the warning stands.
    const plain = await record({ win: F.transcendWindow({ gpc: true }), url: TR_URL, hosts: F.TR_HOSTS_GPC, fetchMap: trFetch, gpc: true, consentMode });
    assert.ok(plain.findings.some((x) => x.code === "consent_mode_granted"));
    // One Google script failed but Google's tag still ran (the open-network transcend.io page has its state): the warning stands.
    const ran = await record({ win: F.transcendWindow({ gpc: true }), url: TR_URL, hosts: F.TR_HOSTS_GPC, fetchMap: trFetch, gpc: true, consentMode: F.cmRaw("transcend", { gpc: true }), failedScripts });
    assert.equal(ran.consentMode.tagState, true);
    assert.ok(ran.findings.some((x) => x.code === "consent_mode_granted"));
    assert.ok(!ran.findings.some((x) => x.code === "consent_mode_granted_tag_blocked"));
    // Records from before tagState: unknown, so no claim that nothing read it.
    const { tagState, ...noTag } = consentMode;
    const old = await record({ win: F.transcendWindow({ gpc: true }), url: TR_URL, hosts: F.TR_HOSTS_GPC, fetchMap: trFetch, gpc: true, consentMode: noTag, failedScripts });
    assert.ok(old.findings.some((x) => x.code === "consent_mode_granted"));
  });

  await test("termly.io, GPC off: the dataLayer's denied default is what's shown, though Google's tag holds later 'granted' updates made outside it (documented limit)", () => {
    const c = F.CM.termly.gpcOff;
    assert.equal(c.ics.ad_storage.update, true, "the capture: Google's tag has ad_storage updated to granted");
    const cm = A.consentMode(F.cmRaw("termly", { gpc: false }));
    assert.equal(cm.source, "dataLayer");
    assert.equal(cm.keys.ad_storage.value, "denied");
    assert.equal(cm.tagState, true);
  });

  await test("Consent Mode: an incomplete read with nothing found is kept, with no line and no finding", () => {
    const cm = A.consentMode({ source: "dataLayer", dataLayer: "dataLayer", entries: [], truncated: true, tagState: false });
    assert.deepEqual([cm.truncated, Object.keys(cm.keys).length, cm.line], [true, 0, null]);
    assert.ok(!A.findings({ cmp: { name: "Osano" }, cmpSt: "detected", consentMode: cm, gpcSent: true }).some((x) => /consent_mode/.test(x.code)));
    assert.equal(A.consentMode({ source: "dataLayer", entries: [] }), null, "complete read, nothing found: none");
  });

  await test("Consent Mode: truncated reads are flagged", () => {
    const cm = A.consentMode({ source: "dataLayer", truncated: true, tagState: false, entries: [{ command: "default", ad_storage: "denied" }] });
    assert.equal(cm.truncated, true);
    assert.equal(A.consentMode({ source: "dataLayer", truncated: "yes", entries: [{ command: "default", ad_storage: "denied" }] }).truncated, false);
  });

  await test("Consent Mode region-scoped defaults are listed as written, not resolved (synthetic: no captured site scopes by region)", () => {
    const cm = A.consentMode({ source: "dataLayer", dataLayer: "dataLayer", entries: [
      { command: "default", ad_storage: "granted", ad_user_data: "granted" },
      { command: "default", ad_storage: "denied", ad_user_data: "denied", region: ["US-CA", "US-CO"] },
    ] });
    // The visitor's region isn't known, so a regional default that differs leaves the key unresolved, and it isn't warned about.
    assert.deepEqual(cm.keys.ad_storage, { default: "granted", regions: [{ region: ["US-CA", "US-CO"], value: "denied" }], update: null, value: "region-dependent" });
    assert.equal(cm.line, "ads region-dependent (default only)");
    assert.ok(!A.findings({ cmp: { name: "Osano" }, cmpSt: "detected", consentMode: cm, gpcSent: true }).some((x) => x.code === "consent_mode_granted"));
    const csv = A.toCsv({ url: "https://a.example/", ts: 0, gpcStatus: "off", consentMode: cm, findings: [] }).split("\r\n");
    assert.ok(csv.some((r) => r.includes(",consent_mode,,,ad_storage,region-dependent,") && r.includes("default granted; default denied in US-CA US-CO; source dataLayer")), csv.join("\n"));
    // An update settles it; a regional default equal to the global one changes nothing.
    const upd = A.consentMode({ source: "dataLayer", entries: [
      { command: "default", ad_storage: "granted" },
      { command: "default", ad_storage: "denied", region: ["US-CA"] },
      { command: "update", ad_storage: "granted" },
    ] });
    assert.equal(upd.keys.ad_storage.value, "granted");
    const same = A.consentMode({ source: "dataLayer", entries: [{ command: "default", ad_user_data: "granted" }, { command: "default", ad_user_data: "granted", region: ["US-CA"] }] });
    assert.equal(same.keys.ad_user_data.value, "granted");
    const f = A.findings({ cmp: { name: "Osano" }, cmpSt: "detected", consentMode: same, gpcSent: true }).find((x) => x.code === "consent_mode_granted");
    assert.match(f.text, /Region-specific defaults are also set/);
  });


  // ---------------- IAB TCF v2.2 ----------------
  await test("TCF sourcepoint.com (France): addEventListener read, listener removed, TC string kept only as a length", async () => {
    const { win, calls, listeners } = F.tcfWindow("sourcepoint");
    const st = await S.adapters.iab.readState(win);
    const d = st.extra.tcData;
    assert.deepEqual(calls.commands, ["ping", "addEventListener", "removeEventListener"], "no getTCData");
    assert.equal(listeners.size, 0, "listener removed");
    assert.deepEqual(calls.removed, [1]);
    assert.equal(d.tcString, true);
    assert.equal(d.tcStringLength, 70);
    assert.ok(!JSON.stringify(st).includes("CCCC"), "the TC string itself isn't kept");
    const t = A.tcf(st.extra);
    assert.equal(t.state, "read");
    assert.equal(t.line, "GDPR applies, 0 of 11 purposes consented, 0 vendors consented");
    assert.deepEqual([t.gdprApplies, t.cmpStatus, t.eventStatus, t.cmpId], [true, "loaded", "cmpuishown", 6]);
  });

  await test("TCF sirdata.com (France): legitimate interest for purposes 2, 7-11 and 3 vendors, no consents yet", async () => {
    const { win } = F.tcfWindow("sirdata");
    const t = A.tcf((await S.adapters.iab.readState(win)).extra);
    assert.deepEqual(t.purposeConsents, []);
    assert.deepEqual(t.purposeLegitimateInterests, [2, 7, 8, 9, 10, 11]);
    assert.deepEqual([t.vendorConsents, t.vendorLegitimateInterests], [0, 3]);
    const csv = A.toCsv({ url: "https://www.sirdata.com/", ts: 0, gpcStatus: "off", tcf: t, findings: [] }).split("\r\n");
    assert.ok(csv.some((r) => r.includes(",tcf,,Measure advertising performance,purpose 7,no consent,") && r.endsWith("legitimate interest yes,")), csv.filter((r) => r.includes("purpose 7")).join("\n"));
    assert.ok(csv.some((r) => r.includes(",tcf,,,summary,read,") && r.includes("vendor legitimate interests 3")));
  });

  await test("TCF stub that queues calls and never answers: ping times out, no listener queued, 'not_ready'", async () => {
    const { win, calls } = F.tcfWindow("sourcepoint", { mode: "stub" });
    const t0 = Date.now();
    const st = await S.adapters.iab.readState(win);
    assert.ok(Date.now() - t0 < 2500, "timed out like the ping");
    assert.deepEqual(calls.queued, ["ping"], "no addEventListener left in the stub's queue");
    const t = A.tcf(st.extra);
    assert.equal(t.state, "not_ready");
    assert.equal(t.line, "the CMP's TCF API never reported it was loaded");
  });

  await test("TCF answer after the timeout: reported as no answer, and the late callback removes its own listener", async () => {
    const { win, calls, listeners } = F.tcfWindow("sourcepoint", { mode: "late", lateMs: 1800 });
    const st = await S.adapters.iab.readState(win);
    assert.deepEqual(st.extra.tcData, { answered: false });
    assert.equal(A.tcf(st.extra).state, "no_answer");
    assert.equal(listeners.size, 1, "still registered until it answers");
    await new Promise((r) => setTimeout(r, 600));
    assert.equal(listeners.size, 0, "removed itself on the late answer");
    assert.deepEqual(calls.removed, [1]);
  });

  await test("TCF is shown, never scored: same GPC status with and without TC data; GPP still scores", async () => {
    const { win } = F.tcfWindow("sirdata", { scripts: ["https://cdn.example.com/cmp.js"] });
    const rec = await record({ win, url: "https://www.sirdata.com/", hosts: { "www.sirdata.com": 2 }, gpc: true });
    assert.equal(rec.cmp.adapter, "iab");
    assert.equal(rec.tcf.state, "read");
    const plain = await record({ win: { document: F.doc([]) }, url: "https://www.sirdata.com/", hosts: { "www.sirdata.com": 2 }, gpc: true });
    assert.equal(rec.result.gpcStatus, plain.result.gpcStatus);
    assert.ok(!rec.result.evidence.some((e) => /TCF|TC string|purpose/i.test(e.source)));
    assert.ok(!rec.findings.some((f) => /tcf/i.test(f.code)));
  });

  await test("TCF hostile values: getters, huge vendor maps, non-primitive fields", async () => {
    let reads = 0;
    const purposes = {};
    for (let i = 1; i <= 11; i++) Object.defineProperty(purposes, i, { get: () => (reads++, i % 2 === 1) });
    const consents = {};
    for (let i = 1; i <= 20000; i++) consents[i] = true;
    const win = {
      document: F.doc([]),
      __tcfapi(cmd, v, cb) {
        if (cmd === "ping") return cb({ cmpStatus: "loaded", cmpId: { evil: 1 }, gdprApplies: "yes" }, true);
        if (cmd === "addEventListener") return cb({ listenerId: { x: 1 }, gdprApplies: true, cmpStatus: "loaded", eventStatus: "x".repeat(500), tcString: "abc", publisherCC: "FRANCE", purpose: { consents: purposes, legitimateInterests: null }, vendor: { consents }, specialFeatureOptins: { 1: "true", 2: true } }, true);
        if (cmd === "removeEventListener") return cb(true);
      },
    };
    const st = await S.adapters.iab.readState(win);
    assert.deepEqual(st.extra.tcf, { cmpId: null, cmpVersion: null, cmpStatus: "loaded", gdprApplies: null, tcfPolicyVersion: null });
    const t = A.tcf(st.extra);
    assert.deepEqual(t.purposeConsents, [1, 3, 5, 7, 9, 11]);
    assert.equal(reads, 11, "each purpose read once");
    assert.equal(t.vendorConsents, 5000, "vendor map scan is capped");
    assert.deepEqual(t.specialFeatureOptins, [2]);
    assert.deepEqual([t.eventStatus, t.publisherCC, t.purposeLegitimateInterests], [null, null, null]);
  });

  await test("TCF review fixes: late removal goes to the original API, parents read once, ping metadata kept on timeout, missing lists are 'unknown'", async () => {
    // 1. The page replaces __tcfapi before the late answer: the original listener is still removed.
    const { win, listeners } = F.tcfWindow("sourcepoint", { mode: "late", lateMs: 1700 });
    const st = await S.adapters.iab.readState(win);
    win.__tcfapi = () => {};
    await new Promise((r) => setTimeout(r, 500));
    assert.equal(listeners.size, 0, "original listener removed");
    // 4. Timeout: cmpId and policy version still come from the ping.
    const t = A.tcf(st.extra);
    assert.deepEqual([t.state, t.cmpId, t.tcfPolicyVersion], ["no_answer", 6, 5]);
    // 3. A purpose getter that throws on its second read doesn't lose the data.
    let n = 0;
    const tc = { listenerId: 1, gdprApplies: true, cmpStatus: "loaded", tcString: "", vendor: { consents: { 5: true } } };
    Object.defineProperty(tc, "purpose", { get: () => { if (n++) throw new Error("second read"); return { consents: { 1: true }, legitimateInterests: {} }; } });
    const w3 = { document: F.doc([]), __tcfapi: (cmd, v, cb) => (cmd === "ping" ? cb({ cmpStatus: "loaded" }, true) : cmd === "addEventListener" ? cb(tc, true) : cb(true)) };
    const t3 = A.tcf((await S.adapters.iab.readState(w3)).extra);
    assert.deepEqual([t3.state, t3.purposeConsents, t3.vendorConsents, t3.tcString], ["read", [1], 1, false]);
    // 2. gdprApplies false with no purpose lists: "unknown", not "no".
    const w2 = { document: F.doc([]), __tcfapi: (cmd, v, cb) => (cmd === "ping" ? cb({ cmpStatus: "loaded", gdprApplies: false }, true) : cmd === "addEventListener" ? cb({ listenerId: 2, gdprApplies: false, cmpStatus: "loaded", eventStatus: "tcloaded" }, true) : cb(true)) };
    const t2 = A.tcf((await S.adapters.iab.readState(w2)).extra);
    assert.equal(t2.purposeConsents, null);
    assert.equal(t2.line, "GDPR doesn't apply");
    const csv = A.toCsv({ url: "https://a.example/", ts: 0, gpcStatus: "off", tcf: t2, findings: [] }).split("\r\n");
    assert.ok(csv.some((r) => r.includes(",purpose 1,unknown,") && r.includes("legitimate interest unknown")), csv.join("\n"));
    assert.ok(csv.some((r) => r.includes(",special feature 2,unknown,")));
    assert.equal(A.tcf({ tcf: { cmpStatus: "loaded" }, tcData: { answered: true, ok: true, gdprApplies: true } }).line, "GDPR applies, purposes unknown");
  });

  await test("TCF: none on a page without __tcfapi; a GPP-only CMP has no TCF section", async () => {
    assert.equal(A.tcf(null), null);
    assert.equal(A.tcf({ tcf: null, gpp: { cmpId: 1 } }), null);
  });

  await test("Safari manifest: description fits the App Store's 112-character limit", async () => {
    const { description } = ext("manifest.json");
    assert.equal(typeof description, "string");
    assert.ok(description.length > 0 && description.length <= 112, `${description.length} characters`);
  });

  console.log(`\n${n} passed${todos ? `, ${todos} known bugs (todo)` : ""}${process.exitCode ? ", some FAILED" : ""}`);
})();
