// -----------------------------------------------------------------------------
// The read rounds against a scripted service and a virtual clock: what is
// published, when, and what is never published (a failed, stale or
// unreadable read publishes nothing, never 0).
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeConfig } from '../src/config.js';
import { buildDevices } from '../src/devices.js';
import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import {
  D,
  F,
  HOME,
  KEY,
  MINUTE,
  NF,
  SECOND,
  SELECTOR,
  advisory,
  advisoriesDoc,
  advisoryEvents,
  createApi,
  defaultWorld,
  json,
  published,
  routeSchedule,
  scheduleDoc,
  scheduled,
  setup,
  statusEn,
} from './helpers/setup.js';

test('first round: one request per stop, then the advisories; texts and counters published', async (t) => {
  const s = await setup();
  t.after(() => s.app.stop());
  await s.begin();
  assert.deepEqual(
    s.api.calls.map((c) => [c.kind, c.stop]),
    [
      ['status', null],
      ['schedule', '10064'],
      ['schedule', '10620'],
      ['advisories', null],
    ],
  );
  for (let i = 1; i < s.api.calls.length; i += 1) {
    assert.ok(s.api.calls[i].at - s.api.calls[i - 1].at >= SECOND, 'requests 1 s apart');
  }
  assert.equal(s.api.peak, 1, 'one request at a time');
  assert.deepEqual(published(s.fake, F(1, '10064', 'next')), [
    '11 → Testwood Loop in 4 min (14:04, 2 min late)',
  ]);
  assert.deepEqual(published(s.fake, F(1, '10064', 'second')), [
    'BLUE → Downtown in 6 min (14:06)',
  ]);
  assert.deepEqual(published(s.fake, F(1, '10064', 'departures')), [3]);
  assert.deepEqual(published(s.fake, F(1, '10064', 'summary')), [
    '14:00 · 11 → Testwood Loop 4, 11 min · BLUE → Downtown 6 min',
  ]);
  assert.deepEqual(published(s.fake, NF('advisories')), [0]);
  assert.deepEqual(published(s.fake, NF('advisory_text')), ['No service advisory']);
  assert.equal(s.fake.connectionStatus.connected, true);
  assert.match(statusEn(s.fake), /next in 4 min \(11\), 3 departure\(s\) within 30 min/);
  assert.match(statusEn(s.fake), /Service advisories: 0 in effect/);
});

test('the next rounds come at the interval; the advisories every 10 minutes', async (t) => {
  const s = await setup({ config: { ...HOME, stop2_number: '' } });
  t.after(() => s.app.stop());
  await s.begin();
  assert.equal(s.api.count('schedule'), 1);
  await s.wait(60 * SECOND);
  assert.equal(s.api.count('schedule'), 2);
  assert.equal(s.api.count('advisories'), 1);
  await s.wait(9 * MINUTE);
  assert.equal(s.api.count('schedule'), 11);
  assert.equal(s.api.count('advisories'), 2);
  const gaps = s.api.calls
    .filter((c) => c.kind === 'schedule')
    .map((c, i, all) => (i ? c.at - all[i - 1].at : null))
    .slice(1);
  for (const gap of gaps) assert.ok(gap >= 60 * SECOND - 5 && gap < 61 * SECOND, `${gap}`);
});

test('two slots on the same stop share one request; each keeps its route filter', async (t) => {
  const config = {
    api_key: KEY,
    stop1_number: '10064',
    stop2_number: '10064',
    stop2_routes: 'blue',
  };
  const s = await setup({ config });
  t.after(() => s.app.stop());
  await s.begin();
  assert.equal(s.api.count('schedule'), 1);
  assert.deepEqual(published(s.fake, F(1, '10064', 'departures')), [3]);
  assert.deepEqual(published(s.fake, F(2, '10064', 'departures')), [1]);
  assert.deepEqual(published(s.fake, F(2, '10064', 'next')), ['BLUE → Downtown in 6 min (14:06)']);
});

test('a departure gone is replaced by its text, never left as a number', async (t) => {
  let empty = false;
  const api = createApi((call, a) =>
    empty && call.kind === 'schedule'
      ? scheduleDoc(a.clock.now(), call.stop, [])
      : defaultWorld(call, a),
  );
  const s = await setup({ api, config: { ...HOME, stop2_number: '' } });
  t.after(() => s.app.stop());
  await s.begin();
  empty = true;
  await s.wait(60 * SECOND);
  assert.deepEqual(
    published(s.fake, F(1, '10064', 'next')).at(-1),
    'No departure in the next 2 hours (read 14:01)',
  );
  assert.deepEqual(
    published(s.fake, F(1, '10064', 'second')).at(-1),
    'No following departure (read 14:01)',
  );
  assert.deepEqual(published(s.fake, F(1, '10064', 'departures')), [3, 0]);
  assert.match(
    published(s.fake, F(1, '10064', 'summary')).at(-1),
    /No departure in the next 2 hours/,
  );
});

