// -----------------------------------------------------------------------------
// The guards toward the service: the refused key (never sent again on its
// own, a new key always tried), the pauses (429 on both services, 5xx on
// one, Retry-After kept, 6 h at most, kept in /data), the minute cap, the
// interval across restarts, /data unreadable, and the key never leaking.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createMemoryStore } from '../src/store.js';
import { MINUTE_CAP, PUBLISHED_PER_MINUTE } from '../src/constants.js';
import {
  F,
  HOUR,
  KEY,
  MINUTE,
  OTHER_KEY,
  SECOND,
  START,
  createApi,
  defaultWorld,
  invalidKey,
  json,
  published,
  setup,
  statusEn,
} from './helpers/setup.js';

const ONE = { api_key: KEY, stop1_number: '10064' };

/** The service refuses `refused` keys (a Set), answers the others. */
const keyWorld = (refused) =>
  createApi((call, a) =>
    refused.has(call.params.get('api-key')) ? invalidKey(a.clock.now()) : defaultWorld(call, a),
  );

test('a refused key: never sent again on its own; the advisories are not read with it either', async (t) => {
  const s = await setup({ api: keyWorld(new Set([KEY])) });
  t.after(() => s.app.stop());
  await s.begin();
  assert.deepEqual(
    s.api.calls.map((c) => c.kind),
    ['status', 'schedule'],
    'the second stop and the advisories wait; the status is never a refusal',
  );
  await s.wait(3 * HOUR);
  assert.equal(s.api.calls.length, 2);
  assert.match(statusEn(s.fake), /refused the API key/);
  assert.equal(s.fake.connectionStatus.connected, false);
  assert.deepEqual(Object.keys(s.store.data.refused).sort(), ['a', 'b']);
  assert.ok(!JSON.stringify(s.store.data).includes(KEY));
});

test('the button retries a refused key once, a minute apart; a success lifts the refusal', async (t) => {
  const refused = new Set([KEY]);
  const s = await setup({ api: keyWorld(refused), config: ONE });
  t.after(() => s.app.stop());
  await s.begin();
  assert.equal(s.api.count('schedule'), 1);
  await s.app.testConnection();
  assert.equal(s.api.count('schedule'), 1, 'less than a minute after the refusal');
  await s.wait(60 * SECOND);
  const retried = s.app.testConnection();
  await s.wait(2 * SECOND);
  await retried;
  assert.equal(s.api.calls.length, 3, 'one retry (the status went once, before the refusal)');
  await s.wait(10 * MINUTE);
  assert.equal(s.api.calls.length, 3, 'still refused: nothing on its own');
  refused.clear();
  await s.wait(60 * SECOND);
  const lifted = s.app.testConnection();
  await s.wait(2 * SECOND);
  await lifted;
  assert.equal(s.store.data.refused, null);
  await s.wait(2 * MINUTE);
  assert.ok(s.api.count('schedule') >= 4, 'the rounds read again');
  assert.deepEqual(published(s.fake, F(1, '10064', 'departures')).slice(0, 1), [3]);
});

test('in the process, another key is always tried, even when both its prints coincide', async (t) => {
  const s = await setup({ api: keyWorld(new Set([KEY])), config: ONE });
  t.after(() => s.app.stop());
  await s.begin();
  const prints = s.app.keyPrints(KEY);
  // A key sharing both 8-bit prints: 1 in 65,536, found in a bounded search.
  let twin = null;
  for (let i = 0; i < 2_000_000 && !twin; i += 1) {
    const candidate = `twin-key-${i}`;
    const p = s.app.keyPrints(candidate);
    if (p.a === prints.a && p.b === prints.b) twin = candidate;
  }
  assert.ok(twin, 'a twin key exists within the bound');
  await s.app.start({ ...ONE, api_key: twin });
  await s.wait(70 * SECOND);
  assert.equal(s.api.calls.at(-1).params.get('api-key'), twin, 'the new key was sent');
  assert.equal(s.store.data.refused, null);
});

