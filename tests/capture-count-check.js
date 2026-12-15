// The capture summary counts RESPONSES, and says so. Proven by running it.
//
// It did not, for XHR. countResponse() was called inside the send() override,
// so a request that had merely been ISSUED counted as matched, while the
// parse — and the parsed/sent counters — happen on the load event. A request
// still in flight when the 12-second summary fired therefore produced:
//
//   [STAR] capture: 22 responses seen, 1 matched ["/api/syos/"],
//          0 parsed as JSON, 0 not JSON, 0 sent to the service worker
//   [STAR] matched but nothing was sent — the response was not JSON, so the
//          endpoint pattern is catching the wrong request.
//
// on a Starlight page whose pattern was exactly right and whose seats arrived
// seconds later. That is the worst class of bug this file guards: the
// diagnostics are the only thing distinguishing "captured nothing" from
// "captured fine", and here they confidently blamed the one thing that was
// working. The fetch hook never had it — it counts after the response
// resolves — which is why it went unnoticed for so long.
//
// So this suite drives the real hooks: issue requests, leave one unanswered,
// fire the summary, and read what it says.
const fs = require("fs");
const vm = require("vm");
const EXT = require("./ext-dir");

// node 12 predates ?. and ??; Chrome supports both.
const down = (s) => s
  .replace(/\?\.\[/g, "[")
  .replace(/\?\.\(/g, "(")
  .replace(/(\w|\)|\])\?\./g, "$1.")
  .replace(/ \?\? /g, " || ");
const source = down(fs.readFileSync(EXT + "injected.js", "utf8"));

let fail = 0;
const out = console.log;
const check = (l, c, d) => { if (!c) fail++; out(`${c ? "ok  " : "FAIL"} ${l}${d ? " - " + d : ""}`); };

// A browser stub with two things the other suites do without: a timer queue,
// so the summary can be made to fire at a chosen moment, and an XHR whose
// events can be dispatched by hand, so a request can be left in flight.
function boot(href) {
  const u = new URL(href);
  const logs = [];
  const posted = [];
  const timers = [];

  function FakeXhr() {
    this._handlers = {};
    this.responseText = "";
  }
  FakeXhr.prototype = {
    open() {}, send() {}, setRequestHeader() {},
    addEventListener(type, fn) {
      (this._handlers[type] = this._handlers[type] || []).push(fn);
    },
    getResponseHeader(name) {
      return (this._headers || {})[String(name).toLowerCase()] || null;
    },
    // What the browser does when the response lands.
    _fire(type) {
      for (const fn of this._handlers[type] || []) fn.call(this, { type });
    },
  };

  const win = {
    location: { href, hostname: u.hostname, pathname: u.pathname, search: u.search },
    addEventListener: () => {},
    postMessage: (m) => posted.push(m),
    fetch: () => Promise.resolve({ ok: true, clone: () => ({ text: () => Promise.resolve("{}"), json: () => Promise.resolve({}) }), json: () => Promise.resolve({}) }),
    XMLHttpRequest: FakeXhr,
    // The adapter is a separate content script; the hooks must not need it.
    __starlightAdapter: {
      isStarlightSite: () => true,
      getEventId: () => null,
      getEventInfo: () => ({ name: "Russell Dickerson", date: null, venue: null }),
    },
  };
  const doc = {
    cookie: "", title: "",
    querySelector: () => null, querySelectorAll: () => [],
    documentElement: {}, addEventListener: () => {},
  };
  const ctx = {
    window: win, document: doc, navigator: { userAgent: "test" },
    console: { log: (...a) => logs.push(a.join(" ")), warn: () => {}, error: () => {} },
    setTimeout: (fn, ms) => { timers.push(fn); return timers.length; },
    clearTimeout: () => {}, setInterval: () => 1, clearInterval: () => {},
    URL, URLSearchParams, JSON, Math, Date, Promise, RegExp, Object, Array, String,
    Number, Boolean, Error, TypeError, isFinite, parseInt, parseFloat, Set, Map,
    encodeURIComponent, decodeURIComponent,
  };
  ctx.XMLHttpRequest = win.XMLHttpRequest;
  ctx.fetch = win.fetch;
  ctx.localStorage = { getItem: () => null, setItem: () => {} };
  ctx.self = ctx;
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(source, ctx, { filename: "injected.js" });

  return {
    logs, posted, win, doc,
    // Issue a request through the hooked prototype and hand it back unanswered.
    request(url) {
      const x = new ctx.XMLHttpRequest();
      x.open("GET", url);
      x.send();
      return x;
    },
    // Run every timer queued so far, including any the callbacks queue.
    flush() {
      for (let i = 0; i < 50 && timers.length; i++) {
        const fn = timers.shift();
        try { fn(); } catch (e) { logs.push("TIMER THREW: " + e.message); }
      }
    },
    summaries() { return logs.filter((l) => / capture(?: \(final\))?: /.test(l)); },
  };
}

