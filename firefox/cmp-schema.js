// Shared by every CMP adapter. Runs in the page's JS world (injected before the
// adapters) and in Node for tests. Defines the normalized schema:
//
// detect(win)        -> { found, ready, via, scriptUrl, ids }
// readState(win)     -> { categories: [{ key, on, alwaysOn }], jurisdiction, model, gpcApplied, extra }
// readInventory(win, fetchJson)
//                    -> { source, unit, note, categories: [category()] }
// hints(win)         -> optional: [evidence strings] that the page expects this
//                       CMP even though detect() found nothing (its loader was
//                       blocked, so no script tag was ever added)
(function (root) {
  const BUCKETS = [
    { id: "necessary", label: "Strictly necessary" },
    { id: "performance", label: "Performance" },
    { id: "functional", label: "Functional" },
    { id: "targeting", label: "Targeting/Advertising" },
    { id: "social", label: "Social media" },
    { id: "other", label: "Other" },
  ];

  // Order matters: "social" before "targeting" so "Social Media Cookies" isn't
  // caught by a broader rule; "necessary" before "functional" because OneTrust
  // sites often say "necessary for the website to function".
  const LABEL_RULES = [
    ["social", /social/i],
    ["necessary", /necessary|essential|required|strict/i],
    ["targeting", /target|advertis|marketing|\bads?\b|sale|sharing|retarget/i],
    ["performance", /performance|analytic|statistic|measure/i],
    ["functional", /function|preference|personali[sz]/i],
  ];

  function bucketFromLabel(label) {
    if (!label) return "other";
    for (const [bucket, re] of LABEL_RULES) if (re.test(label)) return bucket;
    return "other";
  }

  const clip = (s, n = 300) => (typeof s === "string" && s.length > n ? `${s.slice(0, n)}…` : s ?? null);

  function category(init) {
    return {
      key: String(init.key),
      siteLabel: init.siteLabel || String(init.key),
      bucket: init.bucket || "other",
      parent: init.parent || null, // { key, label } for OneTrust BRANCH groups
      alwaysOn: !!init.alwaysOn,
      services: [], // { name, vendor }
      cookies: [], // { name, host, rule, vendor, thirdParty }
      hosts: [], // { host, name }
      scripts: [], // { name, rule, vendor }   rule is a regex source
      storage: [], // { name, rule, vendor }
      declared: { count: 0, text: "0" },
    };
  }

  const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

  // CMP callbacks can be sync or async, and some never fire. Resolves with the
  // first value passed to done(), or null after ms (or if fn throws).
  const withTimeout = (fn, ms = 1500) =>
    new Promise((resolve) => {
      let done = false;
      const finish = (v) => {
        if (!done) {
          done = true;
          resolve(v === undefined ? null : v);
        }
      };
      setTimeout(() => finish(null), ms);
      try {
        fn(finish);
      } catch {
        finish(null);
      }
    });

  // Calls fn and returns its value, or fallback if it throws or returns undefined.
  const safe = (fn, fallback = null) => {
    try {
      const v = fn();
      return v === undefined ? fallback : v;
    } catch {
      return fallback;
    }
  };

  // A declared cookie name with a wildcard (CookieYes, Ketch and iubenda use
  // "*", Termly "#") becomes a glob rule; a plain name needs none.
  const cookieRow = (name, extra = {}) => {
    const n = String(name).trim();
    const glob = /[*#]/.test(n) ? n.replace(/#/g, "*") : null;
    return { name: n, rule: glob, host: null, vendor: null, ...extra };
  };

  const countText = (cat, unit = "cookie") => {
    const n = cat.cookies.length + cat.hosts.length + cat.scripts.length + cat.storage.length;
    const parts = [];
    if (cat.cookies.length) parts.push(plural(cat.cookies.length, "cookie"));
    if (cat.hosts.length) parts.push(plural(cat.hosts.length, "host"));
    if (cat.scripts.length) parts.push(plural(cat.scripts.length, "script"));
    if (cat.storage.length) parts.push(`${cat.storage.length} localStorage`);
    cat.declared = { count: n, text: parts.length > 1 ? `${plural(n, "item")} (${parts.join(", ")})` : parts[0] || plural(0, unit) };
    return cat;
  };

  const api = {
    BUCKETS,
    bucketFromLabel,
    category,
    clip,
    plural,
    withTimeout,
    safe,
    cookieRow,
    countText,
    adapters: {},
    register(adapter) {
      api.adapters[adapter.id] = adapter;
      return adapter;
    },
  };

  if (!root.GPCCMP) root.GPCCMP = api;
  if (typeof module !== "undefined") module.exports = root.GPCCMP;
})(typeof globalThis !== "undefined" ? globalThis : this);
