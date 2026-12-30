// @ts-check
// Stands in for the EAS CLI (28.5.0) in release-mobile.test.mjs: the commands release.yml uses, with
// the JSON fields it reads, as that version's source prints them. $RUNNER_TEMP/eas.json is Expo:
// {who, project, builds, submissions, calls, next, fail: {'<command> <store>': text}, failOnce,
//  build: {<store>: <status>}, submit: {<store>: <status or {message}>}, slow, lose, twice, stuck,
//  track}.
// Like the CLI, it asks the product's "expo" for the app's config before anything else, and runs
// app.config itself when there is none.
// Every item needs one more look before it has its final status.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const file = join(String(process.env.RUNNER_TEMP), 'eas.json');
// The workflow asks about both stores at once: one stand-in at a time may change the file.
const lock = `${file}.lock`;
for (;;) {
  try {
    mkdirSync(lock);
    break;
  } catch {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
  }
}
process.on('exit', () => rmdirSync(lock));
const expo = JSON.parse(readFileSync(file, 'utf8'));
const args = process.argv.slice(2);
const [command] = args;
/** @param {string} name */
const option = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const store = option('--platform') ?? '';
const token = process.env.EXPO_TOKEN ?? '';
expo.calls.push({ args, token, github: Boolean(process.env.GH_TOKEN) });

/** @param {unknown} out @param {number} [code] */
function end(out, code = 0) {
  writeFileSync(file, JSON.stringify(expo));
  if (out !== undefined) console.log(typeof out === 'string' ? out : JSON.stringify(out, null, 2));
  process.exit(code);
}
/** @param {string} text */
function fail(text) {
  // A warning about something else, the reason, the request's id, and the line every failure ends with.
  const last = command === 'project:info' ? 'GraphQL request' : `${command} command`;
  console.error(
    'Your app uses Expo Go, which is not recommended. This must change, or it may fail.',
  );
  console.error(`\u001b[31m${text}\nRequest ID: req-1\u001b[39m\n    Error: ${last} failed.`);
  end(undefined, 1);
}

const app = { id: 'app', slug: 'demo', ownerAccount: { id: 'acc', name: 'octo' } };
const wrong = expo.fail?.[`${command} ${store}`.trim()];
if (wrong) fail(wrong);
if (expo.failOnce?.[command] > 0) {
  expo.failOnce[command] -= 1;
  fail('Error: request to Expo failed');
}

// The product's own packages, which it would run.
const own = createRequire(join(process.cwd(), 'x.js'));
/** @param {string} name */
const installed = (name) => {
  try {
    return own.resolve(name);
  } catch {
    return '';
  }
};
if (command !== 'whoami') {
  const cli = installed('./node_modules/expo/bin/cli');
  if (cli) {
    for (const type of [[], ['--type', 'public'], ['--type', 'introspect']])
      JSON.parse(
        execFileSync(process.execPath, [cli, 'config', '--json', ...type], { encoding: 'utf8' }),
      );
  } else if (existsSync('app.config.cjs')) own('./app.config.cjs');
  const metro = installed('metro-config');
  if (metro) own(metro);
}

/** What the CLI reads before it does anything. */
const settings = () => JSON.parse(readFileSync('eas.json', 'utf8'));
/** @param {any} item @param {any} final */
function progress(item, final) {
  item.looks += 1;
  if (expo.slow || expo.stuck === item.id[0] || item.looks < 2)
    return { ...item, status: 'IN_PROGRESS' };
  if (item.over) return { ...item, ...item.over };
  const status = typeof final === 'object' ? 'ERRORED' : (final ?? 'FINISHED');
  const error = typeof final === 'object' ? { errorCode: 'SUBMISSION', ...final } : undefined;
  // It stays what it came to, whatever a later try comes to.
  item.over = { status, ...(error && { error }) };
  return { ...item, ...item.over };
}

if (command === 'whoami') {
  if (expo.who === 'signed-in') end({ status: 'signed-in', actor: { id: 'u' }, accounts: [] });
  end({ status: expo.who }, 1);
} else if (command === 'project:info') {
  if (!expo.project) fail('Entity not authorized: AppEntity');
  end('fullName  @octo/demo\nID        p');
} else if (command === 'build') {
  if (!args.includes('--non-interactive') || !args.includes('--json')) fail('would ask');
  const profile = settings().build[String(option('--profile'))];
  const number = String(expo.next++);
  const about = { app, message: option('--message'), appBuildVersion: number };
  const build = { id: `b${number}`, platform: store.toUpperCase(), ...about };
  expo.builds.push({ ...build, profile, looks: 0 });
  end([{ ...build, status: 'NEW' }]);
} else if (command === 'build:list') {
  if (!args.includes('--non-interactive') || !args.includes('--json')) fail('would ask');
  if (option('--build-profile') !== 'production') fail('not the profile that release.yml builds');
  const mine = expo.builds.filter((/** @type {any} */ b) => b.platform === store.toUpperCase());
  end(mine.map((/** @type {any} */ b) => progress(b, expo.build?.[store])).toReversed());
} else if (command === 'build:view') {
  const build = expo.builds.find((/** @type {any} */ b) => b.id === args[1]);
  const seen = progress(build, expo.build?.[build.platform.toLowerCase()]);
  end(seen);
} else if (command === 'submit') {
  if (!args.includes('--non-interactive')) fail('would ask');
  const profile = settings().submit[String(option('--profile'))];
  if (store === 'ios' && !profile.ios?.ascAppId) fail('Set ascAppId in the submit profile');
  const id = `s${expo.submissions.length + 1}`;
  expo.submissions.push({
    ...{ id, platform: store.toUpperCase(), app, looks: 0 },
    submittedBuild: { id: option('--id') },
    ...(store === 'android'
      ? { androidConfig: { track: expo.track ?? profile.android.track.toUpperCase() } }
      : {}),
    ...(store === 'ios' ? { iosConfig: { ascAppIdentifier: profile.ios.ascAppId } } : {}),
  });
  if (expo.lose) fail('Error: request to Expo failed');
  end('✔ Submitted your app');
} else if (command === 'submit:list') {
  const mine = expo.submissions.filter(
    (/** @type {any} */ s) => s.platform === store.toUpperCase(),
  );
  const seen = mine.map((/** @type {any} */ s) => progress(s, expo.submit?.[store]));
  // The same build once more, newest first, which the store refuses.
  if (expo.twice && seen[0])
    seen.unshift({
      ...seen[0],
      id: 'twice',
      status: 'ERRORED',
      error: { message: 'used already' },
    });
  end(seen);
} else fail(`not expected: ${args.join(' ')}`);
