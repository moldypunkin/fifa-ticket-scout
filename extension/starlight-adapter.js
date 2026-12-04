// Starlight Theatre adapter for FIFA Ticket Scout
//
// Tessitura, the same family as Ruth Eckerd Hall — so the SYOS parser in
// background.js is shared rather than rewritten, and this file only resolves
// event identity.
//
// How the platform was identified without a capture: the ticket url answers
// 302 to a Queue-it waiting room whose own parameters name it —
//
//   https://kcstarlight.queue-it.net/?c=kcstarlight&e=safetynetlive
//     &man=Send%20to%20TNEW%20Live%20Safety%20Net%20Queue
//
// TNEW is Tessitura Network Express Web. The seat picker inside it is SYOS
// ("select your own seat"), which serves /api/syos/GetInitData and
// /api/syos/GetSeatList — already parsed here for Ruth Eckerd, and keyed on
// the performanceId the request itself carries rather than on anything read
// off the page url.
//
// The url observed live:
//   https://tickets.kcstarlight.com/gruffalo/5426?queueittoken=e_safetynetlive~…
//
// A production slug then a number. Ruth Eckerd's is two numbers
// ("/33733/33816") where the second is the performance; here the slug stands
// in for the first, which leaves exactly one number to take.
//
// `queueittoken` is Queue-it, the virtual waiting room. It is a session token,
// not part of the event's identity, and must never reach the storage key: it
// changes on every visit and would scatter one event across many keys. It
// lives in the query string, so taking the id from the PATH keeps it out by
// construction.
//
// Some productions have no number at all. /russell-dickerson is sold as "best
// seat available per price point", and a live capture of it showed:
//
//   * no /api/syos/ at first — 21 responses, the largest an advertising
//     script. The seat map is not fetched until a date is chosen and a zone
//     opened. Three earlier captures of that page read as "not SYOS" purely
//     because nobody had clicked that far.
//   * then both endpoints, normally: GetInitData with 7 price zones
//     ($56.25–$337.75) and 10 screens, GetSeatList with 715 of 777 seats
//     available on screen 6.
//   * PerformanceId 5657, with nothing resembling 5657 anywhere in the url.
//
// So the seats were captured, stored under starlight:5657, and invisible: the
// popup looks up the number in the address bar and there is none. That is why
// the worker also stamps the page's slug on the game (syosPageSlug() in
// background.js) and the popup matches on it — exactly what AXS needed when
// Veritix keyed on a token that shop.axs.com urls do not carry.
//
// Still unconfirmed for the OTHER url shape: that the 5426 in /gruffalo/5426
// is the same number SYOS puts in `performanceId`. The slug fallback covers it
// either way now, but the worker still says which key it used, once per event,
// because being keyed on the wrong number presents as capturing nothing with
// no error anywhere — which is how Ruth Eckerd behaved at first.

(function() {
  if (window.__starlightAdapterLoaded) return;
  window.__starlightAdapterLoaded = true;
  console.log("[FIFA Ticket Scout] Starlight Theatre adapter loaded");

  function isStarlightSite() {
    return window.location.hostname.includes('kcstarlight.com');
  }

  // "/gruffalo/5426" -> "5426". The LAST numeric path segment, so a url that
  // grows another segment in front of it still resolves.
  function getStarlightEventId() {
    try {
      const path = window.location.pathname.replace(/\/+$/, "");
      const numeric = path.split("/").filter((s) => /^\d{2,}$/.test(s));
      if (numeric.length) return numeric[numeric.length - 1];

      // Some Tessitura builds carry it as a parameter instead. Deliberately
      // NOT any number in the query string: queueittoken is full of digits.
      const qs = new URLSearchParams(window.location.search);
      const fromQuery = qs.get("performanceId") || qs.get("performanceid");
      if (fromQuery && /^\d{2,}$/.test(fromQuery)) return fromQuery;

      return null;
    } catch (e) {
      console.log("[STAR] Error extracting event ID:", e.message);
      return null;
    }
  }

  // Shared with the other adapters — see event-info.js, which manifest.json
  // loads first.
  function getStarlightEventInfo() {
    if (!window.__eventInfo) {
      console.log("[STAR] event-info.js not loaded — no event name/date");
      return { name: null, date: null, venue: null };
    }
    return window.__eventInfo.read("STAR");
  }

  window.__starlightAdapter = {
    isStarlightSite,
    getEventId: getStarlightEventId,
    getEventInfo: getStarlightEventInfo,
  };

  if (isStarlightSite()) {
    console.log('[STAR] Starlight Theatre site detected, waiting for page load...');

    let attempts = 0;
    const MAX_ATTEMPTS = 40; // ~20s
    const checkReady = setInterval(() => {
      const eventId = getStarlightEventId();
      if (eventId) {
        clearInterval(checkReady);
        console.log(`[STAR] Event ID found: ${eventId}`);
        console.log(`[STAR] Page url: ${window.location.href}`);
        // The one number worth comparing by eye on a first capture: the
        // service worker logs the performanceId SYOS actually uses, and if it
        // is not this one the seats land under a key the dashboard never
        // looks up — silently.
        console.log(`[STAR] Seats will be stored under performanceId — check the ` +
          `worker's "SYOS: storing under" line still says ${eventId}`);
        window.postMessage({
          type: 'FIFA_TICKET_SCOUT_ADAPTER_READY',
          site: 'starlight',
          eventId: eventId,
        }, '*');
        return;
      }
      if (++attempts >= MAX_ATTEMPTS) {
        clearInterval(checkReady);
        console.log(`[STAR] No event ID resolved — url was: ${window.location.href}`);
        // Not a dead end: this is the shape /russell-dickerson has, and its
        // seats arrive from SYOS all the same. Say what actually produces them
        // rather than leaving a page that captures fine looking broken.
        console.log('[STAR] no performance number in this url — that is normal ' +
          'for this flow. Choose a date and open a price point: the seat map ' +
          'is not fetched until then, and the seats are stored under the ' +
          'performanceId SYOS reports. The dashboard finds them by the page ' +
          'slug instead, so no number here is needed.');
      }
    }, 500);
  }

})();
