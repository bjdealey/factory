// @ts-check
// A product's name: how it's built, who uses it already, and that a lookup without an answer never reads as "free".
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  appStore,
  checkNames,
  compareNames,
  domainLookup,
  knownRepos,
  shapeOf,
  slugOf,
} from '../../plugins/factory/scripts/lib/name-check.mjs';

const SCRIPT = fileURLToPath(
  new URL('../../plugins/factory/scripts/name-check.mjs', import.meta.url),
);

/** @param {string} trackName @param {number} userRatingCount */
const app = (trackName, userRatingCount = 0) => ({
  trackId: trackName.length,
  primaryGenreName: 'Food & Drink',
  trackName,
  userRatingCount,
  sellerName: 'Example Ltd',
  trackViewUrl: `https://apps.example/${encodeURIComponent(trackName)}`,
});
/** @param {object[]} results */
const store = (results) => async () => ({ status: 200, json: { results } });
const refused = async () => ({ status: 403, json: null });
const offline = async () => {
  throw new Error('offline');
};

/** A registry that knows these domains. @param {string[]} registered */
const registry = (registered) => async (/** @type {string} */ url) =>
  registered.includes(url.split('/').at(-1) ?? '')
    ? { status: 200, json: { objectClassName: 'domain' } }
    : { status: 404, json: null };
const KNOWN = ['google.com', 'web.app', 'web.dev'];

describe('comparing names', () => {
  it('sees through case, spaces, accents, respelling and one letter', () => {
    assert.equal(compareNames('Pen Pal', 'penpal'), 'same');
    assert.equal(compareNames('Café', 'cafe'), 'same');
    for (const [a, b] of [
      ['Flicker', 'Fliker'],
      ['Kwik', 'Kwick'],
      ['Foto', 'Photo'],
      ['Monzo', 'Mondo'],
      ['Larder', 'Ladder'],
      ['Larder', 'Larders'],
    ])
      assert.equal(compareNames(a, b), 'close', `${a} ${b}`);
  });

  it('keeps apart what is apart, and short words that differ', () => {
    for (const [a, b] of [
      ['Larder', 'Pantry'],
      ['Calm', 'Palm'],
      ['Notion', 'Motionless'],
      ['', ''],
    ])
      assert.equal(compareNames(a, b), null, `${a} ${b}`);
  });

  it('makes a repo name', () => {
    assert.equal(slugOf("  Pokémon's Den! "), 'pokemons-den');
    assert.equal(slugOf('Crisper'), 'crisper');
  });
});

describe('how a name is built', () => {
  it('rules out what cannot be a name', () => {
    assert.match(shapeOf('書棚', 'web').out[0] ?? '', /no letter/);
    assert.match(shapeOf('What Shall We Cook', 'web').out[0] ?? '', /a phrase/);
    assert.match(shapeOf('Shag', 'web').out[0] ?? '', /crude/);
    const long = 'Extraordinarily Considerate Larder';
    assert.match(shapeOf(long, 'mobile').out[0] ?? '', /at most 30/);
    assert.deepEqual(shapeOf(long, 'web').out, []);
  });

  it('warns of what the judge has to weigh', () => {
    const warned = (/** @type {string} */ name) => shapeOf(name, 'web').warnings.join('\n');
    assert.match(warned('Pen Island'), /"penis" can be read in it/);
    assert.match(warned('Cook AI'), /"ai" adds nothing/);
    assert.match(warned('Fridgify'), /worn startup ending/);
    assert.match(warned('Flickr'), /written as it is heard/);
    assert.match(warned('Brrgthk'), /hard to say/);
    assert.match(warned('Cook2'), /a digit or a sign/);
    assert.match(warned('Odd'), /under four letters/);
    for (const good of ['Strava', 'Crisper', 'Trello', 'BlackBerry', 'Kodak', 'Pizza Night'])
      assert.deepEqual(shapeOf(good, 'mobile'), { out: [], warnings: [] }, good);
  });
});

describe('the App Store', () => {
  it('finds the name before a line that says what the app does, the best known first', async () => {
    const results = [
      app('Ladder', 9000),
      app('Larder - Recipes', 12),
      app('Larder: Cook It', 5210),
      app('Other'),
    ];
    const found = await appStore('Larder', ['gb', 'us'], store(results));
    assert.equal(found.state, 'same');
    assert.deepEqual(
      found.apps.map((a) => [a.title, a.match, a.country]),
      [
        ['Larder: Cook It', 'same', 'gb'],
        ['Larder - Recipes', 'same', 'gb'],
        ['Ladder', 'close', 'gb'],
      ],
    );
  });

  it('lists an app once, with the ratings of the country where it has the most', async () => {
    const get = (/** @type {string} */ url) =>
      store([app('Larder', url.includes('country=us') ? 70 : 2)])();
    const { apps } = await appStore('Larder', ['gb', 'us'], get);
    assert.deepEqual(
      apps.map((a) => a.ratings),
      [70],
    );
  });

  it('says none found only when every country answered', async () => {
    assert.equal((await appStore('Larder', ['gb', 'us'], store([]))).state, 'none-found');
    for (const get of [refused, offline, async () => ({ status: 200, json: { error: 'x' } })])
      assert.equal((await appStore('Larder', ['gb'], get)).state, 'unknown');
    const onlyGb = (/** @type {string} */ url) =>
      url.includes('country=gb') ? store([])() : refused();
    assert.equal((await appStore('Larder', ['gb', 'us'], onlyGb)).state, 'unknown');
  });
});

