// -----------------------------------------------------------------------------
// The client of the Open Data Web Service: the URLs, the strict reading of the
// stop schedules and the service advisories, and the bounded GET (statuses
// sorted, "Invalid API Key" told apart, bodies cut).
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  advisoriesUrl,
  getJson,
  plainText,
  readAdvisories,
  readSchedule,
  readRetryAfter,
  readServiceStatus,
  scheduleUrl,
  statusUrl,
} from '../src/wt.js';
import { stopDepartures } from '../src/watch.js';
import { MAX_BODY_BYTES, REQUEST_TIMEOUT } from '../src/constants.js';
import { testClock } from './kit/clock.mjs';
import {
  KEY,
  MINUTE,
  START,
  advisory,
  advisoriesDoc,
  invalidKey,
  local,
  routeSchedule,
  scheduleDoc,
  scheduled,
  statusDoc,
} from './helpers/setup.js';

test('the URLs: v4, JSON, the key in the query string only', () => {
  const s = new URL(scheduleUrl(KEY, '10064'));
  assert.equal(s.origin, 'https://api.winnipegtransit.com');
  assert.equal(s.pathname, '/v4/stops/10064/schedule.json');
  assert.equal(s.searchParams.get('api-key'), KEY);
  assert.equal(s.searchParams.get('max-results-per-route'), '6');
  assert.equal(s.searchParams.get('json-camel-case'), 'false');
  const a = new URL(advisoriesUrl(KEY));
  assert.equal(a.pathname, '/v4/service-advisories.json');
  assert.equal(a.searchParams.get('category'), 'transit');
  assert.equal(a.searchParams.get('limit'), '50');
  assert.equal(a.searchParams.get('api-key'), KEY);
  const st = new URL(statusUrl(KEY));
  assert.equal(st.pathname, '/v4/statuses/schedule.json');
  assert.equal(st.searchParams.get('api-key'), KEY);
});

test('a stop schedule: routes, estimated and timetable times', () => {
  const now = START;
  const doc = scheduleDoc(now, '10064', [
    routeSchedule('11', [scheduled(now, 4, { late: 3 }), scheduled(now, 9, { bus: false })]),
    routeSchedule('BLUE', [scheduled(now, 6, { estimated: false })]),
  ]);
  const read = readSchedule(doc, '10064');
  assert.equal(read.ok, true);
  assert.equal(read.at, now);
  assert.equal(read.name, 'Test Av@Sample 10064');
  assert.deepEqual(read.routes, ['11', 'BLUE']);
  assert.equal(read.departures.length, 3);
  const [first, second, third] = read.departures;
  assert.equal(first.time, now + 4 * MINUTE);
  assert.equal(first.scheduled, now + MINUTE);
  assert.equal(first.realtime, true);
  assert.equal(first.headsign, 'Testwood Loop');
  assert.equal(second.realtime, false, 'no bus named: not real time');
  assert.equal(third.realtime, false);
  assert.equal(third.time, now + 6 * MINUTE);
});

