// -----------------------------------------------------------------------------
// The manifest is the contract with Gladys and the store: these tests tie it
// to the code, so a key renamed on one side only fails here.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import {
  ACTIONS,
  REFRESH_DEFAULT,
  REFRESH_MAX,
  REFRESH_MIN,
  SCENE_TRIGGER,
  STOP_SLOTS,
} from '../src/constants.js';
import { LANGUAGES, normalizeConfig, watchKeys } from '../src/config.js';
import { readAdvisories } from '../src/wt.js';
import { buildDevices } from '../src/devices.js';
import { sceneData } from '../src/app.js';
import { START, advisoriesDoc, advisory } from './helpers/setup.js';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const manifest = JSON.parse(read('gladys-assistant-integration.json'));
const pkg = JSON.parse(read('package.json'));
const lock = JSON.parse(read('package-lock.json'));
const index = read('index.js');
const dockerfile = read('Dockerfile');
const SEMVER = /^\d+\.\d+\.\d+$/;

const ALL = Object.fromEntries(STOP_SLOTS.map((n) => [`stop${n}_number`, `1006${n}`]));

function* texts(node, path = '') {
  if (Array.isArray(node)) {
    for (const [i, item] of node.entries()) yield* texts(item, `${path}[${i}]`);
  } else if (node && typeof node === 'object') {
    if ('en' in node || 'fr' in node) {
      yield [path, node];
      return;
    }
    for (const [key, value] of Object.entries(node)) yield* texts(value, `${path}.${key}`);
  }
}

