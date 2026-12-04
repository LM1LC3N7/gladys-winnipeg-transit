// -----------------------------------------------------------------------------
// The integration: reads the next departures at each watched stop (Stop
// Schedules service) and the service advisories of the network (Service
// Advisories service) of Winnipeg Transit's Open Data Web Service, API v4,
// publishes what each one sees, fires the "new advisory" scene trigger, and
// tells in the status exactly where each stands.
//
// Pace and courtesy toward the service:
//   - one request at a time, 1 s at least between the starts of two, and
//     never more than 50 in any sliding minute (the published limit is 100
//     per key, per address and per minute);
//   - per round: the status of the service (one request), then one request
//     per watched stop number (two slots on the same stop share it); the
//     advisories every 10 minutes, one request;
//   - the period is measured from the start of a round, never shorter than
//     the interval (one minute at least): neither a restart (the time of the
//     last attempt is in /data, written before the round), nor a
//     reconnection, a saved but unchanged configuration, Discovery or the
//     button reads sooner;
//   - a 429 pauses every service (the limit is the key's); a 5xx or another
//     unexpected status of a stop pauses that stop only (the others are read
//     at each round), and the whole stop schedules only when every stop
//     tried in a round (two at least) answered a 5xx, or on a 401/403 (the
//     key or the address, never a stop); a 5xx or an unexpected status of the
//     advisories or the status pauses that service. Bounded, doubled, kept in
//     /data, `Retry-After` kept when longer. A refused key is never sent
//     again until it changes or the button's retry succeeds.
//
// The status of the service: under an Emergency Service Plan (`esp-*`), the
// documentation says the results may not be reliable and to stop there and
// tell the users: no stop is read, the departure texts and the status say
// so (the counter is left as it was, never 0). A failed status read never
// holds the departures.
//
// The refused key: two salted 8-bit prints with different labels in /data
// (never the key; one key in 65,536 shares both), and, in this process, the
// refused key itself kept in memory only: a key typed after a refusal is
// always tried, even when its prints coincide.
//
// Never a value without proof: a departure is counted against the time of
// the answer that carries it; a failed or unreadable read publishes nothing
// (never 0), and the status says since when.
//
// Clocks: the decisions (gap, minute cap, pause, period) use the monotonic
// clock, read once per decision; the wall clock serves /data (restart) and
// the times shown.
// -----------------------------------------------------------------------------

import { createHash, randomBytes } from 'node:crypto';
import {
  ADVISORIES_INTERVAL,
  ADVISORIES_RETRY_MAX,
  ADVISORIES_SLACK,
  CLOCK_SKEW,
  CONFIG_RETRY_FIRST,
  CONFIG_RETRY_MAX,
  FEATURES,
  FRESH_ADVISORY,
  MINUTE,
  MINUTE_CAP,
  MISSING_RETRY,
  PAUSE_429_FIRST,
  PLAN_BELIEVED,
  PAUSE_5XX_FIRST,
  PAUSE_MAX,
  PAUSE_MIN,
  REFRESH_MIN,
  REQUEST_GAP,
  SCENE_EVENTS_PER_READ,
  SCENE_TEXT_MAX,
  SCENE_TRIGGER,
  SECOND,
  SEEN_KEEP,
  SEEN_MAX,
  STAMP_SKEW,
} from './constants.js';
import { normalizeConfig, watchKey } from './config.js';
import {
  advisoriesUrl,
  getJson,
  readAdvisories,
  readSchedule,
  readServiceStatus,
  scheduleUrl,
  statusUrl,
} from './wt.js';
import { buildDevices, isOwnDevice, networkIds, watchIds } from './devices.js';
import { M, configErrors, failure, formatTime, t, watchLabel } from './i18n.js';
import { createFileStore } from './store.js';
import {
  advisoryText,
  countWithin,
  departureText,
  sortAdvisories,
  stopDepartures,
  summary,
} from './watch.js';

const SAVE_BOUND = 2 * SECOND;
/** An unreadable /data is read again this often. */
const RELOAD_DELAY = 10 * SECOND;
const GLADYS_BOUND = 10 * SECOND;
const STATUS_MAX = 1500;
const LANGS = ['en', 'fr'];
const SERVICES = ['schedule', 'advisories', 'status'];
/** A persisted pause longer than this is not believed. */
const PAUSE_BELIEVED = 2 * PAUSE_MAX;
const PAUSE_KINDS = ['rate', 'server', 'http'];
const PRINT_LABELS = ['a', 'b'];

const isTime = (value) => Number.isFinite(value) && value > 0;
const isPrint = (value) => typeof value === 'string' && /^[0-9a-f]{2}$/.test(value);
const ADVISORY_ID = /^[A-Za-z0-9_-]{1,40}$/;
/** A pause the key may have caused: lifted by another key (m3). */
const keyPause = (pause) =>
  pause?.kind === 'rate' || (pause?.kind === 'http' && [401, 403].includes(pause.status));
/** Doubled from `first`, `Retry-After` kept when longer, 1 min to 6 h. */
function pauseLength(first, level, retryAfter) {
  let duration = first * 2 ** (level - 1);
  if (Number.isFinite(retryAfter) && retryAfter > duration) duration = retryAfter;
  return Math.min(PAUSE_MAX, Math.max(PAUSE_MIN, duration));
}

export class WinnipegApp {
  constructor({
    gladys,
    logger = console,
    now = () => Date.now(),
    monotonic = () => performance.now(),
    timers = globalThis,
    store = createFileStore(),
    fetchImpl = (...args) => fetch(...args),
    base,
  }) {
    this.gladys = gladys;
    this.logger = logger;
    this.now = now;
    this.monotonic = monotonic;
    this.timers = timers;
    this.store = store;
    this.fetchImpl = fetchImpl;
    this.base = base;

    /** Bumped by every start and stop: an older round goes quiet. */
    this.gen = 0;
    /** Bumped by every connection and disconnection (config retry loop). */
    this.connGen = 0;
    this.config = null;
    this.interval = null;
    this.cycleTimer = null;
    this.reloadTimer = null;
    this.sleeps = new Set();
    this.pendingStart = undefined;
    this.starting = null;

    this.lastRequestMono = -Infinity;
    /** The monotonic starts of the requests of the last minute (minute cap). */
    this.sentMono = [];
    this.inflight = null;
    /** Per service: the monotonic end of its pause, or null. */
    this.pauseUntilMono = { schedule: null, advisories: null, status: null };
    /** Per stop number: `{ untilMono, level, kind, status }`, a stop in pause (5xx, 400). */
    this.stopPauses = new Map();
    /** The last status read: `{ value, plan, message, readMono }`; and the last failure since. */
    this.serviceStatus = null;
    this.statusFailure = null;
    /** Aborted by a stop or a new configuration: the request in flight is cut. */
    this.abort = new AbortController();
    /** The monotonic time of the last request with the key (button spacing). */
    this.lastKeyedMono = null;
    /** The key the service last accepted in this process. */
    this.accepted = null;
    /**
     * In this process, memory only: the key the service refused, null when the
     * key was typed in this process and not refused since, undefined when the
     * process knows nothing (the prints in /data decide).
     */
    this.refusedKey = undefined;
    /** Whether the button's retry runs (the refused key may go once). */
    this.probing = false;
    this.nextDueMono = null;
    this.lastStatus = null;
    this.lastFingerprints = null;
    this.lastKey = undefined;
    this.publishedNames = null;
    /** Whether a round (or the button's retry) runs. */
    this.inRound = false;

    /** Per watch: `{ fingerprint, name }`, the stop name the service gave. */
    this.learnt = new Map();
    /** Per stop number: `{ mono }`, a number the service does not know (asked again later). */
    this.missing = new Map();
    /** `{ dueMono, level }` of the next advisories read. */
    this.advisoriesDue = null;
    /** Per watch: `{ fingerprint, dep }`; and the advisories: what the status tells. */
    this.results = new Map();
    this.advisoriesResult = null;

    this.loaded = false;
    this.storeStatus = 'absent';
    this.persisted = this.emptyState();

    /** The start of the process, and the last round started in it. */
    this.startMono = this.monotonic();
    this.lastAttemptMono = null;
    /** Whether /data tells the last attempt (null: not known yet). */
    this.dataTells = null;
    /** A save to /data failed (the status says so); a slow one is only late. */
    this.saveFailed = false;
    /** Whether the last `persist()` failed, not only came late. */
    this.lastSaveFailed = false;
  }

