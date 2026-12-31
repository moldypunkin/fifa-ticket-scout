# Changelog

All notable changes to FIFA Ticket Scout are documented here. Timestamps are in Eastern Time (ET).

---

## December 31, 2026 — v3.12.0

### Reads the AI Pricer's Events List For TicketPortal's Pricing Checks

TicketPortal's new Reports → Pricing checks keeps a due list of events whose prices need a look. Its
**Fetch list** button opens platform.anytickets.tech's events page with a `#ts-pricing` marker, and the new
`pricing-read.js` reads the table there: the site's own event id from each row, every column found by its
header (so hidden or moved columns do not shift values), and the exact last-sale time from the cell's hover
text rather than "1h ago". If the site splits the list into pages, the reader fetches the rest. The rows go
to the background, which passes them only to the portal's tab; the portal checks the count against the
site's own "Showing 1–30 of 30" before saving anything.

It reads only: no click, no form, no tab opened (the portal opens and closes the page), nothing stored. Pages
on the site without the marker are untouched. Adds one host permission, `https://platform.anytickets.tech/*`.
`tests/pricing-read-check.js` holds all of it.

---

## December 30, 2026 — v3.11.8

### A Refused Ticketmaster Scan Sat On "Scanning..." Forever

Pressing Scan Tickets on an event Ticketmaster would not answer for left the popup on "Scanning..." at
`NaN%` until the tab was closed. `updateScanProgress` had a branch for `scanning` and one for `done` and
none at all for `error`, so a scan that failed never reported anything: the percentage was computed from a
count that never arrived, and the button stayed disabled. The empty state now says "Scan failed", carries
the reason, re-enables the button and offers "Try Again".

The scan path also posted `status: "complete"` where every consumer in the extension tests for `"done"`.
The popup now accepts both. That mismatch is still on the wire for the background's Supabase sync, which
has therefore never fired for a Ticketmaster scan; it is noted here rather than fixed, because changing what
goes on the wire touches every other adapter.

### The Inventory Request Was Refused And The Log Blamed The Event Id

Neither facets request had a timeout, so a request that never came back held the scan open indefinitely.
Both now abort after 20 seconds.

When a request *was* refused, the page saw only `Failed to fetch` — a 403 carrying no
`Access-Control-Allow-Origin` is indistinguishable from a network failure in the page — and
the scout reported "it may be a resale-only listing, which is served by a different system." That sentence
was a guess printed unconditionally, and it sent two rounds of debugging after a problem that did not exist.
A refusal is now retried through the service worker, where host permissions apply and page CORS does not, so
the real status is recovered and reported: "Ticketmaster answered the inventory request with HTTP 403." The
404 guess and the candidate ranking are printed only when the status actually could be a wrong id.

### Ticketmaster Was Asked For A Dimension One Of Its Hosts Does Not Have

Ticketmaster serves inventory from `services.ticketmaster.com` and `offeradapter.ticketmaster.com`, and the
two do not publish the same dimensions. `offeradapter` has no `section` dimension at all, and asking it for
one is answered with a 403 rather than an empty result. The query shape now belongs to the source rather
than being shared: primary groups by `section`, the resale host gets the shape the page itself sends,
verified against a 610 kB response captured on the page. Dropping `section` costs nothing, because the
background already takes the block from the decoded place id before it looks at `facet.section`.

### And That Second Host Turned Out To Be A Copy Of The First

The merge asked both hosts on every scan. On the Chick-fil-A Peach Bowl both answered 1362 facets and 1399
offers, and the merged body held 2798 embedded offers under 1399 **distinct** offer ids —
exactly half. The same offers, twice, despite `offeradapter` being asked only for resale inventory. It is
also unnecessary: the primary query filters on nothing but availability and groups by `inventoryType`, so
resale listings have always come back on `services`. Across every event tested the second host produced no
seat the first did not have.

It is now a fallback, asked only when primary leaves the scan with nothing — whether that is
a refusal or a 200 with no facets in it. That keeps the one case it was built for, a primary refused
outright, without sending a second preflighted credentialed request and a duplicate of every facet on every
ordinary event. Seat counts were never wrong, because duplicates collapsed on the place id, but every
per-facet figure in the log was doubled.

### The Fallback Cache Was Keeping Its Own Echo

Where Ticketmaster loads a seat map the page fetches facets itself, and the scout keeps the last such
response to fall back on. The fetch wrapper that feeds the store fires for every ISMDS response in the page
— including the scan's own, which go through `window.fetch` like any other. So the store
filled with echoes of our own traffic and logged them as "the page's own": a capture 8ms after our primary
answered carrying our own 1362 facets, and on another event a capture of 0 facets 1ms after our own empty
answer. An echo is worse than nothing, because a request that succeeded needs no fallback and one that was
refused leaves no response to clone. The scan now records every URL it asks for and the store ignores them.

---

## December 30, 2026 — v3.11.7

### Getting Past A Ticketmaster Queue Left The Seat Map Unscanned

A queue sends the buyer to `queue.ticketmaster.com`, holds them there for as long as it likes, and then hands
them to the event page without reloading the tab. Both halves of the scout were defeated by that.

The adapter looked for the event id forty times at half-second intervals and then called `clearInterval` —
twenty seconds, once, permanently. Every queue is longer than twenty seconds, so by the time the seat map
arrived the only thing watching for it had already given up and logged itself idle. It now keeps that same
fast twenty-second window, then slows to one look every three seconds and keeps watching for as long as the
tab is open, restarting the fast window whenever the address changes. It also listens for `popstate`, because
the hand-off is a client-side navigation and no page load ever happens.

The second half is why the popup stayed blank even when the adapter did find the event. The adapter announced
it with a `FIFA_TICKET_SCOUT_ADAPTER_READY` message that **nothing in the extension listened for** — ten
adapters have been posting it into the void. Meanwhile the popup resolved the event only from the tab's
address, while the adapter resolves it five ways, including from the page's own canonical link, `og:url`,
JSON-LD and meta tags. On a page whose id lives only in the markup the scan ran and the popup refused to admit
the page existed. That message is now relayed through to the service worker, kept per tab in
`chrome.storage.session` so it survives the worker being shut down mid-queue, and offered to the popup as a
fallback — the address is still tried first, and the stored id is used only when its site and its host both
match the tab, so a stale entry cannot resurrect the previous event in a reused tab.

Repeated identical errors from the id lookup are now logged once rather than on every pass. With the watcher
no longer stopping, a throw would otherwise have printed every three seconds for the life of the tab and
flushed everything useful out of Download Logs.

Two lines in the log say which path carried a scan: `[TM] url changed, looking again` when the hand-off was
noticed, and `event id came from the page, not the url` when the fallback was what found it.

---

## December 30, 2026 — v3.11.6

### A Ticketmaster GA Floor Read As The Most Expensive Seat In It

Calvin Harris at Ariat Arena published its GA floor the way Ticketmaster publishes every general-admission
section: as ONE listing with a count and no seat numbers — `count: 150` — carrying 68 separate resale offers
priced anywhere between $666.61 and $1,788.75. The parser stored that as a single record priced at the dearest
of the 68, so the dashboard read `GAFLR 150 $1,788.75`: the one price in the section nobody could buy at, with
67 cheaper listings sitting underneath it. Buying from the site quoted far less, which is how it was spotted.

A section published as a count now stores the **cheapest** of its offers as the price, plus both ends of the
range beside it. The block table shows the span — `$666.61` and `$1,788.75` — instead of printing one figure
in both the cheapest and the dearest column and calling it each.

The choice of end matters because the CSV carries one price per row and that is the figure TicketPortal
receives. The top of the range is unreachable while cheaper listings are open; the bottom is at least a real
listing someone can buy.

Sections that publish their actual seat numbers are unchanged. Each of those records is one seat sold at one
price, so there is no range to carry, and the existing rule — the dearest offer wins, because those are all-in
figures for the same seat — still decides it. The scan log now says which end each kind of listing took rather
than claiming the dearest is always used.

### Best Value Says When A Price Is Only The Cheapest Of Many

A GA line scored off the cheapest of 68 listings ranks better than it deserves, so any line carrying a spread
now reads `cheapest of a section running to $1,788.75`. The block table already showed the range, but nobody
buys from the block table.

### The 150 Was Never Ours

Worth recording, because the first suspicion was another clamp like the one removed in v3.7.0: it was not. The
`Ticketmaster unplaced counts (as published, largest first): GAFLR×150` line printed Ticketmaster's own
`count` field untouched. Nothing in the extension caps a section's size. Only the price was wrong.

### Tests

`tm-ga-range-check` — 22 checks on a GA facet carrying offers at different prices: that it is priced from the
cheapest rather than the dearest, that both ends survive on the record and on every row it expands to, that a
VIP package sets neither end, that offers which agree report no range, that facets publishing real seat places
keep the dearest-offer rule and carry no range at all, that Best Value flags the spread and flat inventory does
not, and that the block table reports both ends. Reverting the fix fails nine of them.

---

## December 18, 2026 — v3.11.5

### Accessible Seats Are Hidden In The Popup, Not Just The File

Wheelchair, ADA, handicapped and companion seats have been left out of the exported CSV since v3.8.0, but the
popup went on showing and counting them. The Seats figure on the dashboard and the row count of the file
exported from that same screen disagreed on every event that had any, and neither number was wrong, which is
the worst kind of disagreement to debug.

They are now dropped from the popup too — the stats bar, the category tabs, the Best Value list and the block
table — and a line under the stats reads `N accessible seats not shown`, so a count that looks short is
explained rather than reading as a broken capture. It is the screen's version of the file's
`# Accessible Excluded: N` header.

Dropped in ONE place per screen, before anything is drawn, which is what stops the panels from contradicting
each other. The Best Value tab needed its own: it reads storage directly rather than through the dashboard, and
a wheelchair seat priced below the section around it scores as the find of the event.

The seats are still captured and still stored. Only what is shown and what is written changed.

### Companion Seats Were Never Actually Excluded

v3.8.0 said companion seats were left out of the export. The pattern it used never had the word in it, so a
seat labelled only "Companion", with no ADA or wheelchair wording beside it, went into the file. It is in the
pattern now.

It is the one term that can match something innocent — an AXS perk reading "companion pass" would drop a
standard seat. If sellable inventory ever goes missing, the `# Accessible Excluded` count is where it went.

### AXS: Accessible Resale Seats Were Written As Ordinary Ones

On the Veritix resale flow `seatType` is the only field that names accessible seating, and it is deliberately
kept out of a seat's attributes there, where every listing would otherwise read "FLASHSEATS". The accessible
test only read `statusCodeLabel`. So a resale seat whose `seatType` was WHEELCHAIR or COMPANION carried nothing
any filter downstream could see — not in its status, not its attributes, not its section — and went into the
export as a standard seat.

Both AXS parsers now test through the export's own definition of accessible, so the parser, the dashboard and
the file cannot drift apart on what counts. That also removed a false positive: the old test was `/ADA/i`,
which matches "CANADA".

### The Capture Ranking Was Blind To XHR

When a capture pattern matched nothing, the ranking that answers "then what DID the page fetch?" was fed only
from the `fetch` hook. Any site loading its inventory over XMLHttpRequest could therefore only ever be told
about whatever `fetch` happened to load, which on those pages is advertising and analytics. Both hooks now rank
through one gate.

Two things were hiding the evidence alongside it. The 2,000-character floor was applied when recording rather
than when reporting, so a small payload was discarded before anyone could ask about it — on one live page that
threw away 26 of 27 responses. And the automatic summary stops after two reports, both inside about 25 seconds
of load, before the user has clicked anything, so a flow that only fetches after a click could not be diagnosed
at all. `__fifaCaptureDump()` prints the same thing on demand, with no floor.

Two read-the-page diagnostics for when there is no response to read: `__fifaPageScan()` (prices, headings,
availability wording, embedded JSON) and `__fifaTnewScan()` (Tessitura's `tn-` markup and its option lists,
which serves Ruth Eckerd as well as Starlight).

### Tests

- `accessible-check` — one shared definition of what counts as accessible, and that the popup drops them once
  per screen before anything draws.
- `axs-veritix-check` — an accessible resale seat is recognised from its `seatType` alone.
- `capture-count-check` — the ranking covers XHR as well as fetch, a response under the floor is still
  recorded, and the ranking can be asked for after the summary has stopped.
- 58 suites.

---

## December 7, 2026 — v3.11.4

### AXS: Large Shows Were Read And Never Saved

Hot Wheels Stunt Show at Pechanga Arena logged "7948 seats" and then "no listings were captured". Chrome allows an extension 10MB and Ticket Scout was holding 20 events, 10.04MB in all, so the save was refused, and nothing reported it.

**The clean-up never ran on AXS.** It only looked at events that were not stored yet, and AXS's price payload stores the event before its seats arrive. It now runs either way, and counts seats as well as events: the newest 8 events, and at most 20,000 seats besides the event being saved.

**One very large event cannot hit the limit by itself** now that the `unlimitedStorage` permission is requested. A save that still fails says so in the log.

### AXS: Exports Carry The Show's Date And Time

Every AXS shop-page export said `# Date: Unknown`, although the page sends it. It is now read from there when the page sells exactly one event.

---

## December 7, 2026 — v3.11.3

### AXS: An Auto-Pull Refreshes An Expired Page Itself

AXS often opens on "Sorry, Your Session Expired" and only loads its seat map after its REFRESH button, so a TicketPortal pull of an AXS event waited two minutes and gave up unless somebody was there to click.

**The button, not a reload.** Reloading the address brought the same expired session back; the page's own button starts a new one. The auto-pull presses it once, and only when the page says the session expired and shows exactly one visible button labelled "Refresh". A page that says nothing and sends no seats for 15 seconds gets one plain reload instead.

**Never twice.** The address can still carry `#ts-auto`, so the refreshed page arms again; the existing job is kept rather than replaced, because a new one would forget what it had already done and repeat it for ever.

**A waiting room or a person check is left alone.** Reloading can lose a place in line, and a check is for the person to answer.

---

## December 4, 2026 — v3.11.1

### Starlight: Seats That Were Captured, Stored And Invisible

Some Starlight productions have no performance number in their url. `/gruffalo/5426` has one; `/russell-dickerson` never does — you choose a date, the seat map loads, and the url does not change. SYOS still keys its seats on the `performanceId` it reports, so a live capture of that page stored 715 seats under `starlight:5657` while the dashboard, which looks up the number in the address bar, found nothing. Captured, stored, and invisible, with nothing logged as wrong. The same shape as the AXS shop-page bug in v3.10.1.

**The page was never the problem.** It serves `/api/syos/` normally — `GetInitData` with 7 price zones ($56.25–$337.75) and 10 screens, `GetSeatList` with 715 of 777 seats available on one screen. The seat map is simply not fetched until a date is chosen and a price point opened, so three earlier captures of that url read as "not SYOS" purely because nobody had clicked that far. A DOM price scanner built on that wrong conclusion has been removed, along with the comment asserting it.

**Two ways in, so the lookup does not depend on one field.** The worker stamps the page's slug beside the seats, taken from the TAB's url rather than the frame's so both sides read the same string; the popup matches on it, newest first, because one production slug can sell several performances. And where no slug is stamped, the stored event name is slugified instead — `Russell Dickerson` against `russell-dickerson`. That second path needs no stored field, which is what makes seats captured BEFORE this release findable rather than orphaned until the map is opened again.

A url with no number is also a recognised event page now. Previously it matched no branch and fell through to "show the first cached game" — another venue's seats under Starlight's branding, which is worse than an empty state.

### The Capture Summary Accused A Pattern That Was Working

```
[STAR] capture: 22 responses seen, 1 matched ["/api/syos/"], 0 parsed as JSON,
       0 not JSON, 0 sent to the service worker
[STAR] matched but nothing was sent — the response was not JSON, so the
       endpoint pattern is catching the wrong request.
```

Fifteen seconds earlier the same log said `captured /api/syos/GetInitData`. Both cannot be true. XHR responses were counted inside `send()`, so a request that had merely been ISSUED counted as matched, while the parse and the parsed/sent counters run on the `load` event — and `GetSeatList` is slow enough to land in that gap. The fetch hook never had the bug because it counts after the response resolves.

Counting now happens when the response arrives. `error`, `abort` and `timeout` count as seen but NOT matched, because "matched" has to mean what the summary says it means. The accusation still fires when a matched response genuinely is not JSON — a pattern catching an HTML queue page is a real fault that looks identical from outside. One response also produces exactly one capture now, however many times the event fires; a page can dispatch a synthetic `load` on its own XHR.

`capture-count-check` drives the real hooks rather than reading the source: it issues requests, leaves one unanswered, fires the summary and reads what it says.

### SYOS: The Performance Date

Starlight renders no JSON-LD, so `event-info.js` falls back to `document.title` and gets the name alone — `name=Russell Dickerson date=? venue=?`. The venue filled in only because `SYOS_VENUE_NAMES` has a fallback; the date had no source at all.

It comes out of `GetInitData` now. **The field name is not confirmed** — the capture log truncates that payload's keys at eight and the date is past the cut — so the reader searches for it and states what it chose:

```
[background] SYOS: performance date 04-12-2026 - 19:30 read from
  PerformanceDateTime="2026-12-04T19:30:00" — if that is the wrong date,
  this is the field that picked it
```

and when there is none, prints the whole key list rather than leaving the next person to guess again. A guess that announces itself can be corrected from a log.

Tessitura ships several dates per payload and only one is the performance, so `OnSaleDate`, `ExpirationDate`, `ModifiedDate`, `PrintByDate` and `RefundCutoffDate` are excluded — they parse perfectly and would read as confidently correct on the dashboard. A key naming the performance outranks a start date, which outranks a bare one. The printed time is taken from the string as written, with no timezone conversion: Tessitura sends the venue's wall clock with no zone, and converting it would move a 7:30pm show to the previous day for anyone west of the venue.

The parser is shared, so Ruth Eckerd gets the same fallback. Its pages may already supply a date, and the page's own reading still wins where there is one.

---

## December 2, 2026 — v3.11.0

### Ticketmaster: VIP Packages Are Left Out

They are non-transferable, so they are not inventory anyone trading tickets can act on — the same reason parking has always been excluded. A minor rather than a patch because seats that used to appear will now be missing, and the version number should say so without anyone having to read this.

**There is no transferability flag in the facets payload.** The offer's own name is the only place it is stated, so that is what is matched — `\bVIP\b`, and nothing else.

`Platinum`, `Premium`, `Suite` and `Hospitality` are deliberately NOT matched. Those names are also used for ordinary premium seats that do transfer, and dropping real inventory is the worse of the two errors. `tm-vip-check` pins that each is kept, alongside the real names from live events: `Standard Admission`, `Amex Reserved Tickets®`, `2 for 1 Tickets Offer`. `VIPER Pit` is kept too — the pattern is a word boundary, not a substring.

**Two ways this could have lost real seats, both closed:**

- A facet can carry several offers. A listing is dropped only when EVERY offer on it is VIP; one that also sells an ordinary offer still has transferable seats behind it.
- On a mixed facet the VIP offer must not set the price. These are all-in figures and the dearest wins, so a $500 VIP offer beside a $100 standard one would have priced that standard seat at $500. VIP offers are excluded from the price candidates.

**Nothing is dropped silently.** Each scan reports what went and why, and then every offer name on the event:

```
[background] Ticketmaster: 2 VIP listing(s) excluded, 40 ticket(s) where a count
  was published — offers named: VIP Package
[background] Ticketmaster offer names (3 distinct): Standard Admission×2,
  VIP Package×1, VIP Hot Seat×1
```

The second line is the one to read when a package is NOT caught. One narrow pattern will miss a VIP offer named something else, and that line says exactly what the matcher had to work with — so a miss shows up as itself instead of quietly staying in the results. 55 suites.

---

## November 30, 2026 — v3.10.1

### AXS: Captured, Stored, And Invisible

Reported as "AXS general admission only works once you sign in". It had nothing to do with signing in — the reporter happened to be on one page and their team on another.

AXS routes **shop.axs.com → tix.axs.com**. Veritix seats are keyed on the opaque token from the API url, and that token only ever appears in a **tix.axs.com path**. The shop page carries `e=<numeric id>` and no token at all, so a dashboard opened while the tab was still on shop.axs.com looked up a key nothing had ever written:

