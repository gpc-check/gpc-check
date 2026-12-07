// Pure analysis used by the background, the report page and the Node tests:
// registrable domains, declared-vs-loaded matching, CMP status, bucket table,
// findings and CSV export. No extension APIs in here.
(function (root) {
  const S = root.GPCCMP || require("./cmp-schema.js");

  // ---------------- registrable domain ----------------
  // Compact stand-in for the Public Suffix List: common two-level country
  // suffixes plus hosting/CDN suffixes where every subdomain is a different
  // owner. Anything not listed falls back to the last two labels.
  const SUFFIXES = new Set(
    (
      "co.uk org.uk ac.uk gov.uk me.uk ltd.uk plc.uk net.uk sch.uk nhs.uk " +
      "com.au net.au org.au edu.au gov.au id.au asn.au co.nz net.nz org.nz govt.nz ac.nz " +
      "co.jp ne.jp or.jp ac.jp go.jp ad.jp com.br net.br org.br gov.br com.mx org.mx gob.mx " +
      "com.ar com.co com.pe com.ve com.ec com.uy com.py com.bo com.do com.gt com.pa com.pr " +
      "co.in net.in org.in gen.in firm.in ind.in ac.in gov.in co.kr or.kr ne.kr go.kr ac.kr " +
      "com.cn net.cn org.cn gov.cn com.hk org.hk net.hk com.tw org.tw net.tw " +
      "com.sg org.sg net.sg edu.sg gov.sg com.my net.my org.my co.id or.id web.id go.id " +
      "co.th in.th or.th ac.th go.th com.ph net.ph org.ph com.vn net.vn org.vn " +
      "co.za org.za net.za gov.za web.za com.tr net.tr org.tr gen.tr com.ua net.ua org.ua " +
      "com.pl net.pl org.pl com.ru net.ru org.ru co.il org.il net.il ac.il gov.il " +
      "com.sa net.sa org.sa com.eg com.ng org.ng co.ke or.ke com.pk net.pk org.pk com.bd com.np com.lk " +
      "com.es org.es nom.es com.pt co.at or.at com.gr com.ro co.hu com.cy com.mt com.ua co.ua " +
      "cloudfront.net elasticbeanstalk.com azureedge.net azurewebsites.net cloudapp.net " +
      "blob.core.windows.net web.core.windows.net herokuapp.com github.io gitlab.io appspot.com " +
      "web.app firebaseapp.com netlify.app vercel.app pages.dev workers.dev " +
      "fastly.net global.ssl.fastly.net akamaihd.net akamaized.net edgekey.net edgesuite.net " +
      "myshopify.com blogspot.com wpengine.com"
    ).split(" ")
  );

  function normHost(h) {
    if (!h || typeof h !== "string") return null;
    let s = h.trim().toLowerCase();
    s = s.replace(/^[a-z]+:\/\//, "").replace(/[/?#].*$/, "").replace(/:\d+$/, "").replace(/^\.+/, "").replace(/\.+$/, "");
    return s.includes(".") ? s : null;
  }

  function registrable(host) {
    const h = normHost(host);
    if (!h) return host || null;
    if (/^\d+(\.\d+){3}$/.test(h)) return h;
    // AWS regional endpoints: every host is its own tenant.
    if (/(^|\.)amazonaws\.com$|(^|\.)on\.aws$/.test(h)) return h;
    const labels = h.split(".");
    for (let i = 1; i < labels.length; i++) {
      if (SUFFIXES.has(labels.slice(i).join("."))) return labels.slice(i - 1).join(".");
    }
    return labels.slice(-2).join(".");
  }

  // ---------------- known hosts ----------------
  const set = (s) => new Set(s.split(" "));
  // Registrable domains (or exact hosts) whose main business is tracking,
  // advertising, analytics or session recording. Used for "No CMP while
  // trackers load" and to rank undeclared hosts. Not exhaustive.
  const TRACKER_DOMAINS = set(
    "google-analytics.com googletagmanager.com doubleclick.net googlesyndication.com googleadservices.com " +
      "adtrafficquality.google facebook.net tiktok.com tiktokw.us clarity.ms adsrvr.org criteo.com criteo.net " +
      "demdex.net everesttech.net omtrdc.net adobedtm.com 2o7.net amplitude.com segment.com segment.io " +
      "hotjar.com pinimg.com snapchat.com sc-static.net licdn.com ads-twitter.com redditstatic.com " +
      "taboola.com outbrain.com quantserve.com scorecardresearch.com agkn.com tribalfusion.com innovid.com " +
      "trkn.us bidr.io stackadapt.com ispot.tv betrad.com go-mpulse.net decibelinsight.net medallia.com " +
      "mixpanel.com fullstory.com mouseflow.com contentsquare.net newrelic.com nr-data.net bouncex.net " +
      "bounceexchange.com wknd.ai braze.com appboycdn.com klaviyo.com amazon-adsystem.com adnxs.com " +
      "rubiconproject.com pubmatic.com openx.net casalemedia.com rlcdn.com liadm.com branch.io optimizely.com"
  );
  const TRACKER_HOSTS = set(
    "bat.bing.com ct.pinterest.com analytics.google.com px.ads.linkedin.com sp.analytics.yahoo.com " +
      "analytics.twitter.com t.co www.facebook.com alb.reddit.com pixel.wp.com stats.wp.com"
  );
  const SOCIAL_DOMAINS = set(
    "facebook.net facebook.com instagram.com twitter.com x.com ads-twitter.com linkedin.com licdn.com " +
      "pinterest.com pinimg.com tiktok.com snapchat.com sc-static.net reddit.com redditstatic.com"
  );
  const CMP_DOMAINS = set(
    "cookielaw.org onetrust.com cookiepro.com osano.com datagrail.io trustarc.com truste.com cookiebot.com " +
      "cookiebot.eu usercentrics.eu privacy-center.org consensu.org iubenda.com cookieyes.com cdn-cookieyes.com " +
      "termly.io ketch.com ketchcdn.com ketchjs.com transcend.io transcend-cdn.com"
  );

  // Domains that host many unrelated services. A declaration for one host
  // (www.google.com for reCAPTCHA) must not cover its siblings (analytics.google.com).
  const SHARED_DOMAINS = set("google.com facebook.com amazon.com microsoft.com yahoo.com bing.com apple.com twitter.com linkedin.com");

  const isTracker = (host, reg) => TRACKER_HOSTS.has(host) || TRACKER_DOMAINS.has(reg);

  // IAB CMP ids used when the live list (cmplist.consensu.org) can't be fetched.
  const IAB_CMP_FALLBACK = {
    5: "Usercentrics",
    6: "Sourcepoint",
    7: "Didomi",
    10: "InMobi (Quantcast Choice)",
    21: "TrustArc",
    28: "OneTrust",
    31: "consentmanager",
    123: "iubenda",
    134: "Cookiebot",
    300: "Google",
    340: "Ketch",
  };

  // ---------------- page-supplied rules ----------------
  // Script and cookie rules come from the CMP inventory, which the page itself
  // supplies, and run in the shared background. Only a restricted form is
  // compiled, one whose matching time stays small on the bounded inputs below:
  // - no back-references or lookarounds;
  // - no repeated group: (...)? is allowed, (...)*, (...)+ and (...){n} are not;
  // - at most MAX_OPEN (one) open-ended quantifier (*, +, {n,} or {n,m} with m > 16);
  // - the other choice points (each "|", "?" and bounded range) multiply to at
  //   most MAX_BRANCH, since each one can multiply the work of the open one;
  // - at most MAX_RULE characters, and at most MAX_WEIGHT characters matched
  //   per attempt once fixed repeats are expanded (a{16} weighs 16), since
  //   that length multiplies the work of the open quantifier.
  // Inputs are capped at MAX_INPUT characters (longer ones don't match).
  // Every rule in the captured Osano and OneTrust data fits this.
  const MAX_RULE = 300;
  const MAX_OPEN = 1;
  const MAX_BRANCH = 16;
  const MAX_WEIGHT = 200;
  const MAX_INPUT = 300;
  // Many cheap patterns can still add up. One budget covers all of a record's
  // rule work (hosts and cookies): at most MAX_RULES compiled patterns, and a
  // deadline checked before every single test. Plain names don't count; they
  // are compared directly. When either limit cuts matching short, the result
  // says so (budget.stopped / budget.capped).
  const MAX_RULES = 500;
  const RULE_BUDGET_MS = 250;
  const ruleBudget = (ms = RULE_BUDGET_MS) => ({ stopAt: Date.now() + ms, stopped: false, capped: false, compiled: 0 });
  const overBudget = (b) => b.stopped || (Date.now() > b.stopAt && (b.stopped = true));
  function safeRegExp(src, flags) {
    if (typeof src !== "string" || !src || src.length > MAX_RULE) return null;
    if (/\\[1-9]|\\k<|\(\?<?[=!]/.test(src)) return null;
    let open = 0;
    let branch = 1;
    let weight = 0;
    let depth = 0;
    let afterGroup = false;
    let afterQuant = false;
    for (let i = 0; i < src.length; i++) {
      const ch = src[i];
      let quant = null; // null, or { open: bool, once: bool }
      if (ch === "*" || ch === "+") quant = { open: true, once: false };
      else if (ch === "?") {
        if (afterQuant) {
          afterQuant = false; // lazy modifier
          continue;
        }
        quant = { open: false, once: true, ways: 2 };
      } else if (ch === "{") {
        const m = /^\{(\d+)(,(\d*))?\}/.exec(src.slice(i));
        if (m) {
          const hi = m[2] ? (m[3] === "" ? Infinity : Number(m[3])) : Number(m[1]);
          quant = { open: hi > 16, once: hi <= 1, ways: hi > 16 ? 1 : hi - Number(m[1]) + 1, extra: hi > 16 ? Number(m[1]) : hi - 1 };
          i += m[0].length - 1;
        }
      }
      if (quant) {
        if (afterGroup && !quant.once) return null;
        if (quant.open && ++open > MAX_OPEN) return null;
        if (!quant.open && (branch *= quant.ways || 1) > MAX_BRANCH) return null;
        if ((weight += quant.extra || 0) > MAX_WEIGHT) return null;
        afterGroup = false;
        afterQuant = true;
        continue;
      }
      afterGroup = false;
      afterQuant = false;
      if (ch !== "(" && ch !== ")" && ch !== "|" && ch !== "^" && ch !== "$" && ++weight > MAX_WEIGHT) return null;
      if (ch === "\\") i++;
      else if (ch === "[") {
        for (i++; i < src.length && src[i] !== "]"; i++) if (src[i] === "\\") i++;
      } else if (ch === "(") {
        depth++;
        if (src[i + 1] === "?" && src[i + 2] === ":") i += 2;
      } else if (ch === ")") {
        depth--;
        afterGroup = true;
      } else if (ch === "|" && (branch *= 2) > MAX_BRANCH) return null;
    }
    if (depth !== 0) return null;
    let re;
    try {
      re = new RegExp(src, flags);
    } catch {
      return null;
    }
    return { test: (s) => typeof s === "string" && s.length <= MAX_INPUT && re.test(s), source: src };
  }

  // Glob ("_ga*", "*_session"): '*' is any run of characters, matched by the
  // usual two-pointer walk, which never backtracks more than one star.
  function globTest(pattern) {
    if (typeof pattern !== "string" || pattern.length > MAX_RULE) return null;
    return (name) => {
      if (typeof name !== "string" || name.length > MAX_INPUT) return false;
      let p = 0, n = 0, star = -1, mark = 0;
      while (n < name.length) {
        if (p < pattern.length && pattern[p] !== "*" && pattern[p] === name[n]) {
          p++;
          n++;
        } else if (p < pattern.length && pattern[p] === "*") {
          star = p++;
          mark = n;
        } else if (star >= 0) {
          p = star + 1;
          n = ++mark;
        } else return false;
      }
      while (p < pattern.length && pattern[p] === "*") p++;
      return p === pattern.length;
    };
  }

  // ---------------- declared vs loaded ----------------
  function buildIndex(inventory, pageHost, budget) {
    const pageReg = registrable(pageHost);
    const exact = new Map(); // host -> Set(category key)
    const rules = []; // { key, re, src }
    const add = (raw, key) => {
      const h = normHost(raw);
      if (!h || registrable(h) === pageReg) return;
      if (!exact.has(h)) exact.set(h, new Set());
      exact.get(h).add(key);
    };
    for (const cat of (inventory && inventory.categories) || []) {
      for (const h of cat.hosts) add(h.host, cat.key);
      for (const c of cat.cookies) if (c.host) add(c.host, cat.key);
      for (const s of cat.scripts) {
        if (!s.rule) continue;
        if (budget.compiled >= MAX_RULES) {
          budget.capped = true;
          continue;
        }
        const re = safeRegExp(s.rule, "i");
        if (!re) continue;
        budget.compiled++;
        // Osano also writes rules as full URLs ("https://host/path.js"); those
        // are compared against the URLs that actually loaded.
        rules.push({ key: cat.key, re, src: s.rule, url: /^\^?https?:/i.test(s.rule) });
      }
    }
    return { pageReg, exact, rules, canMatch: exact.size > 0 || rules.length > 0 };
  }

  // hostsAgg: { [host]: { n, types: {script: 3, ...}, paths: ["/a.js", ...] } }
  function matchLoaded(inventory, hostsAgg, pageHost, budget = ruleBudget()) {
    const idx = buildIndex(inventory, pageHost, budget);
    const bucketOf = new Map(((inventory && inventory.categories) || []).map((c) => [c.key, c.bucket]));
    const perCategory = Object.create(null); // keys are page-supplied
    const hosts = [];
    const failed = [];
    for (const [rawHost, agg] of Object.entries(hostsAgg || {})) {
      const host = normHost(rawHost);
      if (!host) continue;
      const reg = registrable(host);
      const firstParty = reg === idx.pageReg;
      // Every request to this host failed (blocked or errored): it didn't load.
      const n = agg.n || 0;
      const nFailed = Math.min(Number(agg.failed) || 0, n);
      if (n > 0 && nFailed >= n) {
        failed.push({ host, domain: reg, requests: n, firstParty, tracker: !firstParty && isTracker(host, reg) });
        continue;
      }
      let keys = new Set();
      let matchedBy = null;
      let rule = null;

      const candidates = [`${host}/`, ...((agg.paths || []).map((p) => host + p))];
      // Full-URL rules see only URLs that actually loaded (content.js keeps
      // scheme and path together). Snapshots without them fall back to https
      // plus the sampled paths.
      const seen = Array.isArray(agg.urls) ? agg.urls.filter((u) => typeof u === "string" && /^https?:\/\//.test(u)) : [];
      const urls = seen.length ? seen : (agg.paths || []).map((p) => `https://${host}${p}`);
      // Every rule is tried unless the shared budget runs out first; a host
      // whose rules weren't all tried is never called undeclared.
      let checked = true;
      for (const r of idx.rules) {
        const hit = (s) => (overBudget(budget) ? ((checked = false), false) : r.re.test(s));
        if (candidates.some(hit) || (r.url && urls.some(hit))) {
          keys.add(r.key);
          matchedBy = "script rule";
          rule = rule || r.src;
        }
        if (!checked) break;
      }
      if (!keys.size && idx.exact.has(host)) {
        keys = new Set(idx.exact.get(host));
        matchedBy = "host";
      }
      if (!keys.size) {
        for (const [declared, ks] of idx.exact) {
          if (host.endsWith(`.${declared}`) || (registrable(declared) === reg && !SHARED_DOMAINS.has(reg))) {
            for (const k of ks) keys.add(k);
            matchedBy = "domain";
          }
        }
      }

      const categories = [...keys];
      const cmp = CMP_DOMAINS.has(reg);
      const row = {
        host,
        domain: reg,
        requests: n - nFailed,
        failed: nFailed,
        types: agg.types || {},
        firstParty,
        cmp,
        tracker: !firstParty && isTracker(host, reg),
        social: !firstParty && SOCIAL_DOMAINS.has(reg),
        categories,
        buckets: [...new Set(categories.map((k) => bucketOf.get(k)))],
        matchedBy,
        rule,
        undeclared: idx.canMatch && checked && !budget.capped && !firstParty && !cmp && categories.length === 0,
      };
      for (const k of categories) {
        perCategory[k] = perCategory[k] || { hosts: 0, requests: 0 };
        perCategory[k].hosts++;
        perCategory[k].requests += row.requests;
      }
      hosts.push(row);
    }
    const rank = (r) => (r.undeclared ? (r.tracker ? 0 : 1) : r.categories.length ? 2 : r.firstParty ? 4 : 3);
    hosts.sort((a, b) => rank(a) - rank(b) || b.requests - a.requests || a.host.localeCompare(b.host));
    return {
      canMatch: idx.canMatch,
      rulesStopped: budget.stopped || budget.capped,
      hosts,
      failed: failed.sort((a, b) => b.requests - a.requests || a.host.localeCompare(b.host)),
      perCategory,
      totals: {
        failed: failed.length,
        hosts: hosts.length,
        requests: hosts.reduce((a, h) => a + h.requests, 0),
        thirdParty: hosts.filter((h) => !h.firstParty).length,
        trackers: hosts.filter((h) => h.tracker).length,
        undeclared: hosts.filter((h) => h.undeclared).length,
        undeclaredTrackers: hosts.filter((h) => h.undeclared && h.tracker).length,
      },
    };
  }

  // ---------------- first-party cookies ----------------
  // Declared cookie rules come in three shapes: exact names (OneTrust), globs
  // like "_ga*" (DataGrail) and regexes like "^_fbp$" (Osano). OneTrust's
  // patternKey is a name prefix.
  const RE_CHARS = /[\^$\\[\](){}+?|]/;
  // Plain names and prefixes are compared directly and are free; regexes and
  // globs are patterns and count against budget (null once it is used up).
  function cookieTest(rule, prefix, budget) {
    const r = String(rule || "").trim();
    if (!r) return null;
    if (prefix) return (n) => n.startsWith(r);
    const pattern = RE_CHARS.test(r) || r.includes("*");
    if (!pattern) return (n) => n === r;
    if (budget.compiled >= MAX_RULES) {
      budget.capped = true;
      return null;
    }
    const fn = RE_CHARS.test(r) ? safeRegExp(r) : { test: globTest(r) };
    if (!fn || !fn.test) return null;
    budget.compiled++;
    return (n) => fn.test(n);
  }

  // jar: [{ name, status: "new" | "changed" | "present" }] from the content script.
  // Only cookies the page can see are here: first-party, not HttpOnly.
  function matchCookies(inventory, jar, pageHost, budget = ruleBudget()) {
    const pageReg = registrable(pageHost);
    const tests = [];
    for (const cat of (inventory && inventory.categories) || []) {
      for (const c of cat.cookies) {
        // A cookie declared on another site's domain can't be in this page's jar.
        if (c.host && registrable(c.host) !== pageReg && c.thirdParty) continue;
        const exact = cookieTest(c.name, false, budget);
        const rule = c.rule && c.rule !== c.name ? cookieTest(c.rule, inventory.source && /onetrust/i.test(inventory.source), budget) : null;
        if (exact || rule) tests.push({ key: cat.key, src: c.rule || c.name, fn: (n) => (exact && exact(n)) || (rule && rule(n)) });
      }
    }
    const rows = [];
    for (const j of jar || []) {
      if (!j || !j.name) continue;
      const keys = new Set();
      let rule = null;
      for (const t of tests) {
        if (overBudget(budget)) break;
        if (t.fn(j.name)) {
          keys.add(t.key);
          rule = rule || t.src;
        }
      }
      rows.push({ name: j.name, status: j.status || "present", categories: [...keys], rule });
    }
    const order = { new: 0, changed: 1, present: 2 };
    rows.sort((a, b) => (b.categories.length > 0) - (a.categories.length > 0) || order[a.status] - order[b.status] || a.name.localeCompare(b.name));
    return { canMatch: tests.length > 0, rulesStopped: budget.stopped || budget.capped, rows, seen: Array.isArray(jar) };
  }

  // ---------------- loaded while a category is off ----------------
  // Joins the CMP's current state with what loaded. A host or cookie counts when
  // every category it matched is off; one that also matched an "on" category is
  // listed separately, since it may be allowed under that one.
  function offLoaded(inventory, state, match, cookies) {
    if (!inventory || !inventory.categories || !state || !state.categories) return null;
    const stateOf = new Map(state.categories.map((c) => [c.key, c]));
    const label = new Map(inventory.categories.map((c) => [c.key, c.siteLabel]));
    const off = new Set(
      inventory.categories
        .filter((c) => {
          const st = stateOf.get(c.key);
          return !c.alwaysOn && st && st.on === false && !st.alwaysOn;
        })
        .map((c) => c.key)
    );
    const split = (keys) => ({ off: keys.filter((k) => off.has(k)), on: keys.filter((k) => !off.has(k)) });
    const hosts = [];
    for (const h of (match && match.hosts) || []) {
      const s = split(h.categories || []);
      if (!s.off.length) continue;
      hosts.push({ host: h.host, requests: h.requests, categories: s.off, alsoOn: s.on, matchedBy: h.matchedBy, rule: h.rule, tracker: h.tracker, social: h.social });
    }
    const jar = [];
    for (const c of (cookies && cookies.rows) || []) {
      const s = split(c.categories);
      if (!s.off.length) continue;
      jar.push({ name: c.name, status: c.status, categories: s.off, alsoOn: s.on, rule: c.rule });
    }
    const strict = (r) => r.alsoOn.length === 0;
    return {
      offCategories: [...off].map((k) => ({ key: k, label: label.get(k) || k })),
      hosts,
      cookies: jar,
      totals: {
        hosts: hosts.filter(strict).length,
        hostsShared: hosts.filter((r) => !strict(r)).length,
        cookies: jar.filter(strict).length,
        cookiesNew: jar.filter((r) => strict(r) && r.status !== "present").length,
        cookiesShared: jar.filter((r) => !strict(r)).length,
      },
      canMatchHosts: !!(match && match.canMatch),
      canMatchCookies: !!(cookies && cookies.canMatch && cookies.seen),
    };
  }

  // ---------------- CMP status ----------------
  // cmp: page-side detection { found, ready, scriptUrl, expected }. probes: { [url]: { page: "ok"|"fail", ext: "ok"|"fail"|null } }
  // failedScripts: script URLs on the page whose load failed.
  function cmpStatus(cmp, probes, totals, final, failedScripts) {
    if (cmp && cmp.ready) return "detected";
    // The page refers to a CMP that never got a script tag. Its loader (often
    // Google Tag Manager) failing is the likely reason; without a failure it's
    // only "never loaded". Never "No CMP".
    if (cmp && cmp.expected && !cmp.found) {
      if (!final) return "pending";
      return failedScripts && failedScripts.length ? "blocked" : "not_loaded";
    }
    if (cmp && cmp.found) {
      const p = cmp.scriptUrl && probes ? probes[cmp.scriptUrl] : null;
      if (p && p.page === "fail") return "blocked";
      return final ? "not_initialized" : "pending";
    }
    if (!final) return "pending";
    return totals && totals.trackers > 0 ? "none_trackers" : "none";
  }

  const CMP_STATUS_TEXT = {
    detected: "",
    blocked: "blocked",
    pending: "checking…",
    not_initialized: "script loaded, never started",
    not_loaded: "expected, never loaded",
    none_trackers: "No CMP",
    none: "No CMP found",
  };

  // Toolbar status: a blocked CMP makes every consent reading meaningless, so it
  // wins. "No CMP" only replaces the "no response" status.
  function overallStatus(gpcStatus, cmpSt) {
    // The site can't see GPC at all; what its CMP did next doesn't change that.
    if (gpcStatus === "hidden") return "hidden";
    if (cmpSt === "blocked") return "cmp_blocked";
    if (cmpSt === "none_trackers" && gpcStatus === "no_signal") return "no_cmp";
    return gpcStatus;
  }

  function cmpBadge(cmp, cmpSt, iabName) {
    if (cmp && cmp.expected && !cmp.found && cmpSt !== "pending") return `${cmp.name || "CMP"} · ${CMP_STATUS_TEXT[cmpSt] || cmpSt}`;
    if (!cmp || !cmp.found) return cmpSt === "pending" ? "Looking for a CMP…" : CMP_STATUS_TEXT[cmpSt] || "No CMP found";
    const name = cmp.name === "IAB CMP" && iabName ? iabName : cmp.name || "CMP";
    if (cmpSt === "blocked") return `${name} · blocked`;
    if (cmpSt === "not_initialized") return `${name} · script loaded, never started`;
    return `${name} · via ${cmp.via || "script tag"}`;
  }

  // ---------------- bucket table ----------------
  function bucketTable(inventory, state, match, cookies) {
    if (!inventory || !inventory.categories) return null;
    const stateOf = new Map(((state && state.categories) || []).map((c) => [c.key, c]));
    const rows = [];
    for (const b of S.BUCKETS) {
      const cats = inventory.categories.filter((c) => c.bucket === b.id);
      if (b.id === "other" && !cats.length) continue;
      rows.push({
        bucket: b.id,
        label: b.label,
        present: cats.length > 0,
        note: cats.length ? null : "not a category on this CMP",
        categories: cats.map((c) => {
          const st = stateOf.get(c.key);
          return {
            key: c.key,
            siteLabel: c.siteLabel,
            parent: c.parent,
            alwaysOn: c.alwaysOn,
            on: c.alwaysOn ? true : st && st.on != null ? !!st.on : null,
            declared: c.declared,
            loaded: match && match.canMatch ? (match.perCategory[c.key] || { hosts: 0 }).hosts : null,
            loadedCookies: cookies && cookies.canMatch && cookies.seen ? cookies.rows.filter((r) => r.categories.includes(c.key)).length : null,
            // Of those, set or rewritten during this load (not just already there).
            setCookies: cookies && cookies.canMatch && cookies.seen ? cookies.rows.filter((r) => r.categories.includes(c.key) && r.status !== "present").length : null,
          };
        }),
      });
    }
    return rows;
  }

  // ---------------- findings ----------------
  const AD_VENDORS = [
    ["Bing Ads", /bing ads|microsoft ads|\buet\b|bat\.bing/i],
    ["Google Ads", /google ads|\bgads\b|adwords|doubleclick|floodlight|googleadservices|googlesyndication/i],
    ["Meta Pixel", /facebook|meta pixel|\bfbq?\b/i],
    ["TikTok Pixel", /tiktok/i],
    ["Criteo", /criteo/i],
    ["The Trade Desk", /trade ?desk|adsrvr/i],
    ["Yahoo", /yahoo dot|yahoo ads/i],
    ["Pinterest Tag", /pinterest/i],
    ["Snap Pixel", /snapchat|snap pixel/i],
    ["LinkedIn Insight", /linkedin/i],
    ["Amazon Ads", /amazon ads|amazon-adsystem|ads - amazon/i],
    ["Nextdoor Ads", /nextdoor/i],
    ["Taboola", /taboola/i],
    ["Outbrain", /outbrain/i],
    ["Reddit Pixel", /reddit/i],
  ];
  const RECORDERS = [
    ["Hotjar", /hotjar/i],
    ["FullStory", /fullstory/i],
    ["Contentsquare", /contentsquare|clicktale/i],
    ["Decibel", /decibel/i],
    ["Mouseflow", /mouseflow/i],
    ["Microsoft Clarity", /clarity\.ms|microsoft clarity/i],
  ];

  function declaredNames(cat) {
    const names = [];
    for (const s of cat.services) names.push(`${s.name || ""} ${s.vendor || ""}`);
    for (const s of cat.scripts) names.push(`${s.name || ""} ${s.vendor || ""}`);
    for (const h of cat.hosts) names.push(`${h.host || ""} ${h.name || ""}`);
    return names;
  }

  const hostOfUrl = (u) => {
    try {
      return new URL(u).hostname;
    } catch {
      return "";
    }
  };

  function findings(ctx) {
    const { inventory, match, cmp, cmpSt } = ctx;
    const out = [];
    const bucketLabel = Object.fromEntries(S.BUCKETS.map((b) => [b.id, b.label]));
    const name = (cmp && cmp.name) || "CMP";

    if ((match && match.rulesStopped) || (ctx.cookies && ctx.cookies.rulesStopped)) {
      out.push({ level: "info", code: "rules_stopped", text: `${name}'s rule list was too large or too slow to finish matching; some hosts or cookies may be shown as undeclared or unmatched.` });
    }

    const expected = !!(cmp && cmp.expected);
    const hintText = expected && cmp.hints && cmp.hints.length ? ` (${cmp.hints.join("; ")})` : "";
    const failedScripts = (ctx.failedScripts || []).map((u) => hostOfUrl(u)).filter(Boolean);
    const failedHosts = [...new Set(failedScripts)];
    if (cmpSt === "blocked" && expected) {
      out.push({
        level: "warn",
        code: "cmp_blocked",
        text: `The page refers to ${name}${hintText}, but its script never loaded. ${failedScripts.length} script${failedScripts.length === 1 ? "" : "s"} on the page failed to load (${failedHosts.slice(0, 5).join(", ")}), most likely including the one that adds ${name}. Consent state can't be read. Pause the blocker (Pi-hole, content blocker) and reload.`,
      });
    } else if (cmpSt === "blocked") {
      out.push({
        level: "warn",
        code: "cmp_blocked",
        text: `${name} script tag is on the page but the script was blocked (the same URL fails to load). Consent state can't be read. Pause the blocker (Pi-hole, content blocker) and reload.`,
      });
    }
    if (cmpSt === "not_loaded") {
      out.push({ level: "info", code: "cmp_not_loaded", text: `The page refers to ${name}${hintText}, but its script never loaded and no script on the page was seen failing.` });
    }
    if (cmpSt === "not_initialized") {
      out.push({ level: "info", code: "cmp_not_initialized", text: `${name} script tag is present and its URL loads, but the CMP never started on this page.` });
    }
    if (cmpSt === "none_trackers") {
      out.push({
        level: "bad",
        code: "no_cmp",
        text: `No CMP found, and ${match.totals.trackers} tracker host${match.totals.trackers === 1 ? "" : "s"} loaded (${match.hosts.filter((h) => h.tracker).slice(0, 5).map((h) => h.host).join(", ")}).`,
      });
    }

    if (match && match.failed && match.failed.length) {
      const f = match.failed;
      out.push({
        level: "info",
        code: "hosts_failed",
        text: `${f.length} host${f.length === 1 ? "" : "s"} never loaded (every request blocked or failed), so ${f.length === 1 ? "it isn't" : "they aren't"} counted as loaded: ${f.slice(0, 5).map((h) => h.host).join(", ")}${f.length > 5 ? ", …" : ""}.`,
      });
    }

    for (const cat of (inventory && inventory.categories) || []) {
      const label = `${bucketLabel[cat.bucket]} ("${cat.siteLabel}")`;
      if (cat.alwaysOn && cat.bucket !== "necessary") {
        out.push({ level: "warn", code: "always_on", bucket: cat.bucket, text: `${label} is always active; visitors can't turn it off.` });
      }
      if (cat.bucket === "targeting" || cat.bucket === "social") continue;
      const names = declaredNames(cat);
      const hits = (table) =>
        table.map(([vendor, re]) => [vendor, names.filter((n) => re.test(n)).length]).filter(([, n]) => n > 0);
      for (const [vendor, n] of hits(AD_VENDORS)) {
        out.push({ level: "bad", code: "ad_vendor_misfiled", bucket: cat.bucket, text: `${vendor}: ${n} declared item${n === 1 ? "" : "s"} filed under ${label}, not Targeting/Advertising.` });
      }
      if (cat.bucket !== "performance") {
        for (const [vendor, n] of hits(RECORDERS)) {
          out.push({ level: "warn", code: "recorder_misfiled", bucket: cat.bucket, text: `${vendor} (session recording): ${n} declared item${n === 1 ? "" : "s"} filed under ${label}.` });
        }
      }
    }

    const ol = ctx.offLoaded;
    // Cookies that were already there at page start may predate the opt-out, so
    // only cookies set or rewritten during this load count toward the finding.
    if (ol && (ol.totals.hosts || ol.totals.cookiesNew)) {
      const offNames = ol.offCategories.map((c) => `"${c.label}"`).join(", ");
      const list = (rows, key) => rows.filter((r) => !r.alsoOn.length).slice(0, 8).map((r) => r[key]).join(", ");
      const setNow = ol.cookies.filter((c) => c.status !== "present");
      const parts = [];
      if (ol.totals.hosts) parts.push(`${ol.totals.hosts} host${ol.totals.hosts === 1 ? "" : "s"} (${list(ol.hosts, "host")}${ol.totals.hosts > 8 ? ", …" : ""})`);
      if (ol.totals.cookiesNew) parts.push(`${ol.totals.cookiesNew} cookie${ol.totals.cookiesNew === 1 ? "" : "s"} set during this load (${list(setNow, "name")}${ol.totals.cookiesNew > 8 ? ", …" : ""})`);
      out.push({
        level: "bad",
        code: "loaded_while_off",
        text: `Still loaded with ${offNames} off: ${parts.join(" and ")}. See "Loaded while opted out" below.`,
      });
    }

    if (match && match.canMatch) {
      const social = (inventory.categories || []).filter((c) => c.bucket === "social");
      const socialEmpty = social.every((c) => c.declared.count === 0 && c.hosts.length === 0);
      const socialLoaded = match.hosts.filter((h) => h.undeclared && h.social);
      if (socialEmpty && socialLoaded.length) {
        out.push({
          level: "bad",
          code: "social_undeclared",
          bucket: "social",
          text: `${social.length ? "Social media category is empty" : "There is no Social media category"}, but ${socialLoaded.map((h) => h.host).join(", ")} loaded.`,
        });
      }
      const und = match.hosts.filter((h) => h.undeclared && h.tracker);
      if (und.length) {
        out.push({
          level: "bad",
          code: "undeclared_trackers",
          text: `${und.length} tracker host${und.length === 1 ? "" : "s"} loaded without being declared in any category: ${und.slice(0, 12).map((h) => h.host).join(", ")}${und.length > 12 ? ", …" : ""}.`,
        });
      }
      const rest = match.totals.undeclared - und.length;
      if (rest > 0) out.push({ level: "info", code: "undeclared_other", text: `${rest} other third-party host${rest === 1 ? "" : "s"} loaded without a declaration (CDNs, fonts, embeds and similar).` });
    } else if (inventory && match) {
      out.push({ level: "info", code: "no_host_matching", text: inventory.note || "This CMP's inventory has no hosts or script rules, so loaded hosts can't be matched to categories." });
    }
    return out;
  }

  // ---------------- CSV ----------------
  const CSV_COLS = [
    "url", "timestamp", "gpc_sent", "gpc_page", "gpc_status", "cmp", "cmp_via", "cmp_status", "row_type", "bucket", "site_label",
    "category_key", "state", "declared", "loaded_hosts", "host", "requests", "matched_by", "flags", "detail", "cookie",
  ];
  const cell = (v) => {
    if (v == null) return "";
    let s = String(v);
    // Values come from web pages; don't let a spreadsheet run them. Leading tabs,
    // carriage returns and whitespace are stripped by some importers first.
    if (/^[\s\u0000-\u001f]*[=+\-@]/.test(s) || /^[\t\r]/.test(s)) s = `'${s}`;
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };

  // report: the record the background stores per tab (see background.js buildRecord).
  function toCsv(report) {
    const base = {
      url: report.url,
      timestamp: new Date(report.ts).toISOString(),
      gpc_sent: report.gpcSent === true ? "yes" : report.gpcSent === false ? "no" : "unknown",
      gpc_status: report.gpcStatus,
      // What the page's scripts saw; differs from gpc_sent when GPC is hidden from the page.
      gpc_page: "gpcPage" in report ? (report.gpcPage === true ? "yes" : report.gpcPage === false ? "no" : "unknown") : "",
      cmp: report.cmp ? report.cmp.label : "",
      cmp_via: report.cmp ? report.cmp.via || "" : "",
      cmp_status: report.cmp ? report.cmp.status : "",
    };
    const rows = [];
    for (const b of report.buckets || []) {
      if (!b.present) rows.push({ ...base, row_type: "category", bucket: b.label, detail: b.note });
      for (const c of b.categories) {
        rows.push({
          ...base,
          row_type: "category",
          bucket: b.label,
          site_label: c.siteLabel,
          category_key: c.key,
          state: c.alwaysOn ? "always on" : c.on === true ? "on" : c.on === false ? "off" : "unknown",
          declared: c.declared.text,
          loaded_hosts: c.loaded == null ? "n/a" : c.loaded,
          detail: c.parent ? `under ${c.parent.key}${c.parent.label && c.parent.label !== c.parent.key ? ` ${c.parent.label}` : ""}` : "",
        });
      }
    }
    const ol = report.offLoaded;
    const offHost = new Map(((ol && ol.hosts) || []).map((r) => [r.host, r]));
    const offFlag = (r) => (!r ? null : r.alsoOn.length ? "category off (also matched an on category)" : "category off");
    for (const h of (report.loaded && report.loaded.hosts) || []) {
      const flags = [offFlag(offHost.get(h.host)), h.firstParty && "first-party", h.cmp && "cmp", h.tracker && "tracker", h.social && "social", h.undeclared && "undeclared"].filter(Boolean);
      rows.push({
        ...base,
        row_type: "host",
        bucket: (h.buckets || []).map((id) => (S.BUCKETS.find((b) => b.id === id) || {}).label).join("; "),
        category_key: (h.categories || []).join("; "),
        host: h.host,
        requests: h.requests,
        matched_by: h.matchedBy || "",
        flags: flags.join("; "),
        detail: h.rule || "",
      });
    }
    const offCookie = new Map(((ol && ol.cookies) || []).map((r) => [r.name, r]));
    for (const c of (report.cookies && report.cookies.rows) || []) {
      rows.push({
        ...base,
        row_type: "cookie",
        bucket: "",
        category_key: c.categories.join("; "),
        matched_by: c.rule ? "cookie rule" : "",
        flags: [offFlag(offCookie.get(c.name)), c.status === "new" ? "set this load" : c.status === "changed" ? "updated this load" : "present at page start"].filter(Boolean).join("; "),
        detail: c.rule || "",
        cookie: c.name,
      });
    }
    for (const f of report.findings || []) rows.push({ ...base, row_type: "finding", flags: f.level, detail: f.text });
    return [CSV_COLS.join(","), ...rows.map((r) => CSV_COLS.map((c) => cell(r[c])).join(","))].join("\r\n");
  }

  const api = {
    registrable, normHost, safeRegExp, globTest, ruleBudget, matchLoaded, matchCookies, offLoaded, cmpStatus, overallStatus, cmpBadge, bucketTable, findings, toCsv,
    isTracker, IAB_CMP_FALLBACK, CMP_STATUS_TEXT, CSV_COLS, CMP_DOMAINS,
  };
  root.GPCAnalyze = api;
  if (typeof module !== "undefined") module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