  emptyState() {
    return {
      salt: randomBytes(16).toString('hex'),
      refused: null,
      pause: {},
      stopPause: {},
      advisories: null,
      advisoriesAt: null,
    };
  }

  // --- Lifecycle -------------------------------------------------------------

  /**
   * A connection to Gladys: read the configuration, then start. A failing
   * `getConfig()` is retried forever, spaced out (5 s doubled up to 5 min),
   * with the status saying so.
   */
  async connected() {
    const conn = ++this.connGen;
    // A new connection: Gladys gets the status again, even unchanged.
    this.lastStatus = null;
    let delay = CONFIG_RETRY_FIRST;
    for (;;) {
      let raw;
      try {
        raw = await this.bounded(() => this.gladys.getConfig());
      } catch (err) {
        if (conn !== this.connGen) return;
        this.logger.warn(
          `Configuration not read (${err?.name ?? 'Error'}); retry in ${delay / SECOND} s`,
        );
        await this.setStatus(
          false,
          M.configRetry({ seconds: Math.round(delay / SECOND) }),
          this.gen,
        );
        await this.sleep(delay);
        if (conn !== this.connGen) return;
        delay = Math.min(delay * 2, CONFIG_RETRY_MAX);
        continue;
      }
      if (conn !== this.connGen) return;
      await this.start(raw);
      return;
    }
  }

  async disconnected() {
    this.connGen += 1;
    await this.stop();
  }

  /**
   * Apply a configuration. Configurations saved in a row apply one after the
   * other, the last one winning.
   */
  start(raw) {
    this.pendingStart = { raw };
    if (!this.starting) {
      this.starting = (async () => {
        try {
          while (this.pendingStart) {
            const { raw: next } = this.pendingStart;
            this.pendingStart = undefined;
            await this.applyConfig(next);
          }
        } finally {
          this.starting = null;
        }
      })();
    }
    return this.starting;
  }

  async stop() {
    this.gen += 1;
    this.cutRequest();
    this.cancelTimers();
    await this.persist();
  }

  /** Cuts the request in flight (its answer would go quiet anyway). */
  cutRequest() {
    this.abort.abort();
    this.abort = new AbortController();
  }

  /** Waits for the start in progress and the request in flight (tests). */
  async idle() {
    while (this.starting || this.inflight) {
      await this.starting;
      await this.inflight;
    }
  }

  cancelTimers() {
    if (this.cycleTimer) this.timers.clearTimeout(this.cycleTimer);
    this.cycleTimer = null;
    if (this.reloadTimer) this.timers.clearTimeout(this.reloadTimer);
    this.reloadTimer = null;
    for (const sleep of this.sleeps) {
      this.timers.clearTimeout(sleep.timer);
      sleep.resolve();
    }
    this.sleeps.clear();
  }

  /** A wait on the injected timers, released at once by a stop. */
  sleep(ms) {
    return new Promise((resolve) => {
      const entry = { resolve };
      entry.timer = this.timers.setTimeout(
        () => {
          this.sleeps.delete(entry);
          resolve();
        },
        Math.max(0, ms),
      );
      this.sleeps.add(entry);
    });
  }

  /** Whether the configuration asks anything of the service. */
  hasWork(config = this.config) {
    return !!config && (config.watches.length > 0 || config.advisories);
  }

  async applyConfig(raw) {
    this.gen += 1;
    const gen = this.gen;
    this.cutRequest();
    this.cancelTimers();
    const config = normalizeConfig(raw);
    this.config = config;
    this.interval = config.refreshSeconds * SECOND;
    this.load();
    this.scheduleReload(gen);
    for (const error of config.errors) {
      this.logger.warn(`Configuration: field ${error.field} refused (${error.code})`);
    }
    // The key changed since the previous configuration: a refusal of the old
    // one never holds the new one, nor do the pauses the key may have caused
    // (429, 401, 403). A server error is the service's: its pause holds.
    if (this.lastKey !== undefined && this.lastKey !== config.key) {
      this.persisted.refused = null;
      // Typed in this process: tried, whatever prints a /data read back later holds.
      this.refusedKey = null;
      for (const service of SERVICES) {
        if (!keyPause(this.persisted.pause[service])) continue;
        this.pauseUntilMono[service] = null;
        delete this.persisted.pause[service];
      }
    }
    this.lastKey = config.key;
    await this.publishDevices();
    if (gen !== this.gen) return;
    if (!this.hasWork(config)) {
      const errors = configErrors(config.errors);
      await this.setStatus(
        false,
        { en: `${M.noWatch.en} ${errors.en}`.trim(), fr: `${M.noWatch.fr} ${errors.fr}`.trim() },
        gen,
      );
      return;
    }
    // Forget what the changed watches saw; keep what the others saw.
    const fingerprints = new Map(
      config.watches.map((watch) => [watchKey(watch), this.fingerprint(watch)]),
    );
    for (const map of [this.results, this.learnt]) {
      for (const [key, entry] of [...map]) {
        if (entry.fingerprint !== fingerprints.get(key)) map.delete(key);
      }
    }
    if (this.dataTells === null) await this.checkData();
    if (gen !== this.gen) return;
    const changed =
      this.lastFingerprints !== null &&
      JSON.stringify([...fingerprints]) !== JSON.stringify([...this.lastFingerprints]);
    this.lastFingerprints = fingerprints;

    // When is the first round due? One clock read for the decision.
    const wall = this.now();
    const mono = this.monotonic();
    let wait = 0;
    const last = this.persisted.lastAttemptAt;
    if (!changed) {
      if (this.lastAttemptMono !== null) {
        // A round already ran in this process: its monotonic time decides.
        wait = Math.max(0, this.lastAttemptMono + this.interval - mono);
      } else if (!this.dataTells) {
        // /data cannot tell the last attempt: a restart never reads at once.
        wait = Math.max(0, this.startMono + REFRESH_MIN * SECOND - mono);
      } else if (isTime(last)) {
        wait = Math.max(0, last + this.interval - wall);
      }
    } else if (this.lastAttemptMono !== null) {
      // Another stop: read soon, never sooner than the minimum interval.
      wait = Math.max(0, this.lastAttemptMono + REFRESH_MIN * SECOND - mono);
    }
    const keyPrint = this.keyPrints(config.key)?.a ?? null;
    for (const service of SERVICES) {
      const pause = this.persisted.pause[service];
      if (!pause || !isTime(pause.until) || pause.until <= wall) continue;
      if (pause.until - wall > PAUSE_BELIEVED) continue;
      // A pause of another key (429, 401, 403) does not hold this one; the
      // same 8-bit print (1 in 256) keeps it: the safe side.
      if (keyPause(pause) && pause.print && pause.print !== keyPrint) continue;
      const until = mono + (pause.until - wall);
      if (this.pauseUntilMono[service] === null || this.pauseUntilMono[service] < until) {
        this.pauseUntilMono[service] = until;
      }
    }
    // The pauses of the stops, kept in /data under a salted print of each stop.
    for (const watch of config.watches) {
      if (this.stopPauses.has(watch.id)) continue;
      const p = this.persisted.stopPause[this.stopPrint(watch.id)];
      if (!p) continue;
      const believed = isTime(p.until) && p.until > wall && p.until - wall <= PAUSE_BELIEVED;
      this.stopPauses.set(watch.id, {
        untilMono: believed ? mono + (p.until - wall) : null,
        level: p.level,
        kind: p.kind,
        status: p.status,
      });
    }
    this.syncStopPauses();
    // The advisories keep their pace across a restart (time of the last read in /data).
    const lastAdvisories = this.persisted.advisoriesAt;
    if (this.advisoriesDue === null && lastAdvisories && lastAdvisories.at <= wall) {
      const delay = this.advisoriesDelay(lastAdvisories.level);
      this.advisoriesDue = {
        dueMono: mono + Math.min(delay, lastAdvisories.at + delay - wall),
        level: lastAdvisories.level,
      };
    }
    this.nextDueMono = mono + wait;
    await this.updateStatus(gen);
    if (gen !== this.gen) return;
    this.scheduleCycle(Math.min(wait, this.interval), gen);
  }

