// AXS Veritix inventory — the tix.axs.com shop pages.
//
// Three rounds of captures came back empty because the patterns named
// start-flow and pre-flow specifically. start-flow is 1.3MB of offers, fees and
// parking upsells whose largest array holds 19 items; the seats were one
// directory over the whole time, at /veritix/inventory/V2/<token>/offer/search.
//
// Shapes verbatim from the Jimmy Carr onsale at The Midland Theatre
// (token Z4khGgAAAAABU4y2AgAAAACZ): 592 standard seats, 26 ADA, 11 AXS Premium.
const fs = require("fs");
const vm = require("vm");
const EXT = require("./ext-dir");
const extractFn = require("./extract-fn");
const down = (s) => s.replace(/\?\.\[/g, "[").replace(/\?\.\(/g, "(")
  .replace(/(\w|\)|\])\?\./g, "$1.").replace(/ \?\? /g, " || ");

let fail = 0;
const out = console.log;
const check = (l, c, d) => { if (!c) fail++; out(`${c ? "ok  " : "FAIL"} ${l}${d ? " - " + d : ""}`); };

let stored = null;
const logs = [];
const ctx = {
  console: { log: (...a) => logs.push(a.join(" ")), warn: () => {}, error: () => {} },
  setTimeout: () => 1, clearTimeout: () => {}, setInterval: () => 1, clearInterval: () => {},
  URL, URLSearchParams, JSON, Math, Date, Promise, RegExp, Object, Array, String, Number,
  Boolean, Error, TypeError, isFinite, isNaN, parseInt, parseFloat, Set, Map, WeakMap,
  encodeURIComponent, decodeURIComponent, Uint8Array, ArrayBuffer,
  TextEncoder: function () { this.encode = () => new Uint8Array(0); },
  fetch: () => Promise.resolve({ ok: true, json: () => Promise.resolve({}), text: () => Promise.resolve("") }),
  crypto: { subtle: { digest: () => Promise.resolve(new ArrayBuffer(32)) }, getRandomValues: (a) => a },
  location: { href: "chrome-extension://test/background.js" },
};
const noop = () => {};
const listener = { addListener: noop, removeListener: noop };
ctx.chrome = {
  runtime: { id: "t", lastError: null, onMessage: listener, onInstalled: listener,
             onStartup: listener, sendMessage: noop, getURL: (p) => p,
             getManifest: () => ({ version: "0" }) },
  storage: {
    local: {
      get: (k, cb) => {
        const v = { license: { level: 3 } };
        if (stored) v.games = stored;
        if (typeof k === "function") k(v); else if (cb) cb(v);
        return Promise.resolve(v);
      },
      set: (v) => { if (v.games) stored = v.games; return Promise.resolve(); },
      remove: () => Promise.resolve(),
    },
    session: { get: () => Promise.resolve({}), set: () => Promise.resolve(), remove: noop },
    onChanged: listener,
  },
  tabs: { query: (q, cb) => cb && cb([]), sendMessage: noop, create: noop, onUpdated: listener, onRemoved: listener },
  alarms: { create: noop, clear: noop, onAlarm: listener },
  action: { setBadgeText: noop, setBadgeBackgroundColor: noop, setTitle: noop },
};
ctx.self = ctx; ctx.globalThis = ctx;
ctx.importScripts = (...files) => {
  for (const f of files) vm.runInContext(down(fs.readFileSync(EXT + f, "utf8")), ctx, { filename: f });
};
vm.createContext(ctx);
vm.runInContext(down(fs.readFileSync(EXT + "background.js", "utf8")), ctx, { filename: "background.js" });

const bg = fs.readFileSync(EXT + "background.js", "utf8");
const inj = fs.readFileSync(EXT + "injected.js", "utf8");
const popup = fs.readFileSync(EXT + "popup.js", "utf8");

const TOKEN = "Z4khGgAAAAABU4y2AgAAAACZ";
const RAW = TOKEN + "%2Fv%2F%2F%2FwD%2F%2F%2F%2F%2FA2F4cwD%2F%2F%2F%2F%2F%2F%2F%2F%2F%2Fw%3D%3D";
const PRICE_URL = `https://unifiedapicommerce-us.axs.com/veritix/inventory/v4/${RAW}/price?flow=pick_a_seat_2d`;
const SEARCH_URL = `https://unifiedapicommerce-us.axs.com/veritix/inventory/V2/${RAW}/offer/search`;

// Price levels as the live /price response carries them: hundredths, with the
// base and the fees as separate components.
const level = (id, label, base, fee) => ({
  label, priceLevelID: id, availability: {}, order: 1,
  prices: [{ base, priceTypeID: "45003", allocationProfileId: 0,
    priceComponents: [
      { name: "Base Component", amount: base, calculationMethod: "Flat", base: true },
      { name: "Service Fee", amount: fee, calculationMethod: "Flat", base: false },
    ] }],
});

