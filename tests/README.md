# tests

Plain Node scripts — no framework, no dependencies. Run them with:

    node tests/run.js              # everything
    node tests/run.js stubhub      # just the suites matching "stubhub"
    node tests/<name>-check.js     # one suite, full output

## Why these live in the repo

They used to sit in a scratch directory, which is machine-local. Working
across two stations meant a suite written on one simply did not exist on the
other, and looked like it had vanished. Paths now resolve through
`ext-dir.js`, relative to the checkout, so the suite runs anywhere.

## How they work

Each suite reads the shipped `extension/*.js` as text and pulls individual
functions out with `extract-fn.js`, then exercises them against real captured
payloads. There is no build step and nothing is mocked beyond a small DOM stub,
so a test failing means the shipped file changed.

`extract-fn.js` hard-fails on duplicate function declarations. That is
deliberate: a bad edit once left two copies of `dumpShape` in `injected.js`,
and the browser ran the second while the tests read the first — every test
passed while the extension misbehaved.

## What each suite covers

| suite | covers |
|---|---|
| `extract-fn-check` | the extractor itself: braces in strings, indentation, duplicates |
| `package-check` | the shippable bundle — manifest, every referenced file, all sources wired |
| `event-info-check` | shared JSON-LD reader, date normalisation, the stale-block guard |
| `pipeline-check` | eventInfo from injected → content → background → CSV |
| `brand-check` | popup site labels, brands, fee multipliers |
| `seatgeek-check` / `stubhub-check` / `evenue-check` / `tickpick-check` | per-source plumbing: ids, capture patterns, parsers |
| `evenue-parse-check` | Evenue's positional rows, mapped by header name |
| `evenue-schools-check` | every Evenue school end to end, each against its own captured payload — Paciolan builds differ per school, so this is what stops a fix for one denting another |
| `tm-audit-check` | Ticketmaster price resolution and the cheapest-seat audit |
| `log-relay-check` | that every adapter's log tag is forwarded to Download Logs, read from the adapters themselves rather than from a hand-kept list — four had drifted off it, which made "the adapter never ran" and "it ran and found nothing" indistinguishable |
| `tm-vip-check` | Ticketmaster VIP packages, left out because they are non-transferable: that the match is narrow enough to spare Platinum, Premium, Suite and Hospitality, that a facet selling both VIP and ordinary offers keeps its seats and is not priced off the VIP one, and that every exclusion is named in the log |
| `tm-queue-check` | getting past a Ticketmaster queue onto a seat map that would not scan: that the adapter's id watcher outlives the 20s it used to give up after, slows rather than stops, notices a client-side navigation and announces the event on arrival, keeps watching past the first find without re-announcing the same id, and prints no line twice over a long wait; plus that the id now actually reaches the popup — relayed by content.js, kept per tab in storage.session, and preferred only after the url, guarded on site and host so a stale entry cannot resurrect an earlier event |
| `tm-ga-range-check` | a GA section published as one facet with one count and many offers at different prices: that it is priced from the CHEAPEST offer rather than the dearest, that priceMin/priceMax carry the span, that a VIP package sets neither end, that facets which published their seat places keep the dearest-offer rule and carry no range, and that the block table stops printing one figure as both the cheapest and the dearest in the section |
| `tm-unplaced-facets-check` | resale listings that publish a section and a count but no seat places — 867 of them on one event, dropped in silence until this; and that a GA section's count is stored whole rather than clamped to 200 |
| `onlocation-check` | On Location, the one source read from page state rather than the network: that Seatics' double-indexed sections are deduped to one row per listing, that the level comes from the prefixed alias, and that an all-in price which never beats the base is reported as unconfirmed |
| `seat-counts-check` | one stored record standing for many tickets: that the count expands faithfully into distinct rows, that a nonsensical count reads as one ticket, and that the dashboard and the CSV both expand before counting anything |
| `tm-scan-failure-check` | a Ticketmaster scan that is refused rather than answered: that the popup reports a failure instead of sitting on "Scanning..." at NaN%, that both facets requests can time out, that a refusal is retried through the service worker and the recovered status is what the log reports, that the worker is not a general proxy, that each host is sent the query shape it actually publishes, that the resale host is asked only when primary leaves the scan with nothing, and that the page-copy fallback ignores the scan's own responses |
| `tm-facets-pagination-check` | following ISMDS page links, and keeping what was fetched when a page fails |
| `section-filter-check` | the section filter box: matching rules, and that it runs before every renderer |
| `accessible-check` | wheelchair / ADA / handicapped / companion seats: one shared definition of what counts, and that the popup drops them once per screen before anything draws, so the dashboard and the exported file agree on what an event holds |
| `axs-veritix-check` | the AXS Veritix inventory: the token both sides key on, per-offer pricing so a premium seat is not priced as standard, that the seat picker's heading is never stored as the event name, and that an accessible resale seat is recognised from its `seatType` alone |
| `starlight-check` | Starlight Theatre, the second Tessitura venue: that the performance id comes from the path and never picks up the Queue-it token, that the popup and the adapter derive the same one, that the shared SYOS parser no longer has Ruth Eckerd's site or venue baked into it, and — for the productions whose url carries no number at all — that the page slug stored beside the seats is what the dashboard finds them by |
| `capture-count-check` | the capture summary, driven through the real hooks: that an XHR counts when its response arrives rather than when it is sent. Counting at send time made a request still in flight read as “matched but nothing was sent — the endpoint pattern is catching the wrong request”, blaming a pattern that was working; the accusation itself still has to fire when a matched response really is not JSON. Also that the candidate ranking records XHR responses and not only `fetch` ones — fed from the fetch hook alone it could list nothing but the advertising script on a jQuery application such as Tessitura TNEW; that the size floor is applied when REPORTING rather than when recording, so a few hundred bytes of price levels is kept and listed by `__fifaCaptureDump()`, which also reports after the automatic summary has stopped for good. Also `__fifaPageScan()`, which reports the DOM for pages that serve inventory in the document rather than over an API, including that it skips container elements and says where prices could be hiding when it finds none |
| `rutheckerd-check` / `rutheckerd-e2e-check` | Tessitura SYOS: zone pricing with the per-seat fee, availability read from the words not the codes, and that the parser and the popup agree on the storage key exactly |
| `deal-score-check` | the Best Value ranking: the peer ladder, median baselines, group and row edges, and the caveats shown rather than subtracted |
| `probe-format-check` | discovery probe output format and log-relay tagging |

Suites for the SeatGeek/StubHub/TickPick parsers were lost with the scratch
directory and are not yet reinstated.
