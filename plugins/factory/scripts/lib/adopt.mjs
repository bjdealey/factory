// @ts-check
// Adding the factory to a repo that has code already (spec/interfaces.md, "scripts/adopt-repo.mjs"):
// what stands in the way, and what would be added, merged and left alone. Reads the owner's repo and
// never writes to it. Everything is worked out from `main` on GitHub, not from the checkout.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
import { GitHubUnavailableError, ghJson } from './gh.mjs';
import { GUARD_DIR } from './hooks.mjs';
import { PRODUCT_FILE, platformProblem } from './product.mjs';
import { TEMPLATES_DIR, planRender } from './templates.mjs';

export const ADOPT_BRANCH = 'factory/adopt';
/** In the message of every commit the script makes: how it knows its own branch. */
export const ADOPT_TRAILER = 'Factory-Adopt: v1';
export const ADOPT_INTENT = '.factory/adopt.intent.md';
/** The only existing files that change. */
export const MERGED = ['package.json', '.gitignore', '.gitattributes', '.prettierignore'];
/** Folders that the factory's stages write in later, so they are never wholly the owner's. */
const SHARED = ['spec', 'spec/cycles', 'spec/features', 'docs', 'docs/adr', 'tasks'];
/** Files that Define and Build make later, to try the owner's ignore rules on. */
const LATER = [
  ...['spec/SPEC.md', 'spec/cycles/v1/plan.json', 'spec/features/x.md', 'tasks/plan.md'],
  ...['docs/adr/0001-stack.md', 'packages/shared/src/feature.ts'],
];

/** @typedef {{ problem: string, fix: string }} Problem */
/** @typedef {{ kind: 'pages' | 'workflow', what: string }} Live */
/**
 * What adding the factory would do.
 * @typedef {object} Adoption
 * @property {Map<string, Buffer | string>} files  every file to write, merged ones included
 * @property {string[]} added  the new files
 * @property {Record<string, string[]>} merged  each merged file, and what was added to it
 * @property {string[]} existing  the owner's paths, for the product's settings
 * @property {Live[]} live  what may serve or run the repo now
 */
/**
 * @typedef {object} Repo
 * @property {string} root
 * @property {string} name  owner/name on GitHub
 * @property {boolean} pages  whether GitHub Pages serves it
 * @property {string} base  the commit of main on GitHub, or '' when there is none
 * @property {Map<string, string>} tree  its files: path to blob id
 * @property {(path: string) => string} read  a file of `base`, as text
 * @property {boolean} started  whether this script's own branch is on GitHub
 */

/**
 * git in the owner's repo. Never takes the index's lock, so that looking changes nothing.
 * @param {string} cwd
 * @param {string[]} args
 * @param {{ input?: string, env?: NodeJS.ProcessEnv }} [options]
 */
export function gitIn(cwd, args, { input, env = process.env } = {}) {
  const r = spawnSync('git', ['--no-optional-locks', '-c', 'core.quotePath=false', ...args], {
    ...{ cwd, env, encoding: 'utf8', windowsHide: true, maxBuffer: 256 * 1024 * 1024 },
    ...(input === undefined ? {} : { input }),
  });
  return { ok: r.status === 0, out: r.stdout ?? '', err: (r.stderr ?? '').trim() };
}

/**
 * The owner's repo as GitHub's main has it, and what about it stands in the way. Throws
 * GitHubUnavailableError when GitHub can't be read.
 * @param {string} dir
 * @param {{ intent?: string, env?: NodeJS.ProcessEnv }} options  `intent`: a path from the root
 * @returns {{ repo: Repo | null, problems: Problem[] }}
 */