test('after a restart, two prints decide: a key sharing one of them only is tried (fixed salt)', async (t) => {
  const salt = '0123456789abcdef0123456789abcdef';
  const print = (label, key) =>
    createHash('sha256').update(`${salt}\u0000${label}\u0000${key}`).digest('hex').slice(0, 2);
  let half = null;
  for (let i = 0; i < 100_000 && !half; i += 1) {
    const candidate = `half-key-${i}`;
    if (print('a', candidate) === print('a', KEY) && print('b', candidate) !== print('b', KEY)) {
      half = candidate;
    }
  }
  assert.ok(half, 'a key sharing print a exists within the bound');
  const data = {
    salt,
    lastAttemptAt: START - HOUR,
    refused: { a: print('a', KEY), b: print('b', KEY) },
  };
  // The same key after a restart: still refused, nothing sent.
  const same = await setup({ config: ONE, store: createMemoryStore(data) });
  t.after(() => same.app.stop());
  await same.begin();
  await same.wait(5 * MINUTE);
  assert.equal(same.api.calls.length, 0);
  assert.match(statusEn(same.fake), /refused the API key/);
  // Another key whose print a coincides: tried.
  const other = await setup({ config: { ...ONE, api_key: half }, store: createMemoryStore(data) });
  t.after(() => other.app.stop());
  await other.begin();
  assert.equal(other.api.count('schedule'), 1);
  assert.equal(other.api.count('status'), 1);
  assert.equal(other.store.data.refused, null, 'accepted: the refusal is lifted');
});

test('a 401, a 403, a 500 "Invalid API Key" on the advisories: never a refused key', async (t) => {
  let status = 401;
  const api = createApi((call, a) => {
    if (call.kind === 'advisories') {
      return status === 500
        ? invalidKey(a.clock.now())
        : json('{}', { status, date: a.clock.now() });
    }
    return status === 403
      ? json('<html>', { status: 403, date: a.clock.now() })
      : defaultWorld(call, a);
  });
  const s = await setup({ api, config: ONE });
  t.after(() => s.app.stop());
  await s.begin();
  assert.equal(s.store.data.refused, null);
  assert.match(
    statusEn(s.fake),
    /Service advisories: Unexpected answer from the service \(HTTP 401\)/,
  );
  status = 500;
  await s.wait(HOUR);
  assert.equal(s.store.data.refused, null);
  status = 403;
  await s.wait(HOUR);
  assert.equal(s.store.data.refused, null);
  assert.match(
    statusEn(s.fake),
    /Stop schedules: Unexpected answer from the service \(HTTP 403\); paused until/,
  );
  assert.doesNotMatch(statusEn(s.fake), /refused the API key/);
});

test('a 429 pauses both services, doubled, Retry-After kept when longer; kept in /data', async (t) => {
  let limited = true;
  let retryAfter = null;
  const api = createApi((call, a) =>
    limited && call.kind === 'schedule'
      ? json('{}', {
          status: 429,
          date: a.clock.now(),
          headers: retryAfter ? { 'retry-after': String(retryAfter) } : {},
        })
      : defaultWorld(call, a),
  );
  const s = await setup({ api, config: ONE });
  t.after(() => s.app.stop());
  await s.begin();
  assert.equal(s.api.count('advisories'), 0, 'the advisories wait too');
  assert.ok(s.store.data.pause.status.until > START, 'and the status');
  assert.equal(s.store.data.pause.schedule.kind, 'rate');
  assert.ok(s.store.data.pause.advisories.until > START);
  // Paused 2 min from the first request: the rounds at 60 s and 120 s send nothing.
  await s.wait(150 * SECOND);
  assert.equal(s.api.count('schedule'), 1, 'paused 2 min');
  await s.wait(20 * SECOND);
  assert.equal(s.api.count('schedule'), 2, 'then read again');
  // That read was a 429 again: 4 min (doubled), until 420 s.
  retryAfter = 1800;
  await s.wait(200 * SECOND);
  assert.equal(s.api.count('schedule'), 2, 'doubled pause');
  await s.wait(100 * SECOND);
  const before = s.api.count('schedule');
  assert.equal(before, 3);
  await s.wait(29 * MINUTE);
  assert.equal(s.api.count('schedule'), before, 'Retry-After longer than the doubled pause kept');
  limited = false;
  await s.wait(3 * MINUTE);
  assert.ok(s.api.count('schedule') > before);
  assert.equal(s.store.data.pause.schedule, undefined, 'a success ends the pause');
});

