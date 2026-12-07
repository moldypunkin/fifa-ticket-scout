// Auto-pull: TicketPortal's "⇣ Pull" opens a page with #ts-auto, and the
// background downloads the CSV once the page has finished loading, then closes
// the tab. Three things matter, and each has its own section:
//   1. the background's copies of popup code (fees, file tags, TM event ids)
//      have not drifted from the popup's — they price and name the file;
//   2. the "is the page done?" rule never exports a page that may be partial,
//      because the portal treats the file as the whole picture and a partial
//      one would wipe real listings off its board;
//   3. the popup button and the auto-pull write the same file.
const fs = require("fs");
const EXT = require("./ext-dir");
const extractFn = require("./extract-fn");
const bg = fs.readFileSync(EXT + "background.js", "utf8");
const popup = fs.readFileSync(EXT + "popup.js", "utf8");
const content = fs.readFileSync(EXT + "content.js", "utf8");
const popupHtml = fs.readFileSync(EXT + "popup.html", "utf8");
const csvSrc = fs.readFileSync(EXT + "csv-export.js", "utf8");
const mf = JSON.parse(fs.readFileSync(EXT + "manifest.json", "utf8"));

// node 12 predates ?. and ??; Chrome supports both.
const down = (s) => s
  .replace(/\?\.\[/g, "[")
  .replace(/\?\.\(/g, "(")
  .replace(/(\w|\)|\])\?\./g, "$1.")
  .replace(/ \?\? /g, " || ");

let fail = 0;
const out = console.log;
const check = (l, c, d) => { if (!c) fail++; out(`${c ? "ok  " : "FAIL"} ${l}${d ? " - " + d : ""}`); };

const grabMap = (src, name) =>
  eval("(" + src.match(new RegExp("const " + name + " = \\{[^}]*\\}"))[0]
    .replace(new RegExp("^const " + name + " = "), "") + ")");
