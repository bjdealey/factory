// @ts-check
// What a script can tell about a product's name: how it is built, and who uses it already. What it means, how it
// sounds and whether it fits is for the name judge (agents/name-judge.md).
//
// A lookup that got no proper answer is always `unknown`, never "free": a wrong all-clear is the one mistake that
// costs the owner a rename.

/** The most names for one run, which then ends within a command's two minutes. */
export const MAX_NAMES = 8;
/** Both stores refuse a longer title. */
const STORE_TITLE = 30;
/** An app with this many ratings is one that people know. */
const KNOWN_APP = 1000;
/** A repo with this many stars is software that developers know. */
const KNOWN_REPO = 1000;

/** @typedef {{ status: number, json: any }} Answer */
/** Fetches JSON, or throws. @typedef {(url: string) => Promise<Answer>} Get */
/** @typedef {{ id: number, title: string, seller: string, kind: string, ratings: number, country: string, url: string, match: 'same' | 'close' }} App */
/** @typedef {{ state: 'same' | 'close' | 'none-found' | 'unknown', apps: App[] }} AppStore */
/** @typedef {'registered' | 'not-registered' | 'unknown'} Domain */
/** @typedef {{ state: 'same' | 'none-found' | 'unknown', repos: { name: string, stars: number }[] }} Repos */

/** Letters and digits alone, without accents. @param {string} text */
const plain = (text) =>
  text
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, '');

