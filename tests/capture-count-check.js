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
    logs, posted,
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
    /addEventListener\("load", \(\) => \{\s*if \(xhrSettle\(\)\) countResponse\(xhrWillCapture\);/
      .test(sendHook));
}

out(fail ? "\n" + fail + " FAILURES" : "\nall passed");
process.exit(fail ? 1 : 0);
