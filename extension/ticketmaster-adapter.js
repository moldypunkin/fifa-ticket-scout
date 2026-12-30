// Ticketmaster-specific adapter for FIFA Ticket Scout
// Handles API interception and data transformation for Ticketmaster

(function() {
  if (window.__ticketmasterAdapterLoaded) return;
  window.__ticketmasterAdapterLoaded = true;
  console.log("[FIFA Ticket Scout] Ticketmaster adapter loaded");

  // Detect if we're on Ticketmaster
  function isTicketmasterSite() {
    return window.location.hostname.includes('ticketmaster.com');
  }

  // Extract event ID from Ticketmaster URL or page data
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
  const TM_EVENT_ID = /\/event\/([A-Za-z0-9_-]{8,})/;

  // Account Manager (am.ticketmaster.com) is a white-label season-ticket and
  // resale portal with its own url shape and no /event/ segment at all:
  //   https://am.ticketmaster.com/mizzou/buy/ism/MjZQGjAxQVA=
  // The trailing token is base64 (it decodes to 8 opaque bytes, not a readable
  // id), so it is passed through verbatim rather than decoded.
  //
  // Anchored on /buy/<word>/ and gated to the am. host, so a normal
  // ticketmaster.com page cannot fall into it.
  const AM_EVENT_ID = /\/buy\/[a-z]+\/([A-Za-z0-9+=_%-]{6,})/i;

  function isAccountManager() {
    return /(^|\.)am\.ticketmaster\.com$/i.test(window.location.hostname);
  }

  // Said once per distinct message, not once per look. The watcher below now
  // runs for as long as the tab lives, so anything throwing in here would
  // print every 3 seconds forever -- and these lines are relayed into
  // Download Logs, where a flood evicts the entries that explain anything.
  let idErrorLogged = null;

  function getTicketmasterEventId() {
    try {
      // 1. The usual shape: /event/0F006482E69174BF
      const urlMatch = window.location.pathname.match(TM_EVENT_ID);
      if (urlMatch && urlMatch[1]) return urlMatch[1];

      // 1b. Account Manager, which has no /event/ segment.
      if (isAccountManager()) {
        // The url token is opaque and ISMDS 404s on it. injected.js watches
        // for /api/public/v2/events/<n>, whose hostEventId IS a Ticketmaster
        // id, and parks it here. Prefer it when present.
        if (window.__amHostEventId) return window.__amHostEventId;
        const am = window.location.pathname.match(AM_EVENT_ID);
        if (am && am[1]) return decodeURIComponent(am[1]);
      }

      // 2. Query string. Some flows (resale, VVS, affiliate links) land on a
      //    path with no /event/ segment and carry the id as a parameter.
      const qs = new URLSearchParams(window.location.search);
      for (const key of ["eventId", "event_id", "eventid", "id", "event"]) {
        const value = qs.get(key);
        if (value && /^[A-Za-z0-9_-]{8,}$/.test(value)) return value;
      }

      // 3. The canonical link and og:url point at the real event page even when
      //    the address bar does not.
      const canonical = document.querySelector('link[rel="canonical"]');
      const og = document.querySelector('meta[property="og:url"]');
      for (const href of [canonical && canonical.href, og && og.content]) {
        if (!href) continue;
        const m = String(href).match(TM_EVENT_ID);
        if (m) return m[1];
      }

      // 4. JSON-LD, which carries the event's own url.
      for (const el of document.querySelectorAll('script[type="application/ld+json"]')) {
        let parsed;
        try { parsed = JSON.parse(el.textContent); } catch (e) { continue; }
        const nodes = [].concat(parsed && parsed["@graph"] ? parsed["@graph"] : parsed || []);
        for (const node of nodes) {
          const url = node && (node.url || (node.offers && node.offers.url));
          if (typeof url !== "string") continue;
          const m = url.match(TM_EVENT_ID);
          if (m) return m[1];
        }
      }

      // 5. The original meta-tag fallback.
      const meta = document.querySelector('meta[property="eventid"]');
      if (meta?.content) return meta.content;

      return null;
    } catch (e) {
      if (idErrorLogged !== e.message) {
        idErrorLogged = e.message;
        console.log("[TM] Error extracting event ID:", e.message);
      }
      return null;
    }
  }

  // Extract c-tmpt token from page/cookies
  function getTicketmasterToken() {
    try {
      // Check cookies for tmpt token
      const cookies = document.cookie.split(';');
      for (const cookie of cookies) {
        if (cookie.includes('tmpt=')) {
          const match = cookie.match(/tmpt=([^;]+)/);
          if (match) return match[1].trim();
        }
      }
      
      // Check if it's stored in localStorage or window object
      if (window.__tmpt) return window.__tmpt;
      if (localStorage.getItem('tmpt')) return localStorage.getItem('tmpt');
      
      return null;
    } catch (e) {
      console.log("[TM] Error extracting token:", e.message);
      return null;
    }
  }

  // ─── Event name / date ──────────────────────────────────────────────────
  // The facets endpoint returns seats and prices only — no event identity, so
  // it comes off the page. Shared with the SeatGeek adapter via event-info.js,
  // which manifest.json loads first.
  function getTicketmasterEventInfo() {
    if (!window.__eventInfo) {
      console.log("[TM] event-info.js not loaded — no event name/date");
      return { name: null, date: null, venue: null };
    }
    return window.__eventInfo.read("TM");
  }

  // Generate unique correlation ID for each request
  function generateCorrelationId() {
    return `${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
  }

  // Main facets API request for Ticketmaster
  async function fetchTicketmasterFacets(eventId, token, correlationId) {
    const baseUrl = 'https://services.ticketmaster.com/api/ismds/event';
    const params = new URLSearchParams({
      by: 'section seating attributes available accessibility offer placeGroups inventoryType offerType area description',
      show: 'places',
      q: 'available',
      compress: 'places',
      resaleChannelId: 'internal.ecommerce.consumer.desktop.web.browser.ticketmaster.us',
      apikey: 'b462oi7fic6pehcdkzony5bxhe',
      apisecret: 'pquzpfrfz7zd2ylvtz3w5dtyse'
    });
    // `embed` repeats, one param per value. Passing an array to the
    // URLSearchParams constructor stringifies it to "area,description",
    // which the API does not accept.
    //
    // `offer` is what carries price. Without it the response still lists every
    // seat, but each facet only references an opaque offer id with nothing to
    // resolve it against — which is why an earlier capture came back priceless.
    params.append('embed', 'area');
    params.append('embed', 'description');
    params.append('embed', 'offer');

    const headers = {
      'c-tmpt': token || '1:DUMMY',
      'Referer': 'https://www.ticketmaster.com/',
      'User-Agent': navigator.userAgent,
      'TMPS-Correlation-Id': correlationId,
      'DNT': '1',
      'Accept': 'application/json',
      'Content-Type': 'application/json'
    };

    try {
      const url = `${baseUrl}/${eventId}/facets?${params}`;
      console.log(`[TM] Fetching facets from: ${url.substring(0, 100)}...`);
      
      const response = await fetch(url, {
        method: 'GET',
        headers,
        credentials: 'include'
      });

      if (!response.ok) {
        console.log(`[TM] Facets request failed with status ${response.status}`);
        return null;
      }

      const data = await response.json();

      // ISMDS pages its facets. The first response carries `page` and a
      // `_links.next` when there is more, and taking only page one is how a
      // Nebraska resale event reported 1,739 seats while section 206 — sitting
      // on a later page — was missing from the dashboard entirely.
      return await followFacetPages(data, headers, params);
    } catch (error) {
      console.log(`[TM] Facets fetch error: ${error.message}`);
      return null;
    }
  }

  // The href on a page link is relative to the ismds root and already carries
  // the query, but not always the credentials, so they are put back.
  function facetsNextUrl(data) {
    const links = data && data._links;
    const next = links && links.next;
    const href = !next ? null : (Array.isArray(next) ? (next[0] || {}).href : next.href);
    if (!href) return null;
    const base = 'https://services.ticketmaster.com/api/ismds';
    const url = href.indexOf('http') === 0 ? href : base + href;
    if (url.indexOf('apikey=') !== -1) return url;
    return url + (url.indexOf('?') === -1 ? '?' : '&') +
      'apikey=b462oi7fic6pehcdkzony5bxhe&apisecret=pquzpfrfz7zd2ylvtz3w5dtyse';
  }

  function facetsPageNote(data) {
    const page = data && data.page;
    if (!page) return 'no page block';
    return `page ${page.number != null ? page.number : '?'} of ` +
      `${page.totalPages != null ? page.totalPages : '?'}, ` +
      `${page.totalElements != null ? page.totalElements : '?'} facet(s) in total`;
  }

  // Walk the pages and fold them into the first response, so everything
  // downstream still sees one body with one facets array.
  async function followFacetPages(first, headers, params) {
    if (!first) return first;
    const MAX_PAGES = 40;   // 40 x the page size is far beyond any real event
    let pages = 1;
    let next = facetsNextUrl(first);
    console.log(`[TM] facets ${facetsPageNote(first)}; ` +
      `${(first.facets || []).length} on this page` + (next ? ', more to follow' : ''));

    while (next && pages < MAX_PAGES) {
      let more;
      try {
        const res = await fetch(next, { method: 'GET', headers, credentials: 'include' });
        if (!res.ok) {
          console.log(`[TM] facets page ${pages + 1} failed with status ${res.status} — ` +
            `keeping the ${(first.facets || []).length} facet(s) already fetched`);
          break;
        }
        more = await res.json();
      } catch (e) {
        console.log(`[TM] facets page ${pages + 1} errored: ${e.message} — keeping what is already fetched`);
        break;
      }
      pages++;
      if (Array.isArray(more.facets)) {
        first.facets = (first.facets || []).concat(more.facets);
      }
      // The offers are what carry price; a facet whose offer stayed on another
      // page would be stored priceless.
      if (more._embedded && Array.isArray(more._embedded.offer)) {
        first._embedded = first._embedded || {};
        first._embedded.offer = (first._embedded.offer || []).concat(more._embedded.offer);
      }
      next = facetsNextUrl(more);
    }

    if (pages > 1) {
      console.log(`[TM] facets: followed ${pages} pages, ` +
        `${(first.facets || []).length} facet(s) and ` +
        `${((first._embedded || {}).offer || []).length} offer(s) in total`);
    }
    if (next && pages >= MAX_PAGES) {
      console.log(`[TM] facets: stopped at ${MAX_PAGES} pages with more still listed — ` +
        `raise MAX_PAGES if an event is genuinely this large`);
    }
    return first;
  }

  // Parse Ticketmaster facets response into seat data
  function parseTicketmasterSeats(facetsData) {
    if (!facetsData || !facetsData.facets) {
      console.log('[TM] No facets data in response');
      return [];
    }

    const seats = [];
    
    try {
      // Ticketmaster returns facets grouped by section
      for (const facet of facetsData.facets) {
        if (facet.name !== 'seating') continue;
        
        // Each facet has values which represent sections/areas
        for (const value of facet.values || []) {
          const section = value.id || value.name;
          const count = value.count || 0;
          const price = value.minPrice || value.price;
          
          // Store as a seat entry for display
          seats.push({
            section: section,
            price: price,
            count: count,
            row: 'N/A', // Ticketmaster doesn't always expose row in facets
            seat: 'N/A',
            location: `${section} (${count} seats)`,
            raw: value
          });
        }
      }
    } catch (error) {
      console.log(`[TM] Error parsing facets: ${error.message}`);
    }

    return seats;
  }

  // Intercept Ticketmaster API responses
  window.__ticketmasterAdapter = {
    isTicketmasterSite,
    isAccountManager,
    getEventId: getTicketmasterEventId,
    getEventInfo: getTicketmasterEventInfo,
    getToken: getTicketmasterToken,
    fetchFacets: fetchTicketmasterFacets,
    parseSeats: parseTicketmasterSeats,
    generateCorrelationId
  };

  // Announce readiness once the event id is resolvable.
  //
  // This adapter is injected on every ticketmaster.com page, most of which are
  // not event pages — so the poll must give up rather than run forever.
  if (isTicketmasterSite()) {
    console.log('[TM] Ticketmaster site detected, waiting for page load...');

    // The search has to OUTLIVE A QUEUE.
    //
    // This was 40 attempts at 500ms and then clearInterval: twenty seconds,
    // once, for good. A Ticketmaster queue holds you far longer than that, on
    // a page carrying no event id, and the release into the seatmap is a
    // client-side navigation — no new document, so no fresh injection of this
    // script. The adapter had already logged "adapter idle" and stopped before
    // the page that HAS the id ever appeared, so the one component able to
    // read it off the DOM was dead on arrival.
    //
    // Now: poll fast for the first 20s exactly as before, then slow down and
    // keep going for as long as the tab lives, and start the fast window over
    // whenever the url changes. The cost of the slow phase is one regex on
    // location.pathname plus, at most, a querySelectorAll over the page's
    // ld+json blocks every 3 seconds.
    const FAST_MS = 500;
    const SLOW_MS = 3000;
    const FAST_ATTEMPTS = 40; // ~20s, the budget the one-shot poll had

    let attempts = 0;
    let announced = null;
    let lastUrl = window.location.href;
    let idleLogged = false;
    let timer = null;

    function announce(eventId, why) {
      announced = eventId;
      // The url too: an id that looks plausible but is truncated, or came
      // from the wrong source, is otherwise indistinguishable from a good one
      // until the facets request 404s.
      console.log(`[TM] Event ID found: ${eventId} (${eventId.length} chars) ` +
        `from ${window.location.href}${why ? ' — ' + why : ''}`);

      // Notify content script that adapter is ready. This is also the ONLY
      // route by which the id reaches the popup when the url does not carry
      // it: the popup parses the tab address and cannot read this page.
      window.postMessage({
        type: 'FIFA_TICKET_SCOUT_ADAPTER_READY',
        site: 'ticketmaster',
        eventId: eventId,
        url: window.location.href
      }, '*');
    }

    function tick() {
      // A client-side navigation is the queue's exit, and it is also the only
      // signal that this is now a different event. Restart the fast window so
      // the new page gets the same 20s of attention the first one got.
      if (window.location.href !== lastUrl) {
        const from = lastUrl;
        lastUrl = window.location.href;
        attempts = 0;
        idleLogged = false;
        schedule(FAST_MS);
        console.log(`[TM] url changed, looking again: ${from} -> ${lastUrl}`);
      }

      const eventId = getTicketmasterEventId();
      if (eventId && eventId !== announced) {
        announce(eventId, announced ? 'replaces ' + announced : null);
        // Keep watching rather than returning: one tab can go event -> queue
        // -> seatmap -> another event without ever reloading.
      }

      attempts++;
      if (attempts === FAST_ATTEMPTS && !announced && !idleLogged) {
        idleLogged = true;
        // Every other adapter logs the url it failed on; this one did not,
        // which left "adapter idle" with nothing to act on. It no longer says
        // "idle", because it is not: it keeps looking, just less often.
        console.log('[TM] No event ID after 20s — still watching every ' +
          (SLOW_MS / 1000) + 's (a queue lands here). Url was: ' +
          window.location.href);
        const canonical = document.querySelector('link[rel="canonical"]');
        if (canonical) console.log('[TM] canonical link: ' + canonical.href);
      }
      if (attempts === FAST_ATTEMPTS) schedule(SLOW_MS);
    }

    function schedule(ms) {
      if (timer) clearInterval(timer);
      timer = setInterval(tick, ms);
    }

    schedule(FAST_MS);
    // Cheaper and quicker than waiting for the next tick on a Back/Forward.
    window.addEventListener('popstate', () => tick());
  }

})();