test('cancelled stops, the timetable, the due bus, the 3-hour horizon', async (t) => {
  const api = createApi((call, a) => {
    const now = a.clock.now();
    if (call.kind !== 'schedule') return defaultWorld(call, a);
    return scheduleDoc(now, call.stop, [
      routeSchedule('11', [
        scheduled(now, 0.5, { cancelled: 'true' }),
        scheduled(now, 0.2),
        scheduled(now, 7, { estimated: false }),
        scheduled(now, 200),
        scheduled(now, -3),
      ]),
    ]);
  });
  const s = await setup({ api, config: { api_key: KEY, stop1_number: '10064' } });
  t.after(() => s.app.stop());
  await s.begin();
  assert.deepEqual(published(s.fake, F(1, '10064', 'next')), ['11 → Testwood Loop due (14:00)']);
  assert.deepEqual(published(s.fake, F(1, '10064', 'second')), [
    '11 → Testwood Loop in 7 min (14:07, timetable)',
  ]);
  assert.deepEqual(published(s.fake, F(1, '10064', 'departures')), [2]);
});

test('French texts in Winnipeg time', async (t) => {
  const s = await setup({ config: { ...HOME, stop2_number: '', language: 'fr' } });
  t.after(() => s.app.stop());
  await s.begin();
  assert.deepEqual(published(s.fake, F(1, '10064', 'next')), [
    '11 → Testwood Loop dans 4 min (14:04, 2 min de retard)',
  ]);
  assert.match(s.fake.connectionStatus.message.fr, /heure de Winnipeg/);
});

test('nothing is published for a device the user has not created', async (t) => {
  const s = await setup({ created: false });
  t.after(() => s.app.stop());
  await s.begin();
  assert.equal(s.fake.states.length, 0);
  assert.equal(s.api.count('schedule'), 2);
});

test('a wrong clock, an old copy, an unreadable answer, another stop: nothing published, never 0', async (t) => {
  let mode = 'clock';
  const api = createApi((call, a) => {
    const now = a.clock.now();
    if (call.kind !== 'schedule') return defaultWorld(call, a);
    const doc = defaultWorld(call, a);
    if (mode === 'clock') return json(doc, { date: now + 10 * MINUTE });
    if (mode === 'nodate') return json(doc, { date: null });
    if (mode === 'stale')
      return json(scheduleDoc(now, call.stop, [], { queryTime: '2026-07-15T13:40:00' }), {
        date: now,
      });
    if (mode === 'unreadable') {
      doc['stop-schedule']['route-schedules'][0]['scheduled-stops'][0].times.departure.estimated =
        'x';
      return doc;
    }
    if (mode === 'other') return scheduleDoc(now, '10999', []);
    return doc;
  });
  const s = await setup({ api, config: { api_key: KEY, stop1_number: '10064' } });
  t.after(() => s.app.stop());
  await s.begin();
  const expected = {
    clock: /differs from the clock of this machine.*\(\+10 min\)/,
    nodate: /no usable time/,
    stale: /far from its date/,
    unreadable: /cannot be read/,
    other: /names another stop/,
  };
  for (const [m, pattern] of Object.entries(expected)) {
    mode = m;
    if (m !== 'clock') await s.wait(60 * SECOND);
    assert.equal(
      s.fake.states.length > 0
        ? s.fake.states.filter((x) => x.device_feature_external_id.startsWith(D(1, '10064'))).length
        : 0,
      0,
      m,
    );
    assert.match(statusEn(s.fake), pattern, m);
  }
  mode = 'good';
  await s.wait(60 * SECOND);
  assert.deepEqual(published(s.fake, F(1, '10064', 'departures')), [3]);
});