```
shop.axs.com -> eventId=9198673398779218  tokenId=null
tix.axs.com  -> eventId=9198673398779218  tokenId=ywUNgAAAACD0vWFAAAAAADBvwDD…
seats stored under: axs:ywUNgAAAACD0vWFAAAAAADBvwDD…
```

An empty event, a capture that had worked perfectly, and logs with nothing wrong in them — indistinguishable from capturing nothing, which is how it was reported. Signing in only ever helped because it completed the redirect onto the page that happens to carry the token.

**The page's own `e=` id now travels with the capture** and is stored beside the seats, so the dashboard resolves the event from either url. It follows the `amEventId` convention already used for Account Manager, whose ISM urls name no event either: injected.js → content.js → the worker → the game → the popup's lookup. No new mechanism.

The fallback matches only on a page id that was actually stored. Without that, an empty id would match every AXS game that has none — unreachable from the one caller, which guards it, but a finder that is only correct because of where it is called from is a trap for whoever moves it.

### AXS: Every Veritix Event Was Tiered By Guesswork

Found in a log that was otherwise a complete success:

```
[AXS] Event info: name=The Truman - Select date=? venue=?
[tiers] No venue on this event — using the section heuristic
```

The venue was empty while `start-flow` was carrying `onsaleInformation.venues[0].name = "The Truman"` the whole time.

The dispatch read the token with `axsOnsaleToken()`, which looks for an `onsaleId` QUERY parameter — which the marketplace urls have and `/veritix/start-flow/v1/<token>` does not. It returned `""`, `axsIndexEvent()` gave up at its own guard, and the venue was discarded on every Veritix event.

That is not cosmetic: the venue name is the key `VenueTiers.tierFor()` looks a seating map up under, so every seat on every Veritix event was being tiered by the section heuristic instead of by the venue's real map — quietly, and with no error anywhere. It reads with the Veritix token now, and the suite pins that the id matches the one the seats are stored under, so the venue cannot land on a game nothing else writes to.

54 suites.

---

## November 20, 2026 — v3.10.0

### Starlight Theatre

The fourteenth source, and the first that needed no capture round at all to identify.

The event url answers **302 to a Queue-it waiting room**, and the queue's own parameters name what is behind it:

```
https://kcstarlight.queue-it.net/?c=kcstarlight&e=safetynetlive
  &man=Send%20to%20TNEW%20Live%20Safety%20Net%20Queue
```

TNEW is Tessitura Network Express Web, and its seat picker is SYOS — `/api/syos/GetInitData` and `/api/syos/GetSeatList`, already parsed here for Ruth Eckerd Hall. So this release adds a venue, not a parser: an adapter, a hostname, labels, a file tag and the popup lookup.

**The url shape:** `tickets.kcstarlight.com/gruffalo/5426` — a production slug then the performance number, where Ruth Eckerd's is two numbers. The id is taken from the PATH, which keeps `queueittoken` out of the storage key by construction: it is a Queue-it session token, it carries a ten-digit timestamp, it changes on every visit, and in the key it would scatter one event across a new entry per visit.

**Whether 5426 is the number SYOS uses could not be proved from the url**, and getting it wrong presents as capturing nothing with no error anywhere — which is how Ruth Eckerd behaved when it was first keyed on the wrong half of its url. So the worker names the key it stored under, once per event:

```
[background] SYOS: storing under starlight:5426 — the page url must end in 5426
  or the dashboard will not find these seats
```

Confirmed live on The Gruffalo (performance 5426): the seats arrive and the dashboard shows them, which it could only do if the two agree.

### One Parser, Two Venues

`saveSyosSeats` had Ruth Eckerd baked into it in two places, which was harmless while it was the only Tessitura venue and would have been wrong the moment it was not:

- `site: "rutheckerd"` on every stored seat — Starlight's seats would have carried the wrong site, and with it the wrong brand, the wrong fee table and the wrong Type column in the export.
- `"Ruth Eckerd Hall"` as the venue fallback when the page's own DOM read comes back empty. This one matters most: the venue name is the key `VenueTiers.tierFor()` looks a seating map up under, so every Starlight seat would have been tiered against Ruth Eckerd's map — wrongly, and without erroring.

Both now come from the payload and a per-site table, and the dispatch gate is a site set rather than one name. `rutheckerd-check` gained an assertion that no fixed site is left in the parser, so the next Tessitura venue cannot reintroduce it.

`tests/starlight-check.js` pins the id rule (including that the queue token never reaches it), that the popup and the adapter derive the same id, and the whole venue layer. 54 suites.

---

## November 18, 2026 — v3.9.2

### AXS: 1,090 General Admissions Stored As One Seat

Reported from the build shipped an hour earlier: AXS general admission was populating at last, but every section read as a single seat. The service worker said the same thing out loud and nobody had asked it the right question:

```
[background] AXS Veritix: 2 seats from SEAT×1090
```

A thousand and ninety items in, two seats out — one per section.

The seat key is built from section + row + number:

```js
`veritix:${offerID}:${item.sectionID}:${item.rowID}:${item.number}`
```

Every admission in a GA section shares all three, so each one overwrote the one before it and only the last survived. v3.9.1 blanked the row and seat so GA would stop pretending to be reserved seating, which was right, but it never touched the key — the records had already collapsed before the display saw them.

**GA admissions are counted now, not keyed.** One record per section carrying `count`, which is the shape `seat-counts.js` was added for in v3.7.0: a copy of a general admission holds nothing its count does not, and `expandSeatCounts()` turns the count back into rows for the dashboard, which reads "1090 available · seats not numbered". The bucket is per section AND price level AND status, because those are the two things that can really differ between admissions in one section, and either makes them a different row.

The log was lying in the same way and now counts tickets rather than stored records:

```
AXS Veritix: 3 seats from standard×3 (2 stored record(s) — general admission is counted, not listed)
```

**Not acted on:** the payloads carry three numbers that could each be read as availability — 1,090 items in `offer/search`, `amount: 8` on the price level, and `amount: 1067` in the sections payload. The item count is what is stored, because it is the inventory the page itself lists and the only one that ties to specific records. The other two mean something else (8 looks like a per-order maximum) and guessing between them is how a plausible wrong number gets shipped.

---

## November 18, 2026 — v3.9.1

### AXS: An Event Whose Token Began With A Slash

Reported as AXS general admission showing nothing at all. The dashboard was not mispricing GA or hiding it — the whole event was being dropped before anything was parsed, and the log said so on every payload:

```
[background] AXS Veritix: no token in
  https://unifiedapicommerce-us.axs.com/veritix/inventory/v4/yw%2FUNg…/price
```

The Veritix token is base64 whose slashes arrive percent-encoded, and the id taken from it has always been the leading run of safe characters — because the popup can read that same run off the `tix.axs.com` page url without decoding anything, and the two have to agree or seats are stored under a key the dashboard never looks up.

A token beginning `yw%2FUNg…` has a leading run of **two characters**, short of the twelve needed to be sure this is a token rather than a path word like `price`. So the id came back empty, and with it went the price table, the sections, and all 1,090 general admissions. The event that worked a day earlier did so by luck: its token happens to run 24 safe characters before its first escape.

**When the leading run is too short, the escapes are stripped out and what is left is used instead.** A long token keeps exactly the id it had, so an event captured before this still resolves to the same storage key and nothing is orphaned. `popup.js` carries the same function — it cannot load the service worker — and `axs-veritix-check.js` now compares the two character for character, as well as pinning the token that failed, the one that already worked, lowercase escapes, and that a path word is still rejected.

### AXS: A General Admission Is Not A Seat

With the event parsing again, `offer/search` returns 1,090 items in a single section called "General Admission", every one of them carrying `isGASection: true` — and also a `rowLabel` and a `number`.

Those last two mean nothing on a GA ticket. There is no row 2 seat 202 to go and sit in, and keeping them would have drawn 1,090 specific seats in one section, each looking like somewhere you could choose to sit.

GA items now store a blank row and seat and carry a `general admission` attribute, so the popup collapses them into **"N available · seats not numbered"** — the same treatment Ticketmaster's GA sections got in v3.7.0, and the only true statement available about them. A reserved seat in the same payload keeps its row and seat; the suite pins both sides of that.

### Also

- `fifa-scout-logs-*.txt` is ignored. The popup's Download Logs writes them and they get dropped in the repo to be read; they are diagnostic dumps, not source.
- 53 suites.

---

## November 12, 2026 — v3.9.0

### On Location

`onlocationexp.com` is the thirteenth source, and the first whose listings are not captured from the network — because there is nothing there to capture.

Five rounds went looking. **fetch, XHR and WebSocket**: 76 responses on the event page, not one of them from the site's own API. **JSONP**: the probe could not see it at all, which is a fix in its own right (below) — it found `/api/seaticMap`, and that turned out to be venue geometry plus event identity with no tickets in it. **The server-rendered html**: searched for every plausible record key, zero hits, no price field, and an `ld+json` block with no offers. **The Seatics framework itself**: all 580KB of it, whose only urls are schema.org, the SVG namespace, jsdelivr, GrowthBook and a checkout link — it never fetches tickets, it reads `config.tickets`, handed to it by the page.

The listings only ever exist as page state:

```
Seatics.TicketConnector.SectionsByName[<section>].tickets
```

So `onlocation-adapter.js` reads them there and posts them under a synthetic path, `/__scout/seatics-tickets`. That reuses the whole existing pipeline — the content-script relay, the event info, `mergeSeats`, the logging — rather than growing a second one for a single site. It is not a url the site serves and nothing ever requests it.

Two triggers, because one was not enough to trust: Seatics' own `processTickets` is wrapped (the exact moment the state becomes readable), with a four-second poll behind it that catches later changes and a build that renames the method. Only a changed set is posted.

**Every section is indexed twice.** `SectionsByName` holds each one under its bare number (`102`) and again under its prefixed name (`LOWER LEVEL 102`), both pointing at the SAME ticket array. A census counted 104 tickets on an event holding 52 — exactly double, and 52 matches the widget's own ticket-group count from an earlier capture. Listings are deduped by `tgID`. The duplication is worth keeping though: `tgCanonSec` is empty on every record, so the prefixed key is the only place the level appears, and the level is the Area column.

**One stored record per listing, carrying its quantity as a count** — the shape the Ticketmaster GA work introduced in v3.7.0. It fits exactly: TicketNetwork publishes no seat numbers at all, so copies of a listing would hold nothing its count does not.

### On Location: The Price Is Not Confirmed Yet

`tgAllInPrice` is what gets stored, which avoids deriving a fee table the way AXS needed — and that is the point, because a fitted formula would misprice every seat while looking right.

But on the event read, `tgAllInPrice` **equalled** `tgPrice` and both fee fields were `0` on all 52 listings. So the field exists and is populated, and whether it is genuinely all-in or merely mirrors the base price on this configuration is unverified. Rather than assume either way, the worker says so on every scan:

```
[background] On Location prices: 0 of 52 listing(s) have tgAllInPrice above tgPrice,
  0 carry a service or delivery fee — all-in equals base here, so the stored price is
  UNCONFIRMED against checkout
```

**Settling it:** take one listing to the last screen before payment. If it rings up above the listed price, the stored field changes; the line above stops appearing the moment any listing carries a real fee. `tests/onlocation-check.js` pins both directions.

### The Discovery Probe Could Not See JSONP

Not specific to On Location, and the reason a whole round was wasted. The probe hooked fetch, XHR and WebSocket. A JSONP response arrives through none of them: the page sets a global, appends a script whose src names it, and the server answers by CALLING that global. The payload never passes anything that was being watched.

- **Every injected script is named**, same-origin ones and anything carrying a `callback=` parameter — so an endpoint is visible even when its body is not.
- **The callback global is wrapped**, set up before the page runs, because a JSONP library often deletes the global the instant it has fired. Its arguments go through the same shape reporting as every other response.
- **A JSONP body is unwrapped** before the probe judges it, so `callback({…})` is read as the JSON it contains rather than filed as "not JSON" and dumped at 120 characters.
- **The non-JSON floor was 20kB**, set for Evenue's server-rendered pages. On Location's one data call is 14kB, so it was invisible; anything past the ordinary size floor that actually contains inventory words is now reported.
- The summary says `jsonp: N payload(s) came in by script tag, which fetch and XHR hooks cannot see`, so a quiet run cannot be misread the same way again.

### The Actions Row Ran Off The Edge

Five buttons, `display: flex`, no wrapping. `flex: 1` means a basis of zero, so they try to stay on one line however little room there is, and a flex item will not shrink below its own text — so across the popup's 420px the row overflowed and carried **Clear Data** past the right edge, where it could not be clicked. The row wraps now and its buttons size from their labels. `brand-check` fails if that is undone: the row has grown twice recently and the next button added would otherwise have pushed another one out of reach in silence.

### Also

- `brand-check`'s site-key census read `return "resale"` from anywhere in background.js, and a listing CATEGORY of that name is not a site key — adding a source broke a branding test for a reason it could not explain. Scoped to `siteFromUrl`.
- 53 suites.

---

## November 10, 2026 — v3.8.0

### Accessible Seats Are Left Out of the CSV

Wheelchair, ADA, handicapped and companion seats are no longer written to the export (the team does not buy or
shadow them). A seat counts when the site's own accessibility data flagged it, or its section, area or
attributes say ADA, wheelchair, handicap(ped) or accessible. They still show in the popup; only the file drops
them, and a `# Accessible Excluded: N` header line says how many. TicketPortal ignores unknown header lines.

### Limited-View Seats Are Marked in the CSV

The export gains a last column, **View**, which reads `limited` when a seat's own attributes (or its area
text) say the view is obstructed, limited, partial, restricted, side or rear. TicketPortal uses it to decide
whether a limited-view seat counts as backing for a shadow listing (St. Augustine, where many listings are
limited view). The attributes were already collected on Ticketmaster, AXS, TickPick, Vivid, GoTickets,
GameTime and TicketsForLess; they simply never reached the file.

Blank means nothing said the view was limited, not that it was checked clear. "Age Restricted" and "Restricted
Area" do not count: only "restricted" next to "view". The column is last, so anything reading the file by
column position is unaffected, and older portal versions ignore it.

---

## November 5, 2026 — v3.7.0

### GA Sections Were All Reading Exactly 200

Reported from two unrelated events whose GA section each showed 200 tickets available. 200 was not what either
section held — it was a ceiling, and both were sitting on it.

Ticketmaster publishes some inventory as a section and a count with no seat places: a resale listing that names
no seats, or a GA section, which has none to name. That branch was added in v3.0.7 for the resale case, where
counts run 2 to 4, and it clamped the count to 200 on the way in:

```js
const count = Math.max(1, Math.min(Number(facet.count) || 1, 200));
```

At two to four seats a listing the clamp is unreachable, which is presumably why it went in without comment. A
GA section carries its entire allocation in that same field, so GA fell down the same branch and hit the
ceiling every time. Nothing documented the clamp and nothing logged the raw figure, so the dashboard reported
200 as fact and the logs agreed with it.

**The ceiling is gone and the count is stored as published.** A section holding 1,500 reads 1,500.

**One record now stands for many tickets.** The clamp was guarding something real: the branch stored one seat
record per ticket, and `chrome.storage.local` has about 10MB with no `unlimitedStorage` permission to spend on
a GA section's worth of near-identical copies. Those tickets are indistinguishable anyway — one block, one
price, no row and no seat — so the copies held nothing a count does not. The parser writes one record
carrying `count`, and the new `seat-counts.js` expands it back to one row per ticket at the point of use.

Expansion happens at four read points, and nothing downstream changed: the stats bar, the category tabs, the
histogram, Best Deals, the block table and the CSV all still count rows, so they cannot drift apart from each
other.

- `renderDashboard()` expands **before** the section filter, so the header and the rows under it agree.
- The Best Value tab reads storage itself rather than taking the dashboard's list, so it expands separately —
  a GA section left as one record would have scored as a single seat against its peers.
- The CSV takes the expander through `opts.expand`, like the fee maths and the tier lookup, so `csv-export.js`
  still loads on its own. Both the popup button and the auto-pull pass it; `tests/auto-pull-check.js` fails if
  either stops.

**A ceiling still exists, but a different kind.** One record expands to at most 50,000 rows — far above any
real allocation, where 200 was not — and `expandSeatCounts()` reports anything it had to truncate instead of
passing the short figure off as the whole. That reporting is the part the 200 clamp was missing.

**An upgrade does not double-count.** The old shape keyed records `unplaced:<block>:<offer>:<index>`; the
counted record drops the index, so it cannot overwrite them, and `mergeSeats` keeps whatever it does not
overwrite. Without pruning, an install that had already scanned a GA event would carry the old copies beside
the new record and count that section twice. The Ticketmaster save path sheds those keys and says how many.

### Ticketmaster: The Counts Are Logged Now

The figure behind an unplaced listing was never printed, which is why "200 available" could not be checked
against anything. Two new lines, on every Ticketmaster scan that has them:

```
[background] Ticketmaster unplaced counts (as published, largest first): GA FLOOR×1500, 3×4, 206×2
[background] Ticketmaster: 1 listing(s) hold 200+ tickets each (GA FLOOR×1500) — kept in full;
             a 200 ceiling used to truncate these silently
```

The first is the line to read to find out what a GA section actually holds. The second only fires for listings
of 200 or more, which is exactly the population the old clamp was rewriting.

**One consequence worth knowing:** a GA section of 1,500 now exports 1,500 CSV rows where it exported 200.
That matches every other source and the file's own `# Total Seats` header, but TicketPortal will see a step
change in file size on GA events.

`tests/seat-counts-check.js` pins the expansion contract — faithful counts, distinct row objects (the cluster
builder tracks consumed seats by identity, so shared references would collapse to one), a nonsensical count
reading as one ticket, the bound reporting rather than hiding a truncation, and all four readers expanding.
`tests/tm-unplaced-facets-check.js` gained a 1,500-seat GA facet. 52 suites.

---

## November 4, 2026 — v3.6.0

### Ticketmaster Checkout Fill

In TicketPortal's Purchasing tab, **⇢ Load for checkout** on a login hands that account's card and billing
details to Ticket Scout. On a Ticketmaster checkout a small panel shows which account is loaded (masked email,
card brand and last four, name) with **Fill** and **Clear**. Fill types the name on card, card number, expiry,
security code, billing address, city, postal code, state, country (only if empty) and phone.

- **You still press Place order.** The fill never clicks a button, submits, or touches the payment-method
  choice, "save this card" or the reCAPTCHA; the only thing it picks is the State/Country entry in the
  type-ahead list. `tests/checkout-fill-check.js` fails if that changes.
- **Nothing is written to disk.** The account is held in memory (`chrome.storage.session`) for 10 minutes,
  then cleared; Clear removes it at once. Content scripts never see the card number, only the masked label.
- Accepts accounts only from TicketPortal's own page, and sends the card only into Ticketmaster's payment
  frames (`payments-cc.ticketmaster.com`, `payments.ticketmaster.com`).

---

## November 3, 2026 — v3.5.2

### Checkout Survey

A **Survey checkout page** button in the popup lists how the current page names its form fields and frames
(tag, type, name, id, autocomplete hint, label) and copies it to the clipboard. It is step 1 of TicketPortal's
checkout filler: the filler is written against what the survey shows. **It never reads what is typed in a
field**, and a test fails if it ever does; hidden inputs are only counted and long digit runs are masked.
Adds the `scripting` permission, which the survey needs to look inside the page's frames.

---

## November 3, 2026 — v3.5.1

### Shadow Pulls Leave the Page Open

An auto-pull still downloads the CSV by itself, but when TicketPortal adds `#ts-keep` after `#ts-auto`
the tab stays open afterwards (the icon shows **✓**), so flagged listings can be checked against the
page after the import. TicketPortal adds it only for pulls from the Shadow board; every other pull
closes the tab as before. Older versions ignore the marker and close the tab.

---

## October 29, 2026 — v3.5.0

### Every Row Says Primary or Resale

The CSV gains a **Type** column, the last one, so nothing reading columns by position moves.
It holds `primary`, `resale`, or blank when the extension cannot tell. TicketPortal uses it to build
shadow suggestions from primary listings only.

Category already carried the answer, but it means something different on every site, so the verdict
is now made once, here (`listingType` in `csv-export.js`):

