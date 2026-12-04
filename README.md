# Winnipeg Bus Departures for Gladys Assistant

An unofficial [Gladys Assistant](https://gladysassistant.com) integration: the
next buses at up to five Winnipeg stops and the service advisories of the
network, read from the Winnipeg Transit Open Data Web Service (API v4).
Data provided by permission of Winnipeg Transit, a department of The City of
Winnipeg.

It is not affiliated with, endorsed nor sponsored by Winnipeg Transit nor The
City of Winnipeg, and it is not an official source. It was
**never tested with a real key** nor on a real Gladys installation: the answers of the service are
simulated in the tests from its documentation and from a real stop schedule
published by an open-source client; only the answer to a missing key
("Invalid API Key", HTTP 500) was seen live (2026-12-04).

- User documentation: [English](docs/en.md), [français](docs/fr.md).
- Key: free, from the [Open Data Web Service](https://api.winnipegtransit.com/home/api/v4)
  (sign up, accept the terms of use). The service allows 100 requests per
  minute per key and address; the integration sends at most 50 in any minute
  (one per stop and per read, the advisories every 10 minutes).
- Terms: [terms of use of the service](https://api.winnipegtransit.com/home/terms)
  (no trade-mark of Winnipeg Transit or The City of Winnipeg, no implied
  affiliation); data under the PDDL. See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## Development

```bash
npm install
npm test
npm run lint
npm run format:check
node scripts/mutants.mjs      # mutation check of the guards (slow; use memcap)
node scripts/cover.mjs        # regenerates cover.png
```

The rules of the project are in [CLAUDE.md](CLAUDE.md), the decisions in
[TODO.md](TODO.md).

## License

Apache-2.0 for the code of this repository. The data read at run time is
Winnipeg Transit's, under the PDDL (see the notices).
