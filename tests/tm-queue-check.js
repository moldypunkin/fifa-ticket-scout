// Coming out of a Ticketmaster queue onto a seat map that would not scan.
//
// Two independent faults, both of which had to be fixed for the seat map to be
// scannable after a wait:
//
//  1. ticketmaster-adapter.js polled for the event id 40 times at 500ms and
//     then called clearInterval — twenty seconds, once, for good. A queue
//     holds far longer than that on a page carrying no event id, and the
//     release into the seat map is a client-side navigation, so no new
//     document and no fresh injection. The adapter had logged "adapter idle"
//     and stopped before the page that HAS the id ever appeared.
//
//  2. The popup, not the adapter, decides whether a page can be scanned, and
//     it can only parse the tab's address bar. The adapter resolves the id
//     five ways — url, query string, canonical link, og:url, JSON-LD, meta —
//     and announced it as FIFA_TICKET_SCOUT_ADAPTER_READY, which NOTHING
//     listened to: ten adapters posted that message and there was no consumer
//     anywhere in the extension. So on a page identifying its event only in
//     the DOM, the adapter knew the id and the popup said "Could not find
//     event ID".
const fs = require("fs");
const vm = require("vm");
const EXT = require("./ext-dir");
const down = (s) => s.replace(/\?\.\[/g, "[").replace(/\?\.\(/g, "(")
  .replace(/(\w|\)|\])\?\./g, "$1.").replace(/ \?\? /g, " || ");

let fail = 0;
const out = console.log;
const check = (l, c, d) => { if (!c) fail++; out(`${c ? "ok  " : "FAIL"} ${l}${d ? " - " + d : ""}`); };

// ─── the adapter, driven through a queue ──────────────────────────────────
// A controllable clock: the adapter reschedules itself (fast window, then
// slow), so the harness always runs whichever interval is currently active.
function runAdapter(startUrl) {
  const logs = [];
  const posted = [];
  const listeners = {};
  let active = null;
  let seq = 0;

  const ctx = {
    console: { log: (...a) => logs.push(a.map(String).join(" ")) },
    setInterval: (fn, ms) => { active = { fn, ms }; return ++seq; },
    clearInterval: () => { active = null; },
    setTimeout: () => 1, clearTimeout: () => {},
    URLSearchParams, URL, JSON, Math, Date, Object, Array, String, Number, RegExp,
    document: {
      // A queue page has none of the identifying markup.
      querySelector: () => null,
      querySelectorAll: () => [],
      cookie: "",
    },
    localStorage: { getItem: () => null },
  };
  ctx.window = ctx; ctx.self = ctx; ctx.globalThis = ctx;
  ctx.location = urlParts(startUrl);
  ctx.postMessage = (m) => posted.push(m);
  ctx.addEventListener = (name, fn) => { (listeners[name] = listeners[name] || []).push(fn); };
  vm.createContext(ctx);
  vm.runInContext(down(fs.readFileSync(EXT + "ticketmaster-adapter.js", "utf8")),
    ctx, { filename: "ticketmaster-adapter.js" });

  return {
    logs, posted, listeners,
    get interval() { return active ? active.ms : null; },
    get alive() { return !!active; },
    tick(n) { for (let i = 0; i < (n || 1); i++) { if (!active) return; active.fn(); } },
    goto(url) { ctx.location = urlParts(url); ctx.window.location = ctx.location; },
    popstate() { (listeners.popstate || []).forEach((f) => f()); },
  };
}

function urlParts(href) {
  const u = new URL(href);
  return { href, hostname: u.hostname, pathname: u.pathname, search: u.search };
}

// Queue-it hands off with the event id nowhere in the address.
const QUEUE = "https://queue.ticketmaster.com/?c=ticketmaster&e=3471188&t=xyz";
const SEATMAP = "https://www.ticketmaster.com/event/0C006547F4CBE6F7";

out("--- the old poll gave up in 20 seconds; this one does not ---");
const a = runAdapter(QUEUE);
check("it starts on the fast cadence", a.interval === 500, String(a.interval));
// 40 ticks is exactly the budget the one-shot poll had before clearInterval.
a.tick(40);
check("after the 20s budget it is STILL running", a.alive === true);
check("and has slowed to 3s rather than stopped", a.interval === 3000, String(a.interval));
check("it announced nothing on the queue page", a.posted.length === 0,
  JSON.stringify(a.posted));
const idle = a.logs.find((l) => /No event ID after 20s/.test(l)) || "";
check("the log says it is still watching, not idle",
  /still watching every 3s/.test(idle), idle);
check("and no longer claims to be idle",
  !a.logs.some((l) => /adapter idle/.test(l)), a.logs.join(" | "));

// The watcher runs for the life of the tab and its output is relayed into
// Download Logs, so anything printing per-tick would evict the lines that
// explain a failure. 40 ticks must not mean 40 copies of one message.
const repeats = {};
for (const l of a.logs) repeats[l] = (repeats[l] || 0) + 1;
const flooded = Object.entries(repeats).filter(([, n]) => n > 1);
check("no line is printed twice across the whole fast window",
  flooded.length === 0, flooded.map(([l, n]) => `${n}x ${l}`).join(" | "));