- **Ticketmaster / AXS** sell both: Category `resale` is resale; anything else (Ticketmaster's
  `standard`, Account Manager's `primary`, an AXS offer category) is primary.
- **SeatGeek** is the primary seller for some teams, so it is judged per listing from its channel field:
  `exchange`, `marketplace` and `fan_to_fan` are resale (the only values in 20 real exports); a value
  containing `primary` is primary; any other value is left blank rather than guessed.
- **FIFA Last Minute Sales, eVenue, Ruth Eckerd Hall**: primary.
- **FIFA resale, StubHub, TickPick, Vivid, GameTime, GoTickets, TicketsForLess**: resale.

---

## October 27, 2026 — v3.4.1

### AXS Prices Are Right Now

v3.4.0 shipped AXS seats with prices known to read low — a seat shown at $34.75
rang up at $45.71. The missing $10.96 is now accounted for, to the cent.

**The fee bands are keyed in dollars. Every other amount in the payload is in
hundredths.** The Midland Theatre's table opens `{"start":0,"end":15,"amount":162}`
— $1.62 on a ticket up to $15 — so looking up a $64.75 seat as `6475` matched
none of the 37 bands, and three of the four components of its service fee were
read as nothing at all. That was the whole gap.

A fee component is a flat amount, a rate, or a band looked up by the ticket's own
price, and the arithmetic is now:

```
P4  $34.75 level
  + 0.13   AXS_MID_CCFEE_WEB_TAXTIX_AXS    0.38% of 34.75
  + 2.83   AXS_MID_AXFEE_WEB_GEN_AXS       band 30-35
  + 0.30   AXS_MID_CCFEE_WEB_GENFEES_AXS   band 30-35
  + 6.59   VEN_MID_VENFEE_WEB_GEN_VEN      band 30-35
  + 1.11   AXS_MID_CCFEE_WEB_GENTIX_AXS    3.2% of 34.75
  = $45.71   — the figure the site charges
```

**Delivery is left out, and that is why the gap would not reconcile earlier.**
Standard Mail ($5.81) and Venue Will Call ($9.69) are `PerOrder`, assigned to
`MethodOfDelivery`, and charged once per order only if you pick them over the
free mobile default. Trying to fit $5.81 into a per-seat gap was never going to
work. Only fees the offer assigns to the OFFER, with `applicationMethod`
`PerItem`, price a seat.

**Fees are read per offer, not per event.** The AXS Premium offer on this event
takes three flat percentages (3.66 / 4.3 / 10.04%) and no bands at all, so the
same $64.75 level comes to $76.65 there against $81.22 on standard.

If a band ever fails to cover a price, the seat keeps the fees that did resolve
and the log says `INCOMPLETE — a fee did not resolve`, rather than silently
falling back to a level total that is low by all of them.

AXS and resale rows now mean the same thing: both are all in. A resale offer's
`totalPrice` already includes its connection fee, so the two can be compared
with each other and against the other sites.

### Resale Events, And Prices That Survive The Worker Sleeping

**Resale-only events price the offer, not the seat.** On the AfterEvent flow
every item carries `priceLevelID: null` and the money sits on the offer:
`totalPrice 125.5` = $100 base plus a $25.50 connection fee, with
`buyerConnectionFeeRate 0.255`. Requiring a price level dropped all 57 seats of
a Midland resale event. The offer total is now the fallback, the face value and
seller notes ride along as attributes, and a General Admission Floor listing
with row "GA" and no seat number comes through. Resale seats key on
`veritix:<offerID>:<item.id>`, since sectionID and rowID are null there.

**The price index died with the service worker.** The price payload arrives once
on load while offer/search is polled every minute, so a Jimmy Carr event stored
629 seats at 21:30 and logged "0 seats, 629 with no price for their level" a
minute later. Price levels are kept on the game now, and a test simulates the
restart.

### Also

Download Logs is reachable from the empty state — previously it only appeared
once listings had been found, which is the wrong way round when the thing you
need to report is that nothing was found.

---

## October 26, 2026 — v3.4.0

### AXS: the Veritix Seats, Found At Last

The tix.axs.com shop pages have come back empty three times. Every HTTP response had been accounted for — start-flow is 1.3MB of offers, fees and parking upsells whose largest array holds 19 items, pre-flow 508KB of the same, the 169KB file from 3ddvapis is map geometry — and none of it was inventory. The working theory had moved on to a WebSocket.

It was none of those. The seats are one directory over:

- `/veritix/inventory/V2/<token>/offer/search` — **the seats**. 211KB, 592 standard plus 26 ADA and 11 AXS Premium on the Jimmy Carr onsale at The Midland Theatre, each with `sectionLabel`, `rowLabel`, `number`, `priceLevelID`, `statusCodeLabel` and `seatType`.
- `/veritix/inventory/v4/<token>/price` — price per offer and price level.
- `/veritix/inventory/V2/<token>/sections` — per-section availability counts.

The whole family was invisible because MATCH_PATTERNS named `start-flow` and `pre-flow` specifically. It is now matched on the `/veritix/inventory/` directory, so its siblings come too.

**Three offers price the same level differently** — standard, ADA and AXS Premium — so the price is looked up by offer AND level. By level alone a premium seat would show at the standard price. ADA seats are flagged accessible and keep their status as an attribute rather than being hidden or quietly mixed in.

**The page heading is not the event name.** "The Midland Theatre - Select" is the seat picker's own title; storing it would put the venue's name where the show belongs on every Veritix event. An empty name the popup can fill from start-flow later is better than a wrong one that looks right.

### Known Wrong: AXS Prices Read Low

**A seat shown at $34.75 rings up at $45.71 on the site.** The price level is built from its `priceComponents`, and that is not the whole figure: the `/price` payload also carries a separate `fees` table, keyed by id from each offer, with per-fee calculation methods. That table is currently ignored, so every AXS seat is understated by its fees — a $10.96 gap on the one checked.

No formula has been guessed at. Flat amounts, percentages and taxes combine differently, and a wrong one would misprice every seat on every AXS event while still looking plausible. The service worker now prints the inputs instead:

```
[background] AXS Veritix: price level <id> built from <components>
[background] AXS Veritix fees table: ...
[background] AXS Veritix offer <id> fee assignments: ...
[background] AXS Veritix one whole price level: ...
```

**Picking this back up:** capture those four lines on a live AXS event together with the site's own checkout breakdown for one known seat, work out the arithmetic against that known total, then verify it on a second price level before trusting it. Until then AXS prices are low by the fees and should not be compared against other sources.

---

## October 26, 2026 — v3.3.0

### Source: Ruth Eckerd Hall (Tessitura SYOS)

Twelfth source. Brought up from a live capture of performance 33816 at secure.rutheckerdhall.com, with the discovery probe armed for one round to find the endpoints.

The platform is **Tessitura SYOS**, not a bespoke site, so this should carry to other Tessitura venues with little or no change. Two payloads, both captured passively:

- `/api/syos/GetInitData?performanceId=<id>` — price zones, per-seat fees, and the screens on sale
- `/api/syos/GetSeatList?...&screenId=<n>` — the seats for ONE screen (311KB, 728 seats on screen 7)

Matched on `/api/syos/` rather than the two method names: SYOS ships other calls under it, the parser checks the payload shape before touching anything, and a venue on a slightly different build would otherwise be invisible.

**Price is per zone, and all-in.** GetInitData gives zone 5152 as `price 83 + PerSeatFee 21`, and ZoneColorList independently prices that zone at 104. The two agreeing is why the summed figure is stored rather than assumed; storing the base would understate every seat by its fee.

**Availability reads the words, not the codes.** The first capture showed `seat_status` of both -1 and 13 meaning "Unavailable", so the numbers are not a two-value flag. Only `seat_status_desc === "Available"` counts, and the 46-row hold-code table is left alone.

**Sections are named from the payload's own `sections` table** — "Upper Orchestra West", not the bare id 16, which would tier as Other.

**Seats arrive one screen at a time.** The page fetches only the screen being viewed, so every capture is partial by definition: screens merge into one event, re-opening one replaces rather than doubles (seat_no is unique venue-wide), and the service worker names the screens not yet opened instead of letting a partial capture look complete. Live: 56 seats on screen 6, 27 on screen 7.

Ruth Eckerd Hall is not in the curated venue categories, so its tiers come from the section heuristic until it is added in TicketPortal.

### The Key the Dashboard Looks Up

The first version keyed the popup on both numbers in the url (`33733:33816`) while the parser used the performance id the API itself carries (`33816`). Seats were captured and stored correctly, and the dashboard looked up a key nothing had ever written: it showed nothing at all. Both sides now use the performance id; the first number is the production season (`ProductionSeasonId` in GetInitData).

`tests/rutheckerd-check.js` was meant to catch exactly this and did not — it compared the two keys after stripping a prefix off one, which passed while they disagreed. It now compares them whole, with a note about why. 48 suites.

---

## October 26, 2026 — v3.2.0

### Auto-Download for TicketPortal's ⇣ Pull

Clicking **⇣ Pull** in TicketPortal now saves the Download CSV click. The portal opens the marketplace page with `#ts-auto` on the address (the part after `#` never reaches the site). Ticket Scout notices it, waits for the listings to finish loading, downloads the CSV and closes the tab. The portal picks the file up from the downloads folder as before, and you still press Import there.

**One page per click, by design.** Nothing here opens tabs, loops over events or runs on a timer. The marker only arms a tab a person just opened, and a test fails if the auto-pull code ever opens a tab.

**Never a partial file.** The portal treats a file as the whole picture for that source and showtime, so a half-loaded page would wipe real listings off its board. It downloads only when all of these hold:

- listings have arrived from *this* page load;
- the count is above zero;
- no scan is running;
- the count has not changed for 6 seconds.

If that does not happen within 2 minutes, it stops, leaves the tab open and puts **!** on the icon. Then click Download CSV yourself, as before.

**Only this visit's listings.** Stored events merge every visit's listings together, so a stored event can still hold seats seen days ago that have since sold. An auto-pull starts its event from empty on the page's first save, so it exports only what this page load showed. The popup's Download button is unchanged.

**Ticketmaster** only lists seats once a scan is asked for, so the auto-pull asks for exactly one, 2 seconds after the page loads. That is the same as clicking Scan.

**One CSV builder.** The file is now built in `csv-export.js`, shared by the button and the auto-pull, so the two cannot drift apart. The service worker cannot load popup.js, so it keeps copies of the fee tables, file tags and Ticketmaster event-id parser. `tests/auto-pull-check.js` fails if any copy differs from the popup's.

**New permission: `downloads`.** Chrome may ask to approve it when the extension updates. The file lands in Chrome's download folder, with no subfolder in the name.

Found in the first live test: SeatGeek bounces through its bot check (`?dd_referrer=`) and then tidies that out of the address without reloading, two seconds after its listings land. Chrome reports that to extensions as a new page loading, which wiped the tab's note of which event it shows, and the pull waited forever. The pull now remembers the event its seats were saved under. 46 suites.

---

## October 21, 2026 — v3.1.0

### Best Value Tab

A fourth tab, beside Scanner, Insights and Alerts. The cheapest list answers "what costs least"; this one answers "what is cheap for what it is". Section 613 at $97 is not a find if $97 is what 613 costs; section 206 at $1,005 is one when the rest of 206 is $1,340.

**Peers, on a ladder.** Every listing is scored against comparable listings, taken from the first rung with at least four of them:

1. other listings in the same section
2. other listings in the same curated tier (your venue categories)
3. the rest of the event

The comparison is against the **median**, never the average: one $3,000 listing would otherwise drag a section's baseline up and make everything around it look like a bargain. Each row states which rung was used and how many listings it was measured against — four peers and forty are not the same evidence, and a score cannot say that on its own.

**Three signals, each explained in words:**

- *Under its peers* — "25% under section 206 (median $1,345)"
- *Group value* — "4 together at $142.00 each — smaller groups here go for $186.00". Never the cheapest line, so a price sort cannot surface it.
- *Row advantage* — "cheaper than 5 listings further back (median $151.00)". Skipped where rows are unknown: a blank row must not read as row 0 and turn every listing into a front-row find.

**Why a listing might be cheap is shown, not subtracted:** obstructed view, accessible seating, no row given, adjacency unknown. A half-price obstructed seat may be exactly what someone wants, but they should know before they click.

**No threshold**, by choice: the list is ranked and the gap is stated, so on an evenly priced event the top entry reads "0% under" rather than being dressed up as a find.

Writing `tests/deal-score-check.js` caught two bugs in the scorer before it shipped: prices were converted twice (buildAllClusters has already run centsToUSD, so every price came out as $1.005 and the ranking still looked plausible), and the tier rung never fired because tiers live on the seats rather than on the cluster. 45 suites.

This is a first cut and the weighting is expected to be revisited.

---

## October 20, 2026 — v3.0.7

### Ticketmaster: Resale Listings That Publish No Seats

Reported as a section filter returning nothing for 206 on a Nebraska event (Z7r9jZ1A7Oaq7, Memorial Stadium) while the map plainly showed a $1,005.70 listing there. The filter was right; the seats were never captured.

867 of that event's 1,429 listings come back with a section, a count, and nothing else:

```
{"available":true,"inventoryTypes":["resale"],"offerTypes":["thirdparty"],
 "offers":["HB6..."],"seating":"reserved","section":"3","count":2,"places":[]}
```

Seats were only ever built from `places`, so all 867 were dropped in silence — twenty whole sections (204, 206, 207, 209, 223, 224, 227, 229, 230, 402-411, 613) missing from a dashboard that reported 1,739 seats and looked complete.

A listing with a count but no places is now kept as that many seats in its section:

- **Nothing is invented.** Row and seat stay empty rather than guessed; the popup already groups unnumbered seats as "N together" without claiming adjacency.
- **Two listings in one section stay apart**, keyed by listing id — otherwise a 4-seat listing at $150 would overwrite a 2-seat one at $265.93.
- **They carry `resale` as their category**, so they are distinguishable from standard inventory in the Category tabs.
- Listings with no section at all still cannot be filed anywhere and remain dropped, but the count is now logged rather than silent.

A section census now reports how many sections arrived against how many produced seats, which is what made this diagnosable in one round rather than several.

### Ticketmaster: Paged Facet Responses

Added while chasing the above, and kept because it is correct: ISMDS can page its facets and the scan read page one and stopped. The live event turned out not to page (`no page block; 1429 on this page`), so this was **not** the cause of the missing sections — but an event that does page would have lost everything after the first response. The scan now follows `_links.next`, merging facets and their embedded offers (a facet whose offer stayed behind would be stored priceless), stops at 40 pages, and keeps what it has if a page fails.

---

## October 15, 2026 — v3.0.6

### Section Filter

A box above the category tabs: type a section and the dashboard narrows to it. Every source gets it at once, because it matches the seat's `block` — the field every parser already fills — rather than anything source-specific.

It is applied once in `renderDashboard()`, before anything is drawn, so the header's seat count, the cheapest/median/highest stats, the histogram, the category tabs, Best Deals and the block table all read from the same list and cannot disagree.

Matching, in order: exact, then the number inside a prefixed block ("114" finds "Club 114" and "NS:33" answers to "33"), then a plain substring so typing narrows as you go ("11" still shows 114 and 115). A single character matches only itself — a lone "C" would otherwise pull in Club, Concourse and every section with a C in it. Several sections are an OR: "114, 115" or "114 115".

Two deliberate choices:

- **Not persisted.** A filter restored from a previous session is indistinguishable from an event that captured almost nothing.
- **An empty result says "no seats in 114"** in red rather than showing a blank dashboard, for the same reason.

The box lives in `popup.html` rather than in rendered html: the dashboard redraws on every keystroke, and an input inside that html would lose focus each time. `tests/section-filter-check.js` pins the matching rules, that the filter runs before every renderer, and both choices above. 42 suites.

---

## October 5, 2026 — v3.0.5

### Evenue: One Profile Per School

Evenue is Paciolan and every school runs its own build of it. Three schools, three contradictions:

| school | seat prices | price table | fee | event name |
| --- | --- | --- | --- | --- |
| `kuathletics` | SLP_PRICE on the row | over the network | from its table | from the page |
| `huskers` | only on SOLD seats | never arrives | 7% | from the page |
| `cubuffs` | none | server-rendered in the page | none | page has only "TT (FB)" |

Each fix widened a shared guess to cover one more school, which is why fixing one kept denting the last. A school now has its own entry in `EVENUE_SCHOOLS`, keyed by subdomain, stating where its prices come from, which fee fields to read, which detail fields name the event, and whether the host school should be joined on from the page title. Anything an entry does not state falls back to `EVENUE_DEFAULT` — the generic behaviour, which is what a school nobody has opened yet still gets, confirmed live on hokiesports (Virginia Tech, F26:06, Lane Stadium).

The service worker now names the school on every line, and says when one stops matching its entry: a school recorded as pricing inline whose seats arrive priced from a level table is reported rather than silently accommodated.

### Evenue: Virginia Tech

`hokiesports` (F26:06, Lane Stadium) confirmed the fallback path works — it captured 165 seats on the default profile with no entry of its own — and then showed why an entry is still needed. Its name fields are the reverse of Colorado's: `EVENTNAME` is the clean opponent ("Virginia") while `SSEVENTNAME` is the long form ("Football v. Virginia"). On the shared order it read "Virginia Tech vs Football v. Virginia"; with its own entry it reads **Virginia Tech vs Virginia**. No single order can be right for both schools, which is the case for per-school profiles in one line.

It also charges a fee it does not publish: the level table runs $107.00-$199.00 while the page advertises the event as $112.00-$207.00. That is where the old flat $5 constant came from. The gap is **reported, not applied** — $5 at the bottom and $8 at the top is not one rule, and any single guess would misprice most seats the way the withdrawn Nebraska fix would have. Any school whose advertised range sits above its own price table now says so in the service worker.

### Evenue: The Event Name Depended on Arrival Order

Found by the new suite, not in the wild. Colorado's seats carry the page's name ("TT (FB)") and its price table carries the real one. Whichever arrived second won, so "University of Colorado vs Texas Tech" survived only because the table happened to arrive after the seats. A stored name now beats an incoming internal code either way round.

### tests/evenue-schools-check.js

Every school, end to end, against its own captured payload, in one run: Kansas priced from the row, Nebraska storing nothing rather than borrowing a $220 season price for a $102 seat, Colorado priced from the page's table and named from its title. It also pins the cross-contamination cases — Kansas is not renamed by its page title, and Nebraska's parked payload does not strand Colorado's seats. 41 suites.

---

## September 25, 2026 — v3.0.4

### Evenue: Per-Event Fees, Real Event Names

Colorado (cubuffs.evenue.net, event F26:F02, Folsom Field) captured 4,195 seats priced from all 7 price levels once v3.0.3 read the page's server-rendered price table. Two things were still wrong.

**The fee was a guess, and it was wrong.** The popup added a flat $5.00 to every Evenue ticket — a figure measured once at Virginia Tech and marked provisional. Colorado publishes `TIERED_FEES = {}` and `ITEM_FEES = null`: this event charges nothing, so a $90.00 seat was being shown as $95.00. Nebraska publishes 7% and no flat fee, so it was wrong there too, in the other direction.

The event's own table now wins, parsed from TIERED_FEES and stored on the game: Colorado's $90.00 stays $90.00, Nebraska's $102.00 seat reads $109.14, and an event publishing no table falls back to the old constant. `feePercentages` and `feeAmount` repeat the ticket and facility figures as a total, so only the ticket and facility parts are summed — counting both would double every fee. ITEM_FEES is logged once so a fee hiding there cannot be missed the way the $5 was.

**The event had no name.** Colorado's ticket page publishes "TT (FB)" and no date at all. The detail object carries the rest: EVENTNAME, SSEVENTNAME, EVENTDTFAC (the facility's own clock, which is what a ticket shows) and FAC_TITLE. It names only the visiting side, so the host school comes from the page title — Paciolan writes "<opponent> | <school>", and Colorado's reads "Texas Tech | University of Colorado".

"TT (FB)" is now **University of Colorado vs Texas Tech**, at Folsom Field, Oct 3 2026 · 17:30. The school is joined only when the title is in that shape and does not already name the host, so a school on another build keeps exactly the name it has today. The field key list is logged once per event for whoever meets the next school.

---

## September 24, 2026 — v3.0.3

