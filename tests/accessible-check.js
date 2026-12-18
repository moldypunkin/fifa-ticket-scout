// Accessible seating: wheelchair, ADA, handicapped and companion seats.
//
// The team does not buy or shadow them, so since v3.8.0 they have been left out
// of the exported CSV. The popup went on showing and counting them, which meant
// the Seats figure on the dashboard and the row count of the file exported from
// that same screen disagreed on every event that had any -- and neither number
// was wrong, which is the worst kind of disagreement to debug. They are now
// dropped from the popup too.
//
// Two things this file is really guarding:
//   1. ONE definition of "accessible", in csv-export.js, used by the popup, the
//      export and the AXS parsers alike. Three copies of a regex drift.
//   2. The drop happens in ONE place per screen, before anything draws, for the
//      same reason the section filter does: it is what stops the stats, the
//      tabs, the best-value list and the block table from contradicting
//      each other.
const fs = require("fs");
const EXT = require("./ext-dir");
const extractFn = require("./extract-fn");
const popup = fs.readFileSync(EXT + "popup.js", "utf8");
const html = fs.readFileSync(EXT + "popup.html", "utf8");
const css = fs.readFileSync(EXT + "popup.css", "utf8");
const bg = fs.readFileSync(EXT + "background.js", "utf8");
const csvSrc = fs.readFileSync(EXT + "csv-export.js", "utf8");

let fail = 0;
const out = console.log;
const check = (l, c, d) => { if (!c) fail++; out(`${c ? "ok  " : "FAIL"} ${l}${d ? " - " + d : ""}`); };

const ctx = {};
new Function("self", csvSrc)(ctx);
const acc = ctx.scoutIsAccessibleSeat;
const split = ctx.scoutPartitionAccessible;

out("--- what counts as accessible ---");
check("the adapter's own flag", acc({ accessible: true }) === true);
check("ADA in the section", acc({ block: "ADA 115" }) === true);
check("wheelchair, spaced or not",
  acc({ area: "Wheel Chair" }) === true && acc({ area: "Wheelchair Accessible" }) === true);
check("handicapped", acc({ attributes: ["Handicapped Seating"] }) === true);
check("accessible", acc({ attributes: ["ACCESSIBLE"] }) === true);
// The gap this file was opened for: v3.8.0's changelog promised companion seats
// were excluded, but the pattern never had the word in it. A seat labelled only
// "Companion", with no ADA or wheelchair wording beside it, went into the file.
check("companion alone, with nothing else naming it",
  acc({ attributes: ["Companion Seat"] }) === true && acc({ block: "COMPANION" }) === true);
check("object attributes are read, name or description",
  acc({ attributes: [{ name: "Wheelchair Companion" }] }) === true
  && acc({ attributes: [{ description: "ada seating" }] }) === true);

out("");
out("--- and what does not ---");
// A false drop is quiet: the seat is simply not there to be sold. These are the
// words that look like the ones above and are not them.
check("Canada is not ADA", !acc({ block: "CANADA CLUB" }));
check("Adams is not ADA", !acc({ block: "Adams Terrace" }));
check("an ordinary seat", !acc({ block: "101", area: "Lower Level", attributes: ["Obstructed View"] }));
check("nothing at all", !acc({}) && !acc(null) && !acc(undefined));
check("a non-array attributes field does not throw",
  acc({ attributes: "ADA" }) === false);

out("");
out("--- splitting a list in two ---");
const list = [
  { block: "101", row: "1", seat: "1" },
  { block: "ADA 101", row: "1", seat: "2" },
  { block: "102", row: "2", seat: "1", accessible: true },
  { block: "103", row: "3", seat: "1" },
];
const r = split(list);
check("the sellable seats come back", r.seats.length === 2
  && r.seats.every((s) => s.block === "101" || s.block === "103"));
check("and the rest are counted, not returned", r.dropped === 2);
// If these two ever stop adding up, a seat has gone missing in the split itself.
check("every seat is accounted for", r.seats.length + r.dropped === list.length);
check("the input is left alone", list.length === 4);
check("an empty list is not an error", split([]).dropped === 0 && split([]).seats.length === 0);
check("neither is a missing one", split(null).dropped === 0 && split(undefined).seats.length === 0);
check("a list of only accessible seats empties",
  split([{ accessible: true }, { block: "ADA" }]).seats.length === 0);

