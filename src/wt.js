// -----------------------------------------------------------------------------
// The Open Data Web Service of Winnipeg Transit, API v4: one GET with an
// honest User-Agent, a bounded time and a bounded body (cut before it is read
// in full); then each answer read strictly into small objects. Nothing here
// retries, waits or keeps state: the app paces the requests and decides.
//
// As documented on api.winnipegtransit.com/home/api/v4 (read on 2026-12-04)
// and checked on the live service without a key:
//   - the key travels in the query string (`api-key`), as the service
//     requires: the URL of a request is never logged nor shown, an error says
//     its kind only;
//   - a missing or refused key answers HTTP 500, `text/plain`, with the body
//     "Invalid API Key" (seen live on 2026-12-04): that exact body only is a
//     refusal; any other 5xx is a server error, and a 401 or a 403 (the
//     service sits behind a web application firewall) is never a refusal;
//   - JSON is asked by the `.json` suffix; keys are hyphenated
//     (`json-camel-case=false`, the documented default, asked explicitly);
//   - the times are local Winnipeg times without offset;
//   - a stop schedule names one stop (v4 always returns a single stop);
//   - the status of the service (Statuses service, `statuses/schedule`) is
//     "regular" or "esp-1" to "esp-3" (an Emergency Service Plan): the
//     documentation's example says to check it first and, under a plan, to
//     stop there and tell the users that the results may not be reliable.
//     Its fields (`name`, `value`, `message`, `updated-at`) are documented;
//     the object that wraps them is not (sample results need a login), so it
//     is read under `status` or at the root.
// -----------------------------------------------------------------------------

import {
  ADVISORIES_LIMIT,
  API_BASE,
  MAX_BODY_BYTES,
  MAX_ERROR_BYTES,
  MAX_ITEMS,
  PAUSE_MAX,
  PER_ROUTE,
  REQUEST_TIMEOUT,
  USER_AGENT,
} from './constants.js';
import { readWinnipegTime } from './time.js';

const RETRY_AFTER_MAX_SECONDS = PAUSE_MAX / 1000;

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/g;
const TEXT_MAX = 2000;
const REFUSED_BODY = /^invalid api key\.?$/i;

/** The schedule of one stop: the next departures of every route, 2 h ahead. */
export function scheduleUrl(key, stop, base = API_BASE) {
  const params = new URLSearchParams({
    'max-results-per-route': String(PER_ROUTE),
    'json-camel-case': 'false',
    'api-key': key,
  });
  return `${base}/stops/${encodeURIComponent(stop)}/schedule.json?${params}`;
}

/** The status of the schedule service (regular, or an Emergency Service Plan). */
export function statusUrl(key, base = API_BASE) {
  const params = new URLSearchParams({ 'json-camel-case': 'false', 'api-key': key });
  return `${base}/statuses/schedule.json?${params}`;
}

/** The service advisories in effect (fixed-route transit, global included). */
export function advisoriesUrl(key, base = API_BASE) {
  const params = new URLSearchParams({
    category: 'transit',
    limit: String(ADVISORIES_LIMIT),
    'json-camel-case': 'false',
    'api-key': key,
  });
  return `${base}/service-advisories.json?${params}`;
}

/**
 * One GET. Resolves `{ ok: true, json, serverDate }` or `{ ok: false, kind,
 * status?, retryAfter?, serverDate }`, `kind` among `network`, `timeout`,
 * `rate` (429), `server` (5xx), `key_refused` (500 "Invalid API Key"),
 * `not_found` (404), `http` (other status), `format`, `too_big`.
 * Never throws, never says the URL.
 */
