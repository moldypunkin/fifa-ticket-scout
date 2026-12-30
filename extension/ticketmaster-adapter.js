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
  // Why the last failure is kept rather than returned: fetchFacets answers
  // null for every kind of failure and a dozen call sites rely on that, so the
  // reason rides alongside instead of changing the contract.
  let facetsFailure = null;

  // The HTTP status of the last failure, or null when none was ever received.
  // Kept apart from the sentence because the caller branches on it: a log that
  // speculates about a 404, and a candidate ranking that only makes sense when
  // the event genuinely is not in ISMDS, are both wrong to print after a 403.
  let facetsStatus = null;

  // Neither facets fetch could time out, so a request Ticketmaster never
  // answers left the scan running for the life of the tab -- the popup has no
  // way to tell that from a scan still working, so it showed "Scanning..." for
  // ever. 20s is well past the ~0.5s a healthy call takes and the ~2s the
  // largest seen here (1,590 places) took. At module scope because
  // followFacetPages fetches each further page and could hang just as easily.
  const FACETS_TIMEOUT_MS = 20000;

  function timedFetch(u, opts) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FACETS_TIMEOUT_MS);
    const merged = Object.assign({}, opts, { signal: controller.signal });
    return fetch(u, merged).then(
      (r) => { clearTimeout(timer); return r; },
      (e) => { clearTimeout(timer); throw e; }
    );
  }

  // A refusal is the browser declining to send or surface the request at all:
  // no response object ever exists, so there is no status. fetch reports that
  // as a TypeError. Matched by name as well as by instance because an abort is
  // a DOMException and must NOT be mistaken for one -- a timeout is ours, a
  // refusal is the browser's, and only the latter is worth retrying elsewhere.
  function isRefusal(e) {
    if (!e) return false;
    if (e.name === 'AbortError') return false;
    return e instanceof TypeError || e.name === 'TypeError';
  }

  // --- the service worker as a second route for a refused request -----------
  //
  // The facets call carries c-tmpt, TMPS-Correlation-Id and DNT, none of them
  // CORS-simple, so the browser preflights it, and it goes with credentials. A
  // preflight the edge declines fails in the page with no status to read --
  // which is what a Denver wild-card scan hit seconds after clearing a queue.
  //
  // The service worker is not subject to page CORS: the manifest already holds
  // host access to https://services.ticketmaster.com/*, so a fetch from there
  // is allowed outright and still carries the cookies for that origin. So when
  // the page is refused, ask the worker to make the same request. Either it
  // succeeds, or it comes back with the real HTTP status -- which turns a
  // failure nobody could diagnose into one that names itself.
  const workerPending = {};
  let workerSeq = 0;

  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    const d = event.data;
    if (!d || d.type !== 'FIFA_TICKET_SCOUT_BG_FETCH_RESULT') return;
    const waiting = workerPending[d.id];
    if (!waiting) return;
    delete workerPending[d.id];
    waiting(d.result || { ok: false, error: 'the service worker sent no result' });
  });

  function workerFacetsFetch(url, headers) {
    return new Promise((resolve) => {
      const id = `tmf-${Date.now()}-${workerSeq++}`;
      // Resolved, never rejected, and always exactly once: if the relay or the
      // worker goes quiet -- a worker shut down mid-scan does exactly that --
      // the scan must still end rather than wait for a reply that is not coming.
      const timer = setTimeout(() => {
        if (!workerPending[id]) return;
        delete workerPending[id];
        resolve({ ok: false, error: `the service worker did not answer within ` +
          `${FACETS_TIMEOUT_MS / 1000}s` });
      }, FACETS_TIMEOUT_MS);
      workerPending[id] = (result) => { clearTimeout(timer); resolve(result); };
      window.postMessage({
        type: 'FIFA_TICKET_SCOUT_BG_FETCH',
        id,
        url,
        // Referer and User-Agent are forbidden header names: fetch drops them
        // in the page and would drop them in the worker too. Sent on anyway so
        // the two requests stay textually identical and no one later "fixes" a
        // difference that was never there.
        headers,
      }, '*');
    });
  }

  // Every facets request goes through here -- the first page and each further
  // one -- so the fallback is not a special case that only the first request
  // gets. Answers { ok, status, body, via } and throws only what the caller
  // should classify (an abort).
  async function facetsRequest(url, headers) {
    // Before the fetch, not after: the response can arrive and the wrapper in
    // injected.js can run before this function resumes.
    ourFacetUrls.add(String(url));
    try {
      const r = await timedFetch(url, { method: 'GET', headers, credentials: 'include' });
      if (!r.ok) return { ok: false, status: r.status, body: null, via: 'page' };
      return { ok: true, status: r.status, body: await r.json(), via: 'page' };
    } catch (e) {
      if (!isRefusal(e)) throw e;
      console.log(`[TM] the page was refused (${e.message}) \u2014 retrying through the ` +
        `service worker, where page CORS does not apply`);
      const w = await workerFacetsFetch(url, headers);
      if (w.ok) {
        console.log(`[TM] the service worker got it: HTTP ${w.status}. The page request ` +
          `was blocked, not the event.`);
        return { ok: true, status: w.status, body: w.body, via: 'worker' };
      }
      if (w.status != null) {
        console.log(`[TM] the service worker reached Ticketmaster and it answered HTTP ` +
          `${w.status} \u2014 so the refusal in the page was hiding a real status.`);
        return { ok: false, status: w.status, body: null, via: 'worker' };
      }
      console.log(`[TM] the service worker could not reach it either: ${w.error}`);
      return { ok: false, status: null, body: null, via: 'worker', error: w.error };
    }
  }

  // Ticketmaster serves inventory from two hosts, but NOT two inventories.
  //
  // offeradapter mirrors services. Measured on the Chick-fil-A Peach Bowl
  // (0E006488D249FBEE) on 2026-12-30: primary answered 1362 facets and 1399
  // offers, offeradapter answered 1362 facets and 1399 offers, and the merged
  // body held 2798 embedded offers under 1399 DISTINCT offer ids -- exactly
  // half. The same 1399 offers, twice, even though offeradapter was asked
  // `q=and(available, inventorytypes:"resale")` in the page's own shape.
  //
  // It is also unnecessary. Our primary query is `q=available` with no
  // inventory-type filter and groups by `inventoryType`, so resale listings
  // already come back on services and always have -- that event's cheapest
  // offers carry `resale-listingVer-...` alternate ids. Across every event
  // tested the second host has not produced one seat primary did not have.
  //
  // So resale is `fallbackOnly`: asked only when primary leaves the scan with
  // nothing. That keeps the one case it was built for -- a primary that is
  // refused outright, as on the Denver wild-card placeholder -- without
  // sending a second preflighted credentialed request, and a duplicate of
  // every facet downstream, on every ordinary event.
  //
  // The query shape still belongs to the source, not to the pair, because the
  // two hosts do not publish the same dimensions.
  //
  // `by` is the part that matters. Our primary query groups by `section`.
  // offeradapter has no `section` dimension at all: all 289 resale facets
  // captured from the Denver wild-card placeholder on 2026-12-30 carried
  // exactly these keys --
  //
  //   accessibility areas attributes available description inventoryTypes
  //   offerTypes offers seating shapes ticketTypes count places placeGroups
  //
  // -- and the response's own _links.self echoed the grouping back with no
  // `section` in it. Asking that host for one is refused with a 403 rather
  // than answered empty, which is what days of "the event id must be wrong"
  // logging was actually looking at.
  //
  // Measured on the page, not reasoned about: our shape and the page's shape
  // three seconds apart inside one window, same credentials mode, no custom
  // headers on either -- ours refused, the page's 200 with 610 kB of listings.
  //
  // Dropping `section` costs nothing downstream. The background takes the
  // block from the decoded place id first (`parsed.section || facet.section`)
  // and every resale facet publishes places, so block, row and seat survive.
  //
  // `compress` and `embed=description` are omitted on resale only because the
  // page omits them. The server applies `compress=places` of its own accord
  // and says so in _links.self, and resale descriptions arrive as an opaque
  // id we never read. Neither was proven harmful; on a host that answers an
  // unrecognised token with 403, the shape observed working is the only safe
  // one to send.
  const FACET_SOURCES = [
    {
      label: 'primary',
      root: 'https://services.ticketmaster.com/api/ismds',
      q: 'available',
      channel: 'internal.ecommerce.consumer.desktop.web.browser.ticketmaster.us',
      by: 'section seating attributes available accessibility offer placeGroups inventoryType offerType area description',
      compress: 'places',
      embed: ['area', 'description', 'offer']
    },
    {
      label: 'resale',
      root: 'https://offeradapter.ticketmaster.com/api/ismds',
      q: 'and(available, inventorytypes:"resale")',
      channel: 'internal.mcommerce.consumer.mobile.web.browser.ticketmaster.us',
      by: 'shape tickettypes attributes available accessibility offer placeGroups inventoryType offerType description area listing seating',
      compress: null,
      embed: ['offer', 'area'],
      // Asked only when primary left the scan with nothing. See above.
      fallbackOnly: true
    }
  ];

  // The page's own copy of a facets response, kept by the fetch wrapper in
  // injected.js and used only when our own request is refused.
  //
  // An earlier version of this comment said offeradapter answers for ~60s
  // after page load and refuses afterwards, reading `meta.expires` as a door
  // closing on us. That was wrong twice over: those fields are cache
  // metadata, and the 200s behind the theory were console probes and the
  // ticket-selection view, not the event page fetching inventory on load.
  //
  // What the event page actually does: nothing. Eleven seconds of page life
  // before the Peach Bowl scan produced no facets request of its own, because
  // the seat map is not on that route. The page DOES fetch facets where the
  // map is loaded -- a page-initiated 200 for the resale shape was recorded on
  // Denver -- so this store still has a job, but it is a narrow one and it is
  // empty on an ordinary event page.
  //
  // Nothing is posted to the service worker from here. Passive capture in
  // injected.js stays off for Ticketmaster; this is a cache the scan reads,
  // not a second way in.
  const captured = Object.create(null);

  // Every facets URL this scan has asked for itself.
  //
  // The wrapper in injected.js fires for every ISMDS facets response in the
  // page, and the scan's own requests go through window.fetch like any other,
  // so without this the store filled up with echoes of our own traffic and
  // logged them as "the page's own". The Peach Bowl proved it: a capture line
  // 8ms after our primary answered, carrying our own 1362 facets, and on the
  // Music City Bowl a capture of 0 facets 1ms after our own empty answer.
  //
  // An echo is worse than nothing. When our request succeeds there is no
  // fallback to need; when it is refused there is no response to clone, so a
  // self-capturing store is empty exactly when it is wanted.
  //
  // Not cleared between scans: the URLs a scan builds are identical each time
  // (the correlation id travels as a header), so the set does not grow, and
  // clearing it would let a clone still resolving from the previous scan be
  // taken for the page's.
  const ourFacetUrls = new Set();

  function hostOf(u) {
    try { return new URL(u, location.href).host; } catch (e) { return null; }
  }

  // Called for every ISMDS facets response the page receives.
  function rememberFacets(url, body) {
    if (!body || !Array.isArray(body.facets) || !body.eventId) return;
    // Our own request coming back. Silently, because it happens on every
    // scan and a line per scan saying so is noise.
    if (ourFacetUrls.has(String(url))) return;
    const host = hostOf(url);
    if (!host) return;
    for (const src of FACET_SOURCES) {
      if (hostOf(src.root) !== host) continue;
      captured[src.label] = {
        eventId: String(body.eventId), data: body, at: Date.now()
      };
      console.log(`[TM] kept the page's own ${src.label} facets for ` +
        `${body.eventId} (${body.facets.length} facet(s)) — the scan will use ` +
        `this if Ticketmaster refuses it`);
      return;
    }
  }

  // The kept copy for this source, but only if it is about the event being
  // scanned. A capture from the previous event in the same tab would
  // otherwise be served as though it were this one.
  function captureFor(src, eventId) {
    const c = captured[src.label];
    if (!c || c.eventId !== String(eventId)) return null;
    const ageMs = Date.now() - c.at;
    return {
      data: c.data,
      ageMs,
      ageText: ageMs < 1500 ? 'a moment' : Math.round(ageMs / 1000) + 's'
    };
  }

  function facetsParamsFor(src) {
    // Built key by key rather than from an object literal so that primary
    // keeps the exact parameter order it has always sent, and so resale can
    // leave `compress` out entirely instead of sending it empty.
    const params = new URLSearchParams();
    params.set('by', src.by);
    params.set('show', 'places');
    params.set('q', src.q);
    if (src.compress) params.set('compress', src.compress);
    params.set('resaleChannelId', src.channel);
    params.set('apikey', 'b462oi7fic6pehcdkzony5bxhe');
    params.set('apisecret', 'pquzpfrfz7zd2ylvtz3w5dtyse');
    // `embed` repeats, one param per value. Passing an array to the
    // URLSearchParams constructor stringifies it to "area,description",
    // which the API does not accept.
    //
    // `offer` is what carries price. Without it the response still lists every
    // seat, but each facet only references an opaque offer id with nothing to
    // resolve it against — which is why an earlier capture came back priceless.
    for (const value of src.embed) params.append('embed', value);
    return params;
  }

  // One source, fully paged. Answers { ok, data } or { ok:false, status,
  // reason } — never throws, because one source failing must not stop the
  // other from being asked.
  async function fetchFacetsFrom(eventId, src, headers) {
    const params = facetsParamsFor(src);
    const url = `${src.root}/event/${eventId}/facets?${params}`;
    console.log(`[TM] Fetching ${src.label} facets from: ${url.substring(0, 100)}...`);
    try {
      const response = await facetsRequest(url, headers);

      if (!response.ok) {
        if (response.status != null) {
          console.log(`[TM] ${src.label} facets failed with status ${response.status} ` +
            `(via the ${response.via})`);
          return {
            ok: false,
            status: response.status,
            reason: `Ticketmaster answered the ${src.label} inventory request with HTTP ` +
              `${response.status}` + (response.status === 404
                ? ' — either the event id is wrong or the event is not served by ISMDS.'
                : '.') + (response.via === 'worker'
                ? ' The request had to go through the extension to get an answer at all.'
                : '')
          };
        }
        console.log(`[TM] ${src.label} facets unreachable by either route: ${response.error}`);
        return {
          ok: false,
          status: null,
          reason: 'Neither the page nor the extension could reach Ticketmaster\'s ' +
            `${src.label} inventory service. ` +
            (response.error || 'The request was refused with no status.')
        };
      }

      // ISMDS pages its facets. The first response carries `page` and a
      // `_links.next` when there is more, and taking only page one is how a
      // Nebraska resale event reported 1,739 seats while section 206 — sitting
      // on a later page — was missing from the dashboard entirely.
      return { ok: true, data: await followFacetPages(response.body, headers, params, src.root) };
    } catch (error) {
      // Why this is classified rather than just logged: the caller used to
      // report EVERY empty result as "may be a resale-only listing", which is
      // a guess about a 404. A TypeError here means the browser refused the
      // request before any response existed -- the facets call carries
      // `c-tmpt`, `TMPS-Correlation-Id` and `DNT`, none of them CORS-simple,
      // so it is preflighted, and it is sent with credentials. A preflight the
      // edge declines fails exactly like this, in a few hundred ms, with no
      // status to read. That is a different fault from an unknown event and
      // the person deserves to be told which one happened.
      if (error && error.name === 'AbortError') {
        console.log(`[TM] ${src.label} facets timed out after ${FACETS_TIMEOUT_MS}ms`);
        return {
          ok: false, status: null,
          reason: `Ticketmaster did not answer the ${src.label} inventory request within ` +
            `${FACETS_TIMEOUT_MS / 1000}s. It may be holding the connection after a queue.`
        };
      }
      if (isRefusal(error)) {
        // Reaching here now means BOTH routes were refused: facetsRequest
        // retries a refusal through the service worker before giving up.
        console.log(`[TM] ${src.label} facets refused at the network layer: ${error.message} ` +
          `(${error.name}) — no response was received, so there is no status to report. ` +
          `The request is preflighted (c-tmpt, TMPS-Correlation-Id, DNT) and sent with ` +
          `credentials.`);
        return {
          ok: false, status: null,
          reason: `The ${src.label} inventory request was refused before Ticketmaster ` +
            'answered it (no HTTP status), in the page and through the extension both. ' +
            'This is what a declined CORS preflight or an edge block looks like.'
        };
      }
      console.log(`[TM] ${src.label} facets error: ${error.message} (${error && error.name})`);
      return {
        ok: false, status: null,
        reason: `The ${src.label} inventory request failed: ${error && error.message}`
      };
    }
  }

  async function fetchTicketmasterFacets(eventId, token, correlationId) {
    facetsFailure = null;
    facetsStatus = null;

    const headers = {
      'c-tmpt': token || '1:DUMMY',
      'Referer': 'https://www.ticketmaster.com/',
      'User-Agent': navigator.userAgent,
      'TMPS-Correlation-Id': correlationId,
      'DNT': '1',
      'Accept': 'application/json',
      'Content-Type': 'application/json'
    };

    // Sequential, not parallel: the fallback source cannot be decided on until
    // the first has answered. It was sequential before that too -- two
    // preflighted credentialed requests fired at once is the shape of traffic
    // an edge throttles, and interleaved logs from two hosts are hard to read
    // when one of them is the one failing.
    const merged = { facets: [], _embedded: { offer: [] } };
    const failures = [];
    const skipped = [];
    let any = false;

    for (const src of FACET_SOURCES) {
      // A fallback source is asked only when the scan still holds nothing.
      // "Nothing" deliberately covers both a refusal and an answer with no
      // facets in it: either way there is no inventory to export, and either
      // way the other host is the only thing left to try. An event that
      // answered even one facet is not improved by a mirror of itself.
      if (src.fallbackOnly && merged.facets.length) {
        skipped.push(src.label);
        continue;
      }
      let res = await fetchFacetsFrom(eventId, src, headers);
      if (!res.ok) {
        // Stale truth beats no answer. The age is logged every time rather
        // than hidden behind a freshness cap, because a cap would throw away
        // the only inventory there is and report the event as empty.
        const kept = captureFor(src, eventId);
        if (kept) {
          console.log(`[TM] ${src.label} was refused ` +
            `(${res.status != null ? 'HTTP ' + res.status : 'no status'}) — ` +
            `using the copy the page itself fetched ${kept.ageText} ago`);
          res = { ok: true, data: kept.data, fromCapture: true, ageMs: kept.ageMs };
        }
      }
      if (!res.ok) {
        failures.push({ label: src.label, status: res.status, reason: res.reason });
        continue;
      }
      any = true;
      const data = res.data || {};
      const facets = Array.isArray(data.facets) ? data.facets : [];
      const offers = ((data._embedded || {}).offer) || [];
      merged.facets = merged.facets.concat(facets);
      merged._embedded.offer = merged._embedded.offer.concat(offers);
      console.log(`[TM] ${src.label}: ${facets.length} facet(s), ` +
        `${offers.length} offer(s)` +
        (res.fromCapture ? ` (from the page's copy, ${Math.round(res.ageMs / 1000)}s old)` : ''));
    }

    if (!any) {
      // Report the failure that actually reached Ticketmaster, if either did:
      // a status is evidence and a refusal is not, so a 403 from one host says
      // more than "could not connect" from the other.
      const told = failures.filter((f) => f.status != null);
      const chosen = told[0] || failures[0];
      if (chosen) {
        facetsStatus = chosen.status;
        facetsFailure = failures.length > 1
          ? failures.map((f) => f.reason).join(' ')
          : chosen.reason;
      }
      return null;
    }

    if (failures.length) {
      // One source answering is a complete scan of what that source holds, so
      // this is a note and not an error. Saying nothing would let a silently
      // halved result read as the whole event.
      console.log(`[TM] ${failures.map((f) => f.label).join(' and ')} returned nothing (` +
        `${failures.map((f) => f.status != null ? `HTTP ${f.status}` : 'no status').join(', ')}` +
        `) — the scan holds only what the other source published.`);
    }
    // A skipped source is not a gap in the scan and must not read as one: it
    // was not asked because there was nothing for it to add.
    if (skipped.length) {
      console.log(`[TM] ${skipped.join(' and ')} not asked — primary answered, and ` +
        `that host mirrors it rather than holding anything of its own`);
    }
    const asked = FACET_SOURCES.length - skipped.length;
    console.log(`[TM] facets merged: ${merged.facets.length} facet(s), ` +
      `${merged._embedded.offer.length} offer(s) across ${asked - failures.length}` +
      ` of ${asked} source(s) asked`);
    return merged;
  }


  // The href on a page link is relative to the ismds root and already carries
  // the query, but not always the credentials, so they are put back.
  //
  // `root` is passed in rather than hardcoded: a resale page-two link is
  // relative to offeradapter, and resolving it against services would send
  // page two of a resale scan to the host that just refused page one.
  function facetsNextUrl(data, root) {
    const links = data && data._links;
    const next = links && links.next;
    const href = !next ? null : (Array.isArray(next) ? (next[0] || {}).href : next.href);
    if (!href) return null;
    const base = root || 'https://services.ticketmaster.com/api/ismds';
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
  async function followFacetPages(first, headers, params, root) {
    if (!first) return first;
    const MAX_PAGES = 40;   // 40 x the page size is far beyond any real event
    let pages = 1;
    let next = facetsNextUrl(first, root);
    console.log(`[TM] facets ${facetsPageNote(first)}; ` +
      `${(first.facets || []).length} on this page` + (next ? ', more to follow' : ''));

    while (next && pages < MAX_PAGES) {
      let more;
      try {
        const res = await facetsRequest(next, headers);
        if (!res.ok) {
          console.log(`[TM] facets page ${pages + 1} failed with ` +
            (res.status != null ? `status ${res.status}` : `no status (${res.error})`) +
            ` — keeping the ${(first.facets || []).length} facet(s) already fetched`);
          break;
        }
        more = res.body;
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
      next = facetsNextUrl(more, root);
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
    rememberFacets,
    lastFacetsFailure: () => facetsFailure,
    lastFacetsStatus: () => facetsStatus,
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