test('a stop schedule is refused whole when a part cannot be read', () => {
  const now = START;
  const good = () => scheduleDoc(now, '10064', [routeSchedule('11', [scheduled(now, 4)])]);
  assert.equal(readSchedule(good(), '10620').kind, 'stop_mismatch');
  assert.equal(readSchedule({}, '10064').kind, 'format');
  const noDate = good();
  delete noDate['query-time'];
  assert.equal(readSchedule(noDate, '10064').kind, 'no_date');
  const offset = good();
  offset['query-time'] = `${local(now)}Z`;
  assert.equal(readSchedule(offset, '10064').kind, 'no_date', 'an offset is never guessed');
  const badTime = good();
  badTime['stop-schedule']['route-schedules'][0]['scheduled-stops'][0].times.departure.estimated =
    '14:05';
  assert.equal(readSchedule(badTime, '10064').kind, 'unreadable');
  const badFlag = good();
  badFlag['stop-schedule']['route-schedules'][0]['scheduled-stops'][0].cancelled = 'maybe';
  assert.equal(readSchedule(badFlag, '10064').kind, 'unreadable');
  const noRoute = good();
  noRoute['stop-schedule']['route-schedules'][0].route = { name: 'x' };
  assert.equal(readSchedule(noRoute, '10064').kind, 'unreadable');
  const many = good();
  many['stop-schedule']['route-schedules'] = Array.from({ length: 501 }, () =>
    routeSchedule('11', []),
  );
  assert.equal(readSchedule(many, '10064').kind, 'format');
  const empty = scheduleDoc(now, '10064', []);
  assert.deepEqual(readSchedule(empty, '10064').departures, []);
  // A cancelled stop is read (the app leaves it out).
  const cancelled = scheduleDoc(now, '10064', [
    routeSchedule('11', [scheduled(now, 4, { cancelled: true })]),
  ]);
  assert.equal(readSchedule(cancelled, '10064').departures[0].cancelled, true);
  // A numeric route of the legacy routes, a key alone.
  const numeric = scheduleDoc(now, '10064', [
    { route: { key: 55 }, 'scheduled-stops': [scheduled(now, 4)] },
  ]);
  assert.deepEqual(readSchedule(numeric, '10064').routes, ['55']);
  // v4 names one stop: a list is not a v4 answer.
  const listed = good();
  listed['stop-schedule'].stop = [listed['stop-schedule'].stop];
  assert.equal(readSchedule(listed, '10064').kind, 'format');
});

test('a route label: number, else badge-label, else key; an invalid one is skipped, never fatal', () => {
  const now = START;
  const doc = (over) => scheduleDoc(now, '10064', [routeSchedule('11', [scheduled(now, 4)], over)]);
  const routes = (over) => readSchedule(doc(over), '10064').routes;
  assert.deepEqual(routes({ number: 'Pembina Express', 'badge-label': 'D19' }), ['D19']);
  assert.deepEqual(routes({ number: 'D-19', 'badge-label': 'D-19', key: 19 }), ['19']);
  assert.deepEqual(routes({ number: 'BLUE', 'badge-label': 'B' }), ['BLUE']);
  assert.equal(
    readSchedule(doc({ number: 'x y', 'badge-label': '', key: 'a b' }), '10064').kind,
    'unreadable',
  );
  // The route filter matches any valid label of the route.
  const read = readSchedule(doc({ number: 'BLUE', 'badge-label': 'B' }), '10064');
  assert.equal(stopDepartures({ routes: ['B'] }, read).length, 1);
  assert.equal(stopDepartures({ routes: ['BLUE'] }, read).length, 1);
  assert.equal(stopDepartures({ routes: ['11X'] }, read).length, 0);
});

test('the advisories: global ones kept, other categories counted, ids as strings', () => {
  const now = START;
  const read = readAdvisories(
    advisoriesDoc(now, [
      advisory(1, now, { category: 'Global' }),
      advisory(2, now, { category: 'global' }),
      advisory('ADV-2026-000123', now, { category: 'TRANSIT' }),
      advisory(4, now, { category: undefined }),
      advisory(5, now, { category: 'Transit Plus' }),
      advisory(5, now, { category: 'Transit Plus' }),
    ]),
  );
  assert.deepEqual(
    read.advisories.map((a) => a.id),
    ['1', '2', 'ADV-2026-000123', '4'],
  );
  assert.equal(read.dropped, 1, 'left out, and said');
  assert.equal(
    readAdvisories(advisoriesDoc(now, [advisory('a'.repeat(41), now)])).kind,
    'unreadable',
  );
});

test('the status of the service: regular, a plan, the wrapping object assumed', () => {
  const now = START;
  assert.deepEqual(readServiceStatus(statusDoc(now)), {
    ok: true,
    at: now,
    value: 'regular',
    plan: false,
    message: 'Synthetic status message',
  });
  const plan = readServiceStatus(statusDoc(now, 'ESP-2'));
  assert.equal(plan.value, 'esp-2');
  assert.equal(plan.plan, true);
  assert.equal(readServiceStatus({ value: 'esp-1' }).plan, true, 'fields at the root');
  assert.equal(readServiceStatus({ status: {} }).kind, 'unreadable');
  assert.equal(readServiceStatus({ status: { value: 'a b' } }).kind, 'unreadable');
  assert.equal(readServiceStatus([]).kind, 'format');
  assert.equal(
    readServiceStatus({ status: { value: 'regular' }, 'query-time': 'x' }).kind,
    'no_date',
  );
});

