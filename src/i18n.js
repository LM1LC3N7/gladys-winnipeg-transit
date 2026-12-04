// -----------------------------------------------------------------------------
// Every text the integration writes, in English and French: the device names
// and texts (in the language of the configuration), the status and the test
// button (both languages, Gladys picks). Times are shown in Winnipeg time;
// the service's texts (stop names, destinations, advisories) stay in
// English, the only language of the API.
// -----------------------------------------------------------------------------

import { NAME_MAX, TIME_ZONE } from './constants.js';

const TEXTS = {
  en: {
    noDeparture: 'No departure in the next 2 hours',
    nextIn: ({ label, minutes }) => `next: ${label} in ${minutes} min`,
    noAdvisory: 'No service advisory',
    onlyOther: ({ count }) =>
      count === 1
        ? 'No bus advisory; 1 advisory of another category left out'
        : `No bus advisory; ${count} advisories of another category left out`,
    plan: ({ value }) =>
      `Emergency Service Plan (${value}): the service says its times may not be reliable, see winnipegtransit.com`,
    regular: 'Regular service',
    statusFeature: 'Service status',
    noNext: ({ clock }) => `No departure in the next 2 hours (read ${clock})`,
    noSecond: ({ clock }) => `No following departure (read ${clock})`,
    departsIn: ({ label, minutes, clock }) => `${label} in ${minutes} min (${clock})`,
    due: ({ label, clock }) => `${label} due (${clock})`,
    late: ({ minutes }) => `${minutes} min late`,
    scheduled: 'timetable',
    moreAdvisories: ({ count }) => (count === 1 ? '1 more advisory' : `${count} more advisories`),
    stopDefault: ({ id }) => `Winnipeg stop ${id}`,
    stopNamed: ({ id, name }) => `${id} ${name}`,
    networkName: 'Winnipeg bus advisories',
    nextFeature: 'Next departure',
    secondFeature: 'Following departure',
    departuresFeature: 'Departures (30 min)',
    summaryFeature: 'Departures',
    advisoriesFeature: 'Service advisories in effect',
    advisoryTextFeature: 'Service advisory',
  },
  fr: {
    noDeparture: 'Aucun départ dans les 2 prochaines heures',
    nextIn: ({ label, minutes }) => `prochain : ${label} dans ${minutes} min`,
    noAdvisory: 'Aucun avis de service',
    onlyOther: ({ count }) =>
      count === 1
        ? "Aucun avis pour les bus ; 1 avis d'une autre catégorie écarté"
        : `Aucun avis pour les bus ; ${count} avis d'une autre catégorie écartés`,
    plan: ({ value }) =>
      `Plan de service d'urgence (${value}) : selon le service, ses horaires peuvent être faux, voir winnipegtransit.com`,
    regular: 'Service normal',
    statusFeature: 'État du service',
    noNext: ({ clock }) => `Aucun départ dans les 2 prochaines heures (lu à ${clock})`,
    noSecond: ({ clock }) => `Aucun départ suivant (lu à ${clock})`,
    departsIn: ({ label, minutes, clock }) => `${label} dans ${minutes} min (${clock})`,
    due: ({ label, clock }) => `${label} à l'approche (${clock})`,
    late: ({ minutes }) => `${minutes} min de retard`,
    scheduled: 'horaire théorique',
    moreAdvisories: ({ count }) => (count === 1 ? '1 autre avis' : `${count} autres avis`),
    stopDefault: ({ id }) => `Arrêt Winnipeg ${id}`,
    stopNamed: ({ id, name }) => `${id} ${name}`,
    networkName: 'Avis bus Winnipeg',
    nextFeature: 'Prochain départ',
    secondFeature: 'Départ suivant',
    departuresFeature: 'Départs (30 min)',
    summaryFeature: 'Départs',
    advisoriesFeature: 'Avis de service en cours',
    advisoryTextFeature: 'Avis de service',
  },
};

export function t(language, key, params = {}) {
  const text = (TEXTS[language] ?? TEXTS.en)[key];
  return typeof text === 'function' ? text(params) : text;
}

function parts(ms) {
  return Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: TIME_ZONE,
      month: 'numeric',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(new Date(ms))
      .map((p) => [p.type, p.value]),
  );
}

/** The hour and minute in Winnipeg time, `"02:05"` (texts). */
export function formatClock(ms) {
  if (!Number.isFinite(ms)) return '?';
  const p = parts(ms);
  return `${p.hour}:${p.minute}`;
}

const MONTHS = {
  en: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
  fr: [
    'janv.',
    'févr.',
    'mars',
    'avr.',
    'mai',
    'juin',
    'juil.',
    'août',
    'sept.',
    'oct.',
    'nov.',
    'déc.',
  ],
};

/** A time in Winnipeg time: "Dec 4, 14:05 CT" / "4 déc., 14 h 05 (heure de Winnipeg)". */
export function formatTime(ms, language) {
  if (!Number.isFinite(ms)) return '?';
  const p = parts(ms);
  const month = Number(p.month);
  if (language === 'fr') {
    return `${Number(p.day)} ${MONTHS.fr[month - 1]}, ${p.hour} h ${p.minute} (heure de Winnipeg)`;
  }
  return `${MONTHS.en[month - 1]} ${Number(p.day)}, ${p.hour}:${p.minute} CT`;
}

