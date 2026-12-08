// Runs in the page's own JS world (injected by content.js after cmp-schema.js and
// the adapter-*.js files) so it can see navigator.globalPrivacyControl and the
// CMP APIs. Answers requests from content.js over window.postMessage:
//   kind "snapshot"  -> GPC, USP, GPP and CMP detection + consent state
//   kind "inventory" -> the detected CMP's declared inventory (normalized)
(() => {
  if (window.__gpcCheckInstalled) return;
  window.__gpcCheckInstalled = true;

  const REQ = "__gpcCheckRequest";
  const RES = "__gpcCheckResponse";
  const FETCH = "__gpcCheckFetch";
  const FETCH_RES = "__gpcCheckFetchResponse";
  const CMP = window.GPCCMP || null;
  const VENDORS = ["onetrust", "datagrail", "osano", "ketch", "transcend", "termly", "cookieyes", "iubenda"];

  // CMP callbacks can be sync or async, and some never fire. Cap every call.
  const withTimeout = (fn, ms = 1500) =>
    new Promise((resolve) => {
      let done = false;
      const finish = (v) => {
        if (!done) {
          done = true;
          resolve(v);
        }
      };
      setTimeout(() => finish(null), ms);
      try {
        fn(finish);
      } catch (e) {
        finish({ error: String(e) });
      }
    });

  // GPP parsedSections can be large and nested; GPP 1.1 returns some sections
  // as arrays (core segment + GPC segment). Keep only the opt-out fields.
  const KEEP = [
    "SaleOptOut",
    "SharingOptOut",
    "TargetedAdvertisingOptOut",
    "SaleOptOutNotice",
    "SharingOptOutNotice",
    "Gpc",
    "GpcSegmentIncluded",
  ];
  const pickGppFields = (parsed) => {
    if (!parsed || typeof parsed !== "object") return null;
    const out = {};
    for (const [name, value] of Object.entries(parsed)) {
      const parts = Array.isArray(value) ? value : [value];
      const merged = {};
      for (const p of parts) {
        if (!p || typeof p !== "object") continue;
        for (const k of KEEP) if (k in p) merged[k] = p[k];
      }
      if (Object.keys(merged).length) out[name] = merged;
    }
    return Object.keys(out).length ? out : null;
  };

  async function readUsp() {
    if (typeof window.__uspapi !== "function") return null;
    return withTimeout((done) =>
      window.__uspapi("getUSPData", 1, (data, ok) =>
        done({ uspString: ok && data ? data.uspString ?? null : null })
      )
    );
  }

  async function readGpp() {
    if (typeof window.__gpp !== "function") return null;
    const ping = await withTimeout((done) =>
      window.__gpp("ping", (data, ok) => done(ok === false ? null : data))
    );
    if (!ping || ping.error) return { present: true, ping: null };

    let gppString = ping.gppString ?? null;
    let parsed = ping.parsedSections ?? null;
    let applicable = ping.applicableSections ?? null;

    // GPP 1.0 CMPs don't return the string from ping.
    if (gppString == null) {
      const data = await withTimeout((done) =>
        window.__gpp("getGPPData", (d, ok) => done(ok === false ? null : d))
      );
      if (data && !data.error) {
        gppString = data.gppString ?? null;
        parsed = parsed ?? data.parsedSections ?? null;
        applicable = applicable ?? data.applicableSections ?? null;
      }
    }

    return {
      present: true,
      version: ping.gppVersion ?? null,
      cmpStatus: ping.cmpStatus ?? null,
      signalStatus: ping.signalStatus ?? null,
      cmpId: ping.cmpId ?? null,
      applicableSections: applicable,
      sectionList: ping.sectionList ?? null,
      gppString,
      sections: pickGppFields(parsed),
    };
  }

  // ---------------- Google Consent Mode ----------------
  // What the page told Google's tags, read from the dataLayer: gtag("consent",
  // "default" | "update", {...}) pushes an Arguments object, a hand-written push
  // an array. The dataLayer also carries the site's own data (orders, user ids),
  // so only consent commands are kept, and of those only the consent keys.
  // Everything here comes from the page, which can be hostile: each property is
  // read once, only the exact checked primitive is kept, no method of a page
  // object is called, and the scan has a fixed budget.
  const CM_KEYS = ["ad_storage", "analytics_storage", "ad_user_data", "ad_personalization", "functionality_storage", "personalization_storage", "security_storage"];
  const CM_SCAN = 5000; // dataLayer entries inspected at most
  const CM_REGIONAL = 20; // region-scoped default commands kept
  const cmValue = (v) => (v === "granted" || v === "denied" ? v : v == null ? null : "other");
  const isStr = (x, max) => typeof x === "string" && x.length > 0 && x.length <= max;
  function cmRegion(r) {
    if (isStr(r, 12)) return [r];
    const out = [];
    if (!Array.isArray(r)) return out;
    const n = Math.min(r.length >>> 0, 60);
    for (let i = 0; i < n; i++) {
      const x = r[i];
      if (isStr(x, 12)) out[out.length] = x;
    }
    return out;
  }
  function cmParams(p) {
    if (!p || typeof p !== "object") return null;
    const out = {};
    for (const k of CM_KEYS) {
      const v = p[k];
      if (v !== undefined) out[k] = cmValue(v);
    }
    const region = cmRegion(p.region);
    if (region.length) out.region = region;
    const w = p.wait_for_update;
    if (typeof w === "number" && w === w && w !== Infinity && w !== -Infinity) out.wait_for_update = w;
    return out;
  }
  // gtag.js takes another dataLayer name from ?l= on its script URL.
  function dataLayerNames() {
    const names = ["dataLayer"];
    for (const s of document.querySelectorAll("script[src]")) {
      if (!/googletagmanager\.com\/(gtag\/js|gtm\.js)/.test(s.src)) continue;
      try {
        const l = new URL(s.src).searchParams.get("l");
        if (l && /^[\w$]{1,64}$/.test(l) && !names.includes(l)) names.push(l);
      } catch {}
    }
    return names;
  }
  const isArgs = (e) => Object.prototype.toString.call(e) === "[object Arguments]";
  function readDataLayer() {
    for (const name of dataLayerNames()) {
      let dl;
      try {
        dl = window[name];
      } catch {
        continue;
      }
      if (!Array.isArray(dl)) continue;
      const total = dl.length >>> 0;
      const n = Math.min(total, CM_SCAN);
      // Folded as Google applies them: per key, the last global default and the
      // last update win; region-scoped defaults are kept as written (the first
      // CM_REGIONAL). Bounded, and no effective value is dropped.
      const def = {}, upd = {}, regional = [];
      let nd = 0, nu = 0, nRegional = 0, wait = null;
      for (let i = 0; i < n; i++) {
        // One odd entry (a throwing getter) skips that entry, not the whole read.
        try {
          const e = dl[i];
          if (!e || typeof e !== "object" || !(isArgs(e) || Array.isArray(e))) continue;
          const c0 = e[0];
          if (c0 !== "consent") continue;
          const c1 = e[1];
          if (c1 !== "default" && c1 !== "update") continue;
          const params = cmParams(e[2]);
          if (!params) continue;
          const { region, wait_for_update, ...vals } = params;
          if (c1 === "update") {
            nu++;
            Object.assign(upd, vals);
          } else if (region) {
            nd++;
            nRegional++;
            if (regional.length < CM_REGIONAL) regional[regional.length] = { command: "default", ...vals, region };
          } else {
            nd++;
            Object.assign(def, vals);
            if (wait_for_update !== undefined) wait = wait_for_update;
          }
        } catch {}
      }
      // Entries never scanned, or regional defaults left out.
      const truncated = total > CM_SCAN || nRegional > regional.length;
      if (!nd && !nu) {
        // Nothing found in the part scanned: say the read was incomplete rather than "none".
        if (total > CM_SCAN) return { source: "dataLayer", undocumented: false, dataLayer: name, entries: [], counts: { defaults: 0, updates: 0 }, truncated: true };
        continue;
      }
      const entries = [];
      if (Object.keys(def).length || wait !== null) entries[entries.length] = { command: "default", ...def, ...(wait !== null ? { wait_for_update: wait } : {}) };
      for (const r of regional) entries[entries.length] = r;
      if (Object.keys(upd).length) entries[entries.length] = { command: "update", ...upd };
      return { source: "dataLayer", undocumented: false, dataLayer: name, entries, counts: { defaults: nd, updates: nu }, truncated };
    }
    return null;
  }
  // Google's tag keeps its consent state in google_tag_data.ics.entries
  // ({ ad_storage: { default: true, update: false } }, true = granted).
  // Undocumented and may change. Its values are read only when the dataLayer has
  // no consent commands; otherwise only whether it exists (tagState), which says
  // Google's tag ran on the page.
  function tagEntries() {
    const g = window.google_tag_data;
    const ics = g && typeof g === "object" ? g.ics : null;
    const entries = ics && typeof ics === "object" ? ics.entries : null;
    return entries && typeof entries === "object" ? entries : null;
  }
  function readTagData(entries) {
    const bool = (v) => (v === true ? "granted" : v === false ? "denied" : undefined);
    const def = {}, upd = {};
    let nd = 0, nu = 0;
    for (const k of CM_KEYS) {
      const e = entries[k];
      if (!e || typeof e !== "object") continue;
      const d = bool(e.default);
      const u = bool(e.update);
      if (d) (def[k] = d), nd++;
      if (u) (upd[k] = u), nu++;
    }
    const out = [];
    if (nd) out[out.length] = { command: "default", ...def };
    if (nu) out[out.length] = { command: "update", ...upd };
    return out.length ? { source: "google_tag_data", undocumented: true, dataLayer: null, entries: out, truncated: false, tagState: true } : null;
  }
  function readConsentMode() {
    let tag = null;
    try {
      tag = tagEntries();
    } catch {}
    try {
      const dl = readDataLayer();
      if (dl && dl.entries.length) return { ...dl, tagState: !!tag };
      // No consent commands found in the dataLayer: Google's tag's own state, if any.
      const t = tag ? readTagData(tag) : null;
      return t || (dl ? { ...dl, tagState: !!tag } : null);
    } catch {
      // A fixed code: an exception's message can carry page text.
      return { error: "read_failed" };
    }
  }

  // ---------------- CMP detection ----------------

  const safeDetect = (id) => {
    try {
      return CMP.adapters[id].detect(window);
    } catch (e) {
      return { found: false, ready: false, error: String(e) };
    }
  };

  // A running vendor SDK wins, then a vendor script tag (so a blocked CMP is
  // still named), then whatever answers the IAB APIs.
  function pickAdapter() {
    const det = {};
    for (const id of [...VENDORS, "iab"]) if (CMP.adapters[id]) det[id] = safeDetect(id);
    const id =
      VENDORS.find((v) => det[v] && det[v].ready) ||
      VENDORS.find((v) => det[v] && det[v].found) ||
      (det.iab && det.iab.found ? "iab" : null);
    return { id, det };
  }

  // No CMP ran and none has a tag, but the page refers to one (its loader,
  // e.g. Google Tag Manager, was blocked before it could add the tag).
  function expectedCmp() {
    for (const v of VENDORS) {
      const a = CMP.adapters[v];
      if (!a || typeof a.hints !== "function") continue;
      let h = [];
      try {
        h = a.hints(window) || [];
      } catch {}
      if (h.length) return { adapter: v, name: a.name, found: false, ready: false, expected: true, hints: h.slice(0, 4), via: null, scriptUrl: null, ids: {}, state: null, iab: null };
    }
    return null;
  }

  async function readCmp() {
    if (!CMP) return null;
    const { id, det } = pickAdapter();
    if (!id) return expectedCmp() || { adapter: null, found: false, ready: false };
    const adapter = CMP.adapters[id];
    const d = det[id];
    const out = {
      adapter: id,
      name: (d.ids && d.ids.vendorName) || adapter.name,
      found: d.found,
      ready: d.ready,
      via: d.via,
      scriptUrl: d.scriptUrl || null,
      ids: d.ids || {},
      state: null,
      iab: null,
    };
    if (d.ready) {
      try {
        out.state = await adapter.readState(window);
      } catch (e) {
        out.stateError = String(e);
      }
    }
    if (det.iab && det.iab.via === "IAB API") {
      try {
        // A TCF stub that isn't ready still gets a read, so the report can say so.
        const s = id === "iab" && out.state ? out.state : await CMP.adapters.iab.readState(window);
        out.iab = s ? s.extra : null;
      } catch {}
    }
    return out;
  }

  // Inventory files live on the CMP vendor's host. The background fetches them
  // (allow-listed URLs only) so the page's CSP and our own request don't get in
  // the way or show up as a "loaded host".
  let fetchSeq = 0;
  const fetchWaiters = new Map();
  function bridgeFetch(url) {
    return new Promise((resolve, reject) => {
      const id = `f${++fetchSeq}-${Math.random().toString(36).slice(2)}`;
      fetchWaiters.set(id, { resolve, reject });
      window.postMessage({ [FETCH]: true, id, url }, "*");
      setTimeout(() => {
        if (fetchWaiters.has(id)) {
          fetchWaiters.delete(id);
          reject(new Error("timed out"));
        }
      }, 12000);
    });
  }

  async function readInventory(adapterId) {
    if (!CMP || !CMP.adapters[adapterId]) return null;
    return CMP.adapters[adapterId].readInventory(window, bridgeFetch);
  }

  // How the page's navigator.globalPrivacyControl is defined. The browser's own
  // is a built-in getter on Navigator.prototype and nothing on navigator itself.
  // A content blocker's rule (uBlock Origin's set-constant) or a site script
  // replaces it with a script getter, often on both. Only a supporting signal:
  // toString can be faked. content.js reads the browser's own value.
  const isNative = (f) => {
    try {
      return /\{\s*\[native code\]\s*\}\s*$/.test(Function.prototype.toString.call(f));
    } catch {
      return false;
    }
  };
  const describe = (d) => (!d ? "none" : d.get ? (isNative(d.get) ? "native getter" : "script getter") : "value");
  function gpcDescriptor() {
    try {
      const proto = typeof Navigator === "function" ? Object.getOwnPropertyDescriptor(Navigator.prototype, "globalPrivacyControl") : null;
      return { proto: describe(proto), own: describe(Object.getOwnPropertyDescriptor(navigator, "globalPrivacyControl")) };
    } catch (e) {
      return { error: String(e) };
    }
  }

  async function collect() {
    const g = navigator.globalPrivacyControl;
    const [usp, gpp, cmp] = await Promise.all([readUsp(), readGpp(), readCmp()]);
    return {
      gpc: g === true ? true : g === false ? false : null,
      gpcDescriptor: gpcDescriptor(),
      usp,
      gpp,
      cmp,
      // Read after the CMP, so its update (if any) is already in.
      consentMode: readConsentMode(),
      oneTrustActiveGroups:
        typeof window.OnetrustActiveGroups === "string" ? window.OnetrustActiveGroups : null,
    };
  }

  window.addEventListener("message", async (e) => {
    if (e.source !== window || !e.data) return;
    if (e.data[FETCH_RES] === true && fetchWaiters.has(e.data.id)) {
      const w = fetchWaiters.get(e.data.id);
      fetchWaiters.delete(e.data.id);
      if (e.data.ok) w.resolve(e.data.data);
      else w.reject(new Error(e.data.error || "fetch failed"));
      return;
    }
    if (e.data[REQ] !== true) return;
    let payload;
    try {
      const value = e.data.kind === "inventory" ? await readInventory(e.data.adapter) : await collect();
      payload = JSON.parse(JSON.stringify(value));
    } catch (err) {
      payload = { error: String(err) };
    }
    window.postMessage({ [RES]: true, id: e.data.id, payload }, "*");
  });

  window.postMessage({ __gpcCheckReady: true }, "*");
})();