export function lookAt(dir, { intent = ADOPT_INTENT, env = process.env }) {
  /** @type {Problem[]} */
  const problems = [];
  const no = (/** @type {string} */ problem, /** @type {string} */ fix) =>
    void problems.push({ problem, fix });
  const top = gitIn(dir, ['rev-parse', '--show-toplevel'], { env });
  if (!top.ok) {
    no("this folder isn't a git repo", 'run this in a clone of the repo to convert');
    return { repo: null, problems };
  }
  const root = top.out.trim();
  const git = (/** @type {string[]} */ ...args) => gitIn(root, args, { env });

  const changed = git('status', '--porcelain', '-z', '--untracked-files=all')
    .out.split('\0')
    .filter((line) => line && line.slice(3) !== intent && line.slice(3) !== ADOPT_INTENT);
  if (changed.length)
    no(
      `there is uncommitted work here (${some(changed.map((line) => line.slice(3)))})`,
      'commit it and get it onto main, or put it aside with "git stash -u"',
    );
  const head = git('rev-parse', '--verify', '--quiet', 'HEAD^{commit}');
  if (!head.ok) no('the repo has no commit yet', 'commit its files on main and push them');
  if (!git('remote', 'get-url', 'origin').ok) {
    no("the repo isn't on GitHub: it has no remote called origin", 'push it to a repo on GitHub');
    return { repo: null, problems };
  }

  // A path that `gh api` takes has the repo in it. `repo view` finds it from origin.
  const { nameWithOwner: name } = ghJson(['repo', 'view', '--json', 'nameWithOwner'], {
    ...{ cwd: root, env },
  });
  const onGitHub = ghJson(['api', `repos/${name}`], { cwd: root, env });
  const refs = git('ls-remote', '--heads', 'origin');
  if (!refs.ok)
    throw new GitHubUnavailableError(`origin can't be read: ${refs.err.split('\n')[0]}`);
  const heads = new Map(
    refs.out
      .split('\n')
      .filter(Boolean)
      .map((line) => {
        const [sha, ref] = line.split('\t');
        return [ref.replace('refs/heads/', ''), sha];
      }),
  );
  const has = (/** @type {string} */ sha) => git('cat-file', '-e', `${sha}^{commit}`).ok;
  // Gets the commit without moving any branch, FETCH_HEAD or remote-tracking ref.
  const get = (/** @type {string} */ branch) => {
    const sha = heads.get(branch) ?? '';
    if (!has(sha)) {
      const options = ['--quiet', '--no-tags', '--no-write-fetch-head', '--refmap='];
      const got = git('fetch', ...options, 'origin', `refs/heads/${branch}`);
      if (!got.ok || !has(sha))
        throw new GitHubUnavailableError(`${branch} can't be fetched: ${got.err.split('\n')[0]}`);
    }
    return sha;
  };

  const main = heads.get('main');
  if (heads.size && onGitHub.default_branch !== 'main')
    no(
      `the default branch is ${onGitHub.default_branch}, and the factory needs main`,
      `rename ${onGitHub.default_branch} to main in the repo's settings on GitHub, under General, then get the change here`,
    );
  else if (!main && head.ok) no("GitHub doesn't have main yet", 'push main');
  if (heads.has('develop') || git('rev-parse', '--verify', '--quiet', 'refs/heads/develop').ok)
    no(
      'there is a develop branch already, which the factory makes itself',
      'rename it, on GitHub and here, once nothing needs it by that name (a host may deploy from it)',
    );

  const mine = (/** @type {string} */ sha) =>
    git('log', '-1', '--format=%B', sha).out.split(/\r?\n/).includes(ADOPT_TRAILER);
  let started = false;
  const local = git('rev-parse', '--verify', '--quiet', `refs/heads/${ADOPT_BRANCH}`);
  if (heads.has(ADOPT_BRANCH)) {
    started = mine(get(ADOPT_BRANCH));
    const all = ghJson(
      [
        'pr',
        'list',
        '--head',
        ADOPT_BRANCH,
        '--state',
        'all',
        '--json',
        'number,state,isCrossRepository',
      ],
      { cwd: root, env },
    );
    // Anyone can open a PR from a branch of that name in a fork.
    const [pr] = all
      .filter((/** @type {any} */ p) => !p.isCrossRepository)
      .sort((/** @type {any} */ a, /** @type {any} */ b) => b.number - a.number);
    if (started && pr?.state === 'CLOSED')
      no(
        `the PR that adds the factory (#${pr.number}) was closed without merging`,
        `reopen it, or delete the branch ${ADOPT_BRANCH} on GitHub to start again`,
      );
    else if (started && pr?.state === 'MERGED')
      no(`the factory was added already, in PR #${pr.number}`, 'run /factory:start --continue');
  }
  if ((heads.has(ADOPT_BRANCH) && !started) || (local.ok && !mine(local.out.trim())))
    no(`there is a branch ${ADOPT_BRANCH} that the factory didn't make`, 'rename or delete it');

  /** @type {Map<string, string>} */
  const tree = new Map();
  const base = main ? get('main') : '';
  if (base) {
    if (head.ok && !git('merge-base', '--is-ancestor', head.out.trim(), base).ok)
      no(
        "the code here isn't what main on GitHub has: this checkout has commits of its own",
        'get them into main first, or switch to main',
      );
    for (const line of git('ls-tree', '-r', '-z', '--full-tree', base).out.split('\0')) {
      const [, sha, path] = /^\d+ \w+ (\w+)\t([\s\S]+)$/.exec(line) ?? [];
      if (path) tree.set(path, sha);
    }
  }
  const read = (/** @type {string} */ path) => git('cat-file', 'blob', tree.get(path) ?? '').out;
  const pages = Boolean(onGitHub.has_pages);
  return { repo: { ...{ root, name, pages, base, tree, read, started } }, problems };
}