  /**
   * Whether /data tells when the service was last read: readable, with no
   * date in the future, and writable (checked by writing it back before any
   * read).
   */
  async checkData() {
    const last = this.persisted.lastAttemptAt;
    if (this.storeStatus === 'unreadable') this.dataTells = false;
    else if (isTime(last) && last > this.now()) {
      this.logger.warn('The last attempt in /data is in the future: not believed');
      this.dataTells = false;
    } else {
      // Readable is not enough: a /data that cannot be written would keep an
      // old attempt time and let every restart read. A slow save does not
      // tell either (the safe side), but only a failure is said as one.
      this.dataTells = await this.persist();
      if (this.lastSaveFailed) this.saveFailed = true;
    }
  }

  scheduleCycle(delay, gen) {
    if (gen !== this.gen) return;
    if (this.cycleTimer) this.timers.clearTimeout(this.cycleTimer);
    this.cycleTimer = this.timers.setTimeout(
      () => {
        this.cycleTimer = null;
        this.runCycle(gen).catch((err) => {
          this.logger.error(`Read failed (${err?.name ?? 'Error'})`);
          // Never left without a next round: armed again at the interval.
          if (gen === this.gen && this.config) {
            this.nextDueMono = this.monotonic() + this.interval;
            this.scheduleCycle(this.interval, gen);
          }
        });
      },
      Math.max(0, delay),
    );
  }

  load() {
    if (this.loaded) return;
    this.loaded = true;
    const { status, persisted } = this.readStore();
    this.storeStatus = status;
    if (status === 'unreadable') {
      this.logger.warn(
        'The state file of /data is unreadable: left untouched, running from memory',
      );
    }
    this.persisted = persisted;
  }

  /** One read of /data, checked field by field: `{ status, persisted }`. */
  readStore() {
    let result;
    try {
      result = this.store.load();
    } catch {
      result = { status: 'unreadable', data: {} };
    }
    const data = result.status === 'unreadable' ? {} : (result.data ?? {});
    const persisted = this.emptyState();
    const object = (value) =>
      value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    if (typeof data.salt === 'string' && /^[0-9a-f]{32}$/.test(data.salt)) {
      persisted.salt = data.salt;
    }
    if (isTime(data.lastAttemptAt)) persisted.lastAttemptAt = data.lastAttemptAt;
    const refused = object(data.refused);
    if (PRINT_LABELS.every((label) => isPrint(refused[label]))) {
      persisted.refused = { a: refused.a, b: refused.b };
    }
    for (const service of SERVICES) {
      const p = object(data.pause)[service];
      if (!p || typeof p !== 'object') continue;
      const level = (n) => (Number.isInteger(n) && n >= 0 && n <= 30 ? n : 0);
      persisted.pause[service] = {
        until: isTime(p.until) ? p.until : null,
        kind: PAUSE_KINDS.includes(p.kind) ? p.kind : 'rate',
        status: readStatusCode(p.status),
        level429: level(p.level429),
        level5xx: level(p.level5xx),
        ...(isPrint(p.print) ? { print: p.print } : {}),
      };
    }
    for (const [print, p] of Object.entries(object(data.stopPause)).slice(0, 10)) {
      if (!/^[0-9a-f]{16}$/.test(print) || !p || typeof p !== 'object') continue;
      persisted.stopPause[print] = {
        until: isTime(p.until) ? p.until : null,
        level: Number.isInteger(p.level) && p.level >= 1 && p.level <= 30 ? p.level : 1,
        kind: ['server', 'http'].includes(p.kind) ? p.kind : 'server',
        status: readStatusCode(p.status),
      };
    }
    const at = object(data.advisoriesAt);
    if (isTime(at.at)) {
      persisted.advisoriesAt = {
        at: at.at,
        level: Number.isInteger(at.level) && at.level >= 0 && at.level <= 10 ? at.level : 0,
      };
    }
    const advisories = object(data.advisories);
    if (advisories.seen) {
      const seen = {};
      for (const [id, at] of Object.entries(object(advisories.seen)).slice(0, SEEN_MAX)) {
        if (ADVISORY_ID.test(id) && isTime(at)) seen[id] = at;
      }
      persisted.advisories = { seen };
    }
    return { status: result.status, persisted };
  }

  /**
   * An unreadable /data is read again every 10 s, one read at a time, on its
   * own timer (never on the path of a read or of the button). Once readable,
   * its state and the memory's are merged on the safe side.
   */
  scheduleReload(gen) {
    if (this.storeStatus !== 'unreadable' || this.reloadTimer || gen !== this.gen) return;
    this.reloadTimer = this.timers.setTimeout(() => {
      this.reloadTimer = null;
      if (gen !== this.gen) return;
      const { status, persisted } = this.readStore();
      if (status === 'unreadable') {
        this.scheduleReload(gen);
        return;
      }
      this.adopt(persisted);
      this.storeStatus = status;
      this.logger.info('The state file of /data is readable again: merged');
      this.persist().catch(() => {});
    }, RELOAD_DELAY);
  }

  /**
   * Takes the state read from /data (and its salt), keeping what memory
   * learnt meanwhile: the later pause, a refusal seen in memory, a refusal of
   * the file lifted by a success in memory, the advisories already seen.
   */
  adopt(file) {
    const mem = this.persisted;
    const key = this.config?.key ?? null;
    const memFingerprints = new Map(
      (this.config?.watches ?? []).map((w) => [watchKey(w), this.fingerprint(w)]),
    );
    this.persisted = file;
    if (key && this.refusedKey === key) {
      file.refused = this.keyPrints(key);
    } else if (key && this.accepted === key) {
      // The service accepted the current key in this process: the refusal is old.
      file.refused = null;
    }
    for (const service of SERVICES) {
      const m = mem.pause[service];
      const f = file.pause[service];
      if (m && isTime(m.until) && (!f || !isTime(f.until) || f.until < m.until)) {
        file.pause[service] = m;
      }
    }
    if (isTime(mem.lastAttemptAt) && !(file.lastAttemptAt >= mem.lastAttemptAt)) {
      file.lastAttemptAt = mem.lastAttemptAt;
    }
    if (mem.advisories) {
      file.advisories = { seen: { ...(file.advisories?.seen ?? {}), ...mem.advisories.seen } };
    }
    if (mem.advisoriesAt && !(file.advisoriesAt?.at >= mem.advisoriesAt.at)) {
      file.advisoriesAt = mem.advisoriesAt;
    }
    // The pauses of the stops of memory, under the salt of the file.
    this.syncStopPauses();
    // The maps of memory follow the salt of the file.
    for (const watch of this.config?.watches ?? []) {
      const wk = watchKey(watch);
      const next = this.fingerprint(watch);
      for (const map of [this.results, this.learnt]) {
        const entry = map.get(wk);
        if (entry && entry.fingerprint === memFingerprints.get(wk)) entry.fingerprint = next;
      }
      this.lastFingerprints?.set(wk, next);
    }
  }

