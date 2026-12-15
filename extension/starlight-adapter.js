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
// /earthwindfire is the same shape and showed what that flow looks like on
// screen. The page is headed "Choose Your Seat" with the performance date
// ("June 8, 2027 8:00PM") beside a "View Seat Map" button, and below it
// "Available Sections" as radio buttons — VIP 1 $527.50, VIP 2 $377.50,
// VIP 3 $285.75 — with "Choose an available section to see ticket options".
// A seat-map thumbnail sits to the right carrying a six-price legend:
// $30.50, $49.50, $60.50, $96.00, $139.50, $169.50.
//
// "View Seat Map" here opens a flat PICTURE: the thumbnail enlarged, with the
// price legend and nothing clickable on it. A capture taken straight after
// pressing it saw 23 responses, of which the only one addressed to the venue
// was that Imperva path again. So this production is non-reserved — there is
// no seat list behind it and no /api/syos/ call to miss. That is the opposite
// of /russell-dickerson, whose map IS interactive and answered with 715 seats
// on one screen, from a url of exactly the same shape.
//
// Which means the button is the test, and the url cannot tell you: Starlight
// sells both kinds and both live at /<slug> with no number. Reserved →
// capture SYOS. Non-reserved → nothing is ever requested, and whatever can be
// known is in the document.
//
// One trap in reading that document: "Available Sections" listed three VIP
// items (VIP 1 $527.50, VIP 2 $377.50, VIP 3 $285.75) while the legend beside
// it priced six zones ($30.50 to $169.50). A parser that reports the radio
// list as the inventory would publish the three dearest items as though they
// were the whole event. Whether the other six are sold out or sold through
// another control is NOT established — do not assume which.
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
        // Name the control, not a paraphrase of it. "Open a price point" sent
        // four captures of /earthwindfire in a row that never pressed the one
        // button that fetches anything: the page shows "Choose Your Seat" with
        // a server-rendered package list, and the map sits behind "View Seat
        // Map". Nothing reaches SYOS until that is pressed, so every capture
        // read as "this page has no API" when it had not been asked for one.
        // Two different productions sit behind identical-looking urls, and the
        // "View Seat Map" button is what tells them apart. Promising that SYOS
        // answers is wrong for half of them.
        console.log('[STAR] no performance number in this url — that is normal for ' +
          'this flow, and the number is not needed: the dashboard matches on ' +
          'the page slug. Press "View Seat Map" to find out which kind of ' +
          'production this is.');
        console.log('[STAR]   • an interactive map you can click = reserved seating. ' +
          'SYOS is called as it opens and the seats are captured, stored ' +
          'under the performanceId it reports. One screen is fetched per ' +
          'zone you open, so open each zone for full coverage.');
        console.log('[STAR]   • a flat picture with a price legend and nothing ' +
          'clickable = non-reserved. There is no seat inventory to capture ' +
          'at all; the sections and prices are rendered into the document ' +
          'and read from there instead.');
        // The capture summary has stopped reporting by the time anyone has
        // finished clicking, so telling them to click without telling them how
        // to see the result leaves the next capture as blind as this one.
        console.log('[STAR] __fifaCaptureDump() prints what the page has fetched ' +
          'since, which is the only way to tell "nothing was requested" from ' +
          '"something was requested and not matched". __fifaPageScan() prints ' +
          'what is on screen and which elements hold it, for when the answer ' +
          'is that nothing was requested.');
      }
    }, 500);
  }

})();