/** The first few of a list, for a message. @param {string[]} items */
const some = (items) =>
  items.length > 5
    ? `${items.slice(0, 5).join(', ')} and ${items.length - 5} more`
    : items.join(', ');

/**
 * What adding the factory would write, and every problem with it.
 * @param {Repo} repo
 * @param {object} product
 * @param {string[]} product.platforms
 * @param {Record<string, string>} product.values  for the templates
 * @param {Record<string, unknown>} product.settings  .factory/product.json, but for `existing`
 * @param {string} product.intent  the text of spec/INTENT.md
 * @returns {Adoption & { problems: Problem[] }}
 */
export function planAdoption(repo, { platforms, values, settings, intent }) {
  /** @type {Problem[]} */
  const problems = [];
  const no = (/** @type {string} */ problem, /** @type {string} */ fix) =>
    void problems.push({ problem, fix });
  const { tree, read } = repo;
  const paths = [...tree.keys()];

  const wrong = platformProblem(platforms);
  if (wrong) no(wrong, 'choose web, or web and api, or mobile');
  const sources = ['common', ...(wrong ? [] : platforms), 'operate']
    // The api is part of web's template.
    .filter((name) => name !== 'api')
    .map((name) => join(TEMPLATES_DIR, name));
  const files = planRender(sources, join(tmpdir(), 'factory-no-such-folder'), values);
  for (const file of filesUnder(GUARD_DIR))
    files.set(`.factory/hooks/${file}`, readFileSync(join(GUARD_DIR, file)));
  files.set('spec/INTENT.md', intent);
  files.set(PRODUCT_FILE, '');
  // The factory's own lockfile, made by pnpm once the rest is written.
  files.set('pnpm-lock.yaml', '');

  if (tree.has(PRODUCT_FILE) || tree.has('.factory/hooks/guard.mjs')) {
    no('this is a factory product already', 'run /factory:start "<feature>" to add to it');
    return { problems, files, added: [], merged: {}, existing: [], live: [] };
  }

  // An existing README and licence stay as they are.
  const lower = new Map(paths.map((p) => [p.toLowerCase(), p]));
  for (const file of [...files.keys()])
    if (/^(?:readme|license)(?:\.\w+)?$/i.test(file) && hasRoot(paths, file)) files.delete(file);

  collisions({ files, paths, lower, no });
  sameJob({ paths, read, no });

  /** @type {Record<string, string[]>} */
  const merged = {};
  const template = (/** @type {string} */ file) => String(files.get(file) ?? '');
  let renamed = /** @type {string[]} */ ([]);
  if (tree.has('package.json')) {
    const result = mergePackage(read('package.json'), template('package.json'), paths);
    problems.push(...result.problems);
    renamed = result.renamed;
    merged['package.json'] = result.notes;
    files.set('package.json', result.text);
  }
  const workflows = paths.filter((p) => /^\.github\/workflows\/[^/]+\.ya?ml$/.test(p));
  for (const file of workflows) {
    const text = read(file).replace(/^\s*#.*$/gm, '');
    for (const name of renamed)
      if (calls(text, name))
        no(
          `${file} runs the script "${name}", which would become "original:${name}"`,
          `have it run the script's own command instead, on main, then try again`,
        );
    if (bareNodeTest(text))
      no(
        `${file} runs "node --test", which would also run the factory's tests`,
        'have it name the tests to run, on main, then try again',
      );
  }
  otherModules({ tree, read, paths, no });

  const existing = existingPaths(paths, [...files.keys()]);
  const odd = paths.filter((p) => /[\\*\r\n]/.test(p) || p.startsWith('!') || p.trim() !== p);
  if (odd.length)
    no(
      `file names with *, \\ or a space at either end can't be listed: ${some(odd)}`,
      'rename them on main, then try again',
    );

  // Which files git ignores is asked of git, in a folder of its own.
  if (tree.has('.gitignore')) {
    const lines = template('.gitignore');
    const text = read('.gitignore');
    const kept = keepTracked(paths, read, text, lines);
    files.set('.gitignore', joined(text, lines + kept));
    merged['.gitignore'] = added(lines + kept);
  } else {
    const kept = keepTracked(paths, read, '', template('.gitignore'));
    if (kept) files.set('.gitignore', template('.gitignore') + kept);
  }
  const hidden = ignored(ignoreFiles(paths, read, template('.gitignore')), [
    ...[...files.keys()].filter((f) => !tree.has(f)),
    ...LATER,
  ]);
  const rules = [...new Set(hidden.map((h) => `${h.rule} in ${h.file}`))];
  if (rules.length)
    no(
      `these ignore rules would keep the factory's files out of git: ${some(rules)}`,
      'narrow them on main (start one with / to mean the root folder only), then try again',
    );

  if (tree.has('.gitattributes')) {
    const lines = template('.gitattributes');
    files.set('.gitattributes', `${lines}${read('.gitattributes')}`);
    merged['.gitattributes'] = added(lines);
  }
  const own = existing.length
    ? `# From before the factory\n${existing.map((p) => `/${escapeIgnore(p)}\n`).join('')}`
    : '';
  if (tree.has('.prettierignore')) {
    const lines = template('.prettierignore') + own;
    files.set('.prettierignore', joined(read('.prettierignore'), lines));
    merged['.prettierignore'] = added(lines);
  } else files.set('.prettierignore', template('.prettierignore') + own);

  leaveAlone({ files, existing, paths });
  files.set(PRODUCT_FILE, `${JSON.stringify({ ...settings, existing }, null, 2)}\n`);
  /** @type {Live[]} */
  const live = [
    ...(repo.pages ? [{ kind: /** @type {const} */ ('pages'), what: 'GitHub Pages' }] : []),
    ...workflows.map((what) => ({ kind: /** @type {const} */ ('workflow'), what })),
  ];
  return {
    ...{ problems, files, merged, existing, live },
    added: [...files.keys()].filter((f) => !tree.has(f)).sort(),
  };
}

/** @param {string} dir */
const filesUnder = (dir) =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => relative(dir, join(e.parentPath, e.name)).split(sep).join('/'));

