// Pricing list reader (v3.12.0). What this suite holds:
//   1. the AI Pricer's events table is read by HEADER, so hidden or moved columns do not shift values;
//   2. the reader only reads: no click, no form, no tab opened, nothing stored;
//   3. rows go from platform.anytickets.tech to the portal only (background checks the sender, the bridge
//      passes on only this extension's own message).
const fs = require("fs");
const EXT = require("./ext-dir");
const src = fs.readFileSync(EXT + "pricing-read.js", "utf8");
const bg = fs.readFileSync(EXT + "background.js", "utf8");
const bridge = fs.readFileSync(EXT + "portal-bridge.js", "utf8");
const mf = JSON.parse(fs.readFileSync(EXT + "manifest.json", "utf8"));

let fail = 0;
const out = console.log;
const check = (l, c, d) => { if (!c) fail++; out(`${c ? "ok  " : "FAIL"} ${l}${d !== undefined ? " - " + d : ""}`); };

// The IIFE returns at once with no document, so this loads only the pure helpers.
const api = new Function(src + "\nreturn { pcNum, pcDate, pcShowing, pcIso, pcRowsFromTable };")();

out("--- values ---");
check("money", api.pcNum("$5,030") === 5030 && api.pcNum("$0") === 0);
check("percent and negative", api.pcNum("66.7%") === 66.7 && api.pcNum("-12.5%") === -12.5);
check("dash is empty", api.pcNum("—") === null && api.pcNum("") === null && api.pcNum(null) === null);
check("date + time", JSON.stringify(api.pcDate("Jan 1, 2027, 11:00 AM")) === '{"date":"2027-01-01","time":"11:00 AM"}');
check("date, evening", JSON.stringify(api.pcDate("Dec 31, 2026, 8:00 PM")) === '{"date":"2026-12-31","time":"8:00 PM"}');
check("no date", api.pcDate("TBD").date === null && api.pcDate("TBD").time === "");
check("showing range", JSON.stringify(api.pcShowing("Showing 1–30 of 30")) === '{"from":1,"to":30,"total":30}');
check("showing page 2", JSON.stringify(api.pcShowing("Rows per page Showing 26–30 of 30")) === '{"from":26,"to":30,"total":30}');
check("showing big count", api.pcShowing("Showing 1–200 of 1,204").total === 1204);
check("showing missing", api.pcShowing("nothing here") === null);
check("iso title", api.pcIso("2026-12-31T17:00:27.457Z") === "2026-12-31T17:00:27.457Z" && api.pcIso("1h ago") === null);

out("\n--- a table shaped like the live one (2026-12-31, numbers made up) ---");
const headers = ["", "Event", "Auto", "Method", "Priced", "Need you", "Venue", "Date", "Days Out", "Inventory", "Sold %", "MKT",
  "Margin", "DOH", "Remain Sell", "Total Sold", "Price Realization", "Last sale", "Flags"];
const c = (text, titles) => ({ text: text.replace(/\n/g, " "), lines: text.split("\n"), titles: titles || [] });
const rowA = { id: "827123", cells: [c(""), c("Cotton Bowl: Notre Dame vs. Iowa"), c(""), c("Classic"), c("Auto off"), c("—"),
  c("AT&T Stadium\nArlington, TX"), c("Jan 1, 2027, 11:00 AM"), c("1"), c("12"), c("66.7%\n8 / 12"), c("P18"), c("7.9%"), c("0"),
  c("$5,030"), c("$6,903"), c("70.2%"), c("1h ago", ["2026-12-31T17:00:27.457Z"]), c("high-exposure\nclose-to-event\nlow-margin\nvolatile-market")] };
const rowB = { id: "1558195", cells: [c(""), c("/ 1\nMarcello Hernandez"), c(""), c("Implied"), c("Auto on"), c("2"),
  c("Hard Rock Live\nHollywood, FL"), c("Jan 2, 2027, 8:00 PM"), c("2"), c("112"), c("92.9%\n104 / 112"), c("—"), c("—"), c("19"),
  c("$1,748"), c("$22,661"), c("—"), c("—"), c("thin-comps")] };