describe('domains', () => {
  it('tells registered from not registered', async () => {
    const found = await domainLookup(registry([...KNOWN, 'penpal.com']))('Pen Pal');
    assert.deepEqual(found, {
      'penpal.com': 'registered',
      'getpenpal.com': 'not-registered',
      'penpal.app': 'not-registered',
      'penpal.dev': 'not-registered',
    });
  });

  it('believes no "not found" from a lookup that does not find a domain that exists', async () => {
    for (const get of [registry([]), refused, offline])
      assert.deepEqual(
        new Set(Object.values(await domainLookup(get)('Larder'))),
        new Set(['unknown']),
      );
  });
});

describe('GitHub', () => {
  const repos = [
    { name: 'larder', full_name: 'a/larder', stargazers_count: 4000 },
    { name: 'larder', full_name: 'b/larder', stargazers_count: 3 },
    { name: 'larder-tools', full_name: 'c/larder-tools', stargazers_count: 9000 },
  ];
  it('names only well-known software of exactly that name', async () => {
    const found = await knownRepos('Larder', async () => ({ status: 200, json: { items: repos } }));
    assert.deepEqual(found, { state: 'same', repos: [{ name: 'a/larder', stars: 4000 }] });
    assert.equal((await knownRepos('Larder', refused)).state, 'unknown');
  });
});

describe('a whole check', () => {
  const answers = (/** @type {number} */ ratings) => async (/** @type {string} */ url) => {
    if (url.includes('itunes')) return store([app('Larder', ratings)])();
    if (url.includes('api.github.com')) return { status: 200, json: { items: [] } };
    return registry(KNOWN)(url);
  };

  it('rules out a title that the store has for an app, and only a well-known one elsewhere', async () => {
    const check = async (/** @type {string} */ platform, /** @type {number} */ ratings) =>
      (await checkNames(['Larder'], { platform, countries: ['gb'], get: answers(ratings) }))[0];
    assert.match(
      (await check('mobile', 0))?.out[0] ?? '',
      /takes each title once: "Larder" by Example Ltd \(Food & Drink, 0 ratings\)/,
    );
    assert.match((await check('web', 5210))?.out[0] ?? '', /a well-known app.*5210 ratings/);
    const small = await check('web', 2);
    assert.deepEqual(small?.out, []);
    assert.match(small?.warnings[0] ?? '', /has this name: "Larder"/);
    assert.deepEqual(small?.unknown, []);
  });

  it("leaves an app with the name before its colon to the skill, with the app's kind", async () => {
    const get = async (/** @type {string} */ url) =>
      url.includes('itunes') ? store([app('Larder: Recipe Saver', 1)])() : answers(0)(url);
    const [found] = await checkNames(['Larder'], { platform: 'mobile', countries: ['gb'], get });
    assert.deepEqual(found?.out, []);
    assert.match(found?.warnings[0] ?? '', /has this name: "Larder: Recipe Saver".*Food & Drink/);
  });

  it('lists everything that nobody answered', async () => {
    for (const get of [undefined, offline]) {
      const [result] = await checkNames(['Larder'], { platform: 'web', countries: ['gb'], get });
      assert.deepEqual(result?.unknown, ['App Store', 'domains', 'GitHub']);
    }
  });
});

describe('name-check.mjs', () => {
  const run = (/** @type {string[]} */ ...args) =>
    spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' });

  it('prints one result for each name', () => {
    const { status, stdout } = run(
      '--names',
      'Larder, Pen Pal,Larder',
      '--platform',
      'web',
      '--offline',
    );
    assert.equal(status, 0);
    const printed = JSON.parse(stdout);
    assert.match(printed.checked, /^\d{4}-\d\d-\d\d$/);
    assert.deepEqual(
      printed.names.map((/** @type {{ slug: string }} */ n) => n.slug),
      ['larder', 'pen-pal'],
    );
  });

  it('refuses a wrong use', () => {
    const nine = 'a,b,c,d,e,f,g,h,i';
    for (const args of [
      [],
      ['--names', 'Larder'],
      ['--names', 'Larder', '--platform', 'desktop'],
      ['--names', nine, '--platform', 'web'],
      ['--names', 'Larder', '--platform', 'web', '--countries', 'UK1'],
      ['--names', 'Larder', '--platform', 'web', '--buy'],
    ]) {
      const { status, stderr } = run(...args);
      assert.equal(status, 2, args.join(' '));
      assert.match(stderr, /usage:/);
    }
  });
});