const PAGE = "https://tickets.kcstarlight.com/russell-dickerson?z=0";
const SEATS = "https://tickets.kcstarlight.com/api/syos/GetSeatList?screenId=6";

out("--- a request in flight is not a response ---");
{
  const p = boot(PAGE);
  // One ordinary response, so the summary is scheduled at all, and the
  // inventory request issued but never answered.
  const ad = p.request("https://c.amazon-adsystem.com/aat/amzn.js");
  ad.responseText = "not json";
  ad._fire("load");
  const seats = p.request(SEATS);   // left in flight, deliberately
  p.flush();

  const s = p.summaries()[0] || "";
  check("the summary fired", !!s, s || "(none)");
  check("the answered response is counted", / 1 responses seen,/.test(s), s);
  check("the unanswered request is NOT counted as matched",
    / 0 matched /.test(s), s);
  // The line that cost a round of debugging on a page that was working.
  check("and no wrong-pattern accusation is made",
    !p.logs.some((l) => /catching the wrong request/.test(l)),
    p.logs.filter((l) => /catching the wrong/.test(l))[0]);

  out("");
  out("--- and is counted the moment it answers ---");
  seats.responseText = JSON.stringify({ seats: [{ seat_no: 1 }], sections: [] });
  seats._fire("load");
  check("the payload is reported", p.logs.some(
    (l) => /\[STAR\] captured .*GetSeatList -> \{seats,sections\}/.test(l)),
    p.logs.filter((l) => /captured/.test(l))[0]);
  check("and sent to the service worker",
    p.posted.some((m) => m && m.type === "FIFA_TICKET_SCOUT" &&
      /GetSeatList/.test(String(m.url))), String(p.posted.length) + " posted");

  p.flush();
  const s2 = p.summaries()[1] || "";
  check("the second summary counts it as matched", / 1 matched /.test(s2), s2);
  check("and as parsed and sent",
    / 1 parsed as JSON, 0 not JSON, 1 sent /.test(s2), s2);
  check("two responses seen in total", / 2 responses seen,/.test(s2), s2);
}

out("");
out("--- a matched response that really is not JSON still says so ---");
// The accusation is not removed, only made honest: it has to survive, because
// a pattern catching an HTML error page is a real fault and looks identical
// from the outside.
{
  const p = boot(PAGE);
  const seats = p.request(SEATS);
  seats.responseText = "<!DOCTYPE html><html>queue page</html>";
  seats._fire("load");
  p.flush();
  const s = p.summaries()[0] || "";
  check("it counts as matched and not JSON",
    / 1 matched .*1 parsed as JSON/.test(s) === false && / 1 not JSON,/.test(s), s);
  check("the accusation is still made", p.logs.some(
    (l) => /catching the wrong request/.test(l)), s);
}

out("");
out("--- a request that fails is seen, not matched ---");
// error/abort/timeout: a response never arrived, so "matched" would again be
// claiming more than happened.
for (const ev of ["error", "abort", "timeout"]) {
  const p = boot(PAGE);
  const seats = p.request(SEATS);
  seats._fire(ev);
  p.flush();
  const s = p.summaries()[0] || "";
  check(`${ev}: seen once`, / 1 responses seen,/.test(s), s);
  check(`${ev}: not matched`, / 0 matched /.test(s), s);
}

out("");
out("--- counted once, whatever the browser fires ---");
// loadend follows load on a real XHR; double counting would overstate every
// number in the summary.
{
  const p = boot(PAGE);
  const seats = p.request(SEATS);
  seats.responseText = JSON.stringify({ seats: [] });
  seats._fire("load");
  seats._fire("load");
  seats._fire("error");
  p.flush();
  const s = p.summaries()[0] || "";
  check("one response, one count, one send",
    / 1 responses seen, 1 matched \["\/api\/syos\/"\], 1 parsed as JSON, 0 not JSON, 1 sent /.test(s), s);
  check("and the payload reached the worker once",
    p.posted.filter((m) => m && /GetSeatList/.test(String(m.url))).length === 1,
    String(p.posted.filter((m) => m && /GetSeatList/.test(String(m.url))).length));
}