  /** A salted fingerprint of a watch: never its stop in clear in /data. */
  fingerprint(watch) {
    return createHash('sha256')
      .update(JSON.stringify([this.persisted.salt, watch.slot, watch.id]))
      .digest('hex')
      .slice(0, 32);
  }

  /** A salted print of a stop number: never the stop in clear in /data. */
  stopPrint(id) {
    return createHash('sha256')
      .update(`${this.persisted.salt}\u0000stop\u0000${id}`)
      .digest('hex')
      .slice(0, 16);
  }

  /** /data follows the pauses of the stops kept in memory. */
  syncStopPauses() {
    const wall = this.now();
    const mono = this.monotonic();
    const out = {};
    for (const [id, p] of this.stopPauses) {
      out[this.stopPrint(id)] = {
        until: p.untilMono === null ? null : wall + (p.untilMono - mono),
        level: p.level,
        kind: p.kind,
        status: p.status,
      };
    }
    this.persisted.stopPause = out;
  }

  /**
   * Two salted 8-bit prints of a key, under two labels: enough to tell
   * "another key" after a restart (one key in 65,536 shares both), far too
   * short to find the key back.
   */
  keyPrints(key) {
    if (!key) return null;
    const print = (label) =>
      createHash('sha256')
        .update(`${this.persisted.salt}\u0000${label}\u0000${key}`)
        .digest('hex')
        .slice(0, 2);
    return { a: print('a'), b: print('b') };
  }

  /**
   * A call to Gladys, never waited for more than 10 s: a Gladys that does
   * not answer never holds a round. Rejects when late, as a failed call.
   */
  async bounded(fn) {
    let timer;
    const late = new Promise((_, reject) => {
      timer = this.timers.setTimeout(
        () => reject(new Error('Gladys did not answer')),
        GLADYS_BOUND,
      );
    });
    try {
      return await Promise.race([Promise.resolve().then(fn), late]);
    } finally {
      this.timers.clearTimeout(timer);
    }
  }

  /**
   * Saves /data without ever waiting more than SAVE_BOUND for it: true once
   * written. `lastSaveFailed` tells a failure from a save that is only late
   * (or not attempted: /data unreadable, left untouched); a late save that
   * fails afterwards is a failure, said when it does.
   */
  async persist() {
    this.lastSaveFailed = false;
    if (!this.loaded || this.storeStatus === 'unreadable') return false;
    let timer;
    const bound = new Promise((resolve) => {
      timer = this.timers.setTimeout(() => resolve('late'), SAVE_BOUND);
    });
    const failed = (err) =>
      this.logger.warn(`Saving /data failed (${err?.code ?? err?.name ?? 'Error'})`);
    try {
      const saving = Promise.resolve(this.store.save(this.persisted));
      const outcome = await Promise.race([saving.then(() => 'saved'), bound]);
      if (outcome === 'saved') return true;
      this.logger.warn('Saving /data is slow: going on without waiting');
      saving.catch((err) => {
        failed(err);
        this.saveFailed = true;
      });
      return false;
    } catch (err) {
      failed(err);
      this.lastSaveFailed = true;
      return false;
    } finally {
      this.timers.clearTimeout(timer);
    }
  }

  // --- Discovery, button -----------------------------------------------------

  /** The stop names given by the service so far. */
  names() {
    const names = new Map();
    for (const [key, info] of this.learnt) if (info.name) names.set(key, info.name);
    return names;
  }

  async publishDevices() {
    const config = this.config ?? normalizeConfig(this.gladys.config);
    try {
      const names = this.names();
      this.publishedNames = JSON.stringify([...names]);
      await this.bounded(() =>
        this.gladys.publishDiscoveredDevices(buildDevices(this.gladys, config, names)),
      );
    } catch (err) {
      this.logger.warn(`Discovery not published (${err?.name ?? 'Error'})`);
    }
  }

  /** Discovery: the devices of the configuration, never a read. */
  scan() {
    return this.publishDevices();
  }

  /**
   * The button: what the last read of each stop gave. When the service
   * refused the key, it sends one request with it (one minute at least after
   * the previous request with the key): a success lifts the refusal. It never
   * reads otherwise.
   */
  async testConnection() {
    const config = this.config;
    if (!config) return M.starting;
    if (!config.key || !this.isRefused() || !this.hasWork(config)) {
      return this.composeStatus().message;
    }
    if (this.inRound) return M.busy;
    const last = this.lastKeyedMono;
    if (last !== null && this.monotonic() - last < REFRESH_MIN * SECOND) {
      return this.composeStatus().message;
    }
    const gen = this.gen;
    this.inRound = true;
    this.probing = true;
    try {
      if (config.watches.length > 0) await this.readStops(gen, [config.watches[0]]);
      else await this.readAdvisories(gen, this.monotonic(), true);
    } finally {
      this.probing = false;
      this.inRound = false;
    }
    await this.persist();
    await this.updateStatus(gen);
    return this.composeStatus().message;
  }

  // --- The read round --------------------------------------------------------

  async runCycle(gen) {
    if (gen !== this.gen) return;
    const mono0 = this.monotonic();
    const left = (this.nextDueMono ?? mono0) - mono0;
    if (left > 0) {
      this.scheduleCycle(Math.min(left + 5, this.interval), gen);
      await this.updateStatus(gen);
      return;
    }
    // A round (or the button) still running: this one comes right after it.
    if (this.inRound) {
      this.scheduleCycle(SECOND, gen);
      return;
    }
    this.inRound = true;
    try {
      await this.round(gen);
    } finally {
      this.inRound = false;
    }
  }

  /** One round: the stops, then the advisories when due. */
  async round(gen) {
    const start = this.monotonic();
    this.lastAttemptMono = start;
    this.nextDueMono = start + this.interval;
    // The time of the attempt is in /data before the first request.
    this.persisted.lastAttemptAt = this.now();
    // The next round is armed first: neither a slow /data nor a Gladys that
    // does not answer a publication holds it back.
    this.scheduleCycle(this.interval, gen);
    // Only a failure is said: neither a slow save (late, not lost) nor an
    // unreadable /data (left untouched, said on its own).
    await this.persist();
    this.saveFailed = this.lastSaveFailed;
    if (gen !== this.gen) return;
    if (this.config.watches.length > 0) {
      await this.readStatus(gen);
      if (gen !== this.gen) return;
    }
    await this.readStops(gen);
    if (gen !== this.gen) return;
    await this.readAdvisories(gen, start);
    if (gen !== this.gen) return;
    await this.persist();
    if (this.lastSaveFailed) this.saveFailed = true;
    if (gen !== this.gen) return;
    if (this.publishedNames !== JSON.stringify([...this.names()])) {
      await this.publishDevices();
      if (gen !== this.gen) return;
    }
    await this.updateStatus(gen);
  }

  /** The pause left for a service, in ms (0 when none). */
  pausedFor(service, mono = this.monotonic()) {
    const until = this.pauseUntilMono[service];
    return until === null ? 0 : Math.max(0, until - mono);
  }

