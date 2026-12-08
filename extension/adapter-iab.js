// IAB catch-all. Reads the cmpId from __tcfapi / __gpp ping (the background maps
// the id to a name using the IAB CMP list) and recognises the script tags of
// CMPs that don't have a full adapter yet, so they can still be named and
// reported as blocked. With TCF v2.2 it also reads the TC data (see readTcData).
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

  // ---------------- TCF v2.2 TC data ----------------
  // getTCData is deprecated in TCF 2.2, so: addEventListener, take the first
  // event (the current state), removeEventListener with its listenerId. Only
  // called once a ping says the CMP is loaded, so a stub that queues calls and
  // never answers gets no listener at all. If an answer still comes after the
  // timeout, the callback removes its own listener at once.
  // Page values are read once each and only checked primitives are kept. The TC
  // string is never kept or decoded: only whether there is one, and its length.
  const PURPOSES = 11; // TCF 2.2 purposes 1-11
  const SPECIAL_FEATURES = 2; // TCF 2.2 special features 1-2
  const MAX_VENDOR_KEYS = 5000;
  const str = (v, max) => (typeof v === "string" && v.length <= max ? v : null);
  const num = (v) => (typeof v === "number" && v === v && v >= 0 && v < 1e9 ? v : null);
  const bool = (v) => (v === true ? true : v === false ? false : null);
  function idFlags(o, n) {
    const out = [];
    if (!o || typeof o !== "object") return null;
    for (let i = 1; i <= n; i++) {
      try {
        if (o[i] === true) out[out.length] = i;
      } catch {}
    }
    return out;
  }
  function countTrue(o) {
    if (!o || typeof o !== "object") return null;
    let n = 0, seen = 0;
    for (const k in o) {
      if (++seen > MAX_VENDOR_KEYS) break;
      try {
        if (o[k] === true) n++;
      } catch {}
    }
    return n;
  }
  function pickTc(tc) {
    // Each property read once: a getter may answer differently (or throw) the second time.
    const tcString = tc.tcString;
    const p0 = tc.purpose;
    const v0 = tc.vendor;
    const purpose = p0 && typeof p0 === "object" ? p0 : null;
    const vendor = v0 && typeof v0 === "object" ? v0 : null;
    const pc = purpose ? purpose.consents : null;
    const pli = purpose ? purpose.legitimateInterests : null;
    const vc = vendor ? vendor.consents : null;
    const vli = vendor ? vendor.legitimateInterests : null;
    return {
      gdprApplies: bool(tc.gdprApplies),
      cmpStatus: str(tc.cmpStatus, 32),
      eventStatus: str(tc.eventStatus, 32),
      cmpId: num(tc.cmpId),
      tcfPolicyVersion: num(tc.tcfPolicyVersion),
      tcString: typeof tcString === "string" && tcString.length > 0,
      tcStringLength: typeof tcString === "string" ? Math.min(tcString.length, 1e6) : null,
      purposeOneTreatment: bool(tc.purposeOneTreatment),
      publisherCC: str(tc.publisherCC, 2),
      purposeConsents: idFlags(pc, PURPOSES),
      purposeLegitimateInterests: idFlags(pli, PURPOSES),
      specialFeatureOptins: idFlags(tc.specialFeatureOptins, SPECIAL_FEATURES),
      vendorConsents: countTrue(vc),
      vendorLegitimateInterests: countTrue(vli),
    };
  }
  function readTcData(win, ms = 1500) {
    // The function the listener is added to is the one it's removed from, even
    // if the page replaces __tcfapi before a late answer comes.
    const api = win.__tcfapi;
    if (typeof api !== "function") return Promise.resolve({ answered: false });
    return new Promise((resolve) => {
      let done = false;
      const finish = (v) => {
        if (!done) {
          done = true;
          resolve(v);
        }
      };
      const remove = (id) => {
        try {
          api.call(win, "removeEventListener", 2, () => {}, id);
        } catch {}
      };
      setTimeout(() => finish({ answered: false }), ms);
      try {
        api.call(win, "addEventListener", 2, (tc, ok) => {
          let id = null;
          try {
            const v = tc && typeof tc === "object" ? tc.listenerId : null;
            if ((typeof v === "number" && v === v) || (typeof v === "string" && v.length <= 64)) id = v;
          } catch {}
          // Every answer after the first, including one after the timeout, only removes the listener.
          if (done) {
            if (id != null) remove(id);
            return;
          }
          let out;
          try {
            out = ok === false || !tc || typeof tc !== "object" ? { answered: true, ok: false } : { answered: true, ok: true, ...pickTc(tc) };
          } catch {
            out = { answered: true, ok: false };
          }
          finish(out);
          if (id != null) remove(id);
        });
      } catch {
        finish({ answered: false });
      }
    });
  }

  async function readState(win) {
    const extra = { tcf: null, gpp: null };
    if (typeof win.__tcfapi === "function") {
      const p = await withTimeout((done) => win.__tcfapi("ping", 2, (data) => done(data || null)));
      if (p) {
        // Only checked primitives: the ping answer is a page object.
        extra.tcf = {
          cmpId: num(p.cmpId),
          cmpVersion: num(p.cmpVersion),
          cmpStatus: str(p.cmpStatus, 32),
          gdprApplies: bool(p.gdprApplies),
          tcfPolicyVersion: num(p.tcfPolicyVersion),
        };
      }
      // TC data only from a CMP that says it's loaded; a stub gets no listener.
      extra.tcData = tcfLoaded(p) ? await readTcData(win) : { answered: false, notReady: true };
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

  const adapter = S.register({ id: "iab", name: "IAB CMP", detect, readState, readInventory, readTcData, KNOWN });
  if (typeof module !== "undefined") module.exports = adapter;
})(typeof globalThis !== "undefined" ? globalThis : this);
