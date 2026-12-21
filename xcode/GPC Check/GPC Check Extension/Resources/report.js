// Full report page, opened from the popup as report.html?tab=<id>. Reads the
// tab's record and the site's cached inventory from storage and keeps a copy in
// memory, so the report survives the original tab closing.
const api = globalThis.browser ?? globalThis.chrome;
const A = globalThis.GPCAnalyze;
const BUCKETS = globalThis.GPCCMP.BUCKETS;
const tabId = new URLSearchParams(location.search).get("tab");
const tabKey = `tab:${tabId}`;

let record = null;
let inventory = null;
let hostFilter = "all";

function el(tag, attrs = {}, text) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  if (text != null) n.textContent = text; // never innerHTML: values come from the page
  return n;
}
const $ = (id) => document.getElementById(id);
const bucketLabel = (id) => (BUCKETS.find((b) => b.id === id) || { label: id }).label;

// ---------------- export ----------------
function exportData() {
  return {
    tool: "GPC Check",
    version: record.version,
    url: record.url,
    timestamp: new Date(record.ts).toISOString(),
    gpc: { sent: record.gpcSent, pageSees: record.gpcPage, status: record.gpcStatus, label: record.result.gpcLabel, evidence: record.result.evidence, wellKnown: record.gpcJson },
    status: { id: record.result.status, label: record.result.label },
    cmp: record.cmp,
    consentState: record.state,
    findings: record.findings,
    categories: record.buckets,
    loaded: { totals: record.loaded.totals, hosts: record.loaded.hosts },
    loadedWhileOff: record.offLoaded || null,
    googleConsentMode: record.consentMode || null,
    iabTcf: record.tcf || null,
    cookies: record.cookies || null,
    inventory,
  };
}

function download(name, type, text) {
  const a = el("a", { href: URL.createObjectURL(new Blob([text], { type })), download: name });
  document.body.append(a);
  a.click();
  setTimeout(() => {
    URL.revokeObjectURL(a.href);
    a.remove();
  }, 1000);
}

