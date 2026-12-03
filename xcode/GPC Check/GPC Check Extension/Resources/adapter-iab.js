// IAB catch-all. Reads the cmpId from __tcfapi / __gpp ping (the background maps
// the id to a name using the IAB CMP list) and recognises the script tags of
// CMPs that don't have a full adapter yet, so they can still be named and
// reported as blocked.
(function (root) {
  const S = root.GPCCMP || require("./cmp-schema.js");

  // No inventory for these until their adapters land.
  const KNOWN = [
    { id: "trustarc", name: "TrustArc", src: /consent\.trustarc\.com|consent\.truste\.com/, global: "truste" },
    { id: "cookiebot", name: "Cookiebot", src: /consent\.cookiebot\.(com|eu)/, global: "Cookiebot" },
    { id: "usercentrics", name: "Usercentrics", src: /usercentrics\.eu/, global: "UC_UI" },
    { id: "didomi", name: "Didomi", src: /sdk\.privacy-center\.org/, global: "Didomi" },
  ];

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
      } catch {
        finish(null);
      }
    });

  function knownScript(win) {
    for (const s of win.document.querySelectorAll("script[src]")) {
      for (const k of KNOWN) if (k.src.test(s.src)) return { known: k, src: s.src };
    }
    return null;
  }

  // A page can define __tcfapi / __gpp as a stub that only queues calls until the
  // real CMP script loads. The API counts as ready only once a ping reports the
  // CMP loaded. Pings answered after detect() returns are kept per window, so the
  // next pass sees them.
  const pings = new WeakMap();
  const tcfLoaded = (d) => !!d && (d.cmpStatus === "loaded" || (d.cmpStatus == null && d.cmpId != null && d.cmpId !== 0));
  const gppLoaded = (d) => !!d && (d.cmpStatus === "loaded" || d.signalStatus === "ready");

  // Each detect() pings again and the latest answer wins. Readiness belongs to
  // the API function that gave it: when the function is replaced or removed it
  // resets, and an answer from a function that is no longer installed is ignored.
  function apiLoaded(win) {
    let p = pings.get(win);
    if (!p) pings.set(win, (p = { tcf: false, gpp: false, tcfFn: null, gppFn: null }));
    const tf = typeof win.__tcfapi === "function" ? win.__tcfapi : null;
    if (tf !== p.tcfFn) {
      p.tcfFn = tf;
      p.tcf = false;
    }
    if (tf) {
      try {
        tf("ping", 2, (d) => {
          if (p.tcfFn === tf) p.tcf = tcfLoaded(d);
        });
      } catch {
        p.tcf = false;
      }
    }
    const gf = typeof win.__gpp === "function" ? win.__gpp : null;
    if (gf !== p.gppFn) {
      p.gppFn = gf;
      p.gpp = false;
    }
    if (gf) {
      try {
        const r = gf("ping", (d, ok) => {
          if (p.gppFn === gf) p.gpp = ok !== false && gppLoaded(d);
        });
        if (r && typeof r === "object") p.gpp = gppLoaded(r);
      } catch {
        p.gpp = false;
      }
    }
    return p.tcf || p.gpp;
  }

  // A vendor global counts only when it carries something: a blocked or
  // half-run loader can leave an empty object behind.
  const live = (g) => {
    if (g == null) return false;
    if (typeof g === "function") return true;
    if (typeof g !== "object") return false;
    try {
      for (const k in g) return true;
      return Object.getOwnPropertyNames(g).length > 0;
    } catch {
      return false;
    }
  };

  function detect(win) {
    const api = typeof win.__tcfapi === "function" || typeof win.__gpp === "function";
    const hit = knownScript(win);
    const globalUp = hit ? live(win[hit.known.global]) : false;
    return {
      found: api || !!hit,
      ready: (api && apiLoaded(win)) || globalUp,
      via: api ? "IAB API" : globalUp ? "SDK" : hit ? "script tag" : null,
      scriptUrl: hit ? hit.src : null,
      ids: hit ? { vendor: hit.known.id, vendorName: hit.known.name } : {},
    };
  }

  async function readState(win) {
    const extra = { tcf: null, gpp: null };
    if (typeof win.__tcfapi === "function") {
      const p = await withTimeout((done) => win.__tcfapi("ping", 2, (data) => done(data || null)));
      if (p) {
        extra.tcf = {
          cmpId: p.cmpId ?? null,
          cmpVersion: p.cmpVersion ?? null,
          cmpStatus: p.cmpStatus ?? null,
          gdprApplies: p.gdprApplies ?? null,
          tcfPolicyVersion: p.tcfPolicyVersion ?? null,
        };
      }
    }
    if (typeof win.__gpp === "function") {
      const p = await withTimeout((done) => win.__gpp("ping", (data, ok) => done(ok === false ? null : data)));
      if (p) extra.gpp = { cmpId: p.cmpId ?? null, cmpStatus: p.cmpStatus ?? null, gppVersion: p.gppVersion ?? null };
    }
    const cmpId = (extra.tcf && extra.tcf.cmpId) || (extra.gpp && extra.gpp.cmpId) || null;
    return { categories: [], jurisdiction: null, model: null, gpcApplied: null, extra: { ...extra, cmpId } };
  }

  // The IAB APIs expose consent strings, not a cookie/vendor inventory.
  async function readInventory() {
    return null;
  }

  const adapter = S.register({ id: "iab", name: "IAB CMP", detect, readState, readInventory, KNOWN });
  if (typeof module !== "undefined") module.exports = adapter;
})(typeof globalThis !== "undefined" ? globalThis : this);
