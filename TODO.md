# TODO

## Before announcing

- [ ] Try it with a real key: the answers with a key were only simulated (the API v4 documentation and a real stop
      schedule published as a test fixture by an open-source client, backspace/textabus, fetched from v4).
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
- [ ] The `badge-label` of the new Primary Transit Network routes ("BLUE", "D19", "FX3"): the route label shown and
      matched by the filter is `badge-label`, else `number`, else `key`.

## Decisions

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
- **Pauses**: a 429 pauses both services (the limit is the key's), 2 min doubled up to 6 h, `Retry-After` kept when
  longer; a 5xx or another unexpected status pauses that service, 1 min doubled up to 6 h; kept in /data, a pause
  longer than 12 h in /data is not believed.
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
  "timetable" when no estimate or no bus is named (as mtransit's reading of v4); "N min late" from 1 min; a
  cancelled scheduled stop is no departure. "No departure" is published only from an answer that names the stop
  (v4 may list it once per effective period). A 404 is an unknown stop, asked again after 30 min.
- **Texts, not numbers** for the next and following departure: Gladys cannot clear a number.
- **Scene trigger**: a new advisory id, updated within 24 h; the first read only learns; 10 events per read at
  most; ids kept 30 days (500 at most) in /data, written before the events leave.
- **/data unreadable**: never overwritten; read again every 10 s on its own timer; once readable, merged on the safe
  side (later pause, a refusal of memory kept, a refusal of the file lifted only by a key accepted in this process,
  seen advisories united). `FileStore.load` tested with EACCES/EIO injected, EISDIR, truncated JSON, over 1 MB.
- **Not done in 0.1.0**: stop search by name or near the house (the Stops service could do it, at the cost of
  requests), stop features, trip planner.
- **Mutation** (milestone 1): 34 mutants of the guards in `scripts/mutants.json`, run one at a time with
  `scripts/mutants.mjs` (copy of the repository, node_modules copied, baseline first): all killed. Four survivors of
  the first run got a test: the in-memory comparison of a key typed in the process (a twin refusal read back from
  /data), the pauses lifted by a key change, a pause started by the request in flight, a refusal of memory kept
  when /data comes back.
