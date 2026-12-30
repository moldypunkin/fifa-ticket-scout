// A Ticketmaster scan that fails has to SAY so.
//
// Denver Broncos v TBD - Wild Card (1E0065888E4A2A3D), straight after a queue.
// The queue watcher did its job: the id was found nine seconds after the
// hand-off and the scan dispatched. Then, 272ms later:
//
//   [TM] Fetching facets from: .../event/1E0065888E4A2A3D/facets?by=section...
//   [TM] Facets fetch error: Failed to fetch
//   [scan error] Ticketmaster returned no inventory for this event -- it may be
//                a resale-only listing, which is served by a different system.
//
// Two faults there. "Failed to fetch" is a TypeError: the browser refused the
// request and there was never an HTTP response, so the resale-only line is a
// guess about a 404 that did not happen. And the popup, which receives that
// error as SCAN_PROGRESS status "error", had no branch for it -- so it kept
// showing "Scanning..." for the life of the window and printed "NaN%" into the
// progress line, because completed and total both arrive undefined.
const fs = require("fs");
const vm = require("vm");
const EXT = require("./ext-dir");
const extractFn = require("./extract-fn");
const down = (s) => s.replace(/\?\.\[/g, "[").replace(/\?\.\(/g, "(")
  .replace(/(\w|\)|\])\?\./g, "$1.").replace(/ \?\? /g, " || ");

let fail = 0;
const out = console.log;
const check = (l, c, d) => { if (!c) fail++; out(`${c ? "ok  " : "FAIL"} ${l}${d ? " - " + d : ""}`); };

const popupSrc = fs.readFileSync(EXT + "/popup.js", "utf8");
const adapterSrc = fs.readFileSync(EXT + "/ticketmaster-adapter.js", "utf8");
const injectedSrc = fs.readFileSync(EXT + "/injected.js", "utf8");
const contentSrc = fs.readFileSync(EXT + "/content.js", "utf8");

// --- a stub of just the elements updateScanProgress touches ---
function makeDom() {
  const el = {};
  const ids = ["progressFill", "liveBadgeText", "liveBadge", "scanPillFill", "scanPillText",
    "noData", "dashboard", "emptyTitle", "emptyHint", "emptyAction", "scanBtn",
    "scanBtnText", "scanProgress", "progressText"];
  for (const id of ids) el[id] = { textContent: "", style: {}, disabled: false, classList: { toggle: () => {} } };
  // The state startScan actually leaves behind, so that "it no longer says
  // Scanning..." and "the button is usable again" are real assertions rather
  // than readings of a blank fixture -- both passed against the unfixed popup
  // when this started empty.
  el.emptyTitle.textContent = "Scanning...";
  el.emptyHint.textContent = "Fetching available seats from Ticketmaster...";
  el.noData.style.display = "block";
  el.scanProgress.style.display = "block";
  el.scanBtn.disabled = true;
  el.scanBtnText.textContent = "Scanning...";
  return el;
}

function runProgress(status, extra) {
  const el = makeDom();
  const ctx = {
    document: { getElementById: (id) => el[id] || null },
    console: { log: () => {} },
    Math, Date, Number, String, Object, JSON, isFinite, isNaN,
    currentPerfId: null, lastScanTime: 0, scanStartTime: 0, scanElapsed: 0, lastPillPct: 0,
    updateScanAgo: () => {}, formatElapsed: (ms) => String(ms), setTimeout: () => 1,
  };
  vm.createContext(ctx);
  vm.runInContext(down(extractFn(popupSrc, "updateScanProgress")), ctx,
    { filename: "updateScanProgress" });
  ctx.updateScanProgress("1E0065888E4A2A3D", extra && extra.completed,
    extra && extra.total, status, undefined, extra && extra.error);
  return el;
}

