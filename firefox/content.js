// Isolated-world content script (runs at document_start). Firefox build: the
// adapters and page.js are MAIN-world content scripts declared in manifest.json,
// so nothing is injected here. Counts loaded resources per host, reads first-party cookies, probes a
// CMP script that never started, and reports snapshots to the background for
// about 15 seconds because CMPs load late.
(() => {
  if (window.top !== window) return;
  const api = globalThis.browser ?? globalThis.chrome;

  const REQ = "__gpcCheckRequest";
  const RES = "__gpcCheckResponse";
  const FETCH = "__gpcCheckFetch";
  const FETCH_RES = "__gpcCheckFetchResponse";
  const PAGE_SCRIPTS = ["cmp-schema.js", "adapter-onetrust.js", "adapter-datagrail.js", "adapter-osano.js", "adapter-ketch.js", "adapter-transcend.js", "adapter-termly.js", "adapter-cookieyes.js", "adapter-iubenda.js", "adapter-iab.js", "page.js"];
  const PASS_AT = [0, 1500, 3000, 5000, 8000, 11000, 15000]; // ms after DOM ready
  const PROBE_AFTER = 4000;
  const INVENTORY_WITHOUT_SDK = new Set(["osano", "termly"]);

  const pending = new Map();
  let ready = false;
  const readyWaiters = [];

  // Diagnostics for the popup ("ping" from popup.js).
  const diag = { started: Date.now(), pageReady: false, passes: 0, acked: 0, lastError: null };
  const noteError = (where, e) => {
    diag.lastError = { where, message: String((e && e.stack) || e).slice(0, 400) };
  };

  // Never wait forever on the background: a lost reply must not stall the passes.
  const send = async (msg, ms = 8000) => {
    try {
      return await Promise.race([api.runtime.sendMessage(msg), new Promise((r) => setTimeout(() => r(null), ms))]);
    } catch (e) {
      noteError(`send ${msg.type}`, e);
      return null; // Background may be restarting; the next pass will retry.
    }
  };
  api.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg && msg.type === "ping") sendResponse({ ok: true, url: location.href, ...diag });
  });

  // ---------------- first-party cookie jar ----------------
  // Read once at document_start, before the page's own scripts run, so each
  // later snapshot can say whether a cookie was set or rewritten during this
  // load or was already there (possibly from a visit before GPC was on). Only
  // names and a short hash are kept; values never leave this script.
  const hash = (v) => {
    let h = 0x811c9dc5;
    for (let i = 0; i < v.length; i++) h = Math.imul(h ^ v.charCodeAt(i), 0x01000193);
    return h >>> 0;
  };
  function readJar() {
    const out = new Map();
    let raw = "";
    try {
      raw = document.cookie || "";
    } catch {}
    for (const part of raw.split(";")) {
      const i = part.indexOf("=");
      const name = (i < 0 ? part : part.slice(0, i)).trim();
      if (name && out.size < 300) out.set(name, hash(i < 0 ? "" : part.slice(i + 1).trim()));
    }
    return out;
  }
  const jarAtStart = readJar();
  function jarNow() {
    const rows = [];
    for (const [name, h] of readJar()) {
      rows.push({ name, status: !jarAtStart.has(name) ? "new" : jarAtStart.get(name) !== h ? "changed" : "present" });
    }
    return rows;
  }

  // ---------------- loaded resources, aggregated by host ----------------
  // Busy pages fire well over a thousand requests, so keep one small record per
  // host instead of every entry. Paths are sampled (no query strings) so script
  // rules that include a path can still match.
  const hosts = Object.create(null);
  let hostCount = 0;
  // Resource timing also lists requests that failed (a DNS sinkhole, a content
  // blocker), and a cross-origin failure looks the same as a success there.
  // An element's error event is the signal. Entries and errors are counted per
  // URL, so a failure followed by a successful retry still counts as loaded.
  const perUrl = new Map(); // url -> { host, n }
  const failedUrls = new Map(); // url -> error events
  const urlKey = (s) => String(s).split("#")[0];
  function noteResource(entry) {
    let u;
    try {
      u = new URL(entry.name);
    } catch {
      return;
    }
    if (u.protocol !== "https:" && u.protocol !== "http:") return;
    let a = hosts[u.hostname];
    if (!a) {
      if (hostCount >= 500) return;
      a = hosts[u.hostname] = { n: 0, types: {}, paths: [], urls: [] };
      hostCount++;
    }
    a.n++;
    const k = urlKey(entry.name);
    const seen = perUrl.get(k);
    if (seen) seen.n++;
    else if (perUrl.size < 5000) perUrl.set(k, { host: u.hostname, n: 1 });
    const t = entry.initiatorType || "other";
    a.types[t] = (a.types[t] || 0) + 1;
    const p = u.pathname.slice(0, 120);
    if (a.paths.length < 4 && !a.paths.includes(p)) a.paths.push(p);
    // The URLs actually loaded (scheme + host + path), for rules written as
    // full URLs; scheme and path kept together so they can't be recombined.
    const full = `${u.protocol}//${u.hostname}${p}`;
    if (a.urls.length < 4 && !a.urls.includes(full)) a.urls.push(full);
  }
  try {
    new PerformanceObserver((list) => list.getEntries().forEach(noteResource)).observe({ type: "resource", buffered: true });
  } catch {
    try {
      performance.getEntriesByType("resource").forEach(noteResource);
    } catch {}
  }

  // ---------------- page bridge ----------------
  let fetchBudget = 6;
  window.addEventListener("message", async (e) => {
    if (e.source !== window || !e.data) return;
    if (e.data.__gpcCheckReady) {
      markReady();
      return;
    }
    if (e.data[RES] === true && pending.has(e.data.id)) {
      let payload = null;
      try {
        payload = e.data.payload == null ? null : JSON.parse(JSON.stringify(e.data.payload));
      } catch (err) {
        noteError("page payload", err);
      }
      pending.get(e.data.id)(payload);
      pending.delete(e.data.id);
      return;
    }
    // Inventory fetch on behalf of an adapter. The background only fetches
    // allow-listed CMP inventory URLs, without credentials.
    if (e.data[FETCH] === true && typeof e.data.url === "string" && fetchBudget-- > 0) {
      const res = await send({ type: "fetchJson", url: e.data.url });
      window.postMessage(
        { [FETCH_RES]: true, id: e.data.id, ok: !!(res && res.ok), data: res ? res.data : null, error: res ? res.error : "no response" },
        "*"
      );
    }
  });

  function markReady() {
    ready = true;
    diag.pageReady = true;
    readyWaiters.splice(0).forEach((f) => f());
  }

  // Firefox: cmp-schema.js, the adapters and page.js run as MAIN-world content
  // scripts (manifest.json), so page CSP can't block them. Firefox doesn't promise
  // an order between the ISOLATED and MAIN entries: if page.js ran first, its
  // ready message went out before our listener existed, so read its marker.
  function inject() {
    try {
      if (window.wrappedJSObject && window.wrappedJSObject.__gpcCheckInstalled === true) markReady();
    } catch (e) {
      noteError("page marker", e);
    }
  }

  const waitReady = (ms = 3000) =>
    ready
      ? Promise.resolve()
      : new Promise((r) => {
          readyWaiters.push(r);
          setTimeout(r, ms);
        });

  let seq = 0;
  function askPage(extra = {}, ms = 4000) {
    if (!ready) return Promise.resolve(null);
    const id = `${++seq}-${Math.random().toString(36).slice(2)}`;
    return new Promise((resolve) => {
      pending.set(id, resolve);
      window.postMessage({ [REQ]: true, id, ...extra }, "*");
      setTimeout(() => {
        if (pending.has(id)) {
          pending.delete(id);
          resolve(null);
        }
      }, ms);
    });
  }

  function readCookie(name) {
    for (const part of document.cookie.split(";")) {
      const i = part.indexOf("=");
      if (i < 0) continue;
      if (part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
    }
    return null;
  }

  // OptanonConsent is a query string: isGpcEnabled=1&groups=C0001:1,C0004:0&...
  function parseOptanon(raw) {
    if (!raw) return null;
    try {
      let s = raw;
      if (!s.includes("&") && s.includes("%26")) s = decodeURIComponent(s);
      const p = new URLSearchParams(s);
      const groups = {};
      for (const g of (p.get("groups") || "").split(",")) {
        const [id, v] = g.split(":");
        if (id) groups[id] = v;
      }
      return {
        isGpcEnabled: p.get("isGpcEnabled"),
        browserGpcFlag: p.get("browserGpcFlag"),
        groups,
        datestamp: p.get("datestamp"),
      };
    } catch {
      return { raw };
    }
  }

  // A deadline for fetch(); falls back to AbortController where
  // AbortSignal.timeout is missing.
  const deadline = (ms) => {
    if (typeof AbortSignal !== "undefined" && AbortSignal.timeout) return AbortSignal.timeout(ms);
    if (typeof AbortController === "undefined") return undefined;
    const c = new AbortController();
    setTimeout(() => c.abort(), ms);
    return c.signal;
  };
  // Reads at most max bytes of a response body; null when it is larger, so an
  // oversized answer is reported as inconclusive rather than cut into bad JSON.
  async function readCapped(res, max) {
    const len = Number(res.headers && res.headers.get ? res.headers.get("content-length") : NaN);
    if (len > max) return null;
    if (!res.body || typeof res.body.getReader !== "function") {
      const t = await res.text();
      return t.length > max ? null : t;
    }
    const reader = res.body.getReader();
    const parts = [];
    let n = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      n += value.byteLength;
      if (n > max) {
        reader.cancel().catch(() => {});
        return null;
      }
      parts.push(value);
    }
    const all = new Uint8Array(n);
    let at = 0;
    for (const p of parts) {
      all.set(p, at);
      at += p.byteLength;
    }
    return new TextDecoder().decode(all);
  }

  // Same-origin fetch from the page context. Sites that block the background's
  // request (e.g. HTTP 403) usually allow this one. Fetched once per page load.
  let gpcJsonPromise = null;
  function fetchGpcJson() {
    if (!gpcJsonPromise) {
      gpcJsonPromise = (async () => {
        try {
          // Bounded: a server that never finishes must not hold back every snapshot.
          const res = await fetch("/.well-known/gpc.json", { cache: "no-store", credentials: "omit", referrerPolicy: "no-referrer", signal: deadline(5000) });
          if (!res.ok) return { status: res.status, gpc: null, via: "page" };
          const text = await readCapped(res, 65536);
          if (text == null) return { status: res.status, gpc: null, note: "larger than 64 KB, not read", inconclusive: true, via: "page" };
          try {
            const j = JSON.parse(text);
            return {
              status: res.status,
              gpc: j.gpc === true ? true : j.gpc === false ? false : null,
              lastUpdate: j.lastUpdate ?? null,
              via: "page",
            };
          } catch {
            return { status: res.status, gpc: null, note: "not JSON", via: "page" };
          }
        } catch (e) {
          return { status: null, gpc: null, error: String(e), via: "page" };
        }
      })();
    }
    return gpcJsonPromise;
  }

  // ---------------- "CMP blocked" probe ----------------
  // A CMP script tag is on the page but its global never appeared. Request the
  // same URL again: if that fails too, something on the network or in the
  // browser is blocking it. (transferSize 0 is not usable: cross-origin entries
  // report 0 even when they loaded.)
  const probes = Object.create(null);
  // A blocker (Safari content blocker, Firefox Enhanced Tracking Protection)
  // can stop the page's <script> load while a repeat fetch still succeeds, or
  // the script can return an HTTP error. The error event on the tag is the
  // direct signal, whatever a repeat fetch does afterwards.
  const failedScripts = new Set();
  document.addEventListener(
    "error",
    (e) => {
      const t = e.target;
      // Scripts and stylesheets only: an <img> also errors when a response that
      // did reach the server can't be decoded (a tracking pixel's empty body).
      const src = t && (t.tagName === "LINK" ? t.href : t.src);
      if (src && /^(SCRIPT|LINK)$/.test(t.tagName) && failedUrls.size < 5000) {
        const k = urlKey(src);
        failedUrls.set(k, (failedUrls.get(k) || 0) + 1);
      }
      if (t && t.tagName === "SCRIPT" && t.src) {
        failedScripts.add(t.src);
        // The error can arrive after the repeat fetch already succeeded.
        const p = probes[t.src];
        if (p) {
          p.page = "fail";
          p.tag = "error";
        }
      }
    },
    true
  );
  async function probe(url) {
    if (probes[url]) return;
    probes[url] = { page: null, ext: null };
    // No answer within 5 s is unknown (null), not blocked.
    const page = fetch(url, { mode: "no-cors", cache: "no-store", credentials: "omit", referrerPolicy: "no-referrer", signal: deadline(5000) }).then(
      () => "ok",
      (e) => (e && (e.name === "TimeoutError" || e.name === "AbortError") ? null : "fail")
    );
    const ext = send({ type: "probe", url }, 6000).then((r) => (r && r.result) || null);
    [probes[url].page, probes[url].ext] = await Promise.all([page, ext]);
    if (failedScripts.has(url)) {
      probes[url].page = "fail";
      probes[url].tag = "error";
    }
  }

  // ---------------- the browser's own GPC value ----------------
  // This script's navigator is not the page's: Safari gives the isolated world
  // its own wrappers and prototypes, Firefox an Xray view. A page script or a
  // content blocker's page-world rule that redefines globalPrivacyControl
  // (on navigator or Navigator.prototype) doesn't change what this reads.
  // present: false when the property doesn't exist in this world; the
  // background then falls back to page.js's descriptor check.
  function isolatedGpc() {
    try {
      if (!("globalPrivacyControl" in navigator)) return { present: false, value: null };
      const v = navigator.globalPrivacyControl;
      return { present: true, value: v === true ? true : v === false ? false : null };
    } catch (e) {
      return { present: false, value: null, error: String(e).slice(0, 200) };
    }
  }

  // Hosts get a failed count; scripts that failed are listed without their
  // query strings (tokens stay out of the record).
  function markFailed() {
    for (const a of Object.values(hosts)) a.failed = 0;
    for (const [url, errors] of failedUrls) {
      const seen = perUrl.get(url);
      if (seen && hosts[seen.host]) hosts[seen.host].failed += Math.min(errors, seen.n);
    }
  }
  const scriptsFailed = () =>
    [...failedScripts].slice(0, 20).map((s) => {
      try {
        const u = new URL(s);
        return `${u.protocol}//${u.hostname}${u.pathname.slice(0, 120)}`;
      } catch {
        return "";
      }
    }).filter(Boolean);

  async function snapshot(elapsed, final) {
    const [page, gpcJsonPage] = await Promise.all([askPage(), fetchGpcJson()]);
    const gpcIsolated = isolatedGpc();
    const cmp = page && page.cmp;
    if (cmp && cmp.found && !cmp.ready && cmp.scriptUrl && elapsed >= PROBE_AFTER) await probe(cmp.scriptUrl);
    markFailed();
    return {
      url: location.href,
      origin: location.origin,
      host: location.hostname,
      ts: Date.now(),
      elapsed,
      final,
      page,
      gpcIsolated,
      gpcJsonPage,
      probes,
      failedScripts: scriptsFailed(),
      resources: hosts,
      jar: jarNow(),
      cookies: {
        usprivacy: readCookie("usprivacy"),
        optanon: parseOptanon(readCookie("OptanonConsent")),
        otGpp: readCookie("OTGPPConsent"),
        otGoogleOptOut: readCookie("OneTrustWPCCPAGoogleOptOut"),
      },
    };
  }

  // ---------------- inventory (cached 24 h per site by the background) ----------------
  // invFor names the site + CMP configuration the state below is about; a new
  // configuration (or route) bumps invGen, and work started under an older
  // generation can't mark the new one done.
  let invTries = 0;
  let invBusy = null; // the generation whose request is in flight, if any
  let invDone = false;
  let invFor = null;
  let invGen = 0;
  const resetInventory = () => {
    invGen++;
    invDone = false;
    invTries = 0;
  };
  async function maybeInventory(cmp) {
    if (!cmp || !cmp.adapter || cmp.adapter === "iab") return;
    // Osano's and Termly's inventories only need the ids in the script path, so
    // they work even when the script is blocked.
    if (!cmp.ready && !INVENTORY_WITHOUT_SDK.has(cmp.adapter)) return;
    const key = { site: location.hostname, adapter: cmp.adapter, ids: cmp.ids || {} };
    const id = JSON.stringify(key);
    if (id !== invFor) {
      invFor = id;
      resetInventory();
    }
    // Busy only blocks a second request for the same generation: an older
    // configuration's request still waiting doesn't hold up the new one.
    if (invDone || invBusy === invGen || invTries >= 2) return;
    const gen = invGen;
    invBusy = gen;
    try {
      const need = await send({ type: "inventoryNeeded", ...key });
      if (gen !== invGen) return;
      if (need && need.needed === false) {
        invDone = true;
        return;
      }
      invTries++;
      const inventory = await askPage({ kind: "inventory", adapter: cmp.adapter }, 20000);
      if (gen !== invGen) return;
      // An incomplete inventory (its list failed to load) isn't cached; the next pass retries.
      if (inventory && Array.isArray(inventory.categories) && !inventory.incomplete) {
        const res = await send({ type: "inventory", ...key, inventory });
        if (gen === invGen && res && res.ok) invDone = true;
      }
    } finally {
      if (invBusy === gen) invBusy = null;
    }
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // A newer pass (after an in-page navigation) cancels an older one.
  let passId = 0;
  async function passes() {
    const mine = ++passId;
    const start = Date.now();
    for (let i = 0; i < PASS_AT.length; i++) {
      const wait = PASS_AT[i] - (Date.now() - start);
      if (wait > 0) await sleep(wait);
      if (mine !== passId) return;
      try {
        const snap = await snapshot(Date.now() - start, i === PASS_AT.length - 1);
        diag.passes++;
        // Plain JSON only: the host and probe maps have no prototype, which some message bridges reject.
        const res = await send({ type: "snapshot", snapshot: JSON.parse(JSON.stringify(snap)) });
        if (res && res.ok) diag.acked++;
        else if (res && res.error) noteError("background", res.error);
        maybeInventory(snap.page && snap.page.cmp).catch((e) => noteError("inventory", e));
      } catch (e) {
        noteError(`pass ${i}`, e);
      }
    }
  }

  const domReady = () =>
    document.readyState === "loading"
      ? new Promise((r) => document.addEventListener("DOMContentLoaded", r, { once: true }))
      : Promise.resolve();

  async function run() {
    inject();
    await domReady();
    await waitReady();
    passes();

    // Single-page apps change the URL without reloading; re-check when that happens.
    let lastHref = location.href;
    setInterval(() => {
      if (location.href !== lastHref) {
        lastHref = location.href;
        // A new route can load a different CMP configuration; ask again.
        resetInventory();
        passes();
      }
    }, 1500);
  }

  run();
})();