  /**
   * Whether the current key is the refused one. In this process, the refused
   * key kept in memory decides (another key is always tried); after a
   * restart, both prints in /data must match.
   */
  isRefused() {
    const key = this.config?.key;
    const refused = this.persisted.refused;
    if (!key || !refused) return false;
    if (this.refusedKey !== undefined) return this.refusedKey === key;
    const prints = this.keyPrints(key);
    return prints.a === refused.a && prints.b === refused.b;
  }

  /** Why a service cannot be asked now, or null. */
  keyGuard(service) {
    if (!this.config.key) return 'no_key';
    if (this.isRefused() && !this.probing) return 'key_refused';
    if (this.pausedFor(service) > 0) return 'paused';
    return null;
  }

  /**
   * One request, when its turn comes: after the one in flight, 1 s after the
   * start of the previous one, and with fewer than 50 started in the last
   * minute. `null` when stopped meanwhile. A 429 pauses every service, even
   * when the configuration changed while the request was out; a 5xx or
   * another unexpected status pauses this service, unless `pauseService` is
   * false (a stop: the caller pauses that stop).
   */
  async call(url, gen, service, { pauseService = true } = {}) {
    for (;;) {
      if (gen !== this.gen) return null;
      if (this.inflight) {
        await this.inflight;
        continue;
      }
      const mono = this.monotonic();
      const wait = this.lastRequestMono + REQUEST_GAP - mono;
      if (wait > 0) {
        await this.sleep(wait);
        continue;
      }
      this.sentMono = this.sentMono.filter((at) => mono - at < MINUTE);
      if (this.sentMono.length >= MINUTE_CAP) {
        await this.sleep(this.sentMono[0] + MINUTE - mono);
        continue;
      }
      break;
    }
    // A pause started meanwhile (a late answer of an older round) holds this one.
    if (this.pausedFor(service) > 0) return { ok: false, kind: 'paused' };
    const sentAt = this.monotonic();
    this.lastRequestMono = sentAt;
    this.lastKeyedMono = sentAt;
    this.sentMono.push(sentAt);
    const job = getJson(url, {
      fetchImpl: this.fetchImpl,
      timers: this.timers,
      signal: this.abort.signal,
    });
    this.inflight = job.then(
      () => {},
      () => {},
    );
    let result;
    try {
      result = await job;
    } finally {
      this.inflight = null;
    }
    if (!result.ok && ['rate', 'server', 'http'].includes(result.kind)) {
      // The limit is the key's: a 429 holds every service.
      if (result.kind === 'rate') for (const s of SERVICES) this.startPause(s, result);
      else if (pauseService) this.startPause(service, result);
      if (gen !== this.gen) await this.persist();
    }
    return result;
  }

  /** Whether the `Date` of an answer is believable: `{ at }` or `{ kind }`. */
  freshness(answer) {
    const at = answer.serverDate;
    if (at === null || at === undefined) return { kind: 'no_date' };
    const skew = at - this.now();
    if (Math.abs(skew) > CLOCK_SKEW) {
      this.logger.warn('The Date of the answer differs from the local clock: not used');
      return { kind: 'clock', detail: Math.round(skew / MINUTE) };
    }
    return { at };
  }

  /** The service answered with the key: the pause of that service and the refusal end. */
  answered(service) {
    this.accepted = this.config.key;
    this.pauseUntilMono[service] = null;
    delete this.persisted.pause[service];
    if (this.persisted.refused) {
      this.persisted.refused = null;
      this.refusedKey = null;
      this.logger.info('The API key was accepted again');
    }
  }

  /** The service refused the key on the stop schedules (its primary service). */
  refuseKey() {
    this.persisted.refused = this.keyPrints(this.config.key);
    this.refusedKey = this.config.key;
    this.logger.warn('The service refused the API key: not sent again until it changes');
  }

  /** Whether the stop number was found unknown less than 30 min ago. */
  isMissing(id, mono) {
    const entry = this.missing.get(id);
    return !!entry && mono - entry.mono < MISSING_RETRY - ADVISORIES_SLACK;
  }

  learn(watch, name) {
    if (!name) return;
    this.learnt.set(watchKey(watch), { fingerprint: this.fingerprint(watch), name });
  }

  /** Whether an Emergency Service Plan is in effect (read within 15 min). */
  underPlan(mono = this.monotonic()) {
    const s = this.serviceStatus;
    return !!s?.plan && mono - s.readMono <= PLAN_BELIEVED;
  }

  /** The pause left for a stop, in ms (0 when none). */
  stopPausedFor(id, mono = this.monotonic()) {
    const until = this.stopPauses.get(id)?.untilMono ?? null;
    return until === null ? 0 : Math.max(0, until - mono);
  }

  /** A 5xx or an unexpected status of one stop: that stop only, 1 min doubled up to 6 h. */
  startStopPause(id, result) {
    const before = this.stopPauses.get(id);
    const level = Math.min((before?.level ?? 0) + 1, 30);
    const mono = this.monotonic();
    const duration = pauseLength(PAUSE_5XX_FIRST, level, result.retryAfter);
    this.stopPauses.set(id, {
      untilMono: Math.max(before?.untilMono ?? 0, mono + duration),
      level,
      kind: result.kind,
      status: Number.isInteger(result.status) ? result.status : null,
    });
    this.syncStopPauses();
  }

  /**
   * The schedule of each watched stop number: one request each (two slots on
   * the same stop share it). A refused key stops the round at once; a stop in
   * error pauses itself only, the next ones are read; every stop tried
   * answering a 5xx (two at least) pauses the stop schedules.
   */
  async readStops(gen, watches = this.config.watches) {
    const byStop = new Map();
    for (const watch of watches) {
      if (!byStop.has(watch.id)) byStop.set(watch.id, []);
      byStop.get(watch.id).push(watch);
    }
    let tried = 0;
    let serverErrors = 0;
    let lastServer = null;
    for (const [id, group] of byStop) {
      if (gen !== this.gen) return;
      const fail = (result) => {
        for (const watch of group) this.recordFailure(watch, result);
      };
      const guard = this.keyGuard('schedule');
      if (guard) {
        fail({ kind: guard });
        continue;
      }
      const mono = this.monotonic();
      if (this.underPlan(mono)) {
        // The documentation: stop there and tell the users.
        fail({ kind: 'plan' });
        for (const watch of group) await this.onPlan(watch, gen);
        continue;
      }
      const stopPaused = this.stopPausedFor(id, mono);
      if (stopPaused > 0) {
        const p = this.stopPauses.get(id);
        fail({ kind: p.kind, status: p.status, until: this.now() + stopPaused });
        continue;
      }
      if (this.isMissing(id, mono)) {
        fail({ kind: 'stop_missing' });
        continue;
      }
      const answer = await this.call(scheduleUrl(this.config.key, id, this.base), gen, 'schedule', {
        pauseService: false,
      });
      if (answer === null || gen !== this.gen) return;
      if (answer.kind !== 'paused') tried += 1;
      if (!answer.ok) {
        this.logger.warn(`Stop ${group.map(watchKey).join('+')}: not read (${answer.kind})`);
        if (answer.kind === 'key_refused') this.refuseKey();
        if (answer.kind === 'not_found') {
          this.missing.set(id, { mono: this.monotonic() });
          fail({ kind: 'stop_missing' });
          continue;
        }
        if (answer.kind === 'http' && [401, 403].includes(answer.status)) {
          // The key or the address, never one stop: the stop schedules pause.
          this.startPause('schedule', answer);
        } else if (['server', 'http'].includes(answer.kind)) {
          if (answer.kind === 'server') {
            serverErrors += 1;
            lastServer = answer;
          }
          this.startStopPause(id, answer);
          fail({ ...answer, until: this.now() + this.stopPausedFor(id) });
          continue;
        }
        fail(answer);
        continue;
      }
      // The stop answered: its pause ends, whatever its content says.
      if (this.stopPauses.delete(id)) this.syncStopPauses();
      const fresh = this.freshness(answer);
      if (fresh.kind) {
        fail(fresh);
        continue;
      }
      const read = readSchedule(answer.json, id);
      if (!read.ok) {
        this.logger.warn(`Stop ${group.map(watchKey).join('+')}: not published (${read.kind})`);
        fail(read);
        continue;
      }
      this.answered('schedule');
      // The time stamp of the answer must agree with its Date (both are the server's).
      if (Math.abs(read.at - fresh.at) > STAMP_SKEW) {
        fail({ kind: 'stale' });
        continue;
      }
      for (const watch of group) {
        if (gen !== this.gen) return;
        this.learn(watch, read.name);
        await this.onDepartures(watch, stopDepartures(watch, read), read.at, gen);
      }
    }
    // A general failure: every stop tried (two at least) answered a 5xx.
    if (tried >= 2 && serverErrors === tried && gen === this.gen) {
      this.logger.warn('Every stop answered a server error: the stop schedules pause');
      this.startPause('schedule', lastServer);
    }
  }

