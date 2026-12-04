// -----------------------------------------------------------------------------
// The Gladys devices, read-only:
//   - one per watched stop. Its id is its slot in the configuration and the
//     stop number (`stop:1-10064`): another stop in a slot is another device,
//     never an old device (with the values of the old stop) under a new stop.
//     The route filter can change without a new device: every read publishes
//     every value again. Features: the next and the following departure
//     (texts: a departure that no longer exists is replaced by "no
//     departure", never left as a number), the departures within 30 minutes
//     (counter, for the scenes) and the summary (text);
//   - one for the service advisories of the network (`network:advisories`),
//     when they are read: how many are in effect (counter), the most
//     urgent one (text) and the status of the service (text: regular, or an
//     Emergency Service Plan).
// No `poll_frequency`: the app reads the service at its own pace.
// -----------------------------------------------------------------------------

import {
  DEVICE_FEATURE_CATEGORIES as C,
  DEVICE_FEATURE_TYPES as T,
} from '@gladysassistant/integration-sdk';
import { COUNT_MAX, FEATURES, KINDS, NETWORK_ID } from './constants.js';
import { t, watchLabel } from './i18n.js';

/** The ids of a watch: slot and stop number (`ext:wpgt:stop:1-10064`). */
export const watchIds = (gladys, watch) => gladys.externalIds('stop', `${watch.slot}-${watch.id}`);

/** The ids of the advisories device. */
export const networkIds = (gladys) => gladys.externalIds('network', NETWORK_ID);

/** Whether an external id belongs to a device of the integration. */
export const isOwnDevice = (gladys, externalId) =>
  typeof externalId === 'string' &&
  KINDS.some((kind) => externalId.startsWith(gladys.externalId(`${kind}:`)));

const counter = (ids, key, label, history) => ({
  name: label,
  external_id: ids.feature(key),
  category: C.COUNTER_SENSOR,
  type: T.SENSOR.INTEGER,
  min: 0,
  max: COUNT_MAX,
  read_only: true,
  has_feedback: false,
  keep_history: history,
});

const text = (ids, key, label) => ({
  name: label,
  external_id: ids.feature(key),
  category: C.TEXT,
  type: T.TEXT.TEXT,
  // The core columns are NOT NULL; a text has no range (0/0 as the core UI).
  min: 0,
  max: 0,
  read_only: true,
  has_feedback: false,
  keep_history: false,
});

export function buildStopDevice(gladys, watch, language, name = null) {
  const ids = watchIds(gladys, watch);
  return {
    name: watchLabel(watch, language, name),
    external_id: ids.device,
    params: [{ name: 'stop', value: watch.id }],
    features: [
      text(ids, FEATURES.NEXT, t(language, 'nextFeature')),
      text(ids, FEATURES.SECOND, t(language, 'secondFeature')),
      counter(ids, FEATURES.DEPARTURES, t(language, 'departuresFeature'), false),
      text(ids, FEATURES.SUMMARY, t(language, 'summaryFeature')),
    ],
  };
}

export function buildNetworkDevice(gladys, language) {
  const ids = networkIds(gladys);
  return {
    name: t(language, 'networkName'),
    external_id: ids.device,
    params: [],
    features: [
      counter(ids, FEATURES.ADVISORIES, t(language, 'advisoriesFeature'), true),
      text(ids, FEATURES.ADVISORY_TEXT, t(language, 'advisoryTextFeature')),
      text(ids, FEATURES.SERVICE_STATUS, t(language, 'statusFeature')),
    ],
  };
}

/** `names`: the service's name of each watched stop (by `stop1`), when known. */
export function buildDevices(gladys, config, names = new Map()) {
  const devices = config.watches.map((watch) =>
    buildStopDevice(gladys, watch, config.language, names.get(`stop${watch.slot}`) ?? null),
  );
  if (config.advisories) devices.push(buildNetworkDevice(gladys, config.language));
  return devices;
}
