// Runs in PAGE context — intercepts fetch/XHR responses
// and relays matching ones back to the content script via postMessage

(function () {
  if (window.__fifaTicketScoutLoaded) return;
  window.__fifaTicketScoutLoaded = true;

  // Stamped by tools/package.py from a hash of the extension's own sources.
  // Three debugging rounds in this project were spent on results produced by a
  // build that had not been reloaded, which is indistinguishable from a change
  // that did not work. Compare this against what package.py prints.
  const BUILD_STAMP = "c1fb0fe0";
  
  // Detect which ticketing site we're on
  const isTicketmaster = window.location.hostname.includes('ticketmaster.com');
  const isFifa = window.location.hostname.includes('tickets.fifa.com');
  const isSeatGeek = window.location.hostname.includes('seatgeek.com');
  const isStubHub = window.location.hostname.includes('stubhub.com');
  const isEvenue = window.location.hostname.includes('evenue.net');
  const isTickPick = window.location.hostname.includes('tickpick.com');
  // Account Manager is a Ticketmaster host running a different application:
  // no /event/ url, and ISMDS is cross-origin from it, so its inventory has to
  // be captured from the page's own ISM calls.
  //
  // Declared HERE, with the other site flags, because MATCH_PATTERNS and
  // shouldCapture both read it near the top of this file. It previously sat
  // beside DISCOVERY_SITE further down, and `const` hoisting put it in a
  // temporal dead zone — the IIFE threw on load for every site, not just AM.
  const isTicketmasterAM = isTicketmaster &&
    /(^|\.)am\.ticketmaster\.com$/i.test(window.location.hostname);
  const isAxs = window.location.hostname.includes('axs.com');
  const isVividSeats = window.location.hostname.includes('vividseats.com');
  const isGametime = window.location.hostname.includes('gametime.co');
  const isGoTickets = window.location.hostname.includes('gotickets.com');
  const isTicketsForLess = window.location.hostname.includes('ticketsforless');
  // Ruth Eckerd Hall. Host-specific for now: the two-number url shape
  // (/33733/33816) looks like a ticketing platform rather than a bespoke site,
  // so if the same shape turns up at another venue this becomes a platform
  // check instead of a hostname one.
  const isRuthEckerd = window.location.hostname.includes('rutheckerdhall.com');
  // On Location. In bring-up: the inventory endpoint is unknown, the probe
  // below is armed for it, and the listings are known to load on an
  // interaction rather than on page load.
  const isOnLocation = window.location.hostname.includes('onlocationexp.com');
  // Starlight Theatre. Tessitura, like Ruth Eckerd — identified from the
  // Queue-it redirect, whose `man` parameter reads "Send to TNEW Live Safety
  // Net Queue". TNEW is Tessitura Network Express Web, and its seat picker is
  // the same SYOS the parser already reads.
  const isStarlight = window.location.hostname.includes('kcstarlight.com');

  if (isTicketmaster) {
    console.log("[FIFA Ticket Scout] Running on Ticketmaster (will use adapter) build " + BUILD_STAMP);
  } else if (isFifa) {
    console.log("[FIFA Ticket Scout] Running on FIFA (using FIFA logic) build " + BUILD_STAMP);
  } else if (isSeatGeek) {
    console.log("[FIFA Ticket Scout] Running on SeatGeek (passive capture) build " + BUILD_STAMP);
  } else if (isStubHub) {
    console.log("[FIFA Ticket Scout] Running on StubHub (passive capture) build " + BUILD_STAMP);
  } else if (isEvenue) {
    console.log("[FIFA Ticket Scout] Running on Evenue (passive capture) build " + BUILD_STAMP);
  } else if (isTickPick) {
    console.log("[FIFA Ticket Scout] Running on TickPick (endpoint discovery mode) build " + BUILD_STAMP);
  } else if (isAxs) {
    console.log("[FIFA Ticket Scout] Running on AXS (passive capture, endpoint unconfirmed) build " + BUILD_STAMP);
  } else if (isVividSeats) {
    console.log("[FIFA Ticket Scout] Running on Vivid Seats (passive capture) build " + BUILD_STAMP);
  } else if (isGametime) {
    console.log("[FIFA Ticket Scout] Running on Gametime (passive capture) build " + BUILD_STAMP);
  } else if (isGoTickets) {
    console.log("[FIFA Ticket Scout] Running on GoTickets (passive capture) build " + BUILD_STAMP);
  } else if (isTicketsForLess) {
    console.log("[FIFA Ticket Scout] Running on TicketsForLess (passive capture) build " + BUILD_STAMP);
  } else if (isRuthEckerd) {
    console.log("[FIFA Ticket Scout] Running on Ruth Eckerd Hall (passive capture) build " + BUILD_STAMP);
  } else if (isOnLocation) {
    console.log("[FIFA Ticket Scout] Running on On Location (endpoint discovery mode) build " + BUILD_STAMP);
  } else if (isStarlight) {
    console.log("[FIFA Ticket Scout] Running on Starlight Theatre (passive capture) build " + BUILD_STAMP);
  } else {
    console.log("[FIFA Ticket Scout] Unknown ticketing site - no action");
    return;
  }

  // For Ticketmaster, only capture requests we explicitly make (during extension scan)
  // NOT the page's own requests - that interferes with inventory display
  // SeatGeek is passive capture: the page fetches its own 880kB inventory on
  // load, so we read that response rather than issuing a request of our own.
  // That keeps us clear of `scrape_uuid`, the Talos anti-tamper layer and
  // DataDome, and avoids having to forge per-session ids like
  // `event_page_view_id` / `sixpack_client_id`.
  // StubHub returns its listings on the event page's OWN path with a query
  // string, so the pattern is the path segment; background.js confirms the
  // body actually carries `items` before parsing.
  // Account Manager is the exception among Ticketmaster hosts: ISMDS is
  // cross-origin from am.ticketmaster.com and blocked, so the scan cannot
  // reach it. The page's own ISM v810 calls carry the same information, so
  // capture those passively the way every other resale site works.
  const MATCH_PATTERNS = isTicketmasterAM
    ? ["/v810/venueAvailability/", "/v810/priceData/"]
    : isTicketmaster
    ? []
    : isSeatGeek
      ? ["/api/event_listings_v2"]
      : isStubHub
        ? ["/event/"]
        : isEvenue
          // Any Paciolan API call, not just seat-availability. The exact path
          // was confirmed on one school's instance (Kansas, /event/F26/02) and
          // other schools run different builds — a near-miss like
          // "/pac-api/seat-availability-v2/" would otherwise be invisible.
          // background.js still checks the payload shape before parsing.
          ? ["/pac-api/"]
          : isTickPick
            ? ["/listings/internal/event-v2/"]
            : isRuthEckerd || isStarlight
              // Confirmed on performance 33816: Tessitura SYOS serves the seats
              // from /api/syos/GetSeatList (311KB, 728 seats for one screen)
              // and the price zones from /api/syos/GetInitData. Matched on the
              // directory rather than the two method names: SYOS ships other
              // calls under it, background.js checks the payload shape before
              // parsing, and a venue on a slightly different build would
              // otherwise be invisible.
              ? ["/api/syos/"]
            : isTicketsForLess
              // Confirmed on event 7730195 (Chiefs vs Colts): GET
              // /api/tickets/tfl?EventID=<id>, 204KB, 538 tickets with seat
              // numbers. The request carries only the event id — no filter.
              ? ["/api/tickets/"]
            : isGoTickets
              // Confirmed on event 1984079 (Trans-Siberian Orchestra, T-Mobile
              // Center): /rest/events/<id>/listings, 46KB, 57 listings plus the
              // event and the venue's section groups. The attribute-name table
              // is a separate small request. "/listings" alone would not match
              // "/rest/listing-attributes", hence both.
              //
              // The page also calls /rest/events/issue-challenge — a bot-
              // detection proof-of-work. Capture stays passive for that reason:
              // re-issuing requests would mean solving it.
              ? ["/listings", "/rest/listing-attributes"]
              : isGametime
              // Two payloads, both needed. Confirmed on event
              // 68af55be0dcf1d7f796e5e89 (Rays at Rangers, Globe Life Field):
              //
              //   /v3/listings/<id>  421KB, 300 listings with section, row and
              //                      the actual seat numbers
              //   /v1/events         the only place the event name, date and
              //                      venue appear; the listings payload has
              //                      none of them, and the venue is what seat
              //                      tiering keys off
              //
              // "/v1/events" also prefixes /v1/events/<id>/zone-configs, which
              // is map geometry. Capturing it is harmless — background.js
              // requires an `events` array before indexing anything — and the
              // narrower alternative would miss the version bump that
              // /v3/listings shows this API already does.
              ? ["/v3/listings/", "/v1/events"]
              : isVividSeats
              // Confirmed on production 6965630 (Kacey Musgraves, CFG Bank
              // Arena): 334KB, { global, tickets, groups, sections, i18n },
              // 455 listings matching the page's own stated listingCount.
              //
              // Matched in full rather than on "listings" alone, because
              // /hermes/api/v1/badging/productions/<id>/sold/listings is a
              // different endpoint that returns an empty array — a looser
              // pattern would capture it and parse 0 seats over the real data.
              ? ["/hermes/api/v1/listings"]
              : isAxs
              // Veritix is AXS's ticketing engine, and its start-flow response
              // is the largest JSON the ticket page fetches (611KB on a live
              // T-Mobile Center event) keyed by the same opaque event token as
              // the page url. Note it does NOT contain "/api/", which is why
              // the first broad guess captured only skins and map-viewer
              // tokens and missed the inventory entirely.
              //
              // The 1.2MB map-viewer payload from 3ddvapis.com is deliberately
              // not matched: that is seat-map geometry, not inventory.
              //
              // AXS stays flagged unconfirmed below, so the candidate ranking
              // keeps listing everything the page fetched even now that this
              // matches — narrowing here cannot hide a wrong guess.
              // Confirmed on the Broncos-at-Chiefs onsale: the inventory is
              // /axsmarketplace/offers — 1250KB, 1797 listings. "/veritix/"
              // was captured for a long time on the belief that start-flow was
              // the largest JSON the page fetched; it is 34KB of session and
              // config, and no seat ever came from it. It stays matched
              // because it is the only source for the event name and venue.
              // /veritix/inventory/v4/<token>/price turned up on the Jimmy
              // Carr onsale carrying offerPrices -> zonePrices -> priceLevels
              // with label, priceLevelID, availability and prices. Matched on
              // the directory so its siblings come too: three rounds of
              // captures missed this family entirely because the patterns
              // named start-flow and pre-flow specifically.
              ? ["/axsmarketplace/offers", "/axsmarketplace/mapinfo",
                 "/axsmarketplace/eventinfo", "/veritix/start-flow/",
                 "/veritix/pre-flow/", "/veritix/inventory/"]
              : isOnLocation
              // Bring-up. The app bundle names exactly four first-party api
              // paths — /api/seaticMap, /api/event/details, /api/logger and
              // /api/checkout — and /api/event/details is the one that has
              // never been seen called. /api/seaticMap is geometry plus event
              // identity and carries no tickets. The whole directory is
              // matched rather than that one path: this is a Next.js app, the
              // tickets may well arrive in an RSC flight payload instead of an
              // api call, and On Location is flagged unconfirmed below so the
              // candidate ranking keeps naming everything regardless of what
              // this matches. Narrowing before a capture confirms the endpoint
              // is how AXS stayed invisible for three rounds.
              ? ["/api/"]
              : ["/seatmap/", "/performance/"];

  // Defense-in-depth: prevent duplicate scans at the page level.
  // injected.js lives as long as the page — survives SW restarts.
  let scanInProgress = false;
  let lastScanPerformanceId = null;
  let lastScanEndTime = 0;
  const SCAN_COOLDOWN_MS = 60000;

  // The `e=` id in the AXS page url, carried with each capture the way
  // amEventId is for Account Manager.
  //
  // Veritix seats are stored under the opaque token from the API url, and that
  // token only ever appears in a tix.axs.com PATH. AXS routes through
  // shop.axs.com first, where the url carries `e=` and no token — so a
  // dashboard opened on the shop page looked up a key nothing had written and
  // showed an empty event, with a capture that had in fact worked perfectly
  // and logs with nothing wrong in them. Recording the page id beside the
  // seats lets the popup resolve the event from either page.
  function axsPageEventId() {
    try {
      const a = window.__axsAdapter;
      const id = a && a.getEventId ? a.getEventId() : null;
      return id || undefined;
    } catch (e) {
      return undefined;
    }
  }

  function shouldCapture(url) {
    // For Ticketmaster, never auto-capture page requests — except Account
    // Manager, whose inventory only arrives that way.
    if (isTicketmaster && !isTicketmasterAM) return false;
    // Every other site matches on its own pattern. Vivid Seats is in
    // MATCH_PATTERNS now that its endpoint is known; before that it needed an
    // explicit `return false` here, because with no pattern of its own it fell
    // through to the FIFA fallback and would have captured a /performance/ url
    // as if it were FIFA seat data.
    return MATCH_PATTERNS.some((p) => url.includes(p));
  }

  // Counted once per response, at the single point each hook decides. Calling
  // this from inside shouldCapture would double-count: the fetch hook asks
  // twice, once for headers and once for the body.
  function countResponse(matched) {
    capStats.seen++;
    if (matched) capStats.matched++;
    scheduleCaptureSummary();
  }

  // ─── Capture diagnostics ─────────────────────────────────────────────────
  // On the passive-capture sites the whole pipeline is silent when it fails:
  // if nothing matches MATCH_PATTERNS nothing is logged, and if a match is not
  // JSON the parse sits in a bare `catch {}`. Both look identical to "the site
  // returned no seats". These counters say which actually happened, and go
  // through console.log so content.js relays them into Download Logs.
  const SITE_TAG = isStubHub ? "SH" : isSeatGeek ? "SG" : isEvenue ? "EV"
    : isTickPick ? "TP" : isAxs ? "AXS" : isTicketmaster ? "TM"
    : isRuthEckerd ? "REH" : isStarlight ? "STAR" : "FIFA";
  const capStats = { seen: 0, matched: 0, parsed: 0, notJson: 0, posted: 0 };
  let capSummaryTimer = null;

  // The summary used to re-arm itself: it fired, cleared its timer, and the
  // next response scheduled another one. Ticket pages poll and beacon
  // continuously, so it repeated every 12 seconds forever — and on an
  // unconfirmed site it reprinted the whole candidate ranking each time.
  //
  // Report twice at most. Once early enough to be useful, then once more only
  // if the page kept loading things worth seeing. Counting continues either
  // way, and each captured response still logs its own line.
  const MAX_SUMMARIES = 2;
  let capSummaryCount = 0;
  let capSummaryMark = "";

  function scheduleCaptureSummary() {
    if (capSummaryTimer || capSummaryCount >= MAX_SUMMARIES) return;
    // Nothing new since the last report means nothing new to say.
    const mark = capStats.seen + ":" + capStats.matched + ":" + candidates.size;
    if (capSummaryCount && mark === capSummaryMark) return;
    capSummaryTimer = setTimeout(() => {
      capSummaryTimer = null;
      capSummaryCount++;
      capSummaryMark = capStats.seen + ":" + capStats.matched + ":" + candidates.size;
      console.log(`[${SITE_TAG}] capture${capSummaryCount >= MAX_SUMMARIES ? " (final)" : ""}: ` +
        `${capStats.seen} responses seen, ` +
        `${capStats.matched} matched ${JSON.stringify(MATCH_PATTERNS)}, ` +
        `${capStats.parsed} parsed as JSON, ${capStats.notJson} not JSON, ` +
        `${capStats.posted} sent to the service worker`);
      if (isTicketmaster) {
        // Ticketmaster is scan-driven: MATCH_PATTERNS is deliberately empty
        // and nothing here is posted to the service worker, so "nothing
        // matched" is the designed behaviour rather than a fault. Saying "the
        // inventory endpoint is not covered" here sent two debugging rounds
        // after a problem that did not exist.
        //
        // The ISMDS facets the page fetches ARE kept, in the page, by
        // rememberFacets in ticketmaster-adapter.js — a cache the scan falls
        // back on when the resale host refuses it. That is not this counter,
        // which only ever describes what was posted to the worker.
        console.log(`[${SITE_TAG}] passive capture is off on Ticketmaster by design — ` +
          `inventory comes from the scan, which falls back to the facets the ` +
          `page fetched itself (see rememberFacets) if Ticketmaster refuses it.`);
      } else if (capStats.matched === 0) {
        console.log(`[${SITE_TAG}] nothing matched ${JSON.stringify(MATCH_PATTERNS)} — the ` +
          `inventory endpoint is not covered by it.`);
        reportCandidates();
      } else if (isUnconfirmedSite) {
        // Something matched, but nothing here is known to be inventory yet, so
        // the ranking is still the useful output.
        console.log(`[${SITE_TAG}] endpoint not confirmed yet — ranking everything ` +
          `the page fetched, matched or not:`);
        reportCandidates();
      } else if (capStats.posted === 0) {
        console.log(`[${SITE_TAG}] matched but nothing was sent — the response was not ` +
          `JSON, so the endpoint pattern is catching the wrong request.`);
      }
      if (isEvenue) evenueScanPageData();
    }, 12000);
  }

  // ─── Evenue: where does the quoted price come from? ───────────────────────
  // Nebraska's seat rows carry no price for the seats on sale and no response
  // the page fetches contains the figure it displays ($102.00 for NS:34 row 48
  // seat 11), so the price is either embedded in the page's own data or
  // rendered into the DOM. Look in both. Exposed as window.__fifaEvenueScan()
  // so it can be re-run after clicking a seat, when the panel is open.
  function pathLookup(root, keys) {
    let node = root;
    for (const k of keys) {
      if (!node || typeof node !== "object") return null;
      node = node[k];
    }
    return node;
  }

  function evenueScanPageData() {
    const WANTED = new Set(["102", "102.00", "102.0", "10200"]);
    const PRICEY = /price|amount|amt|cost|charge|fee/i;
    const found = [];
    const priced = [];
    const walk = (node, where, depth) => {
      if (node == null || depth > 8 || found.length > 30) return;
      if (typeof node === "number" || typeof node === "boolean") {
        if (WANTED.has(String(node))) found.push(where + "=" + node);
        return;
      }
      if (typeof node === "string") {
        if (WANTED.has(node.trim())) { found.push(where + '="' + node + '"'); return; }
        const t = node.trim();
        if ((t.startsWith("{") || t.startsWith("[")) && t.length < 400000) {
          try { walk(JSON.parse(t), where + "(json)", depth + 1); } catch (e) { /* not json */ }
        }
        return;
      }
      if (typeof node !== "object") return;
      if (Array.isArray(node)) {
        node.forEach((v, i) => { if (i < 300) walk(v, where + "[" + i + "]", depth + 1); });
        return;
      }
      for (const k of Object.keys(node)) {
        if (PRICEY.test(k) && priced.length < 25 &&
            (typeof node[k] === "number" || typeof node[k] === "string") &&
            String(node[k]).length < 60) {
          priced.push(where + "." + k + "=" + JSON.stringify(node[k]));
        }
        walk(node[k], where + "." + k, depth + 1);
      }
    };

    // 1. Data the page ships inside itself (Next.js and friends).
    let scanned = 0;
    try {
      document.querySelectorAll("script[type=\"application/json\"], script#__NEXT_DATA__")
        .forEach((el, i) => {
          if (!el.textContent || el.textContent.length > 4000000) return;
          scanned++;
          try { walk(JSON.parse(el.textContent), `script[${el.id || i}]`, 0); }
          catch (e) { /* not json */ }
        });
    } catch (e) { /* no DOM access */ }
    for (const key of ["__NEXT_DATA__", "__INITIAL_STATE__", "__APOLLO_STATE__", "__NUXT__"]) {
      try { if (window[key]) { scanned++; walk(window[key], "window." + key, 0); } }
      catch (e) { /* cross-origin or getter throw */ }
    }

    // 2. What the page is actually showing. Whatever renders "$102.00" has the
    //    number; its element names say which component to look at next.
    const shown = [];
    try {
      const rx = /\$\s?\d{1,4}(?:[.,]\d{2})?/;
      document.querySelectorAll("body *").forEach((el) => {
        if (shown.length >= 8 || el.children.length) return;
        const t = (el.textContent || "").trim();
        if (t.length < 40 && rx.test(t)) {
          shown.push(`${el.tagName.toLowerCase()}${el.className ? "." + String(el.className).split(/\s+/)[0] : ""} "${t}"`);
        }
      });
    } catch (e) { /* no DOM access */ }

    // The event detail object is server-rendered into the page on this build,
    // so no network capture can ever see it. Hand it to the service worker as
    // if it had arrived on /pac-api/: evenueFindEventDetails() recognises it by
    // content (PL_PT_PRICES, or SEASONCD + ITEMCD), whatever it is nested under.
    try {
      const ssr = pathLookup(window.__NEXT_DATA__,
        ["props", "pageProps", "component", "props", "ssrData"]);
      if (ssr && typeof ssr === "object") {
        postInventory(window.location.origin + "/pac-api/ssr/__NEXT_DATA__", ssr);
        console.log(`[EV] sent the page's own ssrData to the service worker: ` +
          Object.keys(ssr).join(","));
      }
    } catch (e) {
      console.log("[EV] could not read the page's ssrData: " + (e && e.message));
    }

    // Who is the home team? The event payload names only the opponent at
    // Colorado ("Texas Tech (FB)"), so report what the page itself knows: its
    // title, and any tenant/client/school field in its embedded data.
    const whoBits = [];
    try { whoBits.push(`document.title=${JSON.stringify(document.title.slice(0, 90))}`); }
    catch (e) { /* no DOM */ }
    try {
      const WHO = /client|tenant|org|school|team|brand|site ?name|account/i;
      const seenWho = new Set();
      const whoWalk = (node, where, depth) => {
        if (!node || typeof node !== "object" || depth > 6 || whoBits.length > 12) return;
        if (Array.isArray(node)) {
          node.slice(0, 3).forEach((v, i) => whoWalk(v, where + "[" + i + "]", depth + 1));
          return;
        }
        for (const k of Object.keys(node)) {
          const v = node[k];
          if (WHO.test(k) && typeof v === "string" && v && v.length < 60 && !seenWho.has(v)) {
            seenWho.add(v);
            whoBits.push(`${where}.${k}=${JSON.stringify(v)}`);
          }
          whoWalk(v, where + "." + k, depth + 1);
        }
      };
      if (window.__NEXT_DATA__) whoWalk(window.__NEXT_DATA__.props, "props", 0);
    } catch (e) { /* frozen or cross-origin */ }
    if (whoBits.length) console.log(`[EV] who is the home team: ${whoBits.join(" ")}`);

    console.log(`[EV] page-data scan: ${scanned} embedded blob(s) searched`);
    if (found.length) console.log(`[EV] page data FOUND 102: ${found.slice(0, 15).join(" ")}`);
    if (priced.length) console.log(`[EV] page data price fields: ${priced.slice(0, 20).join(" ")}`);
    if (shown.length) console.log(`[EV] prices rendered on screen: ${shown.join(" | ")}`);
    if (!found.length && !priced.length && !shown.length) {
      console.log(`[EV] no price found in page data or on screen — click a seat, then ` +
        `run __fifaEvenueScan() in this console`);
    }
  }
  try { window.__fifaEvenueScan = evenueScanPageData; } catch (e) { /* frozen window */ }

  // ─── Candidate endpoints ─────────────────────────────────────────────────
  // When MATCH_PATTERNS catches nothing, the useful question is "then what DID
  // the page fetch?". Recording candidates as they go by answers that on the
  // FIRST run, instead of needing a code edit to set DISCOVERY_SITE and a
  // second reload. Only runs while nothing has matched yet, and only for JSON
  // responses on the passive-capture sites, so the cost disappears the moment
  // capture works.
  const isPassiveSite = isStubHub || isSeatGeek || isEvenue || isTickPick || isAxs
    || isRuthEckerd || isOnLocation || isStarlight;

  // Sites where the inventory endpoint is still unknown. Candidate recording
  // normally stops as soon as MATCH_PATTERNS hits something, which is right
  // once a site works — but on AXS a broad "/api/" matched eight skin, token
  // and cookie-check responses, and that was enough to suppress the report
  // that would have named the real endpoint. While a site is unconfirmed,
  // keep recording regardless of what matched.
  //
  // StubHub is here for a narrower reason: its inventory endpoint IS known and
  // parsed, but it only ever returns the batch the page asked for. The full
  // set of listing ids comes from somewhere that has not been identified yet,
  // so keep ranking every response until it is. Remove once that is settled.
  const isUnconfirmedSite = isAxs || isStubHub || isOnLocation;
  // Raised from 60 when the size floor moved from recording to reporting:
  // small responses now take slots too, and a ticket page's beacons and
  // config calls would otherwise fill the map before the inventory request
  // that the ranking exists to catch ever arrives.
  const MAX_CANDIDATES = 150;
  const CANDIDATE_MIN_CHARS = 2000;
  const candidates = new Map();   // path -> largest byte length seen

  // The path to record a response under, or null when it should not be
  // recorded at all. Shared by the fetch and XHR hooks so both rank into one
  // list — the ranking is meant to answer "what DID the page fetch", and an
  // answer that covers only half the ways a page can fetch is worse than none.
  function candidatePath(url) {
    // Ticketmaster never passively captures — it is scan-only — but on an event
    // where Ticketmaster is the RESELLER rather than the primary seller, the
    // ISMDS facets endpoint 404s and the inventory lives somewhere else
    // entirely (the TMOL/VVS resale system). Recording candidates there costs
    // one clone per response and is the only way to see where.
    if (!isPassiveSite && !isTicketmaster) return null;
    if (capStats.matched > 0 && !isUnconfirmedSite) return null;
    if (candidates.size >= MAX_CANDIDATES) return null;
    const clean = String(url).split("?")[0];
    if (PROBE_SKIP.test(clean)) return null;
    // The Ticketmaster facets response is the known-good inventory endpoint and
    // runs to well over a megabyte. Ranking it means cloning and reading all of
    // it on every scan to learn something already known, so skip it: the point
    // of the ranking here is to find where inventory hides when facets fails.
    if (isTicketmaster && /\/facets/.test(clean)) return null;
    return clean;
  }

  // Every response is RECORDED; the size floor is applied when reporting, not
  // here. It used to be applied here, which threw away the answer on the one
  // shape of page that most needs it: a non-reserved production publishes a
  // handful of price levels, and seven zones of JSON is a few hundred bytes,
  // far under a floor written to find seat maps. Starlight's /earthwindfire
  // recorded "1 candidate" out of 27 responses and looked like a page that
  // fetched nothing but an advertisement.
  function noteCandidate(clean, text, type) {
    if (typeof text !== "string") return;
    const prev = candidates.get(clean);
    if (!prev || text.length > prev.len) {
      candidates.set(clean, { len: text.length, type: type || "unknown" });
    }
  }

  // Bytes under 1KB, so a 300-byte price-level payload does not print as "0KB"
  // beside a 46KB script and read as empty.
  function candidateSize(len) {
    return len >= 1024 ? Math.round(len / 1024) + "KB" : len + "B";
  }

  function rankedCandidates(minChars) {
    return [...candidates.entries()]
      .filter((entry) => entry[1].len >= minChars)
      .sort((a, b) => b[1].len - a[1].len);
  }

  function printRanked(ranked, limit) {
    ranked.slice(0, limit).forEach((entry, i) => {
      console.log(`[${SITE_TAG}]   ${i + 1}. ${candidateSize(entry[1].len)}  ` +
        `${entry[1].type}  ${entry[0]}`);
    });
  }

  function recordCandidate(url, response) {
    const clean = candidatePath(url);
    if (!clean) return;
    // Content type is recorded, not required. Evenue (Paciolan) is a legacy CGI
    // platform whose inventory can arrive as server-rendered HTML, so a
    // JSON-only filter would go blind on exactly the site most likely to need
    // this. PROBE_SKIP already drops images, fonts and tiles.
    const type = ((response.headers && response.headers.get("content-type")) || "")
      .split(";")[0].trim() || "unknown";
    response.clone().text().then((t) => noteCandidate(clean, t, type)).catch(() => {});
  }

  // The XHR twin of the above. Without it the ranking can only ever list what
  // the page asked for with fetch(), and a jQuery application does its work
  // over XHR — so on Tessitura TNEW the one diagnostic whose job is to name the
  // endpoint MATCH_PATTERNS is missing could see nothing but the advertising
  // scripts, which load with fetch. Starlight's /earthwindfire reported
  //
  //   23 responses seen, 0 matched ["/api/syos/"]
  //   largest responses the page fetched (candidate endpoints):
  //     1. 46KB  application/javascript  https://c.amazon-adsystem.com/aat/amzn.js
  //
  // with every one of the other 22 invisible to the list, which reads as "the
  // page fetched nothing but an ad" and is simply the hook that was wired up.
  function recordCandidateXhr(xhr, url) {
    const clean = candidatePath(url);
    if (!clean) return;
    let text = null;
    try {
      // Throws when responseType is json, blob, arraybuffer or document.
      text = xhr.responseText;
    } catch (e) {
      try {
        text = typeof xhr.response === "string"
          ? xhr.response
          : JSON.stringify(xhr.response);
      } catch (e2) { text = null; }
    }
    if (typeof text !== "string") return;
    let type = "unknown";
    try {
      type = (xhr.getResponseHeader("content-type") || "").split(";")[0].trim() || "unknown";
    } catch (e) { /* header access can throw on a cross-origin response */ }
    noteCandidate(clean, text, type);
  }

  function reportCandidates() {
    const big = rankedCandidates(CANDIDATE_MIN_CHARS);
    if (!big.length) {
      console.log(`[${SITE_TAG}] no responses over ${CANDIDATE_MIN_CHARS} chars were seen ` +
        `either — the page may be serving from cache, or the seat map may load ` +
        `only after you interact with it. Try a hard reload, then open the map.`);
      // Saying only "nothing big" invites the conclusion that nothing was
      // fetched. The small ones are recorded now and can be listed.
      if (candidates.size) {
        console.log(`[${SITE_TAG}] ${candidates.size} smaller response(s) WERE recorded — ` +
          `run __fifaCaptureDump() to list them with their sizes. A payload ` +
          `holding a few price levels can be only a few hundred bytes.`);
      }
      return;
    }
    console.log(`[${SITE_TAG}] largest responses the page fetched (candidate endpoints):`);
    printRanked(big, 10);
  }

  // The same report, on demand. scheduleCaptureSummary() stops for good after
  // MAX_SUMMARIES, and both of those fire within ~25 seconds of load — but on
  // a flow where the inventory is not requested until the visitor picks a date
  // and opens a price point, that window shuts before the interaction. The
  // responses are still recorded; nothing was left to print them. Starlight's
  // /earthwindfire showed the shape of the problem:
  //
  //   17:47:57  capture: 22 responses seen, 0 matched ["/api/syos/"]
  //   17:48:04  no performance number in this url — choose a date and open a
  //             price point
  //   17:48:09  capture (final): 29 responses seen, 0 matched
  //
  // Advice to go and click something, followed by silence from the only thing
  // that could report what the clicking fetched.
  function dumpCaptureState() {
    console.log(`[${SITE_TAG}] on demand: ${capStats.seen} responses seen, ` +
      `${capStats.matched} matched ${JSON.stringify(MATCH_PATTERNS)}, ` +
      `${capStats.parsed} parsed as JSON, ${capStats.notJson} not JSON, ` +
      `${capStats.posted} sent to the service worker`);
    if (!isPassiveSite && !isTicketmaster) {
      console.log(`[${SITE_TAG}] candidate recording is off on this site, so the list ` +
        `below is empty by design rather than because nothing was fetched.`);
    }
    // Everything, not just what clears the reporting floor. Someone who typed
    // this wants the whole list; the floor exists to keep the AUTOMATIC summary
    // short, and applying it here is how 26 of 27 responses stayed invisible.
    const all = rankedCandidates(0);
    if (!all.length) {
      console.log(`[${SITE_TAG}] no responses recorded — either the page asked for ` +
        `nothing since it loaded, or everything it asked for is on the skip ` +
        `list (images, fonts, map tiles).`);
    } else {
      console.log(`[${SITE_TAG}] every response recorded, largest first (${all.length}; ` +
        `the automatic summary lists only those over ${CANDIDATE_MIN_CHARS} chars):`);
      printRanked(all, 40);
    }
    return `${capStats.seen} seen, ${capStats.matched} matched, ` +
      `${candidates.size} recorded`;
  }
  try { window.__fifaCaptureDump = dumpCaptureState; } catch (e) { /* frozen window */ }

  function describeEl(el) {
    // SVG elements carry an SVGAnimatedString here, not a string.
    const cls = el.className && typeof el.className === "string"
      ? "." + el.className.trim().split(/\s+/).slice(0, 2).join(".")
      : "";
    return `${String(el.tagName || "?").toLowerCase()}${el.id ? "#" + el.id : ""}${cls}`;
  }

  // What the page is SHOWING, for pages that serve inventory in the HTML
  // document instead of over an API.
  //
  // Starlight's /earthwindfire looked like one of them. A capture there saw 25
  // responses of which exactly ONE went to the venue —
  //
  //   736B  application/json  /f-beare-he-The-are-begardly-Knock-Knocke-a-once-
  //
  // a randomised Imperva bot-protection path, matching the incap_ses_ cookies
  // the host sets; the other 24 were Amazon ads, Pinterest and Clarity. What
  // that actually showed is narrower than "this page has no API": the page
  // carries a "View Seat Map" button, and every one of those captures was taken
  // before it was pressed. TNEW renders the package list into the document and
  // asks SYOS for the map only on demand. So the server-rendered part is real
  // and this scanner reads it, but it is not evidence that SYOS is absent.
  //
  // It reports the shape of what is on screen — element names, prices, wording,
  // embedded blobs — so a parser is written against the real DOM rather than a
  // guess at it. Evenue needed the same thing and got __fifaEvenueScan(), which
  // is hard-coded to one venue's price; this one assumes nothing.
  function pageScan() {
    const out = (m) => console.log(`[${SITE_TAG}] scan: ${m}`);
    const list = (prefix, items) => items.forEach((t, i) =>
      console.log(`[${SITE_TAG}]   ${prefix}${i + 1}. ${t}`));
    const text = (el) => (el.textContent || "").trim().replace(/\s+/g, " ");
    const leaves = (limit, rx, cap) => {
      const hits = [];
      try {
        document.querySelectorAll("body *").forEach((el) => {
          if (hits.length >= limit) return;
          // Leaf elements only: a container repeats its children's text, so
          // every ancestor of a price would match and name nothing useful.
          if (el.children && el.children.length) return;
          const t = text(el);
          if (t && t.length < cap && rx.test(t)) hits.push(`${describeEl(el)} "${t}"`);
        });
      } catch (e) { /* no DOM access */ }
      return hits;
    };

    try {
      out(`title="${document.title}" path=${(window.location || {}).pathname}`);
    } catch (e) { /* no DOM access */ }

    try {
      const heads = [];
      document.querySelectorAll("h1, h2, h3").forEach((el) => {
        if (heads.length < 8) heads.push(`${el.tagName.toLowerCase()} "${text(el).slice(0, 80)}"`);
      });
      out(heads.length ? "headings: " + heads.join(" | ") : "no headings found");
    } catch (e) { /* no DOM access */ }

    const prices = leaves(25, /\$\s?\d{1,5}(?:[.,]\d{2})?/, 60);
    out(prices.length
      ? `${prices.length} element(s) that read as a price (these names are what a parser selects on):`
      : "nothing on screen reads as a price — if prices ARE visible, they may be in " +
        "an iframe, a canvas, or a shadow root, none of which this reaches");
    list("price ", prices);

    // Where a published count would be, if one is published at all. On a
    // non-reserved production this is the difference between a usable number
    // and a price list.
    const avail = leaves(15,
      /\d+\s*(?:seat|ticket)s?\s*(?:left|remaining|available)|sold\s*out|no longer available|limited availability/i,
      80);
    out(avail.length ? `${avail.length} availability phrase(s):`
      : "no availability wording on screen — a non-reserved production may publish " +
        "no counts at all, in which case prices are the most that can be read");
    list("avail ", avail);

    try {
      out(`structure: ${document.querySelectorAll("table").length} table(s) / ` +
        `${document.querySelectorAll("table tr").length} row(s), ` +
        `${document.querySelectorAll("select").length} select(s) / ` +
        `${document.querySelectorAll("select option").length} option(s), ` +
        `${document.querySelectorAll("form").length} form(s), ` +
        `${document.querySelectorAll("iframe").length} iframe(s)`);
    } catch (e) { /* no DOM access */ }

    try {
      const keys = [];
      let blobs = 0;
      document.querySelectorAll('script[type="application/json"], script#__NEXT_DATA__')
        .forEach((el) => {
          if (!el.textContent) return;
          blobs++;
          try {
            const o = JSON.parse(el.textContent);
            if (o && typeof o === "object") keys.push(Object.keys(o).slice(0, 8).join(","));
          } catch (e) { /* not json */ }
        });
      out(`${blobs} embedded JSON blob(s)${keys.length ? ": " + keys.join(" ;; " ) : ""}`);
    } catch (e) { /* no DOM access */ }

    return `${prices.length} price-like, ${avail.length} availability-like element(s)`;
  }
  try { window.__fifaPageScan = pageScan; } catch (e) { /* frozen window */ }

  function describeElFull(el) {
    const cls = el.className && typeof el.className === "string"
      ? "." + el.className.trim().split(/\s+/).join(".")
      : "";
    return `${String(el.tagName || "?").toLowerCase()}${el.id ? "#" + el.id : ""}${cls}`;
  }

  // Tessitura TNEW names its ticket selector with stable `tn-` ids and classes
  // — tn-ticket-selector__pricetype-fee-breakdown, tn-sold-out-zones-heading,
  // tn-fee-disclaimer-5719-45. That is PLATFORM markup, not one venue's theme,
  // so what is read off it serves Ruth Eckerd and any other TNEW site equally.
  //
  // __fifaPageScan() found the prices on /earthwindfire but not the section
  // names beside them, because it only reports leaf elements whose own text
  // reads as money. This prints the selector's elements and the option lists,
  // which is where the names, the sold-out zones and any published quantity
  // cap actually live.
  function tnewScan() {
    const out = (m) => console.log(`[${SITE_TAG}] tnew: ${m}`);
    const line = (m) => console.log(`[${SITE_TAG}]   ${m}`);
    const text = (el) => (el.textContent || "").trim().replace(/\s+/g, " ");
    const all = (sel, root) => {
      try {
        const found = (root || document).querySelectorAll(sel);
        return found ? Array.prototype.slice.call(found) : [];
      } catch (e) { return []; }
    };

    const nodes = all('[id^="tn-"], [class*="tn-ticket-selector"], ' +
      '[class*="tn-sold-out"], [class*="tn-syos"], [class*="tn-zone"]');
    if (!nodes.length) {
      out('nothing carrying a "tn-" id or class — either this is not a Tessitura ' +
        'ticket page, or the selector has not rendered yet');
    } else {
      out(`${nodes.length} Tessitura element(s). Leaf text is quoted; a container ` +
        `is named only, since its text is just its children's repeated:`);
      nodes.slice(0, 150).forEach((el, i) => {
        const leaf = !(el.children && el.children.length);
        line(`${i + 1}. ${describeElFull(el)}${leaf ? ` "${text(el).slice(0, 90)}"` : ""}`);
      });
      if (nodes.length > 150) line(`… and ${nodes.length - 150} more`);
    }

    // Option lists: a quantity picker's largest option is a PUBLISHED CAP, not
    // availability. Worth printing precisely so the two are not confused — the
    // Ticketmaster 200-ceiling truncated real counts silently for months.
    const sels = all("select");
    out(`${sels.length} select(s):`);
    sels.slice(0, 12).forEach((sel, i) => {
      const opts = all("option", sel);
      line(`s${i + 1}. ${describeElFull(sel)} — ${opts.length} option(s): ` +
        opts.slice(0, 15).map(text).join(" / ") + (opts.length > 15 ? " …" : ""));
    });

    return `${nodes.length} tn- element(s), ${sels.length} select(s)`;
  }
  try { window.__fifaTnewScan = tnewScan; } catch (e) { /* frozen window */ }

  // One line per matched response, with the body's top-level shape. That shape
  // is what background.js routes on (StubHub needs `items`, TickPick and
  // SeatGeek need `listings`), so a mismatch is visible here.
  function noteCapture(url, body, ok) {
    const short = String(url).split("?")[0].slice(-90);
    if (!ok) {
      capStats.notJson++;
      console.log(`[${SITE_TAG}] matched but not JSON: ${short}`);
      return;
    }
    capStats.parsed++;
    let shape = typeof body;
    if (Array.isArray(body)) {
      shape = `array(${body.length})`;
    } else if (body && typeof body === "object") {
      const keys = Object.keys(body);
      shape = `{${keys.slice(0, 8).join(",")}${keys.length > 8 ? ",…" : ""}}`;
    }
    capStats.posted++;
    console.log(`[${SITE_TAG}] captured ${short} -> ${shape}`);
  }

  // ─── Endpoint discovery (TEMPORARY, per new site) ────────────────────────
  // Reports any JSON response big enough to be an inventory payload, from
  // document_start — earlier than a console paste can hook, which is the only
  // reason SeatGeek's endpoint was findable at all.
  //
  // Set to a short site tag ("EV", "SH", "SG", …) to hunt a new site's
  // inventory endpoint; null once that site is parsed.
  // AXS's Veritix inventory is parsed now: /veritix/inventory/V2/<token>/
  // offer/search carries the seats and .../v4/<token>/price the price levels.
  // Three rounds of captures missed that family because the patterns named
  // start-flow and pre-flow specifically — the probe is what found it.
  // Set this to a short site tag to map the next source; package-check.js
  // blocks a release while it is non-null.
  //
  // On Location is mapped now, and the answer was that there is no endpoint:
  // its listings never cross the network in any form: not fetch, XHR,
  // WebSocket or JSONP, and not in the server-rendered html either. They exist
  // only as page state, which onlocation-adapter.js reads directly. The JSONP
  // channel below stays — it was built for this hunt and found /api/seaticMap,
  // and the next site to use JSONP will need it.
  const DISCOVERY_SITE = null;

  // Whether the probe is on, said out loud at load.
  //
  // BUILD_STAMP only changes when tools/package.py runs, so on an UNPACKED
  // build it is identical before and after an edit and cannot tell you whether
  // chrome://extensions was reloaded. That cost a round trip on AXS: a capture
  // came back with no probe output at all and the stamp matched either way.
  //
  // This must stay BELOW the declaration above. The first version of it was a
  // function called from the site if/else chain 250 lines earlier, which reads
  // `DISCOVERY_SITE` inside its temporal dead zone and threw on load for every
  // AXS page — the same failure mode as the isTicketmasterAM regression, and
  // caught by the same suite.
  console.log(DISCOVERY_SITE
    ? `[FIFA Ticket Scout] discovery probe ARMED for "${DISCOVERY_SITE}" — ` +
      `every response will be dumped as [${DISCOVERY_SITE}-PROBE]`
    : "[FIFA Ticket Scout] discovery probe is DISARMED — if you expected probe " +
      "output, this is not the build you edited; reload at chrome://extensions");
  const PROBE_MIN_CHARS = 2000;
  // Small JSON bodies are printed in full up to this size while a site is
  // being mapped. Above it, only the url is named.
  const SMALL_BODY_MAX = 2500;
  // Above the size floor but with no sampleable arrays: print the body rather
  // than reporting nothing useful about it.
  const RAW_BODY_MAX = 6000;
  const PROBE_SKIP = /google|doubleclick|datadog|forter|riskified|openai|reddit|yimg|adsrvr|boomtrain|iteratehq|datadome|newrelic|segment|branch\.io|qualtrics|vggcdn|cloudfront|akamai|cookielaw|onetrust|\.geojson|map-sprites|svgnew|sprite|mapbox|\.png|\.jpg|\.svg|\.woff|\.pbf|\.css|field_images|\/glyphs\//i;
  // path -> largest payload already reported for it. StubHub reuses ONE path
  // for both the full inventory and small filtered queries (the query string
  // carries sections/rows/quantity), so deduping on the bare path hides the
  // big response behind whichever small one happened to fire first.
  const probeBest = new Map();

  // Silence is ambiguous — it can mean "no request happened" or "the probe
  // threw and the caller's .catch swallowed it". Count every outcome and
  // report once, so a quiet run still says why.
  const probeStats = { seen: 0, small: 0, skipped: 0, nonJson: 0, dup: 0, reported: 0, errors: 0, htmlReported: 0, smallNamed: 0, smallDumped: 0, jsonp: 0 };
  let probeSummaryTimer = null;

  function probeSummary() {
    const t = `[${DISCOVERY_SITE}-PROBE]`;
    console.log(`${t} summary: ${probeStats.seen} responses seen, ${probeStats.reported} reported ` +
      `(skipped: ${probeStats.small} too small, ${probeStats.skipped} filtered, ` +
      `${probeStats.nonJson} not JSON, ${probeStats.dup} duplicate, ${probeStats.errors} errored)` +
      (probeStats.htmlReported ? ` [${probeStats.htmlReported} large non-JSON named above]` : ""));
    if (probeStats.jsonp) {
      console.log(`${t} jsonp: ${probeStats.jsonp} payload(s) came in by script ` +
        `tag, which fetch and XHR hooks cannot see`);
    }
    if (probeStats.seen === 0) {
      console.log(`${t} no responses reached the probe at all — the page may be serving from cache; try a hard reload`);
    }
  }

  // Account Manager identifies an event by an opaque url token
  // ("MjZGQjAxQVA="), but ISMDS needs Ticketmaster's own id. The page fetches
  // /api/public/v2/events/<n>, whose response carries BOTH:
  //   {"id":7524, "hostEventId":"060064A9DD13378D", ...}
  // hostEventId is a legacy 16-char hex Ticketmaster id — the format the
  // facets endpoint expects — so remember it and scan with that instead.
  // The url token, read straight from the address bar.
  //
  // This is the PAIRING and STORAGE key for Account Manager, deliberately not
  // hostEventId. Two reasons:
  //   * the popup derives its lookup key from the url and cannot see
  //     window.__amHostEventId, so seats stored under the host id would be
  //     invisible to it; and
  //   * the token is stable from first paint, while the host id appears only
  //     after an XHR — so keying on it would pair the two ISM payloads under
  //     different keys depending on which arrived first.
  function amUrlToken() {
    try {
      const m = window.location.pathname.match(/\/buy\/[a-z]+\/([A-Za-z0-9+=_%-]{6,})/i);
      return m ? decodeURIComponent(m[1]) : null;
    } catch (e) {
      return null;
    }
  }

  // /api/admin/v2/venues is an object keyed by venue id. Field names are not
  // confirmed, so probe the plausible ones and leave venue null if none match
  // — tierFor() then falls back to the section heuristic, exactly as now.
  function amNoteVenues(url, text) {
    if (!isTicketmasterAM) return;
    if (!/\/api\/admin\/v2\/venues/.test(String(url))) return;
    try {
      const body = JSON.parse(text);
      if (!body || typeof body !== "object") return;
      const info = window.__amEventInfo || (window.__amEventInfo = {});
      const entry = info.venueId ? body[info.venueId] : null;
      const candidate = entry &&
        (entry.name || entry.venueName || entry.description || entry.title);
      if (candidate) {
        info.venue = String(candidate).trim();
        console.log(`[AM] venue ${info.venueId} -> "${info.venue}"`);
      } else if (entry) {
        console.log(`[AM] venue ${info.venueId} found but no name field; keys: ` +
          Object.keys(entry).slice(0, 12).join(","));
      }
    } catch (e) { /* not the payload we are after */ }
  }

  // ismConfiguration carries `data.venueName` directly. That is a better
  // source than the venues list: no id lookup, no guessing at field names, and
  // it arrives on every event page. Without it tierFor() falls back to the
  // section-text heuristic and the popup shows "no venue - heuristic".
  function amNoteVenueName(url, text) {
    if (!isTicketmasterAM) return;
    if (!/\/v810\/ismConfiguration\//.test(String(url))) return;
    try {
      const body = JSON.parse(text);
      const name = body && body.data && body.data.venueName;
      if (typeof name === "string" && name.trim()) {
        const info = window.__amEventInfo || (window.__amEventInfo = {});
        if (!info.venue) {
          info.venue = name.trim();
          console.log(`[AM] venue "${info.venue}" (from ismConfiguration)`);
        }
      }
    } catch (e) { /* not the payload we are after */ }
  }

  function noteAmHostEventId(url, text) {
    if (!isTicketmasterAM || window.__amHostEventId) return;
    if (!/\/api\/public\/v2\/events\/\d+/.test(String(url))) return;
    try {
      const body = JSON.parse(text);
      const host = body && body.hostEventId;
      if (typeof host === "string" && /^[A-Za-z0-9_-]{8,}$/.test(host)) {
        window.__amHostEventId = host;
        console.log(`[AM] host event id ${host} (internal id ${body.id})`);
      }

      // Account Manager publishes no JSON-LD, so the shared event-info reader
      // finds nothing and the popup sits on "Match data loading…". This same
      // payload carries the name and start time, so take them from here.
      if (body && body.name) {
        const info = window.__amEventInfo || (window.__amEventInfo = {});
        info.name = String(body.name).trim();
        if (!info.date && body.datetime) {
          // Don't depend on event-info.js having loaded: it is a separate
          // content script, and a null date here silently became "?" with no
          // way to tell whether the value was missing, unparseable, or the
          // helper simply absent. Same DD-MM-YYYY - HH:MM shape formatDate()
          // expects; venue-local wall clock, never timezone-shifted.
          const m = String(body.datetime)
            .match(/^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?/);
          if (m) {
            info.date = `${m[3]}-${m[2]}-${m[1]}` + (m[4] ? ` - ${m[4]}:${m[5]}` : "");
          } else {
            console.log(`[AM] could not read a date from ${JSON.stringify(body.datetime)}`);
          }
        }
        // The event names only a venue id; amNoteVenues resolves it.
        if (body.venue && body.venue.id != null) info.venueId = String(body.venue.id);
        console.log(`[AM] event info: name=${info.name} date=${info.date || "?"} ` +
          `venueId=${info.venueId || "?"}`);
      }
    } catch (e) { /* not the payload we are after */ }
  }

  function probeResponse(url, text) {
    if (!DISCOVERY_SITE || !url || typeof text !== "string") return;
    probeStats.seen++;
    if (!probeSummaryTimer) probeSummaryTimer = setTimeout(probeSummary, 12000);
    try {
      // Unwrapped first, so the size floor and the shape report below read the
      // JSON rather than its wrapper.
      const inner = probeUnwrapJsonp(text);
      probeResponseInner(url, inner || text, !!inner);
    } catch (e) {
      probeStats.errors++;
      // Never silent: the fetch hook's .catch would otherwise hide this.
      console.log(`[${DISCOVERY_SITE}-PROBE] ERROR on ${String(url).slice(0, 120)}: ${e && e.message}`);
    }
  }

  // A JSONP body is JSON wrapped in a call or an assignment, so it fails the
  // "starts with { or [" test and the probe files it as non-JSON — which means
  // 120 characters of a payload instead of its shape. On Location's one known
  // data call is exactly this:
  //
  //   GET /api/seaticMap?…&callback=callbackApiResponse
  //   -> Seatics.mapData = function(){…}(); Seatics.mapData.svgData=[…]
  //
  // so whatever carries its ticket groups probably is too. Returns the JSON
  // inside, or null when there is no wrapper to take off.
  function probeUnwrapJsonp(text) {
    const t = String(text).trim();
    if (t.startsWith("{") || t.startsWith("[")) return null;

    // callbackName({...}) or callbackName([...]), with an optional semicolon.
    const call = t.match(/^[\w$.]+\s*\(\s*([[{][\s\S]*[\]}])\s*\)\s*;?$/);
    if (call) return call[1];

    // name.path = {...}; — the first complete-looking object or array after an
    // assignment. Deliberately not clever: if this does not parse, the caller
    // falls back to treating the body as non-JSON, which is what happens today.
    const assign = t.match(/^[\w$.]+\s*=\s*([[{][\s\S]*[\]}])\s*;?\s*$/);
    if (assign) return assign[1];

    return null;
  }

  function probeResponseInner(url, text, wasJsonp) {
    if (wasJsonp) {
      console.log(`[${DISCOVERY_SITE}-PROBE] JSONP unwrapped from ` +
        `${toAbsoluteUrl(url).slice(0, 160)}`);
    }
    if (text.length < PROBE_MIN_CHARS) {
      probeStats.small++;
      // Availability can be compact — a bitmask or a list of ids — so name the
      // small JSON responses rather than only counting them. One line each, no
      // dump, capped so a polling page cannot flood the log.
      const h = text.slice(0, 40).trim();
      if ((h.startsWith("{") || h.startsWith("[")) && probeStats.smallNamed < 12) {
        const k = String(url).split("?")[0];
        if (!probeBest.has("small:" + k)) {
          probeBest.set("small:" + k, text.length);
          probeStats.smallNamed++;
          console.log(`[${DISCOVERY_SITE}-PROBE] small ${text.length}B ${toAbsoluteUrl(url).slice(0, 190)}`);
          // Naming alone was not enough: ISM splits an event across several
          // ~1kB calls, and venueAvailability/buy — the one that says what is
          // actually for sale — is 1078B. At this size the whole body costs
          // less than another reload, so print it.
          // Skip trivially small bodies: "[]", "{}", a two-field geo blob.
          // They burned the whole budget last run, so venueAvailability/buy
          // and initialize/buy were named but never printed.
          const trivial = text.trim().length < 50;
          if (!trivial && text.length <= SMALL_BODY_MAX && probeStats.smallDumped < 8) {
            probeStats.smallDumped++;
            for (let i = 0; i < text.length; i += 500) {
              console.log(`[${DISCOVERY_SITE}-PROBE]   b[${i}]: ${text.slice(i, i + 500)}`);
            }
          }
        }
      }
      return;
    }
    if (PROBE_SKIP.test(url)) { probeStats.skipped++; return; }

    const head = text.slice(0, 200).trim();
    if (!head.startsWith("{") && !head.startsWith("[")) {
      probeStats.nonJson++;
      // Evenue (Paciolan) is server-rendered, so its inventory may well be
      // HTML. Name the biggest few so a non-JSON payload is not invisible.
      // Words that tell a listings payload apart from a skin, a map or a
      // config. Counted before the size test, because on this site the size
      // test is the thing that would hide it: the one known data call is 14kB
      // of multi-statement JavaScript, under the 20kB floor that was set for
      // Evenue's server-rendered pages.
      const tokens = ["price", "section", "row", "seat", "quantity",
        "ticket", "avail", "level", "zone", "tier", "package"];
      const counts = tokens
        .map((t) => {
          const n = (text.match(new RegExp(t, "gi")) || []).length;
          return n ? `${t}=${n}` : null;
        })
        .filter(Boolean);
      const looksLikeInventory = counts.length >= 2;
      if ((text.length > 20000 || looksLikeInventory) && probeStats.htmlReported < 8) {
        probeStats.htmlReported++;
        const key = String(url).split("?")[0];
        if (!probeBest.has("html:" + key)) {
          probeBest.set("html:" + key, text.length);
          console.log(`[${DISCOVERY_SITE}-PROBE] non-JSON ${(text.length / 1024).toFixed(1)}kB ${toAbsoluteUrl(url)}`);
          // Tables are how a CGI site lists tickets.
          const tables = (text.match(/<table/gi) || []).length;
          const rows = (text.match(/<tr[\s>]/gi) || []).length;
          console.log(`[${DISCOVERY_SITE}-PROBE]   html: ${tables} tables, ${rows} rows`);
          // Which inventory words are in here at all. A body with 50 prices
          // and 50 sections is the listings however it is wrapped, and a body
          // with none is a skin or a map — that is the call this answers, and
          // 120 characters of the opening could not.
          console.log(`[${DISCOVERY_SITE}-PROBE]   tokens: ${counts.join(" ") || "(none)"}`);
          // Enough of the opening to see the structure rather than guess at
          // it. Markup collapses to nothing useful, so HTML keeps the short
          // form and everything else gets the longer one.
          const dump = tables ? 200 : 1400;
          console.log(`[${DISCOVERY_SITE}-PROBE]   starts: ${text.slice(0, dump).replace(/\s+/g, " ")}`);
          // Where a price-looking number first appears, with its surroundings:
          // on a wrapped payload this is usually the listing record itself.
          // " and ' rather than a literal quote: extract-fn.js cannot
          // tell a regex from a string, so a quote character in here makes it
          // miscount this function's braces and the probe suites lose it.
          const money = text.match(/[\s\x22\x27:,{[]([0-9]{2,5}(?:\.[0-9]{2})?)\s*[,}\]\x22\x27]/);
          if (money) {
            const at = Math.max(0, money.index - 180);
            console.log(`[${DISCOVERY_SITE}-PROBE]   first number in context: ` +
              `${text.slice(at, money.index + 220).replace(/\s+/g, " ")}`);
          }
        }
      }
      return;
    }

    // One line per endpoint, not per call — these pages refetch on filtering.
    // But re-report when a substantially larger payload arrives on the same
    // path: that is the full inventory arriving after a filtered query.
    const key = String(url).split("?")[0];
    const prev = probeBest.get(key) || 0;
    if (prev && text.length < prev * 2) { probeStats.dup++; return; }
    probeBest.set(key, Math.max(prev, text.length));
    probeStats.reported++;
    if (prev) {
      console.log(`[${DISCOVERY_SITE}-PROBE] (same path, ` +
        `${(text.length / 1024).toFixed(1)}kB vs ${(prev / 1024).toFixed(1)}kB before — larger, reporting)`);
    }

    const tag = `[${DISCOVERY_SITE}-PROBE]`;
    let parsed = null;
    try { parsed = JSON.parse(text); } catch (e) {}

    const shape = !parsed ? "(unparsed)"
      : Array.isArray(parsed)
        ? `array[${parsed.length}] of ${Object.keys(parsed[0] || {}).slice(0, 12).join(",")}`
        : Object.keys(parsed).slice(0, 18).join(",");

    const abs = toAbsoluteUrl(url);
    const base = abs.split("?")[0];
    if (base.length <= 150) {
      console.log(`${tag} ${(text.length / 1024).toFixed(1)}kB ${base}`);
    } else {
      // Chunked for the same reason the query string is: the console elides a
      // long line mid-way, and on ISM urls the elided middle is the part that
      // names the event.
      console.log(`${tag} ${(text.length / 1024).toFixed(1)}kB (path in ${Math.ceil(base.length / 150)} parts)`);
      for (let i = 0; i < base.length; i += 150) {
        console.log(`${tag}   p[${i}]: ${base.slice(i, i + 150)}`);
      }
    }
    const query = abs.split("?")[1];
    // Chopped into chunks the console will not elide mid-line.
    if (query) {
      for (let i = 0; i < query.length; i += 160) {
        console.log(`${tag}   q[${i}]: ${query.slice(i, i + 160)}`);
      }
    }
    console.log(`${tag}   keys: ${shape.slice(0, 300)}`);

    // Dump every parsed JSON payload. An earlier version gated this on
    // key names looking like inventory, which silently skipped Evenue's
    // 2.3MB seat-availability response — it encodes seats POSITIONALLY
    // (arrays of arrays), so no "price"/"section" key ever appears.
    // PROBE_SKIP, the size floor and the dedupe keep the volume sane, and
    // dumpShape caps its own output.
    if (parsed) {
      const shown = dumpShape(parsed, tag);
      if (!shown && text.length <= RAW_BODY_MAX) {
        // Nothing array-shaped to sample, but small enough to just read.
        for (let i = 0; i < text.length; i += 500) {
          console.log(`${tag}   raw[${i}]: ${text.slice(i, i + 500)}`);
        }
      }
    }
  }

  // Objects keyed by id, rather than arrays of records. Report the biggest of
  // them and one real entry, so a keyed payload is as visible as a list.
  function dumpMaps(parsed, tag) {
    const maps = [];
    (function walk(node, path, depth) {
      if (!node || typeof node !== "object" || Array.isArray(node) || depth > 5) return;
      const keys = Object.keys(node);
      // Values may be objects OR strings. ISM ships tilde-delimited rows as
      // strings keyed by id, and requiring object values meant sectionData
      // (648kB) reported "nothing to sample" three runs running.
      const useful = keys.filter((k) => {
        const v = node[k];
        return (v && typeof v === "object") || (typeof v === "string" && v.length > 8);
      });
      if (keys.length >= 3 && useful.length >= Math.min(3, keys.length)) {
        maps.push({ path: path || "(root)", count: keys.length, keys, node });
      }
      for (const k of keys.slice(0, 40)) walk(node[k], path ? `${path}.${k}` : k, depth + 1);
    })(parsed, "", 0);

    if (!maps.length) {
      // Last resort: a long string somewhere in the payload. ISM's delimited
      // blobs arrive this way, and reporting "nothing to sample" hid one.
      let longest = null;
      (function findStrings(node, path, depth) {
        if (!node || typeof node !== "object" || depth > 5) return;
        for (const k of Object.keys(node).slice(0, 40)) {
          const v = node[k];
          const p2 = path ? `${path}.${k}` : k;
          if (typeof v === "string" && v.length > 200) {
            if (!longest || v.length > longest.value.length) longest = { path: p2, value: v };
          } else if (v && typeof v === "object") {
            findStrings(v, p2, depth + 1);
          }
        }
      })(parsed, "", 0);

      if (longest) {
        console.log(`${tag}   long string @ ${longest.path} (${longest.value.length} chars):`);
        for (let i = 0; i < Math.min(longest.value.length, 1500); i += 500) {
          console.log(`${tag}   t[${i}]: ${longest.value.slice(i, i + 500)}`);
        }
        return true;
      }
      console.log(`${tag}   (no arrays, keyed maps or long strings to sample)`);
      return false;
    }

    maps.sort((a, b) => b.count - a.count);
    console.log(`${tag}   --- ${maps.length} keyed map(s), largest first ---`);
    for (const m of maps.slice(0, 4)) {
      console.log(`${tag}   ${m.count} keys @ ${m.path} :: ${m.keys.slice(0, 12).join(",")}`);
    }

    const best = maps[0];
    // Sample a few entries, not one: a keyed payload is often uniform, and one
    // entry does not show whether values vary by section.
    for (const sampleKey of best.keys.slice(0, 2)) {
      const sample = best.node[sampleKey];
      console.log(`${tag}   SAMPLE ${best.path}["${sampleKey}"]:`);
      const json = typeof sample === "string" ? sample : JSON.stringify(sample);
      for (let i = 0; i < Math.min(json.length, 1500); i += 500) {
        console.log(`${tag}   m[${i}]: ${json.slice(i, i + 500)}`);
      }
    }
    return true;
  }

  function dumpShape(parsed, tag) {
    const arrays = [];
    (function walk(node, path, depth) {
      if (!node || typeof node !== "object" || depth > 6) return;
      if (Array.isArray(node)) {
        const first = node.find((v) => v && typeof v === "object");
        arrays.push({
          path: path || "(root)",
          count: node.length,
          keys: first ? Object.keys(first) : [],
          sample: first || null,
          parent: node,
        });
        if (first) walk(first, `${path}[0]`, depth + 1);
        return;
      }
      for (const k of Object.keys(node)) walk(node[k], path ? `${path}.${k}` : k, depth + 1);
    })(parsed, "", 0);

    arrays.sort((a, b) => b.count - a.count);
    console.log(`${tag}   --- ${arrays.length} arrays, largest first ---`);
    for (const a of arrays.slice(0, 10)) {
      console.log(`${tag}   ${a.count} @ ${a.path} :: ${a.keys.slice(0, 22).join(",")}`);
    }

    // The inventory array is not always the biggest — StubHub's `items` (the
    // listings) is smaller than `sellerListingNotes`. Score on element key
    // names instead and sample the best match.
    const score = (a) => {
      const k = a.keys.join(",").toLowerCase();
      let n = 0;
      if (/section/.test(k)) n += 2;
      if (/row|row[A-Z_]|rowid/i.test(a.keys.join(" "))) n += 2;
      if (/seat/.test(k)) n += 1;
      if (/price|amount|fee|cost/.test(k)) n += 3;
      if (/quantity|qty|availabletickets/.test(k)) n += 2;
      return n;
    };
    const ranked = arrays.filter((a) => a.sample).sort((a, b) => score(b) - score(a) || b.count - a.count);

    // Sample the top few arrays. Scoring alone is not enough: Evenue encodes
    // seats POSITIONALLY, so its 49k-row array has keys "0","1","2"… and
    // always scores 0. Print samples regardless, largest first, or the one
    // payload we actually want stays invisible.
    const picks = ranked.slice(0, 3);
    if (!picks.length) {
      // No arrays — but a payload can be a MAP keyed by id, which is how ISM
      // ships sectionData (550kB) and the venues list. Reporting "no arrays"
      // and stopping hid both.
      return dumpMaps(parsed, tag);
    }

    for (const pick of picks) {
      const scored = score(pick);
      // The best-scoring array is the one most likely to BE the inventory, so
      // it gets a much longer sample than the runners-up.
      const isTop = pick === picks[0];
      console.log(`${tag}   CANDIDATE ${pick.path} (${pick.count} items, score ${scored})`);
      if (pick.keys.length) console.log(`${tag}   ALL KEYS: ${pick.keys.join(",").slice(0, 600)}`);

      // A positional row tells you nothing on its own — you need several to
      // infer what each column means. Print three.
      if (Array.isArray(pick.sample)) {
        console.log(`${tag}   POSITIONAL, ${pick.sample.length} columns; first 3 rows:`);
        const parent = pick.parent || [];
        for (let r = 0; r < Math.min(3, parent.length); r++) {
          console.log(`${tag}   r${r}: ${JSON.stringify(parent[r]).slice(0, 400)}`);
        }
      } else {
        // Sample first / middle / last, not just [0]. Feeds are commonly
        // grouped, so element 0 is often unrepresentative — TickPick sorts
        // parking passes ahead of tickets, and a single sample there would
        // have described the wrong kind of row entirely.
        const parent = pick.parent || [];
        const objs = parent.filter((v) => v && typeof v === "object");
        const picks = [];
        const want = [0, Math.floor(objs.length / 2), objs.length - 1];
        for (const i of want) {
          if (objs[i] !== undefined && !picks.includes(objs[i])) picks.push(objs[i]);
        }
        // Blind spot #6, found on Gametime: this was a flat 1000-char cap, and
        // a listing there runs past it — so `seats`, `spot` and everything
        // after them was invisible, which is to say the section and row were.
        // The five earlier sites all happened to fit, which is exactly why the
        // cap survived that long.
        //
        // The top candidate's FIRST element is now printed whole, because that
        // is the row whose field meanings have to be worked out. Its other two
        // samples, and the runners-up, keep a shorter cap: those exist to show
        // that element 0 is representative, and printing three 4kB objects per
        // array would push the real payload out of the console buffer.
        const TOP_FIRST_CHARS = 4000;
        const OTHER_CHARS = 1000;
        picks.forEach((obj, n) => {
          const json = JSON.stringify(obj);
          const label = n === 0 ? "first" : n === picks.length - 1 ? "last" : "middle";
          const cap = (isTop && n === 0) ? TOP_FIRST_CHARS : OTHER_CHARS;
          const shown = Math.min(json.length, cap);
          for (let i = 0; i < shown; i += 500) {
            console.log(`${tag}   ${label}[${i}]: ${json.slice(i, i + 500)}`);
          }
          if (json.length > shown) {
            console.log(`${tag}   ${label}[...]: truncated at ${shown} of ${json.length} chars`);
          }
        });
      }
    }
    return true;
  }

  // Pages may call fetch/XHR with a relative URL — SeatGeek requests
  // "/api/event_listings_v2?…" that way. Everything downstream (siteFromUrl,
  // extractParam) builds a `new URL()`, which throws on a relative string and
  // silently drops the capture, so resolve before posting. Absolute URLs pass
  // through unchanged.
  function toAbsoluteUrl(u) {
    try {
      return new URL(String(u), window.location.href).href;
    } catch (e) {
      return String(u);
    }
  }

  // SeatGeek and StubHub inventory responses carry no event name/date, so
  // attach what the adapter reads off the page. Undefined elsewhere: the FIFA
  // paths get match info from their own API, and Ticketmaster attaches it at
  // scan time.
  function pageEventInfo() {
    try {
      // AM has no JSON-LD; its own API is the only source.
      if (isTicketmasterAM && window.__amEventInfo && window.__amEventInfo.name) {
        const i = window.__amEventInfo;
        return { name: i.name, date: i.date || null, venue: i.venue || null };
      }
      const adapter = isSeatGeek ? window.__seatgeekAdapter
        : isStubHub ? window.__stubhubAdapter
        : isEvenue ? window.__evenueAdapter
        : isTickPick ? window.__tickpickAdapter
        : isAxs ? window.__axsAdapter
        : isGametime ? window.__gametimeAdapter
        : isGoTickets ? window.__goticketsAdapter
        : isTicketsForLess ? window.__ticketsforlessAdapter
        : isRuthEckerd ? window.__rutheckerdAdapter
        : isStarlight ? window.__starlightAdapter
        : isOnLocation ? window.__onlocationAdapter
        : isVividSeats ? window.__vividseatsAdapter
        : null;
      return adapter ? adapter.getEventInfo() : undefined;
    } catch (e) {
      return undefined;
    }
  }

  // ─── JSONP (discovery only) ─────────────────────────────────
  // The blind spot that cost On Location a whole round. The probe hooks fetch,
  // XHR and WebSocket; JSONP uses none of them. The page sets a global, appends
  // a script whose src names it, and the server answers by CALLING that global
  // — so the payload never passes through anything the probe watches. The first
  // On Location round reported 76 responses and not one of its own API calls.
  //
  // Two halves, both passive: name every injected script (the url alone says
  // which endpoints exist), and wrap the callback global so its arguments can
  // be reported when they arrive. Nothing is re-requested.
  if (DISCOVERY_SITE) {
    const jsonpWatched = {};
    const jsonpSeenSrc = {};
    let jsonpReported = 0;

    // Report one argument the page was handed, through the same shape
    // reporting every other response gets.
    const reportJsonpArg = (name, i, value) => {
      if (jsonpReported > 40) return;
      jsonpReported++;
      let text;
      try {
        // Seatics hands back its own map object, which carries functions and
        // can self-reference; a throw here must not break the page's callback.
        text = JSON.stringify(value);
      } catch (e) {
        text = null;
      }
      if (text == null) {
        console.log(`[${DISCOVERY_SITE}-PROBE] jsonp ${name} arg${i}: ` +
          `not serialisable (${typeof value})`);
        return;
      }
      probeStats.jsonp++;
      console.log(`[${DISCOVERY_SITE}-PROBE] jsonp ${name} arg${i}: ${text.length}B`);
      // A pseudo-url so the dedupe key and every existing report work unchanged.
      probeResponse(`jsonp://${name}/arg${i}`, text);
    };

    const watchJsonpGlobal = (name) => {
      if (!name || jsonpWatched[name]) return;
      jsonpWatched[name] = true;
      let held = window[name];
      const wrap = (fn) => {
        if (typeof fn !== "function" || fn.__probeWrapped) return fn;
        const wrapped = function () {
          try {
            for (let i = 0; i < arguments.length; i++) {
              reportJsonpArg(name, i, arguments[i]);
            }
          } catch (e) {
            console.log(`[${DISCOVERY_SITE}-PROBE] jsonp ${name} report failed: ` +
              (e && e.message));
          }
          return fn.apply(this, arguments);
        };
        wrapped.__probeWrapped = true;
        return wrapped;
      };
      held = wrap(held);
      try {
        // Defined as an accessor so the callback is wrapped whenever the page
        // assigns it, which for a JSONP library is just before the script goes
        // in. Catching the assignment is the only reliable moment: the global
        // is often deleted again the instant it has fired.
        Object.defineProperty(window, name, {
          configurable: true,
          get: function () { return held; },
          set: function (fn) { held = wrap(fn); },
        });
        console.log(`[${DISCOVERY_SITE}-PROBE] watching jsonp callback ${name}`);
      } catch (e) {
        console.log(`[${DISCOVERY_SITE}-PROBE] could not watch ${name}: ` + (e && e.message));
      }
    };

    // The callback name On Location passes to its own JSONP fetches, taken
    // from the app bundle (jsonpCallbackFunction: "callbackApiResponse"). Set
    // up before the page runs so the assignment cannot be missed.
    watchJsonpGlobal("callbackApiResponse");

    const noteScript = (el) => {
      let src = "";
      try { src = String(el.src || el.getAttribute("src") || ""); } catch (e) { return; }
      if (!src || src.indexOf("http") !== 0) return;
      const clean = src.split("?")[0];
      if (PROBE_SKIP.test(clean)) return;
      if (jsonpSeenSrc[clean]) return;
      jsonpSeenSrc[clean] = true;
      // Only the page's own origin is worth naming: a third-party tag's script
      // urls are noise, and there are dozens of them.
      const sameOrigin = src.indexOf(window.location.origin) === 0;
      let cb = null;
      try {
        const qs = new URLSearchParams(src.split("?")[1] || "");
        cb = qs.get("callback") || qs.get("jsonp") || qs.get("callbackName");
      } catch (e) { /* a src that is not a parseable url */ }
      if (cb) watchJsonpGlobal(cb);
      if (sameOrigin || cb) {
        console.log(`[${DISCOVERY_SITE}-PROBE] script ${cb ? "JSONP " : ""}` +
          `${src.slice(0, 200)}`);
      }
    };

    try {
      document.querySelectorAll("script[src]").forEach(noteScript);
      new MutationObserver((records) => {
        for (const r of records) {
          for (const n of r.addedNodes || []) {
            if (n && n.tagName === "SCRIPT") noteScript(n);
          }
        }
      }).observe(document.documentElement || document, { childList: true, subtree: true });
    } catch (e) {
      console.log(`[${DISCOVERY_SITE}-PROBE] script watch failed: ` + (e && e.message));
    }
  }

  // ─── WebSocket (discovery only) ──────────────────────────────────────────
  // The last unwatched channel. initialize/buy hands the page an AppSync
  // subscriptionUrl, and everything fetched over HTTP describes the venue —
  // seat GEOMETRY, seat ADJACENCY, per-section counts — but never says which
  // individual seats are for sale. A live seat-status feed would explain that,
  // and it would be invisible to a fetch/XHR hook.
  //
  // Messages are usually small, so there is no size floor here; the cap is on
  // count instead, since a status feed can be chatty.
  if (DISCOVERY_SITE && typeof WebSocket !== "undefined") {
    const NativeWebSocket = WebSocket;
    let wsLogged = 0;
    const WS_MAX = 25;

    function patchedWebSocket(url, protocols) {
      const ws = protocols === undefined
        ? new NativeWebSocket(url)
        : new NativeWebSocket(url, protocols);
      console.log(`[${DISCOVERY_SITE}-PROBE] websocket open ${String(url).slice(0, 140)}`);
      ws.addEventListener("message", (e) => {
        if (wsLogged >= WS_MAX) return;
        const data = typeof e.data === "string" ? e.data : "(binary)";
        // Keepalives dominate otherwise.
        if (data.length < 12 || /"type"\s*:\s*"ka"/.test(data)) return;
        wsLogged++;
        for (let i = 0; i < Math.min(data.length, 1200); i += 400) {
          console.log(`[${DISCOVERY_SITE}-PROBE]   ws[${i}]: ${data.slice(i, i + 400)}`);
        }
        if (wsLogged === WS_MAX) {
          console.log(`[${DISCOVERY_SITE}-PROBE] websocket: ${WS_MAX} messages logged, stopping`);
        }
      });
      return ws;
    }
    patchedWebSocket.prototype = NativeWebSocket.prototype;
    for (const k of ["CONNECTING", "OPEN", "CLOSING", "CLOSED"]) {
      patchedWebSocket[k] = NativeWebSocket[k];
    }
    try {
      window.WebSocket = patchedWebSocket;
    } catch (e) {
      console.log(`[${DISCOVERY_SITE}-PROBE] could not patch WebSocket: ${e && e.message}`);
    }
  }

  // Capture headers from real requests so the scan can reuse them
  let capturedHeaders = null;

  // The whole request behind the first inventory response: method, url and
  // body. StubHub sends its filters in a POST body rather than the query
  // string — the response echoes `quantity`, `sections` and `sectionIds` back —
  // so broadening by editing query parameters alone can never work there.
  let capturedRequest = null;

  function rememberRequest(url, method, body) {
    if (capturedRequest) return;
    if (typeof body !== "string" || !body) return;
    capturedRequest = { url: String(url), method: String(method || "GET").toUpperCase(), body };
  }

  // ─── Pull the rest of the inventory ──────────────────────────────────────
  // Some sites answer their first inventory request with a FILTERED subset —
  // StubHub's query string carries sections, rows and quantity — so a single
  // capture is a slice of the event. Everything still arrives eventually,
  // because background.js merges each capture into the stored seats, but only
  // as fast as someone clicks around the page, which is far too slow to be
  // useful.
  //
  // So after the page's own request lands, re-issue it broadened. This runs in
  // the page's own context: same origin, same cookies, and the headers the page
  // itself sent, so it is the page's request repeated rather than a forged one.
  // That matters — these endpoints sit behind Talos and DataDome, which is why
  // the adapters never built a request from scratch.
  //
  // Only sites that actually need it are listed. SeatGeek returns the full set
  // on its first request, so it is deliberately absent: extra requests to a
  // bot-protected endpoint for no gain is a bad trade.
  const FOLLOW_UP_SITES = {
    stubhub: {
      tag: "SH",
      listingsKey: "items",
      // Observed live. The request is:
      //   POST /<slug>/event/<id>/?quantity=2
      //   {Method, EventId, Quantity, EstimatedFees, InstantDelivery, ListingIds}
      //
      // It is not "give me the inventory" — it is "give me details for THESE
      // listing ids". The page holds all 591 and asks for ten at a time as you
      // scroll, which is why clicking around slowly fills the dashboard.
      //
      // So the thing to remove is ListingIds, in the hope the endpoint answers
      // with everything when not asked for a specific set. Quantity is NOT
      // removed: doing that returned zero listings. Variants are tried in
      // order and the first that returns more than the page got wins.
      bodyVariants: [
        { drop: ["listingids"], label: "without ListingIds" },
        { drop: ["listingids", "quantity"], label: "without ListingIds or Quantity" },
        { drop: ["listingids"], set: { Quantity: 0 }, label: "without ListingIds, Quantity=0" },
      ],
      // Editing the query string is pointless here and actively harmful:
      // dropping `quantity` from it returns an HTML page, not JSON.
      queryStrategies: false,
      dropParams: [],
      sizeParams: [],
      indexParams: [],
    },
    gametime: {
      tag: "GT",
      listingsKey: "listings",
      // A plain GET, so there is no body to rewrite — the filters are all in
      // the query string:
      //   /v3/listings/<id>?all_in_pricing=true&quantity=2&jitter_cheapest=0
      //
      // `quantity` is the one that narrows the inventory: the page asks for
      // whatever the quantity selector is set to, and the response comes back
      // holding only listings sold in that lot size. Dropping it asks the same
      // endpoint for the unfiltered set.
      //
      // `all_in_pricing` is deliberately NOT dropped. It is not a filter, it
      // decides whether price.total is the all-in figure or the pre-fee one,
      // and losing it would silently change what every captured price MEANS
      // rather than how many of them arrive.
      bodyVariants: null,
      queryStrategies: true,
      // NOT dropped: the endpoint answers HTTP 400 without it. Confirmed live —
      // both non-credentialed attempts reached the server and both were
      // refused, so `quantity` is required rather than merely honoured.
      dropParams: [],
      // Swept instead. The page asks for whatever its quantity selector shows
      // and gets back only listings sold in that lot size, so the way to the
      // whole event is to ask once per lot size. 1-8 covers what the selector
      // offers; each response is merged and duplicates are dropped by listing
      // id, so overlapping lot sizes cost a request, not correctness.
      sweepParam: { name: "quantity", values: [1, 2, 3, 4, 5, 6, 7, 8] },
      // No page-size or offset parameter was observed on this endpoint; the
      // first response carried 300 listings in one go.
      sizeParams: [],
      indexParams: [],
    },
  };

  const FOLLOW_UP_MAX_PAGES = 10;
  // 30 batches of ten covers ~300 listings beyond the first page. Bounded so a
  // huge event cannot turn into hundreds of requests at a protected endpoint.
  const FOLLOW_UP_MAX_BATCHES = 40;
  // Ids per request. Larger than the ten the page uses, because the endpoint
  // takes a list and fewer round trips is both faster and gentler.
  const FOLLOW_UP_BATCH_SIZE = 25;
  const FOLLOW_UP_WIDE_PAGE = 1000;
  let followUpDone = false;

  function followUpConfig() {
    return isStubHub ? FOLLOW_UP_SITES.stubhub
      : isGametime ? FOLLOW_UP_SITES.gametime
      : null;
  }

  // The biggest number under a total-looking key, at any depth. Sites move this
  // between response versions, so match on the key name rather than a fixed
  // path — but never on `per_page`, `page_size` or `total_pages`, which look
  // like totals and are not counts of listings.
  //
  // `skipKey` is the listings array itself, and skipping it is not an
  // optimisation. A Gametime listing holds price: { total: 3000, ... } — cents
  // — so walking into the array made a $30.00 seat look like a reported total
  // of 3000. On an event whose listing count exceeded its top price in cents,
  // `have >= total` would then read as "the first response already holds
  // everything" and cancel the follow-up outright. A total is always a sibling
  // of the collection it counts, never a field inside its elements.
  function inventoryTotal(node, depth, skipKey) {
    if (!node || typeof node !== "object" || (depth || 0) > 4) return null;
    let best = null;
    Object.keys(node).forEach((key) => {
      if (skipKey && key === skipKey) return;
      const value = node[key];
      if (typeof value === "number" && value > 0 && /total|count/i.test(key)
          && !/page|per|size/i.test(key)) {
        if (best == null || value > best) best = value;
      } else if (value && typeof value === "object") {
        const inner = inventoryTotal(value, (depth || 0) + 1, skipKey);
        if (inner != null && (best == null || inner > best)) best = inner;
      }
    });
    return best;
  }

  function postInventory(url, body) {
    window.postMessage(
      { type: "FIFA_TICKET_SCOUT", url: toAbsoluteUrl(url), body,
            eventInfo: pageEventInfo(),
            // ISM urls name no event; pair the payload with the id we resolved.
            amEventId: isTicketmasterAM ? amUrlToken() : undefined,
            axsPageId: isAxs ? axsPageEventId() : undefined },
      "*"
    );
  }

  // How to repeat the page's request, best fidelity first.
  //
  // This was a single attempt — captured headers plus credentials — which is
  // right for StubHub and fails outright on Gametime. The page is served from
  // gametime.co while the API lives on mobile.gametime.co, so the follow-up is
  // cross-origin, and there `credentials: "include"` is rejected by the
  // browser whenever the server answers with `Access-Control-Allow-Origin: *`.
  // Replayed headers can fail the same way by forcing a preflight the endpoint
  // does not answer. Both surface identically, as a bare "Failed to fetch",
  // which is what stopped the whole follow-up with 283 of the listings in
  // hand.
  //
  // So each combination is tried in turn. Fidelity first, because a request
  // that looks exactly like the page's own is the one most likely to be served
  // by a bot-protected endpoint; the plainer attempts are the fallback, not
  // the preference.
  function fetchStrategies() {
    const out = [];
    if (capturedHeaders) {
      out.push({ label: "page headers + cookies", headers: capturedHeaders, credentials: "include" });
      out.push({ label: "page headers, no cookies", headers: capturedHeaders, credentials: "omit" });
    }
    out.push({ label: "cookies only", credentials: "include" });
    out.push({ label: "plain request", credentials: "omit" });
    return out;
  }

  // The combination that worked last time, so a sweep does not re-fail its way
  // down the list on every request. Gametime's quantity sweep is eight calls,
  // and without this each one first burned a request on the credentialed
  // attempt the browser always rejects — double the traffic to a
  // bot-protected endpoint for a refusal that was already known.
  let workingStrategy = null;

  async function fetchInventory(url) {
    // `originalFetch` is declared further down, with the fetch patch. That is
    // fine because nothing here runs at load time — the first call comes from
    // inside the hook, long after. Do not call this during setup.
    const tag = (followUpConfig() || {}).tag || "FU";
    const all = fetchStrategies();
    // Whatever worked last goes first; the rest stay in order behind it, so a
    // strategy that stops working falls back rather than failing outright.
    const strategies = workingStrategy
      ? [workingStrategy].concat(all.filter((s) => s.label !== workingStrategy.label))
      : all;
    let lastError = null;

    for (let i = 0; i < strategies.length; i++) {
      const s = strategies[i];
      try {
        const init = { credentials: s.credentials };
        if (s.headers) init.headers = s.headers;
        const response = await originalFetch.call(window, url, init);
        if (!response.ok) throw new Error("HTTP " + response.status);
        const json = await response.json();
        if (i > 0 || !workingStrategy) {
          console.log(`[${tag}] follow-up succeeded with "${s.label}"`);
        }
        workingStrategy = s;
        return json;
      } catch (e) {
        lastError = e;
        // Named, so the next round trip is not blind about which combination
        // the endpoint actually refused.
        console.log(`[${tag}] follow-up attempt "${s.label}" failed: ${e && e.message}`);
        // It stopped working; do not keep leading with it.
        if (workingStrategy && s.label === workingStrategy.label) workingStrategy = null;
      }
    }
    throw lastError || new Error("no fetch strategy succeeded");
  }

  // Every listing id anywhere in a response.
  //
  // StubHub's detail endpoint answers only for the ids it is given, and
  // re-posting without ListingIds returns nothing — so the way to get the rest
  // is to find the ids and ask for them. Hovering a section makes the page
  // request that section's listings, which means the page already holds every
  // id; the response that seeds it should carry them too.
  //
  // Matched on key name rather than a fixed path, since the ids may sit under
  // ListingIds, or as `id` on objects inside a listings/sections array.
  function harvestListingIds(node, out, depth) {
    if (!node || typeof node !== "object" || (depth || 0) > 6) return;
    if (Array.isArray(node)) {
      node.forEach((n) => harvestListingIds(n, out, (depth || 0) + 1));
      return;
    }
    Object.keys(node).forEach((key) => {
      const value = node[key];
      if (/^listing_?ids?$/i.test(key)) {
        const list = Array.isArray(value) ? value : [value];
        list.forEach((v) => {
          if (v != null && (typeof v === "number" || typeof v === "string")) out.add(String(v));
        });
        return;
      }
      // An array of listing-shaped objects: take their ids.
      if (Array.isArray(value) && /listing/i.test(key)) {
        value.forEach((entry) => {
          const id = idOf(entry);
          if (id != null) out.add(String(id));
        });
      }
      harvestListingIds(value, out, (depth || 0) + 1);
    });
  }

  // Page-side shape describer. background.js has its own; this one exists so a
  // rejected batch can name what came back instead of failing silently.
  function describeShapeLite(value, depth) {
    if (value === null) return "null";
    if (Array.isArray(value)) {
      return `array(${value.length}` +
        (value.length && depth > 0 ? " of " + describeShapeLite(value[0], depth - 1) : "") + ")";
    }
    if (typeof value === "object") {
      const keys = Object.keys(value);
      const shown = keys.slice(0, 8);
      if (depth <= 0) return `{${shown.join(",")}${keys.length > 8 ? ",…" : ""}}`;
      return `{${shown.map((k) => `${k}:${describeShapeLite(value[k], depth - 1)}`).join(",")}` +
        `${keys.length > 8 ? ",…" : ""}}`;
    }
    if (typeof value === "string") return value.length > 40 ? "string" : JSON.stringify(value);
    return typeof value;
  }


  function listingsOf(body, key) {
    // StubHub answers the page's own request with {items:[...]} but answers a
    // ListingIds request with a BARE ARRAY of the same listing objects. Reading
    // only `items` made a working batch look like an empty one, which is what
    // stopped the sweep on its first pass.
    if (Array.isArray(body)) return body;
    const list = body && body[key];
    return Array.isArray(list) ? list : null;
  }

  function idOf(listing) {
    if (!listing || typeof listing !== "object") return null;
    return listing.id != null ? listing.id
      : listing.listingId != null ? listing.listingId
      : null;
  }

  async function maybeFollowUp(rawUrl, body) {
    const config = followUpConfig();
    if (!config || followUpDone) return;
    const first = listingsOf(body, config.listingsKey);
    if (!first || !first.length) return;

    const tag = config.tag;
    let url;
    try {
      url = new URL(toAbsoluteUrl(rawUrl));
    } catch (e) {
      console.log(`[${tag}] follow-up: could not parse the request url — skipping`);
      followUpDone = true;
      return;
    }
    // Set only once the request is understood. Setting it earlier meant an
    // early return disabled follow-up for the whole page with nothing logged,
    // which is indistinguishable from the code never running at all.
    followUpDone = true;

    const have = first.length;
    const total = inventoryTotal(body, 0, config.listingsKey);
    const params = [...url.searchParams.keys()];

    // The request is what has to be broadened, so describe it fully: the query
    // string, the method, and the body's field names. noteCapture() strips the
    // query for brevity, which hid exactly this.
    let requestBody = null;
    if (capturedRequest && capturedRequest.method !== "GET") {
      try { requestBody = JSON.parse(capturedRequest.body); } catch (e) { requestBody = null; }
    }
    const bodyKeys = requestBody && typeof requestBody === "object" && !Array.isArray(requestBody)
      ? Object.keys(requestBody) : null;

    console.log(`[${tag}] inventory: ${have} in this response` +
      (total != null ? `, ${total} reported for the event` : ", no total reported"));
    console.log(`[${tag}] request: ${capturedRequest ? capturedRequest.method : "GET"} ` +
      `${url.pathname}${url.search || " (no query)"}` +
      (bodyKeys ? ` | body fields: ${bodyKeys.join(", ")}` : "") +
      (capturedRequest && !bodyKeys && capturedRequest.method !== "GET"
        ? ` | body is not JSON: ${capturedRequest.body.slice(0, 120)}` : ""));

    if (total != null && have >= total) {
      console.log(`[${tag}] first response already holds everything — no follow-up needed`);
      return;
    }

    const seen = new Set();
    first.forEach((l) => { const id = idOf(l); if (id != null) seen.add(id); });

    const send = (href, page) => {
      const list = listingsOf(page, config.listingsKey) || [];
      const fresh = list.filter((l) => { const id = idOf(l); return id == null || !seen.has(id); });
      fresh.forEach((l) => { const id = idOf(l); if (id != null) seen.add(id); });
      if (fresh.length) postInventory(href, page);
      return fresh.length;
    };

    let added = 0;
    try {
      // 0a. Ask for the ids the page already knows about.
      //
      //     This is what hovering a section does by hand: the page requests
      //     that section's listings and they appear in the dashboard. Doing it
      //     in batches gets the whole event without the clicking.
      const idField = bodyKeys && bodyKeys.find((k) => /^listing_?ids?$/i.test(k));
      if (idField && capturedRequest) {
        const known = new Set();
        harvestListingIds(body, known, 0);
        // The ids the page just asked for are already captured.
        (Array.isArray(requestBody[idField]) ? requestBody[idField] : [])
          .forEach((id) => known.delete(String(id)));

        const wanted = [...known].filter((id) => !seen.has(id) && !seen.has(Number(id)));
        if (wanted.length) {
          // The page asks ten at a time, but the endpoint takes a list, so ask
          // for more per request: 351 ids is 36 round trips at ten and 15 at
          // twenty-five. Fewer requests is also gentler on a protected
          // endpoint. If the larger size turns out to be rejected, the retry
          // below falls back to exactly what the page itself uses.
          const pageSize = (Array.isArray(requestBody[idField]) ? requestBody[idField].length : 0) || 10;
          let batchSize = Math.max(pageSize, FOLLOW_UP_BATCH_SIZE);
          console.log(`[${tag}] harvested ${wanted.length} more listing id(s) from the ` +
            `response — sweeping in batches of ${batchSize}, adding any further ids ` +
            `each response turns up`);

          // A queue rather than a fixed list of batches: every response carries
          // listing ids of its own, so ids discovered along the way are added
          // and swept too. That is what reaches listings in sections the page
          // itself never requested — the first response alone only held 280 of
          // an event's 534.
          const queue = wanted.slice();
          const requested = new Set();
          let emptyBatches = 0;
          let batchNo = 0;
          let firstBatch = true;

          while (queue.length && batchNo < FOLLOW_UP_MAX_BATCHES) {
            const batch = queue.splice(0, batchSize);
            batch.forEach((id) => requested.add(id));
            batchNo++;

            const batchBody = {};
            bodyKeys.forEach((k) => { batchBody[k] = requestBody[k]; });
            batchBody[idField] = batch;
            const init = {
              method: capturedRequest.method,
              credentials: "include",
              body: JSON.stringify(batchBody),
            };
            if (capturedHeaders) init.headers = capturedHeaders;

            let page;
            try {
              const response = await originalFetch.call(window, capturedRequest.url, init);
              if (!response.ok) throw new Error("HTTP " + response.status);
              page = await response.json();
            } catch (err) {
              console.log(`[${tag}] batch ${batchNo} failed: ${err && err.message} — stopping`);
              break;
            }

            const got = (listingsOf(page, config.listingsKey) || []).length;
            const fresh = send(capturedRequest.url, page);
            added += fresh;

            if (!got) {
              if (firstBatch && batchSize > pageSize) {
                // The larger batch may simply be more than the endpoint takes.
                // Retry once at exactly the size the page itself uses before
                // concluding anything.
                console.log(`[${tag}] batch 1 empty at ${batchSize} ids ` +
                  `(response ${describeShapeLite(page, 2)}) — retrying at the ` +
                  `page's own size of ${pageSize}`);
                batch.forEach((id) => { requested.delete(id); queue.unshift(id); });
                batchSize = pageSize;
                batchNo = 0;
                firstBatch = false;
                continue;
              }
              console.log(`[${tag}] batch ${batchNo} returned no listings — ` +
                `response was ${describeShapeLite(page, 3)}. Stopping.`);
              break;
            }
            firstBatch = false;

            // Ids this response knows about that nothing has asked for yet.
            const discovered = new Set();
            harvestListingIds(page, discovered, 0);
            let queued = 0;
            discovered.forEach((id) => {
              if (requested.has(id) || seen.has(id) || seen.has(Number(id))) return;
              if (queue.indexOf(id) >= 0) return;
              queue.push(id);
              queued++;
            });
            if (queued) {
              console.log(`[${tag}] batch ${batchNo}: +${fresh} listing(s), ` +
                `${queued} new id(s) discovered (${queue.length} still queued)`);
            }

            if (!fresh) {
              // Real listings, all already captured. Not a failure, and not a
              // reason to abandon the queue.
              if (++emptyBatches >= 3) {
                console.log(`[${tag}] three batches in a row were all duplicates — stopping`);
                break;
              }
              continue;
            }
            emptyBatches = 0;
          }

          if (queue.length) {
            console.log(`[${tag}] stopped with ${queue.length} id(s) still queued ` +
              `(cap is ${FOLLOW_UP_MAX_BATCHES} batches)`);
          }

          console.log(`[${tag}] batches added ${added} listing(s)`);
          if (added) return;
        } else {
          console.log(`[${tag}] the response carries no listing ids beyond the ` +
            `${have} already captured — the full set is held by the page itself, ` +
            `not in this response`);
        }
      }

      // 0b. Broaden the request BODY. Try each variant until one returns more
      //     than the page itself got; stop at the first that does.
      if (bodyKeys && config.bodyVariants) {
        for (let v = 0; v < config.bodyVariants.length; v++) {
          const variant = config.bodyVariants[v];
          const wideBody = {};
          const removed = [];
          bodyKeys.forEach((key) => {
            if (variant.drop.indexOf(key.toLowerCase()) >= 0) { removed.push(key); return; }
            wideBody[key] = requestBody[key];
          });
          if (variant.set) Object.keys(variant.set).forEach((k) => { wideBody[k] = variant.set[k]; });
          if (!removed.length) continue;

          const init = {
            method: capturedRequest.method,
            credentials: "include",
            body: JSON.stringify(wideBody),
          };
          if (capturedHeaders) init.headers = capturedHeaders;

          let page;
          try {
            const response = await originalFetch.call(window, capturedRequest.url, init);
            if (!response.ok) throw new Error("HTTP " + response.status);
            page = await response.json();
          } catch (err) {
            console.log(`[${tag}] ${variant.label}: ${err && err.message}`);
            continue;
          }

          const got = (listingsOf(page, config.listingsKey) || []).length;
          const fresh = send(capturedRequest.url, page);
          added += fresh;
          console.log(`[${tag}] ${variant.label}: ${got} listing(s), ${fresh} new`);
          if (fresh > 0) break;
        }

        if (added) {
          console.log(`[${tag}] follow-up added ${added} listing(s) beyond the ${have} ` +
            `the page fetched itself`);
        } else {
          console.log(`[${tag}] no variant returned more than the page's own request. ` +
            `The full set (${total != null ? total : "unknown"}) is held by the page and ` +
            `requested in batches, so it will still fill in as you scroll.`);
        }
        if (added || !config.queryStrategies) return;
      }

      // 0c. Sweep a required filter across its values.
      //
      // Dropping a filter is the better move when the endpoint allows it,
      // because it is one request. This is for the endpoints that do not:
      // Gametime returns 400 without `quantity`, so the only way to the rest
      // of the inventory is to ask for each lot size in turn.
      if (config.sweepParam) {
        const name = config.sweepParam.name;
        const current = url.searchParams.get(name);
        let swept = 0;
        for (const value of config.sweepParam.values) {
          if (String(value) === String(current)) continue;   // already have it
          const next = new URL(url.href);
          next.searchParams.set(name, String(value));
          let page;
          try {
            page = await fetchInventory(next.href);
          } catch (e) {
            console.log(`[${tag}] ${name}=${value} failed: ${e && e.message}`);
            continue;
          }
          const got = (listingsOf(page, config.listingsKey) || []).length;
          const fresh = send(next.href, page);
          added += fresh;
          swept++;
          console.log(`[${tag}] ${name}=${value}: ${got} listing(s), ${fresh} new`);
        }
        if (swept) {
          console.log(`[${tag}] swept ${name} over ${swept} value(s): ` +
            `${added} listing(s) beyond the ${have} the page fetched itself`);
        }
        if (added) return;
      }

      // 1. Drop the filters from the query string, for sites that put them there.
      if (!config.queryStrategies) return;
      const dropped = params.filter((k) => config.dropParams.indexOf(k.toLowerCase()) >= 0);
      if (dropped.length) {
        const wide = new URL(url.href);
        dropped.forEach((k) => wide.searchParams.delete(k));
        const page = await fetchInventory(wide.href);
        added += send(wide.href, page);
        console.log(`[${tag}] refetched without ${dropped.join(", ")}: ` +
          `${(listingsOf(page, config.listingsKey) || []).length} listing(s), ` +
          `${added} new`);
        if (total != null && have + added >= total) {
          console.log(`[${tag}] follow-up added ${added} listing(s)`);
          return;
        }
      }

      // 2. Widen the page size, if the request carries one.
      const sizeParam = params.find((k) => config.sizeParams.indexOf(k.toLowerCase()) >= 0);
      if (sizeParam) {
        const wide = new URL(url.href);
        config.dropParams.forEach((k) => wide.searchParams.delete(k));
        wide.searchParams.set(sizeParam, String(FOLLOW_UP_WIDE_PAGE));
        const page = await fetchInventory(wide.href);
        added += send(wide.href, page);
        console.log(`[${tag}] refetched with ${sizeParam}=${FOLLOW_UP_WIDE_PAGE}: ${added} new so far`);
        if (total != null && have + added >= total) {
          console.log(`[${tag}] follow-up added ${added} listing(s)`);
          return;
        }
      }

      // 3. Walk pages until one adds nothing.
      const indexParam = params.find((k) => config.indexParams.indexOf(k.toLowerCase()) >= 0);
      if (indexParam) {
        const isOffset = /offset|start/i.test(indexParam);
        for (let i = 1; i <= FOLLOW_UP_MAX_PAGES; i++) {
          const next = new URL(url.href);
          config.dropParams.forEach((k) => next.searchParams.delete(k));
          next.searchParams.set(indexParam, String(isOffset ? have * (i + 1) : i + 1));
          const page = await fetchInventory(next.href);
          const fresh = send(next.href, page);
          if (!fresh) break;
          added += fresh;
          if (total != null && have + added >= total) break;
        }
      }

      if (!dropped.length && !sizeParam && !indexParam && !bodyKeys) {
        console.log(`[${tag}] no filter or paging parameter recognised ` +
          `(saw: ${params.join(", ") || "none"}), so the rest cannot be requested. ` +
          `Listings will still fill in as the page loads them.`);
        return;
      }

      console.log(`[${tag}] follow-up added ${added} listing(s) beyond the ${have} ` +
        `the page fetched itself`);
    } catch (e) {
      // Never break the page, and never retry into a rate limit.
      console.log(`[${tag}] follow-up stopped: ${e && e.message}. ` +
        "Listings will still fill in as the page loads them.");
    }
  }


  // Mirror our own console output to the extension's log buffer.
  //
  // This file runs in the MAIN world, where `chrome.*` does not exist — so we
  // relay each line to content.js (isolated world) via postMessage and let it
  // do the storage write.
  //
  // Two constraints shape this:
  //   1. Only forward lines carrying one of our own prefixes. Patching
  //      console.log catches the host page's logging too, and Ticketmaster is
  //      chatty enough to blow out the buffer in seconds.
  //   2. Guard re-entrancy. Our postMessage is observed by the listener below,
  //      and anything that logs while handling a message would loop forever.
  // One tag per adapter, and the probe variant of each is derived rather than
  // written out — the hand-kept list had drifted four adapters behind. GT, VS,
  // OL and STAR were all missing, so Gametime, Vivid Seats, On Location and
  // Starlight logged to the page console and nothing reached Download Logs.
  //
  // That is the worst kind of gap: the diagnostic channel is the one thing
  // used to tell "the adapter never ran" from "it ran and found nothing", and
  // for those four it always looked like the former. A Starlight page that
  // produced no lines at all was read as the extension not injecting.
  //
  // tests/log-relay-check.js fails if an adapter's tag is not in here.
  const SITE_LOG_TAGS = ["TM", "SG", "SH", "EV", "TP", "AXS", "GOT", "TFL",
    "REH", "GT", "VS", "OL", "STAR"];
  const LOG_PREFIXES = ["[FIFA Ticket Scout]", "[FIFA]"].concat(
    SITE_LOG_TAGS.map((t) => `[${t}]`),
    SITE_LOG_TAGS.map((t) => `[${t}-PROBE]`));
  const originalLog = console.log;
  let relayingLog = false;
  console.log = function (...args) {
    originalLog.apply(console, args);
    if (relayingLog) return;

    const msg = args.map((a) => {
      if (typeof a === "object" && a !== null) {
        try { return JSON.stringify(a); } catch { return String(a); }
      }
      return String(a);
    }).join(" ");

    if (!LOG_PREFIXES.some((p) => msg.startsWith(p))) return;

    relayingLog = true;
    try {
      window.postMessage({
        type: "FIFA_TICKET_SCOUT_LOG",
        line: `[${new Date().toISOString()}] ${msg}`,
      }, "*");
    } finally {
      relayingLog = false;
    }
  };

  // GoTickets listings request body, summarised for the log.
  //
  // The live request is a POST whose body the first version could not see: the
  // page passes a Request object, so `init.body` is empty and the payload sits
  // in the Request's stream. That body almost certainly carries whatever limits
  // the response — the event reports 2,554 tickets available and the response
  // held 244, with the page's own quantity selector making no difference.
  //
  // Filters are short scalars (quantity, sort, page size), so those are shown.
  // Any string longer than 40 characters is replaced by its length: the same
  // body may carry the proof-of-work answer to /rest/events/issue-challenge,
  // and these lines reach Download logs.
  function describeGoTicketsBody(text) {
    if (typeof text !== "string" || !text) return "none";
    let parsed;
    try { parsed = JSON.parse(text); } catch (e) {
      return text.length <= 200 ? text : "<" + text.length + " chars, not JSON>";
    }
    const walk = (v, depth) => {
      if (v === null || typeof v === "number" || typeof v === "boolean") return v;
      if (typeof v === "string") return v.length > 40 ? "<string, " + v.length + " chars>" : v;
      if (Array.isArray(v)) {
        return depth > 2 ? "<array, " + v.length + " items>"
          : v.slice(0, 10).map((x) => walk(x, depth + 1));
      }
      if (typeof v === "object") {
        if (depth > 2) return "<object, " + Object.keys(v).length + " keys>";
        const o = {};
        Object.keys(v).forEach((k) => { o[k] = walk(v[k], depth + 1); });
        return o;
      }
      return String(v);
    };
    return JSON.stringify(walk(parsed, 0)).slice(0, 600);
  }

  // Patch fetch
  const originalFetch = window.fetch;
  window.fetch = async function (...args) {
    const url = typeof args[0] === "string" ? args[0] : args[0]?.url || "";

    const willCapture = shouldCapture(url);

    if (willCapture) {
      const init = args[1] || {};
      rememberRequest(toAbsoluteUrl(url), init.method || "GET", init.body);
    }

    // GoTickets: how does the page ask for one quantity? The listings request
    // carries no query string, yet every listing in the response sells in
    // pairs — so the filter travels some other way, or there is no filter at
    // all. Say what the request actually carries. Header NAMES only: values
    // can hold session or bot-challenge tokens, and these lines reach logs.
    if (isGoTickets && /\/rest\/events\/\d+\/listings/.test(url)) {
      try {
        const init = args[1] || {};
        const req = typeof args[0] === "object" ? args[0] : null;
        const method = init.method || (req && req.method) || "GET";
        const h = init.headers || (req && req.headers) || {};
        const names = typeof h.keys === "function" ? Array.from(h.keys())
          : Array.isArray(h) ? h.map((p) => p[0]) : Object.keys(h);
        const where = `[GOT] listings request (fetch): ${method} ${toAbsoluteUrl(url)} | ` +
          `headers: ${names.join(",") || "none"} | body: `;
        if (typeof init.body === "string") {
          console.log(where + describeGoTicketsBody(init.body));
        } else if (init.body) {
          console.log(where + "(" + Object.prototype.toString.call(init.body) + ")");
        } else if (req && typeof req.clone === "function") {
          // Cloned synchronously, BEFORE the page's own fetch reads the
          // stream: a Request body can be read once, and reading the original
          // here would break the page's request.
          req.clone().text()
            .then((t) => console.log(where + describeGoTicketsBody(t)))
            .catch((e) => console.log(where + "(unreadable: " + (e && e.message) + ")"));
        } else {
          console.log(where + "none");
        }
      } catch (e) {
        console.log(`[GOT] could not describe the listings request: ${e && e.message}`);
      }
    }

    // Capture headers from any seatmap request the page makes
    if (willCapture && !capturedHeaders) {
      const init = args[1] || {};
      if (init.headers) {
        capturedHeaders = init.headers instanceof Headers
          ? Object.fromEntries(init.headers.entries())
          : { ...init.headers };
        console.log("[FIFA Ticket Scout] Captured request headers");
      }
    }

    const response = await originalFetch.apply(this, args);

    // Where Ticketmaster loads a seat map, the page fetches ISMDS facets
    // itself; hand the body to the adapter, which keeps it and uses it only if
    // its own request is refused. The adapter drops the ones that are its own
    // requests coming back -- they arrive here too, and an echo of a request
    // that worked is no use as a fallback for one that did not.
    // Nothing is sent to the service worker here — passive capture stays off.
    if (isTicketmaster && String(url).indexOf('/api/ismds') !== -1 &&
        String(url).indexOf('/facets') !== -1) {
      response.clone().json().then((b) => {
        const a = window.__ticketmasterAdapter;
        if (a && a.rememberFacets) a.rememberFacets(String(url), b);
      }).catch(() => {});
    }

    if (isTicketmasterAM) {
      response.clone().text().then((t) => {
        noteAmHostEventId(url, t);
        amNoteVenues(url, t);
        amNoteVenueName(url, t);
      }).catch(() => {});
    }

    if (DISCOVERY_SITE) {
      // Read off a clone so the page's own consumer is untouched.
      response.clone().text().then((t) => probeResponse(url, t)).catch((e) => {
        console.log(`[${DISCOVERY_SITE}-PROBE] could not read ${String(url).slice(0, 100)}: ${e && e.message}`);
      });
    }

    countResponse(willCapture);
    // On an unconfirmed site everything is a candidate, including the
    // responses that did match — the match means nothing until a parser exists.
    if (!willCapture || isUnconfirmedSite || isTicketmaster) recordCandidate(url, response);

    if (willCapture) {
      try {
        const clone = response.clone();
        const body = await clone.json();
        noteCapture(url, body, true);
        window.postMessage(
          { type: "FIFA_TICKET_SCOUT", url: toAbsoluteUrl(url), body,
            eventInfo: pageEventInfo(),
            // ISM urls name no event; pair the payload with the id we resolved.
            amEventId: isTicketmasterAM ? amUrlToken() : undefined,
            axsPageId: isAxs ? axsPageEventId() : undefined },
          "*"
        );
        maybeFollowUp(url, body);
      } catch {
        // Not JSON, or the body was already consumed. Previously silent, which
        // made a wrong endpoint pattern indistinguishable from an empty event.
        noteCapture(url, null, false);
      }
    }

    return response;
  };

  // Patch XMLHttpRequest — also capture headers
  const originalOpen = XMLHttpRequest.prototype.open;
  const originalSend = XMLHttpRequest.prototype.send;
  const originalSetHeader = XMLHttpRequest.prototype.setRequestHeader;

  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    this._ftsUrl = url;
    this._ftsMethod = method;
    this._ftsHeaders = {};
    return originalOpen.call(this, method, url, ...rest);
  };

  XMLHttpRequest.prototype.setRequestHeader = function (name, value) {
    if (this._ftsHeaders) {
      this._ftsHeaders[name] = value;
    }
    return originalSetHeader.call(this, name, value);
  };

  XMLHttpRequest.prototype.send = function (...args) {
    // The AM event payload arrives by XHR, not fetch. Hooking only fetch meant
    // hostEventId was never captured and the scan kept using the url token.
    if (isTicketmasterAM && this._ftsUrl) {
      this.addEventListener("load", function () {
        let body = null;
        try { body = this.responseText; } catch (e) { /* responseType set */ }
        if (typeof body === "string") {
          noteAmHostEventId(this._ftsUrl, body);
          amNoteVenues(this._ftsUrl, body);
          amNoteVenueName(this._ftsUrl, body);
        }
      });
    }

    if (DISCOVERY_SITE && this._ftsUrl) {
      this.addEventListener("load", function () {
        let body = null;
        try {
          // Reading .responseText throws when responseType is json/blob/etc.
          body = this.responseText;
        } catch (e) {
          try {
            body = typeof this.response === "string"
              ? this.response
              : JSON.stringify(this.response);
          } catch (e2) { body = null; }
        }
        if (typeof body === "string") probeResponse(this._ftsUrl, body);
      });
    }

    const xhrWillCapture = !!this._ftsUrl && shouldCapture(this._ftsUrl);

    // Counted when the response ARRIVES, not here. This used to count inside
    // send(), so a request still in flight when the 12s summary fired was
    // reported as
    //
    //   1 matched, 0 parsed as JSON, 0 sent to the service worker
    //   matched but nothing was sent — the response was not JSON, so the
    //   endpoint pattern is catching the wrong request.
    //
    // which named a perfectly good pattern as the fault. Starlight's
    // GetSeatList is slow enough to land in that gap, and the fetch hook never
    // had the bug because it counts after the response resolves.
    //
    // error/abort/timeout count as seen but NOT matched: "matched" has to mean
    // what the summary says it means — a matching response actually arrived.
    // Shared by the counting below and the capture further down: one response
    // must produce one count and one postMessage, however many times the
    // event fires. A page can dispatch a synthetic `load` on its own XHR.
    let xhrSettled = false;
    const xhrSettle = () => (xhrSettled ? false : (xhrSettled = true));

    if (this._ftsUrl) {
      this.addEventListener("load", () => {
        if (!xhrSettle()) return;
        countResponse(xhrWillCapture);
        // The same condition the fetch hook applies: a response that matched is
        // not a candidate for "what should have matched instead", unless the
        // site's inventory endpoint is still unconfirmed.
        if (!xhrWillCapture || isUnconfirmedSite || isTicketmaster) {
          recordCandidateXhr(this, this._ftsUrl);
        }
      });
      for (const ev of ["error", "abort", "timeout"]) {
        this.addEventListener(ev, () => {
          if (xhrSettle()) countResponse(false);
        });
      }
    }

    // GoTickets: the same request description as the fetch hook, for when the
    // page issues its listings call by XHR instead. Header names only.
    if (isGoTickets && this._ftsUrl && /\/rest\/events\/\d+\/listings/.test(this._ftsUrl)) {
      try {
        const body = typeof args[0] === "string" ? describeGoTicketsBody(args[0])
          : args[0] ? "(" + Object.prototype.toString.call(args[0]) + ")" : "none";
        console.log(`[GOT] listings request (xhr): ${this._ftsMethod || "GET"} ` +
          `${toAbsoluteUrl(this._ftsUrl)} | headers: ` +
          `${Object.keys(this._ftsHeaders || {}).join(",") || "none"} | body: ${body}`);
      } catch (e) {
        console.log(`[GOT] could not describe the listings request: ${e && e.message}`);
      }
    }

    if (xhrWillCapture) {
      rememberRequest(toAbsoluteUrl(this._ftsUrl), this._ftsMethod, args[0]);

      // Capture headers from real XHR requests
      if (!capturedHeaders && this._ftsHeaders && Object.keys(this._ftsHeaders).length > 0) {
        capturedHeaders = { ...this._ftsHeaders };
        console.log("[FIFA Ticket Scout] Captured XHR headers");
      }

      let xhrCaptured = false;
      this.addEventListener("load", function () {
        if (xhrCaptured) return;
        xhrCaptured = true;
        try {
          const body = JSON.parse(this.responseText);
          noteCapture(this._ftsUrl, body, true);
          window.postMessage(
            { type: "FIFA_TICKET_SCOUT", url: toAbsoluteUrl(this._ftsUrl), body,
              eventInfo: pageEventInfo(),
              amEventId: isTicketmasterAM ? amUrlToken() : undefined,
            axsPageId: isAxs ? axsPageEventId() : undefined },
            "*"
          );
          maybeFollowUp(this._ftsUrl, body);
        } catch {
          noteCapture(this._ftsUrl, null, false);
        }
      });
    }
    return originalSend.apply(this, args);
  };

  // Ticketmaster scans are triggered the same way FIFA scans are: popup →
  // background → content.js → postMessage, handled in the listener below.
  // (An earlier version watched chrome.storage.onChanged here, which can never
  // fire — there is no chrome.storage in the MAIN world.)

  let tmScanInProgress = false;

  async function triggerTicketmasterScan(eventId, force) {
    if (tmScanInProgress && !force) {
      console.log("[FIFA Ticket Scout] TM scan already in progress — ignoring");
      return;
    }
    tmScanInProgress = true;
    console.log("[FIFA Ticket Scout] Triggering Ticketmaster scan for:", eventId);

    // `performanceId` is the field name the rest of the pipeline (content.js →
    // background.js → popup) already keys progress on. Send the event id under
    // both names so the Ticketmaster path reuses that plumbing unchanged.
    const progress = (extra) => window.postMessage({
      type: "FIFA_TICKET_SCOUT_SCAN_PROGRESS",
      eventId,
      performanceId: eventId,
      total: 1,
      ...extra,
    }, "*");

    try {
      // Wait for the adapter to load if needed
      let attempts = 0;
      while (!window.__ticketmasterAdapter && attempts < 50) {
        await new Promise((r) => setTimeout(r, 100));
        attempts++;
      }

      if (!window.__ticketmasterAdapter) {
        console.log("[FIFA Ticket Scout] Adapter never loaded");
        window.postMessage({
          type: "FIFA_TICKET_SCOUT_SCAN_ERROR",
          eventId,
          performanceId: eventId,
          error: "Ticketmaster adapter failed to load",
        }, "*");
        return;
      }

      console.log("[FIFA Ticket Scout] Adapter ready, starting scan");

      const token = window.__ticketmasterAdapter.getToken();
      const correlationId = window.__ticketmasterAdapter.generateCorrelationId();

      // On Account Manager the id resolved at readiness is the opaque url
      // token, which ISMDS does not know. The real one arrives a moment later
      // in the page's own /api/public/v2/events/<n> response, so wait for it
      // rather than scanning with a value we already know will fail.
      //
      // Re-resolved here rather than at readiness because the readiness poll
      // fires as soon as ANY id is found — and on AM that is always the token.
      // Account Manager inventory arrives passively from the page's own ISM
      // calls, captured above. ISMDS is cross-origin from am.ticketmaster.com
      // and blocked at the network layer — confirmed with a valid ISMDS id —
      // so attempting it here only produces a "Failed to fetch" that reads
      // like a bug. Report and stop.
      if (isTicketmasterAM) {
        console.log("[TM] Account Manager: inventory is captured from the page's " +
          "own ISM calls (venueAvailability + priceData), not from an ISMDS scan. " +
          "Nothing to fetch.");
        progress({ completed: 1, status: "complete" });
        tmScanInProgress = false;
        return;
      }

      progress({ completed: 0, status: "scanning", eta: 3 });

      const facetsData = await window.__ticketmasterAdapter.fetchFacets(eventId, token, correlationId);

      if (!facetsData) {
        // A 404 here usually means the event is not served by ISMDS at all
        // rather than that the id is wrong: on events where Ticketmaster is the
        // RESELLER rather than the primary seller, inventory lives in the
        // TMOL/VVS resale system, which this scan does not read. Say that,
        // rather than the flat "no data" that reads like a bug.
        // Only a 404, or a failure that never reached Ticketmaster at all, can
        // mean the id is wrong or that the event is served from somewhere other
        // than ISMDS. Once a status comes back the service has answered about
        // this very event, and both of those guesses are false. The Denver
        // wild-card log carried "if the request 404'd" and "Ticketmaster is only
        // reselling this event" three lines under a confirmed 403 -- and
        // promised a candidate ranking that never appeared, because
        // reportCandidates is suppressed on Ticketmaster by design.
        const facetsStatus = window.__ticketmasterAdapter.lastFacetsStatus
          ? window.__ticketmasterAdapter.lastFacetsStatus()
          : null;
        if (facetsStatus == null || facetsStatus === 404) {
          console.log(`[TM] facets returned nothing for ${eventId} (${eventId.length} chars). ` +
            `Either the id is wrong — compare it against the url logged above — or ` +
            `Ticketmaster is only reselling this event, in which case its inventory is ` +
            `not in ISMDS and the ranking below shows what the page fetched instead.`);
          reportCandidates();
        } else {
          console.log(`[TM] facets returned nothing for ${eventId} (${eventId.length} chars) ` +
            `because Ticketmaster answered HTTP ${facetsStatus}. The id reached the right ` +
            `service and it answered about this event, so the id is not wrong and the ` +
            `inventory is not somewhere else — the request was refused.`);
        }
        // The adapter now says WHY. Reporting the resale-only guess for every
        // empty result told a Denver wild-card scan its inventory lived
        // elsewhere when the truth was that the browser refused the request
        // before Ticketmaster ever answered it.
        const why = window.__ticketmasterAdapter.lastFacetsFailure
          ? window.__ticketmasterAdapter.lastFacetsFailure()
          : null;
        window.postMessage({
          type: "FIFA_TICKET_SCOUT_SCAN_ERROR",
          eventId,
          performanceId: eventId,
          error: why || "Ticketmaster returned no inventory for this event — it may be a " +
            "resale-only listing, which is served by a different system.",
        }, "*");
        return;
      }

      // Event name/date come off the page, not the facets response, so they
      // ride alongside the body rather than inside it.
      const eventInfo = window.__ticketmasterAdapter.getEventInfo
        ? window.__ticketmasterAdapter.getEventInfo()
        : null;

      window.postMessage({
        type: "FIFA_TICKET_SCOUT",
        url: `https://services.ticketmaster.com/api/ismds/event/${eventId}/facets`,
        body: facetsData,
        site: "ticketmaster",
        eventInfo,
      }, "*");
      console.log("[FIFA Ticket Scout] Ticketmaster scan complete, sent data to background");

      progress({ completed: 1, status: "complete" });
    } catch (error) {
      console.log("[FIFA Ticket Scout] Ticketmaster scan error:", error.message);
      window.postMessage({
        type: "FIFA_TICKET_SCOUT_SCAN_ERROR",
        eventId,
        performanceId: eventId,
        error: error.message,
      }, "*");
    } finally {
      tmScanInProgress = false;
    }
  }

  // Listen for scan commands from the content script
  window.addEventListener("message", async (event) => {
    if (event.source !== window) return;

    // Handle Ticketmaster scans
    if (isTicketmaster && event.data?.type === "FIFA_TICKET_SCOUT_SCAN_TICKETMASTER") {
      const { eventId, force } = event.data;
      if (!eventId) {
        console.log("[FIFA Ticket Scout] No eventId provided");
        return;
      }

      console.log("[FIFA Ticket Scout] Starting Ticketmaster scan for event:", eventId);
      triggerTicketmasterScan(eventId, force);
      return;
    }

    // Handle FIFA scans (original logic)
    if (event.data?.type !== "FIFA_TICKET_SCOUT_SCAN") return;

    const { productId, performanceId, scanSpeed, scanConfig: cfg, force } = event.data;
    if (!productId || !performanceId) return;

    // Guard: reject duplicate/redundant scans (unless force flag from manual rescan)
    if (!force) {
      if (scanInProgress) {
        console.log("[FIFA Ticket Scout] Scan already in progress — ignoring");
        return;
      }
      if (performanceId === lastScanPerformanceId &&
          (Date.now() - lastScanEndTime) < SCAN_COOLDOWN_MS) {
        console.log("[FIFA Ticket Scout] Scan cooldown active — ignoring");
        return;
      }
    }
    scanInProgress = true;

    console.log("[FIFA Ticket Scout] Scan started for", performanceId, "speed:", scanSpeed || "balanced");

    // Build headers — use captured ones or construct minimal required set
    const headers = capturedHeaders
      ? { ...capturedHeaders }
      : {
          "Accept": "application/json",
          "X-Secutix-Host": window.location.hostname,
          "X-Secutix-SecretKey": "DUMMY",
        };

    // Ensure required headers are present
    if (!headers["X-Secutix-Host"]) {
      headers["X-Secutix-Host"] = window.location.hostname;
    }
    if (!headers["X-Secutix-SecretKey"]) {
      headers["X-Secutix-SecretKey"] = "DUMMY";
    }

    // Also try to get CSRF token from the page if not in headers
    if (!headers["X-CSRF-Token"]) {
      const csrfMeta = document.querySelector('meta[name="csrf-token"]');
      if (csrfMeta) headers["X-CSRF-Token"] = csrfMeta.content;
    }

    console.log("[FIFA Ticket Scout] Using headers:", Object.keys(headers).join(", "));

    // Scan config — remote values from DB, with hardcoded fallbacks
    const SPEED_PROFILES = (cfg && cfg.profiles) || {
      aggressive: { min: 0,    max: 0 },
      balanced:   { min: 600,  max: 1000 },
      cautious:   { min: 1200, max: 1800 },
      stealth:    { min: 1300, max: 2700 },
    };
    const baseUrl = `/tnwr/v1/secure/seatmap/seats/free/ol`;
    const tileSize = (cfg && cfg.tile_size) || 10000;
    const mapMax = (cfg && cfg.map_max) || 40000;
    const MAX_CONSECUTIVE_BLOCKS_CFG = (cfg && cfg.max_consecutive_blocks) || 3;
    const retryCooldown = (cfg && cfg.retry_cooldown_ms) || 3000;

    // Build tile grid
    const tiles = [];
    for (let x = 0; x < mapMax; x += tileSize) {
      for (let y = 0; y < mapMax; y += tileSize) {
        tiles.push({ x, y, w: tileSize, h: tileSize });
      }
    }
    const totalTiles = tiles.length;

    const profile = SPEED_PROFILES[scanSpeed] || SPEED_PROFILES.balanced;
    const DELAY_MIN = profile.min;
    const DELAY_MAX = profile.max;
    const AVG_DELAY = (DELAY_MIN + DELAY_MAX) / 2;

    if (cfg) {
      console.log("[FIFA Ticket Scout] Using remote scan config:", JSON.stringify(cfg).substring(0, 200));
    }

    let completed = 0;
    let foundSeats = 0;
    let consecutiveBlocks = 0;
    let consecutiveEmpties = 0;
    let foundAnySeats = false;
    const MAX_CONSECUTIVE_BLOCKS = MAX_CONSECUTIVE_BLOCKS_CFG;
    const MAX_CONSECUTIVE_EMPTIES = Math.max(Math.floor(totalTiles / 4), 5);

    window.postMessage({
      type: "FIFA_TICKET_SCOUT_SCAN_PROGRESS",
      performanceId,
      completed: 0,
      total: totalTiles,
      status: "scanning",
      eta: Math.round((totalTiles * AVG_DELAY) / 1000),
    }, "*");

    let aborted = false;
    let abortReason = null;

    // Scan a list of tiles, return any that were blocked
    async function scanTiles(tilesToScan) {
      const blocked = [];
      for (const tile of tilesToScan) {
        if (aborted) break;
        if (consecutiveBlocks >= MAX_CONSECUTIVE_BLOCKS) {
          console.log("[FIFA Ticket Scout] Rate limited — stopping after", MAX_CONSECUTIVE_BLOCKS, "consecutive blocks");
          window.postMessage({
            type: "FIFA_TICKET_SCOUT_SCAN_PROGRESS",
            performanceId,
            completed: totalTiles,
            total: totalTiles,
            status: "captcha",
          }, "*");
          abortReason = "captcha";
          aborted = true;
          break;
        }
        if (foundAnySeats && consecutiveEmpties >= MAX_CONSECUTIVE_EMPTIES) {
          console.log("[FIFA Ticket Scout] Stopping early — no more seats in remaining tiles");
          aborted = true;
          break;
        }

        const bbox = tile.x + "," + tile.y + "," + tile.w + "," + tile.h;
        const url = baseUrl + "?productId=" + productId + "&performanceId=" + performanceId + "&isSeasonTicketMode=false&advantageId=&isModifyAllSeatsMode=false&ppid=&reservationIdx=&crossSellId=&baseOperationIdsString=&bbox=" + bbox + "&isExclusive=true";

        try {
          const resp = await originalFetch(url, {
            credentials: "include",
            headers,
          });
          if (resp.ok) {
            consecutiveBlocks = 0;
            const body = await resp.json();
            const count = body.features ? body.features.length : 0;
            if (count > 0) {
              foundSeats += count;
              foundAnySeats = true;
              consecutiveEmpties = 0;
              console.log("[FIFA Ticket Scout] Tile found", count, "seats (total:", foundSeats + ")");
            } else {
              if (foundAnySeats) consecutiveEmpties++;
            }
            window.postMessage(
              { type: "FIFA_TICKET_SCOUT", url: window.location.origin + url, body },
              "*"
            );
          } else {
            const ct = resp.headers.get("content-type") || "";
            if ((resp.status === 403 || resp.status === 429) && !ct.includes("application/json")) {
              consecutiveBlocks++;
              blocked.push(tile);
              console.log("[FIFA Ticket Scout] Tile blocked (", resp.status, ") —", consecutiveBlocks, "consecutive");
            } else {
              const errText = await resp.text().catch(() => "");
              console.log("[FIFA Ticket Scout] Tile failed:", resp.status, errText.substring(0, 200));
            }
          }
        } catch (err) {
          console.log("[FIFA Ticket Scout] Scan tile error:", err.message);
          blocked.push(tile);
        }

        completed++;
        const remaining = totalTiles - completed;
        const eta = Math.round((remaining * (AVG_DELAY + 500)) / 1000);
        window.postMessage({
          type: "FIFA_TICKET_SCOUT_SCAN_PROGRESS",
          performanceId,
          completed,
          total: totalTiles,
          status: "scanning",
          eta,
        }, "*");

        const jitter = DELAY_MIN + Math.random() * (DELAY_MAX - DELAY_MIN);
        await new Promise((r) => setTimeout(r, jitter));
      }
      return blocked;
    }

    // First pass
    const blockedTiles = await scanTiles(tiles);

    // Retry pass — wait a few seconds then retry blocked tiles
    if (blockedTiles.length > 0 && !aborted) {
      console.log("[FIFA Ticket Scout] Retrying", blockedTiles.length, "blocked tiles in", Math.round(retryCooldown / 1000) + "s...");
      await new Promise((r) => setTimeout(r, retryCooldown));
      consecutiveBlocks = 0;
      completed = totalTiles - blockedTiles.length;
      const stillBlocked = await scanTiles(blockedTiles);
      if (stillBlocked.length > 0) {
        console.log("[FIFA Ticket Scout]", stillBlocked.length, "tiles still blocked after retry");
      }
    }

    // Always send a terminal status — either "done" or "captcha"
    if (abortReason === "captcha") {
      // captcha status already sent inside scanTiles, but ensure progress shows 100%
      window.postMessage({
        type: "FIFA_TICKET_SCOUT_SCAN_PROGRESS",
        performanceId,
        completed: totalTiles,
        total: totalTiles,
        status: "captcha",
      }, "*");
    } else {
      window.postMessage({
        type: "FIFA_TICKET_SCOUT_SCAN_PROGRESS",
        performanceId,
        completed: totalTiles,
        total: totalTiles,
        status: "done",
      }, "*");
    }
    scanInProgress = false;
    lastScanPerformanceId = performanceId;
    lastScanEndTime = Date.now();

    console.log("[FIFA Ticket Scout] Scan", aborted ? "aborted (" + (abortReason || "early stop") + ")" : "complete", ":", foundSeats, "seats found");
  });
})();
