// Starlight Theatre — the second Tessitura venue, sharing Ruth Eckerd's parser.
//
// Identified without a capture: the ticket url answers 302 to a Queue-it
// waiting room whose own parameters name the backend —
//   ?c=kcstarlight&e=safetynetlive&man=Send%20to%20TNEW%20Live%20Safety%20Net%20Queue
// TNEW is Tessitura Network Express Web, whose seat picker is SYOS.
//
// So what is pinned here is NOT a new parser. It is the venue layer, and the
// two things that go wrong when one parser serves two venues: a hardcoded
// site or venue leaking from the first one, and the popup and the adapter
// disagreeing about which number in the url identifies the event.
const fs = require("fs");
const vm = require("vm");
const EXT = require("./ext-dir");
const extractFn = require("./extract-fn");

const down = (s) => s.replace(/\?\.\[/g, "[").replace(/\?\.\(/g, "(")
  .replace(/(\w|\)|\])\?\./g, "$1.").replace(/ \?\? /g, " || ");

let fail = 0;
const out = console.log;
const check = (l, c, d) => { if (!c) fail++; out(`${c ? "ok  " : "FAIL"} ${l}${d ? " - " + d : ""}`); };

const bg = fs.readFileSync(EXT + "background.js", "utf8");
const popup = fs.readFileSync(EXT + "popup.js", "utf8");
const inj = fs.readFileSync(EXT + "injected.js", "utf8");
const csv = fs.readFileSync(EXT + "csv-export.js", "utf8");

const QUEUE = "?queueittoken=e_safetynetlive~q_a2cabd18-cf0a-4c9c-b169-4491e139b9b0" +
  "~ts_1795206999~ce_true~rt_safetynet~h_4cb18c04d0d734887b763068aed8a8d4b";
const LIVE = "https://tickets.kcstarlight.com/gruffalo/5426" + QUEUE;

// ─── the adapter's id ───────────────────────────────────────────────────────

function loadAdapter(href) {
  const u = new URL(href);
  const logs = [];
  const win = {
    location: { href: href, hostname: u.hostname, pathname: u.pathname,
                search: u.search, origin: u.origin },
    postMessage: () => {},
  };
  const ctx = {
    window: win, document: {},
    console: { log: (...a) => logs.push(a.join(" ")) },
    setInterval: () => 1, clearInterval: () => {},
    URL, URLSearchParams, JSON, Object, Array, Number, Math, String, Boolean,
    Set, isFinite, RegExp, Error, parseInt, parseFloat,
  };
  ctx.self = ctx; ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(down(fs.readFileSync(EXT + "starlight-adapter.js", "utf8")), ctx,
    { filename: "starlight-adapter.js" });
  return win.__starlightAdapter;
}

out("--- the event id ---");
check("the live url resolves", loadAdapter(LIVE).getEventId() === "5426",
  loadAdapter(LIVE).getEventId());
// The whole point of taking it from the path: queueittoken is a session token
// full of digits, it changes on every visit, and one of its fields is a ten
// digit timestamp. In the key it would scatter one event across many.
check("the queue token never reaches the id",
  loadAdapter(LIVE).getEventId().indexOf("1795206999") === -1);
check("and without the token it is the same",
  loadAdapter("https://tickets.kcstarlight.com/gruffalo/5426").getEventId() === "5426");
check("a trailing slash is tolerated",
  loadAdapter("https://tickets.kcstarlight.com/gruffalo/5426/").getEventId() === "5426");
check("a deeper path still takes the last number",
  loadAdapter("https://tickets.kcstarlight.com/x/gruffalo/5426").getEventId() === "5426");
check("the venue home is not an event",
  loadAdapter("https://tickets.kcstarlight.com/") .getEventId() === null);
check("another site is not Starlight",
  loadAdapter("https://tickets.kcstarlight.com/gruffalo/5426").isStarlightSite() === true);