test('the advisories: HTML made plain, other categories left out, the time optional', () => {
  const now = START;
  const read = readAdvisories(
    advisoriesDoc(now, [
      advisory(96, now),
      advisory(97, now, { category: 'Transit Plus', priority: '4' }),
      advisory(96, now),
      advisory(98, now, { category: 'all', priority: 9 }),
    ]),
  );
  assert.equal(read.ok, true);
  assert.equal(read.at, now);
  assert.deepEqual(
    read.advisories.map((a) => a.id),
    ['96', '98'],
  );
  assert.equal(read.advisories[0].body, 'Route 11 is on a detour & delayed.');
  assert.equal(read.advisories[0].priority, 2);
  assert.equal(read.advisories[1].priority, null, 'out of 1-5: unknown, never 0');
  assert.equal(read.advisories[0].updated, now - 10 * MINUTE);
  const noTime = readAdvisories(advisoriesDoc(now, [], { queryTime: false }));
  assert.deepEqual(noTime, { ok: true, at: null, advisories: [], dropped: 0 });
  assert.equal(readAdvisories({ 'service-advisories': [{ key: 1 }] }).kind, 'unreadable');
  assert.equal(readAdvisories({ 'service-advisories': 'x' }).kind, 'format');
  assert.equal(readAdvisories([]).kind, 'format');
  assert.equal(plainText('<script>a</script>x &lt;b&gt;'), 'ax <b>');
  assert.equal(plainText(`a${'\u0007'}b`), 'a b');
});

const response = (body, init) => new Response(body, init);