test('the store basics; one version in the four places, never pinned', () => {
  assert.equal(manifest.manifest_version, 1);
  assert.equal(manifest.type, 'device');
  assert.match(manifest.version, SEMVER);
  assert.equal(
    manifest.docker_image,
    `ghcr.io/lm1lc3n7/gladys-winnipeg-transit:${manifest.version}`,
  );
  assert.equal(manifest.version, pkg.version);
  assert.equal(lock.version, pkg.version);
  assert.equal(lock.packages[''].version, pkg.version);
  assert.equal(lock.name, pkg.name);
  assert.equal(pkg.name, 'gladys-winnipeg-transit');
  assert.equal(pkg.license, 'Apache-2.0');
  assert.equal(pkg.scripts.test, 'node --test --test-timeout=60000');
  assert.match(pkg.dependencies['@gladysassistant/integration-sdk'], /^\^\d+\.\d+\.\d+$/);
  assert.deepEqual(manifest.categories, ['transport']);
  assert.deepEqual(manifest.transports, ['cloud']);
  assert.deepEqual(manifest.countries, ['CA']);
  assert.equal(manifest.gladys_version, '>=5.3.0', 'countries need 5.3.0');
  assert.equal(manifest.keywords, undefined);
  assert.equal(manifest.location, undefined, 'the house location is never asked');
  assert.match(
    manifest.cover_image,
    /^https:\/\/raw\.githubusercontent\.com\/LM1LC3N7\/gladys-winnipeg-transit\//,
  );
  assert.ok([...manifest.name].length <= 30);
  for (const lang of ['en', 'fr']) {
    const length = manifest.description[lang].length;
    assert.ok(length >= 10 && length <= 100, `description.${lang}: ${length} characters`);
    assert.ok(read(`docs/${lang}.md`).length >= 300);
  }
  assert.match(manifest.description.en, /^Unofficial\./);
  assert.match(manifest.description.fr, /^Non officiel\./);
  // The User-Agent follows package.json, never a version written in src/.
  for (const file of ['src/constants.js', 'src/wt.js', 'src/app.js']) {
    assert.doesNotMatch(read(file), /['"/]\d+\.\d+\.\d+['" (]/, file);
  }
});

test('terms of use: no mark of the operator in the name, no affiliation, the data credit', () => {
  assert.doesNotMatch(manifest.name, /Winnipeg Transit|official|City of Winnipeg/i);
  for (const file of ['README.md', 'docs/en.md']) {
    assert.match(read(file), /Data provided by permission of Winnipeg Transit/, file);
    assert.match(read(file), /not affiliated with/i, file);
  }
  assert.match(read('docs/fr.md'), /Données fournies avec la permission de Winnipeg Transit/);
  assert.match(read('THIRD_PARTY_NOTICES.md'), /Public Domain Dedication and Licence/);
});

test('the cover is an 800 x 534 PNG', () => {
  const png = readFileSync(new URL('../cover.png', import.meta.url));
  assert.deepEqual([...png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  assert.equal(png.readUInt32BE(16), 800);
  assert.equal(png.readUInt32BE(20), 534);
});

test('every text is in English and French; placeholders too', () => {
  for (const [path, text] of texts(manifest)) {
    for (const lang of ['en', 'fr']) assert.ok(text[lang]?.trim(), `${path} needs ${lang}`);
  }
  for (const field of manifest.config_schema) {
    if ('placeholder' in field) assert.equal(typeof field.placeholder, 'object', field.key);
  }
});

test('the configuration matches the code; no key prefixed gladys_; the secret without default', () => {
  const fields = Object.fromEntries(manifest.config_schema.map((f) => [f.key, f]));
  const expected = ['intro', 'api_key', 'language', 'refresh_seconds', 'advisories'];
  for (const slot of STOP_SLOTS) {
    const keys = watchKeys(slot);
    expected.push(`stop${slot}`, keys.name, keys.id, keys.routes);
    assert.equal(fields[keys.id].required, false);
    assert.doesNotMatch(fields[keys.name].placeholder.en, /stop\d/);
  }
  assert.deepEqual(Object.keys(fields), expected);
  for (const key of Object.keys(fields)) assert.doesNotMatch(key, /^gladys_/i);
  assert.equal(fields.api_key.type, 'secret');
  assert.equal('default' in fields.api_key, false);
  assert.equal(fields.api_key.required, false);
  assert.match(
    fields.api_key.description.en,
    /kept by Gladys in its database, never shown again, sent only to Winnipeg Transit/,
  );
  assert.match(
    fields.api_key.description.fr,
    /gardée par Gladys dans sa base, jamais réaffichée, envoyée seulement à Winnipeg Transit/,
  );
  assert.equal(fields.refresh_seconds.default, REFRESH_DEFAULT);
  assert.equal(fields.refresh_seconds.min, REFRESH_MIN);
  assert.equal(fields.refresh_seconds.max, REFRESH_MAX);
  assert.equal(fields.advisories.type, 'boolean');
  assert.deepEqual(
    fields.language.options.map((o) => o.value),
    LANGUAGES,
  );
  for (const link of fields.intro.links) assert.match(link.url, /^https:\/\//);
  const defaults = normalizeConfig({});
  assert.equal(defaults.refreshSeconds, fields.refresh_seconds.default);
  assert.equal(defaults.language, fields.language.default);
  assert.equal(defaults.advisories, fields.advisories.default);
  for (const field of manifest.config_schema.filter((f) => f.type === 'select')) {
    assert.ok(
      field.options.some((o) => o.value === field.default),
      field.key,
    );
  }
  // Every placeholder of an id is a valid one.
  assert.deepEqual(normalizeConfig({ stop1_number: '10064', stop1_routes: '11, BLUE' }).errors, []);
});

test('the action, the scene trigger and the handlers agree; read-only', () => {
  assert.deepEqual(
    manifest.actions.map((a) => a.key),
    Object.values(ACTIONS),
  );
  assert.ok(manifest.actions[0].timeout_seconds >= 25, 'gap + 15 s request + Gladys');
  assert.ok(index.includes('onAction(ACTIONS.TEST'));
  assert.ok(index.includes("on('connected'"));
  assert.ok(index.includes('app.connected()'));
  assert.ok(!index.includes('onSetValue'), 'no command: read-only');
  assert.deepEqual(
    manifest.scene_triggers.map((s) => s.key),
    [SCENE_TRIGGER],
  );
  assert.equal(manifest.scene_actions, undefined);
  assert.equal(manifest.widgets, undefined);
  for (const file of ['src/wt.js', 'src/app.js']) {
    const code = read(file).replace(/\/\/.*$/gm, '');
    for (const word of ["'POST'", "'PUT'", "'DELETE'", 'Mozilla']) {
      assert.ok(!code.includes(word), `${file}: never ${word}`);
    }
  }
});

test('the scene data keys are declared, at most 30, flat; null rather than undefined', () => {
  const trigger = manifest.scene_triggers[0];
  const declared = new Set([...(trigger.fields ?? []), ...trigger.variables].map((f) => f.key));
  const read = readAdvisories(
    advisoriesDoc(START, [advisory(1, START), advisory(2, START, { priority: null })]),
  );
  for (const item of read.advisories) {
    const data = sceneData(item);
    for (const key of Object.keys(data)) assert.ok(declared.has(key), key);
    for (const key of declared) assert.ok(key in data, key);
    assert.ok(Object.keys(data).length <= 30);
    for (const value of Object.values(data)) {
      assert.notEqual(value, undefined);
      assert.ok(value === null || ['string', 'number', 'boolean'].includes(typeof value));
      if (typeof value === 'number') assert.ok(Number.isFinite(value));
      if (typeof value === 'string') assert.ok(value.length <= 1000);
    }
  }
});

test('the published devices follow the core rules (supported_options, units, NOT NULL)', () => {
  const gladys = createFakeGladys({ selector: 'wpgt' });
  const devices = buildDevices(gladys, normalizeConfig(ALL));
  assert.equal(devices.length, 6);
  const core = new URL('../../../Gladys/server/utils/constants.js', import.meta.url);
  let unitsByCategory = null;
  if (existsSync(core)) {
    const require = createRequire(core);
    unitsByCategory = require(core.pathname).DEVICE_FEATURE_UNITS_BY_CATEGORY;
  }
  const ids = new Set();
  for (const device of devices) {
    assert.ok(!ids.has(device.external_id));
    assert.ok([...device.name].length <= 30, device.name);
    ids.add(device.external_id);
    for (const feature of device.features) {
      assert.ok(!ids.has(feature.external_id));
      ids.add(feature.external_id);
      for (const key of ['name', 'min', 'max', 'read_only', 'has_feedback']) {
        assert.notEqual(feature[key], undefined, `${feature.external_id}.${key}`);
        assert.notEqual(feature[key], null, `${feature.external_id}.${key}`);
      }
      const options = feature.supported_options ?? [];
      const values = new Set();
      for (const option of options) {
        assert.deepEqual(Object.keys(option).sort(), ['label', 'value']);
        assert.equal(typeof option.label, 'string');
        assert.ok(option.label.length > 0 && option.label === option.label.trim());
        assert.ok(Number.isInteger(option.value) || typeof option.value === 'string');
        assert.ok(!values.has(String(option.value)));
        values.add(String(option.value));
      }
      assert.equal(feature.read_only, true);
      assert.notEqual(feature.type, 'binary');
      if (feature.unit && unitsByCategory) {
        assert.ok(unitsByCategory[feature.category]?.includes(feature.unit), feature.external_id);
      }
    }
  }
});

test('the licenses ship in the image; no name in LICENSE', () => {
  assert.match(dockerfile, /COPY LICENSE THIRD_PARTY_NOTICES\.md/);
  const license = read('LICENSE');
  assert.match(license, /Apache License\s+Version 2\.0/);
  assert.match(license, /Copyright \[yyyy\] \[name of copyright owner\]/);
});

test('the docs say how it was tested', () => {
  for (const file of ['docs/en.md', 'README.md']) {
    assert.match(read(file), /never tested with a real\s+key/i, file);
  }
  assert.match(read('docs/fr.md'), /jamais été testée avec une vraie\s+clé/i);
});
