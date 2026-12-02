// Ticketmaster VIP packages, left out of the dashboard.
//
// They are non-transferable, so they are not inventory anyone trading tickets
// can act on — the same reason parking is excluded. What is pinned here is
// mostly the ways this could go WRONG, because a filter that drops too much
// looks exactly like a scan that captured too little.
const fs = require("fs");
const vm = require("vm");
const EXT = require("./ext-dir");
const extractFn = require("./extract-fn");

const down = (s) => s.replace(/\?\.\[/g, "[").replace(/\?\.\(/g, "(")
  .replace(/(\w|\)|\])\?\./g, "$1.").replace(/ \?\? /g, " || ");

let fail = 0;
const out = console.log;
const check = (l, c, d) => { if (!c) fail++; out(`${c ? "ok  " : "FAIL"} ${l}${d ? " - " + d : ""}`); };

const bgSrc = fs.readFileSync(EXT + "background.js", "utf8");

// ─── the matcher on its own ─────────────────────────────────────────────────
const isVip = eval("(" + down(extractFn(bgSrc, "tmOfferIsVip")) + ")");
global.TM_VIP_NAME = eval(bgSrc.match(/const TM_VIP_NAME = (\/.*?\/i);/)[1]);

out("--- what counts as VIP ---");
check("a VIP package", isVip({ name: "VIP Package" }));
check("VIP in the middle of a name", isVip({ name: "Hot Seat VIP Experience" }));
check("lowercase", isVip({ name: "vip lounge" }));
check("from the description when the name is empty",
  isVip({ name: "", description: "VIP Meet & Greet" }));
check("nothing at all is not VIP", isVip({}) === false);
check("null is not VIP", isVip(null) === false);

out("");
out("--- what must NOT be swept up ---");
// The real names seen on live events. Dropping any of these would lose
// ordinary transferable seats, which is the worse failure of the two.
for (const n of ["Standard Admission", "Amex Reserved Tickets®",
                 "2 for 1 Tickets Offer", "Official Platinum",
                 "Premium Seating", "Suite 12", "Hospitality Lounge",
                 "Resale Ticket"]) {
  check(`"${n}" is kept`, isVip({ name: n }) === false);
}
// \bVIP\b, not a substring: these are different words.
check('"VIPER" is kept', isVip({ name: "VIPER Pit" }) === false);
check('"invip" is kept', isVip({ name: "invip" }) === false);

// ─── end to end through the parser ──────────────────────────────────────────

let stored = null;
const logs = [];
function loadBackground() {
  const noop = () => {};
  const listener = { addListener: noop, removeListener: noop };
  const ctx = {
    console: { log: (...a) => logs.push(a.join(" ")), warn: noop, error: noop },
    setTimeout: () => 1, clearTimeout: noop, setInterval: () => 1, clearInterval: noop,
    URL, URLSearchParams, JSON, Math, Date, Promise, RegExp, Object, Array, String,
    Number, Boolean, Error, TypeError, isFinite, isNaN, parseInt, parseFloat, Set, Map,
    WeakMap, encodeURIComponent, decodeURIComponent, Uint8Array, ArrayBuffer,
    TextEncoder: function () { this.encode = () => new Uint8Array(0); },
    fetch: () => Promise.resolve({ ok: true, json: () => Promise.resolve({}), text: () => Promise.resolve("") }),
    crypto: { subtle: { digest: () => Promise.resolve(new ArrayBuffer(32)) }, getRandomValues: (x) => x },
    location: { href: "chrome-extension://test/background.js" },
  };
  ctx.chrome = {
    runtime: { id: "t", lastError: null, onMessage: listener, onInstalled: listener,
               onStartup: listener, sendMessage: noop, getURL: (x) => x,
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
    for (const f of files) {
      vm.runInContext(down(fs.readFileSync(EXT + f, "utf8")), ctx, { filename: f });
    }
  };
  vm.createContext(ctx);
  vm.runInContext(down(fs.readFileSync(EXT + "background.js", "utf8")), ctx,
    { filename: "background.js" });
  return ctx;
}

const ctx = loadBackground();
const EVENT = "0400653CE0E2CC77";
const INFO = { name: "The Red Clay Strays", date: "28-01-2027", venue: "Allstate Arena" };

// Base32 of "<section>:<row>:<seat>", the encoding decodePlaceId expects. The
// SECTION in the place id is what becomes the block — facet.section is only a
// fallback for listings that publish no places — so each facet needs its own.
const b32 = (text) => {
  const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const ch of text) bits += ch.charCodeAt(0).toString(2).padStart(8, "0");
  let outp = "";
  for (let i = 0; i < bits.length; i += 5) {
    outp += A[parseInt(bits.slice(i, i + 5).padEnd(5, "0"), 2)];
  }
  return outp;
};
const placesIn = (section) => [b32(section + ":10:1"), b32(section + ":10:2")];

