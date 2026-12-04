// -----------------------------------------------------------------------------
// Connections, configurations, Discovery and stops: never a read sooner than
// the interval, never a timer or a request after a stop, a Gladys that fails
// or hangs never holds the reads; /data slow, failing or unreadable.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import { WinnipegApp } from '../src/app.js';
import { createFileStore, createMemoryStore } from '../src/store.js';
import { settle, testClock } from './kit/clock.mjs';
import {
  BEGIN,
  D,
  F,
  HOME,
  KEY,
  MINUTE,
  SECOND,
  START,
  createApi,
  createdDevices,
  defaultWorld,
  published,
  setup,
  statusEn,
} from './helpers/setup.js';

test('getConfig() failing in connected: retried, spaced out, with the status; then it starts', async (t) => {
  const clock = testClock({ start: START });
  const gladys = createFakeGladys({
    selector: 'wpgt',
    config: HOME,
    devices: createdDevices(HOME),
  });
  await gladys.connect();
  let failures = 2;
  const getConfig = gladys.getConfig.bind(gladys);
  gladys.getConfig = async () => {
    if (failures > 0) {
      failures -= 1;
      throw new Error('Gladys busy');
    }
    return getConfig();
  };
  const api = createApi();
  api.clock = clock;
  const quiet = () => {};
  const app = new WinnipegApp({
    gladys,
    logger: { info: quiet, warn: quiet, error: quiet, debug: quiet },
    now: clock.now,
    monotonic: clock.monotonic,
    timers: clock.timers,
    store: createMemoryStore(),
    fetchImpl: api.fetch,
  });
  t.after(() => app.stop());
  const job = app.connected();
  await settle(10);
  assert.match(gladys.fake.connectionStatus.message.en, /next try in 5 s/);
  await clock.advance(5 * SECOND);
  await settle(10);
  assert.match(gladys.fake.connectionStatus.message.en, /next try in 10 s/);
  assert.equal(api.calls.length, 0);
  await clock.advance(10 * SECOND);
  await job;
  await clock.advance(BEGIN);
  await settle(10);
  assert.equal(api.count('schedule'), 2);
  assert.equal(gladys.fake.connectionStatus.connected, true);
});

test('a disconnection stops the retry loop and the rounds; nothing after a stop', async (t) => {
  const s = await setup();
  t.after(() => s.app.stop());
  await s.begin();
  const before = s.api.calls.length;
  await s.app.disconnected();
  assert.equal(s.clock.pending, 0, 'no timer left');
  await s.wait(10 * MINUTE);
  assert.equal(s.api.calls.length, before);
  // A stop while a request is out: its answer is dropped, nothing published.
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  const slow = await setup({
    api: createApi(async (call, api) => {
      await gate;
      return defaultWorld(call, api);
    }),
  });
  await slow.app.start(HOME);
  await slow.wait(0);
  assert.equal(slow.api.open, 1);
  await slow.app.stop();
  release();
  await settle(20);
  assert.equal(slow.clock.pending, 0);
  assert.equal(slow.api.calls.length, 1);
  assert.equal(slow.fake.states.length, 0);
});

test('a reconnection, a saved unchanged configuration, Discovery and the button never read sooner', async (t) => {
  const s = await setup();
  t.after(() => s.app.stop());
  await s.begin();
  assert.equal(s.api.count('schedule'), 2);
  await s.app.start(HOME);
  await s.app.scan();
  await s.app.testConnection();
  await s.app.disconnected();
  await s.app.connected();
  await s.wait(35 * SECOND);
  assert.equal(s.api.count('schedule'), 2);
  await s.wait(10 * SECOND);
  assert.equal(s.api.count('schedule'), 4);
  assert.equal(s.api.count('advisories'), 1);
});

test('another stop in a slot is another device, read within a minute; the old one is named', async (t) => {
  const s = await setup();
  t.after(() => s.app.stop());
  await s.begin();
  await s.app.start({ ...HOME, stop1_number: '10641' });
  await s.wait(35 * SECOND);
  assert.equal(s.api.calls.filter((c) => c.stop === '10641').length, 0, 'a minute after the last');
  await s.wait(BEGIN);
  assert.equal(s.api.calls.filter((c) => c.stop === '10641').length, 1);
  assert.match(statusEn(s.fake), /Not updated any more .*10064/);
  assert.ok(s.fake.discoveredDevices.some((d) => d.external_id === D(1, '10641')));
  assert.equal(published(s.fake, F(1, '10064', 'departures')).length, 1);
});

