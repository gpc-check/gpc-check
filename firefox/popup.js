const api = globalThis.browser ?? globalThis.chrome;

let currentRecord = null;
let currentTab = null;

// Safari focuses the first focusable element when the popover opens. Until the
// page renders, that's the Recheck button in the footer, and the body scrolls
// down to it. Undo any focus that comes before the user clicks or types, so the
// popup opens at the top; Tab still works once the user presses a key.
let userActed = false;
for (const ev of ["pointerdown", "keydown"]) addEventListener(ev, () => (userActed = true), { capture: true });
document.addEventListener("focusin", (e) => {
  if (userActed) return;
  e.target.blur();
  document.body.scrollTop = 0;
});

function el(tag, attrs = {}, text) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  if (text != null) n.textContent = text; // never innerHTML: values come from the page
  return n;
}

function stateCell(c) {
  if (c.alwaysOn) return el("td", { class: "on" }, "Always on");
  if (c.on === true) return el("td", { class: "on" }, "On");
  if (c.on === false) return el("td", { class: "off" }, "Off");
  return el("td", { class: "meaning" }, "Unknown");
}

function bucketTable(buckets) {
  const table = el("table");
  const head = el("tr");
  head.append(el("th", {}, "Bucket"), el("th", {}, "Site's label"), el("th", {}, "State"), el("th", { class: "num" }, "Declared"), el("th", { class: "num" }, "Loaded"));
  table.append(head);
  for (const b of buckets) {
    if (!b.present) {
      const tr = el("tr");
      const td = el("td", { class: "none", colspan: "4" }, b.note);
      tr.append(el("td", { class: "bucket" }, b.label), td);
      table.append(tr);
      continue;
    }
    b.categories.forEach((c, i) => {
      const tr = el("tr");
      const site = el("td", { class: "site" }, c.siteLabel);
      if (c.parent) site.append(el("div", { class: "parent" }, `${c.key} under ${c.parent.key}${c.parent.label && c.parent.label !== c.parent.key ? ` ${c.parent.label}` : ""}`));
      tr.append(
        el("td", { class: "bucket" }, i === 0 ? b.label : ""),
        site,
        stateCell(c),
        el("td", { class: "num" }, String(c.declared.count)),
        el("td", { class: "num" }, c.loaded == null ? "n/a" : String(c.loaded))
      );
      tr.lastChild.previousSibling.title = c.declared.text;
      table.append(tr);
    });
  }
  return table;
}

function noInventoryText(record) {
  const st = record.cmp.status;
  if (st === "blocked" && record.cmp.expected) return `${record.cmp.name}'s script never loaded (a script that adds it was blocked), so there are no categories to show. Pause the blocker (Pi-hole or a content blocker) and reload.`;
  if (st === "blocked") return "The CMP script was blocked, so there are no categories to show. Pause the blocker (Pi-hole or a content blocker) and reload.";
  if (st === "not_loaded") return `The page refers to ${record.cmp.name}, but its script never loaded.`;
  if (st === "none" || st === "none_trackers") return "No consent manager found on this page.";
  if (st === "pending" || !record.final) return "Looking for the CMP and its inventory…";
  if (st === "not_initialized") return "The CMP script loaded but never started on this page.";
  return "This CMP is recognised, but there's no inventory adapter for it yet.";
}

// The browser gives no URL for a tab the extension can't access. That tab can
// still hold a record from an earlier page it could read, so a record is only
// shown for the site the tab is on now.
function sameSite(record, tab) {
  if (!record || typeof record.url !== "string" || !tab || !tab.url) return false;
  try {
    return new URL(record.url).host === new URL(tab.url).host;
  } catch {
    return false;
  }
}

function show(record, tab) {
  render(sameSite(record, tab) ? record : null, tab);
}

