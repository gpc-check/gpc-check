// DataGrail adapter. Detect: window.DG_BANNER_API; inventory: service-metadata.json.
(function (root) {
  const S = root.GPCCMP || require("./cmp-schema.js");

  const KEY_BUCKET = { essential: "necessary", functional: "functional", performance: "performance", marketing: "targeting" };

  const apiOf = (win) => {
    const a = win.DG_BANNER_API;
    return a && typeof a.getCategories === "function" ? a : null;
  };
  const safe = (fn, fallback = null) => {
    try {
      const v = fn();
      return v === undefined ? fallback : v;
    } catch {
      return fallback;
    }
  };

  function detect(win) {
    const a = apiOf(win);
    const tag = win.document.querySelector('script[src*="consentjs.datagrail.io"]');
    const cfg = a ? safe(() => a.config()) : null;
    return {
      found: !!a || !!tag,
      ready: !!a,
      via: a ? "SDK" : tag ? "script tag" : null,
      scriptUrl: tag ? tag.src : null,
      ids: cfg ? { customer: cfg.dgCustomerId || null, project: cfg.consentProjectId || null, version: cfg.version || null } : {},
    };
  }

  // datagrail.io adds consent.js from Google Tag Manager, so when GTM is
  // blocked there is no DataGrail tag and no DG_BANNER_API at all. A resource
  // hint for the consent host, or markup that calls DG_BANNER_API, still says
  // the page expects DataGrail.
  function hints(win) {
    const d = win.document;
    const out = [];
    const link = d.querySelector('link[href*="consentjs.datagrail.io"]');
    if (link) {
      let host = "consentjs.datagrail.io";
      try {
        host = new URL(link.getAttribute("href"), "https://x.invalid/").hostname;
      } catch {}
      out.push(`a ${link.getAttribute("rel") || "link"} hint for ${host}`);
    }
    if (d.querySelector('[onclick*="DG_BANNER_API"]')) out.push("a link that calls DG_BANNER_API");
    return out;
  }

  const bucketOf = (c) => {
    const k = String(c.primitive || c.gtm_key || "").replace(/^dg-category-/, "");
    return KEY_BUCKET[k] || S.bucketFromLabel(labelOf(c));
  };
  const labelOf = (c) => {
    const t = c.translations || {};
    const first = t.en || t[Object.keys(t)[0]] || {};
    return first.name || c.gtm_key;
  };

  async function readState(win) {
    const a = apiOf(win);
    if (!a) return null;
    const prefs = safe(() => a.getConsentPreferences(), {}) || {};
    const cats = safe(() => a.getCategories(), []) || [];
    const always = new Set(cats.filter((c) => c.always_on).map((c) => c.gtm_key));
    const cfg = safe(() => a.config(), {}) || {};
    return {
      categories: (prefs.cookieOptions || []).map((o) => ({
        key: o.gtm_key,
        on: always.has(o.gtm_key) || o.isEnabled === true,
        alwaysOn: always.has(o.gtm_key),
      })),
      jurisdiction: null,
      model: cfg.consentMode || null,
      gpcApplied: prefs.action === "GPC" ? true : null,
      extra: {
        usp: safe(() => a.getUSPrivacyString()),
        defaultChoice: cfg.dch || null,
        policy: (cfg.consentPolicy && cfg.consentPolicy.name) || null,
        isCustomised: prefs.isCustomised ?? null,
        action: prefs.action || null,
      },
    };
  }

  async function readInventory(win, fetchJson) {
    const a = apiOf(win);
    if (!a) return null;
    const cats = safe(() => a.getCategories(), []) || [];
    const byKey = new Map();
    const out = cats.map((c) => {
      const cat = S.category({ key: c.gtm_key, siteLabel: labelOf(c), bucket: bucketOf(c), alwaysOn: !!c.always_on });
      for (const p of c.cookie_patterns || []) cat.cookies.push({ name: String(p), rule: String(p), host: null, vendor: null });
      byKey.set(c.gtm_key, cat);
      return cat;
    });

    const url = safe(() => a.config().trackingDetailsUrl);
    let note = null;
    let incomplete = false;
    let md = null;
    if (url && fetchJson) {
      try {
        md = await fetchJson(url);
        // A 200 that isn't the metadata document (an error object, an HTML page
        // parsed oddly) must not be cached as an empty inventory.
        if (!md || typeof md !== "object" || !Array.isArray(md.consent_services)) {
          note = "service-metadata.json had no consent_services list";
          md = null;
          incomplete = true;
        }
      } catch (e) {
        note = `Couldn't load service-metadata.json: ${e && e.message ? e.message : e}`;
        incomplete = true;
      }
    } else {
      // The URL can appear once the config finishes loading; don't cache
      // categories without their services as if that were the whole list.
      note = "No trackingDetailsUrl in the DataGrail config";
      incomplete = true;
    }
    // Services and cookie rules with no category_gtm_key (null) get one
    // "Uncategorized" category instead of a category named "null".
    const target = (raw) => {
      const key = raw || "dg-uncategorized";
      if (!byKey.has(key)) {
        const cat = S.category({ key, siteLabel: raw ? key : "Uncategorized", bucket: bucketOf({ gtm_key: key }) });
        byKey.set(key, cat);
        out.push(cat);
      }
      return byKey.get(key);
    };
    if (md) {
      for (const s of md.consent_services || []) {
        target(s.category_gtm_key).services.push({ name: s.display_name, vendor: s.vendor || null });
      }
      for (const r of md.cookie_rules || []) {
        target(r.category_gtm_key).cookies.push({ name: r.name || r.display_rule, rule: r.display_rule, host: null, vendor: r.vendor || null });
      }
    }
    for (const cat of out) {
      cat.declared = { count: cat.services.length, text: S.plural(cat.services.length, "service") };
    }
    const inv = {
      source: url || "DG_BANNER_API.getCategories()",
      unit: "services",
      note: note || "DataGrail lists services by tag name, not by host, so loaded hosts can't be matched to categories.",
      categories: out,
    };
    if (incomplete) inv.incomplete = true;
    return inv;
  }

  const adapter = S.register({ id: "datagrail", name: "DataGrail", detect, hints, readState, readInventory });
  if (typeof module !== "undefined") module.exports = adapter;
})(typeof globalThis !== "undefined" ? globalThis : this);