export async function getJson(target, { fetchImpl = fetch, timers = globalThis, signal } = {}) {
  const controller = new AbortController();
  let timedOut = false;
  const timer = timers.setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, REQUEST_TIMEOUT);
  // The app's stop cuts the request in flight (`signal`), never left to its 15 s.
  const cut = () => controller.abort();
  if (signal?.aborted) controller.abort();
  signal?.addEventListener?.('abort', cut, { once: true });
  let response;
  try {
    response = await fetchImpl(target, {
      method: 'GET',
      headers: { Accept: 'application/json', 'User-Agent': USER_AGENT },
      redirect: 'error',
      signal: controller.signal,
    });
  } catch {
    timers.clearTimeout(timer);
    signal?.removeEventListener?.('abort', cut);
    return { ok: false, kind: timedOut ? 'timeout' : 'network', serverDate: null };
  }
  const serverDate = readHttpDate(response.headers.get('date'));
  const base = { serverDate };
  try {
    if (response.status === 429) {
      const retryAfter = readRetryAfter(response.headers.get('retry-after'), serverDate);
      return { ok: false, kind: 'rate', status: 429, retryAfter, ...base };
    }
    if (response.status >= 500) {
      const retryAfter = readRetryAfter(response.headers.get('retry-after'), serverDate);
      if (response.status === 500 && /^text\/plain\b/i.test(contentType(response))) {
        const text = await readBounded(response, MAX_ERROR_BYTES);
        if (text !== null && REFUSED_BODY.test(text.trim())) {
          return { ok: false, kind: 'key_refused', status: 500, ...base };
        }
      }
      return { ok: false, kind: 'server', status: response.status, retryAfter, ...base };
    }
    if (response.status === 404) return { ok: false, kind: 'not_found', status: 404, ...base };
    if (response.status !== 200) {
      return { ok: false, kind: 'http', status: response.status, ...base };
    }
    if (!/\bjson\b/i.test(contentType(response))) {
      return { ok: false, kind: 'format', status: 200, ...base };
    }
    const declared = Number(response.headers.get('content-length'));
    if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
      return { ok: false, kind: 'too_big', status: 200, ...base };
    }
    const text = await readBounded(response);
    if (text === null) return { ok: false, kind: 'too_big', status: 200, ...base };
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      return { ok: false, kind: 'format', status: 200, ...base };
    }
    return { ok: true, json, ...base };
  } catch {
    return { ok: false, kind: timedOut ? 'timeout' : 'network', ...base };
  } finally {
    timers.clearTimeout(timer);
    signal?.removeEventListener?.('abort', cut);
    // A body left unread is released, never kept open.
    response.body?.cancel?.().catch?.(() => {});
  }
}

const contentType = (response) => response.headers.get('content-type') ?? '';

/** The body as text, or `null` past `max` bytes (the rest never read). */
async function readBounded(response, max = MAX_BODY_BYTES) {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))).toString('utf8');
}