// The live Midland table's shape. The bands are keyed in DOLLARS while every
// amount is in hundredths — {start:0,end:15,amount:162} is $1.62 on a ticket up
// to $15 — and reading a band against the price in hundredths found nothing.
const FEES = [
  { id: "45213507", name: "Service Fees", applicationMethod: "PerItem",
    components: [
      { id: "45213508", name: "AXS_MID_AXFEE_WEB_GEN_AXS", calculationMethod: "Lookup",
        roundOff: 0, taxIds: [], lookupRanges: [
          { start: 0, end: 15, amount: 162 },
          { start: 15, end: 20, amount: 208 },
          { start: 35, end: 40, amount: 389 },
          { start: 50, end: 55, amount: 530 },
          { start: 60, end: 65, amount: 612 },
          { start: 70, end: 75, amount: 704 },
        ] },
      { id: "45213509", name: "AXS_MID_CCFEE_WEB_GENTIX_AXS", calculationMethod: "Percentage",
        roundOff: 0.01, taxIds: [], rate: 3.2 },
    ] },
  { id: "45039985", name: "Service Fees", applicationMethod: "PerItem",
    components: [{ id: "45039986", name: "AXS_MID_CCFEE_WEB_TAXTIX_AXS",
      calculationMethod: "Flat", roundOff: 0, taxIds: [], amount: 19 }] },
  // Per order, and only if you choose mail over the free mobile default, so it
  // has no business in a per-seat price.
  { id: "44777496", name: "Standard Mail Delivery", applicationMethod: "PerOrder",
    components: [{ id: "44777497", name: "AXS_MID_AXFEE_DEL_SMAIL_AXS",
      calculationMethod: "Fixed", roundOff: 0, taxIds: [], amount: 581 }] },
];

const PRICE = {
  currency: "USD", taxes: [], fees: FEES,
  offerPrices: [
    { offerID: "45517907", offerGroupID: "45517908", offerName: "Jimmy Carr",
      offerType: "Single",
      zonePrices: [{ productID: "45517260", zoneID: 1, eventID: "1176",
        priceLevels: [level(6591, "P1", 6075, 1200), level(6592, "P2", 5075, 1000),
                      level(6593, "P3", 4375, 900), level(6594, "P4", 3075, 700)],
        priceTypes: [] }],
      fees: [
        { id: "45213507", assignments: [{ assignment: "Offer", optional: false,
          associatedWith: "45517907" }] },
        { id: "45039985", assignments: [{ assignment: "Offer", optional: false,
          associatedWith: "45517907" }] },
        { id: "44777496", assignments: [{ assignment: "MethodOfDelivery",
          optional: false, associatedWith: "3590" }] },
      ] },
    // ADA and premium are separate offers with their own prices, which is why
    // the lookup is by offer AND level rather than level alone.
    { offerID: "45517971", offerName: "ADA", offerType: "Single",
      zonePrices: [{ priceLevels: [level(6591, "P1", 6075, 1200)] }], fees: [] },
    { offerID: "45517944", offerName: "AXS Premium", offerType: "Single",
      zonePrices: [{ priceLevels: [level(6591, "P1", 9900, 2000)] }], fees: [] },
  ],
};

const item = (sectionID, sectionLabel, rowID, rowLabel, number, priceLevelID, status, extra) =>
  Object.assign({
    id: 6, sectionID, sectionLabel, rowID, rowLabel, info1: "", info2: "",
    number, displayOrder: 1, neighborhoodID: 0,
    neighborhoodPrintDescription: "Admissions", statusCode: 6,
    statusCodeLabel: status, offerID: "45517907", isGASection: false,
    priceLevelID, seatType: "STANDARD", disabilityTypes: [],
  }, extra || {});

const SEARCH = {
  offers: [
    { category: "standard", offerGroupID: "45517908", offerID: "45517907",
      productID: "45517260", itemTypeID: "EVT", eventID: "1176", zoneID: "1",
      items: [
        item(2, "101", 21, "8", "1", 6591, "Open"),
        item(2, "101", 21, "9", "2", 6591, "Open"),
        item(9, "402", 80, "C", "14", 6593, "Open"),
        // A level the price payload never mentioned: dropped, not guessed.
        item(9, "402", 80, "C", "15", 9999, "Open"),
      ] },
    { category: "ada", offerID: "45517971", items: [
      item(2, "101", 24, "11", "3", 6591, "ADA",
        { offerID: "45517971", seatType: "ACCESSIBLE", disabilityTypes: ["WC"] }),
    ] },
    { category: "premium", offerID: "45517944", items: [
      item(7, "303", 119, "A", "5", 6591, "AXS Premium POSTED AEG",
        { offerID: "45517944" }),
    ] },
  ],
};

const INFO = { name: "The Midland Theatre - Select", date: null, venue: "The Midland Theatre" };

