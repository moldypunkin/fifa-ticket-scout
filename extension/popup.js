const TIERS = { FREE: 0, PRO: 10, PRO_WEB: 20, PRO_WEB_ALERTS: 30 };
let userLevel = 0;
let lastScanTime = 0;

document.addEventListener("DOMContentLoaded", () => {
  // Load license first, then data
  chrome.runtime.sendMessage({ type: "GET_LICENSE" }, (resp) => {
    userLevel = resp?.license?.level || 0;
    loadData();
    renderLicenseSection(resp?.license);
  });

  // Read max_picks from scan_config (fetched from GitHub by background.js)
  chrome.storage.local.get("scanConfig", (data) => {
    if (typeof data.scanConfig?.max_picks === "number") {
      maxPicks = data.scanConfig.max_picks;
    }
  });

  // Check for updates
  checkForUpdate();

  // Tab switching
  document.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const target = btn.dataset.tab;
      document.querySelectorAll(".tab-btn").forEach((b) => {
        b.classList.toggle("active", b === btn);
      });
      document.querySelectorAll(".tab-panel").forEach((p) => {
        p.style.display = p.id === `tab-${target}` ? "" : "none";
      });
      if (target === "deals") renderDealsTab();
      if (target === "alerts") renderAlertsTab();
      if (target === "insights") renderInsightsTab();
    });
  });

  // Listen for live updates from background
  chrome.runtime.onMessage.addListener((message) => {
    if (message.type === "DATA_UPDATED") {
      loadData();
    }
    if (message.type === "SCAN_PROGRESS") {
      updateScanProgress(message.performanceId, message.completed, message.total, message.status, message.eta, message.error);
    }
    if (message.type === "LICENSE_CHANGED") {
      chrome.runtime.sendMessage({ type: "GET_LICENSE" }, (resp) => {
        userLevel = resp?.license?.level || 0;
        renderLicenseSection(resp?.license);
        lastMatchName = null;
        loadData();
      });
    }
  });

  // Block toggle
  document.getElementById("blockToggle").addEventListener("click", () => {
    const body = document.getElementById("blockBody");
    const chevron = document.querySelector("#blockToggle .chevron");
    const isOpen = body.style.display !== "none";
    body.style.display = isOpen ? "none" : "block";
    chevron.classList.toggle("open", !isOpen);
  });

  // License toggle
  document.getElementById("licenseToggle").addEventListener("click", () => {
    const body = document.getElementById("licenseBody");
    const chevron = document.querySelector("#licenseToggle .chevron");
    const isOpen = body.style.display !== "none";
    body.style.display = isOpen ? "none" : "block";
    chevron.classList.toggle("open", !isOpen);
  });

  const onClick = (id, handler) => {
    const el = document.getElementById(id);
    if (el) el.addEventListener("click", handler);
  };

  // Scan all sections
  onClick("scanBtn", startScan);

  // Export CSV
  onClick("exportBtn", exportCSV);

  // Download logs
  onClick("logsBtn", downloadLogs);
  // The same action from the empty state, where it is needed most: a capture
  // that produced nothing is the case you cannot diagnose without the logs.
  onClick("emptyLogsBtn", downloadLogs);
  onClick("surveyBtn", surveyCheckout);
  initCategoryImport();

  // Clear data
  onClick("clearBtn", () => {
    if (confirm("Clear all captured data?")) {
      chrome.runtime.sendMessage({ type: "CLEAR_DATA" }, () => {
        loadData();
      });
    }
  });

});

function downloadLogs() {
  chrome.storage.local.get("extensionLogs", (data) => {
    const logs = data.extensionLogs || [];
    if (logs.length === 0) {
      alert("No logs captured yet. Run a scan first.");
      return;
    }
    
    const logText = logs.join("\n");
    const timestamp = new Date().toISOString().slice(0, 19).replace(/:/g, "-");
    const filename = `fifa-scout-logs-${timestamp}.txt`;
    
    const blob = new Blob([logText], { type: "text/plain" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  });
}

async function getCurrentTabUrl() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    return tab?.url || "";
  } catch { return ""; }
}

// What the ADAPTER resolved from the page, for the active tab.
//
// The popup can only parse the tab's address bar. The adapter, running in the
// page, also reads link[rel=canonical], og:url, JSON-LD and a meta tag -- so
// on a page that names its event in the DOM and not the url, the adapter knew
// the id while the popup said "Could not find event ID". Coming out of a
// Ticketmaster queue lands on exactly such a page, which is why a seat map
// sitting in plain view could not be scanned.
//
// Returns null freely: every caller falls back to the url, which is right for
// the ordinary /event/<id> page and costs nothing when this is empty.
async function pageEventIdFor(url, wantSite) {
  try {
    if (!/ticketmaster\.com/.test(url)) return null;
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab || tab.id == null) return null;
    const got = await chrome.runtime.sendMessage({ type: "GET_PAGE_EVENT_ID", tabId: tab.id });
    if (!got || !got.eventId) return null;
    // Guard against a stale entry from an earlier page in the same tab: the
    // site has to agree, and so does the host it was resolved on.
    if (got.site !== (wantSite || "ticketmaster")) return null;
    try {
      if (got.url && new URL(got.url).hostname !== new URL(url).hostname) return null;
    } catch (e) { /* an unparseable stored url is not a reason to refuse */ }
    return got.eventId;
  } catch (e) { return null; }
}

// Ticketmaster uses TWO id formats, and this code only knew the older one:
//   legacy hex   /event/0F006482E69174BF
//   current      /event/Z7r9jZ1A7qIaF     <- alphanumeric, mixed case
// An [A-F0-9] class cannot match "Z7r9jZ1A7qIaF", so current-format events
// reported "no event ID" and the adapter sat idle. 8+ characters keeps a
// short path segment from being mistaken for an id.
// Ticketmaster ids also contain hyphens ("Z7r9jZ1A7-3jg"), which an
// alphanumeric-only class truncates to "Z7r9jZ1A7" — a plausible-looking id
// that 404s. Confirmed against a live event whose own VVS request used the
// full hyphenated value.
const TM_EVENT_ID_RE = /\/event\/([A-Za-z0-9_-]{8,})/;

// Account Manager (am.ticketmaster.com) has no /event/ segment:
//   https://am.ticketmaster.com/mizzou/buy/ism/MjZQGjAxQVA=
// Mirrors AM_EVENT_ID in ticketmaster-adapter.js; the two must stay in step
// or the adapter scans a page the popup does not recognise.
const TM_AM_EVENT_ID_RE = /\/buy\/[a-z]+\/([A-Za-z0-9+=_%-]{6,})/i;

function ticketmasterEventIdFromUrl(url) {
  if (!/ticketmaster\.com/.test(url)) return null;
  const path = url.match(TM_EVENT_ID_RE);
  if (path) return path[1];
  if (/(^|\/\/|\.)am\.ticketmaster\.com/i.test(url)) {
    const am = url.match(TM_AM_EVENT_ID_RE);
    if (am) return decodeURIComponent(am[1]);
  }
  for (const key of ["eventId", "event_id", "eventid", "id", "event"]) {
    const m = url.match(new RegExp("[?&]" + key + "=([A-Za-z0-9_-]{8,})(?:[&#]|$)", "i"));
    if (m) return m[1];
  }
  return null;
}

// Copied from background.js — the popup cannot load the service worker. The
// token is base64 with percent-encoded slashes; the leading run of safe
// characters is the id, except when the first escape lands too early to leave
// one, and then the escapes are stripped instead. An event whose token begins
// "yw%2FUNg…" has a two-character run, and before this both sides gave up on
// it. axs-veritix-check.js fails if this and the worker's copy differ.
function axsVeritixId(segment) {
  const raw = String(segment || "");
  const lead = (raw.split("%")[0] || "").replace(/[^A-Za-z0-9_-]/g, "");
  if (lead.length >= 12) return lead;
  const stripped = raw.replace(/%[0-9A-Fa-f]{2}/g, "").replace(/[^A-Za-z0-9_-]/g, "");
  return stripped.length >= 12 ? stripped : "";
}

function siteFromUrl(url) {
  try {
    const h = new URL(url).hostname;
    if (h.includes("ticketmaster")) return "ticketmaster";
    if (h.includes("seatgeek")) return "seatgeek";
    if (h.includes("stubhub")) return "stubhub";
    if (h.includes("evenue")) return "evenue";
    if (h.includes("tickpick")) return "tickpick";
    if (h.includes("vividseats")) return "vividseats";
    if (h.includes("gametime")) return "gametime";
    if (h.includes("gotickets")) return "gotickets";
    if (h.includes("ticketsforless")) return "ticketsforless";
    if (h.includes("rutheckerdhall")) return "rutheckerd";
    if (h.includes("kcstarlight")) return "starlight";
    if (h.includes("onlocationexp")) return "onlocation";
    if (h.includes("axs")) return "axs";
    if (h.includes("-shop-")) return "lms";
    if (h.includes("-resale-")) return "resale";
  } catch {}
  return "resale";
}