test('a stop the service does not know (404): said, asked again after 30 min only; the other stop goes on', async (t) => {
  const api = createApi((call, a) =>
    call.stop === '10620'
      ? json('{}', { status: 404, date: a.clock.now() })
      : defaultWorld(call, a),
  );
  const s = await setup({ api });
  t.after(() => s.app.stop());
  await s.begin();
  assert.match(statusEn(s.fake), /does not know this stop number/);
  await s.wait(20 * MINUTE);
  assert.equal(s.api.calls.filter((c) => c.stop === '10620').length, 1);
  assert.ok(s.api.calls.filter((c) => c.stop === '10064').length >= 20);
  await s.wait(11 * MINUTE);
  assert.equal(s.api.calls.filter((c) => c.stop === '10620').length, 2);
  assert.equal(s.fake.connectionStatus.connected, true);
});

test('the advisories trigger: the first read learns, a new advisory fires once, an old one never', async (t) => {
  let advisories = [];
  const api = createApi((call, a) =>
    call.kind === 'advisories' ? advisoriesDoc(a.clock.now(), advisories) : defaultWorld(call, a),
  );
  const s = await setup({ api });
  t.after(() => s.app.stop());
  advisories = [advisory(90, s.clock.now())];
  await s.begin();
  assert.equal(advisoryEvents(s.fake).length, 0, 'the first read only learns');
  assert.deepEqual(published(s.fake, NF('advisory_text')), ['Synthetic advisory 90']);
  const now = s.clock.now();
  advisories = [
    advisory(90, now),
    advisory(91, now, { priority: 1, title: 'Snow route plan in effect' }),
    advisory(92, now, { 'updated-at': '2026-07-01T10:00:00' }),
    advisory(93, now, { 'updated-at': null }),
  ];
  await s.wait(10 * MINUTE);
  const events = advisoryEvents(s.fake);
  assert.equal(events.length, 1);
  assert.deepEqual(events[0].data, {
    advisory_id: '91',
    priority: 1,
    title: 'Snow route plan in effect',
    body: 'Route 11 is on a detour & delayed.',
  });
  assert.deepEqual(published(s.fake, NF('advisories')), [1, 4]);
  assert.equal(
    published(s.fake, NF('advisory_text')).at(-1),
    'Snow route plan in effect (3 more advisories)',
  );
  await s.wait(10 * MINUTE);
  assert.equal(advisoryEvents(s.fake).length, 1, 'never twice');
  assert.ok(s.store.data.advisories.seen['91']);
});

test('an advisories failure is spaced out and never holds the departures', async (t) => {
  const api = createApi((call, a) =>
    call.kind === 'advisories' ? 'network' : defaultWorld(call, a),
  );
  const s = await setup({ api, config: { api_key: KEY, stop1_number: '10064' } });
  t.after(() => s.app.stop());
  await s.begin();
  await s.wait(35 * MINUTE);
  // At 0, 10, then 20 min later (30): spaced out, doubled.
  assert.equal(s.api.count('advisories'), 3);
  assert.ok(s.api.count('schedule') >= 35);
  assert.equal(s.fake.connectionStatus.connected, true);
  assert.match(
    statusEn(s.fake),
    /Service advisories: The service could not be reached; no data yet/,
  );
});

test('advisories off: no request, no device; no stop and no advisories: no read at all', async (t) => {
  const s = await setup({ config: { ...HOME, advisories: false } });
  t.after(() => s.app.stop());
  await s.begin();
  await s.wait(30 * MINUTE);
  assert.equal(s.api.count('advisories'), 0);
  const devices = buildDevices(
    createFakeGladys({ selector: SELECTOR }),
    normalizeConfig({ ...HOME, advisories: false }),
  );
  assert.equal(devices.length, 2);
  const none = await setup({ config: { api_key: KEY, advisories: false } });
  t.after(() => none.app.stop());
  await none.begin();
  await none.wait(10 * MINUTE);
  assert.equal(none.api.calls.length, 0);
  assert.match(statusEn(none.fake), /No valid stop and no advisories/);
});

test('the device name: the name typed, else the stop and its name from the service, 30 characters at most', async (t) => {
  const config = { api_key: KEY, stop1_number: '10064', stop2_number: '10620', stop2_name: 'Work' };
  const s = await setup({ config });
  t.after(() => s.app.stop());
  const names = () => s.fake.discoveredDevices.map((d) => d.name);
  await s.app.start(config);
  assert.deepEqual(names().slice(0, 2), ['Winnipeg stop 10064', 'Work']);
  await s.wait(20 * SECOND);
  assert.deepEqual(names().slice(0, 2), ['10064 Test Av@Sample 10064', 'Work']);
  for (const name of names()) assert.ok([...name].length <= 30, name);
});
