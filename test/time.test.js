// -----------------------------------------------------------------------------
// Winnipeg local times: winter (CST, UTC-6), summer (CDT, UTC-5), the hours of
// the changes, and what is refused rather than guessed. The dates are chosen
// before November 2026: Manitoba then kept daylight time all year (tzdata
// 2026e), and an older Node may not know it yet; the code follows the time
// zone database of the image, never a rule of its own.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readWinnipegTime, winnipegParts } from '../src/time.js';

test('winter (CST) and summer (CDT)', () => {
  assert.equal(readWinnipegTime('2026-01-15T14:00:00'), Date.parse('2026-01-15T20:00:00Z'));
  assert.equal(readWinnipegTime('2026-07-01T14:00:00'), Date.parse('2026-07-01T19:00:00Z'));
  assert.equal(readWinnipegTime('2026-07-01T14:00'), Date.parse('2026-07-01T19:00:00Z'));
  assert.equal(readWinnipegTime(' 2026-07-01T14:00:00.250 '), Date.parse('2026-07-01T19:00:00Z'));
});

test('the hours of the changes: the skipped one read in CST, the repeated one the first', () => {
  // 2026-03-08 02:30 does not exist in Winnipeg: read with the offset before the change.
  assert.equal(readWinnipegTime('2026-03-08T02:30:00'), Date.parse('2026-03-08T08:30:00Z'));
  // 2025-11-02 01:30 happened twice: the first one (CDT).
  assert.equal(readWinnipegTime('2025-11-02T01:30:00'), Date.parse('2025-11-02T06:30:00Z'));
  assert.equal(readWinnipegTime('2025-11-02T03:00:00'), Date.parse('2025-11-02T09:00:00Z'));
});

test('midnight west and east of UTC midnight', () => {
  // 23:30 in Winnipeg is the next day in UTC.
  assert.equal(readWinnipegTime('2026-01-31T23:30:00'), Date.parse('2026-02-01T05:30:00Z'));
  const p = winnipegParts(Date.parse('2026-02-01T05:30:00Z'));
  assert.deepEqual([p.year, p.month, p.day, p.hour], [2026, 1, 31, 23]);
  assert.equal(readWinnipegTime('2026-02-01T00:10:00'), Date.parse('2026-02-01T06:10:00Z'));
  // Summer, east of UTC midnight: 20:30 in Winnipeg is 01:30 the next day in UTC.
  assert.equal(readWinnipegTime('2026-07-15T20:30:00'), Date.parse('2026-07-16T01:30:00Z'));
});

test('what is not a local time of the service is refused, never guessed', () => {
  for (const value of [
    '2026-12-04T14:00:00Z',
    '2026-12-04T14:00:00-06:00',
    '2026-12-04',
    '14:00:00',
    '2026-02-30T10:00:00',
    '2026-12-04T24:00:00',
    '1999-12-04T14:00:00',
    '',
    null,
    12345,
  ]) {
    assert.equal(readWinnipegTime(value), null, String(value));
  }
});
