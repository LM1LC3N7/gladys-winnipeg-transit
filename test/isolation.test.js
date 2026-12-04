// -----------------------------------------------------------------------------
// A stop in error pauses itself only (the others are read at each round),
// every stop in 5xx pauses the stop schedules; the status of the service
// (Emergency Service Plan) read first and never blocking when it fails; the
// advisories of another category said, never hidden; the 500 that is not
// exactly "Invalid API Key"; pauses and advisories across a key change and a
// restart; a stop that cuts the request in flight.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryStore } from '../src/store.js';
import {
  F,
  HOUR,
  KEY,
  MINUTE,
  NF,
  OTHER_KEY,
  SECOND,
  START,
  advisoriesDoc,
  advisory,
  createApi,
  defaultWorld,
  json,
  local,
  published,
  setup,
  statusDoc,
  statusEn,
} from './helpers/setup.js';

const TWO = { api_key: KEY, stop1_number: '10064', stop2_number: '10620' };
const SALT = '0123456789abcdef0123456789abcdef';

const textError = (body, status, now, type = 'text/plain') =>
  new Response(body, {
    status,
    headers: { 'content-type': type, date: new Date(now).toUTCString() },
  });

const stopCalls = (api, stop) => api.calls.filter((c) => c.kind === 'schedule' && c.stop === stop);

for (const [label, failing] of [
  ['a 500 "Internal Server Error"', (now) => textError('Internal Server Error', 500, now)],
  ['a 400', (now) => json('{}', { status: 400, date: now })],
]) {
  for (const order of ['first', 'second']) {
    test(`${label} of the ${order} stop pauses it only: the healthy stop is read at each round for 13 min`, async (t) => {
      const bad = order === 'first' ? '10064' : '10620';
      const good = order === 'first' ? '10620' : '10064';
      const api = createApi((call, a) =>
        call.kind === 'schedule' && call.stop === bad
          ? failing(a.clock.now())
          : defaultWorld(call, a),
      );
      const s = await setup({ api, config: TWO });
      t.after(() => s.app.stop());
      await s.begin();
      await s.wait(13 * MINUTE);
      // 14 rounds (0 to 13 min): the healthy stop at every one.
      assert.equal(stopCalls(s.api, good).length, 14, 'the healthy stop is read at each round');
      const badCalls = stopCalls(s.api, bad).length;
      assert.ok(badCalls >= 4 && badCalls <= 5, `${badCalls} requests: paused 1, 2, 4, 8 min`);
      const slot = order === 'first' ? 2 : 1;
      assert.equal(published(s.fake, F(slot, good, 'departures')).length, 14);
      assert.equal(s.store.data.pause.schedule, undefined, 'the service is not paused');
      assert.match(statusEn(s.fake), /this stop only, retried after/);
      assert.ok(!JSON.stringify(s.store.data).includes(bad), 'the stop never in clear in /data');
    });
  }
}

test('every stop in 5xx pauses the stop schedules; a stop that answers again lifts its pause', async (t) => {
  let down = true;
  const api = createApi((call, a) =>
    down && call.kind === 'schedule'
      ? textError('Service Unavailable', 503, a.clock.now())
      : defaultWorld(call, a),
  );
  const s = await setup({ api, config: TWO });
  t.after(() => s.app.stop());
  await s.begin();
  assert.equal(s.store.data.pause.schedule.kind, 'server');
  assert.equal(s.store.data.pause.schedule.status, 503);
  assert.match(
    statusEn(s.fake),
    /Stop schedules: Server error of the service \(HTTP 503\); paused until/,
  );
  assert.equal(Object.keys(s.store.data.stopPause).length, 2);
  down = false;
  await s.wait(5 * MINUTE);
  assert.deepEqual(s.store.data.stopPause, {}, 'answered: the stop pauses end');
  assert.ok(published(s.fake, F(1, '10064', 'departures')).length > 0);
});

test('a stop pause is kept in /data and holds after a restart', async (t) => {
  const store = createMemoryStore({ salt: SALT, lastAttemptAt: START - HOUR });
  const api = createApi((call, a) =>
    call.kind === 'schedule' && call.stop === '10064'
      ? textError('Internal Server Error', 500, a.clock.now())
      : defaultWorld(call, a),
  );
  const first = await setup({ api, config: TWO, store });
  await first.begin();
  await first.app.stop();
  const saved = first.store.data.stopPause;
  assert.equal(Object.keys(saved).length, 1);
  // Pushed to 30 min ahead, as if the level had grown.
  const [print] = Object.keys(saved);
  saved[print].until = START + 30 * MINUTE;
  const again = await setup({ config: TWO, store: createMemoryStore(first.store.data) });
  t.after(() => again.app.stop());
  await again.app.start(TWO);
  await again.wait(HOUR / 4);
  assert.equal(stopCalls(again.api, '10064').length, 0, 'paused after the restart');
  assert.ok(stopCalls(again.api, '10620').length >= 1);
});

