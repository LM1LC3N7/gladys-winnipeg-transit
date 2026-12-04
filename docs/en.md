# Winnipeg Bus Departures

The **next buses** at up to five Winnipeg stops and the **service advisories**
of the network, in Gladys. Data provided by permission of Winnipeg Transit, a
department of The City of Winnipeg.

This integration is unofficial: it is not affiliated with, endorsed nor
sponsored by Winnipeg Transit nor The City of Winnipeg, and it is not an
official source. Check winnipegtransit.com or the stop before you travel. It
was **never tested with a real key** nor on a real Gladys installation by its
author: the answers of the Open Data Web Service (API v4) were simulated in
the tests from its documentation and from a real answer published by an
open-source client; only the answer to a missing key was seen live.

## Get started

1. **Get a free API key.** Sign up on the
   [Open Data Web Service](https://api.winnipegtransit.com/home/users/new),
   accept its [terms of use](https://api.winnipegtransit.com/home/terms), and
   copy the key it gives you.
2. **Find the stop numbers.** Each stop has a five-digit number, shown on the
   sign of the stop and in the trip planner of winnipegtransit.com (e.g.
   10064).
3. **Install the integration**, paste the key, type the stop numbers in its
   configuration and save. Open the **Discover** tab and press **Add** on each
   stop, and on "Winnipeg bus advisories" if you want them. A stop device is
   named after its number and the name the service gives it ("10064 WB
   Portage@Main") after the first read, unless you typed a name (30
   characters at most).

**One device per stop slot.** A device belongs to a slot and its stop number:
if you type another number in a slot, the integration offers a new device; the
old one is no longer updated and keeps its last values (the configuration page
lists it under "Not updated any more": delete it in Gladys). Changing the
routes filter keeps the device. Two slots may watch the same stop with
different routes: they share one request.

## What each device shows

| Feature                      | Type    | Content                                                                                                                       |
| ---------------------------- | ------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Next departure               | text    | "11 → Glenway in 4 min (14:04, 2 min late)"; "due" under a minute; "timetable" when no bus reports its position for that trip |
| Following departure          | text    | the same for the next one                                                                                                     |
| Departures (30 min)          | counter | for scenes, e.g. "more than 0"                                                                                                |
| Departures                   | text    | "14:00 · 11 → Glenway 4, 11 min · BLUE → Downtown 6 min"                                                                      |
| Service advisories in effect | counter | on the "Winnipeg bus advisories" device: the advisories of fixed-route transit and the global ones                            |
| Service advisory             | text    | the most urgent advisory (priority 1 first) and how many more                                                                 |

The times are Winnipeg times. The service gives the departures of the next two
hours. Every read publishes every value: a departure that is gone becomes "No
following departure (read 14:05)", never a number left behind. A cancelled
trip is not a departure. A failed or unreadable read publishes **nothing** (no
0): the configuration page says why and since when. The texts of the service
(stop names, destinations, advisories) are in English.

The scene trigger **New Winnipeg bus service advisory** fires once for an
advisory seen for the first time, when it was updated within the last 24
hours (the first read only learns the advisories already there). Its title,
text, priority (1 high, 5 low) and id are available to the scene.

## Requests and limits

- One request per watched stop number and per read (one minute by default,
  setting "Read interval", 60 to 900 s), and one request for the advisories
  every 10 minutes. One request at a time, 1 s apart at least.
- The service allows **100 requests per minute** per key and per address
  (documentation read on 2026-12-04). The integration never sends more than
  50 in any minute (5 stops and the advisories make 6), so the same key can
  serve something else.
- A 429 ("too many requests") pauses both the stops and the advisories from 2
  minutes, doubled up to 6 hours, longer when the service says so
  (`Retry-After`); a server error or an unexpected answer pauses that service
  from 1 minute, doubled up to 6 hours. The pauses are kept in `/data`.
- If the service **refuses the key** (its answer "Invalid API Key" to a stop),
  nothing is sent with it any more, even after a restart, until you type
  another key or press **Show the last read / retry the key**, which sends one
  request with it (one minute at least after the previous one). A success
  lifts the refusal. An HTTP 401 or 403, and any answer of the advisories, are
  not taken as a refusal.
- A restart, a reconnection, a saved configuration that did not change and
  Discovery never read sooner than the interval. The button reads only to
  retry a refused key, as said above.

## Your key

The key is kept by Gladys in its database, never shown again, and sent only
to Winnipeg Transit (in the address of each request, as the service
requires). The integration never writes it to its logs, its status nor
`/data`: it keeps two salted 8-bit prints of a refused key there, enough to
know "another key" after a restart, far too short to find the key back. A key
you type while the integration runs is always tried after a refusal; one typed
while it was stopped shares both prints with the refused one once in 65,536
(then press the button).

## Troubleshooting

The message at the top of the configuration page tells where each stop and
the advisories stand. Common messages:

- "The service does not know this stop number": check the number; asked again
  after 30 minutes.
- "Differs from the clock of this machine": set the clock of the machine that
  runs Gladys.
- "The state file of /data is unreadable": the integration runs from memory,
  never overwrites the file, and reads it again every 10 seconds.

## Terms of use

The Open Data Web Service is used under its terms of use (a revocable licence,
any lawful purpose, queries may be limited). Its data is under the Public
Domain Dedication and Licence (PDDL). See `THIRD_PARTY_NOTICES.md`.
