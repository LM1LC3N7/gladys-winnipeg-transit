// -----------------------------------------------------------------------------
// The fixed values of the integration: the Open Data Web Service of Winnipeg
// Transit (API v4), its pace and its published limit, the bounds of what is
// read, and the keys shared with the manifest.
// -----------------------------------------------------------------------------

import { readFileSync } from 'node:fs';

/** The version of the package (the release bumps it): the User-Agent follows. */
export const VERSION = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
).version;

/** The Open Data Web Service, version 4 (v3 is still served, v2 deprecated). */
export const API_BASE = 'https://api.winnipegtransit.com/v4';

/** An honest User-Agent naming the integration, never a browser's. */
export const USER_AGENT = `gladys-winnipeg-transit/${VERSION} (+https://github.com/LM1LC3N7/gladys-winnipeg-transit)`;

export const SECOND = 1000;
export const MINUTE = 60 * SECOND;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

/** One request at a time, 1 s at least between the starts of two. */
export const REQUEST_GAP = SECOND;
/** One request never lasts longer (connection, answer and body). */
export const REQUEST_TIMEOUT = 15 * SECOND;
/** A body larger than this is cut before it is read in full (memory bound). */
export const MAX_BODY_BYTES = 1024 * 1024;
/** The body of an error answer is read up to this (to tell "Invalid API Key"). */
export const MAX_ERROR_BYTES = 1024;
/** Items read per answer at most; a longer list is refused (never cut). */
export const MAX_ITEMS = 500;

/**
 * The published limit: "Each API key is allowed 100 requests per IP address
 * per minute" (API overview, read on 2026-12-04). The integration keeps to
 * half of it in any sliding minute, so that the same key can serve something
 * else from the same address; a round of 5 stops and the advisories is 6.
 */
export const PUBLISHED_PER_MINUTE = 100;
export const MINUTE_CAP = 50;

/**
 * The read interval of the departures, in seconds (config `refresh_seconds`).
 * One minute at least: the estimated times are not refreshed faster than
 * that for a rider, and the published limit is per minute.
 */
export const REFRESH_DEFAULT = 60;
export const REFRESH_MIN = 60;
export const REFRESH_MAX = 900;

/** The service advisories are read every 10 minutes (a round within 5 s of it counts). */
export const ADVISORIES_INTERVAL = 10 * MINUTE;
export const ADVISORIES_SLACK = 5 * SECOND;
/** A failed advisories read is retried later, doubled, bounded. */
export const ADVISORIES_RETRY_MAX = HOUR;
/** Advisories asked per read (the `limit` parameter of the service). */
export const ADVISORIES_LIMIT = 50;
/** A stop the service does not know is asked again after this. */
export const MISSING_RETRY = 30 * MINUTE;

/** Pauses after a 429 and a server error, doubled each time, bounded. */
export const PAUSE_429_FIRST = 2 * MINUTE;
export const PAUSE_5XX_FIRST = MINUTE;
export const PAUSE_MIN = MINUTE;
export const PAUSE_MAX = 6 * HOUR;

/** `getConfig()` failing on a connection: retried forever, spaced out. */
export const CONFIG_RETRY_FIRST = 5 * SECOND;
export const CONFIG_RETRY_MAX = 5 * MINUTE;

/**
 * A server `Date` further than this from the local clock is not believed: the
 * local clock is wrong, or the answer is an old copy. Nothing is published.
 */
export const CLOCK_SKEW = 5 * MINUTE;
/** The `query-time` inside an answer must be this close to its `Date`. */
export const STAMP_SKEW = 3 * MINUTE;
/** Departures counted on the counter: within this window. */
export const WINDOW_MINUTES = 30;
/** A departure further than this is ignored (the schedule spans 2 h by default). */
export const HORIZON = 3 * HOUR;
/** A departure up to this much in the past is "due" (0 min). */
export const LEAVING_GRACE = MINUTE;
/** Scheduled stops asked per route (the `max-results-per-route` parameter). */
export const PER_ROUTE = 6;
/** An estimate this much later than the timetable is "late". */
export const LATE_AFTER = MINUTE;

/**
 * The status of the service (an Emergency Service Plan or not) read with
 * each round of the stops; a plan seen is believed this long without a new
 * read (a failed status read never holds the departures).
 */
export const PLAN_BELIEVED = 15 * MINUTE;

/** Advisory ids remembered (scene trigger), and for how long. */
export const SEEN_MAX = 500;
export const SEEN_KEEP = 30 * DAY;
/** Scene events fired per read, at most. */
export const SCENE_EVENTS_PER_READ = 10;
/** An advisory is announced when updated within this before the read. */
export const FRESH_ADVISORY = DAY;

/** Watched stops (one Gladys device each). */
export const STOP_SLOTS = [1, 2, 3, 4, 5];
export const ROUTES_MAX = 8;
/** The name typed for a stop; the Gladys device name stays short. */
export const NAME_MAX = 30;
/** A Winnipeg Transit stop number: five digits (10064, 50633, 60105). */
export const STOP_ID = /^\d{5}$/;
/** A route ("11", "BLUE", "D19", "FX3"). */
export const ROUTE = /^[A-Za-z0-9]{1,6}$/;
/** An API key: letters, digits, dash, underscore (never echoed, never logged). */
export const KEY_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;

/** Counters are bounded. */
export const COUNT_MAX = MAX_ITEMS;
/** The texts published on the device, in characters. */
export const SUMMARY_MAX = 600;
export const ADVISORY_TEXT_MAX = 600;
/** The texts handed to a scene (the core accepts 1000 characters). */
export const SCENE_TEXT_MAX = 900;

export const FEATURES = Object.freeze({
  NEXT: 'next',
  SECOND: 'second',
  DEPARTURES: 'departures',
  SUMMARY: 'summary',
  ADVISORIES: 'advisories',
  ADVISORY_TEXT: 'advisory_text',
  SERVICE_STATUS: 'service_status',
});

/** The device kinds: one per watched stop, one for the network's advisories. */
export const KINDS = Object.freeze(['stop', 'network']);
export const NETWORK_ID = 'advisories';

export const ACTIONS = Object.freeze({ TEST: 'test' });
export const SCENE_TRIGGER = 'new_advisory';

/** The time zone of the service: its times are local, without offset. */
export const TIME_ZONE = 'America/Winnipeg';

export const STATE_FILE = '/data/winnipeg-transit-state.json';