out("--- a failed scan stops looking like a running one ---");
const WHY = "The browser refused the inventory request before Ticketmaster answered it.";
const errEl = runProgress("error", { error: WHY });
check("the empty state says it failed", errEl.emptyTitle.textContent === "Scan failed",
  errEl.emptyTitle.textContent);
check("the reason reaches the screen", errEl.emptyHint.textContent === WHY,
  errEl.emptyHint.textContent);
check("it no longer says Scanning...", !/Scanning/i.test(errEl.emptyTitle.textContent));
check("the empty state is shown", errEl.noData.style.display === "block");
check("the scan button is usable again", errEl.scanBtn.disabled === false);
check("the button invites a retry", errEl.scanBtnText.textContent === "Try Again",
  errEl.scanBtnText.textContent);
check("the progress bar is put away", errEl.scanProgress.style.display === "none");
check("no NaN is printed anywhere",
  !/NaN/.test(errEl.progressText.textContent + "|" + errEl.emptyHint.textContent +
    "|" + errEl.scanPillText.textContent),
  errEl.progressText.textContent);

out("");
out("--- a failure with no reason still reports honestly ---");
const bareEl = runProgress("error", {});
check("it falls back to a plain statement", /stopped before it returned/.test(bareEl.emptyHint.textContent),
  bareEl.emptyHint.textContent);
check("and still frees the button", bareEl.scanBtn.disabled === false);

out("");
out("--- the Ticketmaster done signal is recognised ---");
const doneEl = runProgress("complete", { completed: 1, total: 1 });
check("complete counts as finished", doneEl.progressText.textContent === "Done!",
  doneEl.progressText.textContent);
check("the badge reads SCANNED", doneEl.liveBadgeText.textContent === "SCANNED",
  doneEl.liveBadgeText.textContent);
check("the button is released", doneEl.scanBtn.disabled === false);
check("the scan path still emits complete",
  /status: "complete"/.test(injectedSrc));

out("");
out("--- the adapter says WHY, instead of the caller guessing ---");
check("a refused request is classified as a network refusal",
  /function isRefusal\(e\)/.test(adapterSrc) && /isRefusal\(error\)/.test(adapterSrc));
check("an abort is never mistaken for a refusal",
  /if \(e\.name === 'AbortError'\) return false;/.test(adapterSrc));
check("the refusal explains the preflight",
  /preflight/i.test(adapterSrc));
check("a timeout is classified separately",
  /AbortError/.test(adapterSrc));
check("an HTTP status is reported as a status",
  /answered the \$\{src\.label\} inventory request with HTTP/.test(adapterSrc));
check("404 keeps its own wording",
  /not served by ISMDS/.test(adapterSrc));
check("the reason is exposed to the caller",
  /lastFacetsFailure/.test(adapterSrc));
check("it is cleared at the start of each attempt",
  /facetsFailure = null;[\s\S]{0,80}async function fetchTicketmasterFacets|async function fetchTicketmasterFacets\([^)]*\) \{\s*facetsFailure = null;/.test(adapterSrc));