function render(record, tab) {
  currentRecord = record;
  const main = document.getElementById("main");
  const chip = document.getElementById("cmp");
  main.replaceChildren();
  chip.hidden = true;

  try {
    document.getElementById("host").textContent = tab && tab.url ? new URL(tab.url).host : "";
  } catch {
    document.getElementById("host").textContent = "";
  }

  if (tab && !tab.url) {
    currentRecord = null;
    document.getElementById("label").textContent = "No access to this site";
    document.getElementById("dot").style.background = "";
    main.append(
      el("p", { class: "empty" },
        "Firefox hasn't given GPC Check access to this website. Click the Extensions button in the toolbar and allow GPC Check on this site (or about:addons > GPC Check > Permissions), then reload.")
    );
    return;
  }

  if (!record) {
    document.getElementById("label").textContent = "No data yet";
    document.getElementById("dot").style.background = "";
    main.append(
      el("p", { class: "empty" },
        "Nothing recorded for this page. Reload it, and make sure GPC Check can access this site (Extensions button in the toolbar, or about:addons > GPC Check > Permissions).")
    );
    diagnose(main, tab);
    return;
  }

  const r = record.result;
  document.getElementById("label").textContent = r.label;
  document.getElementById("dot").style.background = r.color;
  if (record.cmp) {
    chip.hidden = false;
    chip.textContent = record.cmp.label;
    chip.title = [record.cmp.label, record.cmp.jurisdiction, record.cmp.model].filter(Boolean).join(" · ");
    chip.className = record.cmp.status === "blocked" || record.cmp.status === "none_trackers" ? "chip warn" : "chip";
  }

  main.append(el("p", { class: "summary" }, r.summary));
  if (r.gpcStatus && r.gpcStatus !== r.status) main.append(el("p", { class: "summary meaning" }, `GPC check: ${r.gpcLabel}.`));

  if ((r.gpcStatus || r.status) === "off") {
    main.append(
      el("div", { class: "howto" },
        "Turn it on in Firefox Settings > Privacy & Security > \"Tell websites not to sell or share my data\" (under Additional protections in Firefox 152 and later, Website Privacy Preferences before that), then reload this page. Private windows send GPC by default; normal windows don't.")
    );
  }
  if (r.status === "hidden") {
    main.append(
      el("div", { class: "howto" },
        "Usually a content blocker's rule for this site. Turn your blockers off for this site (or remove the rule that sets globalPrivacyControl), then reload. The site's consent manager couldn't see GPC, so this check doesn't judge whether it recorded an opt-out.")
    );
  }

  if (record.cmp) {
    main.append(el("h2", {}, "Consent categories"));
    if (record.buckets) main.append(bucketTable(record.buckets));
    else main.append(el("p", { class: "empty" }, noInventoryText(record)));
  }

  // Google Consent Mode: one line, shown not scored.
  // Says where it came from: dataLayer commands don't include changes made another way.
  const cm = record.consentMode;
  if (cm && cm.line) main.append(el("p", { class: "summary meaning" }, `Google Consent Mode, ${cm.undocumented ? "from Google's tag (undocumented)" : "from the dataLayer"}: ${cm.line}.`));
  // IAB TCF (EU): one line, shown not scored.
  if (record.tcf && record.tcf.line) main.append(el("p", { class: "summary meaning" }, `IAB TCF: ${record.tcf.line}.`));

  const notable = (record.findings || []).filter((f) => f.level !== "info" && f.code !== "cmp_blocked" && f.code !== "gpc_hidden");
  if (notable.length) {
    main.append(el("h2", {}, "Findings"));
    const ul = el("ul", { class: "findings" });
    for (const f of notable.slice(0, 4)) ul.append(el("li", { class: f.level }, f.text));
    if (notable.length > 4) ul.append(el("li", { class: "meaning" }, `${notable.length - 4} more in the report.`));
    main.append(ul);
  }

  if (r.evidence && r.evidence.length) {
    const details = el("details");
    details.append(el("summary", {}, `GPC signals (${r.evidence.length})`));
    const table = el("table");
    const head = el("tr");
    head.append(el("th", {}, "Signal"), el("th", {}, "Value"));
    table.append(head);
    for (const e of r.evidence) {
      const tr = el("tr");
      const src = el("td", { class: "src" }, e.source);
      const val = el("td");
      val.append(el("code", {}, e.value), el("div", { class: "meaning" }, e.meaning));
      tr.append(src, val);
      table.append(tr);
    }
    details.append(table);
    if (!record.buckets) details.setAttribute("open", "");
    main.append(details);
  }
}

