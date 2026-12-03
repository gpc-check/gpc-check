// Shared by every CMP adapter. Runs in the page's JS world (injected before the
// adapters) and in Node for tests. Defines the normalized schema:
//
// detect(win)        -> { found, ready, via, scriptUrl, ids }
// readState(win)     -> { categories: [{ key, on, alwaysOn }], jurisdiction, model, gpcApplied, extra }
// readInventory(win, fetchJson)
//                    -> { source, unit, note, categories: [category()] }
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

  const api = {
    BUCKETS,
    bucketFromLabel,
    category,
    clip,
    plural,
    adapters: {},
    register(adapter) {
      api.adapters[adapter.id] = adapter;
      return adapter;
    },
  };

  if (!root.GPCCMP) root.GPCCMP = api;
  if (typeof module !== "undefined") module.exports = root.GPCCMP;
})(typeof globalThis !== "undefined" ? globalThis : this);
