# TODO

## Before announcing

- [ ] Try it with a real key: the answers with a key were only simulated, their shape written from the official API
      v4 documentation only (its sample results need a login), with invented values.
- [ ] Install it on a real Gladys 5.3+ and add a stop and the advisories: device creation, texts, the scene trigger.
- [ ] Turn on "Private vulnerability reporting" (SECURITY.md points there).
- [ ] Store metadata kept out of the manifest (no `keywords`): Winnipeg, bus, transit, departures, Manitoba.

## To confirm with a real key

- [ ] The answer for an unknown stop number: read as HTTP 404 (not documented); any other answer is a failure of
      that read, never a published value.
- [ ] The answer when the limit is exceeded: assumed HTTP 429 (not documented); a 403 of the web application
      firewall in front of the service pauses the stops as an unexpected answer, never refuses the key.
- [ ] The answer to a refused key with a key: the live answer without a key is HTTP 500, `text/plain`, body
      "Invalid API Key"; assumed the same for a wrong key.
- [ ] `query-time` in the service advisories answer (read when present; the `Date` of the answer otherwise).
- [ ] The route labels of the Primary Transit Network routes ("BLUE", "D19", "FX3"): the label shown is the first
      valid of `number`, `badge-label`, `key` (an invalid one is skipped); the filter matches any of them.
- [ ] The service advisories: `key` (read as a string of 1 to 40 letters, digits, `-`, `_`), the values of
      `category` (documented as `transit` or `all`; `global` kept too, any other left out and said), `updated-at`,
      `priority`, `title`, `body`: field names from the documentation, values assumed.
- [ ] The status of the service (`/v4/statuses/schedule.json`): its fields are documented (`name`, `value`, `message`,
      `updated-at`), the object that wraps them is not: read under `status`, else at the root; `query-time` assumed.
- [ ] A stop without service in the next two hours: `route-schedules` absent or empty, read as "no departure" (the stop
      is named and `query-time` read).

## Decisions

- **Logo (2026-12-09)**: none (forbidden): https://api.winnipegtransit.com/home/terms (no trade-mark, official mark, emblem or logo of Winnipeg Transit or The City of Winnipeg without written consent); holder The City of Winnipeg read there. Trademark notice added.
- **Version 0.1.0** set by hand in package.json, package-lock.json, the manifest and its `docker_image`
  (`ghcr.io/lm1lc3n7/gladys-winnipeg-transit:0.1.0`). Never pinned in the tests nor in `src/` (the User-Agent reads
  package.json).
- **SDK `^0.16.1`**, the latest published (npm registry, 2026-12-04). `gladys_version >=5.3.0` for
  `countries: ["CA"]`. Category `transport`.
- **API v4 only** (the documentation calls v4 current, v3 "supported", v2 deprecated). Checked live on 2026-12-04
  that the service answers and accepts sign-ups (`/v4/stops/10064.json` without a key: HTTP 500 "Invalid API Key";
  the sign-up page is served).
- **Structure taken from gladys-chicago-transit** (keyed REST API, typed stops, /data guards, mutants), not from
  gladys-edmonton-transit (the neighbour named in the lot): Edmonton reads keyless GTFS-Realtime feeds and ships a
  static stop table with location suggestions, none of which applies to a keyed per-stop API with a per-minute
  limit; its texts and its "line status" device inspired the advisories device. The lot brief asks for Chicago for
  the transit modules.
- **Name**: "Winnipeg Bus Departures" (23 characters): no mark of Winnipeg Transit nor The City of Winnipeg in it
  (terms of use: no trade-mark, no implied affiliation). The credit line the terms encourage is used. No logo on the
  cover.
- **Pace**: refresh 60 s by default and at least (60 to 900): the estimates are not useful faster, and the limit is
  per minute. One request per distinct stop number per round (two slots on one stop share it). Advisories every 10
  minutes (`category=transit`, which includes the global ones, `limit=50`), retried 10 min later then doubled up to
  1 h on failure. Sliding-minute cap of 50 requests (half the published 100, room for another use of the key), on
  top of the 1 s gap; the cap is in memory (a restart never reads sooner than the interval anyway).