test('a 500 that is not exactly "Invalid API Key" in text/plain is a server error, never a refusal', async (t) => {
  for (const [body, type] of [
    ['Invalid API Key', 'text/html'],
    ['{"message":"Invalid API Key"}', 'application/json'],
    ['Invalid API Key: quota', 'text/plain'],
    ['upstream: Invalid API Key', 'text/plain'],
    ['', 'text/plain'],
  ]) {
    const api = createApi((call, a) =>
      call.kind === 'schedule' ? textError(body, 500, a.clock.now(), type) : defaultWorld(call, a),
    );
    const s = await setup({ api, config: { api_key: KEY, stop1_number: '10064' } });
    t.after(() => s.app.stop());
    await s.begin();
    assert.equal(s.store.data.refused, null, `${type} ${body}`);
    assert.doesNotMatch(statusEn(s.fake), /refused the API key/);
    assert.match(statusEn(s.fake), /Server error of the service \(HTTP 500\); this stop only/);
    await s.wait(2 * MINUTE);
    assert.ok(stopCalls(s.api, '10064').length >= 2, 'asked again after the pause');
  }
});

test('an Emergency Service Plan: no stop read, the texts and the status say it; regular again: read', async (t) => {
  let value = 'esp-2';
  const api = createApi((call, a) =>
    call.kind === 'status'
      ? statusDoc(a.clock.now(), value, { message: 'Extreme weather' })
      : defaultWorld(call, a),
  );
  const s = await setup({ api, config: { ...TWO, advisories: true } });
  t.after(() => s.app.stop());
  await s.begin();
  assert.equal(s.api.count('schedule'), 0, 'the documentation: stop there');
  assert.equal(s.api.count('advisories'), 1, 'the advisories are still read');
  const plan =
    'Emergency Service Plan (esp-2): the service says its times may not be reliable, see winnipegtransit.com';
  assert.deepEqual(published(s.fake, F(1, '10064', 'next')), [plan]);
  assert.deepEqual(published(s.fake, F(1, '10064', 'summary')), [plan]);
  assert.deepEqual(published(s.fake, F(1, '10064', 'departures')), [], 'never 0');
  assert.deepEqual(published(s.fake, NF('service_status')), [plan]);
  assert.match(
    statusEn(s.fake),
    /Service status: esp-2, .*"Extreme weather".*the stops are not read/,
  );
  assert.match(statusEn(s.fake), /Emergency Service Plan in effect/);
  value = 'regular';
  await s.wait(60 * SECOND);
  assert.equal(s.api.count('schedule'), 2);
  assert.deepEqual(published(s.fake, F(1, '10064', 'departures')), [3]);
  assert.equal(published(s.fake, NF('service_status')).at(-1), 'Regular service');
  assert.doesNotMatch(statusEn(s.fake), /Service status/);
});

test('a status that cannot be read never holds the departures, and is said', async (t) => {
  const api = createApi((call, a) =>
    call.kind === 'status' ? textError('Bad Gateway', 502, a.clock.now()) : defaultWorld(call, a),
  );
  const s = await setup({ api, config: TWO });
  t.after(() => s.app.stop());
  await s.begin();
  assert.equal(s.api.count('schedule'), 2);
  assert.deepEqual(published(s.fake, F(1, '10064', 'departures')), [3]);
  assert.match(
    statusEn(s.fake),
    /Service status: Server error of the service \(HTTP 502\); paused until/,
  );
  assert.equal(s.store.data.pause.schedule, undefined);
  await s.wait(30 * SECOND);
  await s.wait(30 * SECOND);
  assert.equal(s.api.count('schedule'), 4, 'read at each round');
});

test('a plan seen once is believed 15 min at most without a new status read', async (t) => {
  let status = 'plan';
  const api = createApi((call, a) => {
    if (call.kind !== 'status') return defaultWorld(call, a);
    return status === 'plan' ? statusDoc(a.clock.now(), 'esp-1') : 'network';
  });
  const s = await setup({ api, config: TWO });
  t.after(() => s.app.stop());
  await s.begin();
  status = 'down';
  await s.wait(10 * MINUTE);
  assert.equal(s.api.count('schedule'), 0, 'the plan holds 15 min');
  await s.wait(7 * MINUTE);
  assert.ok(s.api.count('schedule') >= 2, 'then the stops are read again');
});