test('a 5xx of the only stop pauses that stop only; the advisories go on', async (t) => {
  const api = createApi((call, a) =>
    call.kind === 'schedule'
      ? json('oops', { status: 502, date: a.clock.now() })
      : defaultWorld(call, a),
  );
  const s = await setup({ api, config: ONE });
  t.after(() => s.app.stop());
  await s.begin();
  assert.equal(s.api.count('advisories'), 1);
  await s.wait(50 * SECOND);
  assert.equal(s.api.count('schedule'), 1);
  assert.match(
    statusEn(s.fake),
    /Winnipeg stop 10064: Server error of the service \(HTTP 502\); this stop only, retried after/,
  );
  assert.equal(s.store.data.pause.schedule, undefined, 'one stop is no general failure');
});

test('a pause is never longer than 6 h, whatever the level kept in /data; one too long is not believed', async (t) => {
  const data = {
    salt: '0123456789abcdef0123456789abcdef',
    lastAttemptAt: START - HOUR,
    pause: { schedule: { until: START + 30 * HOUR, kind: 'server', level5xx: 30 } },
  };
  const s = await setup({ config: ONE, store: createMemoryStore(data) });
  t.after(() => s.app.stop());
  await s.begin();
  assert.equal(s.api.count('schedule'), 1, 'a pause of 30 h is not believed');
  const kept = await setup({
    config: ONE,
    store: createMemoryStore({
      ...data,
      pause: { schedule: { until: START + HOUR, kind: 'server' } },
    }),
  });
  t.after(() => kept.app.stop());
  await kept.begin();
  assert.equal(kept.api.count('schedule'), 0, 'a pause of 1 h in /data holds after a restart');
  assert.equal(kept.api.count('advisories'), 1);
  // The level 30 doubled: bounded to 6 h.
  const s2 = await setup({
    api: createApi((call, a) => json('x', { status: 503, date: a.clock.now() })),
    // Two stops in 5xx: a general failure, the pause of the stop schedules.
    config: { ...ONE, stop2_number: '10620' },
    store: createMemoryStore({
      ...data,
      pause: { schedule: { until: null, kind: 'server', level5xx: 29 } },
    }),
  });
  t.after(() => s2.app.stop());
  await s2.begin();
  assert.equal(s2.store.data.pause.schedule.level5xx, 30);
  assert.ok(s2.store.data.pause.schedule.until - START <= 6 * HOUR + MINUTE);
  assert.ok(s2.store.data.pause.schedule.until - START >= 6 * HOUR - MINUTE);
});

test('never more than 50 requests in a sliding minute, half the published 100', async (t) => {
  assert.ok(MINUTE_CAP * 2 <= PUBLISHED_PER_MINUTE);
  const s = await setup({ config: ONE });
  t.after(() => s.app.stop());
  await s.begin();
  const before = s.api.calls.length;
  const gen = s.app.gen;
  const url = 'https://api.winnipegtransit.com/v4/stops/10064/schedule.json?api-key=x';
  const burst = (async () => {
    for (let i = 0; i < 60; i += 1) await s.app.call(url, gen, 'schedule');
  })();
  await s.wait(3 * MINUTE);
  await burst;
  const times = s.api.calls
    .slice(before)
    .filter((c) => c.params.get('api-key') === 'x')
    .map((c) => c.at);
  assert.equal(times.length, 60);
  for (let i = 0; i < times.length; i += 1) {
    const inMinute = times.filter((x) => x <= times[i] && x > times[i] - MINUTE).length;
    assert.ok(inMinute <= MINUTE_CAP, `${inMinute} in a minute`);
  }
});

