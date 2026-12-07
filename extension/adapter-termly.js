// Termly adapter. Detect: window.Termly (SDK) or the resource-blocker / embed
// script tag, which carries the website UUID. State: Termly.getConsentState().
// Inventory: the public cookie list at app.termly.io, addressed by the UUID
// alone (so it works even when the script is blocked).
(function (root) {
  const S = root.GPCCMP || require("./cmp-schema.js");

  const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
  const SCRIPT_RE = new RegExp(`^https://app\\.termly\\.io/resource-blocker/(${UUID})(?:[?#]|$)`, "i");
  const EMBED_RE = /^https:\/\/app\.termly\.io\/embed(?:\.min)?\.js/i;
  const UUID_RE = new RegExp(`^${UUID}$`, "i");
  const BUCKET = {
    essential: "necessary",
    performance: "performance",
    analytics: "performance",
    advertising: "targeting",
    social_networking: "social",
    unclassified: "other",
  };
  const LABEL = {
    essential: "Essential",
    performance: "Performance",
    analytics: "Analytics",
    advertising: "Advertising",
    social_networking: "Social networking",
    unclassified: "Unclassified",
  };
  // Not cookie categories: the CCPA opt-out flag in the consent state.
  const NOT_CATEGORIES = new Set(["do_not_sell"]);

  const apiOf = (win) => (win.Termly && typeof win.Termly.getConsentState === "function" ? win.Termly : null);

  function findScript(win) {
    for (const s of win.document.querySelectorAll('script[src*="app.termly.io"]')) {
      const m = SCRIPT_RE.exec(s.src);
      if (m) return { src: s.src, website: m[1].toLowerCase() };
      if (EMBED_RE.test(s.src)) {
        const id = s.getAttribute("data-website-uuid");
        if (id && UUID_RE.test(id)) return { src: s.src, website: id.toLowerCase() };
      }
    }
    return null;
  }

  function detect(win) {
    const a = apiOf(win);
    const tag = findScript(win);
    return {
      found: !!a || !!tag,
      ready: !!a,
      via: a ? "SDK" : tag ? "script tag" : null,
      scriptUrl: tag ? tag.src : null,
      ids: tag ? { website: tag.website } : {},
    };
  }

  async function readState(win) {
    const a = apiOf(win);
    if (!a) return null;
    const st = S.safe(() => a.getConsentState(), {}) || {};
    return {
      categories: Object.keys(st)
        .filter((k) => !NOT_CATEGORIES.has(k))
        .map((k) => ({ key: k, on: k === "essential" || st[k] === true, alwaysOn: k === "essential" })),
      jurisdiction: null,
      model: null,
      // Termly keeps no record of having applied GPC: with GPC on it turns the
      // categories off, but do_not_sell stays false (checked live).
      gpcApplied: null,
      extra: { doNotSell: typeof st.do_not_sell === "boolean" ? st.do_not_sell : null },
    };
  }

  const inventoryUrl = (ids) =>
    ids && typeof ids.website === "string" && UUID_RE.test(ids.website)
      ? `https://app.termly.io/api/v1/snippets/websites/${ids.website}/cookies?lang=en`
      : null;

  async function readInventory(win, fetchJson) {
    const tag = findScript(win);
    const url = tag && inventoryUrl(tag);
    if (!url || !fetchJson) return null;
    let data = null;
    let note = null;
    try {
      data = await fetchJson(url);
    } catch (e) {
      note = `Couldn't load the Termly cookie list: ${e && e.message ? e.message : e}`;
    }
    const lists = data && data.cookies && typeof data.cookies === "object" && !Array.isArray(data.cookies) ? data.cookies : null;
    if (!lists) return { source: url, unit: "cookies", note: note || "Termly cookie list has an unexpected shape", incomplete: true, categories: [] };
    const categories = [];
    for (const [key, items] of Object.entries(lists)) {
      // "prefix" and any other non-category list Termly adds is skipped unless its items name a category.
      if (!Array.isArray(items) || (!(key in BUCKET) && !items.some((c) => c && c.category === key))) continue;
      const cat = S.category({
        key,
        siteLabel: LABEL[key] || key.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase()),
        bucket: BUCKET[key] || S.bucketFromLabel(key),
        alwaysOn: key === "essential",
      });
      for (const c of items) {
        if (!c || typeof c.name !== "string" || !c.name.trim()) continue;
        cat.cookies.push(S.cookieRow(c.name, { host: typeof c.domain === "string" ? c.domain : null }));
      }
      categories.push(S.countText(cat));
    }
    return { source: url, unit: "cookies", note, categories };
  }

  const adapter = S.register({ id: "termly", name: "Termly", detect, readState, readInventory, inventoryUrl });
  if (typeof module !== "undefined") module.exports = adapter;
})(typeof globalThis !== "undefined" ? globalThis : this);