const ERRORS = {
  stop_invalid: {
    en: 'is not a stop number (five digits, e.g. 10064)',
    fr: "n'est pas un numéro d'arrêt (cinq chiffres, ex. 10064)",
  },
  routes_invalid: {
    en: 'holds an invalid route (letters and digits only, comma separated, e.g. 11, BLUE, D19)',
    fr: 'contient une ligne invalide (lettres et chiffres seulement, séparées par des virgules, ex. 11, BLUE, D19)',
  },
  routes_too_many: { en: 'names more than 8 routes', fr: 'nomme plus de 8 lignes' },
  name_invalid: {
    en: 'is invalid (30 characters at most, no control character)',
    fr: 'est invalide (30 caractères au plus, sans caractère de contrôle)',
  },
  refresh: {
    en: 'must be a whole number of seconds between 60 and 900 (60 used)',
    fr: 'doit être un nombre entier de secondes entre 60 et 900 (60 utilisé)',
  },
  key_invalid: {
    en: 'is not an API key of the service (letters, digits, - and _ only): not used',
    fr: "n'est pas une clé d'API du service (lettres, chiffres, - et _ seulement) : non utilisée",
  },
};

/** "Field stop1_number is ..." in both languages. */
export function configErrors(errors) {
  const line = (lang) =>
    errors
      .map(
        (e) =>
          `${lang === 'fr' ? 'Le champ' : 'Field'} ${e.field} ${ERRORS[e.code]?.[lang] ?? e.code}`,
      )
      .join('; ');
  return { en: line('en'), fr: line('fr') };
}

const FAILURES = {
  network: { en: 'the service could not be reached', fr: 'service injoignable' },
  timeout: { en: 'the service did not answer in time', fr: "le service n'a pas répondu à temps" },
  rate: { en: 'the service asked to slow down (429)', fr: 'le service demande de ralentir (429)' },
  server: { en: 'server error of the service', fr: 'erreur du serveur du service' },
  http: { en: 'unexpected answer from the service', fr: 'réponse inattendue du service' },
  not_found: { en: 'unexpected answer from the service', fr: 'réponse inattendue du service' },
  format: { en: 'answer not readable', fr: 'réponse illisible' },
  too_big: { en: 'answer too large', fr: 'réponse trop grande' },
  unreadable: {
    en: 'the service sends items that cannot be read (its format may have changed), nothing published',
    fr: 'le service envoie des éléments illisibles (son format a peut-être changé), rien publié',
  },
  no_date: {
    en: 'the answer carries no usable time, nothing published',
    fr: "la réponse n'a pas d'heure utilisable, rien publié",
  },
  stale: {
    en: 'the time inside the answer is far from its date (an old copy, or an out-of-date time zone database on this machine), nothing published',
    fr: "l'heure dans la réponse est loin de sa date (une vieille copie, ou une base de fuseaux horaires périmée sur cette machine), rien publié",
  },
  clock: {
    en: 'the time of the answer differs from the clock of this machine (set the clock of the machine, or a cache serves an old answer): nothing published',
    fr: "l'heure de la réponse diffère de l'horloge de cette machine (réglez l'horloge de la machine, ou un cache sert une vieille réponse) : rien publié",
  },
  stop_missing: {
    en: 'the service does not know this stop number: check it (asked again in 30 min)',
    fr: "le service ne connaît pas ce numéro d'arrêt : vérifiez-le (redemandé dans 30 min)",
  },
  stop_mismatch: {
    en: 'the answer names another stop, nothing published',
    fr: 'la réponse nomme un autre arrêt, rien publié',
  },
  no_key: {
    en: 'no API key in the configuration',
    fr: "aucune clé d'API dans la configuration",
  },
  key_refused: {
    en: 'the service refused the API key ("Invalid API Key"): nothing is sent with it until the key changes or the button "Show the last read / retry the key" succeeds',
    fr: "le service a refusé la clé d'API (« Invalid API Key ») : plus rien n'est envoyé avec elle tant que la clé ne change pas ou que le bouton « Voir la dernière lecture / réessayer la clé » ne réussit pas",
  },
  paused: { en: 'not read (pause)', fr: 'non lu (pause)' },
  plan: {
    en: 'Emergency Service Plan in effect: the service says its times may not be reliable, not read (see winnipegtransit.com)',
    fr: "plan de service d'urgence en vigueur : selon le service, ses horaires peuvent être faux, non lu (voir winnipegtransit.com)",
  },
};

export function failure(kind, status, lang) {
  const text = FAILURES[kind]?.[lang] ?? FAILURES.http[lang];
  const full =
    status && ['http', 'server', 'not_found'].includes(kind) ? `${text} (HTTP ${status})` : text;
  return full.charAt(0).toUpperCase() + full.slice(1);
}

/** The bilingual messages of the status and the test button. */
export const M = {
  starting: {
    en: 'Starting: the first read of the service comes shortly.',
    fr: 'Démarrage : la première lecture du service arrive sous peu.',
  },
  configRetry: ({ seconds }) => ({
    en: `The configuration could not be read from Gladys; next try in ${seconds} s.`,
    fr: `La configuration n'a pas pu être lue dans Gladys ; nouvel essai dans ${seconds} s.`,
  }),
  noWatch: {
    en: 'No valid stop and no advisories: fill in a stop number (e.g. 10064), or tick the service advisories.',
    fr: "Aucun arrêt valide et pas d'avis : renseignez un numéro d'arrêt (ex. 10064), ou cochez les avis de service.",
  },
  busy: {
    en: 'A read is in progress: press again in a few seconds.',
    fr: 'Une lecture est en cours : appuyez de nouveau dans quelques secondes.',
  },
};

const bound = (text, max) => {
  const chars = [...text];
  return chars.length <= max ? text : `${chars.slice(0, max - 1).join('')}…`;
};

/**
 * The device name, 30 characters at most: the name typed, else the stop
 * number and the service's name of the stop, else the number alone.
 */
export function watchLabel(watch, language, name = null) {
  if (watch.name) return bound(watch.name, NAME_MAX);
  if (name) return bound(t(language, 'stopNamed', { id: watch.id, name }), NAME_MAX);
  return t(language, 'stopDefault', { id: watch.id });
}
