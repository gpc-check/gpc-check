// OneTrust adapter. Detect: script[data-domain-script]; data: OneTrust.GetDomainData().
(function (root) {
  const S = root.GPCCMP || require("./cmp-schema.js");

  const ID_BUCKET = { C0001: "necessary", C0002: "performance", C0003: "functional", C0004: "targeting", C0005: "social" };

  function domainData(win) {
    try {
      const ot = win.OneTrust;
      if (!ot || typeof ot.GetDomainData !== "function") return null;
      const d = ot.GetDomainData();
      return d && Array.isArray(d.Groups) ? d : null;
    } catch {
      return null;
    }
  }

  function detect(win) {
    const doc = win.document;
    const tag =
      doc.querySelector("script[data-domain-script]") ||
      doc.querySelector('script[src*="cookielaw.org"], script[src*="cookiepro.com"], script[src*="cdn.onetrust.com"]');
    const ready = !!domainData(win);
    return {
      found: ready || !!tag,
      ready,
      via: ready ? "SDK" : tag ? "script tag" : null,
      scriptUrl: tag ? tag.src || null : null,
      ids: { domainScript: tag ? tag.getAttribute("data-domain-script") : null },
    };
  }

  // Groups is normally a flat list that already includes children; some
  // versions only nest them under SubGroups. Walk both, de-duplicate by id.
  function allGroups(d) {
    const seen = new Map();
    const walk = (list, parentId) => {
      for (const g of list || []) {
        const id = g.OptanonGroupId || g.CustomGroupId;
        if (!id) continue;
        if (!seen.has(id)) seen.set(id, { g, parentId: g.Parent || parentId || null });
        walk(g.SubGroups, id);
      }
    };
    walk(d.Groups, null);
    return seen;
  }

  const isBranch = (g) => g.Type === "BRANCH";
  const alwaysOn = (g) => typeof g.Status === "string" && g.Status.toLowerCase() === "always active";

  async function readState(win) {
    const d = domainData(win);
    if (!d) return null;
    // OnetrustActiveGroups is set once OneTrust has loaded consent. Before
    // that, state is unknown (null), not "off".
    const known = typeof win.OnetrustActiveGroups === "string";
    const active = new Set(known ? win.OnetrustActiveGroups.split(",").filter(Boolean) : []);
    const categories = [];
    for (const [id, { g }] of allGroups(d)) {
      categories.push({ key: id, on: alwaysOn(g) ? true : known ? active.has(id) : null, alwaysOn: alwaysOn(g), branch: isBranch(g) });
    }
    let geo = null;
    try {
      geo = win.OneTrust.getGeolocationData ? win.OneTrust.getGeolocationData() : null;
    } catch {}
    return {
      categories,
      jurisdiction: geo ? [geo.country, geo.state].filter(Boolean).join("-").toLowerCase() || null : null,
      model: (d.ConsentModel && d.ConsentModel.Name) || null,
      gpcApplied: null, // read from the OptanonConsent cookie by the background
      extra: { activeGroups: win.OnetrustActiveGroups || null },
    };
  }

  async function readInventory(win) {
    const d = domainData(win);
    if (!d) return null;
    const groups = allGroups(d);
    const out = [];
    for (const [id, { g, parentId }] of groups) {
      if (isBranch(g)) continue;
      const p = parentId && groups.get(parentId);
      const parent = p ? { key: parentId, label: p.g.GroupName || parentId } : null;
      const cat = S.category({
        key: id,
        siteLabel: g.GroupName,
        bucket: ID_BUCKET[id] || bucketOf(g.GroupName, parent),
        parent,
        alwaysOn: alwaysOn(g),
      });
      // Group.Cookies already contains the cookies listed under each host, so
      // de-duplicate by name + host while walking all three lists.
      // Group.Cookies repeats the cookies of every declared host, so the same
      // cookie arrives first as "not third-party" and again from Hosts[]; keep
      // the third-party flag from whichever source has it.
      const seen = new Map();
      const addCookie = (c, thirdParty) => {
        const k = `${c.Name}\u0000${c.Host || ""}`;
        if (seen.has(k)) {
          if (thirdParty || c.isThirdParty === true) seen.get(k).thirdParty = true;
          return;
        }
        const row = {
          name: c.Name,
          host: c.Host || null,
          rule: c.patternKey || null,
          vendor: null,
          thirdParty: thirdParty || c.isThirdParty === true,
          session: c.IsSession === true,
          days: c.Length ?? null,
        };
        seen.set(k, row);
        cat.cookies.push(row);
      };
      for (const c of g.Cookies || []) addCookie(c, false);
      for (const c of g.FirstPartyCookies || []) addCookie(c, false);
      for (const h of g.Hosts || []) {
        cat.hosts.push({ host: h.HostName, name: h.DisplayName || h.HostName, cookies: (h.Cookies || []).length });
        for (const c of h.Cookies || []) addCookie({ ...c, Host: c.Host || h.HostName }, true);
      }
      cat.declared = {
        count: cat.cookies.length,
        text: `${S.plural(cat.cookies.length, "cookie")} · ${S.plural(cat.hosts.length, "host")}`,
      };
      out.push(cat);
    }
    return { source: "OneTrust.GetDomainData()", unit: "cookies", note: null, categories: out };
  }

  function bucketOf(label, parent) {
    const b = S.bucketFromLabel(label);
    return b === "other" && parent ? S.bucketFromLabel(parent.label) : b;
  }

  const adapter = S.register({ id: "onetrust", name: "OneTrust", detect, readState, readInventory });
  if (typeof module !== "undefined") module.exports = adapter;
})(typeof globalThis !== "undefined" ? globalThis : this);