### Evenue: Schools Whose Price Data Is Server-Rendered

Nebraska (huskers.evenue.net, event F26:06, Memorial Stadium) captured 88,349 seat rows and stored nothing. Its seat rows price the SOLD seats — 31,076 rows, every one AVAILABLE=0 — and leave SLP_PRICE null on all 186 seats actually on sale, while the GraphQL price-level table the parser waits for never arrives on /pac-api/ at all.

The price is in the page, not the traffic: `__NEXT_DATA__ → props.pageProps.component.props.ssrData.discovery_eventDetailMPT[0]` carries PRICE, MIN_PRICE (10200) and MAX_PRICE (10500) — the $102.00 the site quotes. That is the same object Kansas delivers over the network, so injected.js now posts the page's own `ssrData` to the service worker as if it had arrived on /pac-api/, and the existing content-matched `evenueFindEventDetails()` picks it up. Any Paciolan school on this page design benefits, not just Nebraska.

Ruled out along the way, each confirmed against the live page: SEAT_AVAILABILITY (section/row/seat plus a flag, no price), TIERED_FEES (7%, no flat fee), and the venue map's sections.js and metadata.js (geometry only).

**No price is ever copied between seats.** An interim fix that read a price level's price off the sold rows sharing it was cut before release: Nebraska's sold level-1 seats carry $220.00 — a season or plan seat — against the $102.00 the same level quotes on sale, so the figure would have been wrong by more than double. An available seat with no price is dropped, not guessed, and a test pins that.

When a price payload yields no levels, the worker now names the object's fields instead of only its shape. The hunt-by-value bring-up switch (`EVENUE_HUNT_VALUES`) ships empty.

---

## September 21, 2026 — v3.0.2

### Venue Alias: Empower Field at Mile High

Ticketmaster names the venue "Empower Field At Mile High"; the Ticket Board export files its categories under "Empower Field at Mile High Denver, CO". Venue lookup is by exact normalized name, so Broncos events fell back to the heuristic tiers ("empower field at mile high unmapped") despite 371 curated rows.

Added `"empower field at mile high"` → `"empower field at mile high denver, co"` to the verified aliases in `tools/fifa_venue_aliases.json`, confirmed against a live Ticketmaster event page. Section 110 now resolves to Cat C - Lower Corner, 309 to Cat E - Broncos Center Clubs, 515 to Cat K - Upper Corner.

The alias ships in `venue_categories.json`, so installs pick it up on the hourly refresh once pushed.

---

## September 21, 2026 — v3.0.1

### Venue Categories: Ticket Board Export of September 21

Imported 6,300 rows across 47 venues from the Ticket Board export; the store now holds 6,223 rules across 47 venues (75 row bands).

- **New venues:** AT&T Stadium, Kansas Speedway, Sanford Stadium, Memorial Stadium Nebraska, Barclays Center, Xfinity Mobile Arena, Vaught Hemingway Stadium, T-Mobile Arena, Spectrum Center, Pechanga Arena - San Diego, Starlight Theatre - Kansas City, Ryman Auditorium, Arrowhead Stadium parking lots, Honda Center, SoFi Stadium, Marine Stadium, and Los Angeles Convention Center halls 1-3.
- **Expanded:** Arrowhead Stadium (343 → 405 rows), Saban Field at Bryant-Denny (237 → 287), T-Mobile Center (86 → 112), Morton Amphitheater (51 → 80), Notre Dame Stadium, Darrell K. Royal - Texas Memorial Stadium, Michigan Stadium, Lane Stadium, Neyland Stadium, Memorial Stadium - NE, Empower Field, and Faurot Field.
- **Alias guard held:** the export's "GEHA Field at Arrowhead Stadium" (26 rows) and "Bryant-Denny Stadium" (154 rows) are aliases of curated venues and were dropped rather than allowed to overwrite them.

### AXS: Ticket-Flow Urls Carrying Both a Token and `e=`

The popup looked these up under the `e=` number while the parser stores AXS seats under the onsale token, so captured seats never showed. The popup now tries the token key first. The service worker also captures `/veritix/pre-flow/` and logs where the arrays of records sit in Veritix payloads — bring-up for AXS events that never call `/axsmarketplace/offers`.

### Export

A test now pins the TicketsForLess export's `# Site: ticketsforless` header line, which the portal maps its source tag from.

---

## September 16, 2026 — v3.0.0

### Marketplace Adapter: TicketsForLess

Eleven sources now. Passive capture, like every resale site before it.

`GET ticketsforless.com/api/tickets/tfl?EventID=<id>` returns `{ siteConfig, event, cartItems, tickets }` in one response. The request carries only the event id — no quantity, page or price filter — so the whole inventory arrives at once.

Read off event 7730195 (Kansas City Chiefs vs. Indianapolis Colts, Arrowhead Stadium): 538 listings, 3,628 seats, all 538 with seat numbers, and 323 curated sections mapped.

- **Price is `price`, in dollars — the listed price, kept as is.** `serviceFee` is 0 on every listing and `siteConfig.noFees` is the "Never Pay Service Fees" badge. Checkout adds sales tax (`siteConfig.tax: true`, rate not published) and a flat `deliveryAmount` of $5 per order; neither is folded into the per-seat price.
- **Seat numbers are expanded from ranges.** `15-19` on a five-seat listing becomes seats 15, 16, 17, 18 and 19; comma lists work the same way. A range that does not match the quantity, runs backwards, or spans more than 60 seats leaves the seats unnumbered rather than inventing which ones are for sale.
- **Quantity is `qty`.** `splits` is a code (`23` on a five-seat listing), never a count.
- **The block is `sec`**, already the bare section number the curated tier maps key on. Parking listings are excluded; seller notes are kept as attributes.
- **Event identity** comes from the page first, then the payload's `title`, `date` and `venue`. The service worker logs the event and siteConfig key lists and the fee settings once per session.

The event id is the trailing number in the page url's slug. The slug also carries the date and time (`2026-09-20-19-20-00`); none of those parts is mistaken for the id.

---

## September 15, 2026 — v2.9.0

### Marketplace Adapter: GoTickets

Ten sources now. Passive capture, like every resale site before it.

`GET gotickets.com/rest/events/<eventId>/listings` returns `{ listings, event, venueConfiguration, redirect }` in one response — the inventory, the event, and the venue's section groups together — so the Area column has no dependency on a second request. A small separate request, `/rest/listing-attributes`, maps attribute ids to names ("Obstructed View", "Wheelchair Accessible").

Read off event 1984079 (Trans-Siberian Orchestra, T-Mobile Center): 58 listings, 244 seats.

- **Price is `allInPrice`, in dollars.** Base price, service fee and the $6 delivery charge added up to the total on two sampled listings and came to $3 more than it on the third, so the total is read, never rebuilt from the parts.
- **Quantity is `quantity`.** `validSplitQuantities` is the list of purchasable lot sizes; a six-seat listing that sells in 1, 2, 3, 4 or 6 is six seats, not five.
- **The block is the section number** — `Lower 101` becomes `101`, which is what the curated tier maps key on. The level is the Area column, resolved from `venueConfiguration.sections[].groupId` to the group's name.
- **The date is `eventTimeLocal`.** The event object's field names were not visible in the first capture, so the parser logged its key list and the real name came from that. Local time wins over `eventTimeUtc`, which is the next calendar day for an evening show.
- **No seat numbers are published.** Some rows are ranges — `Row 1-16` — which is the seller's listing, passed through unchanged. At T-Mobile Center every section is mapped as a whole, so a range gets the same curated tier as an exact row.

The event id is the number straight after `/tickets/` in the page url. The slug carries a date (`12-29-2026`) and the url carries `quantity=2`; neither is mistaken for the id.

The log tag is `GOT` because `GT` was already Gametime's.

### GoTickets: 244 of 2,554 Tickets, and Why That Is the Ceiling

The event object reports `availableTickets: 2554`. The response lists 244. Two rounds went into finding out why, and the answer is that the scout already has everything the page has:

1. The page's own quantity selector makes no difference — switching the page to `quantity=1` returned the same 58 listings.
2. The listings request is a `POST` whose body carries exactly one field, `botDetectionToken`: an 884-character answer to `/rest/events/issue-challenge`. There is no page, page size, quantity, price range or section list in it.

So there is no filter to remove and no second page to request. Retrieving more would mean producing GoTickets' bot-detection answers, which is precisely what that token exists to prevent; the scout does not do that, for the same reason capture is passive on every other site. The 2,554 figure is an event-level count GoTickets reports but does not render as listings.

The request logging that established this reads header NAMES only, never values, and replaces any body string longer than 40 characters with its length. The body is read from a clone of the page's Request object: a Request body is a one-shot stream, and reading the original would have broken the page's own listings call. `tests/gotickets-request-check.js` executes the real hook and asserts all three.

The first body log printed `body: none` because the page passes a `Request` object rather than `init.body`. The first inventory-count line printed nothing at all when the count was unusable, which could not distinguish a stale build from an empty field; it now always prints, with the raw value.

### Tests

37 suites, up from 33. New: `gotickets-check`, `gotickets-parse-check`, `gotickets-e2e-check`, `gotickets-request-check`.

`axs-parse-check` failed on the GoTickets work: it guards against summing AXS fee parts by searching all of `background.js` for the text `serviceFee +`, and a GoTickets comment explaining why those parts are not summed contained exactly that. The comment was reworded; the guard was left as strict as it was.

---

## September 14, 2026 — v2.8.2

### Venue Categories: 3,995 Sections to 4,707

Imported the Ticket Board export of 2026-09-14. Still 27 venues; every change is additive — no venue lost a section, no curated category was downgraded, and no existing section changed category. Largest gains: Notre Dame Stadium 163 to 328, Texas Memorial Stadium 264 to 365, Bobby Dodd Stadium (Atlanta) 51 to 123, Moody Center 57 to 112.

The export again listed `bryant-denny stadium` and `geha field at arrowhead stadium` beside the venues they alias; the v2.8.1 guard dropped them, and Saban Field and Arrowhead kept their curated categories.

`bobby dodd stadium` was absent from this export (only the Atlanta-suffixed entry was present). `--import` merges rather than replaces, so its existing rows remain. If the portal removed it deliberately, it has to be removed from `tools/venue_categories.csv` by hand.

### The Importer Collapses Identical Duplicate Rows

The export repeated one line verbatim — `arrowhead stadium,ADA 328,,,Upper (300s),` — and the importer refused all 5,053 rows over it as two catch-all rules for one section. Identical rows are not a conflict, so they are now collapsed to the first. Rows for the same section with DIFFERENT tiers are still refused, since there the winner would be arbitrary; that case was re-checked after the change.

---

## September 7, 2026 — v2.8.1

### Venue Categories: 22 Venues to 27

Imported the Ticket Board export. **1,584 sections to 3,995**, across nine new venues — Acrisure Arena, Memorial Stadium, Moody Center ATX, Nebraska Memorial Stadium, Nissan Stadium (and its Nashville variant), SNHU Arena, T-Mobile Center, Tiger Stadium — with every existing venue growing: Arrowhead 149 to 317, Empower Field 247 to 329, Saban Field 147 to 208.

`venue_categories.json` is fetched from `main` hourly, so this reaches every install without a store release. `extension/venue-tiers.js` is regenerated alongside it as the shipped fallback for fresh installs; the two are one build and must be committed together.

`tools/venue_categories.csv` is now in the repo. It was not before, and neither was `tools/venue_tiers_export.json` — so nothing in the checkout could reproduce the published mapping, and a rebuild from a partial CSV would have replaced all 22 venues with whatever that file happened to contain. The source is tracked now.

### The Build Refuses To Merge A Venue With Its Own Alias

The export listed both a venue and its alias: `bryant-denny stadium` alongside `saban field at bryant-denny stadium`, and `geha field at arrowhead stadium` alongside `arrowhead stadium`. `canonical()` folds an alias onto its target, so both entries landed on one key and the uncurated copy merged into the curated one.

That cost 102 curated categories at Saban Field — `Cat A - West Side Center 3` became `Lower (100s)` — and left 23 Arrowhead sections holding two conflicting catch-all rules apiece, where which category wins is whichever the loop reached first.

The Arrowhead half was caught by the tier suite's "no section has more than one catch-all rule". **The Saban Field overwrite was caught by nothing** — it was found by diffing old against new by hand, and would otherwise have published to every install within the hour.

The build now detects two different CSV names resolving to one key, keeps the entry named like the key, and drops the alias-named duplicate with a message saying so. The dropped rows are redundant by construction: `tiers.js` resolves that name through the same alias at lookup time, so nothing becomes unreachable. Verified — `Bryant-Denny Stadium`, `GEHA Field at Arrowhead Stadium`, `tiger stadium - baton rouge`, and the three city-suffixed variants all still resolve to their canonical maps.

Grouping for that check is by the RAW venue name. The first attempt grouped by `canonical()`, which already applies the alias and therefore collapsed exactly the two entries it was meant to tell apart — the guard ran and reported nothing.

### Renamed Venues

The export renames `tiger stadium - baton rouge` to plain `tiger stadium` and drops three city-suffixed duplicates (`lane stadium blacksburg, va`, `neyland stadium knoxville, tn`, `bridgeforth stadium harrisonburg, va`). All four still resolve: `venueKey()` strips trailing comma fragments, and its base-name step handles the ` - <disambiguator>` form in both directions. Tiger Stadium went from 119 sections to 385 under the shorter name.

---

## September 4, 2026 — v2.8.0

### AXS: Actually Parsed

AXS has been wired through every layer since it was added — adapter, host permissions, content scripts, brand, labels, CSV filename tag, fee entry, capture pattern — and listed in `PASSIVE_SITE_LABELS`, so the empty state told people "the tickets will be captured automatically". `background.js` had no `saveAxsSeats` and never had. Nothing was ever stored from AXS, and every surface said otherwise.

**The capture pointed at the wrong endpoint.** v2.6.2 recorded `/veritix/start-flow` as "the largest JSON the ticket page fetches (611KB)". It is 34KB of session and config. The inventory is `unifiedapicommerce-us.axs.com/axsmarketplace/offers` — 1250KB, 1797 listings — and no seat was ever going to come from start-flow. Four payloads are captured now, each doing one job:

| endpoint | carries |
|---|---|
| `/axsmarketplace/offers` | the inventory |
| `/axsmarketplace/mapinfo` | group and section names, for the Area column |
| `/axsmarketplace/eventinfo` | name, date, venue |
| `/veritix/start-flow` | name and venue, as a fallback |

Prices are **dollars** here, where Gametime's are cents. Each site's unit is now pinned by a test rather than inferred, because getting it backwards in either direction is a hundredfold error that still reads as a plausible ticket price.

`priceBreakdown` does not enumerate the whole fee: `price + serviceFee` falls short of `total` by exactly 3.50 on every sampled listing. Some flat per-ticket component is not broken out, so the all-in figure is read from `total`, never computed from the parts.

Dates come from `eventinfo.localDate`, not `utcDate`. On the mapped event those fall on different calendar days — a 19:15 kickoff local is 00:15 the next day UTC — so the wrong choice mislabels an event by a day rather than by hours. `gametimeEventDate` became the shared `isoToDisplayDate`, since AXS's `localDate` is the same ISO shape as Gametime's `datetime_local`.

### AXS: Identity Where There Is No Id

The live ticket flow's url carries no numeric id at all, only an opaque token:

```
tix.axs.com/qyNwCQAAAACR8mTJAAAAACb%2Fv%2F2F%2F%2FwD...
```

Every existing branch returned null, the console said "No event ID resolved", and a scan had no key to store under — a parser alone would not have been enough. The token is taken as the leading run before the first percent-escape, which is also what prefixes the `/veritix/` api path and the `onsaleID` on every marketplace call.

Reading it back in the service worker needed the RAW query string. `searchParams.get()` percent-decodes, so `…ACb%2Fv%2F2F` came back as `…ACb/v/2F`, the cut never happened, and stripping the slashes produced a token neither the adapter nor the popup ever generates. Seats would have been stored under a key the dashboard does not look up — which presents as capturing nothing, with no error anywhere.

**Unverified:** whether the token is stable across visits. If it encodes session state rather than the event, a later visit gets a fresh key and seats scatter across storage.

### Curated Venue Tiers Were Silently Missing

Not AXS-specific, though AXS is where it showed. The curated maps are keyed by the bare number a venue prints on a ticket — `330` — while marketplaces prefix the level: AXS ships `Upper Level 330`, Vivid Seats ships `Section 208`. The exact lookup missed every one, and the miss was invisible: the venue itself resolved, so the dashboard reported "149 mapped sections" for Arrowhead Stadium while every seat fell through to the section-text heuristic.

`tierFor()` now tries the trailing number after the full name. `Upper Level 330` went from `Upper (300s)` to `Cat M - Upper Corner`. The full name is tried first, so a venue whose map genuinely keys the long form still wins; lettered sections keep their letter, so `330A` and `330` are not merged.

Worth re-checking any site where tiers looked wrong — every source that decorates the section name was hitting this.

### AXS: Section Numbers Only

The dashboard read `Block Upper Level 330 · Upper Level` — the level twice, because it is already the Area column. The block is now the section number alone. Stadium section numbers do not repeat across levels, so the number is unambiguous, and it is exactly what the curated tier maps are keyed by. Sections with no number keep their name.

### The Probe Says Whether It Is Armed

`BUILD_STAMP` only changes when `tools/package.py` runs, so on an unpacked build it is identical before and after an edit and cannot tell you whether `chrome://extensions` was reloaded — despite a comment claiming a mismatch means it was not. A capture came back with no probe output at all and the stamp matched either way. Every load now states it:

```
[FIFA Ticket Scout] discovery probe ARMED for "AXS" — every response will be dumped as [AXS-PROBE]
[FIFA Ticket Scout] discovery probe is DISARMED — if you expected probe output,
                    this is not the build you edited; reload at chrome://extensions
```

The first version of that line was a function called from the site if/else chain, which reads `DISCOVERY_SITE` inside its temporal dead zone and threw on load for every AXS page. `injected-load-check.js` caught it — the same failure mode as the `isTicketmasterAM` regression, and the reason that suite exists.

### Tests

33 suites, up from 29. New: `axs-check`, `axs-parse-check`, `axs-e2e-check`, `tier-section-check`.

`tm-account-manager-check` was asserting that no OTHER site had the discovery probe armed. That is a fact about whichever site is in bring-up, not about Account Manager, and `package-check.js` already fails the build while any probe is armed — so mapping a new source broke an unrelated suite for a reason it could not explain. Scoped back to AM.

---

## September 3, 2026 — v2.7.0

### Marketplace Adapters: Vivid Seats and Gametime

Two more sources, both passive capture, bringing the count to nine. Same shape as the four before them: an adapter that recognises the event page and resolves its id, `injected.js` routing the capture, `background.js` normalising the response.

**Vivid Seats** — `GET www.vividseats.com/hermes/api/v1/listings?productionId=<id>`. 455 listings on the event it was mapped against, matching the page's own stated `listingCount`. Each listing carries every value twice, once abbreviated and once spelled out (`s`/`sectionName`, `r`/`row`, `q`/`quantity`); the long name is preferred and the short one is the fallback.

Two fields needed care. `aip`/`allInPricePerTicket` is the all-in price and `p` is pre-fee — a 42% gap on the cheapest row — so the all-in figure is what gets reported, and `FEE_MULTIPLIER_BY_SITE` stays at 1.0 because the fee is already inside it. And `m` is the list of purchasable splits, not a count: reading it as quantity would turn a one-seat listing that sells in 1,2,3,4,5,6 into six phantom seats.

The near-miss endpoint `/hermes/api/v1/badging/productions/<id>/sold/listings` also ends in "listings" and returns an empty array, so the path is matched in full rather than on the word.

**Gametime** — `GET mobile.gametime.co/v3/listings/<eventId>?all_in_pricing=true&quantity=N`, plus `/v1/events` for identity. It is the only source here that publishes seat NUMBERS on resale listings; every other marketplace stops at section and row.

Prices are in **cents** (`price.total: 3000` is $30.00), which is worth stating plainly because reading them as dollars produces figures that look plausible next to a genuine premium listing. `available_lots: [2]` is the list of purchasable lot sizes, not a count — it happened to equal `seats.length` on the sampled row, so a parser reading the wrong field is right by luck there and wrong on any multi-lot listing.

