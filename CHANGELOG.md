# Changelog

All notable changes to this integration are documented in this file. The format
follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project
uses [semantic versioning](https://semver.org/).

Describe each change under `## [Unreleased]` as you make it. The Release
workflow moves that section under the version it ships, and the section becomes
the notes of the version's GitHub Release.

## [Unreleased]

### Added

- The next buses at up to five Winnipeg stops (next and following departure, departures within 30 minutes,
  summary), read from the Winnipeg Transit Open Data Web Service, API v4, with a free key.
- The service advisories of the network (one device) and the scene trigger "New Winnipeg bus service advisory".
- Courtesy toward the service: one request at a time, 1 s apart, 50 in any minute at most (the published limit is
  100), one request per stop and per read (one minute at least), the advisories every 10 minutes; pauses after a
  429 or a server error kept in `/data`; a refused key never sent again on its own.

### Security

- `ws` 8.23.1 in the lock (GHSA-37g9-w4hg-h9qr, dependency of the integration SDK).