const BODY = {
  facets: [
    // Ordinary seats: kept.
    { available: true, inventoryTypes: ["standard"], offers: ["o-std"],
      section: "201", places: placesIn("201") },
    // VIP only: dropped.
    { available: true, inventoryTypes: ["standard"], offers: ["o-vip"],
      section: "VIPBOX", places: placesIn("VIPBOX") },
    // VIP only with no places, published as a count: dropped, and the count
    // is what gets reported.
    { available: true, inventoryTypes: ["standard"], offers: ["o-vip"],
      section: "VIPPIT", count: 40, places: [] },
    // MIXED: a VIP offer beside an ordinary one. The seats are real and must
    // survive — and the $500 VIP offer must not price them.
    { available: true, inventoryTypes: ["standard"], offers: ["o-std2", "o-vip2"],
      section: "118", places: placesIn("118") },
  ],
  _embedded: {
    offer: [
      { offerId: "o-std", name: "Standard Admission", totalPrice: 63.87, currency: "USD", prices: {} },
      { offerId: "o-vip", name: "VIP Package", totalPrice: 450, currency: "USD", prices: {} },
      { offerId: "o-std2", name: "Standard Admission", totalPrice: 100, currency: "USD", prices: {} },
      { offerId: "o-vip2", name: "VIP Hot Seat", totalPrice: 500, currency: "USD", prices: {} },
    ],
  },
};

ctx.saveTicketmasterSeats(EVENT, BODY, 1, "ticketmaster", INFO).then(() => {
  const seats = Object.values(stored["ticketmaster:" + EVENT].seats || {});
  const inSection = (s) => seats.filter((x) => x.block === s);

  out("");
  out("--- through the parser ---");
  check("ordinary seats are kept", inSection("201").length === 2,
    String(inSection("201").length));
  check("a VIP-only listing is dropped", inSection("VIPBOX").length === 0,
    String(inSection("VIPBOX").length));
  check("and a VIP-only one with just a count", inSection("VIPPIT").length === 0,
    String(inSection("VIPPIT").length));

  out("");
  out("--- a facet selling BOTH must keep its seats ---");
  // The case where over-filtering would quietly lose real inventory.
  check("the mixed facet survives", inSection("118").length === 2,
    String(inSection("118").length));
  // Prices here are all-in and the dearest wins, so without excluding the VIP
  // offer from the candidates a $100 seat would be priced at $500.
  check("and the VIP offer does not set its price",
    inSection("118").every((x) => x.price === 100000),
    inSection("118").map((x) => x.price).join(","));

  out("");
  out("--- it says what it dropped ---");
  const line = logs.find((l) => /VIP listing\(s\) excluded/.test(l)) || "";
  check("the count of listings", /2 VIP listing\(s\) excluded/.test(line), line);
  check("the tickets behind the one that published a count",
    /40 ticket\(s\) where a count was published/.test(line), line);
  // Naming them is what makes a wrong match visible instead of silent.
  check("and the offer names responsible",
    /VIP Package/.test(line), line);

  out("");
  out("--- and what it had to work with ---");
  // The line to read when a VIP package was NOT caught: one narrow pattern,
  // and this says every name on the event.
  const names = logs.find((l) => /Ticketmaster offer names/.test(l)) || "";
  check("every distinct offer name is logged", /Standard Admission/.test(names)
    && /VIP Package/.test(names), names);
  check("with how many offers carry each", /Standard Admission×2/.test(names), names);

  out(fail ? "\n" + fail + " FAILURES" : "\nall passed");
  process.exit(fail ? 1 : 0);
}).catch((e) => { console.log("THREW:", e && e.stack); process.exit(1); });