out("");
out("--- the popup derives the same id ---");
// Drift here is the Ruth Eckerd failure: seats stored under one key, looked up
// under another, nothing shown and nothing logged as wrong.
const block = popup.match(/const isStarlightSite[\s\S]*?const isStarlightEvent = [^\n]+/);
check("the popup block is there", !!block);
const popupId = (url) => eval(block[0] + ";\nstarEventId");
check("same id from the live url", popupId(LIVE) === "5426", popupId(LIVE));
check("same id with no query", popupId("https://tickets.kcstarlight.com/gruffalo/5426") === "5426");
check("and the queue token is kept out of it too",
  String(popupId(LIVE)).indexOf("1795206999") === -1);
check("the venue home yields nothing", popupId("https://tickets.kcstarlight.com/") === null);
check("another site is untouched",
  popupId("https://secure.rutheckerdhall.com/33733/33816") === null);

out("");
out("--- one parser, two venues ---");
// The parser was written for Ruth Eckerd and had its name baked into it twice.
// Either would have filed Starlight's seats as Ruth Eckerd's: the wrong brand
// and fee table from the site, and the wrong seating map from the venue, which
// tiers every seat wrongly without erroring.
const save = extractFn(bg, "saveSyosSeats");
check("the stored site comes from the payload", /\n      site,\n/.test(save),
  /site: "/.test(save) ? "still hardcoded" : "");
check("no venue name is hardcoded in it", !/"Ruth Eckerd Hall"/.test(save));
check("the fallback venue is looked up per site",
  /SYOS_VENUE_NAMES\[site\]/.test(save));
check("and Starlight has one", /starlight: "Starlight Theatre"/.test(bg));
check("both venues are in the dispatch set",
  /SYOS_SITES = \{[^}]*rutheckerd: 1[^}]*starlight: 1/.test(bg));
check("the dispatch still requires the syos path",
  /SYOS_SITES\[site\] && url\.includes\("\/api\/syos\/"\)/.test(bg));

out("");
out("--- the key that has to match ---");
// The parser stores under the performanceId the API reports; the popup looks
// up the number in the address bar. Nothing can prove they agree without a
// live capture, so the worker says which one it used, once per event.
check("the worker names the key it stored under",
  /SYOS: storing under \$\{site\}:\$\{eventId\}/.test(bg));