function fileBase() {
  const d = new Date(record.ts);
  const p = (n) => String(n).padStart(2, "0");
  return `gpc-check-${record.host}-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
}

// ---------------- header ----------------
function renderHeader() {
  $("url").textContent = record.url;
  const meta = $("meta");
  meta.replaceChildren();
  const status = el("span", { class: "chip" });
  const dot = el("span", { class: "dot" });
  dot.style.background = record.result.color;
  status.append(dot, record.result.label);
  meta.append(status);
  if (record.result.gpcStatus !== record.result.status) meta.append(el("span", { class: "chip" }, `GPC: ${record.result.gpcLabel}`));
  meta.append(el("span", { class: "chip" }, `GPC sent: ${record.gpcSent === true ? "yes" : record.gpcSent === false ? "no" : "unknown"}`));
  if (record.result.status === "hidden") meta.append(el("span", { class: "chip warn" }, `Page sees GPC: ${String(record.gpcPage)}`));
  const warn = record.cmp.status === "blocked" || record.cmp.status === "none_trackers";
  meta.append(el("span", { class: warn ? "chip warn" : "chip" }, record.cmp.label));
  if (record.cmp.jurisdiction) meta.append(el("span", { class: "chip" }, `Jurisdiction: ${record.cmp.jurisdiction}`));
  if (record.cmp.model) meta.append(el("span", { class: "chip" }, `Model: ${record.cmp.model}`));
  meta.append(el("span", { class: "chip" }, new Date(record.ts).toLocaleString()));
  meta.append(el("span", { class: "spacer" }));
  const csv = el("button", {}, "Export CSV");
  csv.addEventListener("click", () => download(`${fileBase()}.csv`, "text/csv", A.toCsv(record)));
  const json = el("button", {}, "Export JSON");
  json.addEventListener("click", () => download(`${fileBase()}.json`, "application/json", JSON.stringify(exportData(), null, 2)));
  meta.append(csv, json);

  const ul = $("findings");
  ul.replaceChildren();
  for (const f of record.findings || []) ul.append(el("li", { class: f.level }, f.text));
}

// ---------------- Google Consent Mode ----------------
// Shown, not scored: what the page told Google's tags.
function renderConsentMode() {
  const root = $("consent-mode");
  root.replaceChildren();
  const cm = record.consentMode;
  // Records from before 1.2.0 have no consentMode field at all: say nothing.
  if (!("consentMode" in record)) {
    root.hidden = true;
    return;
  }
  root.hidden = false;
  root.append(el("h2", {}, "Google Consent Mode"));
  if (!cm) {
    root.append(el("p", { class: "sub" }, "No Consent Mode state found: no consent commands in the dataLayer and no consent state in Google's tag."));
    return;
  }
  if (!Object.keys(cm.keys).length) {
    root.append(el("p", { class: "sub" }, "The page's data layer is too long to scan in full (over 5,000 entries), and no consent commands were found in the part scanned. Its Consent Mode state is unknown."));
    return;
  }
  const src = cm.undocumented
    ? "Read from google_tag_data, an undocumented internal of Google's tag (the dataLayer had no consent commands), so it may be incomplete."
    : `Read from the consent commands in the page's ${cm.dataLayer && cm.dataLayer !== "dataLayer" ? `"${cm.dataLayer}" data layer` : "dataLayer"} (${cm.defaults} default, ${cm.updates} update). A consent manager that changes consent another way, such as a Google Tag Manager template, isn't reflected here.`;
  const cut = cm.truncated ? " The data layer is very long or has many region-specific defaults, so not every consent command was read; these values may be incomplete." : "";
  root.append(el("p", { class: "sub" }, `What the page told Google's tags. ${src}${cut} Shown only; it doesn't change the GPC result.`));
  const t = el("table");
  const h = el("tr");
  ["Key", "Default", "Region defaults", "Update", "Now"].forEach((x) => h.append(el("th", {}, x)));
  t.append(h);
  const val = (v) => el("td", { class: v === "granted" ? "on" : v === "denied" ? "off" : "muted" }, v || "–");
  for (const k of A.CM_KEYS) {
    const s = cm.keys[k];
    if (!s) continue;
    const tr = el("tr");
    const key = el("td");
    key.append(el("code", {}, k));
    tr.append(
      key,
      val(s.default),
      el("td", { class: "muted" }, s.regions.map((r) => `${r.value} in ${r.region.join(" ")}`).join("; ") || "–"),
      val(s.update),
      val(s.value)
    );
    t.append(tr);
  }
  root.append(t);
}

// ---------------- IAB TCF ----------------
// The EU framework, with no US opt-out field: shown, not scored.
function renderTcf() {
  const root = $("tcf");
  root.replaceChildren();
  const t = record.tcf;
  if (!t) {
    root.hidden = true;
    return;
  }
  root.hidden = false;
  root.append(el("h2", {}, "IAB TCF (EU consent framework)"));
  const yn = (v) => (v === true ? "yes" : v === false ? "no" : "unknown");
  const head = `TCF has no US opt-out field, so it's shown here and doesn't change the GPC result.`;
  if (t.state !== "read") {
    const why = t.state === "not_ready" ? "The page has the TCF API, but the CMP never reported it was loaded (a stub that queues calls, or still loading), so GPC Check didn't ask for TC data." : "The CMP didn't send its TC data in time.";
    root.append(el("p", { class: "sub" }, `${why} ${head}`));
    return;
  }
  root.append(el("p", { class: "sub" }, `Read with the TCF API's addEventListener, then the listener was removed. The TC string itself isn't kept or decoded. ${head}`));
  const facts = el("table");
  const fact = (k, v) => {
    const tr = el("tr");
    tr.append(el("td", {}, k), el("td", {}, v));
    facts.append(tr);
  };
  fact("GDPR applies", yn(t.gdprApplies));
  fact("CMP status", [t.cmpStatus, t.eventStatus && `event: ${t.eventStatus}`].filter(Boolean).join(", ") || "unknown");
  fact("TC string", t.tcString ? `present (${t.tcStringLength} characters)` : "none yet");
  fact("Vendors with consent", t.vendorConsents == null ? "unknown" : String(t.vendorConsents));
  fact("Vendors with legitimate interest", t.vendorLegitimateInterests == null ? "unknown" : String(t.vendorLegitimateInterests));
  if (t.publisherCC) fact("Publisher country", t.publisherCC);
  root.append(facts);
  const pt = el("table");
  const h = el("tr");
  ["Purpose", "Consent", "Legitimate interest"].forEach((x) => h.append(el("th", {}, x)));
  pt.append(h);
  // A list the CMP didn't send is "unknown", not "no".
  const mark = (list, n) => (!list ? el("td", { class: "muted" }, "unknown") : el("td", { class: list.includes(n) ? "on" : "muted" }, list.includes(n) ? "yes" : "no"));
  for (const [id, name] of Object.entries(A.TCF_PURPOSES)) {
    const n = Number(id);
    const tr = el("tr");
    tr.append(el("td", {}, `${id}. ${name}`), mark(t.purposeConsents, n), mark(t.purposeLegitimateInterests, n));
    pt.append(tr);
  }
  for (const [id, name] of Object.entries(A.TCF_SPECIAL_FEATURES)) {
    const tr = el("tr");
    tr.append(el("td", {}, `Special feature ${id}. ${name}`), mark(t.specialFeatureOptins, Number(id)), el("td", { class: "muted" }, "–"));
    pt.append(tr);
  }
  root.append(pt);
}

// ---------------- Loaded while opted out ----------------
const COOKIE_WHEN = { new: "Set during this load", changed: "Rewritten during this load", present: "Already there at page start" };
const catLabel = (k) => {
  for (const b of record.buckets || []) for (const c of b.categories) if (c.key === k) return `${c.siteLabel} (${b.label})`;
  return k;
};

function renderOffload() {
  const root = $("offload");
  root.replaceChildren();
  const ol = record.offLoaded;
  if (!ol || !ol.offCategories.length) {
    root.hidden = true;
    return;
  }
  root.hidden = false;
  // Cookies already there at page start may predate the opt-out: listed, but
  // not counted as something that loaded anyway.
  const strict = ol.totals.hosts + ol.totals.cookiesNew;
  const oldCookies = ol.totals.cookies - ol.totals.cookiesNew;
  root.classList.toggle("clean", strict === 0 && !ol.totals.hostsShared && !ol.totals.cookiesShared);
  root.append(el("h2", {}, "Loaded while opted out"));
  const gpc = record.gpcSent === true ? "GPC was sent. " : "";
  root.append(
    el("p", { class: "sub" }, `${gpc}Categories off on this page: ${ol.offCategories.map((c) => c.label).join(", ")}. Listed below are hosts that loaded and cookies that were set while one of them was off, and cookies of theirs already there when the page started.`)
  );
  if (!ol.canMatchHosts && !ol.canMatchCookies) {
    root.append(el("p", { class: "muted" }, "This CMP's inventory has no hosts, script rules or cookie rules to match against, so nothing can be checked."));
    return;
  }

  if (ol.hosts.length) {
    root.append(el("h3", {}, `Hosts (${ol.totals.hosts}${ol.totals.hostsShared ? `, plus ${ol.totals.hostsShared} also declared in an on category` : ""})`));
    const t = el("table");
    const h = el("tr");
    ["Host", "Requests", "Off category", "Matched by", "Flags"].forEach((x, i) => h.append(el("th", i === 1 ? { class: "num" } : {}, x)));
    t.append(h);
    for (const r of [...ol.hosts].sort((a, b) => a.alsoOn.length - b.alsoOn.length || b.tracker - a.tracker || b.requests - a.requests)) {
      const tr = el("tr", r.alsoOn.length ? { class: "shared" } : {});
      const cat = el("td", {}, r.categories.map(catLabel).join("; "));
      if (r.alsoOn.length) cat.append(el("div", { class: "parent" }, `also declared in ${r.alsoOn.map(catLabel).join("; ")} (on)`));
      const by = el("td", {}, r.matchedBy || "");
      if (r.rule) by.append(" ", el("code", {}, r.rule));
      const flags = el("td");
      if (r.tracker) flags.append(el("span", { class: "flag tracker" }, "tracker"));
      if (r.social) flags.append(el("span", { class: "flag" }, "social"));
      tr.append(el("td", {}, r.host), el("td", { class: "num" }, r.requests.toLocaleString()), cat, by, flags);
      t.append(tr);
    }
    root.append(t);
  } else if (ol.canMatchHosts) {
    root.append(el("h3", {}, "Hosts"), el("p", { class: "muted" }, "No loaded host matched an off category."));
  } else {
    root.append(el("h3", {}, "Hosts"), el("p", { class: "muted" }, "This CMP doesn't declare hosts, so loaded hosts can't be tied to a category."));
  }

  if (ol.cookies.length) {
    root.append(el("h3", {}, `Cookies (${ol.totals.cookiesNew} set during this load${oldCookies ? `, ${oldCookies} already there at page start` : ""}${ol.totals.cookiesShared ? `, plus ${ol.totals.cookiesShared} also declared in an on category` : ""})`));
    const t = el("table");
    const h = el("tr");
    ["Cookie", "Off category", "When", "Declared as"].forEach((x) => h.append(el("th", {}, x)));
    t.append(h);
    const order = { new: 0, changed: 1, present: 2 };
    for (const r of [...ol.cookies].sort((a, b) => a.alsoOn.length - b.alsoOn.length || order[a.status] - order[b.status] || a.name.localeCompare(b.name))) {
      const tr = el("tr", r.alsoOn.length ? { class: "shared" } : {});
      const cat = el("td", {}, r.categories.map(catLabel).join("; "));
      if (r.alsoOn.length) cat.append(el("div", { class: "parent" }, `also declared in ${r.alsoOn.map(catLabel).join("; ")} (on)`));
      const when = el("td", r.status === "present" ? { class: "muted" } : { class: "off" }, COOKIE_WHEN[r.status] || r.status);
      const rule = el("td");
      if (r.rule && r.rule !== r.name) rule.append(el("code", {}, r.rule));
      tr.append(el("td", {}, r.name), cat, when, rule);
      t.append(tr);
    }
    root.append(t);
    if (ol.cookies.some((r) => r.status === "present")) {
      root.append(el("p", { class: "sub" }, "\"Already there at page start\" cookies may be left over from a visit before GPC was on. Clear this site's cookies and reload to see what gets set fresh."));
    }
  } else if (ol.canMatchCookies) {
    root.append(el("h3", {}, "Cookies"), el("p", { class: "muted" }, "No visible cookie matched an off category."));
  }
}

// ---------------- Categories ----------------
function listTable(headers, rows) {
  const t = el("table");
  const h = el("tr");
  headers.forEach((x) => h.append(el("th", {}, x)));
  t.append(h);
  for (const r of rows.slice(0, 500)) {
    const tr = el("tr");
    r.forEach((x) => tr.append(el("td", {}, x == null ? "" : String(x))));
    t.append(tr);
  }
  if (rows.length > 500) t.append(el("caption", {}, `Showing 500 of ${rows.length}. Export JSON for the full list.`));
  return t;
}

function declaredDetails(cat) {
  const wrap = el("div");
  // The background rewrites cached inventories in a clean shape; still, never
  // let one odd entry break the whole page.
  const list = (v) => (Array.isArray(v) ? v.filter((x) => x && typeof x === "object") : []);
  const section = (title, headers, rows) => {
    if (!rows.length) return;
    // Leave out a column the CMP left blank in every row (e.g. host names that
    // only repeat the host). The first column is the key and always stays.
    const keep = headers.map((_, i) => i === 0 || rows.some((r) => r[i] != null && r[i] !== ""));
    const pick = (a) => a.filter((_, i) => keep[i]);
    const d = el("details");
    d.append(el("summary", {}, `${title} (${rows.length})`), listTable(pick(headers), rows.map(pick)));
    wrap.append(d);
  };
  // Tag managers publish the same tag from several containers; collapse repeats.
  const uniq = new Map();
  for (const s of list(cat.services)) {
    const k = `${s.name}\u0000${s.vendor || ""}`;
    uniq.set(k, { ...s, n: (uniq.get(k) || { n: 0 }).n + 1 });
  }
  section("Services", ["Name", "Vendor", "Declared"], [...uniq.values()].map((s) => [s.name, s.vendor, s.n > 1 ? `×${s.n}` : ""]));
  section("Hosts", ["Host", "Name", "Cookies"], list(cat.hosts).map((h) => [h.host, h.name === h.host ? "" : h.name, h.cookies ?? ""]));
  section("Script rules", ["Name", "Rule", "Vendor"], list(cat.scripts).map((s) => [s.name, s.rule, s.vendor]));
  section("Cookies", ["Name", "Host or rule", "Vendor"], list(cat.cookies).map((c) => [c.name, c.host || c.rule, c.vendor || (c.thirdParty ? "third-party" : "")]));
  section("Local storage", ["Name", "Rule", "Vendor"], list(cat.storage).map((s) => [s.name, s.rule, s.vendor]));
  return wrap;
}

function renderCategories() {
  const root = $("tab-categories");
  root.replaceChildren();
  if (!record.buckets) {
    const st = record.cmp.status;
    root.append(
      el("p", { class: "muted" },
        st === "blocked" && record.cmp.expected ? `${record.cmp.name}'s script never loaded (a script that adds it was blocked), so its categories couldn't be read. Pause the blocker and reload the page.`
          : st === "blocked" ? "The CMP script was blocked, so its categories couldn't be read. Pause the blocker and reload the page."
          : st === "not_loaded" ? `The page refers to ${record.cmp.name}, but its script never loaded.`
          : st === "none" || st === "none_trackers" ? "No consent manager was found on this page."
          : "No inventory is available for this CMP.")
    );
    return;
  }
  const invCats = new Map(((inventory && inventory.categories) || []).map((c) => [c.key, c]));
  const t = el("table");
  const h = el("tr");
  ["Bucket", "Site's label", "State", "Declared", "Loaded hosts", "Cookies seen"].forEach((x, i) => h.append(el("th", i > 2 ? { class: "num" } : {}, x)));
  t.append(h);
  for (const b of record.buckets) {
    if (!b.present) {
      const tr = el("tr");
      tr.append(el("td", { class: "bucket" }, b.label), el("td", { class: "none", colspan: "5" }, b.note));
      t.append(tr);
      continue;
    }
    b.categories.forEach((c, i) => {
      const tr = el("tr");
      const site = el("td", {}, c.siteLabel);
      site.append(el("div", { class: "parent" }, c.parent ? `${c.key}, under ${c.parent.key}${c.parent.label && c.parent.label !== c.parent.key ? ` "${c.parent.label}"` : ""}` : c.key));
      if (invCats.has(c.key)) site.append(declaredDetails(invCats.get(c.key)));
      const state = c.alwaysOn ? ["on", "Always on"] : c.on === true ? ["on", "On"] : c.on === false ? ["off", "Off"] : ["muted", "Unknown"];
      // Anything loaded in a category that is off is the point of the check: make it stand out.
      const isOff = c.on === false && !c.alwaysOn;
      // hot: how many count as loaded anyway (cookies already there at page start don't).
      const num = (v, what, hot = v) => {
        const td = el("td", { class: isOff && hot > 0 ? "num hot" : "num" }, v == null ? "n/a" : String(v));
        if (isOff && hot > 0) td.title = `${hot} ${what} loaded or set while this category is off. See "Loaded while opted out" above.`;
        return td;
      };
      tr.append(
        el("td", { class: "bucket" }, i === 0 ? b.label : ""),
        site,
        el("td", { class: `${state[0]} state` }, state[1]),
        el("td", { class: "num" }, c.declared.text),
        num(c.loaded, "host(s)"),
        num(c.loadedCookies, "cookie(s)", c.setCookies == null ? c.loadedCookies : c.setCookies)
      );
      t.append(tr);
    });
  }
  root.append(t);
  const inv = record.cmp.inventory;
  if (inv) {
    root.append(el("p", { class: "note" }, `Inventory source: ${inv.source}. Cached ${new Date(inv.cachedAt).toLocaleString()} (kept 24 hours per site).${inv.note ? ` ${inv.note}` : ""}`));
  }
}

// ---------------- Loaded hosts ----------------
const offHost = (h) => record.offLoaded && record.offLoaded.hosts.find((r) => r.host === h.host);
const FILTERS = {
  all: ["All hosts", () => true],
  off: ["In a category that's off", (h) => !!offHost(h)],
  undeclared: ["Undeclared", (h) => h.undeclared],
  trackers: ["Known trackers", (h) => h.tracker],
  matched: ["Matched to a category", (h) => h.categories.length > 0],
  third: ["Third-party", (h) => !h.firstParty],
};

function renderHosts() {
  const root = $("tab-hosts");
  root.replaceChildren();
  const L = record.loaded;
  const bar = el("div", { class: "bar" });
  const sel = el("select");
  for (const [id, [label, fn]] of Object.entries(FILTERS)) {
    const o = el("option", { value: id }, `${label} (${L.hosts.filter(fn).length})`);
    if (id === hostFilter) o.selected = true;
    sel.append(o);
  }
  sel.addEventListener("change", () => {
    hostFilter = sel.value;
    renderHosts();
  });
  bar.append(sel, el("span", {}, `${L.totals.hosts} hosts, ${L.totals.requests.toLocaleString()} requests, ${L.totals.thirdParty} third-party, ${L.canMatch ? `${L.totals.undeclared} undeclared` : "declarations can't be matched by host on this CMP"}`));
  root.append(bar);

  const labelOf = new Map((record.buckets || []).flatMap((b) => b.categories.map((c) => [c.key, `${b.label} · ${c.siteLabel}`])));
  const t = el("table");
  const h = el("tr");
  ["Host", "Requests", "Category", "Matched by", "Flags"].forEach((x, i) => h.append(el("th", i === 1 ? { class: "num" } : {}, x)));
  t.append(h);
  for (const r of L.hosts.filter(FILTERS[hostFilter][1])) {
    const tr = el("tr");
    const flags = el("td");
    const off = offHost(r);
    if (off) flags.append(el("span", { class: "flag offcat", title: off.alsoOn.length ? "Also declared in a category that is on" : "Every category it matched is off" }, off.alsoOn.length ? "category off*" : "category off"));
    for (const [on, name] of [[r.undeclared, "undeclared"], [r.tracker, "tracker"], [r.social, "social"], [r.cmp, "cmp"], [r.firstParty, "first-party"]]) {
      if (on) flags.append(el("span", { class: `flag ${name}` }, name));
    }
    const by = el("td", {}, r.matchedBy || "");
    if (r.rule) by.append(" ", el("code", {}, r.rule));
    tr.append(
      el("td", {}, r.host),
      el("td", { class: "num" }, r.requests.toLocaleString()),
      el("td", {}, r.categories.map((k) => labelOf.get(k) || k).join("; ")),
      by,
      flags
    );
    t.append(tr);
  }
  root.append(t);
}

// ---------------- Cookies ----------------
function renderCookies() {
  const root = $("tab-cookies");
  root.replaceChildren();
  const C = record.cookies;
  if (!C || !C.seen) {
    root.append(el("p", { class: "muted" }, "No cookie list in this record. Reload the page with this version of the extension."));
    return;
  }
  const offOf = new Map(((record.offLoaded && record.offLoaded.cookies) || []).map((r) => [r.name, r]));
  const matched = C.rows.filter((r) => r.categories.length).length;
  root.append(el("div", { class: "bar" }, `${C.rows.length} cookies visible to the page, ${C.canMatch ? `${matched} matched to a declared category, ${offOf.size} in a category that's off` : "no cookie rules to match against on this CMP"}`));
  const t = el("table");
  const h = el("tr");
  ["Cookie", "Category", "When", "Declared as", "Flags"].forEach((x) => h.append(el("th", {}, x)));
  t.append(h);
  const rows = [...C.rows].sort((a, b) => offOf.has(b.name) - offOf.has(a.name));
  for (const r of rows.slice(0, 500)) {
    const tr = el("tr");
    const rule = el("td");
    if (r.rule && r.rule !== r.name) rule.append(el("code", {}, r.rule));
    const flags = el("td");
    const off = offOf.get(r.name);
    if (off) flags.append(el("span", { class: "flag offcat" }, off.alsoOn.length ? "category off*" : "category off"));
    if (C.canMatch && !r.categories.length) flags.append(el("span", { class: "flag" }, "not declared"));
    tr.append(el("td", {}, r.name), el("td", {}, r.categories.map(catLabel).join("; ")), el("td", { class: "muted" }, COOKIE_WHEN[r.status] || r.status), rule, flags);
    t.append(tr);
  }
  root.append(t);
}

function renderRaw() {
  const root = $("tab-raw");
  root.replaceChildren(el("pre", {}, JSON.stringify(exportData(), null, 2)));
}

function render() {
  document.title = `GPC Check: ${record.host}`;
  renderHeader();
  renderOffload();
  renderConsentMode();
  renderTcf();
  renderCategories();
  renderHosts();
  renderCookies();
  renderRaw();
}

for (const b of document.querySelectorAll("nav button")) {
  b.addEventListener("click", () => {
    for (const x of document.querySelectorAll("nav button")) x.setAttribute("aria-selected", String(x === b));
    for (const id of ["categories", "hosts", "cookies", "raw"]) $(`tab-${id}`).hidden = id !== b.dataset.tab;
  });
}

async function load() {
  const rec = (await api.storage.local.get(tabKey))[tabKey];
  if (!rec || !rec.cmp) {
    if (!record) $("url").textContent = "No data for that tab. Open the page again, wait for the check to finish, then use Open report in the popup.";
    return;
  }
  // Follow the source tab while it stays on the same page; keep what we have if it moves on.
  if (record && rec.url !== record.url) return;
  record = rec;
  const k = `inv:${rec.host}`;
  const hit = (await api.storage.local.get(k))[k];
  // Only the exact inventory this record was scored with (same CMP, same ids,
  // same cache entry); a newer or expired one may describe another configuration.
  const same = (a, b) => JSON.stringify(a || {}) === JSON.stringify(b || {});
  const scored = rec.cmp.inventory;
  inventory = hit && scored && hit.adapter === rec.cmp.adapter && same(hit.ids, rec.cmp.ids) && hit.ts === scored.cachedAt && hit.inventory && Array.isArray(hit.inventory.categories) ? hit.inventory : null;
  render();
}

api.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && tabKey in changes && changes[tabKey].newValue) load();
});

load();
