// Builds the Firefox version in firefox/ from the Safari source in extension/.
//   node tools/build-firefox.js            (run from the repo root)
//
// - Shared files are copied unchanged.
// - manifest.json and README.md come from tools/firefox/.
// - content.js and popup.js get the small Firefox patches below. Each patch must
//   match exactly once, so the build stops if extension/ changes underneath it.
// extension/ and xcode/ are only read, never written.
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const SRC = path.join(ROOT, "extension");
const OUT = path.join(ROOT, "firefox");
const FF = path.join(__dirname, "firefox");

const COPY = [
  "cmp-schema.js",
  "adapter-onetrust.js",
  "adapter-datagrail.js",
  "adapter-osano.js",
  "adapter-ketch.js",
  "adapter-transcend.js",
  "adapter-termly.js",
  "adapter-cookieyes.js",
  "adapter-iubenda.js",
  "adapter-iab.js",
  "page.js",
  "analyze.js",
  "background.js",
  "popup.html",
  "report.html",
  "report.js",
];

const PATCHES = {
  "content.js": [
    {
      what: "header comment",
      find: `// Isolated-world content script (runs at document_start). Injects the adapters and
// page.js, counts loaded resources per host,`,
      replace: `// Isolated-world content script (runs at document_start). Firefox build: the
// adapters and page.js are MAIN-world content scripts declared in manifest.json,
// so nothing is injected here. Counts loaded resources per host,`,
    },
    {
      what: "ready flag set from one place (message or the MAIN-world marker)",
      find: `    if (e.data.__gpcCheckReady) {
      ready = true;
      diag.pageReady = true;
      readyWaiters.splice(0).forEach((f) => f());
      return;
    }`,
      replace: `    if (e.data.__gpcCheckReady) {
      markReady();
      return;
    }`,
    },
    {
      what: "copy page payloads out of the page compartment (Firefox Xrays)",
      find: `      pending.get(e.data.id)(e.data.payload);`,
      replace: `      let payload = null;
      try {
        payload = e.data.payload == null ? null : JSON.parse(JSON.stringify(e.data.payload));
      } catch (err) {
        noteError("page payload", err);
      }
      pending.get(e.data.id)(payload);`,
    },
    {
      what: "no <script src> injection; detect a page.js that ran before this script",
      find: /  function inject\(\) \{\n[\s\S]*?\n    return failed;\n  \}\n/,
      replace: `  function markReady() {
    ready = true;
    diag.pageReady = true;
    readyWaiters.splice(0).forEach((f) => f());
  }

  // Firefox: cmp-schema.js, the adapters and page.js run as MAIN-world content
  // scripts (manifest.json), so page CSP can't block them. Firefox doesn't promise
  // an order between the ISOLATED and MAIN entries: if page.js ran first, its
  // ready message went out before our listener existed, so read its marker.
  function inject() {
    try {
      if (window.wrappedJSObject && window.wrappedJSObject.__gpcCheckInstalled === true) markReady();
    } catch (e) {
      noteError("page marker", e);
    }
  }
`,
    },
  ],
  "popup.js": [
    {
      what: "no-record help text",
      find: `"Nothing recorded for this page. Reload it, and make sure GPC Check is allowed on this website in Safari Settings > Extensions."`,
      replace: `"Nothing recorded for this page. Reload it, and make sure GPC Check can access this site (Extensions button in the toolbar, or about:addons > GPC Check > Permissions)."`,
    },
    {
      what: "no-access help text",
      find: `"Safari hasn't given GPC Check access to this website. Click the GPC Check button in the toolbar and choose Always Allow on This Website (or Safari Settings > Extensions > GPC Check > Edit Websites), then reload."`,
      replace: `"Firefox hasn't given GPC Check access to this website. Click the Extensions button in the toolbar and allow GPC Check on this site (or about:addons > GPC Check > Permissions), then reload."`,
    },
    {
      what: "GPC-off help text",
      find: `"Turn it on in Safari Settings > Advanced > Privacy > Use Global Privacy Control, then reload this page."`,
      replace: `"Turn it on in Firefox Settings > Privacy & Security > \\"Tell websites not to sell or share my data\\" (under Additional protections in Firefox 152 and later, Website Privacy Preferences before that), then reload this page. Private windows send GPC by default; normal windows don't."`,
    },
    {
      what: "diagnostics: host access line",
      find: `  const lines = [];
  if (bg && bg.ok) {`,
      replace: `  const lines = [];
  const access = await hostAccess(tab);
  if (access.all) lines.push("Host access: granted for all sites.");
  else if (access.site) lines.push("Host access: granted for this site only, not for all sites.");
  else if (access.site === false) lines.push("Host access: MISSING for this site. Firefox lets you revoke it in about:addons; use Grant access above.");
  if (bg && bg.ok) {`,
    },
    {
      what: "host access check and grant button",
      find: `\nload();\n`,
      replace: `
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
    if (u && /^https?:$/.test(u.protocol)) site = await has([\`\${u.origin}/*\`]);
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
`,
    },
  ],
};

function applyPatches(name, text) {
  for (const p of PATCHES[name] || []) {
    const hits = typeof p.find === "string" ? text.split(p.find).length - 1 : (text.match(new RegExp(p.find.source, "g")) || []).length;
    if (hits !== 1) throw new Error(`${name}: patch "${p.what}" matched ${hits} times (expected 1). extension/${name} changed; update tools/build-firefox.js.`);
    text = typeof p.find === "string" ? text.replace(p.find, () => p.replace) : text.replace(p.find, () => p.replace);
  }
  return text;
}

function copyDir(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const e of fs.readdirSync(from, { withFileTypes: true })) {
    const a = path.join(from, e.name);
    const b = path.join(to, e.name);
    if (e.isDirectory()) copyDir(a, b);
    else fs.copyFileSync(a, b);
  }
}

fs.mkdirSync(OUT, { recursive: true });
for (const f of COPY) fs.copyFileSync(path.join(SRC, f), path.join(OUT, f));
for (const f of Object.keys(PATCHES)) fs.writeFileSync(path.join(OUT, f), applyPatches(f, fs.readFileSync(path.join(SRC, f), "utf8")));
copyDir(path.join(SRC, "icons"), path.join(OUT, "icons"));
fs.copyFileSync(path.join(FF, "manifest.json"), path.join(OUT, "manifest.json"));
fs.copyFileSync(path.join(FF, "README.md"), path.join(OUT, "README.md"));

// The Firefox manifest must name the same page-world files, and the version must match.
const m = JSON.parse(fs.readFileSync(path.join(OUT, "manifest.json"), "utf8"));
const src = JSON.parse(fs.readFileSync(path.join(SRC, "manifest.json"), "utf8"));
const mainWorld = m.content_scripts.find((c) => c.world === "MAIN").js;
const safariPage = src.web_accessible_resources[0].resources;
if (JSON.stringify(mainWorld) !== JSON.stringify(safariPage)) throw new Error("MAIN-world script list differs from the Safari page-script list");
if (m.version !== src.version) throw new Error(`version mismatch: firefox ${m.version}, extension ${src.version}`);
console.log(`firefox/ built from extension/ (v${m.version}): ${COPY.length} copied, ${Object.keys(PATCHES).length} patched, manifest + README from tools/firefox/`);