  /** An Emergency Service Plan: the departure texts say it; the counter is left, never 0. */
  async onPlan(watch, gen) {
    const ids = watchIds(this.gladys, watch);
    if (!this.isCreated(ids) || gen !== this.gen) return;
    const text = t(this.config.language, 'plan', { value: this.serviceStatus.value });
    try {
      await this.bounded(() =>
        this.gladys.publishStates(
          [FEATURES.NEXT, FEATURES.SECOND, FEATURES.SUMMARY].map((feature) => ({
            device_feature_external_id: ids.feature(feature),
            text,
          })),
        ),
      );
    } catch (err) {
      this.logger.warn(`Stop ${watchKey(watch)}: plan not published (${err?.name ?? 'Error'})`);
    }
  }

  /**
   * The status of the service (regular or an Emergency Service Plan), one
   * request; secondary: a failure never holds the departures (it is said),
   * nothing it answers refuses the key.
   */
  async readStatus(gen) {
    const guard = this.keyGuard('status');
    if (guard) return;
    const answer = await this.call(statusUrl(this.config.key, this.base), gen, 'status');
    if (answer === null || gen !== this.gen) return;
    const previous = this.serviceStatus;
    // A failure is said; a plan read within 15 min still holds (underPlan).
    const failed = (result) => {
      this.statusFailure = failedResult(result, this.statusFailure);
    };
    if (!answer.ok) {
      // A refusal or a 404 here is not the key's: the stop schedules decide.
      const result = ['key_refused', 'not_found'].includes(answer.kind)
        ? { status: answer.status, kind: 'http' }
        : answer;
      if (result !== answer) this.startPause('status', result);
      this.logger.warn(`Service status not read (${answer.kind})`);
      failed(result);
      return;
    }
    const fresh = this.freshness(answer);
    const read = fresh.kind ? null : readServiceStatus(answer.json);
    let kind = fresh.kind ?? (read.ok ? null : read.kind);
    if (!kind && read.at !== null && Math.abs(fresh.at - read.at) > STAMP_SKEW) kind = 'stale';
    if (kind) {
      this.logger.warn(`Service status not used (${kind})`);
      failed({ kind, detail: fresh.detail });
      return;
    }
    this.pauseUntilMono.status = null;
    delete this.persisted.pause.status;
    if (read.plan && !previous?.plan)
      this.logger.warn(`Emergency Service Plan in effect (${read.value})`);
    this.statusFailure = null;
    this.serviceStatus = {
      value: read.value,
      plan: read.plan,
      message: read.message,
      readAt: read.at ?? fresh.at,
      readMono: this.monotonic(),
    };
    const ids = networkIds(this.gladys);
    if (!this.isCreated(ids) || gen !== this.gen) return;
    const language = this.config.language;
    const text = read.plan
      ? t(language, 'plan', { value: read.value })
      : read.value === 'regular'
        ? t(language, 'regular')
        : read.message || read.value;
    try {
      await this.bounded(() =>
        this.gladys.publishStates([
          { device_feature_external_id: ids.feature(FEATURES.SERVICE_STATUS), text },
        ]),
      );
    } catch (err) {
      this.logger.warn(`Service status not published (${err?.name ?? 'Error'})`);
    }
  }

  async onDepartures(watch, departures, at, gen) {
    const count = countWithin(departures);
    const language = this.config.language;
    this.setResult(watch, {
      ok: true,
      readAt: at,
      readMono: this.monotonic(),
      count,
      next: departures[0] ?? null,
    });
    const ids = watchIds(this.gladys, watch);
    if (!this.isCreated(ids) || gen !== this.gen) return;
    // Every value at every read: a departure gone is replaced by its text
    // "no departure", never left behind.
    const states = [
      {
        device_feature_external_id: ids.feature(FEATURES.NEXT),
        text: departureText(departures[0], at, language, 'next'),
      },
      {
        device_feature_external_id: ids.feature(FEATURES.SECOND),
        text: departureText(departures[1], at, language, 'second'),
      },
      { device_feature_external_id: ids.feature(FEATURES.DEPARTURES), state: count },
      {
        device_feature_external_id: ids.feature(FEATURES.SUMMARY),
        text: summary(departures, at, language),
      },
    ];
    try {
      await this.bounded(() => this.gladys.publishStates(states));
    } catch (err) {
      this.logger.warn(
        `Stop ${watchKey(watch)}: departures not published (${err?.name ?? 'Error'})`,
      );
    }
  }

  isCreated(ids) {
    return !!this.gladys.devices?.some((device) => device.external_id === ids.device);
  }

  /**
   * The advisories of the network, when due (every 10 min; a round within
   * 5 s of it counts), one request; secondary: a failure is spaced out and
   * never holds the departures, and nothing it answers refuses the key.
   */
  async readAdvisories(gen, start, force = false) {
    if (!this.config.advisories) return;
    const due = this.advisoriesDue;
    if (!force && due && start < due.dueMono - ADVISORIES_SLACK) return;
    // Without a stop, the status of the service goes with the advisories.
    if (!force && this.config.watches.length === 0) {
      await this.readStatus(gen);
      if (gen !== this.gen) return;
    }
    const guard = this.keyGuard('advisories');
    if (guard) {
      this.recordAdvisoriesFailure({ kind: guard });
      return;
    }
    const answer = await this.call(advisoriesUrl(this.config.key, this.base), gen, 'advisories');
    if (answer === null || gen !== this.gen) return;
    if (!answer.ok) {
      // A refusal or a 404 here is not the key's: the stop schedules decide.
      const result = ['key_refused', 'not_found'].includes(answer.kind)
        ? { kind: 'http', status: answer.status }
        : answer;
      if (result !== answer) this.startPause('advisories', result);
      if (answer.kind !== 'paused') this.advisoriesFailed(start);
      this.logger.warn(`Advisories not read (${answer.kind})`);
      this.recordAdvisoriesFailure(result);
      return;
    }
    const fresh = this.freshness(answer);
    const read = fresh.kind ? null : readAdvisories(answer.json);
    let kind = fresh.kind ?? (read.ok ? null : read.kind);
    if (!kind && read.at !== null && Math.abs(read.at - fresh.at) > STAMP_SKEW) kind = 'stale';
    if (kind) {
      this.advisoriesFailed(start);
      this.logger.warn(`Advisories not published (${kind})`);
      this.recordAdvisoriesFailure({ kind, detail: fresh.detail });
      return;
    }
    this.answered('advisories');
    this.advisoriesDue = { dueMono: start + ADVISORIES_INTERVAL, level: 0 };
    this.persisted.advisoriesAt = { at: this.now() - (this.monotonic() - start), level: 0 };
    if (read.dropped > 0) {
      this.logger.warn(`Advisories: ${read.dropped} of another category left out`);
    }
    await this.onAdvisories(read.advisories, read.at ?? fresh.at, gen, read.dropped);
  }

