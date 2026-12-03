// Osano adapter. Detect: window.Osano.cm; inventory: disclosure API, addressed by
// the customer and config ids in the osano.js path (so it works even when the
// script itself is blocked).
(function (root) {
  const S = root.GPCCMP || require("./cmp-schema.js");

  const SCRIPT_RE = /^https?:\/\/cmp\.osano\.com\/([^/]+)\/([^/]+)\/osano\.js/;
  const ORDER = ["ESSENTIAL", "ANALYTICS", "PERSONALIZATION", "MARKETING"];
  const KEY_BUCKET = { ESSENTIAL: "necessary", ANALYTICS: "performance", PERSONALIZATION: "functional", MARKETING: "targeting" };
  const LABEL = { ESSENTIAL: "Essential", ANALYTICS: "Analytics", PERSONALIZATION: "Personalization", MARKETING: "Marketing" };

  const cmOf = (win) => {
    const cm = win.Osano && win.Osano.cm;
    return cm && typeof cm.getConsent === "function" ? cm : null;
  };

  function findScript(win) {
    for (const s of win.document.querySelectorAll('script[src*="cmp.osano.com"]')) {
      const m = SCRIPT_RE.exec(s.src);
      if (m) return { src: s.src, customer: m[1], config: m[2] };
    }
    return null;
  }

  function detect(win) {
    const cm = cmOf(win);
    const tag = findScript(win);
    return {
      found: !!cm || !!tag,
      ready: !!cm,
      via: cm ? "SDK" : tag ? "script tag" : null,
      scriptUrl: tag ? tag.src : null,
      ids: tag ? { customer: tag.customer, config: tag.config } : {},
    };
  }

  async function readState(win) {
    const cm = cmOf(win);
    if (!cm) return null;
    let consent = {};
    try {
      consent = cm.getConsent() || {};
    } catch {}
    const categories = ORDER.filter((k) => k in consent).map((k) => ({
      key: k,
      on: k === "ESSENTIAL" || consent[k] === "ACCEPT",
      alwaysOn: k === "ESSENTIAL",
    }));
    return {
      categories,
      jurisdiction: cm.jurisdiction || null,
      model: cm.consentModel || null,
      gpcApplied: null,
      extra: { consent, cmpVersion: cm.cmpVersion || null },
    };
  }

  const inventoryUrl = (ids) =>
    `https://disclosure.api.osano.com/customer/${encodeURIComponent(ids.customer)}/config/${encodeURIComponent(ids.config)}?language=en`;

  async function readInventory(win, fetchJson) {
    const tag = findScript(win);
    if (!tag || !fetchJson) return null;
    const url = inventoryUrl(tag);
    const byKey = new Map();
    const out = ORDER.map((k) => {
      const cat = S.category({ key: k, siteLabel: LABEL[k], bucket: KEY_BUCKET[k], alwaysOn: k === "ESSENTIAL" });
      byKey.set(k, cat);
      return cat;
    });
    let note = null;
    let incomplete = false;
    let items = [];
    try {
      const data = await fetchJson(url);
      if (Array.isArray(data)) items = data;
      else {
        note = "Disclosure API returned an unexpected shape";
        incomplete = true;
      }
    } catch (e) {
      note = `Couldn't load the Osano disclosure list: ${e && e.message ? e.message : e}`;
      incomplete = true;
    }
    for (const it of items) {
      const k = it.classification || "UNCLASSIFIED";
      if (!byKey.has(k)) {
        const cat = S.category({ key: k, siteLabel: k.charAt(0) + k.slice(1).toLowerCase(), bucket: S.bucketFromLabel(k) });
        byKey.set(k, cat);
        out.push(cat);
      }
      const row = { name: it.name, rule: it.rule || null, vendor: it.provider || null, host: null };
      const cat = byKey.get(k);
      if (it.type === "script") cat.scripts.push(row);
      else if (it.type === "localStorage") cat.storage.push(row);
      else cat.cookies.push(row);
    }
    for (const cat of out) {
      const n = cat.cookies.length + cat.scripts.length + cat.storage.length;
      const parts = [S.plural(cat.cookies.length, "cookie")];
      if (cat.scripts.length) parts.push(S.plural(cat.scripts.length, "script"));
      if (cat.storage.length) parts.push(`${cat.storage.length} localStorage`);
      cat.declared = { count: n, text: `${S.plural(n, "item")} (${parts.join(", ")})` };
    }
    const inv = { source: url, unit: "items", note, categories: out };
    if (incomplete) inv.incomplete = true;
    return inv;
  }

  const adapter = S.register({ id: "osano", name: "Osano", detect, readState, readInventory, inventoryUrl });
  if (typeof module !== "undefined") module.exports = adapter;
})(typeof globalThis !== "undefined" ? globalThis : this);