const noId = { id: null, cells: rowA.cells };
const rows = api.pcRowsFromTable(headers, [rowA, rowB, noId]);
check("two rows, the one without an event id skipped", rows.length === 2);
const a = rows[0], b = rows[1];
check("site event id", a.siteEventId === "827123" && b.siteEventId === "1558195");
check("event + venue + city", a.event === "Cotton Bowl: Notre Dame vs. Iowa" && a.venue === "AT&T Stadium" && a.city === "Arlington, TX");
check("group marker dropped from the name", b.event === "Marcello Hernandez", b.event);
check("date + time", a.date === "2027-01-01" && a.time === "11:00 AM");
check("numbers", a.daysOut === 1 && a.inventory === 12 && a.margin === 7.9 && a.doh === 0 && a.remainSell === 5030 && a.totalSold === 6903 && a.realization === 70.2);
check("sold % and n / m", a.soldPct === 66.7 && a.soldQty === 8 && a.soldOf === 12);
check("MKT kept as text, dash is empty", a.mkt === "P18" && b.mkt === null);
check("last sale exact time from the title", a.lastSaleAt === "2026-12-31T17:00:27.457Z" && a.lastSaleText === "1h ago");
check("no sale = empty, not zero", b.lastSaleAt === null && b.lastSaleText === null && b.margin === null);
check("flags", JSON.stringify(a.flags) === '["high-exposure","close-to-event","low-margin","volatile-market"]' && JSON.stringify(b.flags) === '["thin-comps"]');
check("method + priced", a.method === "Classic" && a.priced === "Auto off" && b.method === "Implied");

// A hidden column (Priced) and two swapped ones must not shift any value.
const H2 = headers.filter((h) => h !== "Priced");
const swap = (r) => { const cs = r.cells.filter((_, i) => headers[i] !== "Priced"); const iD = H2.indexOf("DOH"), iM = H2.indexOf("Margin");
  const t = cs[iD]; cs[iD] = cs[iM]; cs[iM] = t; return { id: r.id, cells: cs }; };
const H3 = H2.slice(); { const iD = H3.indexOf("DOH"), iM = H3.indexOf("Margin"); H3[iD] = "Margin"; H3[iM] = "DOH"; }
const moved = api.pcRowsFromTable(H3, [swap(rowA)])[0];
check("columns found by header: hidden + moved columns change nothing", moved.margin === 7.9 && moved.doh === 0 && moved.inventory === 12 && moved.priced === null);

out("\n--- reads only, portal only ---");
const code = src.replace(/\/\/[^\n]*/g, "");
check("reader never clicks", !/\.click\s*\(/.test(code) && !/dispatchEvent/.test(code));
check("reader never submits or types", !/\.submit\s*\(/.test(code) && !/\.value\s*=[^=]/.test(code));
check("reader never opens, moves or closes a tab", !/tabs\.(create|update|remove)|window\.open|location\.(href|assign|replace)\s*[=(]/.test(code));
check("reader stores nothing", !/chrome\.storage|localStorage|indexedDB/.test(code));
check("reader does nothing without the #ts-pricing marker", /if \(!nonce\) return;/.test(src));
check("reader acts only on platform.anytickets.tech", /location\.origin !== "https:\/\/platform\.anytickets\.tech"/.test(src));
const cs = mf.content_scripts || [];
const pr = cs.filter((x) => (x.js || []).includes("pricing-read.js"));
check("manifest: the reader runs on platform.anytickets.tech only", pr.length === 1 && JSON.stringify(pr[0].matches) === '["https://platform.anytickets.tech/*"]' && !pr[0].all_frames);
check("manifest: host permission for the site", (mf.host_permissions || []).includes("https://platform.anytickets.tech/*"));
const blk = bg.slice(bg.indexOf("// ==== pricing list — BEGIN"), bg.indexOf("// ==== pricing list — END"));
check("background: block present", blk.length > 100);
check("background: accepts only this extension, from the site", /sender\.id !== chrome\.runtime\.id \|\| origin !== PRICING_ORIGIN/.test(blk));
check("background: sends only to portal tabs", /chrome\.tabs\.query\(\{ url: PRICING_PORTAL_TABS \}/.test(blk) && /PRICING_PORTAL_TABS = "https:\/\/melodic-belekoy-ba321e\.netlify\.app\/\*"/.test(blk));
check("background: stores and logs nothing", !/chrome\.storage|bgLog|console\./.test(blk));
check("bridge: passes on only this extension's own message, not a tab's", /sender\.id !== chrome\.runtime\.id \|\| sender\.tab/.test(bridge));
check("bridge: posts to the portal origin only", /TS_PRICING_RESULT[\s\S]*?\}, PORTAL_ORIGIN\);/.test(bridge));

out(fail ? `\n${fail} FAILED` : "\nall pricing-read checks passed");
process.exit(fail ? 1 : 0);