test('a Gladys that does not answer a publication never holds the rounds', async (t) => {
  const s = await setup();
  t.after(() => s.app.stop());
  s.gladys.publishStates = () => new Promise(() => {});
  s.gladys.setConnectionStatus = () => new Promise(() => {});
  // Not awaited: the start itself waits (10 s at most) for the status.
  s.app.start(HOME);
  await s.wait(5 * MINUTE);
  assert.ok(s.api.count('schedule') >= 8, `${s.api.count('schedule')} reads`);
});

test('/data that cannot be written: the status says so, the reads go on', async (t) => {
  const store = createMemoryStore();
  store.failSave = true;
  const s = await setup({ store });
  t.after(() => s.app.stop());
  await s.begin();
  assert.match(statusEn(s.fake), /could not be written in \/data/);
  assert.equal(s.api.count('schedule'), 0, 'no read when /data cannot keep the attempt: waits');
  await s.wait(MINUTE);
  assert.ok(s.api.count('schedule') >= 2);
});

test('/data slow: late, not failed; the reads go on; a stop never waits for it', async (t) => {
  const store = createMemoryStore();
  let release;
  store.hold = new Promise((resolve) => (release = resolve));
  const s = await setup({ store });
  t.after(() => {
    release();
    return s.app.stop();
  });
  // Not awaited: the start waits (2 s at most, on the virtual clock) for /data.
  s.app.start(HOME);
  await s.wait(0);
  await s.wait(BEGIN);
  await s.wait(2 * MINUTE);
  assert.ok(s.api.count('schedule') >= 2);
  assert.doesNotMatch(statusEn(s.fake), /could not be written/);
  assert.ok(s.lines.some((l) => /Saving \/data is slow/.test(l)));
  let stopped = false;
  s.app.stop().then(() => (stopped = true));
  await s.wait(3 * SECOND);
  assert.equal(stopped, true, 'stop() bounded by 2 s');
});

test('FileStore.load: absent, EACCES and EIO injected, a directory, truncated JSON, over 1 MB', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'wpgt-store-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'state.json');
  assert.equal(createFileStore(file).load().status, 'absent');
  for (const code of ['EACCES', 'EIO']) {
    const fail = () => {
      throw Object.assign(new Error(code), { code });
    };
    assert.equal(
      createFileStore(file, { fs: { statSync: fail, readFileSync: fail } }).load().status,
      'unreadable',
      `stat ${code}`,
    );
    assert.equal(
      createFileStore(file, { fs: { statSync: () => ({ size: 10 }), readFileSync: fail } }).load()
        .status,
      'unreadable',
      `read ${code}`,
    );
  }
  const sub = join(dir, 'sub');
  await mkdir(sub);
  assert.equal(createFileStore(sub).load().status, 'unreadable', 'EISDIR');
  await writeFile(file, '{"salt":"ab');
  assert.equal(createFileStore(file).load().status, 'unreadable', 'truncated');
  await writeFile(file, JSON.stringify({ pad: 'x'.repeat(1024 * 1024) }));
  assert.equal(createFileStore(file).load().status, 'unreadable', 'over 1 MB');
  await writeFile(file, '[1]');
  assert.equal(createFileStore(file).load().status, 'unreadable', 'not an object');
  const store = createFileStore(file);
  await store.save({ salt: '0123456789abcdef0123456789abcdef', n: 1 });
  assert.deepEqual(store.load(), {
    status: 'ok',
    data: { salt: '0123456789abcdef0123456789abcdef', n: 1 },
  });
});

test(
  'a real unreadable file (chmod 000, skipped as root) is never overwritten',
  { skip: process.getuid?.() === 0 },
  async (t) => {
    const { chmod, readFile } = await import('node:fs/promises');
    const dir = await mkdtemp(join(tmpdir(), 'wpgt-store-'));
    t.after(async () => {
      await chmod(join(dir, 'state.json'), 0o600).catch(() => {});
      await rm(dir, { recursive: true, force: true });
    });
    const file = join(dir, 'state.json');
    await writeFile(file, '{"salt":"0123456789abcdef0123456789abcdef"}');
    await chmod(file, 0o000);
    const s = await setup({
      store: createFileStore(file),
      config: { api_key: KEY, stop1_number: '10064' },
    });
    t.after(() => s.app.stop());
    await s.app.start({ api_key: KEY, stop1_number: '10064' });
    await s.wait(2 * MINUTE);
    await chmod(file, 0o600);
    assert.equal(await readFile(file, 'utf8'), '{"salt":"0123456789abcdef0123456789abcdef"}');
  },
);