check("once per event, not once per screen", /syosKeyLogged\[/.test(bg));
check("the adapter tells you what to compare it with",
  /SYOS: storing under/.test(fs.readFileSync(EXT + "starlight-adapter.js", "utf8")));

out("");
out("--- the url with no performance number ---");
// /russell-dickerson is sold as best-available-per-price-point and never
// carries a number. A live capture of it returned PerformanceId 5657 with
// nothing like 5657 in the url, so the seats were stored under
// starlight:5657 and the popup — which looks the number up in the address
// bar — found nothing. Captured, stored, invisible: the same shape as the AXS
// shop-page bug, and tested the same way, by running both sides.
const SLUG_URL = "https://tickets.kcstarlight.com/russell-dickerson?z=0";

const slugOf = extractFn(bg, "syosPageSlug");
const bgSlug = new Function(down(slugOf) + ";return syosPageSlug;")();
check("the worker reads the slug off the page url",
  bgSlug(SLUG_URL) === "russell-dickerson", bgSlug(SLUG_URL));
check("the queue token cannot reach it",
  bgSlug("https://tickets.kcstarlight.com/russell-dickerson" + QUEUE) === "russell-dickerson");
// Ruth Eckerd's url is all numbers. A digit string masquerading as a slug
// would match every performance of it at once.
check("an all-numeric url has no slug",
  bgSlug("https://secure.rutheckerdhall.com/33733/33816") === "");
check("the venue home has no slug",
  bgSlug("https://tickets.kcstarlight.com/") === "");
check("a junk url does not throw", bgSlug(undefined) === "" && bgSlug("") === "");
// /gruffalo/5426 has both; the number still wins, so nothing about the
// confirmed url shape changes.
check("slug and number can coexist", bgSlug(LIVE) === "gruffalo");

// The popup's two blocks, run as the popup runs them.
const starBlock = popup.match(
  /const slugify = [\s\S]*?const isStarlightEvent = [^\n]+/)[0];
check("the harness took slugify too", /const slugify = /.test(starBlock));
const starBranch = popup.match(
  /\} else if \(starEventId \|\| starSlug\) \{\n([\s\S]*?)\n      \} else if \(olEventId\) \{/);
check("the popup has the slug branch", !!starBranch);
const pick = new Function("url", "games",
  down(starBlock) + ";let activeKey = null;" +
  "if (starEventId || starSlug) {" + down(starBranch[1]) + "};return activeKey;");

const STORED = {
  "starlight:5657": { pageSlug: "russell-dickerson", pageSlugAt: 2000, seats: {} },
  "ticketmaster:04006514F18E98B6": { seats: {} },
};
check("the slug url finds the seats SYOS stored",
  pick(SLUG_URL, STORED) === "starlight:5657", String(pick(SLUG_URL, STORED)));
check("and with the queue token on it",
  pick("https://tickets.kcstarlight.com/russell-dickerson" + QUEUE, STORED)
    === "starlight:5657");
check("no game for this slug matches nothing, not something else",
  pick("https://tickets.kcstarlight.com/some-other-act", STORED) === null,
  String(pick("https://tickets.kcstarlight.com/some-other-act", STORED)));
// One production, two dates: the newest capture is the tab you are standing on.
const TWO = {
  "starlight:5657": { pageSlug: "russell-dickerson", pageSlugAt: 1000, seats: {} },
  "starlight:5658": { pageSlug: "russell-dickerson", pageSlugAt: 9000, seats: {} },
};
check("two performances of one slug take the newest",
  pick(SLUG_URL, TWO) === "starlight:5658", String(pick(SLUG_URL, TWO)));
// The number still wins where there is one, slug or no slug.
check("an exact key beats the slug",
  pick(LIVE, { "starlight:5426": { seats: {} },
               "starlight:1": { pageSlug: "gruffalo", pageSlugAt: 9000, seats: {} } })
    === "starlight:5426");

out("");
out("--- the event name is a second way in ---");
// Needed because pageSlug only stamps NEW captures. The 715 seats that found
// this bug were stored before the field existed, so without this they stay
// orphaned until the seat map is opened a second time. The name is already in
// storage and slugifies to the same string the url carries.
const OLD_CAPTURE = {
  // Exactly what the old build wrote: a performance id, a name, no slug.
  "starlight:5657": { match: { name: "Russell Dickerson" }, seats: {} },
};
check("a capture with no slug is still found by its name",
  pick(SLUG_URL, OLD_CAPTURE) === "starlight:5657",
  String(pick(SLUG_URL, OLD_CAPTURE)));
check("and with the queue token on the url",
  pick("https://tickets.kcstarlight.com/russell-dickerson" + QUEUE, OLD_CAPTURE)
    === "starlight:5657");
check("a different act is not matched",
  pick("https://tickets.kcstarlight.com/the-gruffalo", OLD_CAPTURE) === null,
  String(pick("https://tickets.kcstarlight.com/the-gruffalo", OLD_CAPTURE)));
// A stamped slug is the better evidence: it says which page the seats came
// from, where the name only says what they are called.
check("a stamped slug still wins over a name",
  pick(SLUG_URL, {
    "starlight:1": { match: { name: "Russell Dickerson" }, seats: {} },
    "starlight:5657": { pageSlug: "russell-dickerson", pageSlugAt: 5, seats: {} },
  }) === "starlight:5657");
check("a game with neither is not guessed at",
  pick(SLUG_URL, { "starlight:9": { seats: {} } }) === null,
  String(pick(SLUG_URL, { "starlight:9": { seats: {} } })));

// The slugifier itself, on the shapes a marquee actually throws at it.
const slugOne = new Function("return " + popup.match(
  /const slugify = \(name\) => [\s\S]*?\.replace\(\/\^-\+\|-\+\$\/g, ""\);/)[0]
  .replace(/^const slugify = /, "").replace(/;$/, ""))();
check("case and spaces", slugOne("Russell Dickerson") === "russell-dickerson",
  slugOne("Russell Dickerson"));
check("punctuation collapses to one hyphen",
  slugOne("Don Omar: \"The Last King\"") === "don-omar-the-last-king",
  slugOne("Don Omar: \"The Last King\""));
check("no leading or trailing hyphen", slugOne("  A Show!  ") === "a-show",
  slugOne("  A Show!  "));
check("an empty name yields nothing to match on",
  slugOne("") === "" && slugOne(null) === "" && slugOne(undefined) === "");

out("");
out("--- and the worker records what the popup matches on ---");
// Without this the lookup above has nothing to find. Both fields: the slug to
// match, the timestamp to choose between performances that share it.
check("saveSyosSeats stamps the slug", /games\[gameKey\]\.pageSlug = pageSlug/.test(save));
check("and when it was captured", /games\[gameKey\]\.pageSlugAt = Date\.now\(\)/.test(save));
check("the page url reaches it",
  /saveSyosSeats\(eventId, body, tabId, site, eventInfo, url, pageUrl\)/.test(bg));
// The tab's url, because that is what the popup reads. An iframe's own path
// would store a slug the dashboard never looks up.
check("from the tab url, not the api url or a frame",
  /sender\?\.tab\?\.url \|\| sender\?\.url\)/.test(bg));
