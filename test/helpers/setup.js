// -----------------------------------------------------------------------------
// The app against the SDK's fake Gladys, a scripted service and a virtual
// clock (gladys-testkit `testClock`: each clock read moves 1 µs, timers fire
// only through `advance`). The service answers through a `world(call, api)`
// function: a JSON body (200, dated by the virtual clock), a Response,
// 'timeout' (never answers), 'network' (refused), or a promise of one of them.
//
// The answers are simulated: their shape is written from the official API v4
// documentation only (the field names of the Stop Schedules, Stops, Routes,
// Service Advisories and Statuses pages; the sample results need a login and
// were never seen), every value is invented. The object that wraps a status
// and the fields of an advisory beyond those documented are assumed. No real
// key is used in this project.
// -----------------------------------------------------------------------------

import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import { WinnipegApp } from '../../src/app.js';
import { normalizeConfig } from '../../src/config.js';
import { buildDevices } from '../../src/devices.js';
import { createMemoryStore } from '../../src/store.js';
import { winnipegParts } from '../../src/time.js';
import { settle, testClock } from '../kit/clock.mjs';

export const SELECTOR = 'wpgt';
export const SECOND = 1000;
export const MINUTE = 60 * SECOND;
export const HOUR = 60 * MINUTE;

/** A test key, built at run time (never a real one, never the shape of one in the source). */
export const KEY = ['test', 'key', 'wpg', 'a1b2c3'].join('-');
export const OTHER_KEY = ['test', 'key', 'wpg', 'd4e5f6'].join('-');

export const HOME = { api_key: KEY, stop1_number: '10064', stop2_number: '10620' };

/** 2026-07-15 14:00 in Winnipeg (CDT, UTC-5, under the old and the new Manitoba rules alike). */
export const START = Date.parse('2026-07-15T19:00:00Z');

/** The time `begin` lets the first round run (requests 1 s apart). */
export const BEGIN = 20 * SECOND;

const pad = (n) => String(n).padStart(2, '0');
/** A Winnipeg local time as the JSON output sends it: `2026-12-04T14:00:00`. */
export const local = (ms) => {
  const p = winnipegParts(ms);
  return `${p.year}-${pad(p.month)}-${pad(p.day)}T${pad(p.hour)}:${pad(p.minute)}:${pad(p.second)}`;
};

/** A feature id and a device id. */
export const F = (slot, id, key) => `ext:${SELECTOR}:stop:${slot}-${id}:${key}`;
export const D = (slot, id) => `ext:${SELECTOR}:stop:${slot}-${id}`;
export const NF = (key) => `ext:${SELECTOR}:network:advisories:${key}`;
export const ND = `ext:${SELECTOR}:network:advisories`;

/** One scheduled stop, `minutes` ahead of `now`, estimated `late` minutes after the timetable. */
export function scheduled(now, minutes, over = {}) {
  const { late = 0, bus = true, estimated = true, cancelled = false, variant, key } = over;
  const at = now + minutes * MINUTE;
  const plan = local(at - late * MINUTE);
  const times = {
    scheduled: plan,
    ...(estimated ? { estimated: local(at) } : {}),
  };
  return {
    key: key ?? `sched-${Math.round(minutes * 10)}`,
    'trip-key': 'trip-0001',
    cancelled,
    times: { arrival: { ...times }, departure: { ...times } },
    variant: variant ?? { key: 'var-11-a', name: 'Testwood Loop' },
    ...(bus ? { bus: { key: 'bus-0042', 'bike-rack': true, wifi: false } } : {}),
  };
}

/** One route schedule. */
export const routeSchedule = (route, stops, over = {}) => ({
  route: {
    key: route,
    number: route,
    name: `Test route ${route}`,
    'customer-type': 'regular',
    coverage: 'regular',
    'badge-label': route,
    'badge-style': { 'background-color': '#123456', 'border-color': '#123456', color: '#ffffff' },
    ...over,
  },
  'scheduled-stops': stops,
});

/** A stop schedule answer dated `now`, for stop `number`. */
export function scheduleDoc(now, number, routes, over = {}) {
  const stop = {
    key: Number(number),
    name: over.name ?? `Test Av@Sample ${number}`,
    number: Number(number),
    direction: 'Northbound',
    side: 'Farside',
  };
  return {
    'stop-schedule': {
      stop,
      'route-schedules': routes,
    },
    'query-time': over.queryTime ?? local(now),
  };
}

/** A service advisories answer dated `now`. */
export function advisoriesDoc(now, advisories, { queryTime = true } = {}) {
  return {
    'service-advisories': advisories,
    ...(queryTime ? { 'query-time': local(now) } : {}),
  };
}
export function advisory(id, now, over = {}) {
  return {
    key: id,
    priority: 2,
    title: `Synthetic advisory ${id}`,
    body: '<p>Route 11 is on a <b>detour</b> &amp; delayed.</p>',
    // `key` and `category` values assumed (not documented with a value).
    category: 'transit',
    'updated-at': local(now - 10 * MINUTE),
    ...over,
  };
}