out("");
out("--- the popup drops them, once, before anything draws ---");
const dash = extractFn(popup, "renderDashboard");
const atDrop = dash.indexOf("scoutPartitionAccessible");
check("the dashboard drops them", atDrop !== -1);
// Exactly the ordering guard section-filter-check applies, and for the same
// reason: below any renderer, the stats would count seats the table cannot show.
check("before the stats, the tabs, the table and the header", atDrop !== -1
  && atDrop < dash.indexOf("renderStatsBar")
  && atDrop < dash.indexOf("renderCategorySections")
  && atDrop < dash.indexOf("renderBlockTable")
  && atDrop < dash.indexOf("renderMatchInfo"));
// "114 of 2,000 seats" must not count 300 hidden ones in the 2,000, or the two
// filters tell different stories about the same event.
check("the section filter's total is the figure after the drop",
  /renderSectionFilterInfo\(seats\.length, sellable\.seats\.length\)/.test(dash));
check("the header count still follows both filters",
  /renderMatchInfo\(match, seats\.length\)/.test(dash));
// The Best Value tab reads storage itself rather than going through
// renderDashboard, so the drop there is a separate line of code that has to
// exist. A wheelchair seat priced under its section scores as the find of the
// event, and it is not a seat the team can buy.
const deals = extractFn(popup, "renderDealsTab");
check("the best-value tab drops them too",
  deals.indexOf("scoutPartitionAccessible") !== -1);
check("and does it where it reads storage, not after scoring",
  deals.indexOf("scoutPartitionAccessible") < deals.indexOf("scoreDeals("));

out("");
out("--- it says how many it is not showing ---");
// A Seats figure that is quietly short of the venue's own number reads as a
// broken capture. This is the popup's version of the file's
// "# Accessible Excluded: N" header line.
const noteFn = extractFn(popup, "renderAccessibleNote");
let written = null;
const note = new Function("document", "return " + noteFn)({
  getElementById: () => ({ set textContent(v) { written = v; }, get textContent() { return written; } }),
});
note(3);
check("the count, pluralised", written === "3 accessible seats not shown");
note(1);
check("and in the singular", written === "1 accessible seat not shown");
note(0);
check("nothing at all when there were none", written === "");
check("thousands are grouped", (note(1500), written === "1,500 accessible seats not shown"));
check("the element is in the markup", /id="accessibleNote"/.test(html));
check("and styled", /\.accessible-note/.test(css));
check("an empty note takes no space", /\.accessible-note:empty/.test(css));

out("");
out("--- one definition, not four copies ---");
// The popup must not grow its own regex: it would drift from the file's, and
// the dashboard and the export would disagree again, which is the whole bug.
check("the popup carries no accessible pattern of its own",
  !/ada\|wheel|wheelchair\)/i.test(popup));
check("the popup uses the shared helper", /scoutPartitionAccessible\(/.test(popup));
check("csv-export still exports both halves",
  /root\.scoutIsAccessibleSeat = isAccessibleSeat;/.test(csvSrc)
  && /root\.scoutPartitionAccessible = partitionAccessible;/.test(csvSrc));
check("the builder uses the same split as the popup",
  /partitionAccessible\(priced\)/.test(extractFn(csvSrc, "buildScoutCsv")));
// AXS was the source this was raised on: both of its parsers now test with the
// export's definition instead of a narrower regex of their own.
check("AXS Veritix tests with the shared definition",
  /accessible: scoutIsAccessibleSeat\(\{ attributes: \[status, String\(item\.seatType \|\| ""\)\] \}\)/.test(bg));
check("AXS marketplace too",
  /const accessible = scoutIsAccessibleSeat\(\{ block: fullSection, attributes \}\);/.test(bg));
check("and the definition is loaded where they run",
  /importScripts\([^)]*"csv-export\.js"/.test(bg));

out(fail ? "\n" + fail + " FAILURES" : "\nall passed");
process.exit(fail ? 1 : 0);