(async () => {
  out("--- the token the dashboard looks up ---");
  global.axsVeritixId = eval("(" + down(extractFn(bg, "axsVeritixId")) + ")");
  const idOf = global.axsVeritixId;
  const tokenOf = eval("(" + down(extractFn(bg, "axsVeritixToken")) + ")");
  check("from offer/search", tokenOf(SEARCH_URL) === TOKEN, tokenOf(SEARCH_URL));
  check("from price", tokenOf(PRICE_URL) === TOKEN, tokenOf(PRICE_URL));
  check("v4 and V2 both work", tokenOf(PRICE_URL) === tokenOf(SEARCH_URL));
  // The popup takes the whole first segment and runs it through the same
  // function, so the two cannot drift.
  const popupSegment = ("https://tix.axs.com/" + RAW + "/shop/search")
    .match(/^https?:\/\/[^/]*tix\.axs\.com\/([^/?#]+)/i)[1];
  check("and it is what the popup keys on", tokenOf(SEARCH_URL) === idOf(popupSegment),
    tokenOf(SEARCH_URL) + " vs " + idOf(popupSegment));
  check("the popup carries the same function, character for character",
    down(extractFn(bg, "axsVeritixId")).replace(/\s+/g, " ")
      === down(extractFn(popup, "axsVeritixId")).replace(/\s+/g, " "));

  out("");
  out("--- a token whose first escape lands early ---");
  // The bug this fixes. The leading run of "yw%2FUNg…" is two characters, so
  // the id came back empty and every payload the event carried was dropped
  // with "no token in …" — the prices, the sections, and all 1090 general
  // admissions. Seen live on 2026-11-18.
  const EARLY = "yw%2FUNgAAAACD0vWFAAAAAADB%2Fv%2F%2F%2FwD%2F%2F%2F%2F%2FDEFFRyBQcmVzZW50cwD%2F%2F%2F%2F%2F%2F%2F%2F%2F%2Fw%3D%3D";
  check("it resolves now", idOf(EARLY).length >= 12, JSON.stringify(idOf(EARLY)));
  check("and both sides agree on it",
    idOf(EARLY) === tokenOf("https://x/veritix/inventory/V2/" + EARLY + "/offer/search"));
  // Backward compatibility: a token with a long enough leading run keeps the
  // id it already had, so an event captured before this still resolves.
  check("a long leading run is untouched",
    idOf("nZA9NwAAAACjRE1GAwAAAAB6%2Fv%2F%2F") === "nZA9NwAAAACjRE1GAwAAAAB6",
    idOf("nZA9NwAAAACjRE1GAwAAAAB6%2Fv%2F%2F"));
  check("lowercase escapes read the same",
    idOf("nZA9NwAAAACjRE1GAwAAAAB6%2fv%2f") === idOf("nZA9NwAAAACjRE1GAwAAAAB6%2Fv%2F"));
  // A path word must still be rejected, or "price" becomes an event.
  check("a path word is still not a token", idOf("price") === "" && idOf("") === "");
  check("a short path yields nothing", tokenOf("https://x/veritix/inventory/V2/ab/offer/search") === "");

  out("");
  out("--- price: every component, not just the base ---");
  ctx.axsIndexVeritixPrices(TOKEN, PRICE);
  await ctx.saveAxsVeritixSeats(TOKEN, SEARCH, 1, "axs", INFO);
  const game = stored["axs:" + TOKEN] || {};
  const seats = Object.values(game.seats || {});
  const p1 = seats.filter((s) => s.block === "101" && s.category === "standard");
  // 6075 + 1200 = 7275 hundredths = $72.75 for the level, and the per-item fees
  // the offer assigns bring it to $82.31. The level alone understates the seat.
  check("level 6591 is $82.31 all in", p1.every((s) => s.price === 82310),
    p1.map((s) => s.price).join(","));
  const p3 = seats.filter((s) => s.block === "402");
  check("level 6593 is $59.93 all in", p3.every((s) => s.price === 59930),
    p3.map((s) => s.price).join(","));
  check("the components are logged with their calculation methods",
    logs.some((l) => /built from Base Component=6075\(Flat\) \+ Service Fee=1200\(Flat\) = \$72\.75/.test(l)),
    logs.find((l) => /built from/.test(l)));
  // The components alone read low against the site — a seat shown at $34.75
  // rings up at $45.71 — so the separate fees table is printed for working out
  // what else applies, rather than its arithmetic being guessed at.
  check("the base is printed in hundredths, with what the offer assigns",
    logs.some((l) => /level 6591 "P1" base 7275 hundredths, offer 45517907 assigns \[45213507, 45039985, 44777496\] of 3 fee\(s\)/.test(l)),
    logs.find((l) => /hundredths, offer/.test(l)));
  // A fee per line: a 28-fee table with 37 bands apiece does not survive being
  // dumped as one truncated string, which is how the gap went unexplained.
  check("every fee is printed, assigned or not",
    logs.filter((l) => /AXS Veritix fee /.test(l)).length === 3,
    String(logs.filter((l) => /AXS Veritix fee /.test(l)).length));
  check("the ones this offer assigns are marked",
    logs.some((l) => /fee 45213507 ASSIGNED/.test(l)));
  check("flat amounts and rates come through as they are",
    logs.some((l) => /Percentage rate=3\.2/.test(l)) &&
    logs.some((l) => /AXS_MID_CCFEE_WEB_TAXTIX_AXS Flat amount=19/.test(l)));
  check("so are the offer's fee assignments",
    logs.some((l) => /AXS Veritix assignments: .*45213507/.test(l)));

  out("");
  out("--- the fee bands are keyed in dollars, the amounts in hundredths ---");
  // $72.75 sits in the 70-75 band at $7.04. Against 7275 no band matched at
  // all, which is how three lookup components went unread on a live event.
  const cand = (label) => logs.find((l) =>
    new RegExp(`AXS Veritix: offer .*"${label}"`).test(l)) || "";
  check("the band holding the price in dollars is used",
    /band 70-75/.test(cand("P1")), cand("P1"));
  check("a percentage rate is read as a percent of the price",
    /AXS_MID_CCFEE_WEB_GENTIX_AXS=2\.33 \(3\.2% of 72\.75\)/.test(cand("P1")),
    cand("P1"));
  // 72.75 + 7.04 + 2.33 + 0.19
  check("the all-in total is what gets stored",
    /\$72\.75 -> \$82\.31 all in/.test(cand("P1")) &&
    seats.some((s) => s.price === 82310),
    cand("P1"));
  // A second level, because one total can be fitted by a wrong formula.
  // 37.75 + 3.89 + 1.21 + 0.19
  check("and on a second level, from its own band",
    /\$37\.75 -> \$43\.04 all in/.test(cand("P4")) && /band 35-40/.test(cand("P4")),
    cand("P4"));
  check("a delivery fee is left out of a per-seat price",
    !/SMAIL/.test(cand("P1")), cand("P1"));

  out("");
  out("--- the seats ---");
  check("5 seats, the unpriced one dropped", seats.length === 5, String(seats.length));
  check("section and row come through",
    seats.some((s) => s.block === "101" && s.row === "8" && s.seat === "1"),
    seats.map((s) => `${s.block}/${s.row}/${s.seat}`).join(" "));
  check("a level with no price is not guessed", !seats.some((s) => s.seat === "15"));
  check("and is reported", logs.some((l) => /1 with no price for their level/.test(l)),
    logs.find((l) => /seats from/.test(l)));
  check("site tagged axs", seats.every((s) => s.site === "axs"));

  out("");
  out("--- three offers, three prices for one price level ---");
  // Same level 6591 at three prices: standard $72.75, ADA $72.75, premium
  // $119.00. Looking price up by level alone would price the premium seat as
  // standard.
  const premium = seats.find((s) => s.category === "premium");
  check("the premium seat is $119.00", premium.price === 119000, String(premium.price));
  const ada = seats.find((s) => s.category === "ada");
  check("the ADA seat keeps the standard price", ada.price === 72750, String(ada.price));
  check("ADA is flagged accessible", ada.accessible === true);
  check("and its status is kept as an attribute",
    ada.attributes.indexOf("ADA") !== -1, ada.attributes.join(","));
  check("a standard open seat carries no attribute",
    seats.find((s) => s.seat === "1").attributes.length === 0);
  // Section 101 appears in both the standard and the ADA offer; keyed on the
  // section alone they would overwrite each other.
  check("the ADA copy of section 101 does not replace the standard seats",
    seats.filter((s) => s.block === "101").length === 3,
    String(seats.filter((s) => s.block === "101").length));

  out("");
  out("--- what came from where, said out loud ---");
  check("the offers are named with their counts",
    logs.some((l) => /standard×4, ada×1, premium×1/.test(l)),
    logs.find((l) => /seats from/.test(l)));
  check("the statuses are reported",
    logs.some((l) => /statusCodeLabel values: "Open"x4, "ADA"x1/.test(l)),
    logs.find((l) => /statusCodeLabel/.test(l)));

  out("");
  out("--- identity ---");
  // "The Midland Theatre - Select" is the page's own heading, not the show.
  check("the venue heading is not taken as the event name",
    game.match.name !== "The Midland Theatre - Select", game.match.name);
  check("the venue is kept", game.match.venue === "The Midland Theatre");

  out("");
  out("--- resale offers price the OFFER, not the seat ---");
  // The Geese event at the same venue (token Z4khGgAAAABaN9uxAgAAAADX) is
  // resale-only: priceLevelID is null on every seat and the price sits on the
  // offer as totalPrice. Requiring a price level dropped all 57 of its seats.
  stored = null;
  const RESALE = {
    offers: [
      { category: "SEAT", offerID: "9000000180671516", itemTypeID: "EVT",
        eventID: "1137", offerType: "FLASHSEATS", sellerNotes: "",
        connectionFee: 25.5, buyerConnectionFeeRate: 0.255, salesTax: 0,
        totalPrice: 125.5,
        items: [
          { rowLabel: "C", sectionLabel: "404", id: "9000000277529484",
            number: "1", seatType: "FLASHSEATS", priceCodeLabel: "Artist Presale",
            priceLevelLabel: "Balcony 2", sellerName: null, originalPrice: 62.67 },
          { rowLabel: "C", sectionLabel: "404", id: "9000000277529485",
            number: "2", seatType: "FLASHSEATS", priceCodeLabel: "Artist Presale",
            priceLevelLabel: "Balcony 2", sellerName: null, originalPrice: 62.67 },
        ] },
      // A general admission floor listing: row "GA", no seat number.
      { category: "SEAT", offerID: "9000000175048138", offerType: "FLASHSEATS",
        totalPrice: 53.5, sellerNotes: "Aisle",
        items: [
          { rowLabel: "GA", sectionLabel: "General Admission Floor",
            id: "9000000277514562", number: null, seatType: "FLASHSEATS",
            priceLevelLabel: "General Admission Floor", originalPrice: 42.67 },
        ] },
    ],
  };
  await ctx.saveAxsVeritixSeats("Z4khGgAAAABaN9uxAgAAAADX", RESALE, 3, "axs",
    { name: "Geese", venue: "The Midland Theatre" });
  const rGame = stored["axs:Z4khGgAAAABaN9uxAgAAAADX"] || {};
  const rSeats = Object.values(rGame.seats || {});
  check("3 seats, none dropped for want of a price level", rSeats.length === 3,
    String(rSeats.length));
  // 100 base + 25.50 connection fee = 125.50 per ticket, all in.
  check("priced from the offer's totalPrice",
    rSeats.filter((x) => x.price === 125500).length === 2,
    rSeats.map((x) => x.price).join(","));
  check("the GA floor listing is kept", rSeats.some((x) => x.block === "General Admission Floor"));
  check("a GA row with no seat number is fine",
    rSeats.some((x) => x.row === "GA" && x.seat === ""),
    rSeats.map((x) => `${x.row}/${x.seat}`).join(" "));
  check("tagged resale", rSeats.every((x) => x.category === "resale"));
  // What the seller paid is worth seeing next to what they are asking.
  check("the face value is kept as an attribute",
    rSeats.some((x) => x.attributes.indexOf("face $62.67") !== -1),
    rSeats[0].attributes.join(","));
  check("seller notes come through", rSeats.some((x) => x.attributes.indexOf("Aisle") !== -1));
  check("two listings in one section stay apart", rSeats.filter((x) => x.block === "404").length === 2);
  check("the log calls them resale", logs.some((l) => /resale×2, resale×1/.test(l)),
    logs.filter((l) => /seats from/.test(l)).pop());

  out("");
  out("--- accessible seating on a resale offer ---");
  // seatType is the only field that names it on this flow, and seatType is
  // deliberately kept OUT of `attrs` on resale, where every seat would
  // otherwise read "FLASHSEATS". So until the accessible test read seatType
  // directly, an accessible resale seat reached the export carrying nothing
  // that named it: not in its status, not in its attributes, not in its
  // section. It was written into the file as an ordinary seat.
  stored = null;
  const RESALE_ADA = {
    offers: [
      { category: "SEAT", offerID: "9000000180671999", offerType: "FLASHSEATS",
        totalPrice: 80, connectionFee: 0, buyerConnectionFeeRate: 0, salesTax: 0,
        sellerNotes: "",
        items: [
          { rowLabel: "A", sectionLabel: "110", id: "9000000277111111",
            number: "4", seatType: "WHEELCHAIR", priceLevelLabel: "Lower",
            originalPrice: 80 },
          { rowLabel: "A", sectionLabel: "110", id: "9000000277111112",
            number: "5", seatType: "COMPANION", priceLevelLabel: "Lower",
            originalPrice: 80 },
          { rowLabel: "B", sectionLabel: "110", id: "9000000277111113",
            number: "6", seatType: "FLASHSEATS", priceLevelLabel: "Lower",
            originalPrice: 80 },
        ] },
    ],
  };
  await ctx.saveAxsVeritixSeats("Z4khGgAAAABaN9uxAgAAAADY", RESALE_ADA, 4, "axs",
    { name: "Geese", venue: "The Midland Theatre" });
  const aSeats = Object.values((stored["axs:Z4khGgAAAABaN9uxAgAAAADY"] || {}).seats || {});
  check("three resale seats stored", aSeats.length === 3, String(aSeats.length));
  const wc = aSeats.find((x) => x.seat === "4");
  const comp = aSeats.find((x) => x.seat === "5");
  const plain = aSeats.find((x) => x.seat === "6");
  check("a wheelchair seatType is flagged", !!wc && wc.accessible === true);
  check("a companion seatType is flagged too", !!comp && comp.accessible === true);
  check("and the ordinary resale seat beside them is not",
    !!plain && plain.accessible === false);

  out("");
  out("--- price levels survive a worker restart ---");
  // The price payload arrives once on load; offer/search is polled every
  // minute and the worker sleeps in between. Holding the levels only in memory
  // made a stored event un-price itself: "629 seats" then "0 seats, 629 with
  // no price" a minute later.
  await ctx.axsIndexVeritixPrices(TOKEN, PRICE);
  const levelGame = stored["axs:" + TOKEN] || {};
  check("the levels are written to the game", !!levelGame.axsPriceLevels,
    JSON.stringify(Object.keys(levelGame.axsPriceLevels || {})));
  check("keyed by offer, then level, all in",
    (levelGame.axsPriceLevels["45517907"] || {})["6591"] === 82.31,
    JSON.stringify(levelGame.axsPriceLevels["45517907"]));
  // And read back in: this is what makes a restart survivable.
  const saveSrc = extractFn(bg, "saveAxsVeritixSeats");
  check("and read back when seats arrive", /games\[gameKey\]\.axsPriceLevels/.test(saveSrc));
  check("the live map wins over the stored copy",
    /Object\.assign\(\{\}, storedPrices\[offerID\], live\[offerID\]\)/.test(saveSrc));
  // An event that prices its offers directly stores no levels, and says so
  // rather than looking like a failure. The Geese payload is exactly this:
  // 28 offers, every priceLevels array empty.
  await ctx.axsIndexVeritixPrices("Z4khGgAAAABaN9uxAgAAAADX", {
    currency: "USD", fees: [], taxes: [],
    offerPrices: [{ offerID: "45210423", offerName: "Geese",
      zonePrices: [{ productID: "45208465", zoneID: 1, priceLevels: [], priceTypes: [] }],
      fees: [] }],
  });
  check("an event with no levels is reported",
    logs.some((l) => /this event prices its offers directly instead/.test(l)),
    logs.filter((l) => /price level\(s\)/.test(l)).pop());

  out("");
  out("--- a general admission event ---");
  // Read off a live GA onsale (The Truman, 2026-11-18): offer/search returned
  // 1090 items in ONE section called "General Admission", every one of them
  // carrying isGASection true, a rowLabel and a number. Those last two are
  // meaningless on a GA ticket — there is no row 2 seat 202 to go and sit in
  // — and keeping them would have drawn 1090 specific seats.
  const GA_TOKEN = "ywUNgAAAACD0vWFAAAAAADBvwDDEFFRyBQcmVzZW50cwDw";
  const GA = {
    offers: [
      { category: "standard", offerID: "45517907", items: [
        item(2, "General Admission", 2, "2", "202", 6591, "Open", { isGASection: true }),
        item(2, "General Admission", 2, "2", "203", 6591, "Open", { isGASection: true }),
        // A reserved seat in the same payload, to prove only GA is blanked.
        item(9, "402", 80, "C", "14", 6593, "Open"),
      ] },
    ],
  };
  // The levels have to be indexed under this token too, or every item is
  // dropped for having no price and the assertions below pass on an empty
  // list — which is exactly what the bug looked like in the first place.
  await ctx.axsIndexVeritixPrices(GA_TOKEN, PRICE);
  await ctx.saveAxsVeritixSeats(GA_TOKEN, GA, 4, "axs", INFO);
  const gaGame = stored["axs:" + GA_TOKEN] || {};
  const gaSeats = Object.values(gaGame.seats || {});
  const ga = gaSeats.filter((x) => x.block === "General Admission");
  const reserved = gaSeats.filter((x) => x.block === "402");

  // One record for the section, not one per admission: the items are
  // indistinguishable, and keying them on section + row + number collided so
  // that 1090 of them were stored as a single seat.
  check("the section is one counted record", ga.length === 1, String(ga.length));
  check("and the count is the number of admissions", ga[0] && ga[0].count === 2,
    ga[0] && String(ga[0].count));
  // What the popup actually draws: the count expanded back into rows.
  check("it expands to that many rows",
    ctx.expandSeatCounts(ga).length === 2, String(ctx.expandSeatCounts(ga).length));
  // Blank on both counts, which is what makes the popup collapse them into
  // "N available · seats not numbered" rather than listing them one by one.
  check("no seat number is kept", ga.every((x) => x.seat === ""),
    ga.map((x) => JSON.stringify(x.seat)).join(","));
  check("and no row", ga.every((x) => x.row === ""),
    ga.map((x) => JSON.stringify(x.row)).join(","));
  check("they say what they are",
    ga.every((x) => x.attributes.indexOf("general admission") !== -1),
    ga.map((x) => x.attributes.join("|")).join(" / "));
  check("they still carry a price", ga.every((x) => x.price > 0));
  // The GA section and the reserved seat, and nothing else.
  check("two records in all", Object.keys(gaGame.seats).length === 2,
    Object.keys(gaGame.seats).length + " key(s)");
  // The log has to report tickets, not stored records, or a counted section
  // reads as one seat there too — which is how this was reported.
  // Anchored on the marker, not on a seat total: the resale fixture above
  // also logs "3 seats from" and a plain find picks that one up.
  const gaLine = logs.find((l) => /general admission is counted, not listed/.test(l)) || "";
  check("the log says the records were counted", !!gaLine,
    logs.filter((l) => /AXS Veritix: \d+ seats from/.test(l)).slice(-1)[0]);
  // 2 admissions + 1 reserved seat = 3 tickets held in 2 records.
  check("and counts tickets, not records",
    /3 seats from .*\(2 stored record\(s\)/.test(gaLine), gaLine);

  check("a reserved seat in the same payload keeps its row",
    reserved.length === 1 && reserved[0].row === "C" && reserved[0].seat === "14",
    reserved.length ? reserved[0].row + "/" + reserved[0].seat : "missing");
  check("and is not labelled general admission",
    reserved.length === 1 && reserved[0].attributes.indexOf("general admission") === -1);

  out("");
  out("--- the venue reaches the game ---");
  // Seen on a live GA event at The Truman: the dashboard logged "No venue on
  // this event — using the section heuristic" while start-flow was carrying
  // onsaleInformation.venues[0].name = "The Truman" all along. The dispatch
  // was reading the token with axsOnsaleToken(), which looks for an `onsaleId`
  // QUERY parameter that a /veritix/start-flow/v1/<token> url does not have.
  // It returned "", axsIndexEvent() gave up at its guard, and every Veritix
  // event was tiered by guesswork instead of by its venue's seating map.
  const SF = "https://unifiedapicommerce-us.axs.com/veritix/start-flow/v1/" + RAW;
  check("start-flow is read with the Veritix token",
    /axsIndexEvent\(axsVeritixToken\(url\)/.test(bg));
  check("which the onsale reader cannot produce from that url",
    eval("(" + down(extractFn(bg, "axsOnsaleToken")) + ")")(SF) === "");
  // It has to be the SAME id the seats are stored under, or the venue lands on
  // a game nothing else writes to.
  check("and it matches the inventory key", tokenOf(SF) === tokenOf(SEARCH_URL),
    tokenOf(SF) + " vs " + tokenOf(SEARCH_URL));

  out("");
  out("--- found from the shop page too ---");
  // The bug a team hit on 2026-11-30, with nothing wrong in their logs. AXS
  // routes shop.axs.com -> tix.axs.com. Seats are keyed on the Veritix token,
  // which only ever appears in a tix.axs.com PATH, so a dashboard opened while
  // the tab was still on shop.axs.com looked up a key nothing had written and
  // showed an empty event. The capture had worked perfectly.
  const PAGE_ID = "9198673398779218";
  await ctx.saveAxsVeritixSeats(TOKEN, SEARCH, 1, "axs", INFO, PAGE_ID);
  check("the page id is stored beside the seats",
    stored["axs:" + TOKEN].axsPageId === PAGE_ID,
    String(stored["axs:" + TOKEN].axsPageId));
  check("and it is carried from the page",
    /axsPageId: isAxs \? axsPageEventId\(\)/.test(inj));
  check("relayed by the content script",
    /axsPageId: event\.data\.axsPageId/.test(
      fs.readFileSync(EXT + "content.js", "utf8")));
  check("and threaded into the parser",
    /saveAxsVeritixSeats\(token, body, tabId, site, eventInfo, axsPageId\)/.test(bg));

  // The popup's fallback, exercised against the games it would really see.
  check("the popup has the fallback at all", /games\[k\]\.axsPageId/.test(popup));
  const findByPageId = (games, axsEventId) => Object.keys(games).find(
    (k) => k.indexOf("axs:") === 0 && games[k] && games[k].axsPageId &&
      String(games[k].axsPageId) === String(axsEventId));
  check("the shop page resolves to the token key",
    findByPageId(stored, PAGE_ID) === "axs:" + TOKEN,
    String(findByPageId(stored, PAGE_ID)));
  // It must not become a second way to match the WRONG event.
  check("a different page id matches nothing",
    findByPageId(stored, "1111111111111111") === undefined);
  check("and a game with no page id is never matched by an empty one",
    findByPageId({ "axs:other": { seats: {} } }, "") === undefined);

  out("--- the show's date, from start-flow ---");
  // Verbatim from the Hot Wheels Stunt Show onsale, 2027-02-27.
  const onsale = (events) => ({ onsaleInformation: { events,
    venues: [{ name: "Pechanga Arena San Diego" }],
    groups: [{ products: [{ description: "Hot Wheels Stunt Show Admissions" }] }] } });
  const NOON = { eventID: 2122, date: "2027-02-27 12:00:00", endDate: "2027-02-27 15:00:00" };
  const DT = "gymBMwAAAACqZJ82AwAAAABY";
  const dateOf = (t) => vm.runInContext("axsEvents", ctx)[t].date;
  ctx.axsIndexEvent(DT, onsale([NOON]));
  check("date and showtime are read", dateOf(DT) === "27-02-2027 - 12:00", String(dateOf(DT)));
  ctx.axsIndexEvent(DT + "2", onsale([NOON, { eventID: 2167, date: "2027-02-27 19:00:00" }]));
  check("two events on one onsale give no date", dateOf(DT + "2") === null);
  ctx.axsIndexEventInfo(DT + "3", { name: "x", localDate: "2027-03-01T18:00:00" });
  ctx.axsIndexEvent(DT + "3", onsale([NOON]));
  check("eventinfo's date still wins", dateOf(DT + "3") === "01-03-2027 - 18:00");

  out("--- old events make room for a large show ---");
  const mkGame = (n, at) => {
    const s = {};
    for (let i = 0; i < n; i++) s["k" + i] = 1;
    return { seats: s, lastScanned: at };
  };
  const drop = (g, key, mg, ms) => ctx.gamesToDrop(g, key, mg, ms).sort().join();
  check("the oldest go once the seat cap is passed",
    drop({ a: mkGame(50, 1), b: mkGame(50, 2), c: mkGame(50, 3), me: mkGame(0) }, "me", 8, 100) === "a");
  check("and once the event cap is", drop({ a: mkGame(1, 1), b: mkGame(1, 2), c: mkGame(1, 3), me: mkGame(0) },
    "me", 3, 100) === "a");
  check("the event being written is never dropped",
    drop({ me: mkGame(500, 1), b: mkGame(50, 2) }, "me", 8, 100) === "");
  // The reported case, on the free tier, through the real dispatch: the price
  // payload stores the event first, and that used to skip the clean-up.
  const realGet = ctx.chrome.storage.local.get;
  ctx.chrome.storage.local.get = (k, cb) => {
    const v = { games: stored, license: { level: 0 } };
    if (typeof k === "function") k(v); else if (cb) cb(v);
    return Promise.resolve(v);
  };
  const before = stored;
  stored = {};
  for (let i = 0; i < 19; i++) stored["axs:old" + i] = mkGame(4000, i + 1);
  stored["axs:" + TOKEN] = { match: null, seats: {}, availability: null };
  await ctx.enforceGameLimit("axs:" + TOKEN);
  check("free tier: 19 stored arena shows are cut to the newest 5",
    Object.keys(stored).length === 6 && !!stored["axs:old18"] && !!stored["axs:old14"] &&
    !stored["axs:old13"] && !!stored["axs:" + TOKEN], Object.keys(stored).join());
  stored = before;
  ctx.chrome.storage.local.get = realGet;
  const mf = JSON.parse(fs.readFileSync(EXT + "manifest.json", "utf8"));
  check("unlimitedStorage is requested", mf.permissions.includes("unlimitedStorage"));
  check("a refused save is logged", /could not save \$\{siteFromUrl/.test(bg));

  out("--- wiring ---");
  check("the inventory family is captured", /"\/veritix\/inventory\/"/.test(inj));
  check("start-flow and pre-flow still are",
    /"\/veritix\/start-flow\/"/.test(inj) && /"\/veritix\/pre-flow\/"/.test(inj));
  check("the dispatch routes offer/search", /offer\\\/search/.test(bg));
  check("and the price payload", /\\\/price\(\\\?\|\$\)/.test(bg));
  check("seats merge through mergeSeats",
    /games\[gameKey\]\.seats = mergeSeats\(games\[gameKey\]\.seats, seats, tabId, gameKey\);/
      .test(extractFn(bg, "saveAxsVeritixSeats")));
  check("the popup prefers the token key", /if \(axsTokenKey && games\[axsTokenKey\]\)/.test(popup));
  // An AXS event that captures nothing is diagnosed from the logs, and the
  // dashboard's Download Logs button sits inside #dashboard, which is hidden
  // in exactly that case. The empty state carries its own.
  const popupHtml = fs.readFileSync(EXT + "popup.html", "utf8");
  const emptyState = popupHtml.slice(popupHtml.indexOf('id="noData"'),
    popupHtml.indexOf('id="dashboard"'));
  check("the empty state can download logs", /id="emptyLogsBtn"/.test(emptyState));
  check("and it is wired", /onClick\("emptyLogsBtn", downloadLogs\);/.test(popup));

  out(fail ? "\n" + fail + " FAILURES" : "\nall passed");
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.log("THREW:", e && e.stack); process.exit(1); });
