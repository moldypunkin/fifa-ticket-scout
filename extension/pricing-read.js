// Pricing list reader (v3.12.0) — runs ONLY on platform.anytickets.tech (manifest: one match).
//
// TicketPortal's Reports -> Pricing checks has a "Fetch list" button. It opens the AI Pricer's events page
// (/pricing/events?noDefault=1&pageSize=200) with "#ts-pricing=<nonce>" on the end. This script does nothing
// on any page without that marker, so browsing the site normally is untouched.
//
// With the marker it waits for the events table to finish loading, reads every row (the site's own event id
// is on each <tr data-event-id>, the exact last-sale time is in a title attribute), fetches further pages if
// the site splits the list, and hands the rows to the background, which passes them to the portal tab. It
// READS ONLY: no click, no form, no navigation. The portal checks the row count against the site's own
// "Showing 1-30 of 30" before trusting the list, so a half-loaded page can never drop events.

// ==== pricing read — BEGIN (pure; tests/pricing-read-check.js runs this block) ====
// "$5,030" -> 5030 · "66.7%" -> 66.7 · "-12.5%" -> -12.5 · "—" / "" -> null
function pcNum(s) {
  const m = String(s == null ? "" : s).replace(/,/g, "").match(/-?\d+(?:\.\d+)?/);
  return m ? Number(m[0]) : null;
}
const PC_MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
// "Jan 1, 2027, 11:00 AM" -> {date:"2027-01-01", time:"11:00 AM"}; no date -> {date:null, time:""}
function pcDate(s) {
  const t = String(s == null ? "" : s);
  const m = t.match(/([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s+(\d{4})/);
  const mo = m ? PC_MONTHS[m[1].toLowerCase()] : 0;
  const date = mo ? m[3] + "-" + String(mo).padStart(2, "0") + "-" + String(m[2]).padStart(2, "0") : null;
  const tm = t.match(/(\d{1,2}):(\d{2})\s*([AP])\.?M/i);
  const time = tm ? Number(tm[1]) + ":" + tm[2] + " " + tm[3].toUpperCase() + "M" : "";
  return { date: date, time: time };
}
// "Showing 1–30 of 30" -> {from:1, to:30, total:30}; "Showing 0 of 0" -> {from:0,to:0,total:0}; else null
function pcShowing(s) {
  const t = String(s == null ? "" : s).replace(/,/g, "");
  let m = t.match(/Showing\s+(\d+)\s*[–—-]\s*(\d+)\s+of\s+(\d+)/i);
  if (m) return { from: Number(m[1]), to: Number(m[2]), total: Number(m[3]) };
  m = t.match(/Showing\s+(\d+)\s+of\s+(\d+)/i);
  if (m) return { from: 0, to: Number(m[1]), total: Number(m[2]) };
  return null;
}
// A valid ISO time from a title attribute (the Last sale cell carries one), else null.
function pcIso(s) {
  const t = String(s == null ? "" : s).trim();
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(t)) return null;
  return isNaN(Date.parse(t)) ? null : t;
}
// The table, already pulled out of the page: headers = the first header row's labels; rows = [{id, cells:[{text,
// lines, titles}]}]. Columns are found by their HEADER, so a column the person hid (Columns 18/22) or moved does
// not shift the rest. Rows without the site's event id are skipped (nothing to key them on).
function pcRowsFromTable(headers, rows) {
  const H = (headers || []).map((h) => String(h == null ? "" : h).trim().toLowerCase());
  const at = (name) => H.indexOf(name);
  const col = { event: at("event"), method: at("method"), priced: at("priced"), venue: at("venue"), date: at("date"),
    daysOut: at("days out"), inventory: at("inventory"), sold: at("sold %"), mkt: at("mkt"), margin: at("margin"),
    doh: at("doh"), remain: at("remain sell"), totalSold: at("total sold"), realization: at("price realization"),
    lastSale: at("last sale"), flags: at("flags") };
  const out = [];
  for (const r of rows || []) {
    const id = String(r && r.id != null ? r.id : "").trim();
    if (!/^\d{1,12}$/.test(id)) continue;
    const cell = (k) => (col[k] >= 0 && r.cells && r.cells[col[k]]) || { text: "", lines: [], titles: [] };
    const lines = (k) => (cell(k).lines || []).map((x) => String(x).trim()).filter(Boolean);
    const text = (k) => String(cell(k).text || "").replace(/\s+/g, " ").trim();
    const blank = (v) => (v === "" || v === "—" || v === "-" ? null : v);
    // The event cell can start with a group marker ("/ 1"); the name is the first line that is more than that.
    const evName = lines("event").filter((l) => !/^[\/\s\d·•]*$/.test(l))[0] || "";
    const venueLines = lines("venue");
    const d = pcDate(text("date"));
    const soldLines = lines("sold");
    const of = (soldLines[1] || "").match(/(\d+)\s*\/\s*(\d+)/);
    const iso = (cell("lastSale").titles || []).map(pcIso).filter(Boolean)[0] || null;
    out.push({
      siteEventId: id, event: evName, venue: venueLines[0] || "", city: venueLines[1] || "",
      date: d.date, time: d.time, method: blank(text("method")), priced: blank(text("priced")),
      daysOut: pcNum(text("daysOut")), inventory: pcNum(text("inventory")),
      soldPct: pcNum(soldLines[0] || ""), soldQty: of ? Number(of[1]) : null, soldOf: of ? Number(of[2]) : null,
      mkt: blank(text("mkt")), margin: pcNum(text("margin")), doh: pcNum(text("doh")),
      remainSell: pcNum(text("remain")), totalSold: pcNum(text("totalSold")), realization: pcNum(text("realization")),
      lastSaleAt: iso, lastSaleText: blank(text("lastSale")),
      flags: lines("flags").map((f) => f.toLowerCase()).filter((f) => /^[a-z0-9][a-z0-9 -]{1,40}$/.test(f)),
    });
  }
  return out;
}
// ==== pricing read — END ====

(function () {
  if (typeof document === "undefined" || typeof location === "undefined") return;
  if (location.origin !== "https://platform.anytickets.tech") return;
  const nonce = (String(location.hash || "").match(/ts-pricing=([A-Za-z0-9]{6,40})/) || [])[1];
  if (!nonce) return;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // Pull the table out of a document (this page, or a fetched page parsed with DOMParser).
  function tableOf(doc) {
    const headRow = doc.querySelector("thead tr");
    const headers = headRow ? [...headRow.children].map((th) => (th.textContent || "").split("\n")[0].trim()) : [];
    const rows = [...doc.querySelectorAll("tbody tr[data-event-id]")].map((tr) => ({
      id: tr.getAttribute("data-event-id"),
      cells: [...tr.children].map((td) => ({
        text: td.textContent || "",
        // innerText keeps the line breaks between stacked values; a parsed (not rendered) document has none,
        // so fall back to each leaf element's text.
        lines: (td.innerText && /\n/.test(td.innerText)) ? td.innerText.split("\n")
          : [...td.querySelectorAll("*")].filter((e) => !e.children.length).map((e) => e.textContent || ""),
        titles: [...td.querySelectorAll("[title]")].map((e) => e.getAttribute("title")),
      })),
    }));
    const pag = doc.querySelector('[data-testid="pricing-events-pagination"]');
    return { headers, rows, showing: pcShowing(pag ? pag.textContent : (doc.body ? doc.body.textContent : "")) };
  }
  const send = (msg) => {
    try { chrome.runtime.sendMessage(Object.assign({ type: "PRICING_RESULT", nonce: nonce, readAt: new Date().toISOString() }, msg), () => void chrome.runtime.lastError); }
    catch (_) { /* extension reloaded mid-read: the portal times out and says so */ }
  };

  (async () => {
    // 1) wait for the table: the "Showing a–b of N" line and that many rows, unchanged for 1.5 s.
    let t = null, sig = "", stableSince = 0;
    const until = Date.now() + 60000;
    while (Date.now() < until) {
      const cur = tableOf(document);
      const s = cur.showing;
      const want = s ? (s.total === 0 ? 0 : s.to - s.from + 1) : -1;
      const now = s ? s.total + "|" + cur.rows.length : "";
      if (s && cur.headers.length && cur.rows.length === want) {
        if (now !== sig) { sig = now; stableSince = Date.now(); }
        else if (Date.now() - stableSince >= 1500) { t = cur; break; }
      } else { sig = ""; }
      await sleep(500);
    }
    if (!t) { send({ ok: false, error: "The events list did not finish loading. Are you signed in to platform.anytickets.tech?" }); return; }

    // 2) which team the list belongs to (the site shows one team at a time).
    let team = null;
    try {
      const j = await fetch("/api/me/team-selector", { credentials: "same-origin" }).then((r) => r.json());
      if (j && j.selection) team = { brokerId: j.selection.brokerId == null ? null : Number(j.selection.brokerId), name: String(j.selection.name || "") };
    } catch (_) { /* reported as unknown; the portal refuses an unknown team */ }

    // 3) further pages, if the site split the list.
    const byId = new Map();
    pcRowsFromTable(t.headers, t.rows).forEach((r) => byId.set(r.siteEventId, r));
    const total = t.showing.total;
    let page = 2;
    while (byId.size < total && page <= 20) {
      const u = new URL(location.href); u.hash = ""; u.searchParams.set("page", String(page));
      let got = [];
      try {
        const html = await fetch(u.toString(), { credentials: "same-origin" }).then((r) => r.text());
        const doc = new DOMParser().parseFromString(html, "text/html");
        const pt = tableOf(doc);
        got = pcRowsFromTable(pt.headers.length ? pt.headers : t.headers, pt.rows);
      } catch (_) { got = []; }
      if (!got.length) break;
      got.forEach((r) => byId.set(r.siteEventId, r));
      page++;
    }
    send({ ok: true, rows: [...byId.values()], total: total, team: team, pages: page - 1 });
  })();
})();
