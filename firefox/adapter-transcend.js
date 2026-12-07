// Transcend adapter. Detect: window.airgap (SDK) or the airgap.js script tag on
// transcend-cdn.com. State: airgap.getConsent(); the CMP's own GPC record is
// airgap.getPrivacySignals(), which holds "GPC" when it saw the signal.
// Inventory: the rules airgap.js carries (purposeMap: host -> purposes,
// cookies: name or regex -> purposes). The API doesn't list them, so they are
// read from the script's text, fetched again by the background.
(function (root) {
  const S = root.GPCCMP || require("./cmp-schema.js");

  const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
  const SCRIPT_RE = new RegExp(`^https://transcend-cdn\\.com/(cm|cm-test)/(${UUID})/airgap\\.js(?:[?#]|$)`, "i");
  const BUCKET = {
    Essential: "necessary",
    Functional: "functional",
    Analytics: "performance",
    Advertising: "targeting",
    Marketing: "targeting",
    SaleOfInfo: "targeting",
  };
  const LABEL = { SaleOfInfo: "Sale of personal information" };

  const apiOf = (win) => (win.airgap && typeof win.airgap.getConsent === "function" ? win.airgap : null);
  const list = (v) => (v == null ? [] : Array.isArray(v) ? v : typeof v[Symbol.iterator] === "function" && typeof v !== "string" ? [...v] : []);

  function findScript(win) {
    for (const s of win.document.querySelectorAll('script[src*="transcend-cdn.com"]')) {
      const m = SCRIPT_RE.exec(s.src);
      if (m) return { src: s.src, env: m[1].toLowerCase(), bundle: m[2].toLowerCase() };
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
      ids: tag ? { bundle: tag.bundle, env: tag.env } : {},
    };
  }

  async function readState(win) {
    const a = apiOf(win);
    if (!a) return null;
    const consent = S.safe(() => a.getConsent(), {}) || {};
    const purposes = consent.purposes && typeof consent.purposes === "object" ? consent.purposes : {};
    const types = S.safe(() => a.getPurposeTypes(), {}) || {};
    const signals = list(S.safe(() => a.getPrivacySignals())).map(String);
    const regimes = list(S.safe(() => a.getRegimes())).map(String);
    // Purposes the site set to switch off on GPC, and which of them are off now.
    const gpcPurposes = Object.keys(types).filter((k) => list(types[k] && types[k].optOutSignals).includes("GPC"));
    const gpcOff = gpcPurposes.filter((k) => purposes[k] === false);
    return {
      // "Auto" means the purpose follows the regime's default and no choice was
      // made. In the captured US session trackers loaded under it, so it shows as on.
      categories: Object.keys(purposes).map((k) => ({
        key: k,
        on: purposes[k] === true || purposes[k] === "Auto",
        alwaysOn: !!(types[k] && types[k].essential),
      })),
      jurisdiction: regimes.length && !(regimes.length === 1 && regimes[0] === "Unknown") ? regimes.join(", ") : null,
      model: null,
      gpcApplied: signals.includes("GPC") && gpcOff.length > 0 ? true : null,
      extra: {
        privacySignals: signals.join(", ") || null,
        gpcPurposes: gpcPurposes.join(", ") || null,
        confirmed: typeof consent.confirmed === "boolean" ? consent.confirmed : null,
      },
    };
  }

  // Reads the JSON literal (object or array) that starts right after `key:` in
  // the script text. Returns null when the key is missing or the value is not
  // valid JSON. `from` lets a caller skip to a known prefix.
  function literalAfter(text, key, from = 0) {
    const at = text.indexOf(`${key}:`, from);
    if (at < 0) return null;
    const start = at + key.length + 1;
    const open = text[start];
    if (open !== "{" && open !== "[") return null;
    let depth = 0;
    let inStr = false;
    let esc = false;
    const end = Math.min(text.length, start + 2000000);
    for (let i = start; i < end; i++) {
      const ch = text[i];
      if (inStr) {
        if (esc) esc = false;
        else if (ch === "\\") esc = true;
        else if (ch === '"') inStr = false;
      } else if (ch === '"') inStr = true;
      else if (ch === "{" || ch === "[") depth++;
      else if (ch === "}" || ch === "]") {
        if (--depth === 0) {
          try {
            return JSON.parse(text.slice(start, i + 1));
          } catch {
            return null;
          }
        }
      }
    }
    return null;
  }

  function rulesFrom(text) {
    if (typeof text !== "string") return null;
    const purposeMap = literalAfter(text, "purposeMap");
    // "cookies:" appears more than once in the bundle; the rule list is the one holding {"cookie": ...}.
    const ci = text.indexOf('cookies:[{"cookie"');
    const cookies = ci >= 0 ? literalAfter(text, "cookies", ci) : null;
    if (!purposeMap && !cookies) return null;
    return {
      purposeMap: purposeMap && typeof purposeMap === "object" && !Array.isArray(purposeMap) ? purposeMap : {},
      cookies: Array.isArray(cookies) ? cookies : [],
    };
  }

  const inventoryUrl = (ids) =>
    ids && typeof ids.bundle === "string" && new RegExp(`^${UUID}$`, "i").test(ids.bundle) && (ids.env === "cm" || ids.env === "cm-test")
      ? `https://transcend-cdn.com/${ids.env}/${ids.bundle}/airgap.js`
      : null;

  async function readInventory(win, fetchText) {
    const tag = findScript(win);
    const url = tag && inventoryUrl(tag);
    if (!url || !fetchText) return null;
    let text = null;
    let note = null;
    try {
      text = await fetchText(url);
    } catch (e) {
      note = `Couldn't load the Transcend rules: ${e && e.message ? e.message : e}`;
    }
    const rules = rulesFrom(text);
    if (!rules) return { source: url, unit: "items", note: note || "No rules found in airgap.js", incomplete: true, categories: [] };
    const types = S.safe(() => apiOf(win).getPurposeTypes(), {}) || {};
    const byKey = new Map();
    const catOf = (p) => {
      if (typeof p !== "string" || !p) return null;
      if (!byKey.has(p)) {
        byKey.set(
          p,
          S.category({
            key: p,
            siteLabel: LABEL[p] || p.replace(/([a-z])([A-Z])/g, "$1 $2"),
            bucket: BUCKET[p] || S.bucketFromLabel(p),
            alwaysOn: p === "Essential" || !!(types[p] && types[p].essential),
          })
        );
      }
      return byKey.get(p);
    };
    for (const [host, purposes] of Object.entries(rules.purposeMap)) {
      for (const p of Array.isArray(purposes) ? purposes : []) {
        const cat = catOf(p);
        if (cat) cat.hosts.push({ host: String(host).toLowerCase(), name: null });
      }
    }
    for (const c of rules.cookies) {
      if (!c || typeof c.cookie !== "string" || !c.cookie) continue;
      for (const p of Array.isArray(c.purposes) ? c.purposes : []) {
        const cat = catOf(p);
        if (cat) cat.cookies.push({ name: c.cookie, rule: c.regex === true ? c.cookie : null, host: null, vendor: null });
      }
    }
    return { source: url, unit: "items", note, categories: [...byKey.values()].map((c) => S.countText(c, "item")) };
  }

  const adapter = S.register({ id: "transcend", name: "Transcend", detect, readState, readInventory, inventoryUrl, rulesFrom });
  if (typeof module !== "undefined") module.exports = adapter;
})(typeof globalThis !== "undefined" ? globalThis : this);
