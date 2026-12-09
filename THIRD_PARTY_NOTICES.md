# Third-party notices

## Winnipeg Transit Open Data Web Service

Data provided by permission of Winnipeg Transit, a department of The City of Winnipeg. The integration reads, at
run time, the Open Data Web Service of Winnipeg Transit, API v4 (`https://api.winnipegtransit.com/v4`: Stop
Schedules and Service Advisories), with the key of each user, from their own Gladys.

The use of the service is governed by its Terms of Use (https://api.winnipegtransit.com/home/terms, read on
2026-12-04): a world-wide, royalty-free, non-exclusive, limited, revocable licence to use the Web Service for any
lawful purpose; the City may limit the number of queries; no warranty; no public representation of participation,
sponsorship, approval or endorsement; no trade-mark, official mark, emblem or logo of Winnipeg Transit or The City
of Winnipeg without written consent; no implied association or affiliation. The credit line the terms encourage is
used: "Data provided by permission of Winnipeg Transit, a department of The City of Winnipeg". The name of the
integration ("Winnipeg Bus Departures") holds no mark of Winnipeg Transit; the cover holds no logo.

The data obtained through the service is licensed under the Open Data Commons Public Domain Dedication and Licence
(PDDL, https://api.winnipegtransit.com/home/licence). The request limit is published on the API overview: 100
requests per key, per IP address and per minute.

No code of Winnipeg Transit is used: the client is written from the API v4 documentation (overview, example,
Stop Schedules, Stops, Routes, Service Advisories and Statuses pages) and the observed answer to a missing key.
The test answers are synthetic: their shape is written from that documentation only (its sample results need a
login and were never seen), every value is invented, and the fields of the advisories and the object that wraps
the status are assumed. No third-party code nor captured data is used or redistributed.

## gladys-testkit

`test/kit/clock.mjs` is copied from gladys-testkit (Apache-2.0, same author as this repository).

## npm dependencies

The only runtime dependency is `@gladysassistant/integration-sdk` (Apache-2.0); its license ships in
`node_modules/@gladysassistant/integration-sdk/LICENSE` of the image.

Winnipeg Transit and its logo are trademarks of The City of Winnipeg. This integration is unofficial and is not affiliated with, endorsed or sponsored by The City of Winnipeg.