/** Whether the root has this file, with any ending: README is README.md too. @param {string[]} paths @param {string} file */
const hasRoot = (paths, file) => {
  const stem = file.replace(/\.\w+$/, '').toLowerCase();
  return paths.some((p) => !p.includes('/') && p.replace(/\.\w+$/, '').toLowerCase() === stem);
};

/** Every folder above a path, the nearest last. @param {string} path */
const folders = (path) =>
  path
    .split('/')
    .slice(0, -1)
    .map((_, i, all) => all.slice(0, i + 1).join('/'));

/** @typedef {(problem: string, fix: string) => void} No */

/**
 * Existing files in the way of the factory's. Case doesn't count, since on Windows and macOS two names
 * that differ in it are one file.
 * @param {{ files: Map<string, unknown>, paths: string[], lower: Map<string, string>, no: No }} input
 */
function collisions({ files, paths, lower, no }) {
  const workspace = paths.filter((p) => /^(?:apps|packages)(?:\/|$)/i.test(p));
  if (workspace.length)
    no(
      `the repo has ${[...new Set(workspace.map((p) => `${p.split('/')[0]}/`))].join(' and ')}, where the factory puts its own code`,
      'move that code to another folder on main, then try again',
    );
  const ours = new Map([...files.keys()].map((f) => [f.toLowerCase(), f]));
  const ourFolders = new Set([...files.keys(), ...LATER].flatMap((f) => folders(f.toLowerCase())));
  const taken = new Set();
  for (const [key, path] of lower) {
    if (workspace.includes(path)) continue;
    // A file of ours where theirs is, a folder of ours where they have a file, or the other way round.
    const same = ours.has(key) && !(MERGED.includes(path) && ours.get(key) === path);
    if (same || ourFolders.has(key)) taken.add(path);
    for (const folder of folders(key)) if (ours.has(folder)) taken.add(path);
  }
  if (taken.size)
    no(
      `the factory needs these names, and the repo has them already: ${[...taken].join(', ')}`,
      'rename or remove them on main, then try again. A lockfile can go: pnpm makes a new one',
    );
}

