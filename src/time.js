// -----------------------------------------------------------------------------
// Winnipeg local time. The Open Data Web Service gives its times in local
// Winnipeg time without an offset ("2024-12-15T00:54:22"): they are placed
// on the UTC time line with the rules of America/Winnipeg (daylight saving
// time included). Pure functions, no clock read.
// -----------------------------------------------------------------------------

import { TIME_ZONE } from './constants.js';

const FORMAT = new Intl.DateTimeFormat('en-US', {
  timeZone: TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

/** The local fields of a UTC time in Winnipeg: `{ year, month, day, hour, minute, second }`. */
export function winnipegParts(ms) {
  const p = {};
  for (const { type, value } of FORMAT.formatToParts(new Date(ms))) {
    if (type !== 'literal') p[type] = Number(value);
  }
  return p;
}

/**
 * A local Winnipeg time to UTC ms. Winnipeg is 5 h (CDT) or 6 h (CST) behind
 * UTC: the reading that shows the same local time wins; in the hour repeated
 * in the fall, the first of the two (CDT); in the hour skipped in spring, the
 * offset before the change (CST).
 */
export function winnipegToUtc(year, month, day, hour = 0, minute = 0, second = 0) {
  const guess = Date.UTC(year, month - 1, day, hour, minute, second);
  for (const candidate of [guess + 5 * 3600 * 1000, guess + 6 * 3600 * 1000]) {
    const p = winnipegParts(candidate);
    if (p.day === day && p.hour === hour && p.minute === minute) return candidate;
  }
  return guess + 6 * 3600 * 1000;
}

// ISO without offset, as the JSON output sends: 2024-12-15T00:54:22
const PATTERN = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d{1,3})?$/;

function valid(y, mo, d, h, mi, s) {
  if (y < 2000 || y > 2200 || mo < 1 || mo > 12 || h > 23 || mi > 59 || s > 59) return false;
  const back = new Date(Date.UTC(y, mo - 1, d));
  return back.getUTCMonth() === mo - 1 && back.getUTCDate() === d;
}

/**
 * A local time of the service in UTC ms, or `null` when it cannot be read. A
 * time carrying an offset or a `Z` is refused: the service never sends one, a
 * different format means a change to look at, not a guess.
 */
export function readWinnipegTime(value) {
  if (typeof value !== 'string') return null;
  const m = PATTERN.exec(value.trim());
  if (!m) return null;
  const [y, mo, d, h, mi] = m.slice(1, 6).map(Number);
  const s = m[6] === undefined ? 0 : Number(m[6]);
  if (!valid(y, mo, d, h, mi, s)) return null;
  return winnipegToUtc(y, mo, d, h, mi, s);
}