/** The repo name that a title gives: lowercase words joined by hyphens. @param {string} title */
export const slugOf = (title) =>
  title
    .normalize('NFKD')
    .replace(/[\u0300-\u036f'’]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');

/** The name in a store's title, without the line that says what it does: "Tally: Count Things" is "Tally". @param {string} title */
const brandOf = (title) => title.split(/\s*[:|–—•]\s*|\s+-\s+/)[0] ?? title;

/** Roughly how a name sounds in English: names that are said alike get the same key. @param {string} name */
function soundOf(name) {
  return plain(name)
    .replace(/ph/g, 'f')
    .replace(/ck|q/g, 'k')
    .replace(/c(?=[eiy])/g, 's')
    .replace(/c(?!h)/g, 'k')
    .replace(/x/g, 'ks')
    .replace(/z/g, 's')
    .replace(/ee|ea|ie|y/g, 'i')
    .replace(/oo|ou/g, 'u')
    .replace(/(.)\1+/g, '$1');
}

/** Whether one letter added, left out or changed makes one of the other. @param {string} a @param {string} b */
function oneApart(a, b) {
  if (Math.abs(a.length - b.length) > 1) return false;
  let start = 0;
  while (start < a.length && a[start] === b[start]) start += 1;
  let end = 0;
  const most = Math.min(a.length, b.length) - start;
  while (end < most && a.at(-1 - end) === b.at(-1 - end)) end += 1;
  return Math.max(a.length, b.length) - start - end <= 1;
}

/**
 * Whether two names would be taken for each other: `same` when only case, spaces or signs differ, `close` when they
 * sound alike or, from five letters, are one letter apart.
 * @param {string} a
 * @param {string} b
 * @returns {'same' | 'close' | null}
 */
export function compareNames(a, b) {
  const [x, y] = [plain(a), plain(b)];
  if (!x || !y) return null;
  if (x === y) return 'same';
  if (soundOf(a) === soundOf(b)) return 'close';
  return Math.min(x.length, y.length) >= 5 && oneApart(x, y) ? 'close' : null;
}

const FILLER_WORDS = new Set(
  'ai app apps hub lab labs pro tech go get my try the smart easy super'.split(' '),
);
const FILLER_ENDING = /(?:[a-z]{2}ify|[a-z]{3}ly|[a-z]{3}io|[a-z]{3}ster)$/;
// A vowel left out on purpose, as in Flickr, or a letter put in for its look: who hears the name can't write it.
const RESPELT = /[bcdfgkmnptvz]r$|xx|q(?!u)/;
const CRUDE = (
  'anal anus arse ass bollock boob bugger butt cock crap cum cunt dick dildo fag fuck hitler jizz kkk milf nazi nigg ' +
  'penis piss poo porn pube rape scat semen sex shit shag slag slut spaz tit turd twat vagina wank whore'
).split(' ');

/**
 * What is wrong with how a name is built. `out` rules it out, `warnings` are for the judge to weigh.
 * @param {string} title
 * @param {string} platform web, mobile or extension
 * @returns {{ out: string[], warnings: string[] }}
 */
export function shapeOf(title, platform) {
  /** @type {string[]} */
  const out = [];
  /** @type {string[]} */
  const warnings = [];
  const words = title
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  const joined = words.join('');
  if (!/[a-z]/.test(joined)) return { out: ['it has no letter that an address can use'], warnings };
  if (platform === 'mobile' && title.length > STORE_TITLE)
    out.push(`a store's title is at most ${STORE_TITLE} characters, and this has ${title.length}`);
  if (words.length > 3) out.push('it is a phrase, not a name: more than three words');
  if (/[^a-z ]/i.test(title.normalize('NFKD').replace(/[\u0300-\u036f]/g, '')))
    warnings.push('a digit or a sign in it has to be explained each time it is said');
  if (joined.length < 4)
    warnings.push('under four letters: hard to find in a search, and rarely free');
  if (joined.length > 12)
    warnings.push(`long: ${joined.length} letters, and it is cut off under an icon`);
  if (/[^aeiouy\d]{5}/.test(joined) || words.some((word) => !/[aeiouy\d]/.test(word)))
    warnings.push('hard to say: too many consonants together, or a word without a vowel');
  for (const word of words) {
    if (words.length > 1 && FILLER_WORDS.has(word))
      warnings.push(`"${word}" adds nothing of its own`);
    if (FILLER_ENDING.test(word)) warnings.push(`"${word}" may have a worn startup ending`);
    if (RESPELT.test(word)) warnings.push(`"${word}" may not be written as it is heard`);
  }
  for (const crude of CRUDE) {
    if (words.includes(crude)) out.push(`"${crude}" is crude or offensive`);
    else if (joined.includes(crude))
      warnings.push(`"${crude}" can be read in it, as in an address`);
  }
  const initials = words.map((word) => word[0]).join('');
  if (words.length === 3 && CRUDE.includes(initials))
    warnings.push(`its initials are "${initials}"`);
  return { out, warnings };
}

/**
 * Asks Apple's search, in each country's store.
 * @param {string} name
 * @param {string[]} countries
 * @param {Get} get
 * @returns {Promise<AppStore>}
 */
export async function appStore(name, countries, get) {
  /** @type {App[]} */
  const apps = [];
  let missing = false;
  for (const country of countries) {
    const query = new URLSearchParams({ term: name, entity: 'software', country, limit: '50' });
    const answer = await get(`https://itunes.apple.com/search?${query}`).catch(() => null);
    if (answer?.status !== 200 || !Array.isArray(answer.json?.results)) {
      missing = true;
      continue;
    }
    for (const app of answer.json.results) {
      const title = String(app.trackName ?? '');
      const match = compareNames(name, title) ?? compareNames(name, brandOf(title));
      if (!match) continue;
      // The same app in another country's store: its ratings there are others.
      const listed = apps.find((known) => known.id === app.trackId);
      if (listed) {
        listed.ratings = Math.max(listed.ratings, Number(app.userRatingCount) || 0);
        continue;
      }
      apps.push({
        id: app.trackId,
        title,
        seller: String(app.sellerName ?? ''),
        kind: String(app.primaryGenreName ?? 'kind not given'),
        ratings: Number(app.userRatingCount) || 0,
        country,
        url: String(app.trackViewUrl ?? ''),
        match,
      });
    }
  }
  apps.sort(
    (a, b) => Number(b.match === 'same') - Number(a.match === 'same') || b.ratings - a.ratings,
  );
  const state = apps[0]?.match ?? (missing || !countries.length ? 'unknown' : 'none-found');
  return { state, apps: apps.slice(0, 5) };
}

// Each registry's own lookup, with a domain that is certainly registered there.
const REGISTRIES = [
  { ending: 'com', base: 'https://rdap.verisign.com/com/v1/domain/', known: 'google.com' },
  { ending: 'app', base: 'https://pubapi.registry.google/rdap/domain/', known: 'web.app' },
  { ending: 'dev', base: 'https://pubapi.registry.google/rdap/domain/', known: 'web.dev' },
];

/**
 * Whether domains are registered. A registry first has to find a domain that certainly is, since a lookup that has
 * moved, or a proxy, also answers "not found".
 * @param {Get} get
 * @returns {(name: string) => Promise<Record<string, Domain>>}
 */
export function domainLookup(get) {
  /** @type {Map<string, Promise<boolean>>} */
  const working = new Map();
  /** @param {string} url @returns {Promise<Domain>} */
  const ask = async (url) => {
    const answer = await get(url).catch(() => null);
    if (answer?.status === 200 && answer.json?.objectClassName === 'domain') return 'registered';
    return answer?.status === 404 ? 'not-registered' : 'unknown';
  };
  return async (name) => {
    const label = slugOf(name).replaceAll('-', '');
    /** @type {Record<string, Domain>} */
    const found = {};
    for (const { ending, base, known } of REGISTRIES) {
      const works =
        working.get(ending) ?? ask(base + known).then((state) => state === 'registered');
      working.set(ending, works);
      for (const domain of ending === 'com'
        ? [`${label}.com`, `get${label}.com`]
        : [`${label}.${ending}`])
        found[domain] = (await works) ? await ask(base + domain) : 'unknown';
    }
    return found;
  };
}

/**
 * Asks GitHub for software that developers know by this name.
 * @param {string} name
 * @param {Get} get
 * @returns {Promise<Repos>}
 */
export async function knownRepos(name, get) {
  const query = new URLSearchParams({
    q: `${slugOf(name)} in:name`,
    sort: 'stars',
    per_page: '20',
  });
  const answer = await get(`https://api.github.com/search/repositories?${query}`).catch(() => null);
  if (answer?.status !== 200 || !Array.isArray(answer.json?.items))
    return { state: 'unknown', repos: [] };
  const repos = answer.json.items
    .filter(
      (/** @type {any} */ repo) =>
        repo.stargazers_count >= KNOWN_REPO && compareNames(name, String(repo.name)) === 'same',
    )
    .map((/** @type {any} */ repo) => ({
      name: String(repo.full_name),
      stars: Number(repo.stargazers_count),
    }));
  return { state: repos.length ? 'same' : 'none-found', repos };
}

/** @param {App} app */
const described = ({ title, seller, kind, ratings }) =>
  `"${title}" by ${seller} (${kind}, ${ratings} ratings)`;

/**
 * Checks names one after the other. Without `get`, only how they are built.
 * @param {string[]} names
 * @param {{ platform: string, countries: string[], get?: Get }} options
 */
export async function checkNames(names, { platform, countries, get }) {
  const domainsOf = get && domainLookup(get);
  const results = [];
  for (const name of names) {
    const { out, warnings } = shapeOf(name, platform);
    /** @type {AppStore} */
    const store = get ? await appStore(name, countries, get) : { state: 'unknown', apps: [] };
    const domains = domainsOf ? await domainsOf(name) : {};
    /** @type {Repos} */
    const github = get ? await knownRepos(name, get) : { state: 'unknown', repos: [] };
    const known = store.apps.find((app) => app.match === 'same' && app.ratings >= KNOWN_APP);
    // Apple refuses only the whole title. Another app with this name before its colon is no bar by itself: most real
    // words have one, which nobody uses. It is one when it does the same, which the skill decides by its title and kind.
    const whole =
      platform === 'mobile' && store.apps.find((app) => compareNames(name, app.title) === 'same');
    if (known) out.push(`a well-known app has this name: ${described(known)}`);
    else if (whole) out.push(`the App Store takes each title once: ${described(whole)}`);
    for (const app of store.apps)
      if (app !== known && (known || app !== whole))
        warnings.push(
          `${app.match === 'same' ? 'has this name' : 'has one like it'}: ${described(app)}`,
        );
    for (const repo of github.repos)
      warnings.push(`${repo.name} on GitHub has ${repo.stars} stars`);
    const unknown = [
      ...(store.state === 'unknown' ? ['App Store'] : []),
      ...(!get || Object.values(domains).includes('unknown') ? ['domains'] : []),
      ...(github.state === 'unknown' ? ['GitHub'] : []),
    ];
    results.push({
      name,
      slug: slugOf(name),
      out,
      warnings,
      appStore: store,
      domains,
      github,
      unknown,
    });
  }
  return results;
}