The listings payload carries no event name, date or venue; those exist only in `/v1/events`, which a single page load fetches several times, once for this event and again for a hundred other fixtures at the same venue. Events are indexed **by id** rather than taking `events[0]`, or a neighbouring game would name this one.

### Gametime: The Page's Request Is Filtered

`/v3/listings` honours the page's quantity selector and returns only listings sold in that lot size, so a single capture is a slice — 282 listings out of 766 on the event this was measured against.

`quantity` cannot simply be dropped: the endpoint answers HTTP 400 without it. So it is swept, one request per lot size 1 through 8, with responses merged and duplicates dropped by listing id. That recovered 484 listings the page never asked for, `quantity=2` alone accounting for 248 of them.

The follow-up also needed a retry ladder. The page is served from `gametime.co` while the API lives on `mobile.gametime.co`, so the request is cross-origin, and there a credentialed fetch is rejected outright whenever the server answers `Access-Control-Allow-Origin: *`. It surfaces as a bare "Failed to fetch", which previously ended the whole follow-up. Four combinations are now tried in order, fidelity first, each refusal named in the log; the one that works is remembered so an eight-request sweep does not re-fail its way down the list eight times.

### Unnumbered Seats Were Being Dropped From the Dashboard

Not new, and not specific to either new source. `buildAllClusters` tracked consumed seats by `seat + "_" + block + "_" + row`, so every seat WITHOUT a number in the same block and row shared one key and all but the first were skipped as already used.

That is most of the inventory on several sources: TickPick, StubHub and Vivid Seats publish no seat numbers at all and store `""`, and Gametime returns `"*"` for seats it will not disclose. A Gametime listing of four unnumbered seats in one row displayed as one seat. Seats are now tracked by object identity, which is what "have I used this seat" actually means.

Unnumbered seats in the same block, row and price are indistinguishable, so they share one row carrying a count rather than repeating as N identical lines. That row reports a **together-count of 1** however many seats it holds: nothing establishes that they adjoin — they may come from different listings — and offering seven of them as "7 together" would send someone after a block that does not exist. Real consecutive numbers still claim adjacency, because there the data supports it.

### Open: Implausible Seat Numbers on Gametime

"Seats 999-1000" appeared in one block. Blocks do not hold a thousand seats, so either Gametime uses high values as a placeholder for pairs it will not name, or something is misreading them.

Unresolved, and deliberately not guessed at. The parser now reports every seat number at or above 900 together with how many distinct blocks and rows they appear across, because that is what separates the two explanations: a placeholder repeats a handful of values across many unrelated blocks, real seats are scattered and confined. The seats are stored either way — dropping real inventory on a hunch is worse than showing a number that looks odd.

### Discovery Probe: Long Rows Were Cut Off

Sixth blind spot found in this probe, and the same shape as the five before it: a limit that was fine for every site that happened to fit. Array samples were capped at a flat 1000 characters, and a Gametime listing runs past it — so `seats` and `spot`, which is to say the section and the row, were invisible. It cost a round trip.

The top-scoring candidate's first row now prints up to 4000 characters, runners-up keep the short cap so one array cannot push the real payload out of the console buffer, and any truncation says so instead of ending mid-object.

Separately, the follow-up's inventory-total heuristic walked into the listings array and read a Gametime listing's `price.total` of 3000 — cents — as a reported total of 3000 listings. Harmless on that event, but on one with more listings than its top price in cents it reads as "the first response already holds everything" and cancels the follow-up silently. A total is a sibling of the collection it counts, never a field inside its elements.

### Tests

29 suites, up from 20. New: `vividseats-check`, `vividseats-parse-check`, `vividseats-e2e-check`, `gametime-check`, `gametime-parse-check`, `gametime-e2e-check`, `gametime-followup-check`, `seat-collapse-check`.

The parser fixtures are rows copied verbatim from the captures rather than retyped, which earlier work established as the difference between a suite that catches things and one that agrees with a mistake. The two e2e suites load `background.js` into a stubbed service worker and inspect what reaches storage — the only checks that would catch the right helpers wired together wrongly.

`injected-load-check` was hardened after a site shipped with its flag, capture guard and discovery tag all correct and its branch missing from the site if/else chain: the chain ends in an `else` that returns before installing the fetch and XHR hooks, so the script bailed on load. The old assertion passed anyway, because "Unknown ticketing site" also contains "FIFA Ticket Scout". Each supported site is now checked for recognition and for hooks separately.

---

## August 20, 2026 — v2.6.2

### Marketplace Adapters: SeatGeek, StubHub, Evenue, TickPick

Four more ticket sources alongside Ticketmaster, each following the same shape: an adapter that recognises the event page and resolves its id and identity, `injected.js` routing the capture, and `background.js` normalising the response into the `{ block, row, seat, area, category, price, exclusive }` records the dashboard already consumes.

`event-info.js` was factored out during the SeatGeek work so every adapter reads event name, date, and venue the same way — JSON-LD first, then `og:title`, then `document.title`.

Capture is passive wherever forging a request would mean impersonating a session. SeatGeek's page already fetches `/api/event_listings_v2` on load, so the extension reads that rather than issuing its own request and walking into `scrape_uuid`, Talos, and DataDome. StubHub and TickPick emit listings rather than individual seats, so a listing without enumerated seat numbers expands into that many rows with a blank seat and, for StubHub, a `seatRange` — inventory the dashboard should be counting is not dropped just because the seats are not named. Evenue ships a header row alongside its data and the seat payload prefixes sections with a level (`KU:101`), which is stripped to `101`.

*Written from the code and commit history rather than from release notes — worth a read before publishing.*

### Flat Per-Ticket Fees

Fees were modelled only as a per-site multiplier, which cannot describe Evenue: its price-level table quotes a base price and the site adds a fixed amount per ticket, so the whole board read low by the same dollar figure at every price point. `centsToUSD()` now applies a flat fee after the multiplier, via `FEE_FLAT_BY_SITE`.

**The evenue value is provisional and stays that way.** 5.00 was measured against one Virginia Tech event, not read from the source. The GraphQL payload does carry a `TIERED FEES` field, which looked like the real table — but logging its value showed it empty (`{}`) on this event, so the fee is not published anywhere the passive capture can see it. It is most likely a per-ticket service fee added at checkout.

That leaves a constant, and a per-SITE one standing in for what is really per-VENUE. It is wrong the moment a second school is tried. If it needs to vary, `scan_config` — already fetched from Supabase on every load — can carry it without a release.

### Evenue: Join Prices From the Price-Level Table

On Virginia Tech's Paciolan build every seat row carries `SLP_PRICE=null`, so all 63,225 rows were dropped and the popup sat on "Waiting for listings" against an event that plainly had seats. Kansas, the build this was written against, puts the price inline. VT instead carries it in a GraphQL payload at `data.discovery.eventDetailMPT[]`, under `PL_PT_PRICES` — price level by price type — with `PRICELEVELCD` on the seat row as the join key.

That payload is found by CONTENT — any object carrying `PL_PT_PRICES`, or both `SEASONCD` and `ITEMCD` — rather than by walking a path. Paciolan names its GraphQL result keys with a space in them: the container is literally `data["discovery eventDetailMPT"]`, not `data.discovery.eventDetailMPT`. A path lookup found nothing, logged the payload as unrecognised, and left the seat payload held for a table that never arrived.

It is then turned into a `priceLevel -> price` map stored on the game. When a seat row has no inline price, the level is looked up. `SEASONCD` + `ITEMCD` in the payload reconstruct the same event id the seat url produces (`F26` + `01` -> `F26:01`), so prices attach to the right event without depending on the url shape.

The inner structure of `PL_PT_PRICES` is not documented anywhere visible, so the extractor walks it and accepts what it finds: a flat `level -> price` map, a `level -> {priceType: price}` map (cheapest wins), or rows carrying the level and price as fields. Level keys are matched as one-to-three alphanumerics — the codes are `"1"`, `"12"`, `"A"` — because a looser pattern invented a bogus level out of a container name AND stopped the walk before reaching the real ones. When nothing usable comes out, the raw shape is logged rather than the event silently staying empty.

Cents versus dollars is decided once per map, from the numbers: any decimals mean dollars, otherwise a maximum at or above 2000 means cents. Getting that wrong is a 100x error on screen, so the decision is stated in the log next to the first few levels it produced.

Seat and price payloads can arrive in either order. Prices normally come first on this build, but when they do not the seat payload is held in memory and re-parsed once the table lands, rather than waiting for a reload.

The "not the seat array" log now describes bodies five levels deep rather than three, which is what it takes to see inside `PL_PT_PRICES` rather than just its name.

`describeShape()` recursed into arrays but not objects, so every GraphQL body logged as `{data}` and deepening it changed nothing — which cost a diagnostic round. It now recurses into both, which is what surfaced `PL_PT_PRICES` at all.

### Service Worker Logs Reach Download Logs

`injected.js` mirrored its console output into storage via `content.js`, so Download Logs showed the page side of a capture. The service worker wrote only to its own console, behind `chrome://extensions` → "service worker" — a place nobody thinks to look. The effect: a payload that was captured fine and then REJECTED by the parser produced exactly the same evidence as a capture that never happened.

`bgLog()` now writes both. Same 1000-line cap and batching as the page side.

The Evenue parse failures say what they actually found rather than only what was missing. Its header row is located by sniffing for known column names, so a school whose columns are named differently lands in the same branch as an empty event: the log now names the payload shape, lists each element's shape, and prints any element that looks like column names. A missing required column reports the columns that ARE present. The success line — seat count and row count — is relayed too, since that is the one that says parsing worked.

Paciolan's page makes ~18 calls to `/pac-api/consumer/gql`, so the "not the seat array" line is reported once per path rather than once per response.

### Evenue: Match Paciolan Endpoints Across Schools

Evenue support was confirmed against one school's instance (Kansas, `/event/F26/02`, `/pac-api/seat-availability/`), and the capture pinned that exact path. Paciolan builds differ between schools, so on another school a near-miss like `/pac-api/seat-availability-v2/` was invisible and the popup sat on "Waiting for listings…".

Capture now matches `/pac-api/` generally and lets the payload shape decide, which is what `background.js` was already checking. Event ids are pulled by `evenueEventIdFromUrl()`, which handles `event-id/<id>` in the path, `?eventId=` / `?event-id=` in the query, a colon-joined id sitting bare in the path, and the URL-encoded form of each — all normalising to `<season>:<code>` with any leading venue/distributor segment dropped (`977:F26:02` → `F26:02`).

A `/pac-api/` response that is NOT the seat payload now logs its path and top-level shape instead of being dropped in silence, and one that looks right but yields no event id says so by name.

The candidate-endpoint recorder no longer filters to JSON. Evenue is a legacy CGI platform whose inventory can arrive as server-rendered HTML, so a JSON-only filter went blind on exactly the site most likely to need it; content type is now recorded and reported alongside each candidate rather than used as a gate.

### Fix: Stale Event Name After an In-Page Navigation

Switching to another event without a full page reload left the popup showing the previous event's name over the new event's seats.

`readEventInfo()` reads JSON-LD first because it is structured and unambiguous. But sites render that block server-side and client-side routers generally do not replace it, so after an in-page navigation it still describes the event you came from. `og:title` is rendered the same way and goes stale with it.

A JSON-LD node is now trusted only when its own `url` (or `mainEntityOfPage`) points at the page actually being viewed. Comparison is on path plus the event-identifying query params — Evenue keys events off the query string while the others use the path — normalized for trailing slashes and case so cosmetic differences do not read as a different event. A node carrying no url of its own cannot be checked and is kept, since rejecting those would discard the only source on pages that work fine. When the page's own node is missing, the name falls back to `document.title`, which is the one thing a client-side router does keep current.

`background.js` now MERGES event info into the stored match instead of replacing it. The fallback read returns a name but no date or venue, and overwriting outright would null the venue and silently drop that event back to heuristic tiers. The game key is per-event, so what is already stored belongs to the same event and is safe to keep.

Known limitation: on an in-page navigation to an event never seen before, the name is correct but date and venue may be unavailable until a full reload, so tiering falls back to the heuristic. The Group by hint reports that as `unmapped · heuristic` rather than hiding it, and a reload fills it in permanently.

### CSV Filenames Name Their Source

Exports are now prefixed with the site they came from:

```
stubhub_Nebraska_Cornhuskers_vs__Iowa_Hawkeyes_20260820_1435.csv
tickpick_Nebraska_Cornhuskers_vs__Iowa_Hawkeyes_20260820_1435.csv
fifa-resale_Portugal_vs__Spain_20260820_1435.csv
fifa-lms_Portugal_vs__Spain_20260820_1435.csv
```

The site leads rather than trails so exports of one match from several sites sort together by source instead of interleaving. `resale` and `lms` get distinct tags — they are different FIFA sites with different prices, and the file's `# Site:` header already told them apart. An unrecognised site slugs its own name rather than going anonymous.

The slugs are a separate map from `SITE_BRANDS`, which is display copy ("StubHub Scout") and collapses resale and lms into one name.

### Fix: Venues Whose Key Carries a Disambiguator

Nebraska's 122 curated sections were not reaching the popup. TicketPortal stores that venue as `memorial stadium - ne` — a hand-typed suffix distinguishing it from every other Memorial Stadium — and no marketplace ever writes it, so `"Memorial Stadium"` matched nothing and fell back to the heuristic.

Venue matching already handled the incoming name being LONGER than the key (city suffixes). This is the reverse: the key is longer than the name. `venueKey()` now also indexes each key by its base name, the part before a trailing `" - "`, and resolves from there. Four venues in the current export are affected: `memorial stadium - ne`, `tiger stadium - baton rouge`, `the midland theatre - mo`, and `darrell k. royal - texas memorial stadium`.

Ambiguity is never guessed. A base name is only accepted when exactly one key carries it, or when exactly one candidate's disambiguator also appears in the incoming name — so `"Memorial Stadium, Champaign, IL"` picks Illinois, while a bare `"Memorial Stadium"` with two candidates stays unmapped and falls back to the heuristic. Labelling seats with another stadium's categories is worse than showing generic bands.

The no-separator shape is covered too: `"Memorial Stadium Lincoln, NE"` resolves the same way `"Bobby Dodd Stadium Atlanta, GA"` already did.

Phase 3 of the test suite now swaps in a fresh fixture object for every change rather than mutating the live one. `venueKey` and the base-name index both cache against the identity of `VENUE_TIER_DATA`, which is sound because the extension never mutates it — but an in-place edit in a test would have been served stale results and verified nothing.

### Fix: Scan Button Broken on the Passive-Capture Sites

`startScan()` branched for Ticketmaster and then fell through to the FIFA path for everything else. On StubHub, SeatGeek, Evenue, and TickPick that path looked for a `perfId` in the url, found none, picked whichever game happened to be first in storage, checked it for a `productId` those sites never have, and reported *"Browse to a match seat map first so the extension can detect the game IDs"* — a message about a mechanism that does not apply to them.

Those four sites have no scan to start: `injected.js` reads the inventory out of the page's own network traffic. So they now get their own branch that reloads the tab with `bypassCache: true`, which is what actually re-runs the capture, and says so. Cache bypass matters — a response served from cache never reaches the fetch hook, so a plain reload can look like a dead capture.

### Capture Diagnostics

The passive-capture pipeline failed silently in two different ways that looked identical to "this event has no seats": nothing matching `MATCH_PATTERNS` logged nothing at all, and a match that was not JSON landed in a bare `catch {}`.

Both are now reported through the existing log relay, so **Download Logs** picks them up: a per-response tally of how many were seen, matched, parsed, and forwarded, plus one line per captured response naming the body's top-level keys — which is what `background.js` routes on, so a shape mismatch (`items` for StubHub, `listings` for SeatGeek and TickPick) is visible rather than inferred.

When nothing matches, the log also ranks the largest JSON responses the page did fetch. That answers "then which endpoint should we be matching?" on the first run, rather than requiring the `DISCOVERY_SITE` constant to be edited and the page reloaded a second time. The recording stops as soon as anything matches, so it costs nothing once a site works.

### Cross-Site Seat Tiers

Ported the venue tiering from the TicketPortal ticketboard so marketplace listings can be grouped and compared the way FIFA listings already are.

The FIFA sites carry a real `category` (CAT 1/2/3/4). The five marketplace adapters do not — each stamps a constant (`"resale"`, `"primary"`, `"standard"`), which made the popup's category breakdown a single meaningless bucket on those sites. `tiers.js` derives a seating tier from the section text instead, so a Ticketmaster "Section 315" and a StubHub "315" land in the same band.

It resolves in three steps: a saved whole-section rule for the venue, then a row-band rule whose range contains the row, then the `tierOf()` section-text heuristic. `venue-tiers.js` holds the saved rules as a build-time export — the two repos are separate Supabase projects, so there is no live read — and it currently ships aliases only, meaning every listing takes the heuristic path for now. Row bands rank both letter rows (A–Z, then AA behind Z) and numeric rows.

The tier lands in a **parallel `tier` field**; `category` is never overwritten, so nothing that reads FIFA categories changes. CSV export gains a `Tier` column, derived at export time for seats scanned before this shipped.

Venue aliases fold FIFA's tournament names onto the sponsored names marketplaces use ("Dallas Stadium" → "at&t stadium"). These were seeded by hand and are flagged in-file as unverified against live venue strings.

### Venue: Bryant-Denny

`Bryant Denny Stadium`, as StubHub writes it, reached none of the 147 sections curated in TicketPortal under `saban field at bryant-denny stadium`. The hyphen and the "Saban Field at" prefix defeat both the alias table and base-name matching, so it fell to the section heuristic. Added as a verified alias, along with the hyphenated spelling.

### Build Stamp

Three separate debugging rounds in this project were spent analysing results produced by an extension that had not been reloaded. A stale build and a change that did not work look identical from a log, and the only way to tell them apart was to notice a line number had not moved.

`tools/package.py` now writes a short hash of the shipped sources into `injected.js`, and every page logs it:

```
[FIFA Ticket Scout] Running on StubHub (passive capture) build 06a95c3c
```

The build prints the same value, so the question is answered by comparison rather than inference. The hash is taken with the stamp line itself blanked out, so unchanged content keeps the same stamp instead of the value chasing its own tail — verified stable across three consecutive rebuilds.

### Fix: A Canonical Slug Url Read as a Different Event

The JSON-LD staleness check compared whole url paths, and Ticketmaster serves the same event at both `/event/Z7r9jZ1A7qIaF` and `/michigan-wolverines-football-vs-oklahoma-sooners-ann-arbor-09-12-2026/event/Z7r9jZ1A7qIaF`. JSON-LD carries the canonical slug form while the address bar often holds the short one, so the block was declared stale and thrown away — taking the event's date and venue with it, and with the venue the seat tiering.

`pageIdentity()` now compares the last two path segments rather than the whole path. That keeps the id and the keyword before it (`event/<id>`, `F26/01`), which tells two events apart without being fooled by a slug prefix. Covered both ways: a slug prefix no longer separates one event from itself, and two different ids under the same slug remain distinct.

### Ticketmaster: Find the Event Id on More Page Shapes

A Ticketmaster page reported `No event ID on this page — adapter idle`, and unlike every other adapter this one did not log the url it had failed on, so there was nothing to act on. It does now, along with the canonical link.

**Ticketmaster ids can contain hyphens.** `Z7r9jZ1A7-3jg` was truncated to `Z7r9jZ1A7` — a nine-character value that looks like a plausible id and 404s on the facets endpoint, while Ticketmaster's own request used the full hyphenated one. Only visible because the adapter now logs the url and the id length beside the id it resolved; before that, a truncated id and an unsupported event were the same symptom.

**Ticketmaster uses two id formats and this code only knew the older one.** A live Michigan Stadium event is `/event/Z7r9jZ1A7qIaF` — alphanumeric and mixed case — while the code matched `[A-F0-9]`, which cannot contain `Z`, `j` or `q`. Every current-format event therefore reported "no event ID" and the adapter sat idle. Both formats are now accepted, at 8+ characters so a short path segment cannot be mistaken for an id.