// When there's no result, say which half of the extension isn't answering.
const withTimeout = (p, ms = 1500) => Promise.race([p.catch((e) => ({ threw: String(e) })), new Promise((r) => setTimeout(() => r(null), ms))]);
async function diagnose(main, tab) {
  const box = el("div", { class: "howto", id: "diag" }, "Checking the extension…");
  main.append(box);
  const [bg, cs] = await Promise.all([
    withTimeout(api.runtime.sendMessage({ type: "ping" })),
    tab ? withTimeout(api.tabs.sendMessage(tab.id, { type: "ping" })) : null,
  ]);
  if (!box.isConnected) return;
  const lines = [];
  const access = await hostAccess(tab);
  if (access.all) lines.push("Host access: granted for all sites.");
  else if (access.site) lines.push("Host access: granted for this site only, not for all sites.");
  else if (access.site === false) lines.push("Host access: MISSING for this site. Firefox lets you revoke it in about:addons; use Grant access above.");
  if (bg && bg.ok) {
    lines.push(`Background: running v${bg.version}, ${bg.snapshots} snapshots received.`);
    if (bg.lastError) lines.push(`Background error (${bg.lastError.where}): ${bg.lastError.message}`);
  } else lines.push(`Background: not answering${bg && bg.threw ? ` (${bg.threw})` : ""}.`);
  if (cs && cs.ok) {
    lines.push(`Page script: running, page bridge ${cs.pageReady ? "ready" : "NOT ready"}, ${cs.passes} passes, ${cs.acked} stored.`);
    if (cs.lastError) lines.push(`Page script error (${cs.lastError.where}): ${cs.lastError.message}`);
  } else lines.push(`Page script: not answering${cs && cs.threw ? ` (${cs.threw})` : ""}. Reload the page; if it stays this way, the content script isn't running here.`);
  box.replaceChildren(...lines.map((t) => el("div", {}, t)));
}

async function load() {
  const [tab] = await api.tabs.query({ active: true, currentWindow: true });
  currentTab = tab;
  if (!tab) return render(null, null);
  const key = `tab:${tab.id}`;
  const store = await api.storage.local.get(key);
  show(store[key], tab);
}

api.storage.onChanged.addListener((changes, area) => {
  if (area !== "local" || !currentTab) return;
  const key = `tab:${currentTab.id}`;
  if (key in changes) show(changes[key].newValue, currentTab);
});

document.getElementById("recheck").addEventListener("click", async () => {
  if (currentTab) await api.tabs.reload(currentTab.id);
  render(null, currentTab);
  document.getElementById("label").textContent = "Checking…";
});

document.getElementById("copy").addEventListener("click", async () => {
  if (!currentRecord) return;
  try {
    await navigator.clipboard.writeText(JSON.stringify(currentRecord, null, 2));
    document.getElementById("copied").textContent = "Copied";
  } catch {
    document.getElementById("copied").textContent = "Copy failed";
  }
  setTimeout(() => (document.getElementById("copied").textContent = ""), 1500);
});

document.getElementById("report").addEventListener("click", async (e) => {
  e.preventDefault();
  if (!currentTab) return;
  await api.tabs.create({ url: api.runtime.getURL(`report.html?tab=${currentTab.id}`) });
  window.close();
});

// Open it from here: a plain link would load inside the popup.
document.getElementById("privacy").addEventListener("click", async (e) => {
  e.preventDefault();
  await api.tabs.create({ url: e.currentTarget.href });
  window.close();
});

// ---------------- Firefox: host access ----------------
// Firefox MV3 shows host_permissions in the install prompt (Firefox 127+), but the
// user can revoke them in about:addons or from the Extensions button. Without
// them the content script doesn't run and the background can't fetch gpc.json.
const HOSTS = ["http://*/*", "https://*/*"];

async function hostAccess(tab) {
  const has = async (origins) => {
    try {
      return await api.permissions.contains({ origins });
    } catch {
      return null;
    }
  };
  let site = null;
  try {
    const u = tab && tab.url ? new URL(tab.url) : null;
    if (u && /^https?:$/.test(u.protocol)) site = await has([`${u.origin}/*`]);
  } catch {}
  return { all: await has(HOSTS), site };
}

async function showAccess(tab) {
  const old = document.getElementById("access");
  if (old) old.remove();
  const access = await hostAccess(tab);
  if (access.all !== false) return;
  const box = el("div", { class: "howto", id: "access" });
  box.style.margin = "10px 16px 0";
  box.append(
    el("div", {}, access.site
      ? "GPC Check can read this site but not all sites."
      : "GPC Check doesn't have access to this site, so it can't read the page.")
  );
  const btn = el("button", { id: "grant" }, "Grant access to all sites");
  btn.style.marginTop = "6px";
  btn.addEventListener("click", () => {
    // Must be the first call in the click handler (user gesture). Firefox may
    // close the popup when its permission prompt opens.
    api.permissions.request({ origins: HOSTS }).then(async (ok) => {
      if (!ok) return;
      box.remove();
      if (currentTab) await api.tabs.reload(currentTab.id);
    }, () => {});
  });
  box.append(btn);
  document.body.insertBefore(box, document.getElementById("main"));
}

load().then(() => showAccess(currentTab));