  /** The wait after an advisories read at `level` (0: a success): 10 min, doubled on failure, 1 h at most. */
  advisoriesDelay(level) {
    return level === 0
      ? ADVISORIES_INTERVAL
      : Math.min(ADVISORIES_INTERVAL * 2 ** (level - 1), ADVISORIES_RETRY_MAX);
  }

  /** A failed advisories read: the next one 10 min later, then doubled, bounded to 1 h. */
  advisoriesFailed(start) {
    const level = Math.min((this.advisoriesDue?.level ?? 0) + 1, 10);
    this.advisoriesDue = { dueMono: start + this.advisoriesDelay(level), level };
    this.persisted.advisoriesAt = { at: this.now() - (this.monotonic() - start), level };
  }

  async onAdvisories(advisories, at, gen, dropped = 0) {
    this.advisoriesResult = {
      ok: true,
      readAt: at,
      readMono: this.monotonic(),
      count: advisories.length,
      dropped,
    };
    const ids = networkIds(this.gladys);
    if (this.isCreated(ids)) {
      try {
        await this.bounded(() =>
          this.gladys.publishStates([
            {
              device_feature_external_id: ids.feature(FEATURES.ADVISORIES),
              state: advisories.length,
            },
            {
              device_feature_external_id: ids.feature(FEATURES.ADVISORY_TEXT),
              text: advisoryText(advisories, this.config.language, dropped),
            },
          ]),
        );
      } catch (err) {
        this.logger.warn(`Advisories not published (${err?.name ?? 'Error'})`);
      }
    }
    if (gen !== this.gen) return;
    await this.announceNew(advisories, at, gen);
  }

  /**
   * The scene trigger: an advisory seen for the first time whose update time
   * is known and within the 24 h before the read. The first read (or the
   * first after an unreadable /data) only learns what is there.
   */
  async announceNew(advisories, at, gen) {
    const wall = this.now();
    const previous = this.persisted.advisories;
    const baseline = !previous;
    const seen = baseline ? {} : previous.seen;
    const fresh = [];
    if (!baseline) {
      for (const advisory of sortAdvisories(advisories)) {
        if (seen[advisory.id] !== undefined) continue;
        if (advisory.updated === null || advisory.updated > at + 5 * MINUTE) continue;
        if (at - advisory.updated <= FRESH_ADVISORY) fresh.push(advisory);
      }
    }
    for (const advisory of advisories) seen[advisory.id] = wall;
    // Bounded: entries not seen for 30 days go, then the oldest past SEEN_MAX.
    const kept = Object.entries(seen)
      .filter(([, when]) => wall - when <= SEEN_KEEP)
      .sort((a, b) => b[1] - a[1])
      .slice(0, SEEN_MAX);
    this.persisted.advisories = { seen: Object.fromEntries(kept) };
    // The ids reach /data before the events leave: a process killed while
    // sending never announces them a second time.
    if (fresh.length > 0) await this.persist();
    for (const advisory of fresh.slice(0, SCENE_EVENTS_PER_READ)) {
      if (gen !== this.gen) return;
      try {
        await this.bounded(() => this.gladys.publishSceneEvent(SCENE_TRIGGER, sceneData(advisory)));
      } catch (err) {
        this.logger.warn(`Scene event not sent (${err?.name ?? 'Error'})`);
      }
    }
  }

  setResult(watch, value) {
    this.results.set(watchKey(watch), { fingerprint: this.fingerprint(watch), dep: value });
  }

  recordFailure(watch, result) {
    const before = this.results.get(watchKey(watch));
    const kept = before && before.fingerprint === this.fingerprint(watch) ? before.dep : null;
    this.setResult(watch, failedResult(result, kept));
  }

  recordAdvisoriesFailure(result) {
    this.advisoriesResult = failedResult(result, this.advisoriesResult);
  }

  startPause(service, result) {
    const pause = this.persisted.pause[service] ?? {
      until: null,
      kind: null,
      status: null,
      level429: 0,
      level5xx: 0,
    };
    const wall = this.now();
    let duration;
    if (result.kind === 'rate') {
      pause.level429 = Math.min(pause.level429 + 1, 30);
      duration = pauseLength(PAUSE_429_FIRST, pause.level429, result.retryAfter);
    } else {
      pause.level5xx = Math.min(pause.level5xx + 1, 30);
      duration = pauseLength(PAUSE_5XX_FIRST, pause.level5xx, result.retryAfter);
    }
    pause.kind = result.kind;
    pause.status = Number.isInteger(result.status) ? result.status : null;
    // The key's print (8 bits): a restart with another key lifts a pause of the key.
    const print = this.keyPrints(this.config?.key)?.a;
    if (keyPause(pause) && print) pause.print = print;
    else delete pause.print;
    const mono = this.monotonic();
    // A shorter pause never replaces a longer one.
    this.pauseUntilMono[service] = Math.max(this.pauseUntilMono[service] ?? 0, mono + duration);
    pause.until = wall + (this.pauseUntilMono[service] - mono);
    this.persisted.pause[service] = pause;
  }

  // --- Status ----------------------------------------------------------------

  /** Departures older than this are said stale: 3 intervals, 5 minutes at least. */
  staleAfter() {
    return Math.max(3 * this.interval, 5 * MINUTE);
  }