Extraction only ever looked at `/event/<hex>` in the path plus one meta tag. It now also reads the id from the query string (`eventId`, `event_id`, `id`, `event`), from the canonical link and `og:url`, and from JSON-LD — a resale or VVS flow can land on a path with no `/event/` segment while the real event page is still named in the markup. Ids must be 12+ hex characters so a short path segment or tracking value cannot be mistaken for one, which the previous `[A-F0-9]+` would have accepted.

The popup mirrors the url-based shapes through a shared `ticketmasterEventIdFromUrl()`, used by both the page detection and the scan button so they cannot drift apart.

One limitation worth stating: the popup can only see the tab's url. On a page where the id exists solely in the DOM, the adapter will resolve it but the popup will not recognise the page, so the empty state and the scan button stay inert. Closing that needs the adapter's resolved id relayed through to the popup, which is not wired up.

### Fix: Popup Froze After About a Dozen Events

`enforceGameLimit()` only bounded storage for free users; licensed ones kept every event they had ever opened. Each capture rewrites the whole `games` object, and a single StubHub sweep produces a dozen or more captures — so by roughly the thirteenth event the extension was serialising megabytes of seat data on every response and locking up. `chrome.storage.local` is a 10MB quota without the `unlimitedStorage` permission, which this extension does not request.

Licensed users now keep the eight most recently scanned events; older ones are evicted, and the eviction is logged. The event being written always survives. Free-tier behaviour is unchanged.

### Fix: "Extension context invalidated" Spam

Reloading the extension leaves the OLD content script running in every tab that was already open, with a dead `chrome.runtime` behind it. Every relay call then threw `Extension context invalidated` — unhandled, once per captured response, from inside a listener the page's own fetch chain runs through.

There is nothing to recover: the script is orphaned until the tab reloads. It now checks for a live context, goes quiet, and says so once, telling you to refresh. Every `chrome.runtime` and `chrome.storage` call in the relay goes through that check.

The guard sits at the top of the file because the seat-preselect bridge runs at `document_start` and calls it: `let` is not hoisted, so declaring it further down would have been a temporal-dead-zone error on exactly the pages that use preselect.

### Fix: StubHub Batches Returned a Shape Nobody Read

The batch sweep worked on its first live run and was thrown away by the code that received it. Asked for ten listing ids, StubHub answered:

```
array(10 of {id, eventId, section:"833", sectionId, sectionMapName, sectionType, row:"25", seat:"19_20", …})
```

A BARE ARRAY of listing objects — where the page's own request answers with `{items:[...]}`. Both `listingsOf()` in the sweep and the routing in `background.js` read only `items`, so ten real listings counted as zero, the sweep stopped on its first batch, and the diagnostic reported the endpoint as refusing to answer. It had answered.

Both now accept either shape. The diagnostic that caught this is the same one added the round before, which printed the array it was ignoring.

The sweep also feeds itself. Every batch response carries listing ids of its own, so ids discovered along the way are queued and swept too — which is what reaches listings in sections the page never requested. On a live event the first response held ids for 280 listings out of 534 reported; the queue keeps going from there, stopping when it runs dry, when a batch fails, when three consecutive batches are all duplicates, or at the batch cap. If it stops with ids still queued it says how many.

Batches also got bigger. The page asks ten at a time, but the endpoint takes a list: 351 ids is 36 round trips at ten and 15 at twenty-five, and fewer requests is gentler on a protected endpoint. If a larger batch comes back empty on the first try, it retries once at exactly the size the page itself uses before concluding anything — the endpoint may simply cap how many ids it accepts.

### StubHub: Batch Diagnostics

A batch that comes back with no listings now names the response shape before stopping. An accepted-but-empty reply and a rejected request are indistinguishable otherwise, and they point at different fixes.

A batch of pure duplicates no longer aborts the sweep either: real listings that were already captured are not a failure, so it continues and gives up only after three consecutive duplicate batches.

### StubHub: Fetch the Rest of the Inventory

StubHub answers with a FILTERED subset: the query string on its inventory request carries sections, rows and quantity, so one capture is a slice of the event. Everything did arrive eventually, because `background.js` merges each capture into the stored seats — but only as fast as someone clicked around the page, which is not a usable way to see an event.

**The endpoint is a detail fetch, not an inventory fetch.** A live request is:

```
POST /<slug>/event/160067961/?quantity=2
{Method, EventId, Quantity, EstimatedFees, InstantDelivery, ListingIds}
```

`ListingIds` is the point: the page already holds all 591 listings and asks for ten at a time as you scroll, which is exactly why clicking around slowly fills the dashboard. So the field to remove is `ListingIds`, not `Quantity` — removing Quantity returned zero listings, and stripping the query string returned an HTML page rather than JSON. Both were measured, not guessed.

All three body variants were then measured against a live event and all three returned zero listings: the endpoint refuses to answer without `ListingIds`. It cannot be widened.

So the approach inverted. Hovering a section makes the page request that section's listings, and they appear in the dashboard — which means the page already holds every listing id and hands them over ten at a time. The ids are now harvested out of the response and requested in batches, doing programmatically what the hovering does by hand.

Ids are matched by key name rather than a fixed path, since they may sit under `ListingIds`, `listingIds`, or as `id` on objects inside a listings array — and `venueConfigId` and the ids of listings already captured are excluded. Batches use the same size the page itself asked for, capped at 30, so a large event cannot become hundreds of requests at a protected endpoint. The sweep stops as soon as a batch adds nothing new or one fails.

If the response turns out to carry no ids beyond the ten already captured, that is stated plainly: the full set lives in the page's own state rather than in any response, and reading it needs a different approach. The body variants remain as a fallback, and StubHub keeps ranking every response it sees.

Alongside this, every StubHub response now has its top-level arrays counted with its size — `items=10, sections=42, seats=591` — so a full set hiding under a key nobody reads is visible rather than inferred.

The filters ride in the POST body, not the query string. A live response echoes the request back as `{items, quantity, isInitialQuantityChange, sortBy, sections, venueConfigId, sectionIds, seats, …}`, so broadening by editing query parameters could never have worked. The request itself — method, url and body — is now remembered alongside the headers, and the first strategy re-posts it with the filter fields removed: sections, rows, zones, price bounds, and `quantity`, which narrows to listings seating exactly that many and is the main reason a first load shows a slice. `venueConfigId` and `sortBy` are left alone; they identify or order the event rather than narrow it.

Query-string strategies remain for sites that filter that way: drop the filter parameters, widen a page-size parameter, then walk page indexes until a response adds nothing new. All stop as soon as the reported total is reached.

The request is now logged in full — method, path, query string and body field names. `noteCapture()` strips the query for brevity, which had hidden exactly the evidence needed here. And `followUpDone` is set only once the request has been parsed: setting it earlier meant an early return disabled follow-up for the whole page while logging nothing, which is indistinguishable from the code never running.

It runs in the page's own context with the headers the page itself sent, so it is that request repeated rather than a forged one. That matters — this endpoint sits behind Talos and DataDome, and building a request from scratch is precisely what the adapters were written to avoid.

Totals are discovered rather than assumed: the largest number under a total-looking key at any depth, explicitly ignoring `per_page`, `page_size` and `total_pages`, which look like totals and are not counts of listings. New listings are tracked by id (`id` or `listingId`) so a broadened response that repeats what was already captured counts as adding nothing and stops the walk.

Bounded in every direction: one pass per event, ten follow-ups at most, a stop at the reported total, and a stop when a response adds no new ids. If nothing is recognised in the query string it says so and does nothing, leaving the click-to-populate behaviour underneath.

Only sites that need this are listed. SeatGeek returns its full set on the first request, so it is deliberately absent — extra requests to a bot-protected endpoint for no gain is a bad trade.

### AXS: Site Integration (No Parser Yet)

AXS is wired through every layer the other sites use — host permissions and content scripts, `axs-adapter.js` for event identity, site discrimination in both the popup and the service worker, brand, labels, CSV filename tag, fee entries, passive-capture empty state, and the reload-instead-of-scan path.

**It does not yet produce seats.** Inventing field names for a payload nobody has seen is exactly how the Evenue integration lost several rounds, so `background.js` reports the path, size and shape of whatever arrives, five levels deep and once per distinct shape, and the parser follows from that.

Capture targets `/veritix/` — AXS's ticketing engine. Its `start-flow/v1` response is the largest JSON the ticket page fetches (611KB on a live T-Mobile Center event), on the same opaque event token as the page url. The first guess at `/api/` matched only skins, tokens and map-viewer cookie checks: `/veritix/` does not contain `/api/`, so the inventory was never captured. The 1.2MB payload from `3ddvapis.com` is deliberately not matched — that is seat-map geometry, not inventory.

AXS stays flagged as unconfirmed, so the candidate ranking keeps listing everything the page fetched even now that something matches. Narrowing the pattern cannot hide a wrong guess.

Capture is passive, like SeatGeek and StubHub. AXS fronts its purchase flow with a queue and bot protection, so issuing our own inventory request would mean forging session state.

AXS has two url shapes and the buying flow uses the second one. Browse pages carry the id in the path (`www.axs.com/events/1234567/slug`), but the ticket flow runs on **tix.axs.com**, where the path is an opaque encoded blob and the event id is the `e` query param:

```
tix.axs.com/nZA9NwAAAAABIj1H…?c=axs&e=92678159754876303&rt=AfterEvent
```

Confirmed against a live T-Mobile Center event. `e` is a one-letter parameter name, so it is only accepted with 6+ digits — enough that a pagination or flag value cannot be mistaken for an event id. The adapter and the popup each implement this, as they do for every site, and both were checked against the same urls to confirm they agree, including the cases that must NOT resolve.

### Fix: The Capture Summary Repeated Forever

The summary fired after 12 seconds, cleared its timer, and the next response scheduled another — so on a ticket page, which polls and beacons continuously, it repeated every 12 seconds for as long as the tab stayed open. Making unconfirmed sites reprint the full candidate ranking each time turned that from noise into a flood: seven identical ten-line rankings in one session.

It now reports twice at most — once early enough to be useful, once more only if the page kept loading things worth seeing — and skips the second when nothing has changed since the first. The final line is marked as such. Counting continues either way, and every captured response still logs its own line.

### Fix: A Match on Noise Suppressed the Endpoint Report

Candidate recording stopped as soon as `MATCH_PATTERNS` hit anything. That is right once a site works, but on AXS the deliberately broad `/api/` matched eight skin, token and cookie-check responses from the 3D Digital Venue map viewer — none of them inventory — and that was enough to suppress the report that would have named the real endpoint. The first AXS load produced no ranking at all.

Sites whose endpoint is still unconfirmed now keep recording regardless of what matched, and rank everything the page fetched rather than only the unmatched remainder. A match means nothing until a parser exists to act on it.

### Refactor: One Passive-Site Table

`showEmpty()` took seven positional booleans and was about to take an eighth, with four near-identical branches differing only in a site's name. It now takes a single `detected` object, and the passive sites share one branch driven by `PASSIVE_SITE_LABELS` — the single list of which sites are passive, also read by the reload-instead-of-scan path. Adding a site is now one entry rather than four parallel edits and a positional argument nobody can read.

### Shared Venue Categories

An import applied only to the browser it was done in. Categories can now be published to every install without a store release.

`tools/build_venue_tiers.py` also writes `venue_categories.json` at the repo root, the same data as the shipped mapping in JSON (108 KB, 22 venues). Committing and pushing it is the publish step: the extension fetches it on load, caches it for an hour, and falls back to the cached copy — then to the shipped mapping — if the fetch fails. Nothing breaks when the repo is unreachable.

Three layers, lowest first: **what shipped in the build**, then **the published set**, then **this browser's own import**. A local import wins for the venues it names, which keeps the Import button useful for a venue not yet published, and the published set fills in everything else. A venue in the published set replaces that venue wholesale rather than merging section by section, since both come from the same generator and the published one is the newer truth.

### Fix: Remote Config Pointed at the Upstream Repo

`scan_config.json` and `version.json` were fetched from `david-dirring/fifa-ticket-scout` — the upstream repo this one was forked from, not this fork. Two consequences, both live:

The update banner could never fire. Upstream's `version.json` reads `2.2.0`, below every version shipped here, so the comparison always said "up to date" — and had upstream published a higher version, this fork's users would have been prompted to update to someone else's release.

Upstream also controlled this fork's scan timing: the stealth/cautious/balanced delays, tile size and retry cooldown all came from their `scan_config.json`.

Both now come from a single `CONFIG_REPO` constant, which the venue category file uses too. Forking again is a one-line change rather than three scattered URLs.

### Import Categories From the Popup

An **Import Categories** button in the actions row takes the same CSV the build script does, so a venue can be mapped without touching the repo or rebuilding the extension. Below it, a line reports what is currently imported — sections, venues, row bands, and the venue names — with a **Remove** control that restores the built-in mapping.

`extension/venue-import.js` is a JS mirror of the build script's CSV reader, deliberately duplicated rather than shared: the two run in different languages, and a file that imports in the app but fails at build time (or the reverse) would be worse than the duplication. It handles quoted fields, so a spreadsheet export with a comma in a venue or category name works. A file is refused whole on any problem, with up to six line-numbered reasons shown, rather than half-applied.

Imported rows are stored raw in `chrome.storage.local` and layered over the shipped `venue-tiers.js` at runtime; the shipped file is never written to. So rebuilding it from the TicketPortal export cannot clobber an import, and removing an import restores it exactly. The overlay is applied in the service worker as well as the popup, so the `tier` stamped onto seats at scan time agrees with what is rendered, and a `chrome.storage.onChanged` listener re-applies it without waiting for a worker restart.

Venue names in an import are resolved through `venueKey()`, the same path a live page's venue takes. A hand-written `Memorial Stadium` lands on the shipped `memorial stadium - ne` rather than creating a second venue that would then shadow 122 curated sections on an exact-match lookup. An imported venue and section REPLACES the shipped rules for that section rather than adding to them, so a correction fixes the mapping instead of stacking a second rule beside the wrong one.

### Import Venue Categories From a CSV

The only way in was the TicketPortal SQL export, which is no help for a venue TicketPortal does not track or for a mapping that needs correcting by hand. `tools/venue_categories.csv` is now a second source, merged on top of the export every build, so an entry there beats the database and survives re-running the export.

```
python tools/build_venue_tiers.py --import my_venue.csv
python tools/build_venue_tiers.py
```

`tools/venue_categories.sample.csv` documents the format and is itself importable. Columns are `venue, section, row_from, row_to, tier, sort`: leave both row columns blank for a whole section, fill them for an inclusive row band, leave `section` blank to set a category's tab position without mapping anything. Column order follows the header row, so optional columns can be reordered or dropped.

Importing a venue+section REPLACES whatever was held for that section rather than adding to it, so re-importing a corrected file fixes a wrong mapping instead of stacking a second one beside it. Sections not mentioned are left alone.

A file is validated whole and refused whole — a silently dropped row is worse than a failed import. The checks are the ones `tests/tiers.test.js` runs against the generated file, moved to where the error can name a line number: two catch-all rules on one section, numeric and lettered row bands mixed in one section, a band running backwards, an unrankable row bound, one category claiming two sort positions, missing venue or tier, and an unparseable sort.

Venue names are resolved the way `tiers.js` resolves them at runtime, including the base-name step. A hand-written `Memorial Stadium` lands on the export's `memorial stadium - ne` rather than creating a second venue beside it — which would have shadowed 122 curated sections with whatever few the CSV held, since the shorter name wins an exact-match lookup. An ambiguous base is left alone and reported rather than guessed.

The TicketPortal export is no longer required. With a category CSV present the build runs from that alone, and with neither it says how to produce either one.

### Export Pipeline for Custom Tiers

The custom per-venue mappings live in TicketPortal's `venue_aliases`, `venue_tiers`, and `venue_sections` tables. An anon read of those returns HTTP 200 with zero rows — RLS filters them, which the `created_by` column and the app's login gate both imply — so there is no live path from this repo, and pulling them needs credentials this build should not hold.

Instead there is a repeatable export:

1. `tools/export_venue_tiers.sql` — run in the **TicketPortal** project's SQL editor, where service_role bypasses RLS. Returns one JSON cell holding all three tables in `VENUE_TIER_DATA` shape.
2. Save that cell to `tools/venue_tiers_export.json` (gitignored — it is a data dump from another project).
3. `python tools/build_venue_tiers.py` regenerates `extension/venue-tiers.js`.

The generator re-normalizes section keys through a Python mirror of `normSec()`, so whatever casing TicketPortal stored lines up with what `tierFor()` looks up — `"Section 101"` becomes `"101"`. It folds venue names through `normVenue()`, merges aliased venues (deduping tiers on name, keeping the lowest sort), drops rules with no tier and sections that normalize to an empty key, and sorts everything for a stable diff. `--stats` prints per-venue rule counts without writing; `--only <venue>` limits output, since TicketPortal tracks venues well beyond the sixteen World Cup stadiums and each unused one is dead weight in the shipped extension.

Curated FIFA venue aliases moved to `tools/fifa_venue_aliases.json` so regenerating never drops them, split into `verified` and `unverified` groups. They are merged on top of the database aliases, so a hand fix beats a stale row.

### First Real Export

The TicketPortal export landed: **22 venues, 1584 sections, 1623 rules, 75 row bands.**

Exactly one is a World Cup venue — **Arrowhead Stadium**, with 149 hand-curated sections (`Cat A - LL Chiefs Center 3`, `Cat F - LL Endzone`, `Cat J - Club Endzone`). The other 21 are college football stadiums, Sphere, and theatres. They still earn their place: the Ticketmaster, StubHub, SeatGeek, TickPick, and Evenue adapters are not FIFA-restricted, so tiering works on any event at those venues. Shipping all 22 costs 130 KB; `--only "arrowhead stadium"` cuts it to 14 KB if that trade stops being worth it.

Row bands are exercised by exactly one venue, Michigan Stadium, which holds all 75.

**A generator bug, caught by the structural validators rather than in production.** TicketPortal holds the same building twice: `arrowhead stadium` with the curated tiers, and `geha field at arrowhead stadium` with 23 sections of auto-seeded `tierOf()` defaults (`Lower (100s)`, `Club / Mezz (200s)`). The curated alias folds them onto one key, and the first version of the merge concatenated rather than resolved — stacking two catch-all rules on all 23 shared sections, with `tierFor()` taking whichever landed first. Every one of the 23 conflicted, so the auto-seeded default could beat the curated tier.

The merge now resolves: the canonical venue's own rows win, an aliased venue only fills sections the canonical one leaves undefined, and skipped duplicates are reported by source venue. Primary is picked by name match, then by richest mapping, then alphabetically, so runs are reproducible.

Worth fixing upstream: four more venue pairs show the same split without aliases to fold them — `bobby dodd stadium` / `bobby dodd stadium atlanta, ga`, and the same shape for `bridgeforth`, `lane`, and `neyland`. Neither side is curated yet, so nothing is lost today, but aliasing them in TicketPortal would consolidate the mappings.

### Fixes From First Live Use

Three things surfaced testing against a real Arrowhead Stadium event.

**Stored tiers went stale and shadowed the fix.** The popup read `s.tier` and only computed a tier when that was absent. But `tier` is stamped at scan time, while `venue-tiers.js` ships with the extension and changes on release — so seats scanned before a mapping landed kept a stale `Upper (300s)` forever, and the corrected lookup never ran. Symptom: the toggle correctly reported `arrowhead stadium · 149 mapped sections` while the tabs still showed generic heuristic bands. The tier is now always recomputed at render and export time; `normSec` and `venueKey` are both memoized, so the cost is negligible. Background still stamps `tier` on the Supabase payload, where a point-in-time snapshot is what you want.

**Venue names carry city suffixes.** `event-info.js` reads the venue from JSON-LD `location.name`, and marketplaces write `"Arrowhead Stadium, Kansas City, MO"` or append the city with no separator at all — the same shape as `bobby dodd stadium atlanta, ga` in TicketPortal's own rows. An exact lookup misses those silently. `venueKey()` now tries the exact name, then drops trailing comma-separated fragments, then longest-prefix-matches against known venue keys, requiring a word boundary so one venue cannot swallow another. Results are memoized, and the cache invalidates on `VENUE_TIER_DATA` identity so a swapped dataset cannot serve stale keys.

**The heuristic fallback was invisible.** A curated mapping and the section-text heuristic both produce plausible tier names, so a venue mismatch read as working. The Group by toggle now names the matched venue and its section count, or flags `unmapped · heuristic` in Tier mode, and `background.js` logs one `[tiers]` line per scan naming the venue, the key it resolved to, and whether a mapping was found.