out("");
out("--- then the queue releases, client-side, with no reload ---");
// Ten minutes of queue at the slow cadence. The old adapter was long dead.
a.tick(200);
check("still watching after another 10 minutes", a.alive === true);
a.goto(SEATMAP);
a.tick(1);
check("it notices the url changed",
  a.logs.some((l) => /url changed, looking again/.test(l)),
  a.logs.filter((l) => /url changed/.test(l)).join(" | "));
check("and goes back to the fast cadence for the new page",
  a.interval === 500, String(a.interval));
a.tick(1);
check("the event id is announced", a.posted.length === 1, JSON.stringify(a.posted));
check("with the id off the seat map url",
  a.posted[0] && a.posted[0].eventId === "0C006547F4CBE6F7",
  a.posted[0] && a.posted[0].eventId);
check("and the url it was resolved on, for the popup to match against",
  a.posted[0] && a.posted[0].url === SEATMAP, a.posted[0] && a.posted[0].url);

out("");
out("--- it keeps watching past the first find ---");
// One tab can run event -> queue -> seat map -> another event without ever
// reloading, so announcing once must not end the search.
check("the watcher is still alive after announcing", a.alive === true);
a.goto("https://www.ticketmaster.com/event/Z7r9jZ1A7Oaq7");
a.tick(2);
check("a second event announces too", a.posted.length === 2, String(a.posted.length));
check("with the new id", a.posted[1] && a.posted[1].eventId === "Z7r9jZ1A7Oaq7",
  a.posted[1] && a.posted[1].eventId);
check("and the same id is not announced twice", (() => {
  const before = a.posted.length;
  a.tick(5);
  return a.posted.length === before;
})(), String(a.posted.length));

out("");
out("--- Back out of the seat map is noticed without waiting 3s ---");
const b = runAdapter(SEATMAP);
b.tick(1);
check("announced on arrival", b.posted.length === 1, String(b.posted.length));
b.goto("https://www.ticketmaster.com/event/ABCD1234EFGH");
b.popstate();
check("popstate alone announces the new event", b.posted.length === 2,
  String(b.posted.length));

out("");
out("--- the id reaches the popup: content.js relays it ---");
// The message ten adapters posted and nothing consumed.
const content = fs.readFileSync(EXT + "content.js", "utf8");
check("content.js listens for ADAPTER_READY",
  /FIFA_TICKET_SCOUT_ADAPTER_READY/.test(content));
check("and forwards it to the service worker",
  /safeSendMessage\(\{\s*\n?\s*type: "ADAPTER_READY"/.test(content),
  content.includes('type: "ADAPTER_READY"') ? "sent, shape differs" : "not sent");
check("carrying the eventId", /type: "ADAPTER_READY",[\s\S]{0,200}eventId:/.test(content));
check("and the url it was resolved on",
  /type: "ADAPTER_READY",[\s\S]{0,240}url:/.test(content));

out("");
out("--- the service worker remembers it per tab and serves it back ---");
const bg = fs.readFileSync(EXT + "background.js", "utf8");
check("ADAPTER_READY is handled", /message\.type === "ADAPTER_READY"/.test(bg));
check("GET_PAGE_EVENT_ID answers the popup",
  /message\.type === "GET_PAGE_EVENT_ID"/.test(bg));
check("the answer is async, so the channel is held open",
  /GET_PAGE_EVENT_ID"\)\s*\{[\s\S]{0,400}?return true;/.test(bg));
// A queue outlasts several service-worker lifetimes, so a plain object would
// not survive it.
check("kept in storage.session, not module memory",
  /PAGE_EVENT_KEY = "pageEventIds"/.test(bg) &&
  /chrome\.storage\.session\.set\(\{ \[PAGE_EVENT_KEY\]/.test(bg));
check("and dropped when the tab closes",
  /onRemoved[\s\S]{0,200}forgetPageEventId/.test(bg));

out("");
out("--- the popup prefers the url and falls back to the page ---");
const popup = fs.readFileSync(EXT + "popup.js", "utf8");
check("loadData falls back",
  /const tmEventId = ticketmasterEventIdFromUrl\(url\) \|\| pageEventId;/.test(popup));
check("the Scan button falls back too",
  /const eventId = ticketmasterEventIdFromUrl\(url\) \|\| pageEventId;/.test(popup));
check("both resolve it before reading the tab",
  (popup.match(/getCurrentTabUrl\(\)\.then\(\(url\) => pageEventIdFor\(url\)/g) || []).length === 2,
  String((popup.match(/getCurrentTabUrl\(\)\.then\(\(url\) => pageEventIdFor\(url\)/g) || []).length));

// The fallback must not resurrect an id from an earlier page in the same tab.
const fn = require("./extract-fn")(popup, "pageEventIdFor");
check("it is gated on the site matching", /got\.site !== \(wantSite \|\| "ticketmaster"\)/.test(fn));
check("and on the host it was resolved on",
  /hostname !== new URL\(url\)\.hostname/.test(fn));
check("and asks only on ticketmaster pages", /ticketmaster\\?\.com/.test(fn));

out("");
out(fail ? `${fail} FAILURES` : "all passed");
process.exitCode = fail ? 1 : 0;