check("injected.js prefers the real reason over the resale guess",
  /lastFacetsFailure\(\)/.test(injectedSrc) &&
  /why \|\| "Ticketmaster returned no inventory/.test(injectedSrc));

out("");
out("--- neither facets request can hang ---");
check("the first page is fetched through the shared path",
  /await facetsRequest\(url, headers\)/.test(adapterSrc));
check("the shared path is what applies the timeout",
  /const r = await timedFetch\(url, \{ method: 'GET', headers, credentials: 'include' \}\)/
    .test(adapterSrc));
check("further pages are too", /await facetsRequest\(next, headers\)/.test(adapterSrc));
check("no bare fetch is left in the adapter", !/await fetch\(/.test(adapterSrc));
check("the abort is real", /new AbortController\(\)/.test(adapterSrc) &&
  /controller\.abort\(\)/.test(adapterSrc));
check("the timer is cleared on both outcomes",
  (adapterSrc.match(/clearTimeout\(timer\)/g) || []).length >= 2);

out("");
out("--- the error still travels the whole way ---");
check("content.js relays a scan error as progress",
  /FIFA_TICKET_SCOUT_SCAN_ERROR/.test(contentSrc) && /status: "error"/.test(contentSrc));
check("the popup listener forwards the message text",
  /updateScanProgress\(message\.performanceId, message\.completed, message\.total, message\.status, message\.eta, message\.error\)/
    .test(popupSrc));
check("updateScanProgress accepts it",
  /function updateScanProgress\(perfId, completed, total, status, eta, error\)/.test(popupSrc));

out("");
out("--- a refused request is retried where CORS does not apply ---");
const bgSrc = fs.readFileSync(EXT + "/background.js", "utf8");
const manifest = JSON.parse(fs.readFileSync(EXT + "/manifest.json", "utf8"));
check("the manifest grants the worker that host",
  (manifest.host_permissions || []).indexOf("https://services.ticketmaster.com/*") !== -1);
check("only a refusal is retried, not a timeout or a status",
  /if \(!isRefusal\(e\)\) throw e;/.test(adapterSrc));
check("the adapter asks the page to relay it",
  /FIFA_TICKET_SCOUT_BG_FETCH'/.test(adapterSrc));
check("and waits for a reply keyed to the request",
  /FIFA_TICKET_SCOUT_BG_FETCH_RESULT/.test(adapterSrc) && /workerPending\[d\.id\]/.test(adapterSrc));
check("a reply that never comes still ends the scan",
  /the service worker did not answer within/.test(adapterSrc));
check("content.js relays both directions",
  /FIFA_TICKET_SCOUT_BG_FETCH"/.test(contentSrc) &&
  /FIFA_TICKET_SCOUT_BG_FETCH_RESULT/.test(contentSrc) &&
  /TM_FACETS_FETCH/.test(contentSrc));
check("the relay answers even when the worker errors",
  /chrome\.runtime\.lastError/.test(contentSrc) &&
  /the service worker sent no reply/.test(contentSrc));
check("the worker handles the request asynchronously",
  /message\.type === "TM_FACETS_FETCH"/.test(bgSrc) &&
  /fetchFacetsFromWorker\(message\.url, message\.headers\)/.test(bgSrc));
check("the worker is not a general proxy",
  /TM_FACETS_HOSTS = \["services\.ticketmaster\.com", "offeradapter\.ticketmaster\.com"\]/.test(bgSrc) &&
  /TM_FACETS_HOSTS\.indexOf\(parsed\.hostname\) === -1/.test(bgSrc) &&
  /parsed\.protocol !== "https:"/.test(bgSrc));
// Exact match, not a suffix test. `endsWith(".ticketmaster.com")` would admit
// anything the page could name under that domain, and a bare `includes` would
// admit evil.com/?x=ticketmaster.com -- which is the general proxy this is
// written not to be.
check("the allowlist matches whole hosts, not endings",
  !/endsWith\(["'`]\.?ticketmaster/.test(bgSrc) &&
  !/hostname\.includes\(/.test(bgSrc));
check("it refuses any other host out loud",
  /refused a worker fetch for/.test(bgSrc));
check("forbidden headers are dropped rather than pretended",
  /TM_DROP_HEADERS = \["referer", "user-agent"\]/.test(bgSrc));
check("the worker request can time out too",
  /controller\.abort\(\), 20000/.test(bgSrc));
check("a real status found by the worker is reported as one",
  /return \{ ok: false, status: res\.status \};/.test(bgSrc) &&
  /the refusal in the page was hiding a real status/.test(adapterSrc));
check("both routes failing says so",
  /in the page and through the extension both/.test(adapterSrc));

out("");
out("--- and the retry actually behaves, not just reads right ---");

// facetsRequest is the whole decision: try the page, and ONLY on a refusal ask
// the worker. Driven here with both routes stubbed, so each outcome is observed
// rather than inferred from the source. Last in the file because it is async
// and owns the exit.
function runRequest(pageOutcome, workerResult) {
  const asked = { worker: 0 };
  const ctx = {
    console: { log: () => {} },
    // Every facets request records itself here so the page-side store can tell
    // the scan's own traffic from the page's.
    ourFacetUrls: new Set(),
    Object, Promise, JSON, Date, Math, TypeError, Error, String, Number, Set,
    setTimeout: () => 1, clearTimeout: () => {},
    timedFetch: () => pageOutcome(),
    workerFacetsFetch: () => { asked.worker++; return Promise.resolve(workerResult); },
  };
  vm.createContext(ctx);
  vm.runInContext(down(extractFn(adapterSrc, "isRefusal")), ctx, { filename: "isRefusal" });
  // extractFn finds "function <name>", so the leading `async` is not part of
  // what it returns. Put it back, or the awaits inside are a syntax error.
  vm.runInContext("async " + down(extractFn(adapterSrc, "facetsRequest")), ctx,
    { filename: "facetsRequest" });
  return { run: ctx.facetsRequest("https://services.ticketmaster.com/x", {}), asked };
}

const refused = () => Promise.reject(new TypeError("Failed to fetch"));
const abortErr = () => { const e = new Error("aborted"); e.name = "AbortError"; return Promise.reject(e); };

(async () => {
  const okPage = runRequest(
    () => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ facets: [1] }) }),
    { ok: true, status: 200, body: { facets: [9, 9] } });
  const a = await okPage.run;
  check("a working page request is used as is", a.ok === true && a.via === "page" &&
    a.body.facets.length === 1, JSON.stringify(a.body));
  check("and the worker is never troubled", okPage.asked.worker === 0,
    String(okPage.asked.worker));

  const rescued = runRequest(refused, { ok: true, status: 200, body: { facets: [7, 7, 7] } });
  const b = await rescued.run;
  check("a refused request is rescued by the worker", b.ok === true && b.via === "worker",
    JSON.stringify({ ok: b.ok, via: b.via }));
  check("the worker's body is what comes back", b.body.facets.length === 3,
    JSON.stringify(b.body));
  check("the worker was asked exactly once", rescued.asked.worker === 1,
    String(rescued.asked.worker));

  const statusFound = runRequest(refused, { ok: false, status: 403 });
  const c = await statusFound.run;
  check("a status the page could not see is surfaced",
    c.ok === false && c.status === 403 && c.via === "worker",
    JSON.stringify({ ok: c.ok, status: c.status }));

  const bothDead = runRequest(refused, { ok: false, error: "nope" });
  const d = await bothDead.run;
  check("both routes refused gives no status and says why",
    d.ok === false && d.status === null && d.error === "nope",
    JSON.stringify({ status: d.status, error: d.error }));

  const timedOut = runRequest(abortErr, { ok: true, status: 200, body: {} });
  let threw = null;
  try { await timedOut.run; } catch (e) { threw = e; }
  check("a timeout is rethrown for the caller to classify",
    threw !== null && threw.name === "AbortError", threw && threw.name);
  check("and is NOT retried through the worker", timedOut.asked.worker === 0,
    String(timedOut.asked.worker));

  // --- the log must not speculate past what the status already says -------
  // From the 2026-12-30 17:21 log, with the fallback live:
  //   [TM] Facets request failed with status 403 (via the worker)
  //   [TM] facets returned nothing ... If the request 404'd ... or Ticketmaster
  //        is only reselling this event ... the candidate ranking below shows
  //        where it actually is.
  //   [scan error] Ticketmaster answered the inventory request with HTTP 403.
  // Three lines under a confirmed 403 it still guessed at a 404 and at resale,
  // and the ranking it pointed at never printed: reportCandidates() is
  // suppressed on Ticketmaster by design.
  // --- both inventory hosts, merged ---------------------------------------
  // The Denver wild-card event, 2026-12-30: services.ticketmaster.com answered
  // 403 while the page pulled 34 kB of listings from offeradapter in the same
  // second, same apikey. One host refusing must not end the scan.
  out("");
  out("--- primary is the scan; the resale host is its fallback ---");

  const srcLiteral = /const FACET_SOURCES = \[[\s\S]*?\n  \];/.exec(adapterSrc);
  check("the adapter declares both sources", !!srcLiteral, "FACET_SOURCES not found");
  const SOURCES = srcLiteral ? vm.runInNewContext(srcLiteral[0] + "\nFACET_SOURCES") : [];
  const bySource = {};
  for (const x of SOURCES) bySource[x.label] = x;

  check("primary still asks services for available inventory",
    bySource.primary &&
    bySource.primary.root === "https://services.ticketmaster.com/api/ismds" &&
    bySource.primary.q === "available" &&
    /ecommerce\.consumer\.desktop\./.test(bySource.primary.channel),
    JSON.stringify(bySource.primary));
  check("resale asks offeradapter, exactly as the page did",
    bySource.resale &&
    bySource.resale.root === "https://offeradapter.ticketmaster.com/api/ismds" &&
    bySource.resale.q === 'and(available, inventorytypes:"resale")' &&
    bySource.resale.channel ===
      "internal.mcommerce.consumer.mobile.web.browser.ticketmaster.us",
    JSON.stringify(bySource.resale));

  // The two hosts do NOT publish the same dimensions, so they must not be
  // sent the same query. offeradapter has no `section`: all 289 resale facets
  // captured on 2026-12-30 lacked the key and the response's own _links.self
  // echoed a grouping without it. Asking for one is a 403, not an empty answer
  // -- measured against the page's own shape three seconds apart in the same
  // window. An edit that "tidies" these two back into one shape puts the
  // Denver wild-card scan back to refusing every time.
  check("primary groups by section, which services publishes",
    bySource.primary &&
    /^section seating attributes/.test(bySource.primary.by) &&
    !/\btickettypes\b|\bshape\b|\blisting\b/.test(bySource.primary.by),
    JSON.stringify(bySource.primary && bySource.primary.by));

  check("resale never asks offeradapter for a section",
    bySource.resale && !/\bsection\b/.test(bySource.resale.by),
    JSON.stringify(bySource.resale && bySource.resale.by));

  check("resale sends the page's observed shape verbatim",
    bySource.resale && bySource.resale.by ===
      "shape tickettypes attributes available accessibility offer placeGroups " +
      "inventoryType offerType description area listing seating",
    JSON.stringify(bySource.resale && bySource.resale.by));

  // compress is the server's own default on offeradapter and the page omits
  // it; embed=description resolves an id resale never reads. Neither is known
  // to be fatal, but only the observed shape is known to be safe.
  check("resale omits compress, primary keeps it",
    bySource.primary && bySource.resale &&
    bySource.primary.compress === "places" && !bySource.resale.compress,
    JSON.stringify([bySource.primary && bySource.primary.compress,
                    bySource.resale && bySource.resale.compress]));

  check("resale embeds only what the page embedded",
    bySource.resale && Array.isArray(bySource.resale.embed) &&
    bySource.resale.embed.slice().sort().join(",") === "area,offer",
    JSON.stringify(bySource.resale && bySource.resale.embed));

  // Price lives on the embedded offer, on both hosts.
  check("both hosts embed the offer that carries price",
    bySource.primary && bySource.resale &&
    bySource.primary.embed.indexOf("offer") !== -1 &&
    bySource.resale.embed.indexOf("offer") !== -1,
    JSON.stringify([bySource.primary && bySource.primary.embed,
                    bySource.resale && bySource.resale.embed]));

  // The builder must honour the per-source fields rather than reintroducing
  // a shared literal.
  check("only the mirror host is marked as a fallback",
    bySource.primary && bySource.resale &&
    bySource.resale.fallbackOnly === true && !bySource.primary.fallbackOnly,
    JSON.stringify([bySource.primary && bySource.primary.fallbackOnly,
                    bySource.resale && bySource.resale.fallbackOnly]));

  check("the loop skips a fallback source once it holds facets",
    /if \(src\.fallbackOnly && merged\.facets\.length\) \{/.test(adapterSrc),
    "the fallbackOnly gate is not in fetchTicketmasterFacets");

  check("and a skipped source is counted apart from a failed one",
    /skipped\.push\(src\.label\);/.test(adapterSrc) &&
    /const asked = FACET_SOURCES\.length - skipped\.length;/.test(adapterSrc),
    "skipped sources are folded into the failure count");

  check("the param builder reads the source, not a constant",
    /params\.set\('by', src\.by\)/.test(adapterSrc) &&
    /if \(src\.compress\) params\.set\('compress', src\.compress\)/.test(adapterSrc) &&
    /for \(const value of src\.embed\) params\.append\('embed', value\)/.test(adapterSrc),
    "facetsParamsFor still hardcodes the query shape");

  function runMerge(results, captures) {
    const calls = [];
    const ctx = {
      captureFor(src) { return (captures || {})[src.label] || null; },
      console: { log() {} },
      navigator: { userAgent: "test" },
      URLSearchParams,
      facetsFailure: null,
      facetsStatus: null,
      FACET_SOURCES: SOURCES,
      async fetchFacetsFrom(eventId, src) {
        calls.push(src.label);
        return results[src.label];
      },
    };
    vm.createContext(ctx);
    vm.runInContext("async " + down(extractFn(adapterSrc, "fetchTicketmasterFacets")) +
      ";\nthis.__run = fetchTicketmasterFacets;", ctx, { filename: "fetchFacets" });
    return { ctx, calls, run: ctx.__run("E1", "tok", "cid") };
  }

  const okRes = (n) => ({ ok: true, data: { facets: new Array(n).fill(1),
    _embedded: { offer: new Array(n).fill(2) } } });
  const badRes = (status) => ({ ok: false, status,
    reason: status != null ? `HTTP ${status}.` : "refused." });

  // offeradapter mirrors services -- 1399 distinct offer ids under 2798
  // embedded on the Peach Bowl -- so asking it when primary already answered
  // buys a duplicate of every facet and a second preflighted request.
  const both = runMerge({ primary: okRes(2), resale: okRes(3) });
  const mBoth = await both.run;
  check("primary answering is the whole scan", both.calls.join(",") === "primary",
    both.calls.join(","));
  check("the mirror host is not asked at all",
    both.calls.indexOf("resale") === -1, both.calls.join(","));
  check("and nothing is duplicated into the result",
    mBoth && mBoth.facets.length === 2 && mBoth._embedded.offer.length === 2,
    JSON.stringify({ f: mBoth && mBoth.facets.length }));
  check("a source that was never asked is not a failure",
    both.ctx.facetsFailure === null, String(both.ctx.facetsFailure));

  // "Nothing" is not only a refusal: a 200 with an empty facets array leaves
  // the scan with just as little, and the Music City Bowl answered exactly
  // that on both hosts.
  const empty = runMerge({ primary: okRes(0), resale: okRes(4) });
  const mEmpty = await empty.run;
  check("an empty primary still reaches the fallback",
    empty.calls.join(",") === "primary,resale", empty.calls.join(","));
  check("and the fallback's facets are what comes back",
    mEmpty && mEmpty.facets.length === 4,
    JSON.stringify(mEmpty && mEmpty.facets.length));

  const denver = runMerge({ primary: badRes(403), resale: okRes(4) });
  const mDenver = await denver.run;
  check("a 403 on primary does NOT end the scan",
    mDenver !== null && mDenver.facets.length === 4,
    JSON.stringify(mDenver && mDenver.facets.length));
  check("and nothing is reported as a failure",
    denver.ctx.facetsFailure === null, String(denver.ctx.facetsFailure));

  const dead = runMerge({ primary: badRes(403), resale: badRes(null) });
  const mDead = await dead.run;
  check("only both failing gives up", mDead === null, JSON.stringify(mDead));
  check("and the status that came back is the one kept",
    dead.ctx.facetsStatus === 403, String(dead.ctx.facetsStatus));
  check("with both reasons told, not just one",
    /HTTP 403\./.test(dead.ctx.facetsFailure) && /refused\./.test(dead.ctx.facetsFailure),
    String(dead.ctx.facetsFailure));

  out("");
  out("--- a refused source falls back to the page's own copy ---");

  // offeradapter answers for ~60s after page load (meta.expires - meta.modified)
  // and refuses afterwards, so the request a button press issues is usually too
  // late. The page fetched the same body on load and the fetch wrapper kept it.
  const capKept = {
    data: { facets: [{ k: 1 }, { k: 2 }], _embedded: { offer: [{ o: 1 }] } },
    ageMs: 42000, ageText: "42s"
  };

  const capRun = runMerge({ primary: badRes(403), resale: badRes(403) },
                          { resale: capKept });
  const capMerged = await capRun.run;
  check("a 403 on both does NOT give up when the page's copy is held",
    capMerged !== null && capMerged.facets.length === 2,
    JSON.stringify(capMerged && capMerged.facets.length));
  check("and the kept offers come with it, so price survives",
    capMerged && capMerged._embedded.offer.length === 1,
    JSON.stringify(capMerged && capMerged._embedded.offer.length));
  check("and a rescued scan reports no failure",
    capRun.ctx.facetsFailure === null, String(capRun.ctx.facetsFailure));

  // The live answer is the fresh one; a held copy must never displace it.
  const capLive = runMerge({ primary: okRes(2) }, { primary: capKept });
  const capLiveMerged = await capLive.run;
  check("a source that answers is never replaced by the held copy",
    capLiveMerged && capLiveMerged.facets.length === 2,
    JSON.stringify(capLiveMerged && capLiveMerged.facets.length));

  // A held resale copy is not a reason to ask a host the scan does not need.
  const capIdle = runMerge({ primary: okRes(2), resale: okRes(3) },
                           { resale: capKept });
  const capIdleMerged = await capIdle.run;
  check("a held copy does not drag the mirror host back into the scan",
    capIdle.calls.join(",") === "primary" &&
    capIdleMerged && capIdleMerged.facets.length === 2,
    capIdle.calls.join(",") + " / " +
    JSON.stringify(capIdleMerged && capIdleMerged.facets.length));

  // --- the store itself ---------------------------------------------------
  const capStore = (() => {
    const ctx = {
      console: { log() {} }, URL, Date,
      location: { href: "https://www.ticketmaster.com/x" },
      FACET_SOURCES: SOURCES
    };
    vm.createContext(ctx);
    vm.runInContext("var captured = Object.create(null);", ctx);
    vm.runInContext("var ourFacetUrls = new Set(); this.ours = ourFacetUrls;", ctx);
    for (const fn of ["hostOf", "rememberFacets", "captureFor"]) {
      vm.runInContext("var " + fn + " = " + down(extractFn(adapterSrc, fn)) + ";",
        ctx, { filename: fn });
    }
    vm.runInContext("this.remember = rememberFacets; this.look = captureFor;", ctx);
    return ctx;
  })();

  const RES_URL = "https://offeradapter.ticketmaster.com/api/ismds/event/E9/facets";
  capStore.remember(RES_URL, { eventId: "E9", facets: [{ a: 1 }] });

  check("the store files a body under the host that served it",
    !!capStore.look({ label: "resale" }, "E9"), "not filed under resale");
  check("and nothing is filed under the other host",
    capStore.look({ label: "primary" }, "E9") === null, "leaked to primary");
  check("a capture from a different event is never served",
    capStore.look({ label: "resale" }, "E-OTHER") === null,
    "a stale event's capture was served");

  // A tab that navigates between events must not poison the next scan, and a
  // non-facets body must not overwrite a good capture.
  capStore.remember(RES_URL, { eventId: "E9", nope: true });
  check("a body that is not facets is ignored, not stored",
    capStore.look({ label: "resale" }, "E9").data.facets.length === 1,
    "a junk body overwrote the held copy");

  // The wrapper in injected.js sees our own requests too. A store that keeps
  // them is empty exactly when it is wanted: a success needs no fallback, and
  // a refusal leaves no response to clone.
  capStore.ours.add(RES_URL + "?mine=1");
  capStore.remember(RES_URL + "?mine=1", { eventId: "E9", facets: [{ b: 1 }, { b: 2 }] });
  check("the scan's own response is not kept as the page's",
    capStore.look({ label: "resale" }, "E9").data.facets.length === 1,
    "a self-capture overwrote the page's copy");

  check("the guard records the url before the request goes out",
    /ourFacetUrls\.add\(String\(url\)\);\s*\n\s*try \{/.test(adapterSrc),
    "ourFacetUrls is not populated in facetsRequest");
  check("and the store consults it", 
    /if \(ourFacetUrls\.has\(String\(url\)\)\) return;/.test(adapterSrc),
    "rememberFacets does not check ourFacetUrls");

  check("the adapter exposes the store to the page",
    /^\s*rememberFacets,$/m.test(adapterSrc), "rememberFacets is not exported");
  check("the fetch wrapper hands ismds facets to it",
    /isTicketmaster && String\(url\)\.indexOf\('\/api\/ismds'\)/.test(injectedSrc) &&
    /a\.rememberFacets\(String\(url\), b\)/.test(injectedSrc),
    "injected.js does not feed rememberFacets");

  // The whole point of keeping this in the page is that it is NOT a second
  // route into the service worker.
  check("and Ticketmaster still posts nothing to the worker",
    /isTicketmaster\s*\n?\s*\?\s*\[\]/.test(injectedSrc),
    "Ticketmaster MATCH_PATTERNS is no longer empty");

  out("");
  out("the failure log stays inside what the status proves");

  check("the adapter keeps the status, not just the sentence",
    /let facetsStatus = null;/.test(adapterSrc) &&
    /facetsStatus = chosen\.status;/.test(adapterSrc),
    "facetsStatus missing from the adapter");
  check("and clears it with the reason on every scan",
    /facetsFailure = null;\s*\n\s*facetsStatus = null;/.test(adapterSrc),
    "facetsStatus is not reset");
  check("and exposes it to the caller",
    /lastFacetsStatus: \(\) => facetsStatus,/.test(adapterSrc),
    "lastFacetsStatus is not exported");

  check("the caller reads the status before it writes the reason",
    /lastFacetsStatus[\s\S]{0,160}if \(facetsStatus == null \|\| facetsStatus === 404\)/
      .test(injectedSrc),
    "injected.js does not branch on the status");
  check("the 404 guess is no longer unconditional",
    !/If the request 404'd/.test(injectedSrc),
    "the old unconditional 404 line is still there");
  check("a real status says the id reached the right service",
    /answered HTTP \$\{facetsStatus\}/.test(injectedSrc) &&
    /the id is not wrong and the/.test(injectedSrc),
    "no status-specific branch");
  check("the ranking is printed only where it is promised",
    (injectedSrc.match(/reportCandidates\(\);/g) || []).length === 3 &&
    /the ranking below shows what the page fetched instead[\s\S]{0,40}reportCandidates\(\);/
      .test(injectedSrc),
    "reportCandidates is still promised without being called");

  out("");
  out(fail ? `${fail} FAILURES` : "all checks passed");
  process.exit(fail ? 1 : 0);
})();