test('advisories of another category only: never "No service advisory", the text says they were left out', async (t) => {
  let list = (now) => [advisory(7, now, { category: 'Transit Plus' })];
  const api = createApi((call, a) =>
    call.kind === 'advisories'
      ? advisoriesDoc(a.clock.now(), list(a.clock.now()))
      : defaultWorld(call, a),
  );
  const s = await setup({ api, config: { ...TWO, advisories: true } });
  t.after(() => s.app.stop());
  await s.begin();
  assert.deepEqual(published(s.fake, NF('advisory_text')), [
    'No bus advisory; 1 advisory of another category left out',
  ]);
  assert.match(
    statusEn(s.fake),
    /Service advisories: 0 in effect \(1 of another category left out\)/,
  );
  list = (now) => [advisory('G-1', now, { category: 'Global', title: 'Snow' })];
  await s.wait(10 * MINUTE);
  assert.equal(published(s.fake, NF('advisory_text')).at(-1), 'Snow');
  assert.equal(published(s.fake, NF('advisories')).at(-1), 1, 'a global advisory is kept');
});

test('the advisories: a query-time far from the Date of the answer publishes nothing', async (t) => {
  const api = createApi((call, a) => {
    if (call.kind !== 'advisories') return defaultWorld(call, a);
    const doc = advisoriesDoc(a.clock.now(), [advisory(3, a.clock.now())]);
    doc['query-time'] = local(a.clock.now() - 10 * MINUTE);
    return doc;
  });
  const s = await setup({ api, config: { ...TWO, advisories: true } });
  t.after(() => s.app.stop());
  await s.begin();
  assert.deepEqual(published(s.fake, NF('advisories')), []);
  assert.match(
    statusEn(s.fake),
    /Service advisories: The time inside the answer is far from its date/,
  );
});

test('a key change lifts a 429 pause but keeps a server pause of the service', async (t) => {
  const s = await setup({ config: TWO });
  t.after(() => s.app.stop());
  await s.begin();
  s.app.startPause('advisories', { kind: 'server', status: 502 });
  s.app.startPause('status', { kind: 'rate', status: 429 });
  await s.app.start({ ...TWO, api_key: OTHER_KEY });
  assert.ok(s.app.pausedFor('advisories') > 0, 'a server error is not the key');
  assert.equal(s.app.pausedFor('status'), 0, 'a 429 is the key');
});

test('after a restart, a 429 pause of another key does not hold; of the same key it does', async (t) => {
  const first = await setup({ config: TWO, store: createMemoryStore({ salt: SALT }) });
  await first.begin();
  for (const service of ['schedule', 'advisories', 'status']) {
    first.app.startPause(service, { kind: 'rate', status: 429, retryAfter: HOUR });
  }
  await first.app.stop();
  const data = first.store.data;
  assert.ok(data.pause.schedule.print, 'the 8-bit print of the key is kept with the pause');
  const same = await setup({ config: TWO, store: createMemoryStore(structuredClone(data)) });
  t.after(() => same.app.stop());
  await same.app.start(TWO);
  await same.wait(10 * MINUTE);
  assert.equal(same.api.calls.length, 0, 'the same key: paused');
  // Another key whose print a differs (found in a bounded search).
  let other = null;
  for (let i = 0; i < 1000 && !other; i += 1) {
    const candidate = `other-key-${i}`;
    if (first.app.keyPrints(candidate).a !== data.pause.schedule.print) other = candidate;
  }
  const config = { ...TWO, api_key: other };
  const next = await setup({ config, store: createMemoryStore(structuredClone(data)) });
  t.after(() => next.app.stop());
  await next.app.start(config);
  await next.wait(2 * MINUTE);
  assert.ok(next.api.count('schedule') >= 2, 'another key: read');
});

test('the advisories keep their 10 min pace across a restart', async (t) => {
  const store = createMemoryStore({
    salt: SALT,
    lastAttemptAt: START - 2 * MINUTE,
    advisoriesAt: { at: START - 3 * MINUTE, level: 0 },
  });
  const s = await setup({ config: { ...TWO, advisories: true }, store });
  t.after(() => s.app.stop());
  await s.app.start({ ...TWO, advisories: true });
  await s.wait(5 * MINUTE);
  assert.ok(s.api.count('schedule') >= 2);
  assert.equal(s.api.count('advisories'), 0, 'read 3 min before the restart');
  await s.wait(3 * MINUTE);
  assert.equal(s.api.count('advisories'), 1, '10 min after the last one');
  assert.ok(s.store.data.advisoriesAt.at > START);
});

test('stop() cuts the request in flight', async (t) => {
  let signal;
  const api = createApi((call, a) => {
    if (call.kind === 'status') {
      signal = call.init.signal;
      return 'timeout';
    }
    return defaultWorld(call, a);
  });
  const s = await setup({ api, config: TWO });
  t.after(() => s.app.stop());
  await s.app.start(TWO);
  await s.wait(0);
  await s.wait(2 * SECOND);
  assert.equal(signal.aborted, false);
  await s.app.stop();
  assert.equal(signal.aborted, true, 'never left to its 15 s');
});