function loadData() {
  getCurrentTabUrl().then((url) => pageEventIdFor(url).then((pageEventId) => {
    const isFifaSite = /\.tickets\.fifa\.com/.test(url);
    const isTicketmasterSite = /ticketmaster\.com/.test(url);
    const isSeatMap = isFifaSite && (/perfId=/.test(url) || /\/seat\//.test(url) || /\/performance\/\d+/.test(url));
    // Mirrors getTicketmasterEventId() in ticketmaster-adapter.js for the
    // url-based shapes, then falls back to what the adapter itself resolved
    // from the page. That fallback is the fix for the queue: the adapter reads
    // the canonical link, og:url and JSON-LD, none of which the popup can see,
    // so a page identifying its event only in the DOM used to be unscannable
    // here even though the adapter had the id in hand.
    const tmEventId = ticketmasterEventIdFromUrl(url) || pageEventId;
    const tmEventMatch = tmEventId;
    const isTicketmasterEvent = !!tmEventId;
    // SeatGeek event ids are the trailing numeric path segment — same rule the
    // adapter uses. See getSeatGeekEventId() in seatgeek-adapter.js.
    const isSeatGeekSite = /seatgeek\.com/.test(url);
    const sgEventMatch = isSeatGeekSite && (url.match(/\/e\/(\d+)/) || url.match(/\/(\d{5,})(?:[/?#]|$)/));
    const sgEventId = sgEventMatch ? sgEventMatch[1] : null;
    const isSeatGeekEvent = !!sgEventId;
    // StubHub puts the id after /event/. See getStubHubEventId() in
    // stubhub-adapter.js — same rule, kept in step deliberately.
    const isStubHubSite = /stubhub\.com/.test(url);
    const shEventMatch = isStubHubSite && (url.match(/\/event\/(\d+)/i) || url.match(/\/(\d{5,})(?:[/?#]|$)/));
    const shEventId = shEventMatch ? shEventMatch[1] : null;
    const isStubHubEvent = !!shEventId;
    // Evenue keys events off query params. Mirrors getEvenueEventId() in
    // evenue-adapter.js; both are unverified against a real url so far.
    const isEvenueSite = /evenue\.net/.test(url);
    let evEventId = null;
    if (isEvenueSite) {
      for (const k of ["ticketCode", "eventId", "eventID", "event_id", "performanceId", "linkID"]) {
        const m = url.match(new RegExp("[?&]" + k + "=([A-Za-z0-9_-]+)"));
        if (m) { evEventId = m[1]; break; }
      }
      // /event/F26/02 -> "F26:02", matching getEvenueEventId().
      if (!evEventId) {
        const m = url.match(/\/event\/([A-Za-z0-9]+)\/([A-Za-z0-9]+)/);
        if (m) evEventId = `${m[1]}:${m[2]}`;
      }
    }
    const isEvenueEvent = !!evEventId;
    // TickPick: numeric id at the end of the path. Mirrors
    // getTickPickEventId() in tickpick-adapter.js.
    const isTickPickSite = /tickpick\.com/.test(url);
    const tpEventMatch = isTickPickSite && (url.match(/\/e\/(\d+)/i) || url.match(/\/(\d{5,})(?:[/?#]|$)/));
    const tpEventId = tpEventMatch ? tpEventMatch[1] : null;
    const isTickPickEvent = !!tpEventId;
    // AXS: /events/<id>/<slug> on the browse site, or the `e` query param on
    // tix.axs.com where the path is an opaque blob. Mirrors getAxsEventId() in
    // axs-adapter.js — `e` needs 6+ digits there for the same reason.
    const isAxsSite = /axs\.com/.test(url);
    // Mirrors getAxsEventId() in axs-adapter.js. The last branch is the ticket
    // flow on tix.axs.com, whose url carries no numeric id at all — only an
    // opaque token in the first path segment, taken up to the first
    // percent-escape. Without it the popup derives no key and cannot show the
    // seats even once a parser stores them.
    const axsEventMatch = isAxsSite && (url.match(/\/events?\/(\d{4,})/i)
      || url.match(/[?&]eventId=(\d{4,})/i)
      || url.match(/[?&]e=(\d{6,})/i)
      || url.match(/^https?:\/\/[^/]*tix\.axs\.com\/([A-Za-z0-9_-]{12,})/i));
    const axsEventId = axsEventMatch ? axsEventMatch[1] : null;
    const isAxsEvent = !!axsEventId;
    // The parser always stores under the onsale token from the offers request,
    // never under `e`. A tix.axs.com url that carries BOTH (the ?c=axs&e=…
    // variant) would otherwise be looked up under `e` and never find its seats.
    const axsTokenMatch = isAxsSite && url.match(/^https?:\/\/[^/]*tix\.axs\.com\/([^/?#]+)/i);
    const axsTokenId = axsTokenMatch ? axsVeritixId(axsTokenMatch[1]) : null;

    // Vivid Seats: a numeric production id, in the path or a query param.
    // Mirrors getVividSeatsEventId() in vividseats-adapter.js; the two must
    // stay in step or the adapter captures a page the popup cannot show.
    // Gametime: an opaque token after /events/. Mirrors getGametimeEventId()
    // in gametime-adapter.js; the two must stay in step or the adapter
    // captures a page the popup cannot show.
    const isGametimeSite = /gametime\.co/.test(url);
    const gtEventMatch = isGametimeSite && (url.match(/\/events?\/([A-Za-z0-9][A-Za-z0-9_-]{5,})/i)
      || url.match(/\/([0-9a-f]{24})(?:[/?#]|$)/i)
      || url.match(/[?&]event_?[iI]d=([A-Za-z0-9_-]{6,})/));
    const gtEventId = gtEventMatch ? gtEventMatch[1] : null;
    const isGametimeEvent = !!gtEventId;

    // TicketsForLess: shape not yet observed. Mirrors
    // getTicketsForLessEventId() in ticketsforless-adapter.js — an explicit
    // query parameter, else a 5+ digit path segment, else a 5+ digit slug tail.
    // The two must stay in step or the adapter captures a page the popup
    // cannot show.
    const isTicketsForLessSite = /ticketsforless/.test(url);
    const tflEventMatch = isTicketsForLessSite && (
      url.match(/[?&](?:eventId|event_id|evtid|EventID|pid|id)=(\d{5,})(?:[&#]|$)/)
      || url.match(/^[a-z]+:\/\/[^/]+(?:\/[^?#]*)?\/(\d{5,})(?=[/?#]|$)/i)
      || url.match(/^[a-z]+:\/\/[^/]+[^?#]*-(\d{5,})(?=[/?#.]|$)/i));
    const tflEventId = tflEventMatch ? tflEventMatch[1] : null;
    const isTicketsForLessEvent = !!tflEventId;
    // Ruth Eckerd Hall: two numeric path segments, "/33733/33816". Mirrors
    // getRuthEckerdEventId() in rutheckerd-adapter.js — both join them with a
    // colon, and neither lets queueittoken near the key: it is a Queue-it
    // session token that changes every visit.
    const isRuthEckerdSite = /rutheckerdhall\.com/.test(url);
    let rehEventId = null;
    if (isRuthEckerdSite) {
      const path = (() => { try { return new URL(url).pathname; } catch (e) { return ""; } })();
      // The SECOND number: the API keys every request on performanceId, and
      // the first is the production season.
      const pair = path.match(/^\/(\d{3,})\/(\d{3,})(?:[/?#]|$)/);
      if (pair) rehEventId = pair[2];
      else {
        const single = path.match(/^\/(\d{4,})(?:[/?#]|$)/);
        if (single) rehEventId = single[1];
      }
    }
    const isRuthEckerdEvent = !!rehEventId;

    // GoTickets: the numeric id straight after /tickets/, e.g.
    //   /tickets/1984079/trans-siberian-orchestra-tickets/…-12-29-2026
    // Mirrors getGoTicketsEventId() in gotickets-adapter.js; the two must stay
    // in step or the adapter captures a page the popup cannot show.
    const isGoTicketsSite = /gotickets\.com/.test(url);
    const gotEventMatch = isGoTicketsSite && (url.match(/\/tickets\/(\d{4,})(?:[/?#]|$)/i)
      || url.match(/[?&](?:eventId|event_id|productionId)=(\d{4,})/i));
    const gotEventId = gotEventMatch ? gotEventMatch[1] : null;
    const isGoTicketsEvent = !!gotEventId;

    // On Location: the trailing number of the last path segment, e.g.
    //   /e/sports/<slug>/charles-schwab-field-omaha/june-18-2027-1001555732
    // Anchored at the end because the segment carries a date full of numbers.
    // Mirrors getOnLocationEventId() in onlocation-adapter.js; the two must
    // stay in step or the adapter captures a page the popup cannot show.
    //
    // Note the site has a SECOND id — /api/seaticMap is called with
    // TicketNetwork's eventId — and this is deliberately not that one: it is
    // the only id readable from the address bar.
    const isOnLocationSite = /onlocationexp\.com/.test(url);
    const olEventMatch = isOnLocationSite && (url.match(/-(\d{6,})(?:[/?#]|$)/)
      || url.match(/[?&]eventId=(\d{4,})/i));
    const olEventId = olEventMatch ? olEventMatch[1] : null;
    const isOnLocationEvent = !!olEventId;

    // Starlight Theatre: a production slug then the performance number,
    // "/gruffalo/5426". Mirrors getStarlightEventId() in
    // starlight-adapter.js; the two must stay in step or the adapter captures
    // a page the popup cannot show. The id is taken from the PATH, which keeps
    // the digit-laden queueittoken out of the key by construction.
    // "Russell Dickerson" -> "russell-dickerson", to compare an event name
    // against a url path segment. Deliberately the same shape as
    // syosPageSlug()'s output in background.js: lowercase, and runs of
    // anything that is not a letter or digit become one hyphen.
    const slugify = (name) => String(name || "").toLowerCase()
      .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

    const isStarlightSite = /kcstarlight\.com/.test(url);
    let starEventId = null;
    let starSlug = null;
    if (isStarlightSite) {
      try {
        const path = new URL(url).pathname.replace(/\/+$/, "");
        starEventId = (() => {
          const nums = path.split("/").filter((s) => /^\d{2,}$/.test(s));
          return nums.length ? nums[nums.length - 1] : null;
        })();
        // The production slug, for the urls that never carry a performance
        // number. Mirrors syosPageSlug() in background.js, which stamps it on
        // the game beside the seats: the last NON-numeric segment, lowercased.
        const words = path.split("/").filter((s) => s && !/^\d+$/.test(s));
        starSlug = words.length ? words[words.length - 1].toLowerCase() : null;
      } catch (e) { starEventId = null; starSlug = null; }
    }
    // A slug-only url is still a Starlight event page. /russell-dickerson
    // loads its seat map once a date is chosen and never grows a number, so
    // with only the number counting here the popup fell past every branch to
    // "show the first cached game" — another venue's seats under Starlight's
    // own branding, which is worse than an empty state.
    const isStarlightEvent = !!starEventId || !!starSlug;

    const isVividSeatsSite = /vividseats\.com/.test(url);
    const vsEventMatch = isVividSeatsSite && (url.match(/\/production[s]?\/(\d+)/i)
      || url.match(/[?&]productionId=(\d+)/i)
      || url.match(/\/(\d{5,})(?:[/?#]|$)/));
    const vsEventId = vsEventMatch ? vsEventMatch[1] : null;
    const isVividSeatsEvent = !!vsEventId;

    // One object rather than a positional argument per site: the list only
    // grows, and eight booleans in a row is a silent mis-wire waiting to happen.
    const detected = {
      fifaSite: isFifaSite,
      seatMap: isSeatMap,
      ticketmaster: isTicketmasterEvent,
      // The passive-capture site whose event page we are on, if any. Their
      // empty states differ only by name.
      passive: isSeatGeekEvent ? "seatgeek"
        : isStubHubEvent ? "stubhub"
        : isEvenueEvent ? "evenue"
        : isTickPickEvent ? "tickpick"
        : isAxsEvent ? "axs"
        : isVividSeatsEvent ? "vividseats"
        : isGametimeEvent ? "gametime"
        : isGoTicketsEvent ? "gotickets"
        : isTicketsForLessEvent ? "ticketsforless"
        : isRuthEckerdEvent ? "rutheckerd"
        : isOnLocationEvent ? "onlocation"
        : isStarlightEvent ? "starlight"
        : null,
      // No site is in bring-up right now. A site belongs here rather than in
      // `passive` while it is recognised but has no parser, so the empty state
      // does not promise listings that nothing is capturing.
      unsupported: null,
    };

    chrome.storage.local.get(null, (data) => {
      if (chrome.runtime.lastError || !data?.games) {
        showEmpty(detected);
        return;
      }

      const games = data.games;
      const gameKeys = Object.keys(games);

      if (gameKeys.length === 0) {
        showEmpty(detected);
        return;
      }

      // Detect site + perfId from the active tab URL
      const tabSite = siteFromUrl(url);
      const perfIdMatch = url.match(/perfId=(\d+)/) || url.match(/\/performance\/(\d+)/);
      const tabPerfId = perfIdMatch ? perfIdMatch[1] : null;

      // Try compound key matching: preferred site first, then other site, then first cached
      let activeKey = null;
      if (tmEventId) {
        // Ticketmaster keys are exact — never fall back to a cached FIFA game
        // while the user is looking at a Ticketmaster event.
        const tmKey = `ticketmaster:${tmEventId}`;
        if (games[tmKey]) activeKey = tmKey;
      } else if (sgEventId) {
        // Same exactness rule as Ticketmaster above.
        const sgKey = `seatgeek:${sgEventId}`;
        if (games[sgKey]) activeKey = sgKey;
      } else if (shEventId) {
        const shKey = `stubhub:${shEventId}`;
        if (games[shKey]) activeKey = shKey;
      } else if (evEventId) {
        const evKey = `evenue:${evEventId}`;
        if (games[evKey]) activeKey = evKey;
      } else if (tpEventId) {
        const tpKey = `tickpick:${tpEventId}`;
        if (games[tpKey]) activeKey = tpKey;
      } else if (axsEventId) {
        const axsKey = `axs:${axsEventId}`;
        const axsTokenKey = axsTokenId ? `axs:${axsTokenId}` : null;
        if (axsTokenKey && games[axsTokenKey]) activeKey = axsTokenKey;
        else if (games[axsKey]) activeKey = axsKey;
        else {
          // Veritix keys its seats on the token from the api url, and that
          // token is only in a tix.axs.com path. AXS routes through
          // shop.axs.com first, where there is no token to read — so this
          // event was captured and stored and the dashboard still came up
          // empty, which is indistinguishable from capturing nothing. The
          // parser records the page's own `e=` id beside the seats; match on
          // it rather than leaving the user to guess which tab to stand on.
          const byPageId = Object.keys(games).find(
            (k) => k.indexOf("axs:") === 0 && games[k] && games[k].axsPageId &&
              String(games[k].axsPageId) === String(axsEventId));
          if (byPageId) activeKey = byPageId;
        }
      } else if (vsEventId) {
        const vsKey = `vividseats:${vsEventId}`;
        if (games[vsKey]) activeKey = vsKey;
      } else if (gtEventId) {
        const gtKey = `gametime:${gtEventId}`;
        if (games[gtKey]) activeKey = gtKey;
      } else if (rehEventId) {
        const rehKey = `rutheckerd:${rehEventId}`;
        if (games[rehKey]) activeKey = rehKey;
      } else if (gotEventId) {
        const gotKey = `gotickets:${gotEventId}`;
        if (games[gotKey]) activeKey = gotKey;
      } else if (starEventId || starSlug) {
        const starKey = starEventId ? `starlight:${starEventId}` : null;
        if (starKey && games[starKey]) activeKey = starKey;
        else if (starSlug) {
          // SYOS keys its seats on the performanceId the API reports, and
          // /russell-dickerson has no number to look up — the seats were
          // captured, stored under starlight:5657, and the dashboard came up
          // empty with nothing logged as wrong. The same failure AXS had on
          // shop.axs.com, and the same remedy: the parser records which page
          // it captured on, and the popup matches on that.
          //
          // Newest first: one production slug can sell several performances,
          // and the capture the open tab produced is the most recent one.
          const starKeys = Object.keys(games)
            .filter((k) => k.indexOf("starlight:") === 0 && games[k]);
          const bySlug = starKeys
            .filter((k) => String(games[k].pageSlug || "") === starSlug)
            .sort((a, b) => (games[b].pageSlugAt || 0) - (games[a].pageSlugAt || 0));
          if (bySlug.length) activeKey = bySlug[0];
          else {
            // Nothing stamped with this slug. The event NAME is a second way
            // in and needs no stored field at all: "Russell Dickerson"
            // slugifies to the "russell-dickerson" already in the url.
            //
            // Which matters for more than tidiness. Seats captured before
            // pageSlug existed carry no slug, so they would stay orphaned
            // until the seat map was opened a second time — 715 of them, in
            // the capture that found this bug. This makes them findable now.
            const byName = starKeys.filter((k) => {
              const name = games[k].match && games[k].match.name;
              return !!name && slugify(name) === starSlug;
            });
            if (byName.length) activeKey = byName[0];
          }
        }
      } else if (olEventId) {
        const olKey = `onlocation:${olEventId}`;
        if (games[olKey]) activeKey = olKey;
      } else if (tflEventId) {
        const tflKey = `ticketsforless:${tflEventId}`;
        if (games[tflKey]) activeKey = tflKey;
      } else if (tabPerfId) {
        const preferred = `${tabSite}:${tabPerfId}`;
        const other = `${tabSite === "lms" ? "resale" : "lms"}:${tabPerfId}`;
        if (games[preferred]) activeKey = preferred;
        else if (games[other]) activeKey = other;
      }
      // Backward-compat: try bare perfId (pre-migration)
      if (!activeKey && tabPerfId && games[tabPerfId]) {
        activeKey = tabPerfId;
      }
      // On a recognised event page, never fall back to a cached game from
      // somewhere else: an empty state is honest, stale data is not.
      if (!activeKey && !isTicketmasterEvent && !detected.passive) activeKey = gameKeys[0];

      const game = activeKey ? games[activeKey] : null;

      if (!game || Object.keys(game.seats || {}).length === 0) {
        showEmpty(detected);
        return;
      }

      // Restore persisted filters
      if (data.filters) {
        activeCatIndex = data.filters.activeCatIndex ?? -1;
        groupBy = data.filters.groupBy ?? null;
        selectedTogether = new Set(data.filters.selectedTogether ?? [1, 2, 3, 4, 5, 6]);
      }

      currentPerfId = activeKey;
      currentSite = game.site || "resale";
      currentFees = game.fees && typeof game.fees === "object" ? game.fees : null;
      setBrand(currentSite);
      renderDashboard(game);
    });
  }));
}

function showEmpty(detected) {
  const isFifaSite = detected.fifaSite;
  const isSeatMap = detected.seatMap;
  const isTicketmasterEvent = detected.ticketmaster;
  const passive = detected.passive;

  document.getElementById("noData").style.display = "block";
  document.getElementById("dashboard").style.display = "none";
  document.getElementById("liveBadge").style.display = "none";

  // No game is loaded here, so brand off the tab we're sitting on rather than
  // `currentSite` — that still holds whichever site was last rendered.
  setBrand(isTicketmasterEvent ? "ticketmaster"
    : (passive || detected.unsupported || "resale"));

  const title = document.getElementById("emptyTitle");
  const hint = document.getElementById("emptyHint");
  const action = document.getElementById("emptyAction");
  const scanningHelp = document.getElementById("scanningHelp");

  if (isTicketmasterEvent) {
    title.textContent = "Ready to Scan";
    hint.textContent = "Click below to scan for available tickets on this event.";
    action.textContent = "Scan Tickets";
    action.style.display = "";
    action.onclick = (e) => {
      e.preventDefault();
      startScan();
    };
    const lmsBtn = document.getElementById("emptyActionLms");
    if (lmsBtn) lmsBtn.style.display = "none";
    scanningHelp.style.display = "none";
  } else if (passive) {
    // These sites are passive capture, not an explicit scan — inventory arrives
    // with the page's own request, so there is no button to press, and the only
    // thing that differs between them is the name in the hint.
    title.textContent = "Waiting for listings…";
    // On Location is the one source whose listings are not on the wire at
    // all: they appear in page state only once the ticket view is opened, so
    // telling someone to reload and wait would be wrong.
    hint.textContent = passive === "onlocation"
      ? "Open this event's ticket view and let the prices render — the listings " +
        "are read from the page as they appear."
      : `Reload this ${PASSIVE_SITE_LABELS[passive] || passive} event page ` +
        `and the ${passive === "evenue" ? "seats" : "tickets"} will be captured automatically.`;
    action.style.display = "none";
    const lmsBtn = document.getElementById("emptyActionLms");
    if (lmsBtn) lmsBtn.style.display = "none";
    scanningHelp.style.display = "none";
  } else if (detected.unsupported) {
    // Reached only while a site is in bring-up: recognised, endpoint not yet
    // known. `unsupported` is null today, so nothing hits this branch.
    title.textContent = `${SITE_LABELS[detected.unsupported] || detected.unsupported} not supported yet`;
    hint.textContent = "Endpoint discovery is running \u2014 reload this page, " +
      "then send the [PROBE] lines from Download logs.";
    action.style.display = "none";
    const lmsBtn = document.getElementById("emptyActionLms");
    if (lmsBtn) lmsBtn.style.display = "none";
    scanningHelp.style.display = "none";
  } else if (isSeatMap) {
    title.textContent = "Scanning\u2026";
    hint.textContent = "Capturing seat data from the map. This usually takes a few seconds.";
    action.style.display = "none";
    scanningHelp.style.display = "block";
  } else if (isFifaSite) {
    title.textContent = "Open a seat map";
    hint.textContent = "You\u2019re on the FIFA ticket site \u2014 select a match and open its seat map to start capturing prices.";
    action.style.display = "none";
    scanningHelp.style.display = "none";
  } else {
    title.textContent = "FIFA Ticket Scout";
    hint.textContent = "Open the FIFA resale or LMS ticket site and browse a seat map to start capturing prices.";
    action.textContent = "Open Resale Site";
    action.style.display = "";
    action.onclick = (e) => {
      e.preventDefault();
      chrome.tabs.create({ url: "https://fwc26-resale-usd.tickets.fifa.com" });
    };
    // Show LMS button
    const lmsBtn = document.getElementById("emptyActionLms");
    if (lmsBtn) {
      lmsBtn.style.display = "";
      lmsBtn.onclick = (e) => {
        e.preventDefault();
        chrome.tabs.create({ url: "https://fwc26-shop-usd.tickets.fifa.com" });
      };
    }
    scanningHelp.style.display = "none";
  }
}

// ─── Best value ──────────────────────────────────────────────────────────
// A deal is not the cheapest ticket — it is a ticket that is cheap FOR WHAT IT
// IS. Section 206 at $1,005 is a deal when the rest of 206 is $1,340; section
// 613 at $97 is not, if that is simply what 613 costs.
//
// Every listing is scored against its PEERS, found on a ladder:
//
//   1. other listings in the same section
//   2. other listings in the same curated tier (your venue categories)
//   3. the rest of the event
//
// The first rung with enough listings wins. The comparison is against the
// MEDIAN peer price, never the average: one $3,000 listing in a section would
// otherwise make everything around it look like a bargain.
const DEAL_MIN_PEERS = 4;        // below this a median says nothing
const DEAL_MAX_RESULTS = 25;

function median(values) {
  if (!values.length) return null;
  const v = values.slice().sort((a, b) => a - b);
  const mid = Math.floor(v.length / 2);
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
}

// Per-seat price in dollars, fees included. buildAllClusters has already run
// centsToUSD, so this is the figure the popup prints — converting again would
// divide every price by a thousand and the ranking would still look plausible.
function dealPrice(cluster) {
  return cluster.price;
}

// The curated tier, which lives on the seats rather than the cluster.
function dealTier(cluster) {
  const seat = (cluster.seats && cluster.seats[0]) || {};
  return seat.tier || "";
}

// Peers on the first rung of the ladder that has enough listings to compare
// against. Returns what was used, so the reason can say so.
function dealPeers(cluster, clusters) {
  const notMe = (c) => c !== cluster;
  const sameSection = clusters.filter((c) => notMe(c) && c.block === cluster.block);
  if (sameSection.length >= DEAL_MIN_PEERS) {
    return { peers: sameSection, scope: "section", label: `section ${cluster.block}` };
  }
  const myTier = dealTier(cluster);
  const sameTier = myTier
    ? clusters.filter((c) => notMe(c) && dealTier(c) === myTier)
    : [];
  if (sameTier.length >= DEAL_MIN_PEERS) {
    return { peers: sameTier, scope: "tier", label: myTier };
  }
  const rest = clusters.filter(notMe);
  return { peers: rest, scope: "event", label: "this event" };
}

// "4 together for less per seat than the pairs around it" — the case a plain
// price sort cannot show, because the 4 is never the cheapest line.
function dealGroupEdge(cluster, peers) {
  const mine = cluster.together != null ? cluster.together : cluster.count;
  if (!mine || mine < 2) return null;
  const smaller = peers.filter((c) => {
    const n = c.together != null ? c.together : c.count;
    return n && n < mine;
  });
  if (smaller.length < DEAL_MIN_PEERS) return null;
  const smallerMedian = median(smaller.map(dealPrice));
  const price = dealPrice(cluster);
  if (smallerMedian == null || price >= smallerMedian) return null;
  return {
    smallerMedian,
    saving: smallerMedian - price,
    pct: (smallerMedian - price) / smallerMedian,
    groupSize: mine,
  };
}

// Cheaper than listings FURTHER FROM THE FIELD in the same section. Only
// meaningful where rows are numbered: much of the resale inventory has no row
// at all, and a missing row must not read as row 0.
function dealRowEdge(cluster, peers) {
  const myRow = parseInt(String(cluster.row || "").trim(), 10);
  if (!isFinite(myRow)) return null;
  const behind = peers.filter((c) => {
    const r = parseInt(String(c.row || "").trim(), 10);
    return isFinite(r) && r > myRow && c.block === cluster.block;
  });
  if (behind.length < DEAL_MIN_PEERS) return null;
  const behindMedian = median(behind.map(dealPrice));
  const price = dealPrice(cluster);
  if (behindMedian == null || price >= behindMedian) return null;
  return { behindMedian, saving: behindMedian - price, rows: behind.length };
}

// What a listing's own attributes say about why it might be cheap. Shown, not
// subtracted: an obstructed seat at half price may be exactly what someone
// wants, but they should know before they click.
function dealCaveats(cluster) {
  const seat = (cluster.seats && cluster.seats[0]) || {};
  const out = [];
  if (seat.accessible) out.push("accessible seating");
  const attrs = Array.isArray(seat.attributes) ? seat.attributes : [];
  for (const a of attrs) {
    const text = String(a && (a.name || a.description || a) || "").trim();
    if (text && /obstruct|limited|partial|restrict|behind|side ?view/i.test(text)) {
      out.push(text.toLowerCase());
    }
  }
  // A GA line is priced at the CHEAPEST of its section's listings, so a deal
  // scored off it is a deal on some of those tickets and not on all 150. The
  // block table shows the span, but nobody buys from the block table -- say
  // the top of it here, where the score is actually acted on.
  if (seat.priceMin != null && seat.priceMax != null && seat.priceMax > seat.priceMin) {
    out.push(`cheapest of a section running to $${formatPrice(centsToUSD(seat.priceMax))}`);
  }
  if (!cluster.row) out.push("no row given");
  if (cluster.together == null || cluster.together < 2) {
    // Only worth saying on a multi-seat line, where it is a real limitation.
    if (cluster.count > 1) out.push("adjacency unknown");
  }
  return out;
}

// One score per listing, plus the sentences that explain it. No threshold:
// the list is ranked and the gap is stated, so a weak best-of is visibly weak
// rather than hidden.
function scoreDeals(seats) {
  const clusters = buildAllClusters(seats).filter((c) => c.price != null);
  if (clusters.length < 2) return [];

  const scored = [];
  for (const cluster of clusters) {
    const { peers, scope, label } = dealPeers(cluster, clusters);
    if (!peers.length) continue;
    const peerMedian = median(peers.map(dealPrice));
    if (peerMedian == null || peerMedian <= 0) continue;

    const price = dealPrice(cluster);
    const saving = peerMedian - price;
    const pct = saving / peerMedian;

    const group = dealGroupEdge(cluster, peers);
    const row = dealRowEdge(cluster, peers);

    // The headline discount carries the score; the group and row edges add to
    // it, so a 4-together that also undercuts its section outranks a single
    // seat with the same discount.
    let score = pct * 100;
    if (group) score += group.pct * 40;
    if (row) score += 10;
    // A section with five listings is a weaker statement than one with fifty.
    const confidence = Math.min(1, peers.length / 12);
    score *= 0.6 + 0.4 * confidence;

    const reasons = [];
    if (saving > 0) {
      reasons.push(`${Math.round(pct * 100)}% under ${label} ` +
        `(median $${formatPrice(peerMedian)})`);
    } else {
      reasons.push(`$${formatPrice(-saving)} over the ${label} median`);
    }
    if (group) {
      reasons.push(`${group.groupSize} together at $${formatPrice(price)} each — ` +
        `smaller groups here go for $${formatPrice(group.smallerMedian)}`);
    }
    if (row) {
      reasons.push(`cheaper than ${row.rows} listings further back ` +
        `(median $${formatPrice(row.behindMedian)})`);
    }

    scored.push({
      cluster, score, price, peerMedian, saving, pct, scope, label,
      peerCount: peers.length, group, row, reasons,
      caveats: dealCaveats(cluster),
    });
  }

  scored.sort((a, b) => b.score - a.score || b.saving - a.saving);
  return scored.slice(0, DEAL_MAX_RESULTS);
}

function renderDealsTab() {
  const container = document.getElementById("dealsContent");
  if (!container) return;

  chrome.storage.local.get(null, (data) => {
    const games = (data && data.games) || {};
    const key = currentPerfId || Object.keys(games)[0];
    const game = games[key];
    // Expanded like the dashboard's own read: the Best Value tab scores
    // listings against their peers, and a GA section left as one record would
    // weigh the same as somebody's single resale seat.
    // Accessible seating dropped as the dashboard drops it. This tab reads
    // storage on its own rather than through renderDashboard, so leaving it out
    // here is not optional: a wheelchair seat priced below the section around
    // it scores as the find of the event, and it is not one the team can buy.
    const seats = game
      ? scoutPartitionAccessible(expandSeatCounts(
          Object.values(game.seats || {}).filter((s) => s.exclusive !== false && s.price != null))).seats
      : [];

    if (seats.length < 2) {
      container.innerHTML = `
        <div class="deals-empty">
          <p class="deals-empty-title">Nothing to compare yet</p>
          <p class="deals-empty-hint">Capture an event on the Scanner tab and its best
          value listings appear here.</p>
        </div>`;
      return;
    }

    const deals = scoreDeals(seats);
    if (!deals.length) {
      container.innerHTML = `
        <div class="deals-empty">
          <p class="deals-empty-title">No comparison possible</p>
          <p class="deals-empty-hint">This event has too few listings to say what is
          cheap for what it is.</p>
        </div>`;
      return;
    }

    // Said plainly: this is a ranking, not a verdict. On an evenly priced event
    // the top entry may be barely under its peers, and the gap shown says so.
    const head = `
      <div class="deals-head">
        <span class="deals-head-title">Best value</span>
        <span class="deals-head-note">${deals.length} listing${deals.length !== 1 ? "s" : ""},
        ranked by how far under comparable seats they sit</span>
      </div>`;

    const rows = deals.map((d, i) => {
      const c = d.cluster;
      const together = c.together != null ? c.together : c.count;
      const where = [
        `Block ${c.block}`,
        c.row ? `Row ${c.row}` : null,
        together > 1 ? `${together} together` : (c.count > 1 ? `${c.count} seats` : "single seat"),
      ].filter(Boolean).join(" · ");
      const pctClass = d.pct >= 0.25 ? "deal-pct-strong" : d.pct > 0 ? "deal-pct" : "deal-pct-none";
      const pctText = d.pct > 0 ? `-${Math.round(d.pct * 100)}%` : "—";
      const caveats = d.caveats.length
        ? `<div class="deal-caveats">${d.caveats.join(" · ")}</div>`
        : "";
      // The peer count is shown because four listings and forty are not the
      // same evidence, and the ranking cannot say that on its own.
      return `
        <div class="deal-row">
          <div class="deal-rank">${i + 1}</div>
          <div class="deal-main">
            <div class="deal-where">${where}</div>
            <div class="deal-why">${d.reasons.join("<br>")}</div>
            <div class="deal-peers">compared with ${d.peerCount} listing${d.peerCount !== 1 ? "s" : ""} in ${d.label}</div>
            ${caveats}
          </div>
          <div class="deal-figures">
            <div class="deal-price">$${formatPrice(d.price)}</div>
            <div class="${pctClass}">${pctText}</div>
          </div>
        </div>`;
    }).join("");

    container.innerHTML = head + `<div class="deals-list">${rows}</div>`;
  });
}

// ─── Section filter ──────────────────────────────────────────────────────
// Typed into the box above the category tabs, applied to every source: it
// matches a seat's `block`, which every parser fills with the section.
//
// Deliberately not persisted. A filter restored from a previous session looks
// exactly like an event that captured almost nothing, which is the kind of
// thing that costs an afternoon.
let sectionFilter = "";
let currentGameData = null;

// "114, 115" and "114 115" both mean the same two sections.
function sectionFilterTerms(raw) {
  return String(raw || "")
    .split(/[\s,;]+/)
    .map((t) => t.trim().toUpperCase())
    .filter(Boolean);
}

// A seat matches when any term matches its block. Exact first, then a
// word-ish match ("114" finds "Club 114"), then a plain substring so a partial
// number narrows as you type.
function seatMatchesSection(seat, terms) {
  if (!terms.length) return true;
  const block = String((seat && seat.block) || "").toUpperCase();
  if (!block) return false;
  for (const term of terms) {
    if (block === term) return true;
    if (new RegExp("(^|[^A-Z0-9])" + escapeRegExp(term) + "([^A-Z0-9]|$)").test(block)) return true;
    // Substring only for two characters or more: a lone "C" would otherwise
    // match Club, Concourse and every section with a C in it.
    if (term.length > 1 && block.indexOf(term) !== -1) return true;
  }
  return false;
}

function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function applySectionFilter(seats) {
  const terms = sectionFilterTerms(sectionFilter);
  if (!terms.length) return seats;
  return seats.filter((s) => seatMatchesSection(s, terms));
}

// Says what the filter did, including when it matched nothing — otherwise an
// empty dashboard is indistinguishable from an event with no seats.
function renderSectionFilterInfo(shown, total) {
  const info = document.getElementById("sectionFilterInfo");
  const input = document.getElementById("sectionFilter");
  const clear = document.getElementById("sectionFilterClear");
  if (!info || !input || !clear) return;
  const terms = sectionFilterTerms(sectionFilter);
  clear.style.display = terms.length ? "block" : "none";
  if (!terms.length) {
    info.textContent = "";
    info.classList.remove("no-match");
    input.classList.remove("no-match");
    return;
  }
  const none = shown === 0;
  info.textContent = none
    ? `no seats in ${terms.join(", ")}`
    : `${shown} of ${total} seats`;
  info.classList.toggle("no-match", none);
  input.classList.toggle("no-match", none);
}

// How many seats the popup is not showing, so a count that looks short is
// explained rather than merely looking wrong. Says nothing at all when there
// were none, which is the common case.
function renderAccessibleNote(dropped) {
  const el = document.getElementById("accessibleNote");
  if (!el) return;
  el.textContent = dropped
    ? `${dropped.toLocaleString()} accessible seat${dropped === 1 ? "" : "s"} not shown`
    : "";
}

function wireSectionFilter() {
  const input = document.getElementById("sectionFilter");
  const clear = document.getElementById("sectionFilterClear");
  if (!input || input.dataset.wired) return;
  input.dataset.wired = "1";
  const redraw = () => {
    sectionFilter = input.value;
    if (currentGameData) renderDashboard(currentGameData);
  };
  input.addEventListener("input", redraw);
  input.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && input.value) { input.value = ""; redraw(); }
  });
  if (clear) {
    clear.addEventListener("click", () => { input.value = ""; redraw(); input.focus(); });
  }
}

function renderDashboard(game) {
  document.getElementById("noData").style.display = "none";
  document.getElementById("dashboard").style.display = "block";
  document.getElementById("liveBadge").style.display = "inline-flex";

  // Restore scan time from storage
  if (!lastScanTime) {
    chrome.storage.local.get("lastScanTime", (d) => {
      lastScanTime = d.lastScanTime || 0;
      updateScanAgo();
    });
  }

  // Expanded once, here, before anything reads it. A stored record can stand
  // for several tickets — Ticketmaster publishes a GA section as a section and
  // a count, with no seats named — and every figure below counts rows: the
  // stats bar, the category tabs, the histogram, Best Deals, the block table.
  // Expanding in one place is the same reason the section filter is applied in
  // one place: it is what stops them disagreeing with each other.
  const allSeats = expandSeatCounts(
    Object.values(game.seats || {}).filter(s => s.exclusive !== false && s.price != null));
  // Unreachable on any real venue, and reported rather than passed off as the
  // whole figure if it ever is — which is the mistake the old 200 ceiling made.
  if (allSeats.truncated && allSeats.truncated.length) {
    console.warn("[popup] seat counts too large to draw in full: " +
      allSeats.truncated.map((t) => `${t.block} showing ${t.used} of ${t.want}`).join(", "));
  }
  const match = game.match;

  // Filtered once, here: everything below draws from the same list, so the
  // stats, the category tabs, the best deals and the block table always agree.
  currentGameData = game;
  wireSectionFilter();

  // Accessible seating is dropped here, before anything below reads the list.
  // The team does not buy or shadow it, and the exported file has left it out
  // since v3.8.0 -- but the popup went on counting it, so the Seats figure and
  // the row count of the file exported from that very screen disagreed on
  // every event that had any, and neither number was wrong. Dropped in the
  // same one place as the section filter, for the same reason: it is what
  // stops the stats, the tabs, the deals and the block table from
  // contradicting each other.
  const sellable = scoutPartitionAccessible(allSeats);
  renderAccessibleNote(sellable.dropped);

  const seats = applySectionFilter(sellable.seats);
  renderSectionFilterInfo(seats.length, sellable.seats.length);

  renderMatchInfo(match, seats.length);
  renderStatsBar(seats);
  renderCategorySections(seats, match?.venue);
  renderBlockTable(seats);
}

// --- Match Info ---

function scanSpeedHtml() {
  const locked = userLevel < TIERS.PRO;
  const lock = '<span class="lock-icon">&#x1F512;</span>';

  function speedBtn(speed, emoji, title) {
    const isLocked = locked && speed !== "balanced";
    const cls = isLocked ? "speed-btn locked" : "speed-btn";
    const suffix = isLocked ? " (Pro)" : "";
    return `<button class="${cls}" data-speed="${speed}" title="${title}${suffix}">${emoji}${isLocked ? lock : ""}</button>`;
  }

  return `<div class="scan-speed-container">
    <span class="scan-speed-title">Scan</span>
    <div class="scan-speed-btns" id="scanSpeedBtns">
      ${speedBtn("stealth", "&#x1F422;", "Stealth &#8212; Looks like a human casually browsing. Lowest detection risk.")}
      ${speedBtn("cautious", "&#x1F6B6;", "Cautious &#8212; Slower, good for accounts with tickets you can't afford to lose.")}
      ${speedBtn("balanced", "&#x2696;&#xFE0F;", "Balanced &#8212; Good mix of speed and safety. Recommended.")}
      ${speedBtn("aggressive", "&#x1F525;", "Aggressive &#8212; Fastest scan. Higher detection risk.")}
    </div>
    <div class="scan-pill" id="scanPill"><div class="scan-pill-bar"><div class="scan-pill-fill" id="scanPillFill"></div></div><span class="scan-pill-text" id="scanPillText"></span></div>
  </div>`;
}

// Composite render key ("<name>|<hasSeats>"), not just the name.
// Reset to null anywhere the header must be redrawn from scratch.
let lastMatchName = null;

function renderMatchInfo(match, seatCount) {
  const el = document.getElementById("matchInfo");

  // Skip re-render if match info hasn't changed (avoids pill/speed flicker)
  // Whether seats exist is part of the key, not just the name. Keying on the
  // name alone meant a nameless event kept the key at null when seats arrived,
  // so the header stayed on "Match data loading..." for the rest of the
  // session even though the scan had finished.
  const hasSeats = (seatCount || 0) > 0;
  const renderKey = `${match?.name ?? ""}|${hasSeats}`;
  if (el.children.length > 0 && renderKey === lastMatchName) return;
  lastMatchName = renderKey;

  if (match?.name) {
    // FIFA packs "… / matchNum / teams / venue" into one string; Ticketmaster
    // has no such delimiter and supplies venue as its own field.
    const parts = match.name.split(" / ");
    const matchNum = parts[1] || "";
    const teams = parts[2] || match.name;
    const venue = parts[3] || match.venue || "";
    const date = match.date ? formatDate(match.date) : "";

    const siteBadge = `<span class="site-badge site-${currentSite}">${SITE_LABELS[currentSite] || "Resale"}</span>`;
    el.innerHTML = `
      <div class="match-top-row">
        <div class="match-teams">${escapeHtml(teams)} ${siteBadge}</div>
        ${scanSpeedHtml()}
      </div>
      <div class="match-meta">
        ${matchNum ? `<span>${escapeHtml(matchNum)}</span>` : ""}
        ${matchNum && venue ? `<span class="sep">&middot;</span>` : ""}
        ${venue ? `<span>${escapeHtml(venue)}</span>` : ""}
        ${(matchNum || venue) && date ? `<span class="sep">&middot;</span>` : ""}
        ${date ? `<span>${escapeHtml(date)}</span>` : ""}
      </div>
    `;
  } else if (hasSeats) {
    // Seats are in, so nothing further is coming: this site published no event
    // name we could read. Saying "loading" here waits forever, and the FIFA
    // advice to browse the seat map does not apply on the resale sites.
    const label = SITE_LABELS[currentSite] || "This site";
    const siteBadge = `<span class="site-badge site-${currentSite}">${label}</span>`;
    const venue = match?.venue || "";
    el.innerHTML = `
      <div class="match-top-row">
        <div class="match-teams">${venue ? escapeHtml(venue) : "Seats captured"} ${siteBadge}</div>
        ${scanSpeedHtml()}
      </div>
      <div class="match-meta">${label} did not publish an event name for this page</div>
    `;
  } else {
    el.innerHTML = `
      <div class="match-top-row">
        <div class="match-teams">Match data loading&hellip;</div>
        ${scanSpeedHtml()}
      </div>
      <div class="match-meta">Browse the seat map to capture match info</div>
    `;
  }
  initSpeedButtons();
  restorePillProgress();
}

let lastPillPct = 0;
let scanStartTime = 0;
let scanElapsed = 0;
let currentPerfId = null;
let currentSite = "resale";

// Shared by the per-match site badge and the header brand below, so the two can
// never disagree about what site the popup is showing.
// Remote config lives in this repo, fetched at runtime so scan timing, the
// update banner and the venue categories can change without a store release.
//
// This pointed at the UPSTREAM repo, not this fork: `version.json` there read
// 2.2.0, which is below every version shipped here, so the update banner could
// never fire — and upstream controlled this fork's scan timing. Anyone forking
// again changes this one line.
const CONFIG_REPO = "https://raw.githubusercontent.com/moldypunkin/fifa-ticket-scout/main";

const SITE_LABELS = { lms: "LMS", ticketmaster: "Ticketmaster", seatgeek: "SeatGeek", stubhub: "StubHub", evenue: "Evenue", tickpick: "TickPick", axs: "AXS", vividseats: "Vivid Seats", gametime: "Gametime", gotickets: "GoTickets", ticketsforless: "TicketsForLess", rutheckerd: "Ruth Eckerd Hall", onlocation: "On Location", starlight: "Starlight Theatre", resale: "Resale" };

// The header follows the active site. `lms` and `resale` are both FIFA
// properties, so they keep the original name.
// Filename slug per site, for CSV exports. Deliberately not SITE_BRANDS —
// that is display copy ("StubHub Scout") and collapses resale and lms into a
// single name, but those are different FIFA sites with different prices and
// the export already distinguishes them in its `# Site:` header.
const SITE_FILE_TAGS = {
  resale: "fifa-resale",
  lms: "fifa-lms",
  ticketmaster: "ticketmaster",
  seatgeek: "seatgeek",
  stubhub: "stubhub",
  evenue: "evenue",
  tickpick: "tickpick",
  axs: "axs",
  vividseats: "vividseats",
  gametime: "gametime",
  gotickets: "gotickets",
  ticketsforless: "ticketsforless",
  rutheckerd: "ruth-eckerd-hall",
  starlight: "starlight-theatre",
  onlocation: "onlocation",
};

function siteFileTag(site) {
  const known = SITE_FILE_TAGS[site];
  if (known) return known;
  // An unrecognised site still names itself rather than going anonymous.
  const cleaned = String(site || "").replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-|-$/g, "");
  return cleaned || "unknown-site";
}

// The shipped mapping, captured before any user import overlays it, so
// repeated imports layer over the original rather than over each other.
const SHIPPED_VENUE_TIER_DATA = self.VENUE_TIER_DATA;

// Sites whose inventory is read from the page's own network traffic rather
// than a request we issue. The single list of which sites are passive: the
// empty state and the reload-instead-of-scan path both read it, so adding a
// site is one edit.
const PASSIVE_SITE_LABELS = {
  stubhub: "StubHub",
  seatgeek: "SeatGeek",
  evenue: "Evenue",
  tickpick: "TickPick",
  axs: "AXS",
  vividseats: "Vivid Seats",
  gametime: "Gametime",
  gotickets: "GoTickets",
  ticketsforless: "TicketsForLess",
  rutheckerd: "Ruth Eckerd Hall",
  onlocation: "On Location",
  starlight: "Starlight Theatre",
};

const SITE_BRANDS = {
  lms: "FIFA Ticket Scout",
  resale: "FIFA Ticket Scout",
  ticketmaster: "Ticketmaster Scout",
  seatgeek: "SeatGeek Scout",
  stubhub: "StubHub Scout",
  evenue: "Evenue Scout",
  tickpick: "TickPick Scout",
  axs: "AXS Scout",
  vividseats: "Vivid Seats Scout",
  gametime: "Gametime Scout",
  gotickets: "GoTickets Scout",
  ticketsforless: "TicketsForLess Scout",
  rutheckerd: "Ruth Eckerd Hall Scout",
  starlight: "Starlight Theatre Scout",
};

function setBrand(site) {
  const name = SITE_BRANDS[site] || SITE_BRANDS.resale;
  const title = document.getElementById("brandTitle");
  const logo = document.getElementById("brandLogo");
  if (title) title.textContent = name;
  // Keep alt in step with the visible text rather than letting it go stale.
  if (logo) logo.alt = name;
  document.title = name;
}

function formatElapsed(ms) {
  const s = Math.round(ms / 1000);
  return Math.ceil(s / 2) * 2 + "s";
}

function restorePillProgress() {
  const fill = document.getElementById("scanPillFill");
  const text = document.getElementById("scanPillText");
  const pct = lastPillPct > 0 ? lastPillPct : 100;
  if (fill) fill.style.width = pct + "%";
  if (text && scanElapsed > 0) {
    text.textContent = formatElapsed(scanElapsed);
  }
}

// --- Stats Bar ---

let cachedScanSpeed = null;

function initSpeedButtons() {
  const container = document.getElementById("scanSpeedBtns");
  if (!container || container.dataset.listenersAttached) return;
  container.dataset.listenersAttached = "1";
  const btns = container.querySelectorAll(".speed-btn");
  const apply = (speed) => {
    btns.forEach((b) => b.classList.toggle("active", b.dataset.speed === speed));
  };
  if (cachedScanSpeed) {
    // Clamp if user was Pro but downgraded
    if (cachedScanSpeed !== "balanced" && userLevel < TIERS.PRO) {
      cachedScanSpeed = "balanced";
      chrome.storage.local.set({ scanSpeed: cachedScanSpeed });
    }
    apply(cachedScanSpeed);
  } else {
    chrome.storage.local.get("scanSpeed", (data) => {
      cachedScanSpeed = data.scanSpeed || "balanced";
      if (cachedScanSpeed !== "balanced" && userLevel < TIERS.PRO) {
        cachedScanSpeed = "balanced";
        chrome.storage.local.set({ scanSpeed: cachedScanSpeed });
      }
      apply(cachedScanSpeed);
    });
  }
  btns.forEach((btn) => {
    btn.addEventListener("click", () => {
      const speed = btn.dataset.speed;

      // Gate non-balanced speeds behind Pro
      if (speed !== "balanced" && userLevel < TIERS.PRO) {
        const licenseBody = document.getElementById("licenseBody");
        const licenseToggle = document.getElementById("licenseToggle");
        if (licenseBody.style.display === "none") {
          licenseBody.style.display = "block";
          licenseToggle.querySelector(".chevron").classList.add("open");
        }
        document.getElementById("licenseSection").scrollIntoView({ behavior: "smooth" });
        const input = document.getElementById("licenseInput");
        if (input) {
          input.focus();
          input.classList.add("flash");
          setTimeout(() => input.classList.remove("flash"), 600);
        }
        return;
      }

      cachedScanSpeed = speed;
      apply(cachedScanSpeed);
      chrome.storage.local.set({ scanSpeed: cachedScanSpeed });
    });
  });
}

function renderStatsBar(seats) {
  const el = document.getElementById("statsBar");

  if (seats.length > 0) {
    const prices = seats.map((s) => centsToUSD(s.price));
    const min = Math.min(...prices);
    const max = Math.max(...prices);

    el.innerHTML = `
      <div class="stat">
        <div class="stat-value">${seats.length.toLocaleString()}</div>
        <div class="stat-label">Seats</div>
      </div>
      <div class="stat">
        <div class="stat-value">$${formatPrice(min)}</div>
        <div class="stat-label">Cheapest</div>
      </div>
      <div class="stat">
        <div class="stat-value">$${formatPrice(max)}</div>
        <div class="stat-label">Priciest</div>
      </div>
    `;
  } else {
    el.innerHTML = `
      <div class="stat">
        <div class="stat-value">0</div>
        <div class="stat-label">Seats</div>
      </div>
      <div class="stat">
        <div class="stat-value">&mdash;</div>
        <div class="stat-label">Cheapest</div>
      </div>
      <div class="stat">
        <div class="stat-value">&mdash;</div>
        <div class="stat-label">Priciest</div>
      </div>
    `;
  }
}

// --- Category Tabs with Distribution + Cheapest Clusters ---

let activeCatIndex = -1;
let currentCatData = [];

// How the tabs below are grouped: "category" (the site's own value) or "tier"
// (the seating band from tiers.js). Null means the user has not chosen, in
// which case resolveGroupBy() picks per site.
let groupBy = null;

// The marketplace adapters stamp one constant category on every seat
// ("resale"/"primary"/"standard"), so grouping by it yields a single tab that
// separates nothing — default those sites to Tier. FIFA has real CAT 1/2/3/4
// and keeps defaulting to Category. An explicit choice always wins.
function resolveGroupBy(seats) {
  if (groupBy) return groupBy;
  const distinct = new Set(seats.map((s) => s.category || "Unknown"));
  return distinct.size < 2 ? "tier" : "category";
}

function saveFilters() {
  chrome.storage.local.set({ filters: { activeCatIndex, groupBy, selectedTogether: [...selectedTogether] } });
}
let selectedTogether = new Set([1, 2, 3, 4, 5, 6]); // all ON by default

// The Category | Tier switch above the tabs. Rendered on every pass so the
// active side and the hint stay in step with what is actually being shown.
function renderGroupToggle(seats, venue, mode) {
  const el = document.getElementById("groupToggle");
  if (!el) return;

  const catCount = new Set(seats.map((s) => s.category || "Unknown")).size;
  const tierCount = new Set(
    seats.map((s) => VenueTiers.tierFor(venue, s.block, s.row))
  ).size;

  // The toggle ALWAYS renders. It used to hide itself when neither axis had
  // two buckets, which read as "the toggle is broken" rather than "there is
  // nothing to switch to" — and it came and went mid-session, because:
  //
  //   * every non-FIFA adapter stamps a constant `category` ("resale",
  //     "primary"), so catCount is 1 on those sites permanently; and
  //   * StubHub and TickPick capture inventory in filtered chunks, so early on
  //     the seats can all sit in one tier and tierCount is 1 too.
  //
  // A chunk landing later widened the spread and the control reappeared. Now
  // the side you cannot switch to is disabled and says why, so its position is
  // stable and the reason is visible at the moment it matters.

  // In Tier mode, say where the tiers came from. A curated venue mapping and
  // the section-text heuristic both produce plausible-looking tiers, so without
  // this a venue-name mismatch reads as working — you would just quietly get
  // "Lower (100s)" instead of "Cat F - LL Endzone".
  let hint = "";
  if (mode === "tier") {
    const d = VenueTiers.diagnose(venue);
    if (d.matched) {
      hint = `<span class="group-toggle-hint" title="Matched venue key: ${escapeHtml(d.key)}">` +
             `${escapeHtml(d.key)} &middot; ${d.sections} mapped sections</span>`;
    } else if (!d.venue) {
      hint = `<span class="group-toggle-hint group-toggle-warn" ` +
             `title="No venue on this event, so the section-text heuristic is used">` +
             `no venue &middot; heuristic</span>`;
    } else {
      hint = `<span class="group-toggle-hint group-toggle-warn" ` +
             `title="&quot;${escapeHtml(d.venue)}&quot; has no mapping, so the section-text heuristic is used">` +
             `${escapeHtml(d.key)} unmapped &middot; heuristic</span>`;
    }
  }
  if (!hint && catCount < 2) {
    hint = `<span class="group-toggle-hint">this site reports one category</span>`;
  }

  // A side with one bucket cannot be switched to, but stays visible and
  // explains itself on hover.
  const btn = (value, label, count) => {
    const disabled = count < 2 && mode !== value;
    const why = disabled
      ? ` title="Only one ${label.toLowerCase()} in this scan, so there is nothing to group by"`
      : "";
    return `
    <button class="group-toggle-btn ${mode === value ? "active" : ""}` +
      `${disabled ? " disabled" : ""}" data-group="${value}"` +
      `${disabled ? " disabled" : ""}${why}>
      ${label} <span class="group-toggle-count">${count}</span>
    </button>`;
  };

  el.innerHTML = `
    <span class="group-toggle-label">Group by</span>
    <span class="group-toggle-btns">
      ${btn("category", "Category", catCount)}
      ${btn("tier", "Tier", tierCount)}
    </span>
    ${hint}`;

  el.querySelectorAll(".group-toggle-btn").forEach((b) => {
    b.addEventListener("click", () => {
      if (b.dataset.group === mode || b.disabled) return;
      groupBy = b.dataset.group;
      // The two modes produce different bucket counts, so a held index would
      // point at the wrong tab. Fall back to All.
      activeCatIndex = -1;
      saveFilters();
      renderCategorySections(seats, venue);
    });
  });
}

function renderCategorySections(seats, venue) {
  const tabsEl = document.getElementById("catTabs");
  const contentEl = document.getElementById("catContent");

  const mode = resolveGroupBy(seats);
  renderGroupToggle(seats, venue, mode);

  // Group seats by category, or by seat tier when that is the active mode.
  //
  // The tier is ALWAYS recomputed here rather than read from the stored
  // `s.tier`. That field is a snapshot from scan time, but venue-tiers.js
  // ships with the extension and changes on release — so a seat scanned
  // before a mapping landed keeps a stale tier forever, and the corrected
  // lookup never runs. Recomputing is cheap: normSec and venueKey are both
  // memoized. FIFA seats have no stored tier at all and need this anyway.
  const groups = {};
  for (const s of seats) {
    const cat = mode === "tier"
      ? VenueTiers.tierFor(venue, s.block, s.row)
      : (s.category || "Unknown");
    if (!groups[cat]) groups[cat] = { seats: [], color: s.color };
    // A tier can span several FIFA categories, so the dot colour is only
    // meaningful when every seat in the bucket agrees on it.
    else if (groups[cat].color !== s.color) groups[cat].color = null;
    groups[cat].seats.push(s);
  }

  // Both modes sort alphabetically, so a tab sits where you expect to find it
  // rather than moving as seat counts shift. tierNameCmp keeps row-split
  // families ("Cat A", "Cat A1", "Cat A2") adjacent and handles numbers, so
  // "Category 2" precedes "Category 10".
  currentCatData = Object.entries(groups)
    .sort((a, b) => VenueTiers.tierNameCmp(a[0], b[0]));

  if (currentCatData.length === 0) {
    tabsEl.innerHTML = "";
    contentEl.innerHTML = "";
    return;
  }

  // Clamp active index (-1 = All)
  if (activeCatIndex >= currentCatData.length) activeCatIndex = -1;

  // Render tabs — "All" first, then categories by seat count
  const totalSeats = currentCatData.reduce((sum, [, d]) => sum + d.seats.length, 0);
  const allTab = `<button class="cat-tab ${activeCatIndex === -1 ? "active" : ""}" data-index="-1">
    All
    <span class="cat-tab-count">${totalSeats}</span>
  </button>`;

  const catTabs = currentCatData
    .map(([cat, data], i) => {
      // Tier names may be long ("Cat A - LL Chiefs Center 3") — show the short
      // form on the pill and the full name on hover.
      const shortName = mode === "tier"
        ? VenueTiers.tierAbbrev(cat)
        : cat.replace("Category ", "Cat ");
      const title = shortName !== cat ? ` title="${escapeHtml(cat)}"` : "";
      const dotColor = data.color || "#6b7588";
      return `<button class="cat-tab ${i === activeCatIndex ? "active" : ""}" data-index="${i}"${title}>
        <span class="category-dot" style="background:${dotColor}"></span>${escapeHtml(shortName)}
        <span class="cat-tab-count">${data.seats.length}</span>
      </button>`;
    })
    .join("");

  tabsEl.innerHTML = allTab + catTabs;

  // Tab click handlers
  tabsEl.querySelectorAll(".cat-tab").forEach((btn) => {
    btn.addEventListener("click", () => {
      activeCatIndex = parseInt(btn.dataset.index);
      saveFilters();
      renderCategorySections(seats, venue);
    });
  });

  // Render active category content
  let activeSeats, activeColor;
  if (activeCatIndex === -1) {
    // All categories combined
    activeSeats = currentCatData.flatMap(([, d]) => d.seats);
    activeColor = "#1a3d8f";
  } else {
    const [, data] = currentCatData[activeCatIndex];
    activeSeats = data.seats;
    activeColor = data.color || "#1a3d8f";
  }

  // Build clusters first so we can filter seats by "together" count
  const allClusters = buildAllClusters(activeSeats);
  const allOn = selectedTogether.size === 6;
  const filteredClusters = allOn
    ? allClusters
    : allClusters.filter((c) => {
        // `together` is how many are known to adjoin, which for an unnumbered
        // group is 1 however many seats it holds. Filtering on `count` would
        // offer a group of seven as "7 together" when nothing establishes that.
        const n = c.together != null ? c.together : c.count;
        if (n >= 6) return selectedTogether.has(6);
        return selectedTogether.has(n);
      });

  // When filtering by together count, only use seats from qualifying clusters
  let displaySeats;
  if (!allOn) {
    // Same reason as the clustering above: a composite key collapsed every
    // unnumbered seat in a block and row into one, so filtering by "together"
    // count dropped all but the first.
    const qualifyingSeats = new Set();
    for (const c of filteredClusters) {
      for (const s of c.seats) qualifyingSeats.add(s);
    }
    displaySeats = activeSeats.filter((s) => qualifyingSeats.has(s));
  } else {
    displaySeats = activeSeats;
  }

  const prices = displaySeats.map((s) => centsToUSD(s.price));
  const sortedPrices = prices.slice().sort((a, b) => a - b);

  let statsHtml, histHtml;
  if (sortedPrices.length > 0) {
    const min = sortedPrices[0];
    const max = sortedPrices[sortedPrices.length - 1];
    const avg = prices.reduce((a, b) => a + b, 0) / prices.length;
    const median = sortedPrices.length % 2 === 0
      ? (sortedPrices[sortedPrices.length / 2 - 1] + sortedPrices[sortedPrices.length / 2]) / 2
      : sortedPrices[Math.floor(sortedPrices.length / 2)];

    statsHtml = `
      <div class="cat-stats">
        <span class="cat-stat">
          <span class="cat-stat-label">Cheapest</span>
          <span class="price-green">$${formatPrice(min)}</span>
        </span>
        <span class="cat-stat">
          <span class="cat-stat-label">Median</span>
          <span class="price-white">$${formatPrice(median)}</span>
          <span class="price-avg">avg $${formatPrice(avg)}</span>
        </span>
        <span class="cat-stat">
          <span class="cat-stat-label">Highest</span>
          <span class="price-red">$${formatPrice(max)}</span>
        </span>
      </div>`;
    histHtml = buildDistribution(prices, activeColor);
  } else {
    statsHtml = `
      <div class="cat-stats">
        <span class="cat-stat">
          <span class="cat-stat-label">Cheapest</span>
          <span class="price-green">&mdash;</span>
        </span>
        <span class="cat-stat">
          <span class="cat-stat-label">Median</span>
          <span class="price-white">&mdash;</span>
        </span>
        <span class="cat-stat">
          <span class="cat-stat-label">Highest</span>
          <span class="price-red">&mdash;</span>
        </span>
      </div>`;
    histHtml = "";
  }

  const clustersHtml = renderClusterPage(filteredClusters, 0);

  const togetherBtns = [1, 2, 3, 4, 5, 6]
    .map((n) => {
      const label = n === 6 ? "6+" : String(n);
      const active = selectedTogether.has(n) ? "active" : "";
      return `<button class="together-btn ${active}" data-tog="${n}">${label}</button>`;
    })
    .join("");

  const seatCount = !allOn
    ? `<span class="together-count">${displaySeats.length} seats</span>`
    : "";

  contentEl.innerHTML = `
    <div class="together-filter">
      <span class="together-label">Seats together</span>
      <div class="together-btns">${togetherBtns}</div>
      ${seatCount}
    </div>
    ${statsHtml}
    ${histHtml}
    <div class="cheapest-header">
      Best Deals <span class="deals-count">${filteredClusters.length} groups</span>
    </div>
    <div id="clusterContainer">${clustersHtml}</div>
  `;

  // Together-filter click handlers
  contentEl.querySelectorAll(".together-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const n = parseInt(btn.dataset.tog);
      if (selectedTogether.has(n)) {
        selectedTogether.delete(n);
      } else {
        selectedTogether.add(n);
      }
      // If all toggled off, reset to all ON
      if (selectedTogether.size === 0) {
        selectedTogether = new Set([1, 2, 3, 4, 5, 6]);
      }
      saveFilters();
      renderCategorySections(seats, venue);
    });
  });

  // Attach pagination handler
  attachClusterPagination(filteredClusters);

  // Drag-to-scroll on category tabs
  initCatTabsDrag();
}

function initCatTabsDrag() {
  const el = document.getElementById("catTabs");
  if (!el || el.dataset.dragInit) return;
  el.dataset.dragInit = "1";
  let isDown = false, startX, scrollLeft, moved;
  el.addEventListener("mousedown", (e) => {
    isDown = true; moved = false;
    el.classList.add("grabbing");
    startX = e.pageX - el.offsetLeft;
    scrollLeft = el.scrollLeft;
  });
  el.addEventListener("mouseleave", () => { isDown = false; el.classList.remove("grabbing"); });
  el.addEventListener("mouseup", () => { isDown = false; el.classList.remove("grabbing"); });
  el.addEventListener("mousemove", (e) => {
    if (!isDown) return;
    e.preventDefault();
    moved = true;
    el.scrollLeft = scrollLeft - (e.pageX - el.offsetLeft - startX);
  });
}

function buildDistribution(prices, color) {
  const isLms = currentSite === "lms";
  if (prices.length < (isLms ? 1 : 2)) return "";

  const sorted = prices.slice().sort((a, b) => a - b);
  const totalSeats = sorted.length;

  // LMS: show full distribution (face-value, no outliers to trim)
  // Resale: bottom 80% get individual buckets, top 20% lumped together
  const useTail = !isLms;
  const cutoffIndex = useTail ? Math.floor(totalSeats * 0.8) : totalSeats;
  const mainPrices = sorted.slice(0, cutoffIndex);
  const tailPrices = sorted.slice(cutoffIndex);

  if (mainPrices.length < (isLms ? 1 : 2)) return "";

  const mainMin = mainPrices[0];
  const mainMax = mainPrices[mainPrices.length - 1];
  const mainRange = mainMax - mainMin;

  // LMS: single-price categories get one bar with empty flanking buckets; resale needs a range
  if (mainRange === 0 && !isLms) return "";
  if (mainRange === 0) {
    const lo = mainMin - 250;
    const hi = mainMin + 250;
    const emptyBar = `<div class="hist-bar" title="$${formatPrice(lo < 0 ? 0 : lo)}: 0 seats" style="height:1px;background:${color};opacity:0.08;"></div>`;
    const fullBar = `<div class="hist-bar" title="$${formatPrice(mainMin)}: ${totalSeats} seat${totalSeats !== 1 ? "s" : ""}" style="height:100%;background:${color};opacity:0.8;"></div>`;
    const emptyBar2 = `<div class="hist-bar" title="$${formatPrice(hi)}: 0 seats" style="height:1px;background:${color};opacity:0.08;"></div>`;
    return `
    <div class="distribution">
      <div class="hist-chart">${emptyBar}${fullBar}${emptyBar2}</div>
      <div class="hist-labels">
        <span>$${formatPrice(lo < 0 ? 0 : lo)}</span>
        <span class="hist-total">${totalSeats} seats</span>
        <span>$${formatPrice(hi)}</span>
      </div>
    </div>`;
  }

  // Target ~20 bars for the main section, round bucket size to a clean number
  let rawBucketSize = mainRange / 20;
  // Round to nearest nice number: 50, 100, 250, 500, 1000, 2500, 5000
  const niceSteps = [25, 50, 100, 250, 500, 1000, 2500, 5000];
  let bucketSize = niceSteps.find((s) => s >= rawBucketSize) || rawBucketSize;

  const bucketStart = Math.floor(mainMin / bucketSize) * bucketSize;
  const mainBucketCount = Math.ceil((mainMax - bucketStart) / bucketSize) + 1;
  const hasTail = tailPrices.length > 0;
  const totalBuckets = mainBucketCount + (hasTail ? 1 : 0);
  const buckets = new Array(totalBuckets).fill(0);

  for (const p of mainPrices) {
    let idx = Math.floor((p - bucketStart) / bucketSize);
    if (idx < 0) idx = 0;
    if (idx >= mainBucketCount) idx = mainBucketCount - 1;
    buckets[idx]++;
  }
  if (hasTail) buckets[totalBuckets - 1] = tailPrices.length;

  const maxBucket = Math.max(...buckets);
  const tailMin = tailPrices.length > 0 ? tailPrices[0] : 0;
  const tailMax = tailPrices.length > 0 ? tailPrices[tailPrices.length - 1] : 0;

  const bars = buckets
    .map((count, i) => {
      const isTail = hasTail && i === totalBuckets - 1;
      let label;
      if (isTail) {
        label = `$${formatPrice(tailMin)}-$${formatPrice(tailMax)}: ${count} seat${count !== 1 ? "s" : ""} (top 20%)`;
      } else {
        const lo = bucketStart + i * bucketSize;
        const hi = lo + bucketSize;
        label = `$${formatPrice(lo)}-$${formatPrice(hi)}: ${count} seat${count !== 1 ? "s" : ""}`;
      }

      if (count === 0) {
        return `<div class="hist-bar" title="${label}" style="height:1px;background:${color};opacity:0.08;"></div>`;
      }
      const height = Math.max(Math.round((count / maxBucket) * 100), 4);
      return `<div class="hist-bar" title="${label}" style="height:${height}%;background:${isTail ? "var(--text-muted)" : color};opacity:${isTail ? 0.5 : 0.8};"></div>`;
    })
    .join("");

  return `
    <div class="distribution">
      <div class="hist-chart">${bars}</div>
      <div class="hist-labels">
        <span>$${formatPrice(bucketStart)}</span>
        <span class="hist-total">${totalSeats} seats &middot; $${formatPrice(bucketSize)} bars</span>
        ${hasTail ? `<span>top 20%</span>` : `<span>$${formatPrice(mainPrices[mainPrices.length - 1])}</span>`}
      </div>
    </div>
  `;
}

// Seats are tracked by object identity, not by a composite key.
//
// This used to be seatKey(s) = seat + "_" + block + "_" + row, and every seat
// WITHOUT a number in the same block and row therefore shared one key. The
// `used` set below then treated the second and subsequent ones as already
// consumed and skipped them, so they never reached the dashboard at all.
//
// That is most of the inventory on several sources: Gametime returns "*" for
// seats it does not disclose, and TickPick, StubHub and Vivid Seats publish no
// seat numbers at all, storing "". A Gametime listing of four unnumbered seats
// in 318 row 8 displayed as one.
//
// Identity is what "have I already used this seat" actually means, and the
// clusters are built from the very objects being filtered, so it is exact.

function buildAllClusters(seats) {
  const sorted = seats.slice().sort((a, b) =>
    a.price - b.price
    || a.block.localeCompare(b.block, undefined, { numeric: true })
    || a.row.localeCompare(b.row, undefined, { numeric: true })
    || a.seat.localeCompare(b.seat, undefined, { numeric: true })
  );
  const clusters = [];
  const used = new Set();

  // Group seats by block+row+price for O(n) neighbor lookup
  const groupMap = new Map();
  for (const s of sorted) {
    const k = s.block + "_" + s.row + "_" + s.price;
    if (!groupMap.has(k)) groupMap.set(k, []);
    groupMap.get(k).push(s);
  }

  // A seat number we can actually reason about. Gametime returns "*" for seats
  // it does not disclose, and TickPick, StubHub and Vivid Seats publish none at
  // all — so for much of the inventory this is null, and adjacency is unknown.
  const numberOf = (s) => {
    const raw = (s.seat || "").trim();
    if (!raw || raw === "*") return null;
    const n = parseInt(raw, 10);
    return isFinite(n) ? n : null;
  };

  for (const seat of sorted) {
    if (used.has(seat)) continue;

    const k = seat.block + "_" + seat.row + "_" + seat.price;
    const neighbors = groupMap.get(k).filter((s) => !used.has(s));

    // Unnumbered seats in the same block, row and price are indistinguishable
    // from one another, so they belong on one line with a count rather than as
    // N identical rows — a Gametime event produced ten consecutive "Block 233 ·
    // Row 13 · Seat *" entries otherwise.
    //
    // `together` stays 1 regardless of how many there are. Nothing here says
    // these seats adjoin: they may come from different listings entirely, and
    // claiming "7 together" would send someone to a pair that does not exist.
    if (numberOf(seat) === null) {
      const unnumbered = neighbors.filter((s) => numberOf(s) === null);
      for (const s of unnumbered) used.add(s);
      clusters.push({
        block: seat.block,
        row: seat.row,
        seatDisplay: "Seat *",
        count: unnumbered.length,
        together: 1,
        adjacent: false,
        price: centsToUSD(seat.price),
        area: seat.area,
        seats: unnumbered,
      });
      continue;
    }

    neighbors.sort((a, b) =>
      a.seat.localeCompare(b.seat, undefined, { numeric: true })
    );

    // Find consecutive runs
    const consecutive = [neighbors[0]];
    for (let i = 1; i < neighbors.length; i++) {
      const prev = parseInt(neighbors[i - 1].seat);
      const curr = parseInt(neighbors[i].seat);
      if (curr === prev + 1) {
        consecutive.push(neighbors[i]);
      } else {
        break;
      }
    }

    for (const s of consecutive) {
      used.add(s);
    }

    // Most sources publish no seat numbers, so this is the common case rather
    // than the exception: render it as "*" instead of a trailing blank.
    // Gametime uses the same mark in its own listings.
    const seatNums = consecutive.map((s) => (s.seat && s.seat.trim()) || "*");
    const seatDisplay =
      seatNums.length === 1
        ? `Seat ${seatNums[0]}`
        : `Seats ${seatNums[0]}-${seatNums[seatNums.length - 1]}`;

    clusters.push({
      block: seat.block,
      row: seat.row,
      seatDisplay,
      count: consecutive.length,
      // A consecutive run of real seat numbers: these genuinely do adjoin.
      together: consecutive.length,
      adjacent: true,
      price: centsToUSD(seat.price),
      area: seat.area,
      seats: consecutive,
    });
  }

  return clusters;
}

const CLUSTERS_PER_PAGE = 10;

function renderClusterPage(clusters, page) {
  if (clusters.length === 0) return "<div class='no-deals'>No seats found</div>";

  const start = page * CLUSTERS_PER_PAGE;
  const pageItems = clusters.slice(start, start + CLUSTERS_PER_PAGE);
  const hasMore = start + CLUSTERS_PER_PAGE < clusters.length;
  const hasPrev = page > 0;
  const totalPages = Math.ceil(clusters.length / CLUSTERS_PER_PAGE);

  const rows = pageItems
    .map((c, i) => {
      const rank = start + i + 1;
      return `
      <div class="cluster-row">
        <div class="cluster-rank">${rank}</div>
        <div class="cluster-info">
          <div class="cluster-location">Block ${escapeHtml(c.block)} &middot; Row ${escapeHtml(c.row)} &middot; ${escapeHtml(c.seatDisplay)}</div>
          <div class="cluster-detail">${c.adjacent === false
            ? (c.count > 1 ? c.count + " available &middot; seats not numbered" : "single seat")
            : (c.count > 1 ? c.count + " together" : "single seat")}${c.area ? " &middot; " + escapeHtml(c.area.length > 30 ? c.area.substring(0, 28) + "\u2026" : c.area) : ""}</div>
        </div>
        <div class="cluster-price">$${formatPrice(c.price)}${c.count > 1 ? "<span class='each'>ea</span>" : ""}</div>
      </div>`;
    })
    .join("");

  const pagination =
    totalPages > 1
      ? `<div class="cluster-pagination">
          <button class="page-btn" data-page="${page - 1}" ${hasPrev ? "" : "disabled"}>&#8592; Prev</button>
          <span class="page-info">${page + 1} / ${totalPages}</span>
          <button class="page-btn" data-page="${page + 1}" ${hasMore ? "" : "disabled"}>Next &#8594;</button>
        </div>`
      : "";

  return `<div class="clusters">${rows}</div>${pagination}`;
}

function attachClusterPagination(allClusters) {
  const container = document.getElementById("clusterContainer");
  if (!container) return;

  container.addEventListener("click", (e) => {
    const btn = e.target.closest(".page-btn");
    if (!btn || btn.disabled) return;
    const page = parseInt(btn.dataset.page);
    container.innerHTML = renderClusterPage(allClusters, page);
    attachClusterPagination(allClusters);
  });
}

// --- Block Table ---

function renderBlockTable(seats) {
  const tbody = document.querySelector("#blockTable tbody");

  const groups = {};
  for (const s of seats) {
    const key = s.block;
    // A GA row stands for the whole section at once -- Ticketmaster publishes
    // it as one listing with one count and many offers at different prices --
    // so `price` is only the cheapest of them and priceMin/priceMax are the
    // ends it really sells between. Reading `price` alone reported that one
    // figure as both the cheapest AND the dearest in the section, which is how
    // a GA floor spanning $666 to $1,788 showed up as a single flat number.
    // Every other source stores one record per ticket and carries no range, so
    // both ends fall back to `price` and those blocks are unaffected.
    const lo = centsToUSD(s.priceMin != null ? s.priceMin : s.price);
    const hi = centsToUSD(s.priceMax != null ? s.priceMax : s.price);
    // Running scalars rather than an array of every price: one GA section can
    // expand to MAX_EXPAND (50,000) rows and `Math.min(...arr)` passes each as
    // its own argument, which is a stack the engine need not have.
    let g = groups[key];
    if (!g) g = groups[key] = { area: s.area, count: 0, min: Infinity, max: -Infinity };
    g.count++;
    if (lo < g.min) g.min = lo;
    if (hi > g.max) g.max = hi;
  }

  const sorted = Object.entries(groups).sort((a, b) =>
    a[0].localeCompare(b[0], undefined, { numeric: true })
  );

  tbody.innerHTML = sorted
    .map(([block, data]) => {
      const min = data.min;
      const max = data.max;
      const areaDisplay =
        data.area.length > 26 ? data.area.substring(0, 24) + "\u2026" : data.area;

      return `<tr>
        <td>${escapeHtml(block)}</td>
        <td title="${escapeHtml(data.area)}">${escapeHtml(areaDisplay)}</td>
        <td class="num">${data.count}</td>
        <td class="num price">$${formatPrice(min)}</td>
        <td class="num price">$${formatPrice(max)}</td>
      </tr>`;
    })
    .join("");
}


// --- Venue category import ---
//
// Imported rows are stored raw in chrome.storage.local and layered over the
// shipped venue-tiers.js at runtime by applyUserCategories(). The shipped file
// is never written to, so rebuilding it from the TicketPortal export cannot
// clobber an import, and clearing an import restores it exactly.

// Three layers, lowest first: what shipped in the build, the set published to
// the repo (fetched and cached by background.js), then this browser's own
// import. A local import wins for the venues it names; the shared set fills in
// the rest. SHIPPED_VENUE_TIER_DATA is captured once, before any overlay, so
// repeated imports layer over the original rather than over each other.
let sharedCategories = null;

function applyUserCategories(stored) {
  const rows = (stored && stored.rows) || [];
  const base = VenueImport.applyShared(SHIPPED_VENUE_TIER_DATA, sharedCategories);
  self.VENUE_TIER_DATA = VenueImport.applyOverlay(base, rows);
  return rows.length;
}

function renderImportStatus(stored) {
  const el = document.getElementById("importStatus");
  if (!el) return;
  const rows = (stored && stored.rows) || [];
  if (!rows.length) {
    el.innerHTML = "";
    return;
  }
  const s = VenueImport.summarize(rows);
  const when = stored.importedAt ? new Date(stored.importedAt).toLocaleDateString() : "";
  el.innerHTML = `
    <div class="import-status-row">
      <span class="import-status-text">
        <strong>${s.sections}</strong> section${s.sections === 1 ? "" : "s"} across
        <strong>${s.venues}</strong> venue${s.venues === 1 ? "" : "s"} imported${when ? " " + escapeHtml(when) : ""}
        ${s.bands ? `&middot; ${s.bands} row band${s.bands === 1 ? "" : "s"}` : ""}
      </span>
      <button id="importClearBtn" class="import-clear" title="Remove imported categories and go back to the built-in mapping">Remove</button>
    </div>
    <div class="import-status-venues" title="${escapeHtml(s.venueNames.join(", "))}">${escapeHtml(s.venueNames.slice(0, 3).join(", "))}${s.venueNames.length > 3 ? ` +${s.venueNames.length - 3} more` : ""}</div>`;

  const clear = document.getElementById("importClearBtn");
  if (clear) {
    clear.addEventListener("click", () => {
      chrome.storage.local.remove("userVenueCategories", () => {
        applyUserCategories(null);
        renderImportStatus(null);
        showImportMessage("Imported categories removed.", false);
        loadData();
      });
    });
  }
}

function showImportMessage(text, isError) {
  const el = document.getElementById("importStatus");
  if (!el) return;
  const box = document.createElement("div");
  box.className = "import-msg" + (isError ? " import-msg-error" : "");
  box.textContent = text;
  el.prepend(box);
  if (!isError) setTimeout(() => box.remove(), 6000);
}

function initCategoryImport() {
  const btn = document.getElementById("importBtn");
  const input = document.getElementById("importFile");
  if (!btn || !input) return;

  btn.addEventListener("click", () => input.click());

  input.addEventListener("change", () => {
    const file = input.files && input.files[0];
    // Reset immediately so re-picking the same file after an edit still fires.
    input.value = "";
    if (!file) return;

    const reader = new FileReader();
    reader.onerror = () => showImportMessage("Could not read that file.", true);
    reader.onload = () => {
      const result = VenueImport.parse(String(reader.result || ""));

      if (result.problems.length) {
        // Refused whole, never half-applied: a silently dropped row is worse
        // than a failed import.
        const shown = result.problems.slice(0, 6).join("\n");
        const more = result.problems.length > 6
          ? `\n…and ${result.problems.length - 6} more` : "";
        showImportMessage(`Not imported — ${result.problems.length} problem` +
          `${result.problems.length === 1 ? "" : "s"}:\n${shown}${more}`, true);
        return;
      }
      if (!result.rows.length) {
        showImportMessage("That file has no category rows.", true);
        return;
      }

      const stored = {
        rows: result.rows,
        importedAt: Date.now(),
        sourceName: file.name,
      };
      chrome.storage.local.set({ userVenueCategories: stored }, () => {
        applyUserCategories(stored);
        renderImportStatus(stored);
        const s = VenueImport.summarize(result.rows);
        showImportMessage(`Imported ${s.sections} section` +
          `${s.sections === 1 ? "" : "s"} across ${s.venues} venue` +
          `${s.venues === 1 ? "" : "s"} from ${file.name}.`, false);
        loadData();
      });
    };
    reader.readAsText(file);
  });

  chrome.storage.local.get(["userVenueCategories", "sharedVenueCategories"], (data) => {
    const cached = data && data.sharedVenueCategories;
    sharedCategories = (cached && cached.data) || null;
    const stored = data && data.userVenueCategories;
    applyUserCategories(stored);
    renderImportStatus(stored);
    if (sharedCategories || (stored && stored.rows && stored.rows.length)) loadData();
  });
}

// --- Export CSV ---

function exportCSV() {
  chrome.storage.local.get(null, (data) => {
    if (!data?.games) return;

    const activeId = currentPerfId || Object.keys(data.games)[0];
    const game = data.games[activeId];
    // The file itself is built in csv-export.js, which the background's
    // auto-pull shares, so both always write the same format.
    const out = buildScoutCsv(game, {
      gameKey: activeId,
      now: new Date(),
      priceUSD: centsToUSD,
      tierFor: VenueTiers.tierFor,
      fileTag: siteFileTag,
      expand: expandSeatCounts,
    });
    if (!out) return;

    const blob = new Blob([out.csv], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = out.filename;
    a.click();
    URL.revokeObjectURL(url);
  });
}

// --- Version Check ---

function checkForUpdate() {
  const current = chrome.runtime.getManifest().version;
  fetch(`${CONFIG_REPO}/version.json`)
    .then(r => r.json())
    .then(data => {
      if (data.latest && compareVersions(data.latest, current) > 0) {
        const banner = document.getElementById("updateBanner");
        if (banner) banner.style.display = "flex";
      }
    })
    .catch(() => {}); // silently fail
}

function compareVersions(a, b) {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const na = pa[i] || 0;
    const nb = pb[i] || 0;
    if (na > nb) return 1;
    if (na < nb) return -1;
  }
  return 0;
}

// --- Utilities ---

// Ticketmaster prices are taken from the offer as-is (all-in where the API
// gives it), so no fee is layered on top the way FIFA resale needs.
//
// seatgeek stores `pf`, the listing's all-in price (base + fees, confirmed
// against a live capture), so it needs no markup either.
//
// stubhub stores `rawPrice`, which is likewise fee-inclusive (confirmed
// against the site), so it needs no markup either.
//
// evenue stores SLP_PRICE, the per-seat price the site quotes (confirmed
// against the site), so no markup.
//
// tickpick stores `p`, the per-ticket price the listing quotes. TickPick
// advertises all-in pricing so 1.0 is expected to be right, but that has not
// been checked against a checkout page.
const FEE_MULTIPLIER_BY_SITE = { resale: 1.15, lms: 1.0, ticketmaster: 1.0, seatgeek: 1.0, stubhub: 1.0, evenue: 1.0, tickpick: 1.0, axs: 1.0, vividseats: 1.0, gametime: 1.0, gotickets: 1.0, ticketsforless: 1.0, rutheckerd: 1.0, onlocation: 1.0, starlight: 1.0 };

// Flat per-ticket fee, added after the multiplier. Percentage fees alone could
// not describe Evenue: its price-level table quotes a base price and the site
// adds a fixed per-ticket amount on top, so the whole board read low by the
// same dollar figure at every price point.
//
// PROVISIONAL for evenue. 5.00 was measured against one Virginia Tech event,
// not read from the source.
//
// The obvious source turned out to be a dead end: the GraphQL payload does
// carry a "TIERED FEES" field, but on this event it came back as an empty
// object, so the fee is not published anywhere the passive capture can see. It
// is most likely a per-ticket service fee added at checkout.
//
// So this stays a constant until a second school proves it wrong, and it is a
// per-SITE value being used for what is really a per-VENUE one. If it needs to
// vary, scan_config (already fetched from Supabase) can carry it without a
// release.
const FEE_FLAT_BY_SITE = { resale: 0, lms: 0, ticketmaster: 0, seatgeek: 0, stubhub: 0, evenue: 5.00, tickpick: 0, axs: 0 };

// The fee this event publishes, when it publishes one. Evenue's TIERED_FEES
// differs per school and per event — Colorado F26:F02 charges nothing while
// Nebraska F26:06 charges 7% — so the event's own table beats the constant
// above, which stays as the fallback for events that publish none.
let currentFees = null;

function centsToUSD(cents) {
  const multiplier = FEE_MULTIPLIER_BY_SITE[currentSite] ?? 1.15;
  const base = cents / 1000;
  if (currentFees) return base * (1 + (currentFees.pct || 0) / 100) + (currentFees.flat || 0);
  const flat = FEE_FLAT_BY_SITE[currentSite] ?? 0;
  return base * multiplier + flat;
}

function formatPrice(n) {
  if (n >= 1000) {
    return n.toLocaleString("en-US", { maximumFractionDigits: 0 });
  }
  return n.toFixed(2);
}

function formatDate(dateStr) {
  // Input format: "15-06-2026 - 12:00"
  const m = dateStr.match(/(\d{2})-(\d{2})-(\d{4})\s*-\s*(\d{2}:\d{2})/);
  if (!m) return dateStr;
  const [, day, month, year, time] = m;
  const months = [
    "Jan", "Feb", "Mar", "Apr", "May", "Jun",
    "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
  ];
  return `${months[parseInt(month) - 1]} ${parseInt(day)}, ${year} \u00B7 ${time}`;
}

function escapeHtml(str) {
  const div = document.createElement("div");
  div.textContent = str;
  return div.innerHTML;
}

// --- License UI ---

function renderLicenseSection(license) {
  const body = document.getElementById("licenseBody");
  const badge = document.getElementById("tierBadge");

  if (license && license.level > 0) {
    const tierName = license.level >= 30 ? "Pro + Alerts"
                   : license.level >= 20 ? "Pro + Web"
                   : "Scout Pro";
    badge.textContent = tierName;
    badge.className = "tier-badge tier-pro";

    body.innerHTML = `
      <div class="license-active">
        <div class="license-status">
          <span class="license-check">&#10003;</span>
          <span>${tierName} active</span>
        </div>
        <div class="license-key-display">${maskKey(license.key)}</div>
        <button class="btn-deactivate" id="deactivateBtn">Deactivate</button>
      </div>
    `;

    document.getElementById("deactivateBtn").addEventListener("click", () => {
      if (confirm("Deactivate your license? You can re-activate anytime.")) {
        chrome.runtime.sendMessage({ type: "DEACTIVATE_LICENSE" }, () => {
          userLevel = 0;
          renderLicenseSection(null);
          lastMatchName = null;
          loadData();
        });
      }
    });
  } else {
    badge.textContent = "Free";
    badge.className = "tier-badge tier-free";

    body.innerHTML = `
      <div class="license-form">
        <p class="license-hint">Have a license key? Enter it below to unlock Pro features.</p>
        <div class="license-input-row">
          <input type="text" id="licenseInput" class="license-input"
                 placeholder="XXXXXXXX-XXXXXXXX-XXXXXXXX-XXXXXXXX"
                 spellcheck="false" autocomplete="off">
          <button class="btn-activate" id="activateBtn">Activate</button>
        </div>
        <div class="license-error" id="licenseError" style="display:none;"></div>
        <a href="https://fifaticketscout.com/#pricing" target="_blank" class="upgrade-link">
          Get a license &rarr;
        </a>
      </div>
    `;

    document.getElementById("activateBtn").addEventListener("click", handleActivate);
    document.getElementById("licenseInput").addEventListener("keydown", (e) => {
      if (e.key === "Enter") handleActivate();
    });
  }
}

function maskKey(key) {
  if (key.length <= 8) return key;
  return key.substring(0, 8) + key.substring(8).replace(/[A-Z0-9]/gi, "*");
}

function handleActivate() {
  const input = document.getElementById("licenseInput");
  const errorEl = document.getElementById("licenseError");
  const btn = document.getElementById("activateBtn");
  const key = input.value.trim();

  if (!key) {
    errorEl.textContent = "Please enter a license key.";
    errorEl.style.display = "block";
    return;
  }

  btn.disabled = true;
  btn.textContent = "Verifying\u2026";
  errorEl.style.display = "none";

  chrome.runtime.sendMessage({ type: "ACTIVATE_LICENSE", licenseKey: key }, (resp) => {
    if (resp?.ok) {
      userLevel = resp.level;
      chrome.storage.local.get("license", (data) => {
        renderLicenseSection(data.license);
        lastMatchName = null;
        loadData();
      });
    } else {
      errorEl.textContent = resp?.error || "Verification failed.";
      errorEl.style.display = "block";
      btn.disabled = false;
      btn.textContent = "Activate";
    }
  });
}

// --- Alerts Tab ---

const SUPABASE_URL = "https://yaydpahqlqwesqdddgfi.supabase.co";
const SUPABASE_ANON_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InlheWRwYWhxbHF3ZXNxZGRkZ2ZpIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzU5MDg1NDEsImV4cCI6MjA5MTQ4NDU0MX0.QQJuKz9Fnb_schlS6FEioMtyRvrJVBwAL71dzitZU-g";

let alertsTabLoaded = false;
let matchList = [];
let faceValueMap = {}; // match_number -> { cat1, cat2, cat3 }
let selectedAlertGames = new Map(); // match_number -> prefs
let alertFilters = { search: "", stages: new Set(["All"]), countries: new Set() };
let expandedDrawer = null; // match_number of currently open drawer
// Pick limit. maxPicks is read from scan_config.json
// (fetched from GitHub on startup) with a fallback default of 6.
let maxPicks = 6;

// City → host country
const CITY_COUNTRY = {
  "Los Angeles": "USA", "NY / NJ": "USA", "Dallas": "USA", "Miami": "USA",
  "Atlanta": "USA", "Boston": "USA", "Houston": "USA", "Kansas City": "USA",
  "Philadelphia": "USA", "San Francisco": "USA", "Seattle": "USA",
  "Toronto": "CAN", "Vancouver": "CAN",
  "Mexico City": "MEX", "Guadalajara": "MEX", "Monterrey": "MEX",
};

function renderAlertsTab() {
  const container = document.getElementById("alertsContent");

  // Check tier
  if (userLevel < TIERS.PRO_WEB_ALERTS) {
    container.innerHTML = renderAlertsLocked();
    bindLockedLicenseForm(() => renderAlertsTab());
    return;
  }

  // Already loaded? Just re-render with current state
  if (alertsTabLoaded) {
    loadSavedAlertConfig().then((config) => renderAlertsForm(container, config));
    return;
  }

  // Loading state
  container.innerHTML = `
    <div class="alerts-header">
      <h2>Alerts</h2>
      <p class="alerts-subtitle">Pick ${maxPicks} matches. We'll ping you when prices drop.</p>
    </div>
    <div class="alerts-msg">Loading matches&hellip;</div>
  `;

  // Load match list + face values + cloud config in parallel.
  // Cloud is the source of truth; local cache is a fallback when offline.
  Promise.all([fetchMatchList(), fetchFaceValues(), fetchAlertsFromCloud()]).then(([matches, faceValues, cloudConfig]) => {
    matchList = matches || [];
    faceValueMap = buildFaceValueMap(faceValues || []);

    if (cloudConfig?.ok) {
      // Server may return a per-license pick limit higher than scan_config default.
      if (typeof cloudConfig.maxPicks === "number") {
        maxPicks = cloudConfig.maxPicks;
      }
      // Canonical: overwrite local cache with the server copy
      chrome.storage.local.set({ alertConfigs: cloudConfig });
      if (cloudConfig.games?.length) {
        selectedAlertGames = new Map(
          cloudConfig.games.map((g) => [g.match_number, migratePickToNewShape(g)])
        );
      }
      alertsTabLoaded = true;
      renderAlertsForm(container, cloudConfig);
      return;
    }

    // Cloud fetch failed — fall back to whatever's in local cache and
    // surface an "offline" hint so the user knows they may be looking at
    // stale data.
    loadSavedAlertConfig().then((localConfig) => {
      if (localConfig?.games) {
        selectedAlertGames = new Map(
          localConfig.games.map((g) => [g.match_number, migratePickToNewShape(g)])
        );
      }
      alertsTabLoaded = true;
      renderAlertsForm(container, localConfig, { offline: true });
    });
  }).catch((err) => {
    container.innerHTML = `
      <div class="alerts-header"><h2>Alerts</h2></div>
      <div class="alerts-msg error">Could not load matches. Try again later.</div>
    `;
    console.log("[FIFA Ticket Scout] Alerts load error:", err);
  });
}

function fetchFaceValues() {
  return fetch(`${SUPABASE_URL}/rest/v1/face_values?select=match_number,category,face_value&order=match_number.asc`, {
    headers: {
      "apikey": SUPABASE_ANON_KEY,
      "Authorization": `Bearer ${SUPABASE_ANON_KEY}`,
    },
  }).then((r) => r.json());
}

function buildFaceValueMap(rows) {
  const map = {};
  for (const r of rows) {
    if (!map[r.match_number]) map[r.match_number] = {};
    map[r.match_number][`cat${r.category}`] = r.face_value;
  }
  return map;
}

function getFaceValueForCategory(matchNumber, category) {
  const fv = faceValueMap[matchNumber];
  if (!fv) return null;
  if (category === "any" || !category) {
    // cheapest cat
    const vals = [fv.cat1, fv.cat2, fv.cat3].filter((v) => v != null);
    return vals.length > 0 ? Math.min(...vals) : null;
  }
  if (category === "CAT 1") return fv.cat1;
  if (category === "CAT 2") return fv.cat2;
  if (category === "CAT 3") return fv.cat3;
  return null;
}

function renderAlertsLocked() {
  return `
    <div class="locked-preview-wrap">
      <img src="images/alerts-preview.png" class="locked-preview-bg" alt="">
      <div class="locked-overlay">
        <div class="alerts-locked-icon">&#x1F512;</div>
        <div class="alerts-locked-title">Alerts is a Pro + Web + Alerts feature</div>
        <p class="alerts-locked-msg">
          Pick up to 3 games and we'll email you when prices drop below your target.
          Built for fans trying to get into the stadium with their family, not for flippers.
        </p>
        <a href="https://fifaticketscout.com/#pricing" target="_blank" class="btn-upgrade">
          Upgrade &mdash; choose PRO + WEB + ALERTS &rarr;
        </a>
        ${lockedLicenseFormHtml()}
      </div>
    </div>
  `;
}

function fetchMatchList() {
  return fetch(`${SUPABASE_URL}/rest/v1/match_schedule?select=match_number,match_date,stage,city,home_team,away_team,matchup,performance_id&order=match_number.asc`, {
    headers: {
      "apikey": SUPABASE_ANON_KEY,
      "Authorization": `Bearer ${SUPABASE_ANON_KEY}`,
    },
  }).then((r) => r.json());
}

function loadSavedAlertConfig() {
  return new Promise((resolve) => {
    chrome.storage.local.get("alertConfigs", (data) => {
      resolve(data.alertConfigs || null);
    });
  });
}

// Pull the canonical alert config from Supabase via the get-alerts Edge
// Function. Returns the config on success, or null on any failure (network,
// auth, server). The caller is responsible for falling back to the local
// cache and rendering an offline state.
function fetchAlertsFromCloud() {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage({ type: "FETCH_ALERTS" }, (resp) => {
      if (chrome.runtime.lastError || !resp?.ok) {
        resolve(null);
        return;
      }
      resolve(resp);
    });
  });
}

function renderAlertsForm(container, savedConfig, opts) {
  const savedEmail = savedConfig?.email || "";
  const count = selectedAlertGames.size;
  const slotsAvailable = count < maxPicks;
  const offline = opts?.offline === true;

  container.innerHTML = `
    <div class="alerts-header">
      <h2>Alerts</h2>
      <p class="alerts-subtitle">Pick ${maxPicks} matches. We'll ping you when prices drop.</p>
      ${offline ? '<span class="offline-chip" title="Could not reach the server — showing the picks from your last successful save">&#9888; Offline &mdash; cached picks</span>' : ''}
    </div>
    ${slotsAvailable ? `
    <div class="alerts-warning">
      You can swap your picks anytime &mdash; just remove a match and add a new one.
    </div>
    ` : ''}

    ${!savedEmail ? `
    <div class="alerts-section">
      <div class="alerts-section-title">Email</div>
      <input type="email" id="alertsEmail" class="alerts-email-input" placeholder="you@example.com">
      <div class="alerts-helper">Where should we send your price drop alerts?</div>
    </div>
    ` : `
    <div class="alerts-section alerts-email-locked">
      <div class="alerts-section-title">Email</div>
      <div class="email-display">${escapeHtml(maskEmail(savedEmail))}
        <span class="lock-inline">&#x1F512;</span>
      </div>
      <div class="alerts-helper">Locked to your license.</div>
    </div>
    `}

    <!-- Your Picks -->
    <div class="picks-section">
      <div class="picks-header">
        <span class="picks-title">Your Picks</span>
        <span class="picks-counter">${count} of ${maxPicks}</span>
      </div>
      <div id="pickSlots"></div>
    </div>

    ${slotsAvailable ? `
    <!-- Browse -->
    <div class="alerts-browse">
      <input type="text" id="alertsSearch" class="alerts-search" placeholder="Search team, city, or stage..." value="${escapeHtml(alertFilters.search)}">
      <div class="filter-pills" id="stagePills"></div>
      <div class="filter-pills" id="countryPills"></div>
    </div>
    <div class="match-list-header" id="matchListHeader"></div>
    <div class="match-list" id="matchList"></div>
    ` : ""}

    <div id="alertsMsg"></div>

    <button class="btn-save-alerts" id="saveAlertsBtn" ${count === 0 ? "disabled" : ""}>
      Save my ${count} pick${count !== 1 ? "s" : ""}
    </button>
  `;

  renderPickSlots();
  if (slotsAvailable) {
    renderFilterPills();
    renderMatchList();
    document.getElementById("alertsSearch").addEventListener("input", (e) => {
      alertFilters.search = e.target.value;
      renderMatchList();
    });
  }
  document.getElementById("saveAlertsBtn").addEventListener("click", handleSaveAlerts);
}

function renderPickSlots() {
  const slotsEl = document.getElementById("pickSlots");
  const slots = Array.from({ length: maxPicks }, (_, i) => i + 1);
  const picks = Array.from(selectedAlertGames.values());

  slotsEl.innerHTML = slots.map((n) => {
    const pick = picks[n - 1];
    if (!pick) {
      return `<div class="pick-slot pick-slot-empty">+ Add pick ${n}</div>`;
    }
    const match = matchList.find((m) => m.match_number === pick.match_number);
    if (!match) return "";
    const teams = (match.home_team && match.away_team)
      ? `${match.home_team} vs ${match.away_team}`
      : (match.matchup || "TBD");
    const dateStr = match.match_date ? new Date(match.match_date + "T12:00:00").toLocaleDateString("en-US", { month: "short", day: "numeric" }) : "";
    const summary = summarizeThreshold(pick);
    const isExpanded = expandedDrawer === pick.match_number;

    return `
      <div class="pick-slot ${isExpanded ? 'expanded' : ''}" data-match="${pick.match_number}">
        <div class="pick-slot-header">
          <div class="pick-slot-info">
            <div class="pick-slot-teams">#${pick.match_number} &middot; ${escapeHtml(teams)}</div>
            <div class="pick-slot-meta">${escapeHtml(match.city || "")} &middot; ${escapeHtml(match.stage || "")} &middot; ${dateStr}</div>
            <div class="pick-summary">${summary}</div>
          </div>
          <button class="pick-edit-btn" data-edit="${pick.match_number}">${isExpanded ? 'Close' : 'Edit'}</button>
        </div>
        ${isExpanded ? renderThresholdDrawer(pick) : ""}
      </div>
    `;
  }).join("");

  // Wire up edit buttons
  slotsEl.querySelectorAll(".pick-edit-btn").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const matchNum = parseInt(btn.dataset.edit);
      expandedDrawer = expandedDrawer === matchNum ? null : matchNum;
      renderPickSlots();
    });
  });

  // Wire up drawer inputs
  wireThresholdDrawer();
}

// Normalize a saved game config into the current pref shape.
// Handles legacy { mode: "face" | "custom", threshold } entries.
function migratePickToNewShape(g) {
  if (g.thresholdMode) {
    return {
      ...g,
      percentOfFace: g.percentOfFace || 0,
      dollarOffset: g.dollarOffset || 0,
      absolute: g.absolute || 0,
    };
  }
  const base = {
    match_number: g.match_number,
    performance_id: g.performance_id || null,
    category: g.category || "any",
    seats: g.seats || 2,
    thresholdMode: "percent",
    percentOfFace: 0,
    dollarOffset: 0,
    absolute: 0,
  };
  if (g.mode === "face") return base;
  // Legacy "custom" with a fixed dollar threshold → absolute mode
  if (g.threshold && g.threshold > 0) {
    return { ...base, thresholdMode: "absolute", absolute: g.threshold };
  }
  return base;
}

// Compute effective dollar threshold from a pick's threshold settings.
// Returns null if face value required but not available.
function computeThresholdForPick(pick) {
  const mode = pick.thresholdMode || "percent";
  if (mode === "absolute") {
    return pick.absolute != null ? pick.absolute : null;
  }
  const fv = getFaceValueForCategory(pick.match_number, pick.category);
  if (fv == null) return null;
  if (mode === "dollarOffset") {
    const offset = pick.dollarOffset != null ? pick.dollarOffset : 0;
    return Math.max(0, Math.round(fv + offset));
  }
  // percent
  const pct = pick.percentOfFace != null ? pick.percentOfFace : 0;
  return Math.max(0, Math.round(fv * (1 + pct / 100)));
}

function summarizeThreshold(pick) {
  const seats = pick.seats || 2;
  const cat = pick.category === "any" ? "Any" : (pick.category || "Any");
  const mode = pick.thresholdMode || "percent";

  let head;
  if (mode === "absolute") {
    const abs = pick.absolute != null ? pick.absolute : 0;
    head = `&le;$${abs}`;
  } else if (mode === "dollarOffset") {
    const off = pick.dollarOffset || 0;
    if (off === 0) head = `&le;Face`;
    else if (off > 0) head = `&le;+$${off} vFace`;
    else head = `&le;-$${Math.abs(off)} vFace`;
  } else {
    const pct = pick.percentOfFace != null ? pick.percentOfFace : 0;
    if (pct === 0) head = `&le;Face`;
    else if (pct > 0) head = `&le;+${pct}% vFace`;
    else head = `&le;${pct}% vFace`;
  }
  return `${head} &middot; ${cat} &middot; ${seats}tix`;
}

function formatPercentLabel(pct) {
  if (pct === 0) return "Face";
  if (pct > 0) return `+${pct}%`;
  return `${pct}%`;
}

function formatDollarOffsetLabel(d) {
  if (d === 0) return "Face";
  if (d > 0) return `+$${d}`;
  return `-$${Math.abs(d)}`;
}

function formatAbsoluteLabel(d) {
  return `$${d}`;
}

function buildSliderExample(pick, _fv) {
  // Examples use a fixed $500 face value for easy mental math,
  // regardless of the actual match face value.
  const mode = pick.thresholdMode || "percent";
  const EXAMPLE_FV = 500;

  if (mode === "absolute") {
    const abs = pick.absolute != null ? pick.absolute : 0;
    return `Ignore face value, you'll be alerted when the price drops at or below $${abs}.`;
  }

  if (mode === "dollarOffset") {
    const off = pick.dollarOffset != null ? pick.dollarOffset : 0;
    const threshold = Math.max(0, EXAMPLE_FV + off);
    const offStr = off === 0 ? "$0" : off > 0 ? `+$${off}` : `-$${Math.abs(off)}`;
    return `If face value is $${EXAMPLE_FV}, at ${offStr}, you'll be alerted when the price drops at or below $${threshold}.`;
  }

  // percent
  const pct = pick.percentOfFace != null ? pick.percentOfFace : 0;
  const threshold = Math.max(0, Math.round(EXAMPLE_FV * (1 + pct / 100)));
  const pctStr = pct === 0 ? "0%" : pct > 0 ? `+${pct}%` : `${pct}%`;
  return `If face value is $${EXAMPLE_FV}, at ${pctStr}, you'll be alerted when the price drops at or below $${threshold}.`;
}

function isPickDeal(pick, fv) {
  const mode = pick.thresholdMode || "percent";
  if (mode === "percent") return (pick.percentOfFace || 0) <= 0;
  if (mode === "dollarOffset") return (pick.dollarOffset || 0) <= 0;
  if (mode === "absolute") return fv != null && (pick.absolute || 0) <= fv;
  return false;
}

function sliderConfigForMode(mode, currentValue) {
  if (mode === "dollarOffset") {
    let max = 3000;
    if (currentValue != null && currentValue > max) max = Math.ceil(currentValue / 500) * 500;
    return { min: -500, max, step: 100, leftLabel: "-$500", midLabel: "Face", rightLabel: `+$${max}` };
  }
  if (mode === "absolute") {
    let max = 10000;
    if (currentValue != null && currentValue > max) max = Math.ceil(currentValue / 1000) * 1000;
    return { min: 0, max, step: 50, leftLabel: "$0", midLabel: "", rightLabel: `$${max}` };
  }
  let max = 300;
  if (currentValue != null && currentValue > max) max = Math.ceil(currentValue / 50) * 50;
  return { min: -50, max, step: 5, leftLabel: "-50%", midLabel: "Face", rightLabel: `+${max}%` };
}

function sliderValueForMode(pick) {
  const mode = pick.thresholdMode || "percent";
  if (mode === "dollarOffset") return pick.dollarOffset != null ? pick.dollarOffset : 0;
  if (mode === "absolute") return pick.absolute != null ? pick.absolute : 0;
  return pick.percentOfFace != null ? pick.percentOfFace : 0;
}

function sliderFillPct(value, min, max) {
  if (max === min) return 0;
  const p = ((value - min) / (max - min)) * 100;
  return Math.max(0, Math.min(100, p));
}

function sliderLabelForMode(pick) {
  const mode = pick.thresholdMode || "percent";
  if (mode === "dollarOffset") return formatDollarOffsetLabel(pick.dollarOffset || 0);
  if (mode === "absolute") return formatAbsoluteLabel(pick.absolute || 0);
  return formatPercentLabel(pick.percentOfFace || 0);
}

function renderThresholdDrawer(pick) {
  const category = pick.category || "any";
  const seats = pick.seats || 2;
  const mode = pick.thresholdMode || "percent";
  const catFv = getFaceValueForCategory(pick.match_number, category);
  const example = buildSliderExample(pick, catFv);
  const isDeal = isPickDeal(pick, catFv);
  const val = sliderValueForMode(pick);
  const cfg = sliderConfigForMode(mode, val);
  const valLabel = sliderLabelForMode(pick);
  const fillPct = sliderFillPct(val, cfg.min, cfg.max);

  return `
    <div class="threshold-drawer" data-match="${pick.match_number}">
      <div class="drawer-label">Alert me when price is at or below</div>
      <div class="threshold-mode-pills">
        <button class="mode-pill ${mode === "percent" ? "active" : ""}" data-mode="percent">% vs Face</button>
        <button class="mode-pill ${mode === "dollarOffset" ? "active" : ""}" data-mode="dollarOffset">$ vs Face</button>
        <button class="mode-pill ${mode === "absolute" ? "active" : ""}" data-mode="absolute">Absolute $</button>
      </div>
      <div class="threshold-slider-wrap ${isDeal ? 'is-deal' : ''}">
        <div class="slider-value-display" id="sliderVal-${pick.match_number}" title="Click to type exact value">${valLabel}</div>
        <input type="range" class="threshold-slider" data-field="${mode}"
          min="${cfg.min}" max="${cfg.max}" step="${cfg.step}" value="${val}"
          style="--fill: ${fillPct}%">
        <div class="slider-labels">
          <span>${cfg.leftLabel}</span>
          <span class="slider-mid-label">${cfg.midLabel}</span>
          <span>${cfg.rightLabel}</span>
        </div>
        <div class="slider-example" id="sliderExample-${pick.match_number}">${escapeHtml(example)}</div>
      </div>

      <div class="drawer-label">Category</div>
      <div class="filter-pills drawer-cat-pills">
        <button class="filter-pill ${category === "any" ? "active" : ""}" data-cat="any">Any</button>
        <button class="filter-pill ${category === "CAT 1" ? "active" : ""}" data-cat="CAT 1">CAT 1</button>
        <button class="filter-pill ${category === "CAT 2" ? "active" : ""}" data-cat="CAT 2">CAT 2</button>
        <button class="filter-pill ${category === "CAT 3" ? "active" : ""}" data-cat="CAT 3">CAT 3</button>
      </div>

      <div class="drawer-label">Seats needed</div>
      <div class="stepper">
        <button class="step-btn" data-step="-1">&minus;</button>
        <span class="step-value">${seats}</span>
        <button class="step-btn" data-step="+1">+</button>
      </div>

      <div class="drawer-actions">
        <button class="drawer-remove" data-remove="${pick.match_number}">Remove pick</button>
      </div>
    </div>
  `;
}

function wireThresholdDrawer() {
  document.querySelectorAll(".threshold-drawer").forEach((drawer) => {
    const matchNum = parseInt(drawer.dataset.match);
    const prefs = selectedAlertGames.get(matchNum);
    if (!prefs) return;

    // Mode toggle pills
    drawer.querySelectorAll("[data-mode]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const nextMode = btn.dataset.mode;
        if (prefs.thresholdMode === nextMode) return;
        prefs.thresholdMode = nextMode;
        // Seed absolute with face value on first switch if unset
        if (nextMode === "absolute" && (prefs.absolute == null || prefs.absolute === 0)) {
          const fv = getFaceValueForCategory(matchNum, prefs.category);
          if (fv != null) prefs.absolute = fv;
        }
        selectedAlertGames.set(matchNum, prefs);
        renderPickSlots();
      });
    });

    // Slider (routes value to correct pref field based on mode)
    const slider = drawer.querySelector(".threshold-slider");
    const valEl = drawer.querySelector(`#sliderVal-${matchNum}`);
    const exampleEl = drawer.querySelector(`#sliderExample-${matchNum}`);
    const wrap = drawer.querySelector(".threshold-slider-wrap");
    if (slider) {
      slider.addEventListener("input", (e) => {
        e.stopPropagation();
        const v = parseInt(e.target.value);
        const mode = prefs.thresholdMode || "percent";
        if (mode === "dollarOffset") prefs.dollarOffset = v;
        else if (mode === "absolute") prefs.absolute = v;
        else prefs.percentOfFace = v;
        selectedAlertGames.set(matchNum, prefs);
        if (valEl) valEl.textContent = sliderLabelForMode(prefs);
        const fv = getFaceValueForCategory(matchNum, prefs.category);
        if (exampleEl) exampleEl.textContent = buildSliderExample(prefs, fv);
        if (wrap) wrap.classList.toggle("is-deal", isPickDeal(prefs, fv));
        const cfg = sliderConfigForMode(mode, v);
        slider.style.setProperty("--fill", sliderFillPct(v, cfg.min, cfg.max) + "%");
      });
      slider.addEventListener("change", () => renderPickSlots());
    }

    // Click-to-edit on value display
    if (valEl) {
      valEl.addEventListener("click", (e) => {
        e.stopPropagation();
        if (valEl.querySelector("input")) return; // already editing
        const mode = prefs.thresholdMode || "percent";
        const raw = sliderValueForMode(prefs);
        const input = document.createElement("input");
        input.type = "number";
        input.className = "slider-value-input";
        input.value = raw;
        if (mode === "percent") { input.min = -100; input.step = 1; }
        else if (mode === "dollarOffset") { input.step = 1; }
        else { input.min = 0; input.step = 1; }
        valEl.textContent = "";
        valEl.appendChild(input);
        input.focus();
        input.select();

        function commit() {
          const v = parseInt(input.value);
          if (isNaN(v)) { renderPickSlots(); return; }
          if (mode === "dollarOffset") prefs.dollarOffset = v;
          else if (mode === "absolute") prefs.absolute = Math.max(0, v);
          else prefs.percentOfFace = v;
          selectedAlertGames.set(matchNum, prefs);
          renderPickSlots();
        }
        input.addEventListener("blur", commit);
        input.addEventListener("keydown", (ke) => {
          if (ke.key === "Enter") { ke.preventDefault(); input.blur(); }
          if (ke.key === "Escape") { renderPickSlots(); }
        });
      });
    }

    // Category pills
    drawer.querySelectorAll("[data-cat]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        prefs.category = btn.dataset.cat;
        selectedAlertGames.set(matchNum, prefs);
        renderPickSlots();
      });
    });

    // Stepper
    drawer.querySelectorAll(".step-btn").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const delta = parseInt(btn.dataset.step);
        const next = Math.max(1, Math.min(6, (prefs.seats || 2) + delta));
        prefs.seats = next;
        selectedAlertGames.set(matchNum, prefs);
        renderPickSlots();
      });
    });

    // Remove
    drawer.querySelectorAll("[data-remove]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const mn = parseInt(btn.dataset.remove);
        selectedAlertGames.delete(mn);
        expandedDrawer = null;
        loadSavedAlertConfig().then((config) => {
          renderAlertsForm(document.getElementById("alertsContent"), config);
        });
      });
    });
  });
}

function renderFilterPills() {
  const stageEl = document.getElementById("stagePills");
  const countryEl = document.getElementById("countryPills");

  const stages = ["All", "Group", "R32", "R16", "QF", "SF", "Bronze", "Final"];
  stageEl.innerHTML = stages.map((s) => {
    const active = alertFilters.stages.has(s) ? "active" : "";
    return `<button class="filter-pill ${active}" data-stage="${s}">${s}</button>`;
  }).join("");

  const countries = ["USA", "CAN", "MEX"];
  countryEl.innerHTML = countries.map((c) => {
    const active = alertFilters.countries.has(c) ? "active" : "";
    return `<button class="filter-pill ${active}" data-country="${c}">${c}</button>`;
  }).join("");

  stageEl.querySelectorAll("[data-stage]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const stage = btn.dataset.stage;
      if (stage === "All") {
        alertFilters.stages = new Set(["All"]);
      } else {
        alertFilters.stages.delete("All");
        if (alertFilters.stages.has(stage)) alertFilters.stages.delete(stage);
        else alertFilters.stages.add(stage);
        if (alertFilters.stages.size === 0) alertFilters.stages = new Set(["All"]);
      }
      renderFilterPills();
      renderMatchList();
    });
  });

  countryEl.querySelectorAll("[data-country]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const country = btn.dataset.country;
      if (alertFilters.countries.has(country)) alertFilters.countries.delete(country);
      else alertFilters.countries.add(country);
      renderFilterPills();
      renderMatchList();
    });
  });
}

function filterMatches() {
  const q = alertFilters.search.toLowerCase().trim();
  return matchList.filter((m) => {
    // Stage filter
    if (!alertFilters.stages.has("All")) {
      const matchesStage = Array.from(alertFilters.stages).some((s) => {
        if (s === "Group") return (m.stage || "").startsWith("Group ");
        return m.stage === s;
      });
      if (!matchesStage) return false;
    }
    // Country filter
    if (alertFilters.countries.size > 0) {
      const country = CITY_COUNTRY[m.city];
      if (!country || !alertFilters.countries.has(country)) return false;
    }
    // Search filter
    if (q) {
      const hay = [
        m.home_team, m.away_team, m.matchup, m.city, m.stage,
      ].filter(Boolean).join(" ").toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

function renderMatchList() {
  const listEl = document.getElementById("matchList");
  const headerEl = document.getElementById("matchListHeader");
  if (!listEl || !headerEl) return;

  const filtered = filterMatches();
  const count = selectedAlertGames.size;
  const canAdd = count < maxPicks;

  headerEl.innerHTML = `Showing ${filtered.length} of ${matchList.length}`;

  listEl.innerHTML = filtered.map((m) => {
    const isSelected = selectedAlertGames.has(m.match_number);
    const teams = (m.home_team && m.away_team)
      ? `${m.home_team} vs ${m.away_team}`
      : (m.matchup || "TBD");
    const dateStr = m.match_date ? new Date(m.match_date + "T12:00:00").toLocaleDateString("en-US", { month: "short", day: "numeric" }) : "";
    const fv = faceValueMap[m.match_number];
    const cheapestFv = fv ? Math.min(...[fv.cat1, fv.cat2, fv.cat3].filter((v) => v != null)) : null;
    const fvStr = cheapestFv != null ? `$${cheapestFv}` : "";

    const btnState = isSelected ? "added" : (canAdd ? "can-add" : "disabled");
    const btnSymbol = isSelected ? "&#10003;" : "+";
    const btnTitle = isSelected ? "Added" : (canAdd ? "Add to picks" : "Remove a pick first");

    return `
      <div class="match-list-row ${isSelected ? 'selected' : ''}" data-match="${m.match_number}">
        <div class="match-row-info">
          <div class="match-row-teams">#${m.match_number} &middot; ${escapeHtml(teams)}</div>
          <div class="match-row-meta">${escapeHtml(m.city || "")} &middot; ${escapeHtml(m.stage || "")} &middot; ${dateStr}${fvStr ? ' &middot; ' + fvStr : ''}</div>
        </div>
        <button class="match-row-add ${btnState}" data-add="${m.match_number}" title="${btnTitle}">${btnSymbol}</button>
      </div>
    `;
  }).join("");

  listEl.querySelectorAll(".match-row-add").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const matchNum = parseInt(btn.dataset.add);
      if (selectedAlertGames.has(matchNum)) return;
      if (selectedAlertGames.size >= maxPicks) return;
      addGameSelection(matchNum);
    });
  });
}

function addGameSelection(matchNumber) {
  const match = matchList.find((m) => m.match_number === matchNumber);
  selectedAlertGames.set(matchNumber, {
    match_number: matchNumber,
    performance_id: match?.performance_id || null,
    category: "any",
    seats: 2,
    thresholdMode: "percent",
    percentOfFace: 0,
    dollarOffset: 0,
    absolute: 0,
  });
  // Re-render form
  loadSavedAlertConfig().then((config) => {
    renderAlertsForm(document.getElementById("alertsContent"), config);
  });
}

function maskEmail(email) {
  const [local, domain] = email.split("@");
  if (!domain) return email;
  const masked = local.length > 2
    ? local[0] + "•".repeat(Math.min(local.length - 2, 5)) + local.slice(-1)
    : local;
  return `${masked}@${domain}`;
}

function validEmail(email) {
  const re = /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;
  if (!re.test(email)) return false;
  if (/[,;\s]/.test(email)) return false;
  return true;
}

function handleSaveAlerts() {
  const msgEl = document.getElementById("alertsMsg");
  const btn = document.getElementById("saveAlertsBtn");
  const emailInput = document.getElementById("alertsEmail");

  loadSavedAlertConfig().then((config) => {
    const savedEmail = config?.email || "";
    const email = savedEmail || (emailInput ? emailInput.value.trim() : "");

    // Email validation only when there's no saved one yet
    if (!savedEmail && !validEmail(email)) {
      msgEl.innerHTML = '<div class="alerts-msg error">Please enter a single valid email address.</div>';
      return;
    }

    if (selectedAlertGames.size === 0) {
      msgEl.innerHTML = '<div class="alerts-msg error">Pick at least one game.</div>';
      return;
    }

    // Compute effective threshold per game from the threshold mode/value
    const games = Array.from(selectedAlertGames.values()).map((prefs) => {
      const threshold = computeThresholdForPick(prefs);
      return {
        match_number: prefs.match_number,
        performance_id: prefs.performance_id,
        threshold: threshold || 0,
        category: prefs.category || "any",
        seats: prefs.seats || 2,
        thresholdMode: prefs.thresholdMode || "percent",
        percentOfFace: prefs.percentOfFace || 0,
        dollarOffset: prefs.dollarOffset || 0,
        absolute: prefs.absolute || 0,
      };
    });

    // Validate each game has a positive threshold
    for (const g of games) {
      if (!g.threshold || g.threshold <= 0) {
        msgEl.innerHTML = `<div class="alerts-msg error">Set a price threshold for match ${g.match_number} (face value may not be available yet).</div>`;
        return;
      }
    }

    btn.disabled = true;
    btn.textContent = "Saving...";
    msgEl.innerHTML = "";

    chrome.runtime.sendMessage(
      { type: "SAVE_ALERTS", payload: { email, games } },
      (resp) => {
        if (resp?.ok) {
          msgEl.innerHTML = '<div class="alerts-msg success">Saved. We\'re watching these for you.</div>';
          alertsTabLoaded = false; // force reload on next open
          setTimeout(() => renderAlertsTab(), 600);
        } else {
          msgEl.innerHTML = `<div class="alerts-msg error">${resp?.error || "Save failed. Try again."}</div>`;
          btn.disabled = false;
          btn.textContent = "Save my picks";
        }
      }
    );
  });
}

// --- Scan All Sections ---

// Sites whose inventory is read from the page's OWN network traffic rather
// than a request we issue. There is no scan to start on these: injected.js
// captures whatever the page fetches. Reloading the tab is what re-runs it.
const PASSIVE_CAPTURE_SITES = Object.keys(PASSIVE_SITE_LABELS);

function startScan() {
  getCurrentTabUrl().then((url) => pageEventIdFor(url).then((pageEventId) => {
    const tabSite = siteFromUrl(url);

    // Without this branch these sites fall through to the FIFA path below,
    // which looks for a perfId in the url, finds none, grabs whatever game is
    // first in storage, and reports "Browse to a match seat map first so the
    // extension can detect the game IDs" — a message about a mechanism that
    // does not apply to them.
    if (PASSIVE_CAPTURE_SITES.includes(tabSite)) {
      const label = PASSIVE_SITE_LABELS[tabSite];
      console.log(`[FIFA Scout] ${label} uses passive capture — reloading the tab to re-read its listings`);

      scanStartTime = Date.now();
      scanElapsed = 0;
      lastPillPct = 0;
      lastMatchName = null;
      document.getElementById("dashboard").style.display = "none";
      document.getElementById("noData").style.display = "block";
      document.getElementById("liveBadge").style.display = "none";
      document.getElementById("emptyTitle").textContent = "Reloading...";
      document.getElementById("emptyHint").textContent =
        `${label} listings are captured as the page loads them. Reloading the tab now — ` +
        `reopen this popup once it finishes.`;
      const action = document.getElementById("emptyAction");
      if (action) action.style.display = "none";
      setBrand(tabSite);

      chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
        const tab = tabs && tabs[0];
        if (!tab) return;
        // bypassCache: a served-from-cache response never reaches the fetch
        // hook, so a normal reload can look like a dead capture.
        chrome.tabs.reload(tab.id, { bypassCache: true });
      });
      return;
    }

    if (tabSite === "ticketmaster") {
      // Ticketmaster scan. The url first, then whatever the adapter resolved
      // from the page -- without the second the scan was impossible on any
      // page that carries no /event/<id>, which is where a queue leaves you.
      const eventId = ticketmasterEventIdFromUrl(url) || pageEventId;

      if (!eventId) {
        alert("Could not find event ID. Open the Ticketmaster event page with the seating map " +
          "and give it a few seconds to load, then try again.");
        return;
      }
      if (!ticketmasterEventIdFromUrl(url)) {
        // Worth a line: this is the path that used to dead-end, so when it
        // works the log should say which id was used and where it came from.
        console.log("[FIFA Scout] event id came from the page, not the url:", eventId);
      }
      
      console.log("[FIFA Scout] Starting Ticketmaster scan for event:", eventId);

      // Same dispatch path as the FIFA scan: background relays to the tab's
      // content script, which postMessages into the MAIN world.
      chrome.runtime.sendMessage({
        type: "START_TICKETMASTER_SCAN",
        eventId,
        force: true,
      });

      // Clear and show scanning state
      scanStartTime = Date.now();
      scanElapsed = 0;
      lastPillPct = 0;
      lastMatchName = null;
      document.getElementById("dashboard").style.display = "none";
      document.getElementById("noData").style.display = "block";
      document.getElementById("liveBadge").style.display = "none";
      document.getElementById("emptyTitle").textContent = "Scanning...";
      document.getElementById("emptyHint").textContent = "Fetching available seats from Ticketmaster...";
      setBrand("ticketmaster");
      return;
    }
    
    // FIFA scan (original logic)
    const perfIdMatch = url.match(/perfId=(\d+)/);
    const tabPerfId = perfIdMatch ? perfIdMatch[1] : null;

    chrome.storage.local.get(null, (data) => {
      if (!data?.games) {
        alert("No game data yet. Browse to a match seat map first.");
        return;
      }

      const gameKeys = Object.keys(data.games);
      let activeId = null;
      if (tabPerfId) {
        const preferred = `${tabSite}:${tabPerfId}`;
        if (data.games[preferred]) activeId = preferred;
        else if (data.games[tabPerfId]) activeId = tabPerfId; // legacy
      }
      if (!activeId) activeId = gameKeys[0];
      const game = data.games[activeId];

      if (!game?.productId || !activeId) {
        alert("Browse to a match seat map first so the extension can detect the game IDs.");
        return;
      }

      scanStartTime = 0;
      scanElapsed = 0;
      lastPillPct = 0;
      lastMatchName = null;
      chrome.runtime.sendMessage({ type: "CLEAR_DATA" }, () => {
        document.getElementById("dashboard").style.display = "none";
        document.getElementById("noData").style.display = "block";
        document.getElementById("liveBadge").style.display = "none";
        document.getElementById("emptyTitle").textContent = "Data cleared";
        document.getElementById("emptyHint").textContent = "Click refresh in your browser to repull the data.";
        document.getElementById("emptyAction").style.display = "none";
      });
    });
  }));
}

function updateScanAgo() {
  const el = document.getElementById("scanAgo");
  if (!el || !lastScanTime) return;
  const secs = Math.floor((Date.now() - lastScanTime) / 1000);
  if (secs < 60) {
    el.textContent = "just now";
  } else if (secs < 3600) {
    const mins = Math.floor(secs / 60);
    el.textContent = mins + " min" + (mins !== 1 ? "s" : "") + " ago";
  } else {
    const hrs = Math.floor(secs / 3600);
    el.textContent = hrs + " hr" + (hrs !== 1 ? "s" : "") + " ago";
  }
}
setInterval(updateScanAgo, 60000);

function updateScanProgress(perfId, completed, total, status, eta, error) {
  // Only update progress for the currently displayed game
  // currentPerfId is now a compound key (site:perfId), so compare the perfId suffix
  if (perfId && currentPerfId && !currentPerfId.endsWith(perfId)) return;

  // A failed scan is over, and nothing further down resets the "Scanning..."
  // empty state that startScan put up -- so before this branch existed the
  // popup sat on it for the life of the window while the reason sat in the
  // log. It also fell through to the percentage line below with completed and
  // total both undefined, which printed "NaN%".
  if (status === "error") {
    document.getElementById("dashboard").style.display = "none";
    document.getElementById("noData").style.display = "block";
    document.getElementById("liveBadge").style.display = "none";
    document.getElementById("emptyTitle").textContent = "Scan failed";
    document.getElementById("emptyHint").textContent = error ||
      "The scan stopped before it returned any inventory. The scan log has the reason.";
    const action = document.getElementById("emptyAction");
    if (action) action.style.display = "none";
    const failBtn = document.getElementById("scanBtn");
    if (failBtn) failBtn.disabled = false;
    const failBtnText = document.getElementById("scanBtnText");
    if (failBtnText) failBtnText.textContent = "Try Again";
    const failProgress = document.getElementById("scanProgress");
    if (failProgress) failProgress.style.display = "none";
    return;
  }

  // The Ticketmaster path reports "complete" where the FIFA path reports
  // "done", so every consumer that tested only for "done" -- this function,
  // the button reset, the badge -- never saw a Ticketmaster scan finish.
  if (status === "complete") status = "done";

  const pct = Math.round((completed / total) * 100);
  document.getElementById("progressFill").style.width = pct + "%";

  // Header badge: SCANNING while in progress, SCANNED once done.
  const badgeText = document.getElementById("liveBadgeText");
  if (badgeText) {
    badgeText.textContent = (status === "done" || pct >= 100) ? "SCANNED" : "SCANNING";
  }
  if (status === "done") {
    lastScanTime = Date.now();
    updateScanAgo();
  }

  // Track scan timing
  if (pct > 0 && scanStartTime === 0) scanStartTime = Date.now();
  if (status === "done" || status === "captcha") scanElapsed = Date.now() - scanStartTime;

  // Update pill progress in match header
  const snapped = status === "done" ? 100 : Math.floor(pct / 10) * 10;
  lastPillPct = snapped;
  const pillFill = document.getElementById("scanPillFill");
  const pillText = document.getElementById("scanPillText");
  if (pillFill) {
    pillFill.style.width = snapped + "%";
  }
  if (pillText) {
    if (status === "done") {
      pillText.textContent = formatElapsed(scanElapsed);
    } else {
      pillText.textContent = snapped + "%";
    }
  }

  if (status === "captcha") {
    // Show rate limit warning in the empty state area
    document.getElementById("noData").style.display = "block";
    document.getElementById("emptyTitle").textContent = "Rate limited";
    document.getElementById("emptyHint").textContent = "Bot detection was triggered. Wait about 5 minutes, then refresh the page to try again. Try a slower scan speed next time.";
    document.getElementById("emptyAction").style.display = "none";

    lastPillPct = 100;
    if (pillFill) {
      pillFill.style.width = "100%";
      pillFill.style.background = "#d44040";
    }
  } else if (status === "done") {
    document.getElementById("progressText").textContent = "Done!";
    const btn = document.getElementById("scanBtn");
    btn.disabled = false;
    document.getElementById("scanBtnText").textContent = "Scan Complete!";
    setTimeout(() => {
      document.getElementById("scanBtnText").textContent = "Clear & Rescan";
      document.getElementById("scanProgress").style.display = "none";
    }, 3000);
  } else {
    let label = pct + "%";
    if (eta != null && eta > 0) {
      label += eta >= 60
        ? " · ~" + Math.ceil(eta / 60) + "m left"
        : " · ~" + eta + "s left";
    }
    document.getElementById("progressText").textContent = label;
  }
}

// --- Insights Tab ---

let insightsLoaded = false;
let insightsData = [];
let insightsChartType = "wall-movement";
let insightsIncludeLms = false;
// Each filter is a Set of selected values, empty Set = "All"
let insightsFilters = { game: new Set(), stadium: new Set(), team: new Set(), category: new Set() };

function renderInsightsTab() {
  const container = document.getElementById("insightsContent");

  if (userLevel < TIERS.PRO_WEB) {
    container.innerHTML = renderInsightsLocked();
    bindLockedLicenseForm(() => renderInsightsTab());
    return;
  }

  if (insightsLoaded) {
    renderInsightsChart();
    return;
  }

  container.innerHTML = `
    <div class="insights-header">
      <h2>Market Insights</h2>
      <p class="insights-subtitle">Loading crowdsourced pricing data&hellip;</p>
    </div>
    <div class="insights-loading">Loading&hellip;</div>
  `;

  chrome.runtime.sendMessage({ type: "FETCH_INSIGHTS" }, (result) => {
    if (!result || !result.ok) {
      container.innerHTML = `
        <div class="insights-header">
          <h2>Market Insights</h2>
          <p class="insights-subtitle">${escapeHtml(result?.error || "Could not load insights.")}</p>
        </div>
      `;
      return;
    }
    insightsData = result.data || [];
    insightsLoaded = true;
    renderInsightsChart();
  });
}

function lockedLicenseFormHtml() {
  return `
    <div class="locked-license-form">
      <p class="license-hint">Already have a license key?</p>
      <div class="license-input-row">
        <input type="text" id="lockedLicenseInput" class="license-input"
               placeholder="XXXXXXXX-XXXXXXXX-XXXXXXXX-XXXXXXXX"
               spellcheck="false" autocomplete="off">
        <button class="btn-activate" id="lockedActivateBtn">Activate</button>
      </div>
      <div class="license-error" id="lockedLicenseError" style="display:none;"></div>
    </div>
  `;
}

function bindLockedLicenseForm(onSuccess) {
  const input = document.getElementById("lockedLicenseInput");
  const btn = document.getElementById("lockedActivateBtn");
  const errorEl = document.getElementById("lockedLicenseError");
  if (!btn || !input) return;

  function doActivate() {
    const key = input.value.trim();
    if (!key) {
      errorEl.textContent = "Please enter a license key.";
      errorEl.style.display = "block";
      return;
    }
    btn.disabled = true;
    btn.textContent = "Activating\u2026";
    errorEl.style.display = "none";

    chrome.runtime.sendMessage({ type: "ACTIVATE_LICENSE", licenseKey: key }, (resp) => {
      if (resp && resp.ok) {
        userLevel = resp.level || 0;
        renderLicenseSection(resp.license || { key, level: userLevel });
        if (onSuccess) onSuccess();
      } else {
        btn.disabled = false;
        btn.textContent = "Activate";
        errorEl.textContent = resp?.error || "Activation failed.";
        errorEl.style.display = "block";
      }
    });
  }

  btn.addEventListener("click", doActivate);
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") doActivate(); });
}

function renderInsightsLocked() {
  return `
    <div class="locked-preview-wrap">
      <img src="images/insights-preview.png" class="locked-preview-bg" alt="">
      <div class="locked-overlay">
        <div class="insights-locked-icon">&#x1F512;</div>
        <div class="insights-locked-title">Insights is a Pro + Web feature</div>
        <p class="insights-locked-msg">
          See the average bottom-15% price for every match, broken down by category.
          Powered by data from every Ticket Scout user.
        </p>
        <a href="https://fifaticketscout.com/#pricing" target="_blank" class="btn-upgrade">
          Upgrade &mdash; choose PRO + WEB &rarr;
        </a>
        ${lockedLicenseFormHtml()}
      </div>
    </div>
  `;
}

// Interpolate between green (#1a9850) and black (#000000) by t (0=green, 1=black)
function insightsBarColor(t) {
  const r = Math.round(0x1a * (1 - t));
  const g = Math.round(0x98 * (1 - t));
  const b = Math.round(0x50 * (1 - t));
  return `rgb(${r},${g},${b})`;
}

// Build wall movement heatmap HTML from filtered data
function buildWallHeatmap(filtered, dates, fmtDate, fmtDateLabel) {
  if (filtered.length === 0 || dates.length === 0) {
    return `<div class="insights-empty">No data for the selected filters.</div>`;
  }

  // Merge price_histogram by date: { date → { bucket → count } }
  const merged = {};
  for (const d of dates) merged[d] = {};
  for (const r of filtered) {
    const d = r.scan_date;
    if (!merged[d]) continue;
    const hist = r.price_histogram;
    if (!hist || typeof hist !== "object") continue;
    for (const [bucket, cnt] of Object.entries(hist)) {
      const b = Number(bucket);
      merged[d][b] = (merged[d][b] || 0) + Number(cnt);
    }
  }

  // Collect all prices to compute percentiles
  const allPrices = [];
  for (const d of dates) {
    for (const [bucket, cnt] of Object.entries(merged[d])) {
      for (let i = 0; i < cnt; i++) allPrices.push(Number(bucket));
    }
  }
  if (allPrices.length === 0) {
    return `<div class="insights-empty">No price data available.</div>`;
  }
  allPrices.sort((a, b) => a - b);

  const p50 = allPrices[Math.floor(allPrices.length * 0.50)];
  const p80 = allPrices[Math.floor(allPrices.length * 0.80)];
  const minPrice = allPrices[0];

  // Build dynamic bucket ranges
  // Bottom 50%: ~8-10 rows of equal width from minPrice to p50
  const bottomRange = p50 - minPrice;
  const bucketWidth = bottomRange > 0 ? Math.max(25, Math.ceil(bottomRange / 10 / 25) * 25) : 50;
  const bucketRanges = []; // { floor, ceil, label }

  // Bottom 50% buckets
  for (let floor = Math.floor(minPrice / bucketWidth) * bucketWidth; floor < p50; floor += bucketWidth) {
    bucketRanges.push({ floor, ceil: floor + bucketWidth, label: `$${Math.round(floor)}-${Math.round(floor + bucketWidth)}` });
  }
  // P50-P80 bucket
  if (p80 > p50) {
    bucketRanges.push({ floor: p50, ceil: p80, label: `$${Math.round(p50)}-${Math.round(p80)}` });
  }
  // Above P80 bucket
  const maxBucket = Math.max(...Object.keys(merged[dates[0]] || {}).map(Number), ...Object.keys(merged[dates[dates.length - 1]] || {}).map(Number), p80 + 50);
  bucketRanges.push({ floor: p80, ceil: maxBucket + 50, label: `$${Math.round(p80)}+` });

  if (bucketRanges.length === 0) {
    return `<div class="insights-empty">Not enough price variation.</div>`;
  }

  // Map raw $50 histogram buckets into dynamic ranges for each date
  const grid = []; // grid[rowIdx][colIdx] = count
  for (let ri = 0; ri < bucketRanges.length; ri++) {
    grid[ri] = [];
    for (let ci = 0; ci < dates.length; ci++) {
      const dayHist = merged[dates[ci]];
      let count = 0;
      for (const [rawBucket, cnt] of Object.entries(dayHist)) {
        const price = Number(rawBucket);
        if (price >= bucketRanges[ri].floor && price < bucketRanges[ri].ceil) {
          count += cnt;
        }
      }
      grid[ri][ci] = count;
    }
  }

  // Compute column totals for percentage-based coloring
  const colTotals = [];
  for (let ci = 0; ci < dates.length; ci++) {
    let total = 0;
    for (let ri = 0; ri < bucketRanges.length; ri++) total += grid[ri][ci];
    colTotals[ci] = total;
  }

  // Find max percentage across all cells for color scaling
  let maxPct = 0;
  for (let ri = 0; ri < bucketRanges.length; ri++) {
    for (let ci = 0; ci < dates.length; ci++) {
      if (colTotals[ci] > 0) {
        const pct = grid[ri][ci] / colTotals[ci];
        if (pct > maxPct) maxPct = pct;
      }
    }
  }

  // Render grid: rows from top (cheap) to bottom (expensive)
  let cellsHtml = "";
  for (let ri = 0; ri < bucketRanges.length; ri++) {
    for (let ci = 0; ci < dates.length; ci++) {
      const count = grid[ri][ci];
      const pct = colTotals[ci] > 0 ? count / colTotals[ci] : 0;
      const intensity = maxPct > 0 ? pct / maxPct : 0;
      // Color: royal blue (#1a3cb5) → white, with power curve so white only appears near zero
      let bg = "transparent";
      if (count > 0) {
        // t=1 at full intensity (royal blue), t=0 at zero (white)
        // Power curve: stay blue longer, fade to white only at very low values
        const t = Math.pow(intensity, 0.35);
        const r = Math.round(255 - t * (255 - 26));
        const g = Math.round(255 - t * (255 - 60));
        const b = Math.round(255 - t * (255 - 181));
        bg = `rgb(${r},${g},${b})`;
      }
      const pctLabel = colTotals[ci] > 0 ? (pct * 100).toFixed(1) + "%" : "0%";
      const tooltip = `${fmtDate(dates[ci])}\n${bucketRanges[ri].label}\n${count} listing${count !== 1 ? "s" : ""}\n${pctLabel} of day's tickets`;
      const cellLabel = count > 0 ? pctLabel : "";
      const textColor = intensity > 0.3 ? "#fff" : "#4a5568";
      cellsHtml += `<div class="heatmap-cell" style="background:${bg};color:${textColor};" title="${escapeHtml(tooltip)}">${cellLabel}</div>`;
    }
  }

  // Y-axis labels (top = cheap, bottom = expensive)
  let yLabelsHtml = "";
  for (let ri = 0; ri < bucketRanges.length; ri++) {
    yLabelsHtml += `<div class="heatmap-y-label">${bucketRanges[ri].label}</div>`;
  }

  // X-axis labels
  let xLabelsHtml = dates.map((d) => `<div class="heatmap-x-label">${fmtDateLabel(d)}</div>`).join("");

  // Pad x-axis left to match y-axis width
  return `
    <div class="heatmap-wrap">
      <div class="heatmap-y-axis" style="grid-template-rows:repeat(${bucketRanges.length},1fr);">${yLabelsHtml}</div>
      <div class="heatmap-grid" style="grid-template-columns:repeat(${dates.length},1fr);grid-template-rows:repeat(${bucketRanges.length},1fr);">
        ${cellsHtml}
      </div>
    </div>
    <div class="heatmap-x-axis" style="padding-left:70px;">
      ${xLabelsHtml}
    </div>
  `;
}

function renderInsightsChart() {
  const container = document.getElementById("insightsContent");

  if (insightsData.length === 0) {
    container.innerHTML = `
      <div class="insights-header">
        <h2>Market Insights</h2>
        <p class="insights-subtitle">No scan data available yet. Check back after scans have been recorded.</p>
      </div>
    `;
    return;
  }

  // Helper: get both team names from a row
  function rowTeams(r) {
    return [r.home_team, r.away_team].filter(Boolean);
  }

  // Helper: does a Set-based filter match? Empty set = all
  function filterActive(filterSet) {
    return filterSet.size > 0;
  }

  // Apply each filter independently so we can derive cascading options
  function applyFiltersExcept(skip) {
    let rows = insightsData;
    // Site filter: always applied (not part of cascading)
    if (!insightsIncludeLms) {
      rows = rows.filter((r) => r.site === "resale");
    }
    if (skip !== "game" && filterActive(insightsFilters.game)) {
      rows = rows.filter((r) => insightsFilters.game.has(r.performance_id));
    }
    if (skip !== "stadium" && filterActive(insightsFilters.stadium)) {
      rows = rows.filter((r) => insightsFilters.stadium.has(r.city));
    }
    if (skip !== "team" && filterActive(insightsFilters.team)) {
      rows = rows.filter((r) => rowTeams(r).some((t) => insightsFilters.team.has(t)));
    }
    if (skip !== "category" && filterActive(insightsFilters.category)) {
      rows = rows.filter((r) => insightsFilters.category.has(r.category));
    }
    return rows;
  }

  // Cascading options: each dropdown shows only values compatible with the other filters
  const gamePool = applyFiltersExcept("game");
  const gameOptions = [];
  const seen = new Set();
  for (const r of gamePool) {
    if (!seen.has(r.performance_id) && r.match_number) {
      seen.add(r.performance_id);
      let gameLabel;
      if (r.home_team && r.away_team) {
        gameLabel = `#${r.match_number} \u00B7 ${r.home_team} vs ${r.away_team}`;
      } else {
        // Knockout: show stage + matchup code (e.g. "R32 · 2A v 2B")
        const stageShort = { "QF": "R8", "Final": "F", "Bronze": "3rd" }[r.stage] || r.stage || "";
        const matchup = r.matchup || "TBD";
        gameLabel = `#${r.match_number} \u00B7 ${stageShort} \u00B7 ${matchup}`;
      }
      gameOptions.push({ id: r.performance_id, label: gameLabel, num: r.match_number });
    }
  }
  gameOptions.sort((a, b) => a.num - b.num);

  const stadiumPool = applyFiltersExcept("stadium");
  const stadiums = [...new Set(stadiumPool.map((r) => r.city).filter(Boolean))].sort();

  const teamPool = applyFiltersExcept("team");
  const teamSet = new Set();
  for (const r of teamPool) {
    for (const t of rowTeams(r)) teamSet.add(t);
  }
  const individualTeams = [...teamSet].sort();

  const categoryPool = applyFiltersExcept("category");
  const categories = [...new Set(categoryPool.map((r) => r.category).filter(Boolean))].sort();

  // Prune any stale selections that are no longer in available options
  const gameIds = new Set(gameOptions.map((g) => g.id));
  for (const v of insightsFilters.game) { if (!gameIds.has(v)) insightsFilters.game.delete(v); }
  for (const v of insightsFilters.stadium) { if (!stadiums.includes(v)) insightsFilters.stadium.delete(v); }
  for (const v of insightsFilters.team) { if (!individualTeams.includes(v)) insightsFilters.team.delete(v); }
  for (const v of insightsFilters.category) { if (!categories.includes(v)) insightsFilters.category.delete(v); }

  // Final filtered set (all filters applied)
  const filtered = applyFiltersExcept(null);

  // Aggregate by scan_date: weighted avg of avg_priced_to_sell by seats_in_bottom_15
  const byDate = {};
  for (const r of filtered) {
    const d = r.scan_date;
    if (!byDate[d]) byDate[d] = { weightedSum: 0, totalWeight: 0, totalSeats: 0, bottom15Count: 0, seenMatches: new Set() };
    const w = r.seats_in_bottom_15 || 1;
    byDate[d].weightedSum += Number(r.avg_priced_to_sell) * w;
    byDate[d].totalWeight += w;
    byDate[d].bottom15Count += r.seats_in_bottom_15 || 0;
    // Deduplicate total_seats by match+day (each category row has the same match-wide total)
    const matchKey = r.performance_id;
    if (!byDate[d].seenMatches.has(matchKey)) {
      byDate[d].seenMatches.add(matchKey);
      byDate[d].totalSeats += r.total_seats || 0;
    }
  }

  // Build 7-day array (oldest first)
  const dates = Object.keys(byDate).sort();
  const bars = dates.map((d) => {
    const b = byDate[d];
    const avg = b.totalWeight > 0 ? b.weightedSum / b.totalWeight : 0;
    return {
      date: d,
      avg: Math.round(avg * 100) / 100,
      totalSeats: b.totalSeats,
      bottom15Count: b.bottom15Count,
    };
  });

  // Color gradient: cheapest = green, most expensive = black, by value
  const withData = bars.filter((b) => b.avg > 0);
  let minPrice = 0, maxPrice = 0;
  if (withData.length > 0) {
    minPrice = Math.min(...withData.map((b) => b.avg));
    maxPrice = Math.max(...withData.map((b) => b.avg));
  }
  const priceRange = maxPrice - minPrice;

  // Dampen color range when spread is small relative to avg price
  // e.g. $3,200-$3,400 is only 6% spread — shouldn't go full black
  const avgPrice = withData.length > 0 ? withData.reduce((s, b) => s + b.avg, 0) / withData.length : 1;
  const spreadPct = avgPrice > 0 ? priceRange / avgPrice : 0;
  // Cap the color intensity: full range only when spread > 30%, otherwise scale down
  const colorScale = Math.min(1, spreadPct / 0.30);

  for (const bar of bars) {
    if (bar.avg <= 0) {
      bar.color = null; // no data
    } else if (priceRange === 0) {
      bar.color = insightsBarColor(0); // all same → green
    } else {
      const t = ((bar.avg - minPrice) / priceRange) * colorScale;
      bar.color = insightsBarColor(t);
    }
    bar.limited = bar.totalSeats > 0 && bar.totalSeats < 5;
  }

  // Y-axis max (round up to nearest nice number)
  const yMax = maxPrice > 0 ? Math.ceil(maxPrice / 100) * 100 : 100;

  // Format date label: "Apr 10" or "Current" for today
  const months = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
  const todayStr = new Date().toISOString().split("T")[0];
  function fmtDate(d) {
    if (d === todayStr) return "Current";
    const p = d.split("-");
    return months[parseInt(p[1]) - 1] + " " + parseInt(p[2]);
  }
  function fmtDateLabel(d) {
    if (d === todayStr) return `Current<br><span class="date-sub">Earlier Today</span>`;
    const p = d.split("-");
    return months[parseInt(p[1]) - 1] + " " + parseInt(p[2]);
  }

  // Active filter context string
  function filterLabel(filterSet, allLabel, options) {
    if (filterSet.size === 0) return allLabel;
    if (options) return options.filter((o) => filterSet.has(o.id)).map((o) => o.label).join(", ");
    return [...filterSet].join(", ");
  }
  const filterCtx = [
    filterLabel(insightsFilters.game, "All games", gameOptions),
    filterLabel(insightsFilters.stadium, "All cities"),
    filterLabel(insightsFilters.team, "All teams"),
    filterLabel(insightsFilters.category, "All categories"),
  ].join(" \u00B7 ");

  // Build bar HTML
  const CHART_HEIGHT = 200;
  let barsHtml = "";
  for (let i = 0; i < bars.length; i++) {
    const bar = bars[i];
    if (bar.avg <= 0) {
      barsHtml += `
        <div class="chart-bar-slot">
          <div class="chart-bar-value-label">&nbsp;</div>
          <div class="chart-bar-pct-label">&nbsp;</div>
          <div class="chart-bar-wrapper" style="height:${CHART_HEIGHT}px;">
            <div class="chart-bar-nodata">No data</div>
          </div>
          <div class="chart-bar-date">${fmtDateLabel(bar.date)}</div>
        </div>`;
      continue;
    }

    // Day-over-day % change
    let pctChangeHtml = "&nbsp;";
    const prev = i > 0 ? bars[i - 1] : null;
    if (prev && prev.avg > 0) {
      const change = ((bar.avg - prev.avg) / prev.avg * 100).toFixed(1);
      const sign = change > 0 ? "+" : "";
      const cls = change < 0 ? "pct-down" : change > 0 ? "pct-up" : "pct-flat";
      pctChangeHtml = `<span class="${cls}">${sign}${change}%</span>`;
    }

    const pct = (bar.avg / yMax) * 100;
    const opacity = bar.limited ? 0.5 : 1;
    const tooltipLines = [
      fmtDate(bar.date),
      `$${formatPrice(bar.avg)}`,
      `avg of ${bar.bottom15Count} listing${bar.bottom15Count !== 1 ? "s" : ""}`,
      `${bar.totalSeats} total listing${bar.totalSeats !== 1 ? "s" : ""} that day`,
      filterCtx,
    ];
    if (bar.limited) tooltipLines.push("limited data");
    const tooltip = tooltipLines.join("\n");

    barsHtml += `
      <div class="chart-bar-slot">
        <div class="chart-bar-value-label">$${formatPrice(bar.avg)}</div>
        <div class="chart-bar-pct-label">${pctChangeHtml}</div>
        <div class="chart-bar-wrapper" style="height:${CHART_HEIGHT}px;">
          <div class="chart-bar" style="height:${pct}%;background:${bar.color};opacity:${opacity};" title="${escapeHtml(tooltip)}"></div>
        </div>
        <div class="chart-bar-date">${fmtDateLabel(bar.date)}</div>
      </div>`;
  }

  // Empty state
  if (bars.length === 0) {
    barsHtml = `<div class="insights-empty">No data for the selected filters.</div>`;
  }

  // Build multi-select filter dropdown HTML
  function multiFilterHtml(id, allLabel, options, filterSet) {
    // options = [{ value, label }]
    const count = filterSet.size;
    const btnLabel = count === 0 ? allLabel
      : count === 1 ? (options.find((o) => o.value === [...filterSet][0])?.label || [...filterSet][0])
      : `${count} selected`;
    const items = options.map((o) => {
      const checked = filterSet.has(o.value) ? "checked" : "";
      return `<label class="mf-item"><input type="checkbox" value="${escapeHtml(o.value)}" ${checked}><span>${escapeHtml(o.label)}</span></label>`;
    }).join("");
    return `
      <div class="mf-wrap" id="${id}">
        <button class="mf-btn ${count > 0 ? 'mf-active' : ''}" type="button">${escapeHtml(btnLabel)}</button>
        <div class="mf-dropdown">${items}</div>
      </div>`;
  }

  const gameItems = gameOptions.map((g) => ({ value: g.id, label: g.label }));
  const stadiumItems = stadiums.map((s) => ({ value: s, label: s }));
  const teamItems = individualTeams.map((t) => ({ value: t, label: t }));
  const categoryItems = categories.map((c) => ({ value: c, label: c }));

  // Build chart content based on selected type
  let chartHtml = "";
  let chartSubtitle = "";
  let chartInfo = "";
  if (insightsChartType === "wall-movement") {
    chartSubtitle = "Darker bands = price walls. Watch for bands drifting down.";
    chartInfo = "Each cell shows what percentage of that day's listings sit in that price range. Dark bands are price walls \u2014 where sellers cluster. If a band drifts downward over time, sellers are lowering their ask (capitulating).\n\nCrowdsourced from the Ticket Scout community. Each column uses the last scan from that day (UTC). Data refreshed hourly.";
    chartHtml = buildWallHeatmap(filtered, dates, fmtDate, fmtDateLabel);
  } else {
    chartSubtitle = "Avg &ldquo;priced to sell&rdquo; &mdash; bottom 15% of seats, last 7 days";
    chartInfo = "Takes the cheapest 15% of listings for each match and averages them. This represents what motivated sellers are actually asking \u2014 the price you'd realistically pay if you acted now. Computed per category when filtered.\n\nCrowdsourced from the Ticket Scout community. Each column uses the last scan from that day (UTC). Data refreshed hourly.";
    chartHtml = `<div class="chart-bars">${barsHtml}</div>`;
  }

  container.innerHTML = `
    <div class="insights-filters">
      ${multiFilterHtml("mfGame", "All games", gameItems, insightsFilters.game)}
      ${multiFilterHtml("mfStadium", "All cities", stadiumItems, insightsFilters.stadium)}
      ${multiFilterHtml("mfTeam", "All teams", teamItems, insightsFilters.team)}
      ${multiFilterHtml("mfCategory", "All categories", categoryItems, insightsFilters.category)}
      <label class="lms-toggle"><input type="checkbox" id="insightsLmsToggle" ${insightsIncludeLms ? "checked" : ""}> Include Last Minute Sales site</label>
    </div>
    <div class="insights-header">
      <div class="insights-header-row">
        <h2>Market Insights <button class="info-btn" id="insightsInfoBtn" type="button">i</button></h2>
        <select id="insightsChartType" class="insights-chart-select">
          <option value="priced-to-sell" ${insightsChartType === "priced-to-sell" ? "selected" : ""}>Avg "Priced to Sell"</option>
          <option value="wall-movement" ${insightsChartType === "wall-movement" ? "selected" : ""}>Wall Movement</option>
        </select>
      </div>
      <p class="insights-subtitle">${chartSubtitle}</p>
      <div class="info-panel" id="insightsInfoPanel" style="display:none;">${escapeHtml(chartInfo)}</div>
    </div>
    <div class="insights-chart">${chartHtml}</div>
  `;

  // Bind multi-filter handlers
  function bindMultiFilter(wrapperId, filterKey) {
    const wrap = document.getElementById(wrapperId);
    const btn = wrap.querySelector(".mf-btn");
    const dropdown = wrap.querySelector(".mf-dropdown");

    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      // Close all other open dropdowns
      container.querySelectorAll(".mf-dropdown.open").forEach((d) => {
        if (d !== dropdown) d.classList.remove("open");
      });
      dropdown.classList.toggle("open");
    });

    dropdown.addEventListener("change", (e) => {
      const val = e.target.value;
      if (e.target.checked) {
        insightsFilters[filterKey].add(val);
      } else {
        insightsFilters[filterKey].delete(val);
      }
      renderInsightsChart();
    });

    // Prevent dropdown clicks from closing it
    dropdown.addEventListener("click", (e) => e.stopPropagation());
  }

  bindMultiFilter("mfGame", "game");
  bindMultiFilter("mfStadium", "stadium");
  bindMultiFilter("mfTeam", "team");
  bindMultiFilter("mfCategory", "category");

  // LMS toggle
  document.getElementById("insightsLmsToggle").addEventListener("change", (e) => {
    insightsIncludeLms = e.target.checked;
    renderInsightsChart();
  });

  // Chart type switcher
  document.getElementById("insightsChartType").addEventListener("change", (e) => {
    insightsChartType = e.target.value;
    renderInsightsChart();
  });

  // Info button toggle
  document.getElementById("insightsInfoBtn").addEventListener("click", () => {
    const panel = document.getElementById("insightsInfoPanel");
    panel.style.display = panel.style.display === "none" ? "block" : "none";
  });

  // Close dropdowns when clicking outside
  document.addEventListener("click", () => {
    container.querySelectorAll(".mf-dropdown.open").forEach((d) => d.classList.remove("open"));
  }, { once: true });

  // Animate bars in
  requestAnimationFrame(() => {
    container.querySelectorAll(".chart-bar").forEach((el) => {
      const target = el.style.height;
      el.style.height = "0%";
      requestAnimationFrame(() => { el.style.height = target; });
    });
  });
}

// Checkout survey (v3.5.2): run surveyCheckoutFrame (checkout-survey.js) in every frame
// of this tab and copy the result. It lists how fields are named, never what is in them.
// A frame on a site this extension has no access to (a payment processor's card box) is
// not readable; the parent frame still lists it under iframes, which is what we need to
// know which site to ask for next.
async function surveyCheckout() {
  const status = document.getElementById("surveyStatus");
  const say = (t) => { if (status) status.textContent = t; };
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab || !tab.id) { say("No page to survey."); return; }
    let results;
    try {
      results = await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, func: surveyCheckoutFrame });
    } catch (e) {
      // Some frames refuse; the top frame alone is still worth having.
      results = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: surveyCheckoutFrame });
    }
    const frames = (results || []).map((r) => r && r.result).filter(Boolean);
    const report = { survey: "checkout", version: chrome.runtime.getManifest().version, at: new Date().toISOString(), frames };
    await navigator.clipboard.writeText(JSON.stringify(report, null, 1));
    const n = frames.reduce((a, f) => a + f.fields.length, 0);
    say(`Copied: ${frames.length} frame(s), ${n} field(s). Paste it to Claude. No typed values are included.`);
  } catch (e) {
    say("Survey failed: " + (e && e.message ? e.message : e));
  }
}