/**
 * Files that do the same job as one of the factory's, under another name.
 * @param {{ paths: string[], read: (p: string) => string, no: No }} input
 */
function sameJob({ paths, read, no }) {
  const root = paths.filter((p) => !p.includes('/'));
  const locks = root.filter((p) =>
    /^(?:package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|bun\.lockb?)$/.test(p),
  );
  if (locks.length)
    no(
      `the repo uses another package manager (${locks.join(', ')}), and the factory uses pnpm`,
      'remove its lockfile on main, once whatever installs from it can use pnpm instead',
    );
  const rivals = root.filter((p) =>
    /^(?:eslint\.config\.(?:js|cjs|ts|mts|cts)|\.prettierrc(?!\.json$).*|prettier\.config\.\w+|vitest\.config\.(?!ts$)\w+|vitest\.workspace\.\w+)$/.test(
      p,
    ),
  );
  if (rivals.length)
    no(
      `these settings would be used in place of the factory's: ${rivals.join(', ')}`,
      'remove them on main, or keep them under another name and point your own scripts at that',
    );
  const editor = root.includes('.editorconfig') ? editorRules(read('.editorconfig')) : [];
  if (editor.length)
    no(
      `.editorconfig would have the factory's files formatted another way (${editor.join(', ')})`,
      'limit those lines to your own folders on main, such as [src/**], then try again',
    );
}

/** What an .editorconfig sets for everything, or for the factory's kinds of file, that Prettier then uses. @param {string} text */
function editorRules(text) {
  /** @type {string[]} */
  const found = [];
  let ours = false;
  for (const line of text.split(/\r?\n/)) {
    const section = /^\s*\[(.+)\]\s*$/.exec(line)?.[1];
    if (section) {
      ours = !section.includes('/') && /^\*$|\*\.\*|js|ts|json|md|ya?ml/.test(section);
      continue;
    }
    const [, key, value] = /^\s*(\w+)\s*[=:]\s*(\w+)/.exec(line.toLowerCase()) ?? [];
    const fine = /** @type {Record<string, string>} */ ({
      ...{ indent_style: 'space', indent_size: '2', tab_width: '2', end_of_line: 'lf' },
    })[key];
    if (ours && fine && value !== fine && value !== 'unset') found.push(`${key} = ${value}`);
  }
  return found;
}

/**
 * Whether a shell text runs the package script `name`.
 * @param {string} text
 * @param {string} name
 */
function calls(text, name) {
  const word = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const names = name === 'test' ? '(?:test|tst|t)' : word;
  const end = '(?![\\w:.-])';
  const flags = '(?:-\\S+\\s+)*';
  return [
    `\\b(?:npm|pnpm|yarn|bun)\\s+${flags}(?:run(?:-script)?\\s+${flags})?["']?${names}${end}`,
    `\\bnode\\s+${flags}--run[\\s=]["']?${word}${end}`,
    `\\b(?:npm-run-all|run-[sp]|concurrently)\\b[^\\n]*[\\s"':]${word}${end}`,
  ].some((pattern) => new RegExp(pattern).test(text));
}

