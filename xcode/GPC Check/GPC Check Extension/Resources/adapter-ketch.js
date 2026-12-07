// Ketch adapter. Detect: window.ketch (SDK) or the boot.js script tag, whose path
// carries the organization and property codes. State: ketch("getConsent"), whose
// per-purpose `source` says "plugins.gpc" when Ketch applied GPC. Inventory: the
// property's public config.json on global.ketchcdn.com (the page loads it too).
(function (root) {
  const S = root.GPCCMP || require("./cmp-schema.js");

  const SCRIPT_RE = /^https:\/\/global\.ketchcdn\.com\/web\/v3\/config\/([\w-]+)\/([\w-]+)\/boot\.js/;
  const CODE_RE = /^[\w-]{1,64}$/;
  // Ketch's canonical purposes seen in the captured config, mapped to GPC
  // Check's buckets. Anything else falls back to the purpose's name.
  const CANON_BUCKET = {
    essential_services: "necessary",
    analytics: "performance",
    behavioral_advertising: "targeting",
    personalization: "functional",
  };

  function findScript(win) {
    for (const s of win.document.querySelectorAll('script[src*="ketchcdn.com"]')) {
      const m = SCRIPT_RE.exec(s.src);
      if (m) return { src: s.src, org: m[1], property: m[2] };
    }
    return null;
  }

  // boot.js installs window.ketch as a stub that queues calls in
  // window.semaphore (starting with ["init", config]) until the SDK loads and
  // drains it. A stub with calls still queued means the SDK isn't running.
  const sdkUp = (win) => typeof win.ketch === "function" && !(Array.isArray(win.semaphore) && win.semaphore.length > 0);

  const call = (win, cmd, ms) => S.withTimeout((done) => win.ketch(cmd, done), ms);

  function detect(win) {
    const ready = sdkUp(win);
    const tag = findScript(win);
    return {
      found: ready || !!tag,
      ready,
      via: ready ? "SDK" : tag ? "script tag" : null,
      scriptUrl: tag ? tag.src : null,
      ids: tag ? { org: tag.org, property: tag.property } : {},
    };
  }

  async function readState(win) {
    if (!sdkUp(win)) return null;
    const consent = await call(win, "getConsent");
    if (!consent || typeof consent !== "object") return null;
    const jurisdiction = await call(win, "getJurisdiction", 1000);
    const purposes = consent.purposes && typeof consent.purposes === "object" ? consent.purposes : {};
    const source = consent.source && typeof consent.source === "object" ? consent.source : {};
    const sources = Object.values(source).map(String);
    return {
      categories: Object.keys(purposes).map((k) => ({ key: k, on: purposes[k] === true, alwaysOn: false })),
      jurisdiction: typeof jurisdiction === "string" ? jurisdiction : null,
      model: null,
      // Ketch marks every purpose it set from the GPC signal with source "plugins.gpc".
      gpcApplied: sources.some((s) => s === "plugins.gpc") ? true : null,
      extra: {
        isGpcEnabled: consent.isGpcEnabled ?? null,
        source,
        usp: consent.protocols && typeof consent.protocols.usps === "string" ? consent.protocols.usps : null,
      },
    };
  }

  // The config for the environment and jurisdiction the SDK resolved. Only
  // plain codes go into the URL; the background checks it against its allow-list too.
  const inventoryUrl = ({ org, property, environment, jurisdiction, language = "en" }) =>
    [org, property, environment, jurisdiction, language].every((c) => typeof c === "string" && CODE_RE.test(c))
      ? `https://global.ketchcdn.com/web/v3/config/${org}/${property}/${environment}/${jurisdiction}/${language}/config.json`
      : null;

  const bucketOf = (p) => {
    for (const c of p.canonicalPurposeCodes || []) if (CANON_BUCKET[c]) return CANON_BUCKET[c];
    return S.bucketFromLabel(p.name);
  };

  async function readInventory(win, fetchJson) {
    const tag = findScript(win);
    if (!tag || !fetchJson || !sdkUp(win)) return null;
    const env = await call(win, "getEnvironment", 1000);
    const jurisdiction = await call(win, "getJurisdiction", 1000);
    const url = inventoryUrl({
      org: tag.org,
      property: tag.property,
      environment: (env && typeof env === "object" ? env.code : env) || "production",
      jurisdiction: typeof jurisdiction === "string" ? jurisdiction : "default",
    });
    if (!url) return null;
    let data = null;
    let note = null;
    try {
      data = await fetchJson(url);
    } catch (e) {
      note = `Couldn't load the Ketch configuration: ${e && e.message ? e.message : e}`;
    }
    const purposes = data && Array.isArray(data.purposes) ? data.purposes : null;
    if (!purposes) {
      return { source: url, unit: "cookies", note: note || "Ketch configuration has no purposes list", incomplete: true, categories: [] };
    }
    const categories = purposes
      .filter((p) => p && typeof p.code === "string")
      .map((p) => {
        const cat = S.category({
          key: p.code,
          siteLabel: p.name || p.code,
          bucket: bucketOf(p),
          // "disclosure" purposes are only disclosed, never asked for, so they stay on.
          alwaysOn: p.legalBasisCode === "disclosure",
        });
        for (const c of Array.isArray(p.cookies) ? p.cookies : []) {
          if (!c || !c.name) continue;
          cat.cookies.push(S.cookieRow(c.name, { vendor: typeof c.serviceProvider === "string" ? c.serviceProvider.trim() || null : null }));
        }
        return S.countText(cat);
      });
    return { source: url, unit: "cookies", note, categories };
  }

  const adapter = S.register({ id: "ketch", name: "Ketch", detect, readState, readInventory, inventoryUrl });
  if (typeof module !== "undefined") module.exports = adapter;
})(typeof globalThis !== "undefined" ? globalThis : this);