Arrowhead resolves to 149 sections — 123 numeric bowl sections plus parking, suites and club areas — across 17 tiers, 14 of them the curated `Cat A - LL Chiefs Center 3` through `Cat N - Upper Endzone`.

### Test Harness

`tests/tiers.test.js` covers the port against the TicketPortal originals — 47 assertions over the heuristic, row-band resolution, alias folding, and ordering.

There is no node on the machines this was built on, so `tests/run.py` drives the suite through headless Chrome instead, which is the browser the extension targets anyway. `tests/runner.html` loads the real `venue-tiers.js` and `tiers.js` in load order and the test file writes a `TIERS-RESULT` marker the runner greps out of the dumped DOM; the runner exits non-zero on failure. The test file detects its host, so `node tests/tiers.test.js` also works wherever node is available.

The suite is in three phases: pure functions, structural validation of the generated `venue-tiers.js`, and resolution against a controlled fixture that replaces the shipped data — so a new export can never break the resolution tests.

Phase two is the one that earns its keep. It catches classes of bad data that would otherwise fail silently at runtime: an alias pointing at another alias (`venueKey()` does one hop, so a chain resolves to the wrong venue), a `tiers`/`sections` key that is itself aliased away so nothing ever looks it up, a section key that is not `normSec`-normalized and therefore unreachable, a section mixing numeric and lettered row bands where `rowRank` makes "row 5 vs row E" a coin flip, and a section with two catch-all rules. All of them pass on an empty file, so they held before the first export and keep holding after.

`tests/syntax.html` parse-checks all twelve extension scripts before the unit tests run, because a parse error in `background.js` stops the service worker from starting and one in `popup.js` leaves the popup blank — both look exactly like "my changes did not apply", and neither is visible until the extension is loaded in Chrome. `tests/run.py` runs it first and stops there if it fails.

Verified in both directions: 68/68 green, and three deliberate corruptions — an alias chain, an unnormalized section key, and mixed band types — each produced a named failure and a non-zero exit. Breaking one branch of `tierOf()` produced three failures across all three of its call paths.

### Group By: Category or Tier

A **Group by** switch above the category tabs flips the whole panel — tabs, price histogram, and cheapest clusters — between the site's own category and the seat tier. Each side shows how many buckets it would split into.

The default is per site rather than fixed: when a site reports fewer than two distinct categories, Tier is selected and a short note says why, because Category would otherwise render one tab covering everything. FIFA, with real CAT 1/2/3/4, still opens on Category. An explicit choice wins and persists alongside the existing filters.

Tabs sort alphabetically in both modes, so a tab sits where you expect rather than moving as seat counts shift. The comparator (`tierNameCmp`) sorts on the ABBREVIATED name, which is what keeps a row-split family together: Michigan Stadium names its splits `Cat A` / `Cat A1` / `Cat A2` with different descriptions after the `" - "`, and sorting full strings would let those descriptions interleave the family. Collation is numeric, so `Category 2` precedes `Category 10` and `Upper (300s)` precedes `Upper (400+)`.

One consequence worth knowing: this replaces the stadium-inward ordering, so the per-venue `sort` column from TicketPortal's `venue_tiers` no longer drives tab order. `tierRank()` is still there and still tested, just unused by the tab strip.

Long tier names abbreviate to their `Cat A` prefix with the full name on hover. Switching modes resets the active tab to All, since the two produce different bucket counts. The category dot only keeps its colour when every seat in a bucket agrees on it — a tier can span several FIFA categories.

**Files changed:** `extension/tiers.js` (new), `extension/venue-tiers.js` (new, generated), `tools/export_venue_tiers.sql` (new), `tools/build_venue_tiers.py` (new), `tools/fifa_venue_aliases.json` (new), `tests/tiers.test.js` (new), `tests/runner.html` (new), `tests/run.py` (new), `.gitignore`, `extension/background.js`, `extension/popup.js`, `extension/popup.html`, `extension/popup.css`

---

## August 13, 2026 — v2.3.5

### Fix: Ticketmaster Seats Imported Without Prices

Ticketmaster seats were landing in the dashboard with no price. Price resolution read only `_embedded.offer`, probing a list of guessed field spellings (`totalPrice`, `faceValue`, `listPrice`, …) because the real field name had never been confirmed against a live response.

A capture of event `0700646BCF6088AD` settled it: price is carried on the facet itself as `listPriceRange`, an array of `{ currency, min, max }` in whole dollars (`371.00`), not cents. A facet groups identically-priced listings, so `min` and `max` are normally equal and we take `min`, preferring the USD entry when an event lists multiple currencies. The `_embedded.offer` probe is kept as a fallback for responses that omit `listPriceRange`.

The offer ids themselves are opaque routing handles — `GN6DCMRVGAYDOOBRGIZHYMJZHAZDCODBGQ2DK` decodes to `3|1250078122|198218a445` — so they were never going to yield a price on their own.

Stored as `dollars * 1000` to match `centsToUSD()` in the popup, which applies a `1.0` fee multiplier for the `ticketmaster` site, so listed prices render through unchanged.

**Files changed:** `extension/background.js`

### Ticketmaster Support

Added Ticketmaster as a second source alongside the FIFA resale site. A new adapter (`ticketmaster-adapter.js`) detects event pages, pulls the event id from the URL and the `c-tmpt` token from cookies, and calls the ISMDS facets endpoint. `injected.js` routes Ticketmaster scans to the adapter and posts the raw response through to the service worker, which does the parsing.

Decoding seats out of a facets response takes two passes. Seats arrive packed into a `places` string under `compress=places`, first as nested bracket groups — `A[B,C]` is `AB` and `AC`, nesting arbitrarily — and each expanded id is then unpadded RFC 4648 base32 over `<section>:<row>:<seat>`, so `GEYDAORTGE5DEMY` decodes to section 100, row 31, seat 23. Verified against a live response: every facet's expanded place count matched its reported `count`.

Two request-parameter details cost real debugging time. `embed` repeats once per value — passing an array to the `URLSearchParams` constructor stringifies it to `area,description`, which the API rejects. And `embed=offer` is what makes prices resolvable at all; without it the response still lists every seat, but each facet references only an opaque offer id.

