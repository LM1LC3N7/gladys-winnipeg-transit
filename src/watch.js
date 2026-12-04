// -----------------------------------------------------------------------------
// What a watched stop sees: its departures in a stop schedule answer (its
// route filter applied, the cancelled ones left out), the minutes to wait
// counted against the time of the answer, and the texts of the devices.
// Pure functions, no clock read.
// -----------------------------------------------------------------------------

import {
  ADVISORY_TEXT_MAX,
  HORIZON,
  LATE_AFTER,
  LEAVING_GRACE,
  MINUTE,
  SUMMARY_MAX,
  WINDOW_MINUTES,
} from './constants.js';
import { formatClock, t } from './i18n.js';

function place(at, time) {
  const ahead = time - at;
  if (ahead < -LEAVING_GRACE || ahead > HORIZON) return null;
  return Math.max(0, Math.floor(ahead / MINUTE));
}

const byTime = (a, b) => a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * The departures of a watch in a schedule read at `at` (the `query-time` of
 * the answer), soonest first. A cancelled stop is no departure; a time
 * further than 3 h or more than 1 min past is dropped.
 */
export function stopDepartures(watch, read) {
  const routes = new Set(watch.routes);
  const departures = [];
  for (const d of read.departures) {
    if (routes.size > 0 && !(d.aliases ?? [d.route]).some((label) => routes.has(label))) continue;
    if (d.cancelled) continue;
    const minutes = place(read.at, d.time);
    if (minutes === null) continue;
    const lateMs = d.realtime && d.scheduled !== null ? d.time - d.scheduled : 0;
    departures.push({
      id: d.id,
      at: d.time,
      minutes,
      due: minutes === 0,
      label: d.route,
      headsign: d.headsign,
      lateMinutes: lateMs >= LATE_AFTER ? Math.floor(lateMs / MINUTE) : 0,
      scheduled: !d.realtime,
    });
  }
  return departures.sort(byTime);
}

/** The departures counted on the counter: within the next 30 minutes. */
export const countWithin = (departures) =>
  departures.filter((d) => d.minutes < WINDOW_MINUTES).length;

const bound = (text, max) => {
  const chars = [...text];
  return chars.length <= max ? text : `${chars.slice(0, max - 1).join('')}…`;
};

const groupLabel = (d) => (d.headsign ? `${d.label} → ${d.headsign}` : d.label);

/**
 * The summary text: the read time (so that a summary left behind by a
 * failed read shows its age), then the departures by route and destination:
 * `"05:14 · 11 → Glenway 3, 9 min · BLUE → Downtown 12 min"`.
 */
export function summary(departures, at, language) {
  const head = formatClock(at);
  if (departures.length === 0) return `${head} · ${t(language, 'noDeparture')}`;
  const shown = departures.filter((d) => d.minutes < WINDOW_MINUTES);
  if (shown.length === 0) {
    const first = departures[0];
    return bound(
      `${head} · ${t(language, 'nextIn', { label: groupLabel(first), minutes: first.minutes })}`,
      SUMMARY_MAX,
    );
  }
  const groups = new Map();
  for (const d of shown) {
    const key = `${d.label}\u0000${d.headsign}`;
    if (!groups.has(key)) groups.set(key, { label: groupLabel(d), minutes: [] });
    const group = groups.get(key);
    if (group.minutes.length < 3) group.minutes.push(d.minutes);
  }
  const parts = [...groups.values()].map((g) => `${g.label} ${g.minutes.join(', ')} min`);
  return bound(`${head} · ${parts.join(' · ')}`, SUMMARY_MAX);
}

/**
 * The text of the next or the following departure, with its clock time (so
 * that a text left behind by a failed read still tells the truth):
 * `"11 → Glenway in 4 min (08:09, 3 min late)"`. Without that departure:
 * `"No following departure (read 08:05)"`, never a number.
 */
export function departureText(d, at, language, which = 'next') {
  if (!d) {
    return t(language, which === 'next' ? 'noNext' : 'noSecond', { clock: formatClock(at) });
  }
  const label = groupLabel(d);
  const notes = [formatClock(d.at)];
  if (d.lateMinutes > 0) notes.push(t(language, 'late', { minutes: d.lateMinutes }));
  if (d.scheduled) notes.push(t(language, 'scheduled'));
  const clock = notes.join(', ');
  return bound(
    d.due
      ? t(language, 'due', { label, clock })
      : t(language, 'departsIn', { label, minutes: d.minutes, clock }),
    SUMMARY_MAX,
  );
}

/** The advisories sorted: the most urgent first (1 is high), then the latest update. */
export function sortAdvisories(advisories) {
  return [...advisories].sort(
    (a, b) =>
      (a.priority ?? 9) - (b.priority ?? 9) ||
      (b.updated ?? 0) - (a.updated ?? 0) ||
      (a.id < b.id ? 1 : a.id > b.id ? -1 : 0),
  );
}

/**
 * The advisory text of the device: the most urgent one, and how many more.
 * "No service advisory" only when none was left out: advisories of another
 * category are said, never hidden behind "none".
 */
export function advisoryText(advisories, language, dropped = 0) {
  if (advisories.length === 0) {
    return dropped > 0 ? t(language, 'onlyOther', { count: dropped }) : t(language, 'noAdvisory');
  }
  const [top] = sortAdvisories(advisories);
  const more =
    advisories.length > 1
      ? ` (${t(language, 'moreAdvisories', { count: advisories.length - 1 })})`
      : '';
  return bound(`${top.title}${more}`, ADVISORY_TEXT_MAX);
}