/** A status answer (fields as documented; the wrapping object assumed). */
export function statusDoc(now, value = 'regular', { message = 'Synthetic status message' } = {}) {
  return {
    status: { name: 'schedule', value, message, 'updated-at': local(now - MINUTE) },
    'query-time': local(now),
  };
}

export function json(body, { status = 200, date, headers = {} } = {}) {
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      ...(date === null || date === undefined ? {} : { date: new Date(date).toUTCString() }),
      ...headers,
    },
  });
}

/** The answer of the live service to a missing or refused key (seen on 2026-12-04). */
export const invalidKey = (date) =>
  new Response('Invalid API Key', {
    status: 500,
    headers: { 'content-type': 'text/plain', date: new Date(date).toUTCString() },
  });

const abortable = (signal, kind) =>
  new Promise((_, reject) => {
    if (kind === 'network') reject(new TypeError('fetch failed'));
    signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
  });

/** The service of a request: `schedule` or `advisories`, and its stop. */
export function kindOf(url) {
  const u = new URL(url);
  const m = /^\/v4\/stops\/(\d+)\/schedule\.json$/.exec(u.pathname);
  if (m) return { kind: 'schedule', stop: m[1] };
  if (u.pathname === '/v4/service-advisories.json') return { kind: 'advisories', stop: null };
  if (u.pathname === '/v4/statuses/schedule.json') return { kind: 'status', stop: null };
  return { kind: 'other', stop: null };
}

/** The default service: regular status; route 11 in 4 and 11 min, BLUE in 6 min; no advisory. */
export function defaultWorld(call, api) {
  const now = api.clock.now();
  switch (call.kind) {
    case 'schedule':
      return scheduleDoc(now, call.stop, [
        routeSchedule('11', [scheduled(now, 4, { late: 2 }), scheduled(now, 11)]),
        routeSchedule('BLUE', [
          scheduled(now, 6, { variant: { key: 'BLUE-0-D', name: 'Downtown' } }),
        ]),
      ]);
    case 'advisories':
      return advisoriesDoc(now, []);
    case 'status':
      return statusDoc(now);
    default:
      return 'network';
  }
}

/** A scripted service: every request is recorded with the virtual time. */
export function createApi(world = defaultWorld) {
  const api = { world, calls: [], open: 0, peak: 0, clock: null };
  api.fetch = async (url, init) => {
    const u = new URL(String(url));
    const call = {
      url: String(url),
      ...kindOf(String(url)),
      params: u.searchParams,
      init,
      at: api.clock.elapsed,
      wall: api.clock.now(),
    };
    api.calls.push(call);
    api.open += 1;
    api.peak = Math.max(api.peak, api.open);
    try {
      const answer = await api.world(call, api);
      if (answer === 'timeout' || answer === 'network') {
        return await abortable(init?.signal, answer);
      }
      if (answer instanceof Response) return answer;
      return json(answer, { date: api.clock.now() });
    } finally {
      api.open -= 1;
    }
  };
  api.count = (kind) => api.calls.filter((c) => c.kind === kind).length;
  return api;
}

/** The devices of a configuration as created by the user in Gladys. */
export function createdDevices(config) {
  const gladys = createFakeGladys({ selector: SELECTOR });
  return buildDevices(gladys, normalizeConfig(config));
}

export async function setup({
  config = HOME,
  devices,
  store = createMemoryStore(),
  api = createApi(),
  created = true,
  start = START,
  wall = { offset: 0 },
} = {}) {
  const gladys = createFakeGladys({
    selector: SELECTOR,
    config,
    devices: devices ?? (created ? createdDevices(config) : []),
  });
  await gladys.connect();
  const clock = testClock({ start });
  clock.wall = () => clock.now() + wall.offset;
  api.clock = clock;
  const lines = [];
  const log = (...args) => lines.push(args.map(String).join(' '));
  const app = new WinnipegApp({
    gladys,
    logger: { lines, info: log, warn: log, error: log, debug: log },
    now: () => clock.wall(),
    monotonic: clock.monotonic,
    timers: clock.timers,
    store,
    fetchImpl: api.fetch,
  });
  const wait = async (ms) => {
    await clock.advance(ms);
    await settle(10);
  };
  /** Starts and lets the first round end. */
  const begin = async (cfg = config) => {
    await app.start(cfg);
    await wait(0);
    await wait(BEGIN);
  };
  return { app, gladys, fake: gladys.fake, clock, store, api, wait, begin, lines, wall };
}

/** The values published for a feature, in order. */
export const published = (fake, id) =>
  fake.states
    .filter((s) => s.device_feature_external_id === id)
    .map((s) => (s.text !== undefined ? s.text : s.state));

/** The "new advisory" scene events. */
export const advisoryEvents = (fake) => fake.sceneEvents.filter((e) => e.key === 'new_advisory');

/** The status message in English. */
export const statusEn = (fake) => fake.connectionStatus?.message?.en ?? '';