Site discrimination runs off the hostname (`siteFromUrl`), seats are namespaced under a `ticketmaster:<eventId>` game key, and the popup gained a Ticketmaster empty state plus a `1.0` fee multiplier (its listed prices are already all-in, unlike the FIFA resale site's `1.15`).

**Files changed:** `extension/manifest.json`, `extension/ticketmaster-adapter.js`, `extension/injected.js`, `extension/content.js`, `extension/background.js`, `extension/popup.js`, `extension/popup.html`, `extension/popup.css`

---

## April 20, 2026 — v2.3.4

### Per-License Alert Pick Overrides

Added server-side per-license `maxPicks` overrides so individual users can have a higher pick limit (upon additional purchases) without affecting everyone. The override map lives in `alert_constants.ts`; adding a new entry requires an edge function redeploy. The popup now reads the server-returned `maxPicks` from the `get-alerts` response, so overridden users see the correct slot count in the UI automatically.

**Redeploy:** `supabase functions deploy save-alerts` and `supabase functions deploy get-alerts`

**Files changed:** `supabase/functions/_shared/alert_constants.ts`, `supabase/functions/save-alerts/index.ts`, `supabase/functions/get-alerts/index.ts`, `extension/popup.js`, `extension/manifest.json`

---

## April 19, 2026 — v2.3.3

### Allow Swapping Alert Game Picks + Increase to 6 Picks

Alert picks are no longer permanently locked after saving. Users can now remove a saved match and add a different one. Pick limit raised from 3 to 6. The email lock remains in place. Removed all per-pick lock enforcement from the backend (`save-alerts`) and lock UI from the frontend (lock icons, "picks are final" warning, confirmation dialog).

**Note:** Also update `max_picks` to `6` in `scan_config.json` in the public repo.

**Files changed:** `extension/popup.js`, `extension/background.js`, `supabase/functions/save-alerts/index.ts`, `supabase/functions/get-alerts/index.ts`

---

## April 19, 2026 — v2.3.2

### Fix: Insights Tab Rejecting Pro + Web Licenses

The `get-insights` Edge Function was hardcoded to verify against the Pro + Web + Alerts product ID (level 30), so Pro + Web users (level 20) passed the client-side check but got "License not valid for Insights tier" from the server. Fixed to accept any license level 20+.

### Remote Max Alerts Control

The per-user alert pick limit (`maxPicks`) is now read from `scan_config.json` in the public GitHub repo instead of being hardcoded server-side. To change the limit, edit `max_picks` in `scan_config.json` and push — no Edge Function redeploy or extension update needed. Server-side `MAX_PICKS` raised to 10 as a safety ceiling only.

**Files changed:** `supabase/functions/get-insights/index.ts`, `supabase/functions/_shared/alert_constants.ts`, `extension/popup.js`, `extension/manifest.json`

---

## April 18, 2026 — v2.3.1

### Fix: Map Zoom Triggering DataDome Block

Zooming the seatmap after a scan could trigger a duplicate full scan, causing DataDome to restrict access. Root cause: the `scannedGames` deduplication guard was an in-memory `Set` that was lost when the MV3 service worker terminated after idle (~30s). When the site's own `/seatmap/config` request fired on zoom, the restarted worker treated it as a fresh page and re-scanned.

**Fix:** Persisted `scannedGames` in `chrome.storage.session` (survives SW restarts, clears on browser close). Added defense-in-depth `scanInProgress` flag and 60-second cooldown in `injected.js` to reject duplicate scan commands at the page level. Manual rescans from the popup bypass the cooldown via a `force` flag.

**Files changed:** `extension/background.js`, `extension/injected.js`, `extension/content.js`, `extension/manifest.json`

---

## April 18, 2026 — v2.3.0

### Insights Tab — Market Insights with Two Chart Types

Replaced the "Coming Soon" placeholder with a fully functional Insights tab, powered by a Supabase materialized table (`insights_priced_to_sell`) that refreshes hourly via `pg_cron`.

**Avg "Priced to Sell" (bar chart):** Shows the average price of the cheapest 15% of listings per day over 7 days. Represents what motivated sellers are actually asking. Day-over-day percentage change displayed above each bar. Color gradient dampened so narrow price ranges don't appear misleadingly different.

**Wall Movement (heatmap):** Price distribution grid — days as columns, price ranges as rows. Cell intensity shows what percentage of that day's listings sit in each price bucket. Dark bands = price walls where sellers cluster. Bands drifting down = sellers capitulating. Dynamic bucketing collapses the top 20% (P80+) and mid-range (P50–P80) into single rows, with granular rows in the bottom 50% where walls are most visible. Royal blue color scale with adaptive text color (white on dark, gray on light).

**Filters:** Four multi-select checkbox dropdowns (game, city, team, category) with cascading logic — selecting a city narrows the available games/teams/categories, and vice versa. LMS toggle ("Include Last Minute Sales site") off by default. Knockout games show stage + matchup code in dropdown (e.g. "#73 · R32 · 2A v 2B").

**Info button:** (i) next to "Market Insights" toggles an explanation panel describing the current chart type and noting data is crowdsourced from the community.

**"Current" column:** Rightmost column labeled "Current / Earlier Today" shows data from today's scans, refreshed hourly.

**License gating:** Insights requires Pro + Web tier (level 20), lowered from Pro + Web + Alerts (30). Locked state shows faded preview screenshot background with license key input form — users can activate without switching to the Scanner tab. Same license input added to Alerts locked state.

**Scan-ago timer:** Small "7 mins ago" label under the SCANNED badge, persisted in `chrome.storage.local` so it survives popup close/reopen. Updates every 60 seconds.

**SQL architecture:** Two-phase refresh function — Phase 1 computes bottom-15% avg per (match, day, category), Phase 2 backfills price histograms ($50 buckets) from all seats. Uses `ROW_NUMBER()` top-5 scans per day with downstream NULL-price filtering (avoids expensive EXISTS checks). Staging table swap for zero-downtime refreshes. JOINs `match_schedule` for proper game info and `category_xref` for normalized category names (Cat 1–4, Accessible, Other).

**Edge function (`get-insights`):** Paginated fetch (1000-row batches) to bypass Supabase `max_rows` cap. Pro + Web license verification via Gumroad API.

**Files changed:** `extension/popup.js`, `extension/popup.css`, `extension/popup.html`, `extension/background.js`, `supabase/functions/get-insights/index.ts`
**Files added:** `extension/images/insights-preview.png`, `extension/images/alerts-preview.png`
**Local-only (not in repo):** `supabase/migrate_insights.sql`, `supabase/seed_category_xref.sql`

---

## April 17, 2026

### Remote Scan Config — DB-Controlled Timing Profiles

Scan timing constants (jitter delays, retry cooldowns, consecutive-block thresholds, speed profiles) are no longer hardcoded in `injected.js`. They now live in a `scan_config` Supabase table and are fetched on extension startup + every 60 minutes via `chrome.alarms`. The extension falls back to hardcoded defaults if the fetch fails (offline resilience).

Also corrected the speed profile ordering — "cautious" was previously faster than "balanced" (500-900ms vs 900-1500ms). New corrected values: aggressive (0-0ms), balanced (600-1000ms), cautious (1200-1800ms), stealth (1300-2700ms).

To tune live: `UPDATE scan_config SET profiles = jsonb_set(profiles, '{balanced}', '{"min":500,"max":800}') WHERE id = 1;` via Supabase SQL editor. No extension update needed.

**Files changed:** `extension/background.js`, `extension/content.js`, `extension/injected.js`, `supabase/schema.sql`
**Files added:** `supabase/migrate_scan_config.sql`

### LMS (Last Minute Sales) Site Support — v2.2.0

Added full support for FIFA's Last Minute Sales site (`fwc26-shop-usd.tickets.fifa.com`), where FIFA drops face-value tickets. The extension now works on both the resale and LMS sites with the same scan, display, and sync pipeline.

**How it works:** Site is derived from the hostname (`-shop-` = LMS, `-resale-` = resale) when API responses arrive in `background.js`. All game storage uses a compound `site:performanceId` key so LMS and resale data for the same match coexist without collision. LMS and resale share the same `performanceId` for a given match, so compound keys are mandatory.

**Pricing:** Resale seats carry per-seat `amount` (formula: `÷1000 × 1.15`). LMS seats get their price from `seatBasedPriceAmount` (premium/front-row overrides) or from the category-level pricing in the availability endpoint (formula: `÷1000`, no markup — face value). `saveAvailability` backfills any seats that arrived before category data was available.

**Popup:** Site badge (green "LMS" / purple "Resale") next to match name. `centsToUSD` is site-aware (1.15× resale, 1.0× LMS). Empty state shows buttons for both sites. Histogram shows full distribution for LMS (no top-20% tail cutoff) with single-price categories rendered as one bar flanked by empty buckets. Sort tiebreaker added: block → row → seat when prices are equal. CSV export includes `Site` in metadata.

**Database:** `site` column added to `scan_snapshots`, `seats`, `match_summary`, `match_summary_history`. Primary keys on `seats` and `match_summary` changed to compound `(site, performance_id, ...)`. Migration file: `supabase/migrate_add_site.sql`. Existing rows defaulted to `'resale'`.

**Ingest:** `ingest-scan` accepts `site` in payload, scopes all deletes and stats recomputes by `(site, performance_id)`. Zero-seat LMS scans log a snapshot row with `seat_count=0`. Suspicious price distribution check skipped for LMS (face-value tickets legitimately share prices).

**Alerts:** Site-agnostic by design. `alert_configs` stores `performance_id` + threshold with no site field — the future dispatcher queries by `performance_id` without site filter, covering both sites.

**Startup migration:** On service worker boot, legacy bare-perfId game keys are rewritten to `resale:perfId` with `site='resale'` stamped.

**Files changed:** `extension/background.js`, `extension/popup.js`, `extension/popup.html`, `extension/popup.css`, `supabase/schema.sql`, `supabase/functions/ingest-scan/index.ts`
**Files added:** `supabase/migrate_add_site.sql`

---

## April 14, 2026

### Alerts Fix: Per-Pick Locking + Centralized MAX_PICKS + 180-Day TTL — 2:30 AM ET
Fixed the "saved 1 pick, can't add the other 2" bug reported by a Pro + Web + Alerts user. The original lock was per-config (`games_locked` flag at the whole-form level), so saving with any count N < 3 hid the match browser entirely and there was no way to top off the remaining slots. Lock is now **per-pick**: saved matches remain permanent individually (lock icon + threshold-only edit drawer), but the browse section and empty pick slots stay visible whenever total picks < `MAX_PICKS`. New picks added in a later session trigger the same confirm dialog as the original first save and lock once committed. Server-side enforcement added in `save-alerts`: fetches the existing games array on update, rejects any request that drops a locked match or swaps its `performance_id`. Unsaved picks in the current session can still be freely removed via the drawer's "Remove pick" button, which only renders for unlocked picks.

Also centralized the `MAX_PICKS = 3` constant into a new `supabase/functions/_shared/alert_constants.ts` module, imported by both `save-alerts` and `get-alerts`. Both Edge Functions return it as `maxPicks` in their JSON response; the popup reads from there and drives every former literal `3` off it (slot iteration, counter, subtitle, browser visibility check, add-button guard). Changing the per-user pick limit is now one constant edit + `supabase functions deploy` for both functions — the popup auto-syncs on next `loadSavedAlertConfig()` call with zero client rebuild.

Added an `expires_at` column to `alert_configs` with a 180-day SQL default. Set on insert via the column default, never touched on update — adding picks later does not roll the TTL forward. Returned as `expiresAt` (ms epoch) from `get-alerts` for future UI use; popup ignores it for now. Live migration + backfill for existing rows (`expires_at = created_at + interval '180 days'`) ran by hand in the Supabase SQL Editor.

**Files changed:** `extension/popup.js`, `supabase/functions/save-alerts/index.ts`, `supabase/functions/get-alerts/index.ts`, `supabase/schema.sql`
**Files added:** `supabase/functions/_shared/alert_constants.ts`

### Clarify Scan State in Popup: Stuck-Help + SCANNING/SCANNED Badge — 1:10 AM ET
Two honesty fixes on the Scanner tab. First: a new "Stuck here?" help block appears on the Scanning empty state, pointing users at the BUY TICKETS → BUY → game workaround for when the seat map page doesn't kick off the API calls the extension needs to start a scan. Subtle purple accent panel under the existing hint, only visible in the Scanning variant of the empty state. Second: the header badge no longer says "LIVE" with a 1.5s pulsing green dot (which falsely implied continuous real-time monitoring). It now flips between **SCANNING** during an active scan and **SCANNED** once the scan status hits `done` or progress reaches 100%, with a static green dot — no animation. State transition reads cleanly: empty-state "Scanning…" → dashboard "SCANNING" badge → "SCANNED" on the final tile. No timer drift, no stale "LIVE" claims while the user is staring at a several-hours-old snapshot.

**Files changed:** `extension/popup.html`, `extension/popup.css`, `extension/popup.js`

### Capture Extra Seat Fields for Preselect Bridge — 1:05 AM ET
Three more fields added to the per-seat object captured in `background.js` `saveSeats`: `contingentId`, `seatQuality`, and `extent` (the seat polygon's bounding box `[minX, minY, maxX, maxY]`, computed by a new `bboxOf()` helper that walks any nested coordinate array — Point, Polygon, or MultiPolygon). These are the fields the FIFA SPA needs to render a "selected" state when the seat-preselect bridge eventually writes entries into sessionStorage. All three flow through to `scan_snapshots.seats_data` JSONB automatically — no DB schema change, no `ingest-scan` change. The bridge itself remains paused on the blocker of not knowing the live SPA's sessionStorage key yet; this change just gets the data flowing so when the bridge is unblocked, real scan data is already populated in the cloud for testing and field-diffing against hand-picked entries.

**Files changed:** `extension/background.js`

### Salvage Scans on Per-Seat Anomalies — 1:00 AM ET
Fixed a bug where the `ingest-scan` Edge Function would reject an entire scan (HTTP 400) if any single seat had an out-of-range price, bad `seatId`, or oversized string field. Root cause: the per-seat validation loop at [`index.ts:63-88`](supabase/functions/ingest-scan/index.ts#L63-L88) returned on the first failure instead of skipping the bad seat. New behavior: clamp prices above the Postgres int4 max to `2147483647`, null out sub-$1 or non-numeric prices (the `seats.price` column is already nullable), truncate oversized string fields to 100 chars, and drop seats with bad IDs (primary key — nothing to recover). `MIN_SEAT_COUNT` lowered from 10 to 1 so sold-out matches with only a handful of resale seats still ingest. `MAX_SEAT_COUNT` raised from 15,000 to 50,000 **and** changed from hard-reject to soft-trim — runaway payloads get sliced to the cap with a server-side `console.log` instead of bouncing the whole scan. Top-level structural checks (visitorId format, performanceId format, match name, 50%-same-price anomaly guard) still reject on fail, because those genuinely indicate a broken scan.

Originally diagnosed when David's and his brother-in-law's scans were silently not landing in `scan_snapshots` while everyone else's were. Walked the DevTools service-worker Network tab → saw a 400 on the POST → response body named `"Seat price out of range"` → root caused to a single VIP-tier seat exceeding the previous `MAX_PRICE_MILLICENTS = 100_000_000` (~$100k) cap, which rejected the entire ~10k seat payload. The new cap is the Postgres `int4` column ceiling, not an arbitrary anti-abuse number.

**Files changed:** `supabase/functions/ingest-scan/index.ts`

---

## April 13, 2026

### Cloud Restore for Alerts + "Picks Are Final" Warning — 1:00 AM ET
Added a `get-alerts` Edge Function so the extension can rehydrate the Alerts tab from Supabase whenever the local cache is missing or stale. Previously, if `chrome.storage.local.alertConfigs` was lost (extension reinstall, new browser, new machine, profile switch, Chrome Sync reset, or — until earlier today — a Clear & Rescan click), the Alerts tab would show as empty even though the dispatcher was still firing emails to the user from the server-side `alert_configs` row. Worse, re-saving with a different email would hit the email-lock 403 with no way for the user to recover. Now: every Alerts tab open does a cloud fetch first using the user's license key, falls back to local cache only on network/server failure, and shows a small "⚠ Offline — cached picks" chip in the header when running offline. Server is always the source of truth on conflict; local cache is purely an offline fallback. New `FETCH_ALERTS` message type in the background service worker, mirroring the existing `SAVE_ALERTS` structure (license verify → hash → service-role read on `alert_configs`).

Also added a prominent orange warning banner at the top of the Alerts tab (before first save only) reminding users that match picks are final after saving — only price thresholds can change later. Disappears once `gamesLocked` becomes true so it doesn't nag users who already committed.

**Files changed:** `extension/background.js`, `extension/popup.js`, `extension/popup.css`, `CHANGELOG.md`
**Files added:** `supabase/functions/get-alerts/index.ts`

### Fix: Clear & Rescan No Longer Wipes Alerts — 12:00 AM ET
The "Clear & Rescan" and "Clear Data" buttons on the Scanner tab were silently destroying the user's saved Alerts tab picks (matches, thresholds, category, seats) as a side effect. Root cause: the `CLEAR_DATA` background handler used `chrome.storage.local.clear()` and manually rescued only the `license` key, so any other top-level key (including `alertConfigs` and `visitorId`) got nuked. Replaced the clear-then-restore dance with a surgical `chrome.storage.local.remove("games")` — only the captured scan data is removed, everything else (Alerts picks, license, visitor ID, scan speed preference, filter state) is untouched. Forward-compatible: any future storage key automatically survives by default. Also fixes a silent secondary bug where `visitorId` (the anonymous Supabase attribution key) was being regenerated on every Clear & Rescan, inflating "unique scanners" stats and breaking per-user scan history correlation on the backend.

**Files changed:** `background.js`

---

## April 12, 2026

### Alerts Tab — Pro + Web + Alerts Tier — 10:00 PM ET
Added a third tab to the popup ("Alerts") for Pro + Web + Alerts ($49.99) users. Pick up to 3 World Cup matches, set a price threshold per match (3 modes: % of face value, $ offset from face, or absolute $), choose a category filter (Any / CAT 1 / CAT 2 / CAT 3) and number of seats needed. Picks are saved to Supabase via a new `save-alerts` Edge Function that verifies the Gumroad license server-side and locks the user's email + chosen matches. Threshold drawer features a custom range slider with a green "deal zone" (gradient fill that follows the thumb) and a live example that updates in real time as the user drags. Free / lower-tier users see an upgrade prompt instead of the picker. Match list is searchable + filterable by stage and country. Locked picks show as read-only after first save; only thresholds can be adjusted.

**Files changed:** `popup.js`, `popup.css`, `popup.html`, `background.js`
**Files added:** `supabase/functions/save-alerts/index.ts`

### Threshold Slider — 3-Mode Price Targeting — 9:00 PM ET
Replaced the original "Below face / Custom $" segmented control in the Alerts threshold drawer with a slider supporting three modes:
- **% vs Face** (default): -50% to +300%, snaps to 5% steps
- **$ vs Face**: -$500 to +$3000, snaps to $100 steps
- **Absolute $**: $0 to $5000, snaps to $50 steps

Slider track has a green fill that tracks the thumb, current value displayed above as a label (`+10%` / `Face` / `+$250` / `$550`), and a live example sentence using a fixed $500 reference face value for easy mental math (e.g. "If face value is $500, at +20%, you'll be alerted when the price drops at or below $600."). The Absolute mode is honest: "Ignore face value, you'll be alerted when the price drops at or below $X." Pick summary line shows the user's intent compactly: `≤+10% vFace · Any · 2tix` instead of just dollars. Threshold dollar value resolved at save time using the actual face value from the `face_values` table.

**Files changed:** `popup.js`, `popup.css`

### `alerts_sent` Audit Table + Dispatcher Dedup Hooks — 8:30 PM ET
Added an `alerts_sent` table to track every email the (forthcoming) dispatcher fires. Each row captures `license_hash`, `email`, `match_number`, `performance_id`, `threshold`, `fired_price`, `category`, and `fired_at`. Indexed on `(license_hash, match_number, fired_at DESC)` for fast dedup lookups. RLS locks it down to service-role only. Used by the dispatcher to enforce: 24-hour cooldown per `(license, match)` pair, with a re-fire allowed if the new price is at least 10% lower than the last fired price (meaningful re-drop only).

**Files changed:** `supabase/schema.sql`

### `alert_configs_history` Audit Log — 8:00 PM ET
Added an `alert_configs_history` table that captures every save against `alert_configs` (insert or update) as an immutable row. Lets us see how a user's picks evolve over time without rewriting the live `alert_configs` row. The `save-alerts` Edge Function appends to history on every successful save (best-effort — failure here doesn't fail the user's save). Indexed on `(license_hash, saved_at DESC)` and `(saved_at DESC)`. RLS service-role only.

**Files changed:** `supabase/schema.sql`, `supabase/functions/save-alerts/index.ts`

### Seat Preselect Bridge Scaffolding (Inactive — Future Feature) — 7:30 PM ET
Added the client-side scaffolding for an "email link → preselected seats" feature: when the dispatcher's alert email link includes `?fts_seats=A,B`, the extension's `content.js` content script parses the param, looks up rich seat metadata from `chrome.storage.local`, and writes to the FIFA seat picker's sessionStorage so the picker boots with those seats already highlighted. `background.js` now captures additional FIFA seat fields (`blockId`, `areaId`, `tariffId`, `advantageId`, `movementId`) per scan to support this. **Currently inactive** — the storage shape needs to be reverse-engineered against the live FIFA SPA (the legacy Secutix shape this was built against has been replaced by a newer frontend); the bridge writes to a key the SPA doesn't read, which is a silent no-op. No user-facing impact until the bridge is rewritten and the dispatcher starts emitting `?fts_seats=` URLs.

**Files changed:** `background.js`, `content.js`

### Supabase Composite Indexes + Match Schedule Performance IDs — 6:00 PM ET
Added composite indexes to `scan_snapshots` for the most common query patterns: `(performance_id, scanned_at DESC)` and `(visitor_id, scanned_at DESC)`. Backfilled `performance_id` into the `match_schedule` table so dispatcher and webapp can resolve match → performance_id without a join through `match_summary`.

**Files changed:** `supabase/schema.sql`, `supabase/seed_match_schedule.sql`

### Seats Table Reflects Current Availability — 5:00 PM ET
Changed `ingest-scan` from upsert-by-seat-id to delete-then-insert per match. Old behavior left stale rows in `seats` for seats that had since been bought — every scan would silently grow the table. Now each scan deletes all rows for that `performance_id` first and inserts the fresh set, so `seats` always reflects the current availability snapshot from the most recent scanner. `first_seen_at` is set to the same timestamp as `last_seen_at` since we no longer track historical first-sightings (use `scan_snapshots` for that).

**Files changed:** `supabase/functions/ingest-scan/index.ts`

### Match Schedule Seed (Full Country Names) — 4:00 PM ET
Added `supabase/seed_match_schedule.sql` containing all 104 World Cup 2026 matches with date, stage, city, home/away teams (full English country names like "United States" not "USA"), and `matchup` fallback for TBD knockout fixtures. Public read RLS for the extension's anon key.

**Files added:** `supabase/seed_match_schedule.sql`

### Face Values Seed — 3:00 PM ET
Added `supabase/seed_face_values.sql` with FIFA's official face value per category (CAT 1/2/3) for all 104 World Cup 2026 matches, taken from the December 11, 2025 randomized drawing. Public read RLS so the extension and dispatcher can resolve `(match_number, category) → face_value` without needing a service-role key.

**Files added:** `supabase/seed_face_values.sql`

### Version Update Checker + Footer Link — 2:00 PM ET
Extension now checks GitHub for the latest version (via raw `manifest.json`) on popup open, debounced to once every 6 hours via `chrome.alarms`. Shows a banner at the top of the popup if a newer version is available, with a one-click link to the Chrome Web Store listing. Added a `fifaticketscout.com` link to the popup footer alongside Buy Me a Coffee and the Etsy shop. Bumped extension version to **2.1.0**.

**Files changed:** `popup.js`, `popup.html`, `popup.css`, `background.js`, `manifest.json`

---

## April 11, 2026

### Supabase Data Sync — 5:30 PM ET
Every completed scan now syncs seat data to Supabase. All users (free and Pro) contribute crowdsourced data. Each install gets an anonymous visitor ID. Scan history is preserved as full snapshots for future price trend analysis. Match summaries are aggregated per match with hourly snapshots for trend charts. Sync is fire-and-forget — never blocks scanning, silently fails if backend is unreachable.

**Files changed:** `background.js`, `manifest.json`
**Files added:** `supabase/schema.sql`, `supabase/functions/ingest-scan/index.ts`

### Pro Tier & License Key System — 12:00 AM ET
Added Gumroad-based license key verification with a numeric tier system (level 0/10/20/30). Free users get Balanced scan speed and single-game storage. Pro users (level 10+) unlock Stealth, Cautious, and Aggressive scan speeds plus multi-tab support. License section in the popup with activation/deactivation UI. Re-verifies license every 24 hours via `chrome.alarms`. Extension works identically if Gumroad is unreachable (cached license). License provider is modular — one function to swap if we change payment providers.

**Files changed:** `background.js`, `popup.js`, `popup.html`, `popup.css`, `manifest.json`

---

## April 10, 2026

### Retry Blocked Tiles — 6:31 PM ET
When a tile gets blocked by bot detection (403), it's now retried after a 3-second cooldown instead of being permanently skipped. Blocked tiles are collected during the first pass, then retried as a batch. If still blocked, the scan completes with partial data instead of failing entirely.

**Files changed:** `injected.js`

### Clear Seats on Tab Re-navigate — 5:45 PM ET
When navigating back to a previously scanned game on the same tab, old seat data is now cleared before the fresh scan starts. Also clears scanned state on page refresh via `chrome.tabs.onUpdated` so auto-scan always fires on reload.

**Files changed:** `background.js`

### Resilient 403 Handling — 4:30 PM ET
Intermittent 403 blocks from DataDome are now skipped instead of aborting the entire scan. Only aborts after 3 consecutive blocks. Removed exponential backoff on 403s. Broadened CAPTCHA detection to catch any non-JSON 403/429 response.

**Files changed:** `injected.js`

### 10k Tile Grid (Mimics Site Pattern) — 3:00 PM ET
Switched from a variable-size tile grid (20k/50k) to a fixed 4×4 grid of 10k×10k tiles covering 0-40k coordinate space. This matches the tile sizes and alignment the FIFA site's own client uses when a user clicks through blocks. Speed profiles now only control delay between tiles (16 tiles for all speeds). Significantly reduces bot detection triggers.

**Files changed:** `injected.js`

### Multi-Tab Support — 2:00 PM ET
Multiple games can now be open in different tabs simultaneously. The popup auto-detects which game to show based on the active tab's URL. Scans route to the correct tab via `tabId` tracking. No more game data being wiped when switching between matches. Tab cleanup on close.

**Files changed:** `background.js`, `popup.js`

### Scan Speed UI — 12:00 PM ET
Added scan speed selector (Stealth, Cautious, Balanced, Aggressive) in the match header with emoji buttons. Pill progress indicator shows scan percentage and elapsed time. Speed selection persists across popup open/close. Match info caching prevents UI flicker during scan updates.

**Files changed:** `popup.js`, `popup.html`, `popup.css`, `background.js`, `content.js`, `injected.js`

### $NaN Price Fix — 11:00 AM ET
Seats with null/undefined prices are now filtered out of the dashboard and CSV export. Prevents "$NaN" from appearing in the stats bar.

**Files changed:** `popup.js`

---

## April 6, 2026

### Etsy Shop Links — 9:18 AM ET
Added links to My Son's Etsy Shop (fidgetforge6.etsy.com) in two places: replaced the refresh button in the header with an Etsy "E" icon (orange hover, tooltip "My Son's Etsy Shop"), and replaced the GitHub footer link with an Etsy footer link.

**Files changed:** `popup.html`, `popup.css`, `popup.js`

### Filter Out In-Cart Seats — 9:15 AM ET
Seats with `exclusive=false` (likely locked in another user's cart but not yet purchased) are now excluded from the dashboard and CSV export. These seats appear in the API data but aren't actually available to buy, so showing them was misleading.

**Files changed:** `popup.js`

---

## April 5, 2026

### Fix Clear & Rescan Not Recapturing Data — 11:27 AM ET
Fixed bug where refreshing the page after Clear & Rescan wouldn't recapture seat data. Root cause: the `scannedGames` Set in the background service worker wasn't cleared when storage was wiped, so `autoScan` thought it had already scanned. Now sends `CLEAR_DATA` message to the background to reset both storage and in-memory state.

**Files changed:** `background.js`, `popup.js`

### Clear & Rescan Button — 11:09 AM ET
Renamed "Scan All Sections" to "Clear & Rescan". Clicking it now clears all captured data and prompts the user to refresh their browser to repull fresh data. Simpler and more predictable than the previous background scan approach.

**Files changed:** `popup.js`, `popup.html`

### Clear Seats Before Scan — 8:12 PM ET (Apr 4)
When a scan is triggered, existing seats for the game are now cleared first so the results are a fresh snapshot rather than accumulating stale data.

**Files changed:** `background.js`

---

## April 4, 2026

### Persist Filter State — 5:45 PM ET
Category tab and seats-together selections now persist when the popup is closed and reopened. Previously all filters reset to defaults every time. Uses `chrome.storage.local` to save and restore state.

**Files changed:** `popup.js`

### Context-Aware Empty States — 5:30 PM ET
The popup now detects whether you're on the FIFA site, a seat map, or elsewhere, and shows contextual guidance instead of a generic "No data captured yet" message. Includes an "Open FIFA Resale Site" button when off-site. Removed redundant refresh button. Larger, cleaner logo in empty state. Added `tabs` permission.

**Files changed:** `popup.js`, `popup.html`, `popup.css`, `manifest.json`

### "Seats Together" Multi-Select Toggle — 5:02 PM ET
Redesigned the seats-together filter from single-select "N+" buttons to multi-select toggle buttons (`1 | 2 | 3 | 4 | 5 | 6+`). All sizes are ON by default. Users toggle OFF sizes they don't want — for example, turning off "1" hides single seats. Multiple selections are supported (e.g. only "2" and "3" active). "6+" covers clusters of 6–8 consecutive seats. Toggling all off resets to all ON. Stats, histogram, and Best Deals all update to reflect the filter.

**Files changed:** `popup.js`

### Scan Reliability: Jitter, Backoff & ETA — 4:39 PM ET
Merged scan improvements: randomized delay between requests (200–700ms jitter), exponential backoff on failures (2s → 15s cap), and estimated time remaining in the progress bar (e.g. "42% · ~12s left").

**Files changed:** `injected.js`, `popup.js`, `background.js`, `content.js`

### "Seats Together" Filter — 12:49 PM ET
Added toggle buttons for filtering seat clusters by group size. Filter acts as a primary control — stats, histogram, and Best Deals all update to reflect the selected group sizes. Shows a seat count badge when filtering is active.

**Files changed:** `popup.js`, `popup.css`

### Fix Host Permission Wildcard — 8:01 AM ET
Fixed an invalid wildcard pattern in `manifest.json`. Changed host permissions to use the correct `*.tickets.fifa.com` glob pattern, resolving extension load errors on some Chrome versions.

**Files changed:** `manifest.json`

### Support All FIFA Resale Currency Subdomains — 7:52 AM ET
Updated `manifest.json` host permissions and content script matches to work across all FIFA resale subdomains (e.g. `fwc26-resale-usd.tickets.fifa.com`, `fwc26-resale-cad.tickets.fifa.com`, `fwc26-resale-eur.tickets.fifa.com`, etc.) instead of only the USD subdomain.

**Files changed:** `manifest.json`

---

## April 3, 2026

### Load-from-Source Install Instructions — 11:24 PM ET
Added step-by-step instructions to the README for installing the extension directly from source via Chrome's "Load unpacked" developer mode, as an alternative to the Chrome Web Store.

**Files changed:** `README.md`

### Screenshots in README — 11:13 PM ET
Added screenshot images to the README showing the extension dashboard and Best Deals view.

**Files changed:** `README.md`

### Privacy Policy, Store Assets & Permissions — 11:04 PM ET
Created a full privacy policy (`PRIVACY.md`) documenting that all data stays local with no external transmission. Added Chrome Web Store promotional images and screenshots to `store-assets/`. Updated `STORE_LISTING.md` with detailed permission justifications for the store review process.

**Files changed:** `PRIVACY.md`, `STORE_LISTING.md`, and 5 image assets added to `store-assets/`

### ISC License & README Disclaimer — 10:23 PM ET
Added the ISC open-source license (`LICENSE`). Added a disclaimer to the README noting the extension is for educational/personal use and that users are responsible for compliance with FIFA's terms of service.

**Files changed:** `LICENSE`, `README.md`

### Chrome Web Store Listing Copy (PR #1) — 10:05 PM ET
Merged PR #1 with two changes:
- Rewrote the README to accurately reflect the extension's real behavior: API interception (not scraping), auto-scan functionality, price distribution histograms, and CSV export
- Created `STORE_LISTING.md` with full Chrome Web Store submission copy including short/long descriptions, category tags, and a submission checklist

**Files changed:** `README.md`, `STORE_LISTING.md`

### Initial Release — 9:32 PM ET
First commit of FIFA Ticket Scout, a Chrome extension (Manifest V3) for tracking real-time FIFA World Cup 2026 resale ticket prices. Core features:
- Automatic interception of FIFA ticketing API responses (fetch and XHR patching)
- Background service worker for data processing and seat deduplication
- Multi-layer messaging architecture (injected.js → content.js → background.js → popup.js)
- Full seat map scan via 5x5 tile grid covering the 100,000x100,000 coordinate space
- Interactive popup dashboard with match info, price stats, category tabs, price distribution histogram, and "Best Deals" consecutive-seat clustering
- Block breakdown table with per-section price ranges
- CSV export with match metadata
- Auto-scan triggered on new match detection

**Files added:** `background.js`, `content.js`, `injected.js`, `manifest.json`, `popup.html`, `popup.js`, `popup.css`, icons, `.gitignore`, `README.md` (12 files, ~2,150 lines)
