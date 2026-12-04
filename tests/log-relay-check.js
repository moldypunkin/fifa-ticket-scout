// Every adapter's log tag reaches Download Logs.
//
// injected.js patches console.log and forwards only lines carrying one of our
// own prefixes — the host page is far too chatty to relay wholesale. The list
// was hand-kept and had drifted four adapters behind: GT, VS, OL and STAR
// were all missing, so Gametime, Vivid Seats, On Location and Starlight wrote
// to the page console and nothing reached the downloaded log.
//
// That is the worst place for a gap. The log is what distinguishes "the
// adapter never ran" from "it ran and found nothing", and for those four it
// always looked like the first. A Starlight page that produced no lines at
// all was read as the extension failing to inject.
const fs = require("fs");
const EXT = require("./ext-dir");

let fail = 0;
const out = console.log;
const check = (l, c, d) => { if (!c) fail++; out(`${c ? "ok  " : "FAIL"} ${l}${d ? " - " + d : ""}`); };

const inj = fs.readFileSync(EXT + "injected.js", "utf8");

// The tag list, and the prefixes it expands to.
const tags = eval(inj.match(/const SITE_LOG_TAGS = (\[[\s\S]*?\]);/)[1]);
const prefixes = ["[FIFA Ticket Scout]", "[FIFA]"].concat(
  tags.map((t) => `[${t}]`), tags.map((t) => `[${t}-PROBE]`));

out("--- every adapter's tag is relayed ---");
// The tag each adapter actually logs with, read from the adapter itself so
// this cannot pass by agreeing with a stale copy of the list.
const adapters = fs.readdirSync(EXT).filter((f) => /-adapter\.js$/.test(f));
check("adapters found", adapters.length >= 12, String(adapters.length));

for (const file of adapters) {
  const src = fs.readFileSync(EXT + file, "utf8");
  // The prefix its own console.log lines carry, e.g. console.log("[STAR] …").
  const m = src.match(/console\.log\(\s*[`'"]\[([A-Z][A-Z0-9]{0,6})\]/);
  if (!m) {
    // ticketmaster-adapter logs through the shared "[TM]" helper rather than a
    // literal, so a miss here is not automatically a failure — but say so.
    out(`     (${file}: no literal tag found, skipped)`);
    continue;
  }
  const tag = m[1];
  const relayedTag = prefixes.indexOf(`[${tag}]`) !== -1;
  check(`${file} logs as [${tag}] and it is relayed`, relayedTag,
    relayedTag ? "" : `[${tag}] is missing from LOG_PREFIXES`);
}

out("");
out("--- the four that were missing ---");
// Named individually: these are the ones the drift actually cost, and a
// regression on any of them would be invisible in exactly the same way.
for (const t of ["GT", "VS", "OL", "STAR"]) {
  check(`[${t}] is relayed`, prefixes.indexOf(`[${t}]`) !== -1);
  check(`[${t}-PROBE] is relayed`, prefixes.indexOf(`[${t}-PROBE]`) !== -1);
}

out("");
out("--- the ones that always worked still do ---");
for (const t of ["TM", "SG", "SH", "EV", "TP", "AXS", "GOT", "TFL", "REH"]) {
  check(`[${t}] is relayed`, prefixes.indexOf(`[${t}]`) !== -1);
}
check("the extension's own lines are relayed",
  prefixes.indexOf("[FIFA Ticket Scout]") !== -1);

out("");
out("--- and the page's own logging is not ---");
// The reason this is an allowlist at all: Ticketmaster alone would blow out
// the 1000-line buffer in seconds.
const relayed = (msg) => prefixes.some((p) => msg.startsWith(p));
check("a bare page log is dropped", !relayed("Some vendor script says hello"));
check("a lookalike is dropped", !relayed("[ANALYTICS] page event"));
check("a tag mid-line is dropped", !relayed("vendor [AXS] mention"));

out(fail ? "\n" + fail + " FAILURES" : "\nall passed");
process.exit(fail ? 1 : 0);
