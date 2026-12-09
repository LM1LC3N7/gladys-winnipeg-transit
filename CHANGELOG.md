# Changelog

All notable changes to this integration are documented in this file. The format
follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project
uses [semantic versioning](https://semver.org/).

Describe each change under `## [Unreleased]` as you make it. The Release
workflow moves that section under the version it ships, and the section becomes
the notes of the version's GitHub Release.

## [Unreleased]

## [0.1.2] - 2026-12-09

### Changed

- Trademark notice for Winnipeg Transit (no logo: the terms of use forbid it without written consent)

## [0.1.1] - 2026-12-04

### Added

- The next buses at up to five Winnipeg stops (next and following departure, departures within 30 minutes,
  summary), read from the Winnipeg Transit Open Data Web Service, API v4, with a free key.
- The service advisories of the network (one device) and the scene trigger "New Winnipeg bus service advisory".
- Courtesy toward the service: one request at a time, 1 s apart, 50 in any minute at most (the published limit is
  100), one request per stop and per read (one minute at least), the advisories every 10 minutes; pauses after a
  429 or a server error kept in `/data`; a refused key never sent again on its own.

### Changed

- A stop that answers an error pauses itself only: the other stops are read at each read; the stops all pause
  together on a 429, a 401/403, or when every stop answers a server error.
- The status of the service is read first: under an Emergency Service Plan, as the documentation asks, the stops
  are not read and the devices, the status and a new "Service status" text say it.
- Global advisories are kept; advisories of another category are said, never hidden behind "No service
  advisory"; advisory ids read as strings.
- A route label that cannot be read falls back to the next one (number, badge label, key); the filter matches
  any of them.
- A key change lifts only the pauses the key may have caused; the request in flight is cut at stop; the advisories
  keep their 10-minute pace across a restart.
- Test answers rewritten from the official API v4 documentation only, with invented values.

### Security

- `ws` 8.23.1 in the lock (GHSA-37g9-w4hg-h9qr, dependency of the integration SDK).

[Unreleased]: https://github.com/LM1LC3N7/gladys-winnipeg-transit/compare/v0.1.2...HEAD
[0.1.2]: https://github.com/LM1LC3N7/gladys-winnipeg-transit/compare/v0.1.1...v0.1.2
[0.1.1]: https://github.com/LM1LC3N7/gladys-winnipeg-transit/releases/tag/v0.1.1
