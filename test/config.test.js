// -----------------------------------------------------------------------------
// The configuration read strictly: defaults, numbers, stop numbers, routes,
// names, and a refused key named but never echoed.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeConfig, readNumber } from '../src/config.js';
import { KEY } from './helpers/setup.js';

test('defaults; the watches in slot order', () => {
  const c = normalizeConfig({ stop3_number: '10620', stop1_number: 10064 });
  assert.equal(c.language, 'en');
  assert.equal(c.refreshSeconds, 60);
  assert.equal(c.key, null);
  assert.equal(c.advisories, true);
  assert.deepEqual(
    c.watches.map((w) => [w.slot, w.id]),
    [
      [1, '10064'],
      [3, '10620'],
    ],
  );
  assert.deepEqual(c.errors, []);
  assert.equal(normalizeConfig(null).watches.length, 0);
  assert.equal(normalizeConfig({ advisories: false }).advisories, false);
  assert.equal(normalizeConfig({ advisories: 'false' }).advisories, false);
});

test('numbers are plain decimals in range; blank is the default, never 0', () => {
  assert.equal(readNumber(''), null);
  assert.equal(readNumber('  '), null);
  assert.ok(Number.isNaN(readNumber('1e3')));
  assert.ok(Number.isNaN(readNumber('0x10')));
  assert.equal(normalizeConfig({ refresh_seconds: '' }).refreshSeconds, 60);
  assert.equal(normalizeConfig({ refresh_seconds: '120' }).refreshSeconds, 120);
  for (const value of ['30', '59', '901', '90.5', 'abc', '0']) {
    const c = normalizeConfig({ refresh_seconds: value });
    assert.equal(c.refreshSeconds, 60, value);
    assert.deepEqual(c.errors, [{ field: 'refresh_seconds', code: 'refresh' }], value);
  }
});

test('stops: five digits; routes upper-cased, unique, bounded', () => {
  for (const value of ['1006', '100640', '10.64', '../1', 'abcde', '10064x']) {
    const c = normalizeConfig({ stop1_number: value });
    assert.equal(c.watches.length, 0, JSON.stringify(value));
    assert.deepEqual(c.errors, [{ field: 'stop1_number', code: 'stop_invalid' }]);
  }
  const c = normalizeConfig({ stop2_number: '10064', stop2_routes: 'blue, 11;11, d19' });
  assert.deepEqual(c.watches[0].routes, ['BLUE', '11', 'D19']);
  assert.deepEqual(normalizeConfig({ stop1_number: '10064', stop1_routes: '11/12' }).errors, [
    { field: 'stop1_routes', code: 'routes_invalid' },
  ]);
  assert.deepEqual(
    normalizeConfig({ stop1_number: '10064', stop1_routes: '1,2,3,4,5,6,7,8,9' }).errors,
    [{ field: 'stop1_routes', code: 'routes_too_many' }],
  );
});

test('a refused key or name is named, never echoed; a refused key is no key', () => {
  const secret = `${KEY} with space`;
  const c = normalizeConfig({ api_key: secret, stop1_number: '10064', stop1_name: 'x'.repeat(31) });
  assert.equal(c.key, null);
  assert.deepEqual(c.errors, [
    { field: 'api_key', code: 'key_invalid' },
    { field: 'stop1_name', code: 'name_invalid' },
  ]);
  assert.ok(!JSON.stringify(c).includes(KEY));
  assert.equal(normalizeConfig({ api_key: ` ${KEY} ` }).key, KEY);
  assert.equal(normalizeConfig({ api_key: `${KEY}\r\nX: y` }).key, null);
  assert.equal(
    normalizeConfig({ stop1_number: '10064', stop1_name: 'Work\u0007' }).errors[0].code,
    'name_invalid',
  );
  assert.equal(
    normalizeConfig({ stop1_number: '10064', stop1_name: 'é'.repeat(30) }).errors.length,
    0,
  );
});