const grabRe = (src, name) => {
  const m = src.match(new RegExp("const " + name + " = (/.*/[a-z]*);"));
  return m ? m[1] : null;
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

out("--- 1. the background's copies match the popup ---");
for (const name of ["FEE_MULTIPLIER_BY_SITE", "FEE_FLAT_BY_SITE"]) {
  check(name + " identical", same(grabMap(bg, name), grabMap(popup, name)));
}
// SITE_FILE_TAGS spans lines; grabMap's [^}]* still reads it whole.
check("SITE_FILE_TAGS identical", same(grabMap(bg, "SITE_FILE_TAGS"), grabMap(popup, "SITE_FILE_TAGS")));
check("siteFileTag identical", extractFn(bg, "siteFileTag") === extractFn(popup, "siteFileTag"));
check("ticketmasterEventIdFromUrl identical",
  extractFn(bg, "ticketmasterEventIdFromUrl") === extractFn(popup, "ticketmasterEventIdFromUrl"));
for (const name of ["TM_EVENT_ID_RE", "TM_AM_EVENT_ID_RE"]) {
  check(name + " identical", !!grabRe(bg, name) && grabRe(bg, name) === grabRe(popup, name), grabRe(bg, name));
}

// feeUSD is centsToUSD with the popup's globals passed in. Same numbers for
// every site, with and without an event fee table.
{
  global.FEE_MULTIPLIER_BY_SITE = grabMap(popup, "FEE_MULTIPLIER_BY_SITE");
  global.FEE_FLAT_BY_SITE = grabMap(popup, "FEE_FLAT_BY_SITE");
  const feeUSD = eval("(" + down(extractFn(bg, "feeUSD")) + ")");
  const centsToUSD = eval("(" + down(extractFn(popup, "centsToUSD")) + ")");
  let mismatches = 0;
  const sites = Object.keys(global.FEE_MULTIPLIER_BY_SITE).concat(["somewhere-new"]);
  for (const site of sites) {
    for (const fees of [null, { pct: 7 }, { flat: 3.5 }, { pct: 10, flat: 2 }]) {
      for (const cents of [0, 12345, 99999000]) {
        global.currentSite = site; global.currentFees = fees;
        if (Math.abs(feeUSD(cents, site, fees) - centsToUSD(cents)) > 1e-9) mismatches++;
      }
    }
  }
  check("feeUSD == centsToUSD across every site and fee table", mismatches === 0, mismatches + " mismatch(es)");
}

out("\n--- 2. the page-done rule ---");
global.AUTO_MAX_MS = Number(bg.match(/const AUTO_MAX_MS = (\d+);/)[1]);
global.AUTO_STABLE_MS = Number(bg.match(/const AUTO_STABLE_MS = (\d+);/)[1]);
const verdict = eval("(" + down(extractFn(bg, "autoPullVerdict")) + ")");
const T0 = 1000000;
const job = (o) => Object.assign({ armedAt: T0, freshFor: "seatgeek:1", scanStatus: null, lastCount: 50, stableSince: T0 }, o);
const settled = T0 + AUTO_STABLE_MS + 1;
check("settled page exports", verdict(job({}), "seatgeek:1", 50, settled) === "export");
check("count still changing waits", verdict(job({ lastCount: 40 }), "seatgeek:1", 50, settled) === "wait");
check("not stable long enough waits", verdict(job({}), "seatgeek:1", 50, T0 + AUTO_STABLE_MS - 1) === "wait");
check("zero listings waits", verdict(job({ lastCount: 0 }), "seatgeek:1", 0, settled) === "wait");
check("scan in progress waits, however stable",
  verdict(job({ scanStatus: "scanning" }), "seatgeek:1", 50, settled) === "wait");
check("scan complete exports", verdict(job({ scanStatus: "complete" }), "seatgeek:1", 50, settled) === "export");
check("scan error gives up", !/^(wait|export)$/.test(verdict(job({ scanStatus: "error" }), "seatgeek:1", 50, settled)));
// The case the freshness gate exists for: the stored event still holds an
// EARLIER visit's seats, so the count is non-zero and stable before this page
// has sent anything. That must never export.
check("old seats from an earlier visit never export",
  verdict(job({ freshFor: null }), "seatgeek:1", 50, settled) === "wait");
check("no event known yet waits", verdict(job({}), null, 0, settled) === "wait");
check("timeout with nothing captured gives up",
  /no listings/.test(verdict(job({ lastCount: 0 }), "seatgeek:1", 0, T0 + AUTO_MAX_MS + 1)));
check("timeout while still changing gives up rather than exporting",
  /never settled/.test(verdict(job({ lastCount: 40 }), "seatgeek:1", 50, T0 + AUTO_MAX_MS + 1)));

// The 2026-10-26 SeatGeek miss: its listings were saved, then a same-page
// address change wiped tabGameMap, and the pull lost its event and waited for
// ever. The event the seats were saved under must outlive that.
const gameKeyOf = eval("(" + extractFn(bg, "autoPullGameKey") + ")");
check("event survives tabGameMap being wiped", gameKeyOf({ freshFor: "seatgeek:17956823" }, undefined) === "seatgeek:17956823");
check("before any save, falls back to tabGameMap", gameKeyOf({ freshFor: null }, "seatgeek:1") === "seatgeek:1");
check("nothing known -> null", gameKeyOf({ freshFor: null }, undefined) === null);
check("the tick uses it, not tabGameMap alone",
  /const gameKey = autoPullGameKey\(job, tabGameMap\[tabId\]\);/.test(extractFn(bg, "autoPullTick")));

out("\n--- AXS: one refresh of an expired page ---");
global.AXS_EXPIRED_SETTLE_MS = Number(bg.match(/const AXS_EXPIRED_SETTLE_MS = (\d+);/)[1]);
global.AXS_SILENT_MS = Number(bg.match(/const AXS_SILENT_MS = (\d+);/)[1]);
const axsV = eval("(" + extractFn(bg, "axsReloadVerdict") + ")");
const aj = (o) => Object.assign({ axsLoadedAt: T0, freshFor: null, reloaded: false }, o);
const pg = (text, challenge) => ({ text, challenge: !!challenge });
const late = T0 + AXS_SILENT_MS + 1, soon = T0 + AXS_EXPIRED_SETTLE_MS + 1;
const EXPIRED = "Sorry, Your Session Expired\nStill Interested?\nYour session has been open for a while and has expired. If you'd like to keep browsing for tickets, please click on the refresh button below\nREFRESH";
check("the real AXS message: press Refresh once settled", axsV(aj(), pg(EXPIRED), soon) === "refresh");
check("not before the page has settled", axsV(aj(), pg(EXPIRED), T0 + 10) === "wait");
check("an ordinary page still loading is left to load", axsV(aj(), pg("T-Mobile Center Select seats"), soon) === "wait");
check("no wording and no seats for a while reloads", axsV(aj(), pg("T-Mobile Center"), late) === "reload");
check("only ever ONE reload", axsV(aj({ reloaded: true }), pg("T-Mobile Center"), late) === "wait");
check("expired AFTER the reload still gets its Refresh", axsV(aj({ reloaded: true }), pg(EXPIRED), late) === "refresh");
check("only ever ONE Refresh, and no reload after it",
  axsV(aj({ refreshed: true }), pg(EXPIRED), late) === "wait" && axsV(aj({ refreshed: true }), pg("T-Mobile Center"), late) === "wait");
check("never once seats have arrived", axsV(aj({ freshFor: "axs:1" }), pg(EXPIRED), late) === "wait");
// The press itself, against a fake page.
{
  const press = eval("(" + extractFn(bg, "axsPressRefresh") + ")");
  const btn = (text, o) => { const b = Object.assign({ innerText: text, clicks: 0, w: 450, kids: [],
    getBoundingClientRect() { return { width: this.w, height: 50 }; }, click() { this.clicks++; }, contains(x) { return x === this || this.kids.includes(x); } }, o); return b; };
  const page = (text, els) => { global.document = { body: { innerText: text }, querySelectorAll: () => els }; };
  let r = btn("REFRESH"), buy = btn("Buy tickets");
  page(EXPIRED, [buy, r]);
  check("presses Refresh, and nothing else", press() === true && r.clicks === 1 && buy.clicks === 0);
  r = btn("REFRESH"); page("Select seats REFRESH", [r]);
  check("no expired message: nothing is pressed", press() === false && r.clicks === 0);
  r = btn("Refresh"); const r2 = btn("Refresh"); page(EXPIRED, [r, r2]);
  check("two Refresh buttons: nothing is pressed", press() === false && r.clicks + r2.clicks === 0);
  r = btn("Refresh"); const wrap = btn("Refresh", { kids: [r] }); page(EXPIRED, [wrap, r]);
  check("a link wrapping the button is one button", press() === true && r.clicks === 1 && wrap.clicks === 0);
  r = btn("Refresh", { w: 0 }); page(EXPIRED, [r]);
  check("a hidden button is not pressed", press() === false && r.clicks === 0);
  r = btn("Refresh and buy"); page(EXPIRED, [r]);
  check("the label must be exactly Refresh", press() === false && r.clicks === 0);
  delete global.document;
}
check("a waiting room is left alone", axsV(aj(), pg("You are now in line"), late) === "leave" && axsV(aj(), pg("Waiting Room"), late) === "leave");
check("a person check is left alone, even with expired wording",
  axsV(aj(), pg("Session expired. Verify you are human"), late) === "leave" && axsV(aj(), pg("", true), late) === "leave");
check("a reCAPTCHA footer is not a check", axsV(aj(), pg("This site is protected by reCAPTCHA"), late) === "reload");
// The address keeps #ts-auto, so the reloaded page arms again. That must not start a fresh job.
{
  global.autoPull = {}; global.bgLog = () => {}; global.autoBadge = () => {}; global.AUTO_POLL_MS = 1;
  global.AUTO_KEEP_RE = /ts-keep/; global.autoPullTick = () => {};
  const arm = eval("(" + extractFn(bg, "autoPullArm") + ")");
  arm(5, "https://www.axs.com/e#ts-auto");
  const first = autoPull[5]; first.armedAt = 123; first.reloaded = true;
  arm(5, "https://www.axs.com/e#ts-auto");
  check("re-arming after our reload keeps the job, its flag and its clock", autoPull[5] === first && first.reloaded && first.armedAt === 123);
  first.reloaded = false; first.refreshed = true; arm(5, "https://www.axs.com/e#ts-auto");
  check("and after our Refresh", autoPull[5] === first && first.refreshed);
  first.done = true; arm(5, "https://www.axs.com/e#ts-auto");
  check("a finished job is replaced", autoPull[5] !== first && !autoPull[5].refreshed);
}
check("the tick asks", /await axsMaybeReload\(tabId, job\);/.test(extractFn(bg, "autoPullTick")));
check("axs.com only", /axs\\\.com/.test(extractFn(bg, "axsMaybeReload")));
check("the auto-pull's only click is that Refresh",
  (bg.slice(bg.indexOf("// ==== auto-pull"), bg.indexOf("// ==== auto-pull — END")).match(/\.click\(|dispatchEvent/g) || []).length === 1);

out("\n--- mergeSeats: this page's seats only ---");
global.autoPull = {};
const mergeSeats = eval("(" + extractFn(bg, "mergeSeats") + ")");
const old = { a: { price: 1 }, b: { price: 2 } };
check("no auto-pull: merges as before", same(Object.keys(mergeSeats(old, { c: {} }, 7, "k")).sort(), ["a", "b", "c"]));
autoPull[7] = { done: false, freshFor: null };
check("first save after arming replaces", same(Object.keys(mergeSeats(old, { c: {} }, 7, "k")), ["c"]));
check("later saves merge", same(Object.keys(mergeSeats({ c: {} }, { d: {} }, 7, "k")).sort(), ["c", "d"]));
check("another tab is untouched", same(Object.keys(mergeSeats(old, { c: {} }, 8, "k")).sort(), ["a", "b", "c"]));
const rawMerges = (bg.match(/games\[gameKey\]\.seats = \{ \.\.\.games\[gameKey\]\.seats, \.\.\.seats \};/g) || []).length;
// `kept` is the Ticketmaster path, which sheds the one-record-per-ticket keys
// an earlier version wrote before merging. It still goes through the helper.
const viaHelper = (bg.match(/games\[gameKey\]\.seats = mergeSeats\((?:games\[gameKey\]\.seats|kept), seats, tabId, gameKey\);/g) || []).length;
// The count rises by one with each new source; rawMerges === 0 is the part
// that matters, and the number keeps a new save path from quietly skipping it.
check("every save path goes through mergeSeats", rawMerges === 0 && viaHelper === 14, `${rawMerges} raw, ${viaHelper} via helper`);

out("\n--- 3. one CSV builder, shared ---");
const ctx = {};
new Function("self", csvSrc)(ctx);
const build = ctx.buildScoutCsv;
const game = {
  site: "seatgeek",
  match: { name: "Chiefs vs. Broncos", date: "02-11-2026 - 12:00", venue: "Arrowhead", currency: "USD" },
  seats: {
    x: { block: "112", area: "Lower", row: "5", seat: "3", category: "C", price: 20000, exclusive: true },
    y: { block: "101", area: "Lower, East", row: "2", seat: "1", category: "C", price: 10000, exclusive: true },
    z: { block: "101", area: "Lower", row: "2", seat: "2", category: "C", price: 5000, exclusive: false },
  },
};
const opts = { gameKey: "seatgeek:9", now: new Date(2026, 10, 1, 9, 5), priceUSD: (c) => c / 1000,
  tierFor: () => "Lower (100s)", fileTag: (s) => s };
const r = build(game, opts);
const lines = r.csv.split("\n");
check("header block", lines[0] === "# Match: Chiefs vs. Broncos" && lines[2] === "# Venue: Arrowhead" && lines[4] === "# Site: seatgeek");
check("falls back to the game key for Performance ID", lines[5] === "# Performance ID: seatgeek:9");
check("Total Seats counts exportable seats only", lines.includes("# Total Seats: 2") && r.count === 2);
check("no Auto line from the button", !r.csv.includes("# Auto:"));
check("Auto line from an auto-pull", build(game, Object.assign({ auto: true }, opts)).csv.includes("\n# Auto: yes\n"));
check("cheapest first, comma area quoted",
  lines[lines.indexOf("Block,Area,Row,Seat,Seat_Range,Category,Tier,Price_USD,Exclusive,Type,View") + 1] === '101,"Lower, East",2,1,,C,Lower (100s),10.00,true,,');
// Accessible seats (v3.8.0): never exported.
const acc = ctx.scoutIsAccessibleSeat;
check("ADA: the adapter's accessible flag", acc({ accessible: true }) === true);
check("ADA: section / area / attribute wording",
  acc({ block: "ADA 101" }) && acc({ area: "Wheelchair Accessible" }) && acc({ attributes: ["Handicapped Seating"] })
  && acc({ attributes: [{ name: "Wheelchair Companion" }] }) && acc({ attributes: ["ACCESSIBLE"] }));
check("ADA: ordinary seats are kept", !acc({ block: "101", area: "Lower Level", attributes: ["Obstructed View", "Mobile Transfer"] })
  && !acc({}) && !acc(null) && !acc({ block: "CANADA CLUB" }) && !acc({ block: "Adams Terrace" }));
const adaGame = { site: "ticketmaster", match: game.match, seats: {
  a: { block: "101", area: "", row: "1", seat: "1", category: "standard", price: 1000, exclusive: true },
  b: { block: "101", area: "", row: "1", seat: "2", category: "standard", price: 900, exclusive: true, accessible: true },
  c: { block: "ADA", area: "", row: "1", seat: "3", category: "standard", price: 800, exclusive: true } } };
const adaCsv = build(adaGame, opts).csv;
check("ADA: left out of the file, and the header says how many",
  adaCsv.includes("# Total Seats: 1") && adaCsv.includes("# Accessible Excluded: 2") && adaCsv.split("\n").filter((l) => /^101,|^ADA,/.test(l)).length === 1);
check("ADA: a file of only accessible seats is nothing to export",
  build({ site: "ticketmaster", match: game.match, seats: { b: adaGame.seats.b } }, opts) === null);
check("ADA: no line when nothing was dropped", !r.csv.includes("# Accessible Excluded"));
// View (v3.8.0): limited-view seats, for TicketPortal's "Limited view counts as backing" switch.
const lv = ctx.scoutListingView;
check("View: AXS 'Restricted/Obstructed View' is limited", lv({ attributes: ["Restricted/Obstructed View"] }) === "limited");
check("View: GoTickets / TickPick names are limited", lv({ attributes: ["Obstructed View"] }) === "limited" && lv({ attributes: ["ObstructedView"] }) === "limited");
check("View: object attributes are read", lv({ attributes: [{ name: "Limited View" }] }) === "limited" && lv({ attributes: [{ description: "partial view" }] }) === "limited");
check("View: code-style values", lv({ attributes: ["LIMITED_VIEW"] }) === "limited" && lv({ attributes: ["side-view"] }) === "limited");
check("View: the area text counts", lv({ area: "Upper Level - Limited View", attributes: [] }) === "limited");
check("View: 'Age Restricted' / 'Restricted Area' are NOT about the view",
  lv({ attributes: ["Age Restricted", "Restricted Area", "Mobile Transfer", "Wheelchair Accessible"] }) === "");
check("View: nothing said -> blank", lv({}) === "" && lv(null) === "" && lv({ attributes: [null, 3] }) === "");
check("View: written on each row",
  build({ site: "axs", match: game.match, seats: { a: { block: "330", area: "", row: "40", seat: "", category: "P1", price: 1000, exclusive: true, attributes: ["Restricted/Obstructed View"] } } }, opts).csv.trim().endsWith(",primary,limited"));
const lt = ctx.scoutListingType;
check("Type: Ticketmaster at face is primary", lt("ticketmaster", "standard") === "primary");
check("Type: Ticketmaster resale is resale", lt("ticketmaster", "resale") === "resale");
check("Type: Ticketmaster Account Manager is primary", lt("ticketmaster", "primary") === "primary");
check("Type: AXS offer category is primary, Flash Seats resale", lt("axs", "P4") === "primary" && lt("axs", "resale") === "resale");
check("Type: SeatGeek exchange / marketplace / fan_to_fan are resale",
  lt("seatgeek", "exchange") === "resale" && lt("seatgeek", "marketplace") === "resale" && lt("seatgeek", "fan_to_fan") === "resale");
check("Type: SeatGeek CAN be primary", lt("seatgeek", "primary") === "primary");
check("Type: an unseen SeatGeek channel is unknown, not resale", lt("seatgeek", "something_new") === "" && lt("seatgeek", "C") === "");
check("Type: box offices and FIFA LMS are primary", lt("evenue", "primary") === "primary" && lt("lms", "CAT 1") === "primary" && lt("rutheckerd", "") === "primary");
check("Type: marketplaces and FIFA resale are resale", lt("stubhub", "resale") === "resale" && lt("vividseats", "resale") === "resale" && lt("resale", "CAT 2") === "resale");
check("Type: an unknown site is blank", lt("somewhere", "x") === "");
check("Type: written on each row, from the seat's own site",
  build({ site: "ticketmaster", match: game.match, seats: { a: { block: "1", area: "", row: "1", seat: "1", category: "resale", price: 1000, exclusive: true, site: "ticketmaster" } } }, opts).csv.trim().endsWith(",resale,"));
check("filename = site_match_stamp", r.filename === "seatgeek_Chiefs_vs__Broncos_20261101_0905.csv", r.filename);
check("nothing to export -> null", build({ seats: {} }, opts) === null && build(null, opts) === null);
check("popup loads csv-export.js before popup.js",
  popupHtml.indexOf('src="csv-export.js"') > 0 && popupHtml.indexOf('src="csv-export.js"') < popupHtml.indexOf('src="popup.js"'));
check("background imports csv-export.js", /importScripts\([^)]*"csv-export\.js"/.test(bg));
check("popup's button uses the builder", /buildScoutCsv\(game, \{/.test(extractFn(popup, "exportCSV")));
check("background's auto-pull uses the builder", /buildScoutCsv\(game, \{/.test(extractFn(bg, "autoPullExport")));
// A stored record can stand for many tickets. Neither caller may leave the
// expander out: the file is one row per ticket, and a GA section would
// otherwise export as a single row while the dashboard shows its full count.
check("the button expands seat counts", /expand: expandSeatCounts/.test(extractFn(popup, "exportCSV")));
check("so does the auto-pull", /expand: expandSeatCounts/.test(extractFn(bg, "autoPullExport")));

out("\n--- wiring ---");
check("manifest has the downloads permission", (mf.permissions || []).includes("downloads"));
const marker = content.match(/if \(!(\/.*\/)\.test\(location\.hash\)\) return;/);
const re = marker ? eval(marker[1]) : null;
check("content.js reads the #ts-auto marker", !!re);
if (re) {
  check("marker: #ts-auto", re.test("#ts-auto"));
  check("marker: alongside a site's own hash", re.test("#seats&ts-auto"));
  check("marker: not a lookalike", !re.test("#ts-autograph") && !re.test("") && !re.test("#nots-auto"));
}
check("content.js arms before it relays any traffic",
  content.indexOf("AUTO_PULL_ARM") > 0 && content.indexOf("AUTO_PULL_ARM") < content.indexOf('window.addEventListener("message"'));
check("background routes AUTO_PULL_ARM", /message\.type === "AUTO_PULL_ARM"/.test(bg));
check("scan progress reaches the auto-pull", /autoPull\[tabId\]\.scanStatus = message\.status/.test(bg));
// One human click per page: the auto-pull may close the tab it was handed,
// but it must never open one.
const block = bg.slice(bg.indexOf("// ==== auto-pull"), bg.indexOf("// ==== auto-pull — END"));
check("auto-pull never opens a tab", !/chrome\.tabs\.create|chrome\.windows\.create|tabs\.update/.test(block));
// #ts-keep (v3.5.1): Shadow-board pulls leave the page open; every other pull still closes it.
const keepSrc = bg.match(/const AUTO_KEEP_RE = (\/.*\/);/);
const keepRe = keepSrc ? eval(keepSrc[1]) : null;
check("background reads the #ts-keep marker", !!keepRe);
if (keepRe) {
  check("keep: after ts-auto", keepRe.test("https://x.com/e#ts-auto&ts-keep"));
  check("keep: a plain auto-pull is not kept", !keepRe.test("https://x.com/e#ts-auto"));
  check("keep: not a lookalike", !keepRe.test("https://x.com/e#ts-auto&ts-keeper") && !keepRe.test("https://x.com/ts-keep"));
}
const exp = extractFn(bg, "autoPullExport");
check("export closes the tab only when not kept", /if \(keep\)[^\n]*\n\s*else chrome\.tabs\.remove\(tabId\)/.test(exp.replace(/\r/g, "")));


out(`\n${fail ? fail + " FAILED" : "all passed"}`);
process.exit(fail ? 1 : 0);
