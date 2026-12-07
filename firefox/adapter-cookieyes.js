// CookieYes adapter. Detect: getCkyConsent() (SDK) or the script tag
// cdn-cookieyes.com/client_data/<site>/script.js. State: getCkyConsent().
// Inventory: the categories, cookies and blocked providers the running script
// holds (window.cookieyes._ckyStore); there is no public file with the
// categories, so a blocked script has no inventory.
(function (root) {
  const S = root.GPCCMP || require("./cmp-schema.js");

  const SCRIPT_RE = /^https:\/\/cdn-cookieyes\.com\/client_data\/([\w-]+)\/script\.js/;
  const BUCKET = { necessary: "necessary", functional: "functional", analytics: "performance", performance: "performance", advertisement: "targeting" };
  const HOST_RE = /^\.?([a-z0-9-]+\.)+[a-z]{2,}$/i;

  const ready = (win) => typeof win.getCkyConsent === "function";
  const storeOf = (win) => S.safe(() => win.cookieyes._ckyStore);

  function findScript(win) {
    for (const s of win.document.querySelectorAll('script[src*="cdn-cookieyes.com"]')) {
      const m = SCRIPT_RE.exec(s.src);
      if (m) return { src: s.src, site: m[1] };
    }
    return null;
  }

  function detect(win) {
    const up = ready(win);
    const tag = findScript(win);
    return {
      found: up || !!tag,
      ready: up,
      via: up ? "SDK" : tag ? "script tag" : null,
      scriptUrl: tag ? tag.src : null,
      ids: tag ? { site: tag.site } : {},
    };
  }

  async function readState(win) {
    if (!ready(win)) return null;
    const c = S.safe(() => win.getCkyConsent(), {}) || {};
    const cats = c.categories && typeof c.categories === "object" ? c.categories : {};
    const st = storeOf(win) || {};
    const cfg = st._bannerConfig || {};
    return {
      categories: Object.keys(cats).map((k) => ({ key: k, on: k === "necessary" || cats[k] === true, alwaysOn: k === "necessary" })),
      jurisdiction: null,
      model: typeof c.activeLaw === "string" ? c.activeLaw.toUpperCase() : null,
      // CookieYes keeps no record of having applied GPC. Whether it would: the
      // site's respectGPC setting (off on cookieyes.com itself, checked live).
      gpcApplied: null,
      extra: {
        actionTaken: typeof c.isUserActionCompleted === "boolean" ? c.isUserActionCompleted : null,
        gpcSeen: typeof st._gpcStatus === "boolean" ? st._gpcStatus : null,
        respectGPC: typeof cfg.respectGPC === "boolean" ? cfg.respectGPC : null,
      },
    };
  }

  const label = (slug) => slug.charAt(0).toUpperCase() + slug.slice(1).replace(/[-_]/g, " ");

  async function readInventory(win) {
    if (!ready(win)) return null;
    const st = storeOf(win);
    const cats = st && Array.isArray(st._categories) ? st._categories : null;
    if (!cats) return { source: "CookieYes script (page)", unit: "cookies", note: "The CookieYes script holds no category list", incomplete: true, categories: [] };
    const byKey = new Map();
    const out = [];
    for (const c of cats) {
      if (!c || typeof c.slug !== "string" || byKey.has(c.slug)) continue;
      const cat = S.category({ key: c.slug, siteLabel: label(c.slug), bucket: BUCKET[c.slug] || S.bucketFromLabel(c.slug), alwaysOn: !!c.isNecessary });
      for (const k of Array.isArray(c.cookies) ? c.cookies : []) {
        if (!k || typeof k.cookieID !== "string" || !k.cookieID.trim()) continue;
        cat.cookies.push(S.cookieRow(k.cookieID, { host: typeof k.domain === "string" ? k.domain : null }));
      }
      byKey.set(c.slug, cat);
      out.push(cat);
    }
    // Providers the script blocks until consent: "url" is a host or a
    // host/path, with alternatives separated by "|". Hosts are kept.
    for (const p of Array.isArray(st._providersToBlock) ? st._providersToBlock : []) {
      if (!p || typeof p.url !== "string") continue;
      const hosts = p.url.split("|").map((u) => u.trim().split("/")[0]).filter((h) => HOST_RE.test(h));
      for (const key of Array.isArray(p.categories) ? p.categories : []) {
        const cat = byKey.get(key);
        if (!cat) continue;
        for (const h of hosts) {
          const host = h.replace(/^\./, "").toLowerCase();
          if (!cat.hosts.some((x) => x.host === host)) cat.hosts.push({ host, name: null });
        }
      }
    }
    return { source: "CookieYes script (page)", unit: "cookies", note: null, categories: out.map((c) => S.countText(c)) };
  }

  const adapter = S.register({ id: "cookieyes", name: "CookieYes", detect, readState, readInventory });
  if (typeof module !== "undefined") module.exports = adapter;
})(typeof globalThis !== "undefined" ? globalThis : this);
