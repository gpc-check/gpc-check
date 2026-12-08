// iubenda adapter. Detect: window._iub.cs.api (SDK) or iubenda's Cookie
// Solution script tags; the cookie policy id comes from the site's config
// script (cs.iubenda.com/cookie-solution/confs/js/<id>.js) or from
// _iub.csConfiguration. State: _iub.cs.api.getPurposesState(): purposes 1-5
// plus the US opt-outs s (sale), sh (sharing), adv (targeted ads).
// Inventory: the public cookie policy (iubenda.com/api/privacy-policy/<id>/
// cookie-policy/no-markup), HTML inside JSON, read as text: purpose (h3),
// service (h4, with its company) and the cookie names listed under
// "Trackers duration".
(function (root) {
  const S = root.GPCCMP || require("./cmp-schema.js");

  const CONF_RE = /^https:\/\/cs\.iubenda\.com\/cookie-solution\/confs\/js\/(\d{1,12})\.js/;
  const CS_RE = /^https:\/\/cdn\.iubenda\.com\/cs\/(?:[\w.-]+\/)*iubenda_cs\.js/;
  // iubenda's fixed purpose ids, the same in the state and the policy headings.
  const PURPOSES = {
    1: { label: "Necessary", bucket: "necessary" },
    2: { label: "Functionality", bucket: "functional" },
    3: { label: "Experience", bucket: "functional" },
    4: { label: "Measurement", bucket: "performance" },
    5: { label: "Marketing", bucket: "targeting" },
    s: { label: "Sale (US opt-out)", bucket: "targeting" },
    sh: { label: "Sharing (US opt-out)", bucket: "targeting" },
    adv: { label: "Targeted advertising (US opt-out)", bucket: "targeting" },
  };
  const ID_BY_HEADING = { necessary: "1", functionality: "2", experience: "3", measurement: "4", marketing: "5" };

  const apiOf = (win) => {
    const a = S.safe(() => win._iub.cs.api);
    return a && typeof a.getPurposesState === "function" ? a : null;
  };

  function findScripts(win) {
    let conf = null;
    let cs = null;
    for (const s of win.document.querySelectorAll('script[src*="iubenda.com"]')) {
      const m = CONF_RE.exec(s.src);
      if (m && !conf) conf = { src: s.src, policy: m[1] };
      else if (CS_RE.test(s.src) && !cs) cs = { src: s.src };
    }
    return { conf, cs };
  }

  function policyOf(win, tags) {
    if (tags.conf) return tags.conf.policy;
    const id = S.safe(() => win._iub.csConfiguration.cookiePolicyId);
    return (typeof id === "number" || typeof id === "string") && /^\d{1,12}$/.test(String(id)) ? String(id) : null;
  }

  function detect(win) {
    const a = apiOf(win);
    const tags = findScripts(win);
    const tag = tags.cs || tags.conf;
    const policy = policyOf(win, tags);
    return {
      found: !!a || !!tag,
      ready: !!a,
      via: a ? "SDK" : tag ? "script tag" : null,
      scriptUrl: tag ? tag.src : null,
      ids: policy ? { policy } : {},
    };
  }

  const bool = (v) => (typeof v === "boolean" ? v : null);

  async function readState(win) {
    const a = apiOf(win);
    if (!a) return null;
    const p = S.safe(() => a.getPurposesState(), {}) || {};
    const flag = (f) => {
      const v = S.safe(() => a[f]());
      return typeof v === "boolean" ? v : null;
    };
    const gdpr = flag("gdprApplies");
    const ccpa = flag("ccpaApplies");
    return {
      categories: Object.keys(p).map((k) => ({ key: k, on: k === "1" || p[k] === true, alwaysOn: k === "1" })),
      jurisdiction: [gdpr ? "GDPR" : null, ccpa ? "US" : null].filter(Boolean).join(", ") || null,
      model: null,
      // iubenda keeps no record of having applied GPC: with GPC on it sets
      // s, sh and adv to false, the same as a user's opt-out (checked live).
      gpcApplied: null,
      extra: {
        // US opt-outs: false = opted out of sale (s), sharing (sh), targeted ads (adv).
        usOptOuts: S.safe(() => ({ s: bool(p.s), sh: bool(p.sh), adv: bool(p.adv) }), null),
        ccpaApplies: ccpa,
        ccpaOptedOut: flag("isCcpaOptedOut"),
        preferenceExpressed: flag("isPreferenceExpressed"),
      },
    };
  }

  const inventoryUrl = (ids) =>
    ids && /^\d{1,12}$/.test(String(ids.policy || "")) ? `https://www.iubenda.com/api/privacy-policy/${ids.policy}/cookie-policy/no-markup` : null;

  const ENT = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'", apos: "'", nbsp: " " };
  const text = (html) =>
    String(html)
      .replace(/<[^>]*>/g, " ")
      .replace(/&(amp|lt|gt|quot|#39|apos|nbsp);/g, (m, e) => ENT[e])
      .replace(/\s+/g, " ")
      .trim();

  // Parses the "How this Website uses Trackers" section of the policy HTML.
  function parsePolicy(html) {
    if (typeof html !== "string") return null;
    const a = html.search(/<h2[^>]*id="trackers-usage"/);
    if (a < 0) return null;
    const b = html.indexOf("<h2", a + 3);
    const section = html.slice(a, b > 0 ? b : html.length);
    const out = [];
    for (const chunk of section.split(/<h3[^>]*>/).slice(1)) {
      const end = chunk.indexOf("</h3>");
      if (end < 0) continue;
      const heading = text(chunk.slice(0, end));
      const body = chunk.slice(end);
      const services = [];
      const cookies = new Map(); // name -> vendor
      let svc = null;
      // Cookie lists come as "Trackers duration: <ul>" (technical trackers) or
      // "<h5>Trackers duration:</h5> <ul>" (each third-party service).
      const tok = /<h4[^>]*>([\s\S]*?)<\/h4>|Company:\s*<\/span>([^<]*)|Trackers duration:\s*(?:<\/h5>|<\/p>)?\s*<ul>([\s\S]*?)<\/ul>/g;
      let m;
      while ((m = tok.exec(body))) {
        if (m[1] != null) {
          const name = text(m[1]);
          // "Trackers managed by ..." headings group services; they aren't one.
          svc = /^trackers managed/i.test(name) ? null : { name, vendor: null };
          if (svc) services.push(svc);
        } else if (m[2] != null) {
          if (svc && !svc.vendor) svc.vendor = text(m[2]) || null;
        } else {
          for (const li of m[3].match(/<li>[\s\S]*?<\/li>/g) || []) {
            const t = text(li);
            const i = t.indexOf(": ");
            const name = (i > 0 ? t.slice(0, i) : t).trim();
            if (name && name.length <= 200 && !cookies.has(name)) cookies.set(name, svc ? svc.vendor || svc.name : null);
          }
        }
      }
      if (services.length || cookies.size) out.push({ heading, services, cookies });
    }
    return out;
  }

  async function readInventory(win, fetchJson) {
    const tags = findScripts(win);
    const url = inventoryUrl({ policy: policyOf(win, tags) });
    if (!url || !fetchJson || !apiOf(win)) return null;
    let data = null;
    let note = null;
    try {
      data = await fetchJson(url);
    } catch (e) {
      note = `Couldn't load the iubenda cookie policy: ${e && e.message ? e.message : e}`;
    }
    const parsed = data && typeof data.content === "string" ? parsePolicy(data.content) : null;
    if (!parsed) return { source: url, unit: "cookies", note: note || "The iubenda cookie policy has no trackers section", incomplete: true, categories: [] };
    const categories = parsed.map((p) => {
      const key = ID_BY_HEADING[p.heading.toLowerCase()] || p.heading;
      const known = PURPOSES[key];
      const cat = S.category({
        key,
        siteLabel: p.heading,
        bucket: known ? known.bucket : S.bucketFromLabel(p.heading),
        alwaysOn: key === "1",
      });
      cat.services = p.services.map((s) => ({ name: s.name, vendor: s.vendor }));
      for (const [name, vendor] of p.cookies) cat.cookies.push(S.cookieRow(name, { vendor }));
      return S.countText(cat);
    });
    return { source: url, unit: "cookies", note, categories };
  }

  const adapter = S.register({ id: "iubenda", name: "iubenda", detect, readState, readInventory, inventoryUrl, parsePolicy, PURPOSES });
  if (typeof module !== "undefined") module.exports = adapter;
})(typeof globalThis !== "undefined" ? globalThis : this);