out("");
out("--- the candidate ranking covers XHR, not only fetch ---");
// "then what DID the page fetch?" is the whole point of the ranking, and it was
// fed from the fetch hook alone. Tessitura TNEW is a jQuery application and
// asks over XHR, so the only response on a Starlight page that could reach the
// list was the advertising script, which loads with fetch:
//
//   [STAR] 23 responses seen, 0 matched ["/api/syos/"]
//   [STAR] largest responses the page fetched (candidate endpoints):
//   [STAR]   1. 46KB  application/javascript  .../amzn.js
//
// That reads as "the page fetched nothing but an ad" on a page that fetched 23
// things, and it is the one diagnostic meant to name the missing endpoint.
{
  const p = boot(PAGE);
  const big = JSON.stringify({ performances: new Array(200).fill({ id: 1, name: "x" }) });
  check("the fixture clears the 2000-char floor", big.length > 2000, big.length + " chars");
  const perf = p.request("https://tickets.kcstarlight.com/api/tnew/GetPerformances");
  perf._headers = { "content-type": "application/json; charset=utf-8" };
  perf.responseText = big;
  perf._fire("load");
  p.flush();

  const ranked = p.logs.filter((l) => /^\[STAR\] {3}\d+\. /.test(l));
  check("the xhr response is ranked",
    ranked.some((l) => /GetPerformances/.test(l)),
    ranked.join(" | ") || "(nothing was ranked)");
  check("with its size and content type",
    ranked.some((l) => /\d+KB {2}application\/json {2}.*GetPerformances/.test(l)),
    ranked.join(" | "));
  check("and the query string is stripped from the path",
    ranked.length > 0 && !ranked.some((l) => /\?/.test(l)), ranked.join(" | "));
}

out("");
out("--- a response under the floor is recorded, just not auto-reported ---");
// The floor keeps the AUTOMATIC summary short. Applying it when recording
// instead threw the evidence away: /earthwindfire recorded 1 of 27 responses
// and read as a page that fetched nothing but an advertisement. Seven price
// levels of JSON is a few hundred bytes.
{
  const p = boot(PAGE);
  const small = p.request("https://tickets.kcstarlight.com/api/tnew/PriceLevels");
  small._headers = { "content-type": "application/json" };
  small.responseText = JSON.stringify({ levels: [{ n: "Orchestra", p: 8900 }] });
  check("the fixture is under the floor", small.responseText.length < 2000,
    small.responseText.length + " chars");
  small._fire("load");
  p.flush();

  check("the summary still says nothing cleared the floor", p.logs.some(
    (l) => /no responses over 2000 chars were seen/.test(l)), p.logs.join(" | "));
  check("but it admits the small one was recorded", p.logs.some(
    (l) => /1 smaller response\(s\) WERE recorded/.test(l)), p.logs.join(" | "));

  const before = p.logs.length;
  p.win.__fifaCaptureDump();
  const after = p.logs.slice(before);
  check("and the dump lists it", after.some((l) => /PriceLevels/.test(l)),
    after.join(" | "));
  check("sized in bytes, not a misleading 0KB", after.some(
    (l) => /\d+B {2}application\/json {2}.*PriceLevels/.test(l)), after.join(" | "));
}

