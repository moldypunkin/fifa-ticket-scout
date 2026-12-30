// A Ticketmaster GA section is one record standing for many prices.
//
// On Calvin Harris at Ariat Arena (0C006547F4CBE6F7) the GA floor came back as
// a SINGLE facet: no seat places, `count: 150`, and 68 resale offers on it
// priced between $666.61 and $1,788.75. The parser stored that as one record
// priced `Math.max` of the offers, so the dashboard read "GAFLR, 150,
// $1,788.75" -- the one price in the section nobody could buy at, with 67
// cheaper listings underneath it. The log said so at the time and was right:
//
//   1 facet(s) carry offers at DIFFERENT prices -- the dearest is used, so a
//   seat sold under a cheaper offer will read high. e.g. 68 offers 666.61-1788.75
//
// The count itself was never ours: "GAFLR x150" is `facet.count` as published.
// Only the price was wrong.
//
// So a count-only facet now stores the CHEAPEST offer as `price` -- the figure
// that reaches the CSV and TicketPortal, and the only end of the range that is
// a real listing -- plus priceMin/priceMax so the span survives. Facets that
// publish their seat places are untouched: each seat there carries the one
// price it sells at.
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

const ga = (section, count, offers) => ({
  available: true, inventoryTypes: ["resale"], offerTypes: ["thirdparty"],
  offers, seating: "general", section, count, places: [],
});

const BODY = {
  facets: [
    // The GA floor, shortened: three offers standing in for the 68, keeping
    // both real ends of the published range.
    ga("GAFLR", 150, ["o-ga-lo", "o-ga-mid", "o-ga-hi"]),
    // Offers that all agree, so there is no range to report.
    ga("GAPIT", 20, ["o-pit-a", "o-pit-b"]),
    // A GA facet selling both: the VIP package must set neither end.
    ga("GAVIP", 8, ["o-mixed-std", "o-mixed-vip"]),
    // Seat places published, and two offers that disagree. This facet stores
    // one record per seat, so it keeps the existing dearest-offer behaviour
    // and carries no range at all.
    // Base32 of "217:5:1" and "217:5:2", the encoding decodePlaceId expects.
    { available: true, inventoryTypes: ["standard"], offers: ["o-pl-lo", "o-pl-hi"],
      section: "217", places: ["GIYTOORVHIYQ", "GIYTOORVHIZA"] },
  ],
  // `prices: {}` is for the harness: down-levelling `?.` for node 12 turns
  // `o?.prices?.total` into `o.prices.total`, which throws without it.
  _embedded: {
    offer: [
      { offerId: "o-ga-lo", totalPrice: 666.61, currency: "USD", prices: {} },
      { offerId: "o-ga-mid", totalPrice: 912.40, currency: "USD", prices: {} },
      { offerId: "o-ga-hi", totalPrice: 1788.75, currency: "USD", prices: {} },
      { offerId: "o-pit-a", totalPrice: 321.98, currency: "USD", prices: {} },
      { offerId: "o-pit-b", totalPrice: 321.98, currency: "USD", prices: {} },
      { offerId: "o-mixed-std", name: "Standard Admission", totalPrice: 150, currency: "USD", prices: {} },
      { offerId: "o-mixed-vip", name: "VIP Package", totalPrice: 2400, currency: "USD", prices: {} },
      { offerId: "o-pl-lo", totalPrice: 270, currency: "USD", prices: {} },
      { offerId: "o-pl-hi", totalPrice: 480, currency: "USD", prices: {} },
    ],
  },
};

const EVENT = "0C006547F4CBE6F7";
const INFO = { name: "Calvin Harris - North America Tour", date: "24-04-2027 - 20:00",
               venue: "Ariat Arena" };