// A page that captured fine should not read as broken.
const adapterSrc = fs.readFileSync(EXT + "starlight-adapter.js", "utf8");
check("the adapter no longer calls a numberless url a dead end",
  /that is normal/.test(adapterSrc) && !/__starScan/.test(adapterSrc));

out("");
out("--- the performance date ---");
// Starlight renders no JSON-LD, so event-info.js reads document.title and
// gets the name alone: "name=Russell Dickerson date=? venue=?". The venue only
// filled in because SYOS_VENUE_NAMES has a fallback; the date had no source,
// so it comes out of GetInitData now. The field name was never in the capture
// log \u2014 truncated at eight keys \u2014 so the reader searches, and these are the
// cases where searching could go wrong.
const dateEnv = down(extractFn(bg, "syosDateValue")) +
  down(extractFn(bg, "syosFormatDate")) +
  down(extractFn(bg, "syosPerformanceDate")) +
  (bg.match(/const SYOS_DATE_SKIP = [^\n]+/) || [""])[0];
const perfDate = new Function(dateEnv + ";return syosPerformanceDate;")();
const fmt = new Function(dateEnv + ";return syosFormatDate;")();

check("an ISO performance date, in the shape the popup renders",
  fmt("2026-12-04T19:30:00") === "04-12-2026 - 19:30", fmt("2026-12-04T19:30:00"));
// The venue's wall clock, with no zone on it. Converting would move a 7:30pm
// show to the previous day for anyone west of Kansas City.
check("the wall clock is not shifted by the viewer's timezone",
  fmt("2026-12-04T19:30:00").indexOf("04-12-2026") === 0);
check("midnight prints as a bare date, not 00:00",
  fmt("2026-12-05T00:00:00") === "05-12-2026", fmt("2026-12-05T00:00:00"));
check("Tessitura's .NET form is read too",
  typeof fmt("/Date(1796411176000)/") === "string" &&
  /^\d{2}-\d{2}-\d{4}/.test(fmt("/Date(1796411176000)/")),
  String(fmt("/Date(1796411176000)/")));
check("junk is not a date", fmt("TBD") === null && fmt("") === null &&
  fmt(null) === null && fmt(42) === null);

// The ranking. Tessitura ships several dates per payload and only one is the
// performance.
const picked = (body) => { const h = perfDate(body); return h && h.date; };
const key = (body) => { const h = perfDate(body); return h && h.key; };
check("the performance date wins over a plain one",
  key({ CreateDate: "2026-01-01T00:00:00", SomeDate: "2026-02-02T00:00:00",
        PerformanceDateTime: "2026-12-04T19:30:00" }) === "PerformanceDateTime",
  String(key({ CreateDate: "2026-01-01T00:00:00", SomeDate: "2026-02-02T00:00:00",
               PerformanceDateTime: "2026-12-04T19:30:00" })));