test('a restart never reads sooner than the interval; /data in the future or unreadable waits a minute', async (t) => {
  const salt = '0123456789abcdef0123456789abcdef';
  const recent = await setup({
    config: ONE,
    store: createMemoryStore({ salt, lastAttemptAt: START - 20 * SECOND }),
  });
  t.after(() => recent.app.stop());
  await recent.app.start(ONE);
  await recent.wait(39 * SECOND);
  assert.equal(recent.api.calls.length, 0);
  await recent.wait(3 * SECOND);
  assert.equal(recent.api.count('schedule'), 1);
  for (const store of [
    createMemoryStore({ salt, lastAttemptAt: START + HOUR }),
    createMemoryStore(undefined, { status: 'unreadable' }),
  ]) {
    const s = await setup({ config: ONE, store });
    t.after(() => s.app.stop());
    await s.app.start(ONE);
    await s.wait(59 * SECOND);
    assert.equal(s.api.calls.length, 0);
    await s.wait(3 * SECOND);
    assert.equal(s.api.count('schedule'), 1);
  }
});

test('an unreadable /data is never overwritten; read again every 10 s, then merged', async (t) => {
  const store = createMemoryStore({
    salt: '0123456789abcdef0123456789abcdef',
    advisories: { seen: { 5: START } },
  });
  let unreadable = true;
  const load = store.load.bind(store);
  store.load = () => (unreadable ? { status: 'unreadable', data: {} } : load());
  const s = await setup({ config: ONE, store });
  t.after(() => s.app.stop());
  await s.app.start(ONE);
  await s.wait(2 * MINUTE);
  assert.equal(store.saves, 0, 'never written while unreadable');
  assert.match(statusEn(s.fake), /unreadable: left untouched/);
  unreadable = false;
  await s.wait(11 * SECOND);
  assert.ok(store.saves > 0);
  assert.equal(store.data.salt, '0123456789abcdef0123456789abcdef', 'the salt of the file kept');
  assert.ok(store.data.advisories.seen['5'], 'what the file knew kept');
  assert.ok(store.data.lastAttemptAt > START, 'what memory learnt kept');
});

test('the key never reaches the logs, /data, the status nor Gladys', async (t) => {
  const api = createApi((call, a) => {
    if (call.kind === 'advisories') return 'network';
    return a.calls.length > 1 ? invalidKey(a.clock.now()) : defaultWorld(call, a);
  });
  const s = await setup({ api, config: { ...ONE, stop2_number: '10620' } });
  t.after(() => s.app.stop());
  await s.begin();
  await s.wait(5 * MINUTE);
  await s.app.testConnection();
  const everything = JSON.stringify([
    s.lines,
    s.store.data,
    s.fake.connectionStatuses,
    s.fake.discoveredDevices,
    s.fake.states,
  ]);
  assert.ok(!everything.includes(KEY));
  assert.ok(
    s.api.calls.every((c) => c.params.get('api-key') === KEY),
    'the key is sent',
  );
});

test('a key change lifts a refusal and its pauses; no key: nothing sent, said', async (t) => {
  const s = await setup({ api: keyWorld(new Set([KEY])), config: ONE });
  t.after(() => s.app.stop());
  await s.begin();
  await s.app.start({ ...ONE, api_key: OTHER_KEY });
  await s.wait(70 * SECOND);
  assert.equal(s.api.calls.at(-1).params.get('api-key'), OTHER_KEY);
  // A pause of the old key does not hold the new one.
  s.app.startPause('schedule', { kind: 'rate' });
  await s.app.start({ ...ONE, api_key: KEY });
  await s.wait(70 * SECOND);
  assert.equal(s.api.calls.at(-1).params.get('api-key'), KEY);
  const none = await setup({ config: { stop1_number: '10064' } });
  t.after(() => none.app.stop());
  await none.begin();
  await none.wait(5 * MINUTE);
  assert.equal(none.api.calls.length, 0);
  assert.match(statusEn(none.fake), /No API key in the configuration/);
});