- **Pauses** (r1 I2): a 429 pauses every service (the limit is the key's), 2 min doubled up to 6 h, `Retry-After`
  kept when longer. A 5xx or another unexpected status (400...) of one stop pauses that stop only (1 min doubled up
  to 6 h, kept in /data under a salted 64-bit print of the stop number); the other stops are read at each round. The
  stop schedules pause as a whole when every stop tried in a round (two at least) answers a 5xx, or on a 401/403
  (the key or the web application firewall, never one stop). The advisories and the status pause on their own 5xx.
  A pause longer than 12 h in /data is not believed. A key change lifts the pauses of a 429, 401 or 403 only (r1
  m3); after a restart, those pauses carry an 8-bit print of their key and a different key lifts them (a print
  that coincides keeps them: the safe side).
- **Emergency Service Plan** (r1 I5): the documentation's example says to check `statuses/schedule` first and,
  under `esp-1` to `esp-3`, to stop and tell the users that the results may not be reliable. Read at each round
  before the stops (with the advisories when there is no stop): under a plan, no stop is read, the departure texts
  and the status say it (the counter is left, never 0), the advisories device shows it in a "Service status" text.
  A plan seen is believed 15 min when the status cannot be read; a failed status read never holds the departures.
  One more request per round (7 per minute at most with 5 stops).
- **Advisory categories** (r1 I3): the server filters (`category=transit`); the client keeps `transit`, `all`,
  `global` and no category, and counts the others, said in the status and in the text ("no bus advisory; N of
  another category left out"), never "No service advisory".
- **Request cut at stop** (r1 m4): one `AbortController` per configuration; `stop()` and a new configuration cut the
  request in flight.
- **Advisories pace across a restart** (r1 m5): the time and level of the last advisories read are in /data.
- **Refused key**: only HTTP 500 `text/plain` "Invalid API Key" on a stop schedule (the primary service). The same
  answer on the advisories, a 401 and a 403 are never a refusal (pause "unexpected answer"). Kept as two salted
  8-bit prints with labels `a` and `b` in /data (1 key in 65,536 shares both); in the process, the refused key itself
  is kept in memory only and decides: a key typed after a refusal is always tried, even if both prints coincide
  (test with a bounded search). After a restart, both prints must match. Lifted by another key, by a success of the
  button's retry (one request, one minute at least after the previous one), or by any success.
- **Times**: local Winnipeg times without offset, placed with the America/Winnipeg rules (the skipped spring hour
  read in CST, the repeated fall hour the first one). An answer is used only when its `Date` is within 5 minutes of
  the local clock and its `query-time` within 3 minutes of its `Date`. Minutes counted against `query-time`,
  rounded down; up to 1 min past = due; more than 3 h ahead dropped.
- **Manitoba time**: the tz database 2026e has America/Winnipeg on UTC-5 all year from November 2026 (no fall
  back). Times are placed with the image's Node time zone data (Intl), never a rule of the module; an image with
  older data would read `query-time` one hour off in winter, which the 3-minute check against the `Date` of the
  answer refuses (nothing published, status "far from its date"). The tests use dates where the old and the new
  rules agree.
- **Departures**: the estimated departure time, else the scheduled one (arrival when the departure is absent);
  "timetable" when no estimate or no bus is named; "N min late" from 1 min; a cancelled scheduled stop is no
  departure. "No departure" is published only from an answer that names the stop (v4 returns a single stop; a list
  is refused as a format error). A 404 is an unknown stop, asked again after 30 min. At most 6 departures per
  route are asked (`max-results-per-route`), so the 30-minute counter counts 6 per route at most.
- **Texts, not numbers** for the next and following departure: Gladys cannot clear a number.
- **Scene trigger**: a new advisory id, updated within 24 h; the first read only learns; 10 events per read at
  most; ids kept 30 days (500 at most) in /data, written before the events leave.
- **/data unreadable**: never overwritten; read again every 10 s on its own timer; once readable, merged on the safe
  side (later pause, a refusal of memory kept, a refusal of the file lifted only by a key accepted in this process,
  seen advisories united). `FileStore.load` tested with EACCES/EIO injected, EISDIR, truncated JSON, over 1 MB.
- **Not done in 0.1.0**: stop search by name or near the house (the Stops service could do it, at the cost of
  requests), stop features, trip planner.
- **Mutation** (r1): 17 mutants added for the corrections (the two "Invalid API Key" conditions, a 200 not JSON,
  the advisories `query-time`, stop pauses, general failure, global category, plan, key pauses, restart pace,
  request cut, route label).
- **Mutation** (milestone 1): 34 mutants of the guards in `scripts/mutants.json`, run one at a time with
  `scripts/mutants.mjs` (copy of the repository, node_modules copied, baseline first): all killed. Four survivors of
  the first run got a test: the in-memory comparison of a key typed in the process (a twin refusal read back from
  /data), the pauses lifted by a key change, a pause started by the request in flight, a refusal of memory kept
  when /data comes back.

## Next patch

- [ ] `.github/workflows/ci.yml`: `timeout-minutes` on the jobs (r1 m8), with the shared template (chicago-transit too).

- Review r2 minor (`_lots/lot28/reviews/winnipeg-transit-r2.md`): the route filter also accepts the route `key` (`src/wt.js:249-259`, `src/watch.js:36`): limit it to `number` and `badge-label`; the button does not retry during a 401/403 pause.