const TEST_COMMAND = /\bnode((?:\s+--?[\w-]+(?:=\S+)?)*)(?=\s*(?:$|&&|\|\||[;|"'\r\n]))/gm;
/** Whether a shell text runs every test Node can find. @param {string} text */
const bareNodeTest = (text) =>
  [...text.matchAll(TEST_COMMAND)].some(([, flags]) => /\s--test(?=\s|$)/.test(flags));

/** Node's own patterns for tests, without a path. @param {string} path */
const isNodeTest = (path) =>
  !/(?:^|\/)node_modules\//.test(path) &&
  (/(?:^|\/)(?:[^/]*[._-]test|test-[^/]*|test)\.[cm]?[jt]s$/.test(path) ||
    /(?:^|\/)test\/.*\.[cm]?[jt]s$/.test(path));

/** Patterns that match just these tests now, and new ones beside them later. @param {string[]} paths */
function testPatterns(paths) {
  const patterns = paths.filter(isNodeTest).map((path) => {
    const at = path.lastIndexOf('/') + 1;
    const suffix = /[._-]test\.[cm]?[jt]s$/.exec(path)?.[0];
    return suffix ? `${path.slice(0, at)}*${suffix}` : path;
  });
  return [...new Set(patterns)].sort();
}

/**
 * The owner's package.json with the factory's fields, scripts and dependencies.
 * @param {string} theirs
 * @param {string} ours
 * @param {string[]} paths
 */
export function mergePackage(theirs, ours, paths) {
  /** @type {Problem[]} */
  const problems = [];
  const template = JSON.parse(ours);
  /** @type {any} */
  let own;
  try {
    own = JSON.parse(theirs.replace(/^\uFEFF/, ''));
    if (!own || typeof own !== 'object' || Array.isArray(own))
      throw new Error("it isn't an object");
  } catch (err) {
    const problem = `package.json can't be read: ${/** @type {Error} */ (err).message}`;
    problems.push({ problem, fix: 'correct it on main, then try again' });
    return { text: ours, notes: [], problems, renamed: [] };
  }
  for (const [field, why] of [
    ['workspaces', 'pnpm would no longer install the packages of its workspaces'],
    ['prettier', "its Prettier settings would be used in place of the factory's"],
  ])
    if (own[field] !== undefined)
      problems.push({
        problem: `package.json has "${field}": ${why}`,
        fix: 'take it out on main, then try again',
      });

  /** @type {Record<string, string>} */
  const before = own.scripts ?? {};
  const renamed = Object.keys(before).filter(
    (name) => name in template.scripts && before[name] !== template.scripts[name],
  );
  const patterns = testPatterns(paths).map((p) => `"${p}"`);
  /** @type {Record<string, string>} */
  const scripts = {};
  const notes = [];
  for (const [name, command] of Object.entries(before)) {
    const called = renamed.find((r) => calls(command, r));
    if (called)
      problems.push({
        problem: `the script "${name}" runs "${called}", which would become "original:${called}"`,
        fix: `have "${name}" run that script's own command instead, on main, then try again`,
      });
    // npm runs a script's pre and post scripts by name, so they move with it.
    const hook = /^(pre|post)(.+)$/.exec(name);
    const to = renamed.includes(name)
      ? `original:${name}`
      : hook && renamed.includes(hook[2])
        ? `${hook[1]}original:${hook[2]}`
        : name;
    const limited = patterns.length
      ? command.replace(TEST_COMMAND, (whole, flags) =>
          /\s--test(?=\s|$)/.test(flags) ? `${whole} ${patterns.join(' ')}` : whole,
        )
      : command;
    if (to in before && to !== name)
      problems.push({
        problem: `there is a script "${to}" already, and "${name}" would become that`,
        fix: 'rename it on main, then try again',
      });
    scripts[to] = limited;
    if (to !== name) notes.push(`your script "${name}" is now "${to}"`);
    if (limited !== command) notes.push(`"${to}" runs only your own tests`);
  }

  const SECTIONS = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'];
  const deps = { ...template.devDependencies };
  for (const section of SECTIONS)
    for (const [name, version] of Object.entries(own[section] ?? {})) {
      const want = template.devDependencies[name];
      if (want === undefined) continue;
      if (want !== version)
        problems.push({
          problem: `the repo needs ${name} ${version}, and the factory needs ${want}`,
          fix: `use ${want} on main, or remove it if nothing needs it, then try again`,
        });
      else if (section !== 'peerDependencies') delete deps[name];
    }
  const { scripts: factoryScripts, ...fields } = template;
  delete fields.devDependencies;
  for (const [field, value] of Object.entries(fields))
    if (JSON.stringify(own[field]) !== JSON.stringify(value))
      notes.push(
        own[field] === undefined
          ? `${field}: ${JSON.stringify(value)}`
          : `${field}: ${JSON.stringify(value)}, in place of ${JSON.stringify(own[field])}`,
      );
  notes.push(`scripts: ${Object.keys(factoryScripts).join(', ')}`);
  if (Object.keys(deps).length) notes.push(`devDependencies: ${Object.keys(deps).join(', ')}`);
  const all = { ...(own.devDependencies ?? {}), ...deps };
  const result = {
    ...{ ...own, ...fields },
    scripts: { ...scripts, ...factoryScripts },
    devDependencies: Object.fromEntries(Object.entries(all).sort(([a], [b]) => (a < b ? -1 : 1))),
  };
  return { text: `${JSON.stringify(result, null, 2)}\n`, notes, problems, renamed };
}

/**
 * `.js` files that Node would load in another way once the root package.json says "module".
 * @param {{ tree: Map<string, string>, read: (p: string) => string, paths: string[], no: No }} input
 */
function otherModules({ tree, read, paths, no }) {
  const pkg = tree.has('package.json') ? read('package.json') : '';
  let type;
  try {
    type = pkg && JSON.parse(pkg.replace(/^\uFEFF/, '')).type;
  } catch {
    return; // Named already.
  }
  if (type === 'module') return;
  const nested = paths.filter((p) => p.endsWith('/package.json')).map((p) => dirname(p) + '/');
  const scripts = paths.filter(
    (p) => p.endsWith('.js') && !nested.some((folder) => p.startsWith(folder)),
  );
  // Without a package.json they're mostly a page's own scripts, which Node never loads.
  const COMMON_JS = /\brequire\s*\(|\bmodule\.exports\b|\bexports\.\w|\b__(?:dirname|filename)\b/;
  const changed = pkg ? scripts : scripts.filter((p) => COMMON_JS.test(read(p)));
  if (changed.length)
    no(
      `Node would load these files in another way, because the factory's package.json has "type": "module": ${some(changed)}`,
      'on main, set "type": "module" in package.json and check that everything still runs, or rename them to .cjs, then try again',
    );
}

/**
 * The owner's paths: a whole folder, with a slash, where the factory adds nothing inside it, and
 * file by file elsewhere, so that new code in a shared folder is still checked.
 * @param {string[]} paths
 * @param {string[]} files  the factory's
 */
export function existingPaths(paths, files) {
  const shared = new Set([...SHARED, ...[...files, ...LATER].flatMap(folders)]);
  const own = paths
    .filter((p) => !MERGED.includes(p))
    .map((path) => {
      const folder = folders(path).find((f) => !shared.has(f));
      return folder ? `${folder}/` : path;
    });
  return [...new Set(own)].sort();
}

/** @param {string} path */
const escapeIgnore = (path) => path.replace(/[?[\]]/g, '\\$&');
/** GitHub's filter patterns have these signs of their own. @param {string} path */
const escapeFilter = (path) => path.replace(/[?+[\]!]/g, '\\$&');

/**
 * Has what the factory runs leave the owner's files alone: a change to them alone starts no release,
 * and their settings aren't type-checked. (ESLint reads the list from the settings itself.)
 * @param {{ files: Map<string, Buffer | string>, existing: string[], paths: string[] }} input
 */
function leaveAlone({ files, existing, paths }) {
  if (!existing.length) return;
  const file = '.github/workflows/release.yml';
  const text = files.get(file);
  if (text !== undefined) {
    const line = /^( *)paths-ignore: \[(.*)\]$/m.exec(String(text));
    if (!line) throw new Error(`${file} has no paths-ignore to add to`);
    const items = line[2].split(',').map((item) => item.trim().slice(1, -1));
    if (!items.includes(PRODUCT_FILE)) items.push(PRODUCT_FILE);
    items.push(...existing.map((p) => escapeFilter(p) + (p.endsWith('/') ? '**' : '')));
    const list = items.map((item) => `${line[1]}  - '${item.replace(/'/g, "''")}'`);
    files.set(
      file,
      String(text).replace(line[0], () => [`${line[1]}paths-ignore:`, ...list].join('\n')),
    );
  }
  const configs = paths.filter((p) => /^[^/]+\.config\.ts$/.test(p));
  if (configs.length) {
    const tsconfig = JSON.parse(String(files.get('tsconfig.json')));
    tsconfig.exclude = [...(tsconfig.exclude ?? []), ...configs];
    files.set('tsconfig.json', `${JSON.stringify(tsconfig, null, 2)}\n`);
  }
}

/** @param {string} theirs @param {string} ours */
const joined = (theirs, ours) =>
  theirs.trim() ? `${theirs.replace(/\s*$/, '')}\n\n${ours}` : ours;
/** The lines that aren't blank or a comment. @param {string} text */
const added = (text) => text.split('\n').filter((line) => line && !line.startsWith('#'));

/**
 * Each .gitignore of the repo, with the root's as given.
 * @param {string[]} paths @param {(p: string) => string} read @param {string} root
 */
const ignoreFiles = (paths, read, root) => {
  const nested = paths.filter((p) => p.endsWith('/.gitignore'));
  return new Map([['.gitignore', root], ...nested.map((p) => /** @type {const} */ ([p, read(p)]))]);
};

/**
 * Which of these paths git would ignore, and by which rule. git answers in a new repo in a temporary
 * folder, so the owner's repo and their own git settings play no part.
 * @param {Map<string, string>} rules
 * @param {string[]} paths
 */
function ignored(rules, paths) {
  const dir = mkdtempSync(join(tmpdir(), 'factory-ignore-'));
  try {
    gitIn(dir, ['init', '-q']);
    // Without them, git can't tell that a name is a folder.
    for (const folder of new Set([...paths, ...rules.keys()].flatMap(folders)))
      mkdirSync(join(dir, folder), { recursive: true });
    for (const [file, text] of rules) writeFileSync(join(dir, file), text);
    const args = ['-c', 'core.excludesFile=', 'check-ignore', '--no-index', '-z', '-v', '--stdin'];
    const { out } = gitIn(dir, args, { input: paths.map((p) => `${p}\0`).join('') });
    const fields = out.split('\0');
    const found = [];
    for (let i = 0; i + 3 < fields.length; i += 4)
      if (!fields[i + 2].startsWith('!'))
        found.push({ file: fields[i], rule: fields[i + 2], path: fields[i + 3] });
    return found;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Lines that keep git seeing the owner's files where the factory's rules would hide them, such as a
 * site's own dist/. Files that may hold a secret stay hidden: git keeps the ones it has.
 * @param {string[]} paths @param {(p: string) => string} read
 * @param {string} theirs @param {string} ours
 */
function keepTracked(paths, read, theirs, ours) {
  const before = new Set(ignored(ignoreFiles(paths, read, theirs), paths).map((h) => h.path));
  const secrets = ours.split('\n').filter((l) => /^(?:\.env|\*\.|credentials|\*service)/.test(l));
  /** @type {string[]} */
  const lines = [];
  // One folder may be inside another that is hidden too.
  for (let round = 0; round < 20; round += 1) {
    const text = joined(theirs, ours + lines.map((l) => `${l}\n`).join(''));
    const now = ignored(ignoreFiles(paths, read, text), paths).filter(
      (h) =>
        !before.has(h.path) &&
        !(secrets.includes(h.rule) && !/^\*\.(?:log|tsbuildinfo)$/.test(h.rule)),
    );
    const next = new Set();
    for (const { rule, path } of now) {
      const name = rule.replace(/\/$/, '').replace(/^.*\//, '');
      const folder = folders(path).find(
        (f) => f.split('/').at(-1) === name && !lines.includes(`!/${escapeIgnore(f)}/`),
      );
      const line = `!/${escapeIgnore(folder ? `${folder}/` : path)}`;
      if (!lines.includes(line)) next.add(line);
    }
    if (!next.size) break;
    lines.push(...next);
  }
  return lines.length ? `# From before the factory\n${lines.map((l) => `${l}\n`).join('')}` : '';
}