test('a round that fails still arms the next one', async (t) => {
  const s = await setup({ config: ONE });
  t.after(() => s.app.stop());
  const original = s.app.readStops.bind(s.app);
  let fail = true;
  s.app.readStops = async (...args) => {
    if (fail) {
      fail = false;
      throw new Error('boom');
    }
    return original(...args);
  };
  await s.begin();
  assert.equal(s.api.count('schedule'), 0);
  await s.wait(61 * SECOND);
  assert.equal(s.api.count('schedule'), 1);
});

test('a key typed in the process is tried even when /data, read back later, holds a twin refusal', async (t) => {
  const salt = '0123456789abcdef0123456789abcdef';
  const print = (label, key) =>
    createHash('sha256').update(`${salt}\u0000${label}\u0000${key}`).digest('hex').slice(0, 2);
  let twin = null;
  for (let i = 0; i < 2_000_000 && !twin; i += 1) {
    const candidate = `twin-key-${i}`;
    if (print('a', candidate) === print('a', KEY) && print('b', candidate) === print('b', KEY)) {
      twin = candidate;
    }
  }
  assert.ok(twin, 'a twin key exists within the bound');
  const store = createMemoryStore({
    salt,
    lastAttemptAt: START - HOUR,
    refused: { a: print('a', KEY), b: print('b', KEY) },
    pause: { schedule: { until: START + HOUR, kind: 'rate', level429: 1 } },
  });
  let unreadable = true;
  const load = store.load.bind(store);
  store.load = () => (unreadable ? { status: 'unreadable', data: {} } : load());
  const s = await setup({ config: ONE, store });
  t.after(() => s.app.stop());
  await s.app.start(ONE);
  await s.wait(5 * SECOND);
  await s.app.start({ ...ONE, api_key: twin });
  await s.wait(20 * SECOND);
  unreadable = false;
  await s.wait(15 * SECOND);
  assert.equal(s.api.calls.length, 0, 'the first read waits a minute');
  await s.wait(30 * SECOND);
  assert.equal(s.api.count('schedule'), 1, 'the twin key typed here is tried');
  assert.equal(s.api.calls[0].params.get('api-key'), twin);
});

test('a refusal seen in memory holds when an unreadable /data comes back without one', async (t) => {
  const store = createMemoryStore({ salt: '0123456789abcdef0123456789abcdef' });
  let unreadable = true;
  const load = store.load.bind(store);
  store.load = () => (unreadable ? { status: 'unreadable', data: {} } : load());
  const s = await setup({ api: keyWorld(new Set([KEY])), config: ONE, store });
  t.after(() => s.app.stop());
  await s.app.start(ONE);
  await s.wait(65 * SECOND);
  assert.equal(s.api.count('schedule'), 1, 'refused');
  unreadable = false;
  await s.wait(15 * SECOND);
  assert.ok(store.data.refused, 'the refusal reaches /data');
  await s.wait(10 * MINUTE);
  assert.equal(s.api.calls.length, 2, 'never sent again on its own');
});

test('a pause started by the request in flight holds the request waiting behind it', async (t) => {
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  const api = createApi(async (call, a) => {
    if (call.params.get('api-key') === 'slow') {
      await gate;
      return json('{}', { status: 429, date: a.clock.now() });
    }
    return defaultWorld(call, a);
  });
  const s = await setup({ api, config: ONE });
  t.after(() => s.app.stop());
  await s.begin();
  const before = s.api.calls.length;
  const gen = s.app.gen;
  const url = (key) =>
    `https://api.winnipegtransit.com/v4/stops/10064/schedule.json?api-key=${key}`;
  const first = s.app.call(url('slow'), gen, 'schedule');
  await s.wait(0);
  const second = s.app.call(url('next'), gen, 'schedule');
  await s.wait(2 * SECOND);
  release();
  await s.wait(2 * SECOND);
  assert.equal((await first).kind, 'rate');
  assert.equal((await second).kind, 'paused');
  assert.equal(s.api.calls.length, before + 1, 'the second never left');
});