  composeStatus() {
    const config = this.config;
    if (!config) return { connected: false, message: M.starting };
    const lines = { en: [], fr: [] };
    const push = (en, fr) => {
      lines.en.push(en);
      lines.fr.push(fr);
    };
    const mono = this.monotonic();
    const wall = this.now();
    const toWall = (m) => wall + (m - mono);
    const staleAfter = this.staleAfter();
    const advisoriesStale = ADVISORIES_RETRY_MAX + 10 * MINUTE;
    let anyOk = false;
    const who = {
      schedule: { en: 'Stop schedules', fr: 'Horaires des arrêts' },
      advisories: { en: 'Service advisories', fr: 'Avis de service' },
      status: { en: 'Service status', fr: 'État du service' },
    };
    for (const service of SERVICES) {
      const paused = this.pausedFor(service, mono);
      if (paused <= 0) continue;
      const kind = this.persisted.pause[service]?.kind ?? 'rate';
      const status = this.persisted.pause[service]?.status ?? null;
      push(
        `${who[service].en}: ${failure(kind, status, 'en')}; paused until ${formatTime(wall + paused, 'en')}.`,
        `${who[service].fr} : ${failure(kind, status, 'fr')} ; en pause jusqu'à ${formatTime(wall + paused, 'fr')}.`,
      );
    }
    if (!config.key) {
      push(`${failure('no_key', null, 'en')}.`, `${failure('no_key', null, 'fr')}.`);
    } else if (this.isRefused()) {
      push(`${failure('key_refused', null, 'en')}.`, `${failure('key_refused', null, 'fr')}.`);
    }
    const why = (f) => {
      const text = { en: failure(f.kind, f.status, 'en'), fr: failure(f.kind, f.status, 'fr') };
      if (f.kind === 'clock' && Number.isFinite(f.detail)) {
        text.en += ` (${f.detail > 0 ? '+' : ''}${f.detail} min)`;
        text.fr += ` (${f.detail > 0 ? '+' : ''}${f.detail} min)`;
      }
      if (isTime(f.until)) {
        text.en += `; this stop only, retried after ${formatTime(f.until, 'en')}`;
        text.fr += ` ; cet arrêt seulement, nouvel essai après ${formatTime(f.until, 'fr')}`;
      }
      return text;
    };
    const since = (r, limit) =>
      r.lastOkAt !== null
        ? {
            en: `; last data ${formatTime(r.lastOkAt, 'en')}${mono - r.lastOkMono > limit ? ', stale' : ''}, nothing published since`,
            fr: ` ; dernières données ${formatTime(r.lastOkAt, 'fr')}${mono - r.lastOkMono > limit ? ', périmées' : ''}, rien publié depuis`,
          }
        : { en: '; no data yet', fr: ' ; pas encore de données' };
    const plan = this.serviceStatus;
    const statusFailure = this.statusFailure;
    if (this.underPlan(mono)) {
      push(
        `Service status: ${plan.value}, ${t('en', 'plan', { value: plan.value })}${plan.message ? ` ("${plan.message}")` : ''}; the stops are not read.`,
        `État du service : ${plan.value}, ${t('fr', 'plan', { value: plan.value })}${plan.message ? ` (« ${plan.message} »)` : ''} ; les arrêts ne sont pas lus.`,
      );
    } else if (plan && !plan.plan && plan.value !== 'regular' && !statusFailure) {
      push(`Service status: ${plan.value}.`, `État du service : ${plan.value}.`);
    }
    if (statusFailure && this.pausedFor('status', mono) <= 0) {
      const w = why(statusFailure.failure);
      push(
        `Service status not read: ${w.en} (the departures are read all the same).`,
        `État du service non lu : ${w.fr} (les départs sont lus quand même).`,
      );
    }
    const names = this.names();
    for (const watch of config.watches) {
      const key = watchKey(watch);
      const name = {
        en: watchLabel(watch, 'en', names.get(key)),
        fr: watchLabel(watch, 'fr', names.get(key)),
      };
      const dep = this.results.get(key)?.dep ?? null;
      let text;
      if (!dep) text = { en: 'not read yet', fr: 'pas encore lu' };
      else if (dep.ok) {
        const stale = mono - dep.readMono > staleAfter;
        if (!stale) anyOk = true;
        const next = dep.next
          ? {
              en: `next in ${dep.next.minutes} min (${dep.next.label})`,
              fr: `prochain dans ${dep.next.minutes} min (${dep.next.label})`,
            }
          : { en: 'no departure within 2 h', fr: 'aucun départ dans les 2 h' };
        text = {
          en: `${next.en}, ${dep.count} departure(s) within 30 min, read ${formatTime(dep.readAt, 'en')}${stale ? ' (stale)' : ''}`,
          fr: `${next.fr}, ${dep.count} départ(s) dans les 30 min, lu ${formatTime(dep.readAt, 'fr')}${stale ? ' (périmé)' : ''}`,
        };
      } else {
        const w = why(dep.failure);
        const s = since(dep, staleAfter);
        text = { en: `${w.en}${s.en}`, fr: `${w.fr}${s.fr}` };
      }
      push(`${name.en}: ${text.en}.`, `${name.fr} : ${text.fr}.`);
    }
    if (config.advisories) {
      const r = this.advisoriesResult;
      let text;
      if (!r) text = { en: 'not read yet', fr: 'pas encore lus' };
      else if (r.ok) {
        const stale = mono - r.readMono > advisoriesStale;
        if (!stale && config.watches.length === 0) anyOk = true;
        const other = r.dropped
          ? {
              en: ` (${r.dropped} of another category left out)`,
              fr: ` (${r.dropped} d'une autre catégorie écarté(s))`,
            }
          : { en: '', fr: '' };
        text = {
          en: `${r.count} in effect${other.en}, read ${formatTime(r.readAt, 'en')}${stale ? ' (stale)' : ''}`,
          fr: `${r.count} en cours${other.fr}, lus ${formatTime(r.readAt, 'fr')}${stale ? ' (périmés)' : ''}`,
        };
      } else {
        const w = why(r.failure);
        const s = since(r, advisoriesStale);
        text = { en: `${w.en}${s.en}`, fr: `${w.fr}${s.fr}` };
      }
      push(`Service advisories: ${text.en}.`, `Avis de service : ${text.fr}.`);
    }
    // Devices no longer in the configuration: never updated again.
    const current = new Set(config.watches.map((w) => watchIds(this.gladys, w).device));
    if (config.advisories) current.add(networkIds(this.gladys).device);
    const old = (this.gladys.devices ?? []).filter(
      (d) => isOwnDevice(this.gladys, d?.external_id) && !current.has(d.external_id),
    );
    if (old.length > 0) {
      const list = old.map((d) => d.name).join(', ');
      push(
        `Not updated any more (no longer in the configuration), delete in Gladys: ${list}.`,
        `Plus mis à jour (retiré de la configuration), à supprimer dans Gladys : ${list}.`,
      );
    }
    if (this.nextDueMono !== null) {
      push(
        `Next read ${formatTime(toWall(this.nextDueMono), 'en')}.`,
        `Prochaine lecture ${formatTime(toWall(this.nextDueMono), 'fr')}.`,
      );
    }
    if (config.errors.length > 0) {
      const errors = configErrors(config.errors);
      push(`Configuration: ${errors.en}.`, `Configuration : ${errors.fr}.`);
    }
    if (this.dataTells === false && this.lastAttemptMono === null) {
      push(
        '/data does not tell when the service was last read: the first read waits one minute after the start.',
        '/data ne dit pas quand le service a été lu : la première lecture attend une minute après le démarrage.',
      );
    }
    if (this.saveFailed) {
      push(
        'The state could not be written in /data: a restart may read sooner than the interval.',
        "L'état n'a pas pu être écrit dans /data : un redémarrage peut lire plus tôt que l'intervalle.",
      );
    }
    if (this.storeStatus === 'unreadable') {
      push(
        'The state file of /data is unreadable: left untouched, the integration runs from memory.',
        "Le fichier d'état de /data est illisible : laissé tel quel, l'intégration tourne en mémoire.",
      );
    }
    const message = {};
    for (const lang of LANGS) {
      message[lang] = [...lines[lang].join(' ')].slice(0, STATUS_MAX).join('');
    }
    return { connected: anyOk, message };
  }

  async updateStatus(gen) {
    const { connected, message } = this.composeStatus();
    await this.setStatus(connected, message, gen);
  }

  async setStatus(connected, message, gen) {
    if (gen !== this.gen) return;
    const key = JSON.stringify([connected, message]);
    if (key === this.lastStatus) return;
    try {
      await this.bounded(() => this.gladys.setConnectionStatus(connected, message));
      this.lastStatus = key;
    } catch (err) {
      this.logger.warn(`Status not published (${err?.name ?? 'Error'})`);
    }
  }
}

/** A failed read, keeping the time of the last success (the status says "data from then"). */
function failedResult(result, kept) {
  return {
    ok: false,
    failure: {
      kind: result.kind,
      status: result.status,
      detail: result.detail,
      until: result.until,
    },
    lastOkAt: kept?.ok ? kept.readAt : (kept?.lastOkAt ?? null),
    lastOkMono: kept?.ok ? kept.readMono : (kept?.lastOkMono ?? null),
  };
}

/** An HTTP status read back from /data, or null. */
function readStatusCode(value) {
  return Number.isInteger(value) && value >= 100 && value <= 599 ? value : null;
}

/** The flat data of the scene trigger (≤ 30 keys, texts bounded). */
export function sceneData(advisory) {
  const text = (value) => [...String(value ?? '')].slice(0, SCENE_TEXT_MAX).join('');
  return {
    advisory_id: text(advisory.id),
    priority: advisory.priority,
    title: text(advisory.title),
    body: text(advisory.body),
  };
}