out("");
out("--- the ranking can be asked for after the summary has stopped ---");
// Two summaries, both inside ~25s of load, then silence — while the advice the
// adapter prints is to go and click a price point. Whatever that fetches was
// recorded and had nothing left to report it.
{
  const p = boot(PAGE);
  // Burn both summaries on the landing page, exactly as the live log did.
  const ad = p.request("https://c.amazon-adsystem.com/aat/amzn.js");
  ad.responseText = "x".repeat(3000);
  ad._headers = { "content-type": "application/javascript" };
  ad._fire("load");
  p.flush();
  const second = p.request("https://tickets.kcstarlight.com/assets/app.js");
  second.responseText = "y".repeat(3000);
  second._fire("load");
  p.flush();
  check("the summary has stopped", p.summaries().length === 2,
    p.summaries().length + " summaries");

  // Now the interaction the adapter asked for.
  const before = p.logs.length;
  const perf = p.request("https://tickets.kcstarlight.com/api/tnew/GetPriceLevels");
  perf._headers = { "content-type": "application/json" };
  perf.responseText = JSON.stringify({
    zones: new Array(200).fill({ id: 1, name: "Price Level A", available: 12 }),
  });
  check("the fixture clears the floor too", perf.responseText.length > 2000,
    perf.responseText.length + " chars");
  perf._fire("load");
  p.flush();
  check("and prints nothing by itself",
    p.logs.length === before, (p.logs.length - before) + " new line(s)");

  const ret = p.win.__fifaCaptureDump();
  const after = p.logs.slice(before);
  check("the dump is exposed on the page", typeof ret === "string", typeof ret);
  check("it reports the counters", after.some(
    (l) => /\[STAR\] on demand: \d+ responses seen, 0 matched/.test(l)),
    after.join(" | "));
  check("and ranks what was fetched after the summary stopped", after.some(
    (l) => /GetPriceLevels/.test(l)), after.join(" | "));
}

out("");
out("--- reading the page when there is no response to read ---");
// /earthwindfire made 25 requests and exactly one reached the venue: a
// randomised Imperva bot-protection path. Nothing for a pattern to match, so
// the prices are in the document. __fifaPageScan() reports the DOM instead.
{
  const p = boot(PAGE);
  const node = (tag, cls, txt, kids) => ({
    tagName: tag.toUpperCase(), className: cls || "", id: "",
    children: kids || [], textContent: txt,
  });
  const row = node("div", "pricing-row", "Orchestra $89.00 12 seats remaining", [1]);
  const all = [
    row,                                               // a container: must be skipped
    node("span", "price-amount", "$89.00"),
    node("span", "zone-name", "Orchestra"),
    node("span", "avail-note", "12 seats remaining"),
    node("span", "price-amount", "$56.25"),
    node("div", "soldout-flag", "Sold Out"),
  ];
  p.doc.title = "Earth Wind & Fire | Starlight Theatre";
  p.doc.querySelectorAll = (sel) => {
    if (sel === "body *") return all;
    if (sel === "h1, h2, h3") return [node("h1", "event-title", "Earth Wind & Fire")];
    if (sel === "select option") return [node("option", "", "1"), node("option", "", "2")];
    if (sel === "select") return [node("select", "", "")];
    if (sel === "table tr") return [row, row, row];
    if (sel === "table") return [node("table", "", "")];
    if (sel === "form") return [node("form", "", "")];
    if (sel === "iframe") return [];
    return [];
  };

  const ret = p.win.__fifaPageScan();
  const log = p.logs.join(" | ");
  check("the scan is exposed", typeof ret === "string", String(ret));
  check("it names the prices it found",
    /price 1\. span\.price-amount "\$89\.00"/.test(log), log.slice(-500));
  check("both prices, not just the first",
    /span\.price-amount "\$56\.25"/.test(log), log.slice(-500));
  check("it finds the availability wording",
    /avail \d\. span\.avail-note "12 seats remaining"/.test(log), log.slice(-500));
  check("and the sold-out flag", /soldout-flag "Sold Out"/.test(log), log.slice(-500));
  check("the container row is skipped, not reported as a price",
    !/div\.pricing-row/.test(log), log.slice(-500));
  check("it reports the page structure",
    /structure: 1 table\(s\) \/ 3 row\(s\), 1 select\(s\) \/ 2 option\(s\)/.test(log),
    log.slice(-500));
  check("and the title and headings",
    /title="Earth Wind & Fire \| Starlight Theatre"/.test(log) &&
    /headings: h1 "Earth Wind & Fire"/.test(log), log.slice(-500));
  check("the return value counts what it found",
    /2 price-like, 2 availability-like/.test(ret), ret);
}

out("");
out("--- and it says so plainly when the page shows nothing ---");
// The failure that matters: reporting "no prices" when the real cause is that
// the prices are somewhere this cannot reach.
{
  const p = boot(PAGE);
  const ret = p.win.__fifaPageScan();
  const log = p.logs.join(" | ");
  check("it does not claim to have found prices",
    /nothing on screen reads as a price/.test(log), log.slice(-400));
  check("and names where they could be hiding",
    /iframe, a canvas, or a shadow root/.test(log), log.slice(-400));
  check("the return value is honest", /0 price-like/.test(ret), ret);
}

