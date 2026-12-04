# CLAUDE.md

Project rules for coding assistants (Claude Code reads this file) and for human
contributors.

## What this is

A Gladys Assistant **external integration**: a Node.js service (Node 22+, ESM,
no build step) that runs in its own sandboxed Docker container and talks to
Gladys through
[`@gladysassistant/integration-sdk`](https://github.com/GladysAssistant/integration-sdk-js),
its only runtime dependency. It started from the official JavaScript template.

## Commands

```bash
npm install
npm test                                  # node --test --test-timeout=60000
node --test test/app.test.js              # one file
node --test --test-name-pattern "429"     # tests whose name matches
npm run lint                              # ESLint
npm run format:check                      # Prettier, as the CI runs it
npm run format                            # Prettier, fix in place
npx github:GladysAssistant/integration-store .   # store admission checks
```

The CI (`.github/workflows/ci.yml`) runs `format:check`, `lint` and `test` on
Node 22 and 24, and builds the Docker image: run the three commands before
pushing.

## Architecture

```
index.js                          SDK wiring only: handlers registered before connect()
src/app.js                        WinnipegApp: rounds, pace (1 s gap, 50 a minute), pauses, refused key, status, trigger
src/wt.js                         one bounded GET, strict reading of Stop Schedules, Service Advisories, Statuses (API v4)
src/time.js                       Winnipeg local times (no offset in the API)
src/watch.js                      what a stop sees: its departures, minutes, texts; the advisory texts
src/config.js                     strict reading of the configuration (manifest `config_schema`), key never echoed
src/devices.js                    one read-only device per stop slot (id = slot and stop number), one for advisories
src/i18n.js                       every text, English and French
src/store.js                      /data state (last attempt, pauses, stop pauses, refused key prints, advisories seen)
gladys-assistant-integration.json manifest: name, config_schema, action, scene trigger, image...
docs/en.md, docs/fr.md            user documentation, re-hosted by Gladys (mandatory)
test/                             node --test, fake Gladys of the SDK, virtual clock (test/kit), synthetic answers
scripts/cover.mjs                 generates cover.png (800x534), plain Node
scripts/mutants.mjs, mutants.json mutation check of the guards (one at a time, memcap)
.github/scripts/release.mjs       release helpers (manifest bump, changelog), tested in test/
```

Rules of the service kept by the code: the key travels in the query string (`api-key`, as the service requires),
so a URL is never logged nor shown, and an error says its kind only; 100 requests per key, address and minute are
published: never more than 50 in a sliding minute, one at a time, 1 s apart; a refused key (HTTP 500 `text/plain`
"Invalid API Key" on a stop schedule, nothing else) is never sent again until it changes or the button's retry
succeeds; HTTP 401/403 and anything the advisories answer are never a refusal; never sooner than the interval
(restart, reconnection, unchanged configuration, Discovery; the button only retries a refused key); nothing
published for a failed or unreadable answer, nor "no departure" from an answer that does not name the stop; a
stop in error pauses itself only (every stop in 5xx, a 401/403 or a 429 pause more); under an Emergency Service
Plan (`statuses/schedule` = `esp-*`) no stop is read, as the documentation asks. Test answers: written from the
official v4 documentation only, invented values; no third-party fixture. Terms
of use: no mark of Winnipeg Transit or The City of Winnipeg in the name, no logo, no implied affiliation.

## Rules

- **External ids are forever.** Build them with
  `gladys.externalIds(type, platformId)`, `platformId` being the unique id the
  platform gives the device (serial, cloud id, MAC), never a label. Gladys keys
  devices, their history, scenes and dashboards on them: changing one creates a
  new device and orphans the old one. The same goes for every key users store:
  manifest `config_schema`, `actions`, widget and scene keys, feature keys.
- **The container rootfs is read-only.** Write only under `/data`, the one
  writable volume. Never log tokens, passwords or API keys.
- **Versions belong to the Release workflow** (Actions → Release). Never edit
  `version` in `package.json` or in the manifest, nor the `docker_image` tag,
  by hand (0.1.0 was set by hand once, see TODO.md). `test/manifest.test.js`
  checks they agree.
- **Changelog.** Every user-visible change adds a line under `## [Unreleased]`
  in `CHANGELOG.md` (`### Added`, `Changed`, `Fixed`, `Removed`, `Security`).
  Never write a version heading: the Release workflow moves the section, and it
  becomes the notes of the GitHub Release.
- **Manifest.** Texts are multi-language objects `{ "en": ..., "fr": ... }`:
  `label`, `description` and `placeholder` alike, never a plain string. The
  catalog `description` holds 10 to 100 characters per language. A field the
  older cores do not know needs a higher `gladys_version` minimum
  (`categories`: 4.86.0; `widgets`, `scene_triggers`, `scene_actions`,
  `type: "provider"`: 5.1.0). `test/manifest.test.js` ties the manifest to the
  code (defaults, action, scene and widget handlers): change both sides
  together.
- **User-facing text** is bilingual (English and French): action messages,
  manifest texts, and `docs/en.md` / `docs/fr.md`, kept in sync.
- **Style.** Prettier formats, ESLint catches mistakes. Comments explain why,
  in English. Tests never touch the network.