/** An HTTP date (`Fri, 04 Dec 2026 20:46:45 GMT`) in ms, or `null`. */
export function readHttpDate(value) {
  if (
    typeof value !== 'string' ||
    !/^[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(value.trim())
  ) {
    return null;
  }
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

/** `Retry-After` in ms (seconds or an HTTP date read against the server's). */
export function readRetryAfter(value, serverDate) {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (/^\d+$/.test(text)) return Math.min(Number(text), RETRY_AFTER_MAX_SECONDS) * 1000;
  const at = readHttpDate(text);
  if (at !== null && serverDate !== null) return Math.max(0, at - serverDate);
  return null;
}

/** A text from the API, bounded, without control bytes; `''` when absent. */
export function readString(value, max = TEXT_MAX) {
  if (typeof value === 'number' && Number.isFinite(value)) value = String(value);
  if (typeof value !== 'string') return '';
  const clean = value.replace(CONTROL, ' ').replace(/\s+/g, ' ').trim();
  return [...clean].slice(0, max).join('');
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };

/** An HTML text of an advisory as plain text (tags dropped, common entities read). */
export function plainText(value, max = TEXT_MAX) {
  if (typeof value !== 'string') return '';
  // Bounded before the replacements: linear, never a large input.
  const text = value
    .slice(0, 8 * max)
    .replace(/<(br|\/p|\/li|\/div)[^>]*>/gi, ' ')
    .replace(/<[^>]*>/g, '')
    .replace(/&(amp|lt|gt|quot|apos|nbsp|#39);/g, (_, name) => ENTITIES[name]);
  return readString(text, max);
}

const isObject = (value) => !!value && typeof value === 'object' && !Array.isArray(value);

/**
 * A list as the service sends it: an array, one object (a list of one),
 * absent or null (empty). `null` when it is something else or longer than
 * MAX_ITEMS.
 */
export function readList(value) {
  if (value === undefined || value === null) return [];
  if (isObject(value)) return [value];
  if (!Array.isArray(value) || value.length > MAX_ITEMS) return null;
  return value;
}

/** A true/false flag ("true", "false", true, false), or null. */
function readFlag(value) {
  if (value === true || value === 'true') return true;
  if (value === false || value === 'false') return false;
  return null;
}

/** A route as riders see it ("11", "BLUE", "D19"), upper case, or null. */
export function readRoute(value) {
  const text = typeof value === 'number' && Number.isInteger(value) ? String(value) : value;
  return typeof text === 'string' && /^[A-Za-z0-9]{1,6}$/.test(text.trim())
    ? text.trim().toUpperCase()
    : null;
}

/**
 * The labels of a route, valid ones only, in order: `number` (documented as
 * "the route number, e.g., BLUE, FX4, D15, 224"), `badge-label` (its
 * shorthand), `key`. A value present but invalid is skipped, never fatal.
 */
export function routeLabels(route) {
  const labels = [];
  for (const value of [route.number, route['badge-label'], route.key]) {
    const label = readRoute(value);
    if (label && !labels.includes(label)) labels.push(label);
  }
  return labels;
}

/** An advisory id as a string (`42`, `ab-12`), or null. */
function readAdvisoryId(value) {
  const text = typeof value === 'number' && Number.isInteger(value) ? String(value) : value;
  return typeof text === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(text.trim()) ? text.trim() : null;
}

/** A stop number as a string, or null. */
function readStopNumber(value) {
  const text = typeof value === 'number' && Number.isInteger(value) ? String(value) : value;
  return typeof text === 'string' && /^\d{1,6}$/.test(text.trim()) ? text.trim() : null;
}

// --- Stop schedules --------------------------------------------------------------

/**
 * One time pair (`{ scheduled, estimated }`): `{ scheduled, estimated }` in
 * UTC ms (each null when absent), or `undefined` when a value is there but
 * cannot be read.
 */
function readTimes(value) {
  if (value === undefined || value === null) return { scheduled: null, estimated: null };
  if (!isObject(value)) return undefined;
  const out = {};
  for (const key of ['scheduled', 'estimated']) {
    const raw = value[key];
    if (raw === undefined || raw === null || raw === '') {
      out[key] = null;
      continue;
    }
    const ms = readWinnipegTime(raw);
    if (ms === null) return undefined;
    out[key] = ms;
  }
  return out;
}

/**
 * One scheduled stop, or `null` when it lacks what places it. The departure
 * time is the estimated one, else the scheduled one (of the departure, else
 * of the arrival); `realtime` when an estimate is given and a bus is named.
 */
export function readScheduledStop(item, route, aliases = [route]) {
  if (!isObject(item) || !isObject(item.times)) return null;
  const cancelled =
    item.cancelled === undefined || item.cancelled === null ? false : readFlag(item.cancelled);
  if (cancelled === null) return null;
  const departure = readTimes(item.times.departure);
  const arrival = readTimes(item.times.arrival);
  if (!departure || !arrival) return null;
  const scheduled = departure.scheduled ?? arrival.scheduled;
  const estimated = departure.estimated ?? arrival.estimated;
  const time = estimated ?? scheduled;
  if (time === null) return null;
  const variant = isObject(item.variant) ? item.variant : {};
  return {
    id: readString(item.key, 40),
    route,
    aliases,
    headsign: readString(variant.name, 80),
    time,
    scheduled,
    realtime: estimated !== null && isObject(item.bus),
    cancelled,
  };
}

/**
 * A stop schedule answer for `stop`: `{ ok: true, at, name, departures,
 * routes }` (`at`: its `query-time`, UTC ms), or `{ ok: false, kind }`:
 * `format`, `no_date`, `stop_mismatch` (the answer names another stop),
 * `unreadable` (a scheduled stop that cannot be read: never published short).
 */
export function readSchedule(json, stop) {
  const root = isObject(json) && isObject(json['stop-schedule']) ? json['stop-schedule'] : null;
  if (!root) return { ok: false, kind: 'format' };
  const at = readWinnipegTime(json['query-time']);
  if (at === null) return { ok: false, kind: 'no_date' };
  const own = root.stop;
  if (!isObject(own)) return { ok: false, kind: 'format' };
  if (readStopNumber(own.number) !== stop) return { ok: false, kind: 'stop_mismatch' };
  const schedules = readList(root['route-schedules']);
  if (!schedules) return { ok: false, kind: 'format' };
  const departures = [];
  const routes = [];
  for (const schedule of schedules) {
    if (!isObject(schedule) || !isObject(schedule.route)) return { ok: false, kind: 'unreadable' };
    const labels = routeLabels(schedule.route);
    const route = labels[0];
    const items = readList(schedule['scheduled-stops']);
    if (!route || !items) return { ok: false, kind: 'unreadable' };
    if (!routes.includes(route)) routes.push(route);
    for (const item of items) {
      const departure = readScheduledStop(item, route, labels);
      if (!departure) return { ok: false, kind: 'unreadable' };
      departures.push(departure);
      if (departures.length > MAX_ITEMS) return { ok: false, kind: 'format' };
    }
  }
  return { ok: true, at, name: readString(own.name, 80) || null, departures, routes };
}

// --- Service advisories ------------------------------------------------------------

/** One advisory, or `null` when it lacks its key or its title. */
export function readAdvisory(item) {
  if (!isObject(item)) return null;
  const key = readAdvisoryId(item.key);
  const title = plainText(item.title, 300);
  if (!key || !title) return null;
  const priority =
    Number.isInteger(item.priority) && item.priority >= 1 && item.priority <= 5
      ? item.priority
      : typeof item.priority === 'string' && /^[1-5]$/.test(item.priority)
        ? Number(item.priority)
        : null;
  return {
    id: key,
    title,
    body: plainText(item.body, 900),
    priority,
    category: readString(item.category, 20).toLowerCase(),
    updated: readWinnipegTime(item['updated-at']),
  };
}

/**
 * The categories kept: `transit` (fixed-route service) and `all` (global),
 * the values the documentation names, and `global` (the word it uses for
 * them; the value really sent is not documented); an advisory without a
 * category is kept. The server already filters (`category=transit`).
 */
const KEPT_CATEGORIES = ['transit', 'all', 'global', ''];

/**
 * A service advisories answer: `{ ok: true, at, advisories, dropped }`
 * (`at`: its `query-time`, or null when it carries none; `dropped`: how many
 * advisories of another category were left out, never hidden), or
 * `{ ok: false, kind }` (`format`, `unreadable`). Duplicates dropped.
 */
export function readAdvisories(json) {
  if (!isObject(json)) return { ok: false, kind: 'format' };
  const list = readList(json['service-advisories']);
  if (!list) return { ok: false, kind: 'format' };
  const stamp = json['query-time'];
  const at = stamp === undefined || stamp === null ? null : readWinnipegTime(stamp);
  if (stamp !== undefined && stamp !== null && at === null) return { ok: false, kind: 'no_date' };
  const advisories = [];
  const dropped = new Set();
  for (const item of list) {
    const advisory = readAdvisory(item);
    if (!advisory) return { ok: false, kind: 'unreadable' };
    if (!KEPT_CATEGORIES.includes(advisory.category)) {
      dropped.add(advisory.id);
      continue;
    }
    if (!advisories.some((a) => a.id === advisory.id)) advisories.push(advisory);
  }
  return { ok: true, at, advisories, dropped: dropped.size };
}

// --- Service status ----------------------------------------------------------------

/**
 * A status answer: `{ ok: true, at, value, plan, message }` (`value`:
 * `regular`, `esp-1`..., lower case; `plan`: an Emergency Service Plan is in
 * effect; `at`: `query-time` or null), or `{ ok: false, kind }`.
 */
export function readServiceStatus(json) {
  if (!isObject(json)) return { ok: false, kind: 'format' };
  const status = isObject(json.status) ? json.status : json;
  const value = readString(status.value, 20).toLowerCase();
  if (!/^[a-z0-9-]{1,20}$/.test(value)) return { ok: false, kind: 'unreadable' };
  const stamp = json['query-time'];
  const at = stamp === undefined || stamp === null ? null : readWinnipegTime(stamp);
  if (stamp !== undefined && stamp !== null && at === null) return { ok: false, kind: 'no_date' };
  return {
    ok: true,
    at,
    value,
    plan: /^esp-/.test(value),
    message: plainText(status.message, 200),
  };
}