out("");
out("--- reading Tessitura's own markup ---");
// tn-ticket-selector__* and tn-sold-out-* are TNEW platform classes, shared by
// every Tessitura venue. The generic price scan found the fee breakdowns on
// /earthwindfire but not the section names beside them, nor which zones sat
// under the "Sold Out!" heading.
{
  const p = boot(PAGE);
  const node = (tag, cls, txt, kids, id) => ({
    tagName: tag.toUpperCase(), className: cls || "", id: id || "",
    children: kids || [], textContent: txt,
  });
  const name = node("span", "tn-ticket-selector__pricetype-name", "VIP 1");
  const fee = node("div", "tn-ticket-selector__pricetype-fee-breakdown",
    "$469.50 ticket + $58.00 fees", [], "tn-fee-disclaimer-5719-45");
  const section = node("div", "tn-ticket-selector__pricetype", "", [name, fee]);
  const soldOut = node("h4", "tn-ticket-selector__sold-out-section-heading",
    "Sold Out!", [], "tn-sold-out-zones-heading");
  const qtyOpts = [node("option", "", "0"), node("option", "", "1"),
    node("option", "", "8")];
  const qty = node("select", "tn-ticket-selector__quantity", "", qtyOpts);
  qty.querySelectorAll = (sel) => (sel === "option" ? qtyOpts : []);

  p.doc.querySelectorAll = (sel) => {
    if (sel.indexOf('[id^="tn-"]') === 0) return [section, name, fee, soldOut];
    if (sel === "select") return [qty];
    return [];
  };

  const ret = p.win.__fifaTnewScan();
  const log = p.logs.join(" | ");
  check("the scan is exposed", typeof ret === "string", String(ret));
  check("it names the section element",
    /span\.tn-ticket-selector__pricetype-name "VIP 1"/.test(log), log.slice(-600));
  check("it keeps the full class list, not a truncated one",
    /div#tn-fee-disclaimer-5719-45\.tn-ticket-selector__pricetype-fee-breakdown/.test(log),
    log.slice(-600));
  check("it reports the fee split verbatim",
    /"\$469\.50 ticket \+ \$58\.00 fees"/.test(log), log.slice(-600));
  check("it finds the sold-out heading",
    /h4#tn-sold-out-zones-heading.*"Sold Out!"/.test(log), log.slice(-600));
  check("the container is named but not quoted",
    /div\.tn-ticket-selector__pricetype$|div\.tn-ticket-selector__pricetype \|/
      .test(log.replace(/ \| /g, " | ")) || !/tn-ticket-selector__pricetype "/.test(log),
    log.slice(-600));
  check("and the quantity options are listed",
    /select\.tn-ticket-selector__quantity — 3 option\(s\): 0 \/ 1 \/ 8/.test(log),
    log.slice(-600));
  check("the return value counts both", /4 tn- element\(s\), 1 select\(s\)/.test(ret), ret);
}

out("");
out("--- and it does not pretend a non-Tessitura page is one ---");
{
  const p = boot(PAGE);
  const ret = p.win.__fifaTnewScan();
  check("it says so", p.logs.some(
    (l) => /nothing carrying a "tn-" id or class/.test(l)), p.logs.slice(-3).join(" | "));
  check("the return value agrees", /^0 tn- element\(s\)/.test(ret), ret);
}

out("");
out("--- the fetch hook still counts after the response resolves ---");
// It was never wrong; this pins it so the two hooks cannot drift apart again.
{
  const hook = source.slice(source.indexOf("countResponse(willCapture);") - 2000,
    source.indexOf("countResponse(willCapture);"));
  check("fetch counts inside the response handler, not before the await",
    /const response = await/.test(hook) || /response\.clone\(\)/.test(hook));
  const sendHook = source.match(/const xhrWillCapture = [\s\S]{0,3000}/)[0];
  check("the xhr hook no longer counts in send()",
    !/^\s*if \(this\._ftsUrl\) countResponse\(xhrWillCapture\);/m.test(sendHook));
  check("it counts on the response events instead",
    /addEventListener\("load", \(\) => \{\s*if \(!xhrSettle\(\)\) return;\s*countResponse\(xhrWillCapture\);/
      .test(sendHook));
  check("and both hooks rank through one gate",
    /function candidatePath\(url\)/.test(source) &&
    /recordCandidateXhr\(this, this\._ftsUrl\)/.test(sendHook));
}

out(fail ? "\n" + fail + " FAILURES" : "\nall passed");
process.exit(fail ? 1 : 0);