check("a start date beats a bare one",
  key({ EventDate: "2026-02-02T00:00:00", StartDateTime: "2026-12-04T19:30:00" })
    === "StartDateTime");
// The whole point of the skip list: these parse perfectly and would be
// confidently wrong on the dashboard.
for (const k of ["OnSaleDate", "SaleStartDate", "ExpirationDate", "ModifiedDate",
                 "CreatedDate", "PrintByDate", "RefundCutoffDate", "CurrentDate"]) {
  const body = {}; body[k] = "2026-01-01T09:00:00";
  check(`${k} is not mistaken for the performance`, perfDate(body) === null,
    String(key(body)));
}
check("but a real date beside them still wins",
  key({ OnSaleDate: "2026-01-01T09:00:00",
        PerformanceDate: "2026-12-04T19:30:00" }) === "PerformanceDate");
check("nested one level is still found",
  picked({ Performance: { PerformanceDateTime: "2026-12-04T19:30:00" } })
    === "04-12-2026 - 19:30",
  String(picked({ Performance: { PerformanceDateTime: "2026-12-04T19:30:00" } })));
check("a payload with no date at all reports none",
  perfDate({ ScreenZoneList: [], Pricing: [], PerformanceId: 5657 }) === null);
check("and junk does not throw",
  perfDate(null) === null && perfDate("x") === null && perfDate([]) === null);

out("");
out("--- and it says which field it used ---");
// A guess that announces itself can be corrected from a log; a silent one
// cannot. This is the line that makes a wrong date debuggable.
const init = extractFn(bg, "syosIndexInit");
check("the chosen key and raw value are logged",
  /performance date \$\{hit\.date\} read from/.test(init) &&
  /\$\{hit\.key\}=\$\{JSON\.stringify\(hit\.raw\)\}/.test(init));
check("and when none is found, the whole key list is",
  /no performance date in GetInitData/.test(init) &&
  /Object\.keys\(body \|\| \{\}\)\.join\(","\)/.test(init));
check("the parser falls back to it", /syosEvents\[eventId\]\.date/.test(save));
check("but the page's own reading still comes first",
  /date: eventInfo\.date \|\| prev\.date \|\|/.test(save));

out("");
out("--- wiring ---");
check("the site is recognised in the worker",
  /h\.includes\("kcstarlight"\)\) return "starlight"/.test(bg));
check("and in the popup", /h\.includes\("kcstarlight"\)\) return "starlight"/.test(popup));
check("injected.js has a branch", /\} else if \(isStarlight\) \{/.test(inj));
check("the adapter is wired for event info",
  /isStarlight \? window\.__starlightAdapter/.test(inj));
check("the SYOS directory is captured",
  /isRuthEckerd \|\| isStarlight/.test(inj));
check("it is a passive-capture site", /isOnLocation \|\| isStarlight;/.test(inj));
check("its logs reach Download logs", /"\[STAR\]"/.test(inj) || /isStarlight \? "STAR"/.test(inj));
// A venue box office sells its own tickets, so the export says primary.
check("the CSV calls it primary", /starlight: 1/.test(csv));

const manifest = JSON.parse(fs.readFileSync(EXT + "manifest.json", "utf8"));
check("the host is permitted",
  manifest.host_permissions.some((h) => h.indexOf("kcstarlight") !== -1));
const scripts = manifest.content_scripts.filter(
  (c) => c.matches.some((m) => m.indexOf("kcstarlight") !== -1));
check("two content scripts, MAIN and isolated", scripts.length === 2,
  String(scripts.length));
check("the adapter loads before injected.js", scripts.some(
  (c) => c.js && c.js.indexOf("starlight-adapter.js") === 1
    && c.js.indexOf("injected.js") === 2));

const labels = eval("(" + popup.match(/const SITE_LABELS = \{[^}]*\};/)[0]
  .replace(/^const SITE_LABELS = /, "").replace(/;$/, "") + ")");
check("the dashboard has a label for it", labels.starlight === "Starlight Theatre",
  labels.starlight);

out(fail ? "\n" + fail + " FAILURES" : "\nall passed");
process.exit(fail ? 1 : 0);