ctx.saveTicketmasterSeats(EVENT, BODY, 1, "ticketmaster", INFO).then(() => {
  const game = stored["ticketmaster:" + EVENT] || {};
  const records = Object.values(game.seats || {});
  const one = (sec) => records.filter((s) => s.block === sec)[0];
  const rows = ctx.expandSeatCounts(records);
  const rowsIn = (sec) => rows.filter((s) => s.block === sec);

  out("--- the GA floor that read $1,788.75 ---");
  check("stored as one record", records.filter((s) => s.block === "GAFLR").length === 1,
    String(records.filter((s) => s.block === "GAFLR").length));
  check("carrying Ticketmaster's own count of 150", one("GAFLR").count === 150,
    String(one("GAFLR").count));
  check("and expanding back to 150 rows", rowsIn("GAFLR").length === 150,
    String(rowsIn("GAFLR").length));
  // The whole point: the figure the CSV and TicketPortal receive.
  check("priced at the cheapest offer, $666.61", one("GAFLR").price === 666610,
    String(one("GAFLR").price));
  check("NOT at the dearest, $1,788.75", one("GAFLR").price !== 1788750,
    String(one("GAFLR").price));

  out("");
  out("--- but the span is not thrown away ---");
  check("priceMin is the bottom", one("GAFLR").priceMin === 666610,
    String(one("GAFLR").priceMin));
  check("priceMax is the top", one("GAFLR").priceMax === 1788750,
    String(one("GAFLR").priceMax));
  check("and every expanded row carries both",
    rowsIn("GAFLR").every((s) => s.priceMin === 666610 && s.priceMax === 1788750));

  out("");
  out("--- offers that agree report no range ---");
  check("min and max are the one price",
    one("GAPIT").priceMin === 321980 && one("GAPIT").priceMax === 321980,
    `${one("GAPIT").priceMin},${one("GAPIT").priceMax}`);

  out("");
  out("--- a VIP package sets neither end ---");
  // Excluded from the candidates before the range is taken, exactly as it is
  // excluded from the price: otherwise a $2,400 package would become the top
  // of a section selling at $150.
  check("the standard offer is both ends",
    one("GAVIP").priceMin === 150000 && one("GAVIP").priceMax === 150000,
    `${one("GAVIP").priceMin},${one("GAVIP").priceMax}`);

  out("");
  out("--- seats with places are untouched ---");
  check("both seats stored", rowsIn("217").length === 2, String(rowsIn("217").length));
  // Unchanged on purpose. Each of these is ONE seat with one price, so there
  // is no range to carry, and the dearest-offer rule still decides it.
  check("still priced at the dearest offer, $480",
    rowsIn("217").every((s) => s.price === 480000),
    rowsIn("217").map((s) => s.price).join(","));
  check("and carry no range at all",
    rowsIn("217").every((s) => s.priceMin === undefined && s.priceMax === undefined));

  out("");
  out("--- the scan still says the offers disagreed ---");
  const spread = logs.find((l) => /carry offers at DIFFERENT prices/.test(l)) || "";
  check("the spread is logged", /offers 666\.61-1788\.75/.test(spread), spread);
  check("and says which end each kind of facet takes",
    /placed seats take the dearest/.test(spread) && /GA sections take the cheapest/.test(spread), spread);

  out("");
  out("--- the block table reports the real range ---");
  // renderBlockTable is the one screen that shows a cheapest AND a dearest per
  // section, so it is where a flat GA price was visibly wrong: it printed
  // $1,788.75 in both columns. Run the shipped source against a stub DOM.
  const popup = fs.readFileSync(EXT + "popup.js", "utf8");
  let html = "";
  const pctx = {
    console, Math, Object, String, Number, Array, JSON, Infinity,
    // Plain dollars, so these assertions are about the range and not the
    // per-site fee model centsToUSD applies on top of it.
    centsToUSD: (c) => c / 1000,
    formatPrice: (n) => n.toFixed(2),
    escapeHtml: (s) => String(s),
    document: {
      querySelector: () => ({ set innerHTML(v) { html = v; }, get innerHTML() { return html; } }),
    },
  };
  pctx.self = pctx; pctx.globalThis = pctx;
  vm.createContext(pctx);
  vm.runInContext(down(extractFn(popup, "renderBlockTable")), pctx, { filename: "renderBlockTable" });
  pctx.renderBlockTable(rows);

  const gaRow = html.split("<tr>").find((r) => /GAFLR/.test(r)) || "";
  check("the cheapest column is $666.61", /\$666\.61/.test(gaRow), gaRow.replace(/\s+/g, " "));
  check("the dearest column is $1788.75", /\$1788\.75/.test(gaRow), gaRow.replace(/\s+/g, " "));
  check("and the count is still 150", /<td class="num">150<\/td>/.test(gaRow),
    gaRow.replace(/\s+/g, " "));

  const plRow = html.split("<tr>").find((r) => />217</.test(r)) || "";
  check("a placed section still reads flat at its one price",
    (plRow.match(/\$480\.00/g) || []).length === 2, plRow.replace(/\s+/g, " "));

  out("");
  out("--- and the deals tab says so where it is acted on ---");
  // Scoring a GA line off the cheapest of 68 listings makes it rank better
  // than it deserves, so the caveat carries the top of the range. Without it
  // the range would live only on a screen nobody buys from.
  const caveats = fs.readFileSync(EXT + "popup.js", "utf8");
  const fn = extractFn(caveats, "dealCaveats");
  const dctx = { Array, String, Object, Number, Math,
    formatPrice: (n) => n.toFixed(2), centsToUSD: (c) => c / 1000 };
  dctx.self = dctx; dctx.globalThis = dctx;
  vm.createContext(dctx);
  vm.runInContext(down(fn), dctx, { filename: "dealCaveats" });

  const gaCluster = { seats: [one("GAFLR")], row: "", count: 150, together: 1 };
  check("a GA deal is marked as the cheapest of a range",
    dctx.dealCaveats(gaCluster).some((c) => /cheapest of a section running to \$1788\.75/.test(c)),
    dctx.dealCaveats(gaCluster).join(" | "));
  // Flat inventory must not pick up a caveat it has no reason to carry.
  const flat = { seats: [rowsIn("217")[0]], row: "5", count: 1, together: 1 };
  check("and an ordinary seat is not",
    !dctx.dealCaveats(flat).some((c) => /cheapest of a section/.test(c)),
    dctx.dealCaveats(flat).join(" | "));
  check("nor is a GA section whose offers agreed",
    !dctx.dealCaveats({ seats: [one("GAPIT")], row: "", count: 20, together: 1 })
      .some((c) => /cheapest of a section/.test(c)),
    dctx.dealCaveats({ seats: [one("GAPIT")], row: "", count: 20, together: 1 }).join(" | "));

  out("");
  out(fail ? `${fail} FAILURES` : "all passed");
  process.exitCode = fail ? 1 : 0;
});
