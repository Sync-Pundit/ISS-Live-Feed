# ISS / live orbit

An orbital observatory for following the International Space Station. The map, position, orbit forecast, and public context feeds work without a private API key. Video discovery is optional; the interface links to [NASA Live](https://www.nasa.gov/live/) when an embeddable ISS signal is unavailable.

## Experience

- NASA Earth imagery with the current ISS fix, ground track, visibility footprint, and Earth event markers. **Day / Night** switches between archival Blue Marble and city-lights imagery; **ISS footprint** and **Earth events** independently show or hide overlays.
- Position, altitude, speed, and source freshness in a compact instrument strip.
- A video panel that automatically tries eligible station and catalog broadcasts before showing an off-air state.
- Browser-local geometric pass predictions after a visitor chooses to share their location. These are **not** optical visibility forecasts.
- Light and dark modes. The selected mode is stored in the visitor's browser.

## Runtime

This repository contains a Cloudflare Worker entry point in `src/worker.js` and static assets in `public/`. The repository-root `index.html` and `assets/` mirror the static files for older static hosting. Edit the root files, then run:

```sh
python3 tools/sync_public.py
python3 tools/sync_public.py --check
```

For local testing:

```sh
npx wrangler@4 dev --local
```

Cloudflare can build and deploy the Worker directly from the connected GitHub repository with `npx wrangler@4 deploy`. No GitHub Actions token is required.

## Configuration

The core tracker requires no secret. Add a server-side `YOUTUBE_API_KEY` secret to enable station video discovery. The Worker resolves NASA's channel from its public handle, checks active broadcasts through the YouTube Data API, and embeds only a live, embeddable station camera. No current video ID or fallback title is configured. Remove the old `YOUTUBE_CHANNEL_IDS`, `YOUTUBE_FALLBACK_TITLE`, and `STREAM_CACHE_SECONDS` variables from Cloudflare after this version deploys.

A Cloudflare Cron Trigger checks twice an hour and stores one shared result in Workers KV. Public requests only read that result. This keeps `search.list` to about 48 calls per day, below YouTube's default 100-call daily search allowance, and avoids one search per data center. The page stops calling a stream live after 45 minutes without a successful check, but retains the last known video as unconfirmed so the player can still try it. A failed discovery refresh also preserves that video and its original verification timestamp. YouTube's push feed announces uploads and title or description edits, but does not guarantee a go-live event, so it cannot replace the scheduled check.

When station discovery has no usable video, the player automatically tries the mission broadcasts already loaded by the chooser. Playback errors and ended videos advance to another candidate, preferring another broadcaster for the selected mission. Duplicate video IDs are tried once; failed sources are skipped for ten minutes, including across metadata refreshes. An explicit selection can retry a source, and **Refresh status** clears the failure cooldown. A failed metadata check never removes an existing video. Stale, past and scheduled coverage keeps its source status instead of being called live. External-only links stay in the chooser; the empty state is used only after all known embeddable candidates have failed or none are listed. This fallback does not add provider discovery calls or change upstream quotas.

At startup, automatic catalog playback waits for the initial featured/station lookup, bounded to ten seconds. An unavailable or timed-out lookup releases catalog fallback; an explicit broadcast selection can play immediately. A newly published or changed manual NASA+ video replaces automatic playback on refresh, while an explicit chooser selection remains selected.

### Temporary mission coverage

An operator can select an official NASA+ event independently of station-camera discovery by writing `nasa-manual-event` in `STREAM_STATE`. The record requires an 11-character `videoId` taken from the official NASA+ event page, an HTTPS `officialUrl` on `plus.nasa.gov`, and ISO `startsAt` and `expiresAt` timestamps. Optional fields are `title`, `checkedAt`, `liftoffAt`, and `note`. Set the KV expiration to the same end time. The API enforces expiry itself, even if KV still returns an expired record. Scheduled discovery continues updating `nasa-iss-live` and cannot overwrite the manual event.

The player reports `scheduled` before the coverage start and `event` during the selected window. Neither status claims independently verified live playback. The official NASA+ link remains visible alongside the embedded player. After expiry, the API returns to the normal station-camera result, and a usable station video replaces the expired manual event. If that lookup has no usable source, the existing video remains visible as unconfirmed. Featured/station view switches also preserve playback on failed lookups, and automatic playback failover cannot invalidate a pending user selection. Discovery intentionally excludes launches, docking and other mission broadcasts; they are not station-camera candidates.

YouTube failures log only allowlisted provider reason codes, including Google API-key restriction codes. Provider error messages, request URLs and secret values are never logged.

## International mission broadcasts

Launch Library 2 supplies a separate, keyless ISS event catalog at `GET /api/events`. The same twice-hourly cron refreshes upcoming launches in ISS program 17 (`mode=detailed`, including webcast URLs) and upcoming events for space station 4. Agencies and operators are not restricted to NASA. The chooser searches mission names, operators and broadcasters and filters event type, language, and official or independent coverage. Events without video can be included explicitly.

YouTube links can play in the existing panel. Other providers open directly at their published URL; the console does not iframe arbitrary providers. Selecting a broadcast affects only that browser session and survives ordinary metadata refreshes. **Featured coverage** returns to the expiring manual event, while **Station camera** reads `/api/stream?view=station` without deleting the manual selection. Scheduled discovery writes only the camera key.

The public LL2 allowance is 15 requests/hour/IP. The server reads at most two pages per feed (four GETs per cycle, at most eight per hour on the existing schedule), caps each response at 2 MiB, validates pagination against the fixed endpoint and ISS filters, and spaces attempts by at least 25 minutes. HTTP 429 stops fanout and observes `Retry-After` (one-hour cooldown when absent). Visitors and the refresh button read only the shared `iss-event-catalog-v1` KV snapshot, so traffic does not multiply upstream calls. The initial cache must be seeded by an operator or the next cron; there is no public refresh/write route.

Coverage becomes stale after 75 minutes or on a source failure, retaining the last available events and explicitly marking missing or truncated pages. Provisional year/month dates stay provisional. Live labels use each video's reported status, never an event-wide aggregate, and do not independently verify playback or embed permission. This catalog includes the broadcasts LL2 indexes; it is not an exhaustive search of every public ISS video. The NASA+ manual event remains independent, and a rejected YouTube discovery key does not prevent LL2 schedule refreshes.

### NASA+ programme players

The catalog refresh also resolves NASA+ `/scheduled-video/…/` and `/video/…/` links already listed in the ISS catalog. It reads only the page's declared `main-video` YouTube player, then offers **Watch here** through the official YouTube embed. The NASA+ programme URL remains the source link. This association is not a fresh playback or live-status measurement; schedule, replay-window and stale labels remain in effect. Resolved programmes participate in the existing failover and share the same failure cooldown as their direct YouTube mirrors.

NASA+ checks have a separate budget of at most four GETs per scheduled refresh (eight per hour), a ten-second timeout and a 1 MiB page limit. Only HTTPS `plus.nasa.gov` programme paths are fetched, without following redirects, credentials or tracking query strings. Up to 100 unique programme associations are cached inside the shared event snapshot, with one-hour refresh/cooldown and oldest-attempt-first rotation for deferred pages. A NASA HTTP 429 stops NASA fanout and honors `Retry-After`. Public API reads and the refresh button never fetch NASA pages. LL2 and station-discovery budgets are unchanged.

Failed checks retain the last known association with its original timestamp and an out-of-date label. A successful page which changes its player replaces the association; one without a supported main player removes it. Other players, HLS fallback URLs, recommendations and script contents are not extracted or relayed. Unsupported programmes retain **Open source**. NASA remains credited as the broadcaster; the console does not imply NASA endorsement. This is not universal NASA+ player support and does not add a search of the NASA+ library.

### X broadcast and post embeds

Public X broadcasts offer **Load X player**, and public post links offer **Load X post**. This explicit action opens a separate viewer inside the video panel; the featured YouTube video keeps its existing player. Catalog load, filtering and refresh never initiate X embeds. The button discloses that loading shares browser/page information with X, and the viewer links to X's privacy documentation. Broadcasts use the official `studio.x.com/embed/broadcast/…` player with `dnt=true`. Posts load the official widget once on demand with `data-dnt="true"`. These options limit personalization, not all data collection or cookies.

The console uses only validated public broadcast/post identifiers. The broadcast iframe route and its DNT parameter match X's deployed official broadcast widget; a corresponding post is not needed. Posts use constructed `twitter-tweet` markup and the official `https://platform.x.com/widgets.js` library. The console never injects returned oEmbed HTML, extracts media URLs, removes branding, proxies video, logs in or bypasses publisher restrictions. The public source remains available throughout. This route does not require adding X API credentials, server discovery calls or cron work.

X has its own player controls and stays outside automatic source selection/failover. Its widget API exposes rendering events, not the YouTube playback/error lifecycle. A post render event is labelled only as an embed loaded; a broadcast iframe load is labelled as a player opened. Neither proves video playback, availability or live coverage. Source-reported, past-window and stale schedule labels remain separate. Loading has a twenty-second deadline with retry/source actions; an unacknowledged frame remains visible with an unconfirmed status. Broadcast retry remains available because cross-origin frame loads cannot reliably identify blocked/unplayable media. Closing or changing X sources detaches the old embed, and late callbacks cannot replace a newer selection. Choosing a YouTube broadcast, featured coverage or station camera closes the X viewer. The shared X post script remains loaded for the page after the first explicit post request.

Validate with `node --test tests/*.test.mjs`, then the mirror and source coverage checks above.

## Public sources

- [Where the ISS at](https://wheretheiss.at/w/developer) for the current ISS position and TLE fallback.
- [CelesTrak](https://celestrak.org/NORAD/documentation/gp-data-formats.php) for the primary TLE.
- [NASA GIBS](https://nasa-gibs.github.io/gibs-api-docs/access-basics/) for Earth imagery. Blue Marble is historical base imagery, not a live camera.
- [The Space Devs / Launch Library 2](https://thespacedevs.com/llapi) for ISS launches, mission events and published broadcast alternatives.
- [NASA](https://www.nasa.gov/international-space-station/space-station-visiting-vehicles/) for the visiting-vehicle summary.
- [NOAA SWPC](https://www.swpc.noaa.gov/content/data-access) for Kp and GOES X-ray readings.
- [NASA EONET](https://eonet.gsfc.nasa.gov/docs/v3) for a sample of open Earth events.

Source availability and freshness are shown or described where the data is used. A failed feed must never be interpreted as zero events or zero docked vehicles.

### Runtime verification

Run `npm ci`, then `npm test` (Node 22 or newer). In addition to model and UI tests,
this runs the actual catalog/NASA+ refresh modules inside a local Workers runtime
with fixture responses and no provider requests. In Workers, use `redirect: 'manual'`
and reject redirect responses; the browser/Node `redirect: 'error'` option is not
supported at the edge. Public refresh buttons remain cache reads.

## Persistent event catalog

`EVENT_HISTORY` is a dedicated D1 database. The existing half-hourly cron performs
all upstream work; page visits, filters, **Refresh status** and change-history
expansion make read-only requests to shared storage. There are no public ingestion
or backfill triggers. Stable `launch:<upstream UUID>` and `event:<upstream ID>` keys
prevent duplicate records. Each observed event, its broadcaster links and its
meaningful revision commit in one D1 batch. A repeated observation changes
last-seen time, but verification/edit timestamps alone do not create revisions.
Removed broadcaster links remain marked **Previously listed · availability
unknown**. Twenty recent revisions per event are available through **Recorded
changes**. Videos are never copied or stored.

The chooser has **Upcoming**, **Tentative** and **Archive** views with mission,
date, event-type, broadcaster, language and coverage filters. Results are fetched
in pages of 24 (a maximum offset of 10,000); bounded facet lists and a 1,000-link
response ceiling explicitly expose truncation. Automatic video fallback continues
to use the current KV schedule, independently of the view or filters. Archive
replays require an explicit selection through the existing YouTube, NASA+ or X
providers, and retain source/availability labels. Opening an archive does not
replace a working video or populate automatic playback with historical events.

Archive classification uses a confirmed terminal launch status, or a precise
second/minute/hour/day date after a **24-hour grace period**. For day-only dates,
that period begins at the end of the UTC day. The latter reason is labelled
**completion unconfirmed**. Unknown, year, quarter and month dates stay tentative;
an old edit timestamp is not an event date. Missing events, failed requests and
truncated feeds never set a completed flag or delete history. Only records really
observed on a fetched page update D1 last-seen time. On first use, the previous KV
snapshot is imported with its original observation times before current records
are persisted. Stored NASA+ player associations retain their dated evidence and
become stale when no current association is available.

### Historical coverage and request budget

After complete, healthy upcoming-feed checks, one spare request slot may read a
previous-feed page. Initial backfill covers the **365 days preceding its fixed
start timestamp**, alternates launches/events, uses 20 records per page and stops
after **20 pages per source** (at most 800 returned records). Cursors and coverage
are durable. Reaching a cap is reported as incomplete coverage, not completion.
The date range, progress and completion/cap status appear in the catalog note and
API. This is a bounded initial seed, not an exhaustive archive or independent
replay-availability check. Historical broadcaster changes can only be recorded
when that record is observed again; archived videos are not polled or downloaded.

Backfill uses the existing LL2 allowance: **at most four GETs per cron cycle,
eight per hour**, at least 25 minutes between attempts. Upcoming pagination has
priority; failed/incomplete sources defer backfill. All requests have a ten-second
timeout and 2 MiB body cap, fixed-host/endpoint pagination validation, no followed
redirects, and shared 429 cooldown. D1 atomically claims the next allowed attempt,
so overlapping cron invocations and stale KV reads cannot multiply the budget.
An unavailable durable budget guard stops upstream work and logs a bounded
failure; it does not spend an uncertain quota. NASA+ retains its separate existing
four-request budget. No extra model calls or external scheduler are used.

### D1 setup and deployment

The dedicated `iss-event-history` database in `wrangler.jsonc` has been provisioned
with the idempotent schema in `migrations/0001_event_history.sql`. No event records
were manually inserted and the running Worker was not changed during preparation.
The connected repository deployment binds it when this change is merged. For a
new account/environment, create its own D1 database, update the binding ID, and
apply the migration before deployment:

```sh
npx wrangler@4 d1 migrations apply EVENT_HISTORY --remote
```

For local development use `--local` instead. Do not apply this migration to other
applications' databases. Public `GET /api/events` remains the current KV catalog;
`?view=upcoming|tentative|archive` reads D1, with optional `q`, `from`, `to`, `type`,
`broadcaster`, `language`, `coverage`, `videosOnly=false` and `offset` parameters.
`?changes=<stable event ID>` returns bounded revision metadata. Failures report
unknown/degraded coverage, and current video playback remains independent.

Validation includes the actual Workers/D1 runtime for atomic revision retention,
precise-date/grace classification, failed-feed retention, duplicate cron claims,
durable Retry-After, legacy timestamp preservation, shared-budget backfill and
public query validation. UI integration was checked at 1280px and 390px with
provider fixtures: all views/filters, pagination, recorded changes, explicit replay
selection, empty results and preservation of automatic candidates. These fixture
checks do not claim a fresh live-media observation.

To repeat the browser fixture check with Python Playwright and Chromium installed,
serve `public/` on `127.0.0.1:8793` and run `python3 tools/verify_event_history_ui.py`.
The script writes screenshots and a summary to ignored `output/history-ui/`;
`ISS_TEST_ORIGIN` and `ISS_TEST_CHROMIUM` override the local defaults.