test('getJson: an honest User-Agent, no redirect followed, statuses sorted', async () => {
  const seen = [];
  const reply = (r) => async (url, init) => {
    seen.push(init);
    return r();
  };
  const date = new Date(START).toUTCString();
  const ok = await getJson('https://x/', {
    fetchImpl: reply(() =>
      response('{"a":1}', { status: 200, headers: { 'content-type': 'application/json', date } }),
    ),
  });
  assert.deepEqual(ok, { ok: true, json: { a: 1 }, serverDate: START });
  assert.match(seen[0].headers['User-Agent'], /^gladys-winnipeg-transit\/\d+\.\d+\.\d+ \(\+https:/);
  assert.equal(seen[0].redirect, 'error');
  assert.equal(seen[0].method, 'GET');
  const kind = async (fn) => (await getJson('https://x/', { fetchImpl: reply(fn) })).kind;
  assert.equal(await kind(() => invalidKey(START)), 'key_refused');
  assert.equal(
    await kind(() =>
      response('Invalid API Key', { status: 503, headers: { 'content-type': 'text/plain' } }),
    ),
    'server',
    'only a 500 tells a refused key',
  );
  assert.equal(
    await kind(() =>
      response('{"error":"Invalid API Key"}', {
        status: 500,
        headers: { 'content-type': 'application/json' },
      }),
    ),
    'server',
  );
  assert.equal(
    await kind(() =>
      response('Internal error', { status: 500, headers: { 'content-type': 'text/plain' } }),
    ),
    'server',
  );
  // The refusal is the exact body, in text/plain only (r1 I4).
  const plain500 = (body, type = 'text/plain') =>
    kind(() => response(body, { status: 500, headers: { 'content-type': type } }));
  assert.equal(await plain500('Invalid API Key\n', 'text/plain; charset=utf-8'), 'key_refused');
  assert.equal(await plain500('Invalid API Key', 'text/html'), 'server', 'text/html: no refusal');
  assert.equal(
    await plain500('{"message":"Invalid API Key"}', 'application/json'),
    'server',
    'JSON: no refusal',
  );
  assert.equal(await plain500('Invalid API Key: quota'), 'server', 'more after it: no refusal');
  assert.equal(await plain500('upstream: Invalid API Key'), 'server', 'more before it');
  assert.equal(await plain500(''), 'server', 'empty: no refusal');
  // A 200 that is not JSON, even with a JSON body (r1 m6).
  assert.equal(
    await kind(() =>
      response('{"a":1}', { status: 200, headers: { 'content-type': 'text/plain' } }),
    ),
    'format',
  );
  assert.equal(await kind(() => response('', { status: 401 })), 'http');
  assert.equal(await kind(() => response('', { status: 403 })), 'http');
  assert.equal(await kind(() => response('', { status: 404 })), 'not_found');
  assert.equal(await kind(() => response('', { status: 429 })), 'rate');
  assert.equal(
    await kind(() => response('<html>', { status: 200, headers: { 'content-type': 'text/html' } })),
    'format',
  );
  assert.equal(
    await kind(() =>
      response('{', { status: 200, headers: { 'content-type': 'application/json' } }),
    ),
    'format',
  );
  assert.equal(
    await kind(() => {
      throw new TypeError('fetch failed');
    }),
    'network',
  );
  const rate = await getJson('https://x/', {
    fetchImpl: reply(() => response('', { status: 429, headers: { 'retry-after': '120', date } })),
  });
  assert.equal(rate.retryAfter, 120_000);
  assert.equal(readRetryAfter(new Date(START + 300_000).toUTCString(), START), 300_000);
  assert.equal(readRetryAfter('999999999', START), 6 * 3600 * 1000, 'bounded to 6 h');
});

test('getJson: a body too large is cut, announced or streamed; an error body too', async () => {
  const big = 'x'.repeat(MAX_BODY_BYTES + 10);
  const announced = await getJson('https://x/', {
    fetchImpl: async () =>
      response(big, {
        status: 200,
        headers: { 'content-type': 'application/json', 'content-length': String(big.length) },
      }),
  });
  assert.equal(announced.kind, 'too_big');
  let pulled = 0;
  const stream = new ReadableStream({
    pull(controller) {
      pulled += 1;
      controller.enqueue(new Uint8Array(64 * 1024));
      if (pulled > 100) controller.close();
    },
  });
  const streamed = await getJson('https://x/', {
    fetchImpl: async () =>
      response(stream, { status: 200, headers: { 'content-type': 'application/json' } }),
  });
  assert.equal(streamed.kind, 'too_big');
  assert.ok(pulled < 25, `${pulled} chunks read`);
  const longError = await getJson('https://x/', {
    fetchImpl: async () =>
      response(`Invalid API Key${' '.repeat(2000)}`, {
        status: 500,
        headers: { 'content-type': 'text/plain' },
      }),
  });
  assert.equal(longError.kind, 'server', 'an error body past 1 KB is not read in full');
});

test('getJson: a server that never answers times out at 15 s, never throws', async () => {
  const clock = testClock({ start: START });
  const pending = getJson('https://x/', {
    timers: clock.timers,
    fetchImpl: (url, init) =>
      new Promise((_, reject) =>
        init.signal.addEventListener('abort', () => reject(new DOMException('a', 'AbortError'))),
      ),
  });
  await clock.advance(REQUEST_TIMEOUT - 10);
  let done = false;
  pending.then(() => (done = true));
  await clock.advance(5);
  assert.equal(done, false);
  await clock.advance(10);
  const result = await pending;
  assert.equal(result.kind, 'timeout');
});

test('getJson: the signal of the app cuts the request in flight at once', async () => {
  const clock = testClock({ start: START });
  const stop = new AbortController();
  let seen;
  const pending = getJson('https://x/', {
    timers: clock.timers,
    signal: stop.signal,
    fetchImpl: (url, init) =>
      new Promise((_, reject) => {
        seen = init.signal;
        init.signal.addEventListener('abort', () => reject(new DOMException('a', 'AbortError')));
      }),
  });
  await clock.advance(10);
  assert.equal(seen.aborted, false);
  stop.abort();
  const result = await pending;
  assert.equal(seen.aborted, true);
  assert.equal(result.kind, 'network', 'cut by the app: never a timeout');
  const already = await getJson('https://x/', {
    timers: clock.timers,
    signal: stop.signal,
    fetchImpl: (url, init) =>
      init.signal.aborted ? Promise.reject(new DOMException('a', 'AbortError')) : null,
  });
  assert.equal(already.kind, 'network');
});
