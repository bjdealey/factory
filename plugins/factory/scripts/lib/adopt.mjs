// @ts-check
// Adding the factory to a repo that has code already (spec/interfaces.md, "scripts/adopt-repo.mjs"):
// what stands in the way, what would be added, merged and left alone, and the commit that does it. The
// checkout never changes: looking writes nothing, and the commit is made in a temporary worktree. Everything is worked out from `main` on GitHub, not from the checkout.
import { spawnSync } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { GitHubUnavailableError, ghJson } from './gh.mjs';
import { originRepo } from './gh-rest.mjs';
import { GUARD_DIR } from './hooks.mjs';
import { pluginVersion } from './plugin.mjs';
import { pnpmInstall } from './pnpm.mjs';
import {
  PRODUCT_FILE,
  ProductError,
  factoryPlaces,
  parseProduct,
  platformProblem,
} from './product.mjs';
import { TEMPLATES_DIR, operateSources, planRender } from './templates.mjs';

export const ADOPT_BRANCH = 'factory/adopt';
/** In the message of every commit the script makes: how it knows its own branch. */
export const ADOPT_TRAILER = 'Factory-Adopt: v1';
export const ADOPT_INTENT = '.factory/adopt.intent.md';
/** Kept as they are, and no code: the settings don't list them, but nothing checks them either. */
const KEPT = /^(?:readme|licen[cs]e)(?:\.\w+)?$/i;
/** All that a repo may have for an extension. A README that is a script isn't one. */
const NO_CODE =
  /^(?:(?:readme|licen[cs]e)(?:\.(?:md|markdown|txt|rst|adoc))?|\.gitignore|\.gitattributes)$/i;
/** The only existing files that change. */
export const MERGED = ['package.json', '.gitignore', '.gitattributes', '.prettierignore'];
/** Folders that the factory's stages write in later, so they are never wholly the owner's. */
const SHARED = ['spec', 'spec/cycles', 'spec/features', 'docs', 'docs/adr', 'tasks'];
/** What Define writes later under a fixed name. */
const DEFINE = ['spec/SPEC.md', 'spec/interfaces.md', 'tasks/plan.md', 'spec/cycles'];
/** Files that Define and Build make later, to try the owner's ignore rules on. */
const LATER = [
  ...['spec/SPEC.md', 'spec/cycles/v1/plan.json', 'spec/features/x.md', 'tasks/plan.md'],
  ...['docs/adr/0001-stack.md', 'packages/shared/src/feature.ts'],
];

/** Folders whose files start no release, by the template's own list. */
const IDLE = ['spec/**', 'docs/**', 'tasks/**'];

/** @typedef {{ problem: string, fix: string }} Problem */
/** @typedef {{ kind: 'pages' | 'workflow', what: string }} Live */
/**
 * Where a site comes from: `folder` is '' or 'docs/'.
 * @typedef {{ from: 'branch' | 'workflow' | 'unknown', branch: string, folder: string }} Pages
 */
/**
 * How the factory's files are kept out of a GitHub Pages site: a _config.yml was added, the owner's needs
 * these lines, nothing can (.nojekyll), a workflow decides, it's built from another branch, or there's no site.
 * @typedef {{ kind: 'added' | 'add-lines' | 'all-served' | 'workflow' | 'elsewhere' | 'none', lines: string[] }} Jekyll
 */
/**
 * What adding the factory would do.
 * @typedef {object} Adoption
 * @property {Map<string, Buffer | string>} files  every file to write, merged ones included
 * @property {string[]} added  the new files
 * @property {Record<string, string[]>} merged  each merged file, and what was added to it
 * @property {string[]} existing  the owner's paths, for the product's settings
 * @property {Live[]} live  what may serve or run the repo now
 * @property {string[]} renamed  the scripts that became `original:<name>`
 * @property {Jekyll} jekyll
 */
/**
 * @typedef {object} Repo
 * @property {string} root
 * @property {string} name  owner/name on GitHub
 * @property {Pages | null} pages  how GitHub Pages builds its site, or null when it has none
 * @property {string} base  the commit of main on GitHub, or '' when there is none
 * @property {Map<string, string>} tree  its files: path to blob id
 * @property {Set<string>} links  the paths in it that are symbolic links
 * @property {(path: string) => string} read  a file of `base`, as text
 * @property {boolean} started  whether this script's own branch is on GitHub
 * @property {string} tip  that branch's commit on GitHub, or ''
 * @property {boolean} kept  whether that branch is only here, with commits of the owner's on it
 * @property {string} pr  the link of its open PR, or ''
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

  const status = git('status', '--porcelain', '-z', '--untracked-files=all', '--no-renames');
  if (!status.ok)
    no(`git can't read this checkout: ${status.err}`, 'put that right, then try again');
  const changed = status.out
    .split('\0')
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

  const origin = originRepo(root, env);
  const onGitHub = ghJson(['api', `repos/${origin}`], { cwd: root, env });
  const name = String(onGitHub.full_name);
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
      const options = [
        ...['--quiet', '--no-tags', '--no-write-fetch-head', '--refmap='],
        ...['--no-recurse-submodules', '--no-auto-maintenance'],
      ];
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

  const names = git('for-each-ref', '--format=%(refname:lstrip=2)', 'refs/heads').out.split('\n');
  const blocking = [...new Set([...heads.keys(), ...names])].filter((name) =>
    /^(?:develop\/.*|factory|factory\/adopt\/.*)$/.test(name),
  );
  if (blocking.length)
    no(
      `git can't have the factory's branches beside these: ${blocking.join(', ')}`,
      'rename them, on GitHub and here',
    );

  const mine = (/** @type {string} */ sha, last = 50) =>
    git('log', `-${last}`, '--format=%B', sha).out.split(/\r?\n/).includes(ADOPT_TRAILER);
  let started = false;
  let open = '';
  const local = git('rev-parse', '--verify', '--quiet', `refs/heads/${ADOPT_BRANCH}`);
  if (heads.has(ADOPT_BRANCH)) {
    started = mine(get(ADOPT_BRANCH));
    const all = ghJson(
      [
        'pr',
        'list',
        '--repo',
        name,
        '--head',
        ADOPT_BRANCH,
        '--state',
        'all',
        '--json',
        'number,state,isCrossRepository,url',
      ],
      { cwd: root, env },
    );
    // Anyone can open a PR from a branch of that name in a fork.
    const [pr] = all
      .filter((/** @type {any} */ p) => !p.isCrossRepository)
      .sort((/** @type {any} */ a, /** @type {any} */ b) => b.number - a.number);
    if (started && pr?.state === 'OPEN') open = pr.url;
    if (started && pr?.state === 'CLOSED')
      no(
        `the PR that adds the factory (#${pr.number}) was closed without merging`,
        `reopen it, or delete the branch ${ADOPT_BRANCH} on GitHub to start again`,
      );
    else if (started && pr?.state === 'MERGED')
      no(
        `the factory was added already, in PR #${pr.number}`,
        `run /factory:start --continue. If its files aren't on main, delete the branch ${ADOPT_BRANCH} on GitHub to start again`,
      );
  }
  const elsewhere = git('worktree', 'list', '--porcelain').out.includes(
    `\nbranch refs/heads/${ADOPT_BRANCH}\n`,
  );
  if (elsewhere && !started)
    no(`${ADOPT_BRANCH} is checked out, here or in another worktree`, 'switch that to main');
  // Commits on top of the script's own are the owner's, so it isn't made again.
  const kept = local.ok && mine(local.out.trim()) && !mine(local.out.trim(), 1);
  if ((heads.has(ADOPT_BRANCH) && !started) || (local.ok && !mine(local.out.trim())))
    no(`there is a branch ${ADOPT_BRANCH} that the factory didn't make`, 'rename or delete it');

  /** @type {Map<string, string>} */
  const tree = new Map();
  /** @type {Set<string>} */
  const links = new Set();
  const base = main ? get('main') : '';
  if (base) {
    if (head.ok && !git('merge-base', '--is-ancestor', head.out.trim(), base).ok)
      no(
        "the code here isn't what main on GitHub has: this checkout has commits of its own",
        'get them into main first, or switch to main',
      );
    const listed = git('ls-tree', '-r', '-z', '--full-tree', base);
    if (!listed.ok) throw new GitHubUnavailableError(`main's files can't be read: ${listed.err}`);
    for (const line of listed.out.split('\0')) {
      const [, mode, sha, path] = /^(\d+) \w+ (\w+)\t([\s\S]+)$/.exec(line) ?? [];
      // A submodule is a folder of the owner's, with nothing of it here to read.
      if (path) tree.set(mode === '160000' ? `${path}/.git` : path, sha);
      if (mode === '120000') links.add(path);
    }
  }
  const read = (/** @type {string} */ path) => {
    // In a clone that leaves files out, this fetches one.
    const blob = git('cat-file', 'blob', tree.get(path) ?? '');
    if (!blob.ok) throw new GitHubUnavailableError(`${path} can't be read: ${blob.err}`);
    return blob.out;
  };
  const pages = onGitHub.has_pages ? sourceOfPages(name, { cwd: root, env }) : null;
  const tip = started ? get(ADOPT_BRANCH) : '';
  return {
    repo: { root, name, pages, base, tree, links, read, started, tip, kept, pr: open },
    problems,
  };
}

/**
 * How GitHub builds the repo's site. A cloud session may not ask.
 * @param {string} name @param {{ cwd: string, env: NodeJS.ProcessEnv }} options
 * @returns {Pages}
 */
function sourceOfPages(name, options) {
  try {
    const { build_type: type, source } = ghJson(['api', `repos/${name}/pages`], options);
    if (type === 'workflow') return { from: 'workflow', branch: '', folder: '' };
    if (!source?.branch) return { from: 'unknown', branch: '', folder: '' };
    const folder = source.path === '/docs' ? 'docs/' : '';
    return { from: 'branch', branch: source.branch, folder };
  } catch (err) {
    if (!(err instanceof GitHubUnavailableError)) throw err;
    return { from: 'unknown', branch: '', folder: '' };
  }
}

/**
 * The extension's settings on this script's own branch, on GitHub or here, or null when there are none.
 * @param {Repo} repo @param {NodeJS.ProcessEnv} env
 */
export function branchExtension(repo, env) {
  const at = repo.tip || `refs/heads/${ADOPT_BRANCH}`;
  const text = gitIn(repo.root, ['show', `${at}:${PRODUCT_FILE}`], { env });
  try {
    return text.ok ? (parseProduct(text.out).extension ?? null) : null;
  } catch (err) {
    if (!(err instanceof ProductError)) throw err;
    return null;
  }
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
  if (wrong) no(wrong, 'choose web, or web and api, or mobile, or extension');
  const sources = [
    ...['common', ...(wrong ? [] : platforms)]
      // The api is part of web's template.
      .filter((name) => name !== 'api')
      .map((name) => join(TEMPLATES_DIR, name)),
    ...operateSources(wrong ? [] : platforms),
  ];
  const files = planRender(sources, join(tmpdir(), 'factory-no-such-folder'), values);
  for (const file of filesUnder(GUARD_DIR))
    files.set(`.factory/hooks/${file}`, readFileSync(join(GUARD_DIR, file)));
  files.set('spec/INTENT.md', intent);
  files.set(PRODUCT_FILE, '');
  // The factory's own lockfile, made by pnpm once the rest is written.
  files.set('pnpm-lock.yaml', '');

  if (tree.has(PRODUCT_FILE) || tree.has('.factory/hooks/guard.mjs')) {
    no('this is a factory product already', 'run /factory:start "<feature>" to add to it');
    const nothing = { added: [], merged: {}, existing: [], live: [], renamed: [] };
    return { problems, files, ...nothing, jekyll: { kind: 'none', lines: [] } };
  }

  const code = platforms.includes('extension') ? paths.filter((p) => !NO_CODE.test(p)) : [];
  if (code.length) {
    no(
      `an extension can't be added to a repo that has code: nothing here has tried its build and checks beside someone else's files. This one has ${some(code)}`,
      'make a new repo on GitHub with only a README, and start the extension there',
    );
    const nothing = { added: [], merged: {}, existing: [], live: [], renamed: [] };
    return { problems, files, ...nothing, jekyll: { kind: 'none', lines: [] } };
  }

  // An existing README and licence stay as they are.
  const lower = new Map(paths.map((p) => [p.toLowerCase(), p]));
  for (const file of [...files.keys()])
    if (KEPT.test(file) && hasRoot(paths, file)) files.delete(file);

  collisions({ files, paths, lower, no });
  const linked = MERGED.filter((file) => repo.links.has(file));
  if (linked.length)
    no(
      `these are links to other files, and the factory has to add to them: ${linked.join(', ')}`,
      'put the files themselves there on main, then try again',
    );
  sameJob({ paths, files: [...files.keys()], no });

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
  const actions = paths.filter((p) => /(?:^|\/)action\.ya?ml$/.test(p));
  for (const file of [...workflows, ...actions]) {
    const text = rootSteps(read(file), tree);
    for (const name of renamed)
      if (calls(text, name))
        no(
          `${file} runs the script "${name}", which would become "original:${name}"`,
          `have it run the script's own command instead, on main, then try again`,
        );
    if (testCommands(text, paths).length)
      no(
        `${file} runs "node --test", which would also run the factory's tests`,
        'have it name the tests to run, on main, then try again',
      );
    for (const runner of wideRunners(text, paths)) no(...wide(file, runner));
  }
  otherModules({ tree, read, paths, no });

  const existing = existingPaths(
    paths.filter((p) => !KEPT.test(p)),
    [...files.keys()],
  );
  const alone = [...existing, ...paths.filter((p) => KEPT.test(p))].sort();
  const odd = paths.filter((p) => /[\\*\r\n]/.test(p) || p.startsWith('!') || p.trim() !== p);
  if (odd.length)
    no(
      `file names with *, \\ or a space at either end can't be listed: ${some(odd)}`,
      'rename them on main, then try again',
    );

  const places = factoryPlaces(platforms.includes('mobile'));
  const owners = ownersCode(places.folders, existing.length > 0, renamed.includes('test'));
  if (owners && !tree.has('CLAUDE.md'))
    files.set('CLAUDE.md', `${template('CLAUDE.md').trimEnd()}\n\n${owners}`);

  const jekyll = keptOffSite(repo, files);
  if (jekyll.kind === 'added')
    files.set(
      `${repo.pages?.folder ?? ''}_config.yml`,
      `# GitHub Pages: keeps the factory's files out of the site. The last ones are Jekyll's own defaults.\nexclude:\n${jekyll.lines.map((line) => `  - ${line}\n`).join('')}`,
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
  const hidden = ignored(nestedFiles(paths, read, '.gitignore', template('.gitignore')), [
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
  // The factory's line has git write LF everywhere, and Windows misreads a batch file with that.
  const batch = paths.filter((p) => /\.(?:bat|cmd)$/i.test(p) && !/[\s"*?[\]\\]/.test(p));
  const windows = batch.filter((p) => !read(p).includes('\r\n')).map((p) => `/${p} eol=crlf\n`);
  if (windows.length) {
    const lines = `${template('.gitattributes')}${windows.join('')}`;
    files.set('.gitattributes', lines + (tree.has('.gitattributes') ? read('.gitattributes') : ''));
    if (tree.has('.gitattributes')) merged['.gitattributes'] = added(lines);
  }
  const attributes = nestedFiles(
    paths,
    read,
    '.gitattributes',
    String(files.get('.gitattributes')),
  );
  const endings = lineEndings(attributes, [...files.keys()]);
  if (endings.length)
    no(
      `.gitattributes would give the factory's files other line endings, another encoding or a filter such as Git LFS: ${some(endings)}`,
      'limit that line to your own folders on main, then try again',
    );
  // The owner's code is whatever is outside the factory's places. This comes after the owner's lines, so that none
  // of them brings it back, and before the template's, so that what those skip stays skipped.
  const only = existing.length
    ? [
        "# Only the factory's own places are checked",
        ...['/*', ...places.folders.map((f) => `!/${f}/`), ...places.files.map((f) => `!/${f}`)],
        ...MIXED.flatMap((f) => [`/${f}/**`, `!/${f}/**/`]),
        ...ownIn(files, MIXED).map((f) => `!/${f}`),
      ].join('\n') + '\n\n'
    : '';
  const own = alone.length
    ? `# From before the factory\n${alone.map((p) => `/${escapeIgnore(p)}\n`).join('')}`
    : '';
  if (tree.has('.prettierignore')) {
    const lines = template('.prettierignore') + own;
    files.set('.prettierignore', joined(read('.prettierignore'), only + lines));
    merged['.prettierignore'] = added(only + lines);
  } else files.set('.prettierignore', only + template('.prettierignore') + own);

  // An .editorconfig of the owner's says nothing about the factory's files once these are set.
  const style = { ...JSON.parse(template('.prettierrc.json')), useTabs: false, tabWidth: 2 };
  files.set('.prettierrc.json', `${JSON.stringify({ ...style, endOfLine: 'lf' }, null, 2)}\n`);
  leaveAlone({ files, alone, existing, paths, places });
  files.set(PRODUCT_FILE, `${JSON.stringify({ ...settings, existing }, null, 2)}\n`);
  /** @type {Live[]} */
  const live = [
    ...(repo.pages ? [{ kind: /** @type {const} */ ('pages'), what: 'GitHub Pages' }] : []),
    ...workflows.map((what) => ({ kind: /** @type {const} */ ('workflow'), what })),
  ];
  return {
    ...{ problems, files, merged, existing, live, renamed, jekyll },
    added: [...files.keys()].filter((f) => !tree.has(f)).sort(),
  };
}

/** What Jekyll leaves out by itself, until a _config.yml has a list of its own. */
const JEKYLL_DEFAULTS = [
  ...['.sass-cache/', '.jekyll-cache/', 'gemfiles/', 'Gemfile', 'Gemfile.lock', 'node_modules/'],
  ...['vendor/bundle/', 'vendor/cache/', 'vendor/gems/', 'vendor/ruby/'],
];

/**
 * How to keep the factory's files, and those that its stages write later, out of the repo's site.
 * @param {Repo} repo
 * @param {Map<string, unknown>} files
 * @returns {Jekyll}
 */
function keptOffSite({ pages, tree, read }, files) {
  if (!pages) return { kind: 'none', lines: [] };
  const { from, branch, folder: site } = pages;
  if (from === 'workflow' || (from === 'unknown' && deploysPages(tree, read)))
    return { kind: 'workflow', lines: [] };
  if (from === 'branch' && branch !== 'main') return { kind: 'elsewhere', lines: [] };
  if (tree.has(`${site}.nojekyll`)) return { kind: 'all-served', lines: [] };
  const theirs = new Set([...tree.keys()].flatMap(folders));
  const ours = [...files.keys(), ...LATER, 'CHANGELOG.md']
    // Jekyll leaves out what starts with a dot or an underscore.
    .filter((file) => !tree.has(file) && file.startsWith(site))
    .filter((file) => !/^[._]/.test(file.slice(site.length)))
    .map((file) => {
      const folder = folders(file).find((f) => !theirs.has(f));
      return (folder ? `${folder}/` : file).slice(site.length);
    });
  const lines = [...[...new Set(ours)].sort(), ...JEKYLL_DEFAULTS];
  const config = ['_config.yml', '_config.yaml', '_config.toml'].some((file) =>
    tree.has(site + file),
  );
  return { kind: config ? 'add-lines' : 'added', lines };
}

/** Whether a workflow of the owner's publishes the site. @param {Map<string, string>} tree @param {(path: string) => string} read */
const deploysPages = (tree, read) =>
  [...tree.keys()].some(
    (p) =>
      /^\.github\/workflows\/[^/]+\.ya?ml$/.test(p) &&
      /actions\/(?:deploy-pages|upload-pages-artifact)@/.test(read(p)),
  );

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
  // Playwright runs whatever is in e2e/.
  const e2e = [...files.keys()].some((f) => f.startsWith('e2e/'));
  const workspace = paths.filter((p) =>
    (e2e ? /^(?:apps|packages|e2e)(?:\/|$)/i : /^(?:apps|packages)(?:\/|$)/i).test(p),
  );
  if (paths.some((p) => p.startsWith('node_modules/')))
    no('node_modules/ is in git, and pnpm puts its own files there', 'take it out of git on main');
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
    const isFolder = key.endsWith('/.git') && ourFolders.has(dirname(key));
    if (same || isFolder || ourFolders.has(key)) taken.add(path);
    for (const folder of folders(key)) if (ours.has(folder)) taken.add(path);
    if (DEFINE.some((name) => `${key}/`.startsWith(`${name.toLowerCase()}/`))) taken.add(path);
  }
  if (taken.size)
    no(
      `the factory needs these names, and the repo has them already: ${[...taken].join(', ')}`,
      'rename or remove them on main, then try again. A lockfile can go: pnpm makes a new one',
    );
}

/**
 * Files that do the same job as one of the factory's, under another name.
 * @param {{ paths: string[], files: string[], no: No }} input
 */
function sameJob({ paths, files, no }) {
  const root = paths.filter((p) => !p.includes('/'));
  const locks = root.filter((p) =>
    /^(?:package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|bun\.lockb?)$/.test(p),
  );
  if (locks.length)
    no(
      `the repo uses another package manager (${locks.join(', ')}), and the factory uses pnpm`,
      'remove its lockfile on main, once whatever installs from it can use pnpm instead',
    );
  const shared = new Set([...files, ...LATER].flatMap(folders));
  const rivals = [
    ...root.filter((p) =>
      /^(?:eslint\.config\.(?!mjs$)\w+|(?:vitest|playwright)\.config\.(?!ts$)\w+|vitest\.workspace\.\w+)$/.test(
        p,
      ),
    ),
    // Prettier takes the nearest one.
    ...paths.filter(
      (p) =>
        /(?:^|\/)(?:\.prettierrc(?:\.\w+)?|prettier\.config\.\w+)$/.test(p) &&
        p !== '.prettierrc.json' &&
        (!p.includes('/') || shared.has(dirname(p))),
    ),
  ];
  if (rivals.length)
    no(
      `these settings would be used in place of the factory's: ${rivals.join(', ')}`,
      'remove them on main, or keep them under another name and point your own scripts at that',
    );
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
    `\\b(?:npm|pnpm|yarn)\\s+${flags}(?:run(?:-script)?\\s+${flags})?["']?${names}${end}`,
    // `bun test` is Bun's own.
    `\\bbun\\s+${flags}run\\s+${flags}["']?${word}${end}`,
    `\\bnode\\s+${flags}--run[\\s=]["']?${word}${end}`,
    `\\b(?:npm-run-all|run-[sp]|concurrently)\\b[^\\n]*[\\s"':]${word}${end}`,
  ].some((pattern) => new RegExp(pattern).test(text));
}

const WORD = `(?:"[^"\n]*"|'[^'\n]*'|[^\\s;|&<>"']+)`;
/** `node` or `tsx` and its words, up to an operator or a redirect. */
const NODE = new RegExp(`\\b(?:node|tsx)((?:[ \\t]+(?!\\d*[<>])${WORD})*)`, 'g');
/** Node's options whose value may be the next word. */
const TAKES_VALUE =
  /^(?:-r|-C|--(?:require|import|loader|experimental-loader|conditions|env-file(?:-if-exists)?|input-type|title|test-(?:reporter(?:-destination)?|name-pattern|skip-pattern|concurrency|timeout|shard|isolation|global-setup|rerun-failures|coverage-\w+)))$/;

/**
 * The commands in a shell text that have Node run every test it can find: where each one ends.
 * @param {string} text
 * @param {string[]} paths  the repo's files, to tell a file from an option's value
 */
function testCommands(text, paths) {
  /** @type {number[]} */
  const ends = [];
  for (const { index, 0: command, 1: rest } of text.matchAll(NODE)) {
    /** @type {string[]} */
    const words = rest.match(new RegExp(WORD, 'g')) ?? [];
    let named = false;
    let after = '';
    for (const word of words) {
      const name = word.replace(/^["']|["']$/g, '').replace(/^\.\//, '');
      const isFile = /[/*]|\.\w+$/.test(name) || paths.some((p) => `${p}/`.startsWith(`${name}/`));
      // After an option that isn't known here, a word that is no file is taken for its value.
      if (!word.startsWith('-') && !TAKES_VALUE.test(after) && (!after || isFile)) named = true;
      after = word.startsWith('-') && !word.includes('=') ? word : '';
    }
    if (words.includes('--test') && !named) ends.push(index + command.length);
  }
  return ends;
}

/**
 * The test runners in a shell text that look through the whole repo, or take the factory's settings, because
 * the command names no file, folder or settings of its own.
 * @param {string} text
 * @param {string[]} paths
 */
function wideRunners(text, paths) {
  const found = [];
  const RUNNER = new RegExp(
    `(?<![\\w@/.:-])(jest|vitest|bun[ \\t]+test|deno[ \\t]+test)(?![\\w./:-])((?:[ \\t]+(?!\\d*[<>])${WORD})*)`,
    'g',
  );
  for (const [, runner, rest] of text.matchAll(RUNNER)) {
    const words = rest.match(new RegExp(WORD, 'g')) ?? [];
    const own = words.some((word) => {
      const name = word.replace(/^["']|["']$/g, '').replace(/^\.\//, '');
      return (
        /^(?:-c|-r|--(?:config|root|rootDir|roots|dir|testMatch|testRegex))(?:=|$)/.test(word) ||
        (!word.startsWith('-') &&
          (/[/*]|\.\w+$/.test(name) || paths.some((p) => `${p}/`.startsWith(`${name}/`))))
      );
    });
    if (!own) found.push(runner);
  }
  return [...new Set(found)];
}

/** @param {string} where @param {string} runner @returns {[string, string]} */
const wide = (where, runner) => [
  `${where} runs ${runner}, which would also find the factory's tests, or take its settings`,
  'have it name the folder of your own tests, or your settings with --config, on main, then try again',
];

/**
 * A workflow's text without its comments, and without the steps that run in a folder with a package.json of its own.
 * @param {string} text
 * @param {Map<string, string>} tree
 */
const rootSteps = (text, tree) =>
  text
    .replace(/^\s*(?:#|(?:- )?name:).*$/gm, '')
    .split(/^(?=\s*- )/m)
    .filter((step) => {
      const folder = /working-directory:\s*["']?(?:\.\/)?([^\s"']+?)\/?["']?\s*$/m.exec(step)?.[1];
      return !folder || !tree.has(`${folder}/package.json`);
    })
    .join('');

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
  if (typeof before !== 'object' || Object.values(before).some((c) => typeof c !== 'string')) {
    const problem = 'package.json has a script that is not text';
    problems.push({ problem, fix: 'correct it on main, then try again' });
    return { text: ours, notes: [], problems, renamed: [] };
  }
  const renamed = Object.keys(before).filter(
    (name) => name in template.scripts && before[name] !== template.scripts[name],
  );
  const patterns = testPatterns(paths);
  // Signs that the shell or Node's own patterns would read as something else.
  const odd = patterns.filter((p) => /[[\]{}?$`"!%]|[+@]\(|\*.*\*/.test(p));
  // With no tests yet, those that the owner adds at the root.
  const limit = (patterns.length ? patterns : ['*.test.js']).map((p) => ` "${p}"`).join('');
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
    // A script's pre and post scripts are run by name, so they move with it, and never hook the factory's.
    const hook = /^(pre|post)(.+)$/.exec(name);
    const moves =
      hook && hook[2] in template.scripts && before[hook[2]] !== template.scripts[hook[2]];
    const to = renamed.includes(name)
      ? `original:${name}`
      : hook && moves
        ? `${hook[1]}original:${hook[2]}`
        : name;
    let limited = command;
    for (const end of testCommands(command, paths).reverse())
      limited = limited.slice(0, end) + limit + limited.slice(end);
    for (const runner of wideRunners(command, paths)) {
      const [problem, fix] = wide(`the script "${name}"`, runner);
      problems.push({ problem, fix });
    }
    if (limited !== command && odd.length)
      problems.push({
        problem: `the script "${name}" runs "node --test", and it can't be limited to your tests, because of the names of ${some(odd)}`,
        fix: 'have the script name the tests to run, on main, then try again',
      });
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
  const inRoot = paths.filter((p) => !nested.some((folder) => p.startsWith(folder)));
  const COMMON_JS =
    /\brequire\s*\(\s*["'`]|\bmodule\.exports\b|\bexports\.\w|\b__(?:dirname|filename)\b/;
  const pages = pkg
    ? ''
    : inRoot
        .filter((p) => /\.html?$/.test(p))
        .map(read)
        .join('\n');
  const changed = inRoot.filter((p) => {
    const name = p.slice(p.lastIndexOf('/') + 1);
    if (pkg && name.endsWith('.js')) return true;
    if (pkg && name.endsWith('.ts')) return COMMON_JS.test(read(p));
    if (!name.includes('.')) {
      const text = read(p);
      return /^#!.*\bnode\b/.test(text) && COMMON_JS.test(text);
    }
    // Without a package.json they're mostly a page's own scripts, which Node never loads. A library
    // for both asks which of the two it is in.
    if (!name.endsWith('.js') || pages.includes(name)) return false;
    const text = read(p);
    return COMMON_JS.test(text) && !/\btypeof\s+(?:module|exports|require)\b/.test(text);
  });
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

/**
 * What a session must know about the owner's code, for CLAUDE.md, or ''.
 * @param {string[]} folders the factory's @param {boolean} code whether they had any
 * @param {boolean} tests whether they had `npm test`
 */
function ownersCode(folders, code, tests) {
  const script =
    "- `npm test` runs the factory's tests now. `npm run original:test` runs the owner's, as `npm test` did before.\n";
  if (!code) return tests ? `## From before the factory\n\n${script}` : '';
  const names = folders.filter((f) => !MIXED.includes(f)).map((f) => `\`${f}/\``);
  return `## The code from before the factory

This repo had code of its own when the factory was added. It's the owner's, and it isn't part of the product above.

- It's whatever is outside the factory's folders (${names.join(', ')}) and
  its settings files at the root, in \`.github/\` and in \`.claude/\`, and what \`existing\` in \`.factory/product.json\`
  lists inside those folders.
- Never move, rewrite or delete it, and never put the product's code beside it: \`pnpm factory:check\`, \`ci\` and the
  release skip everything there.
${tests ? script : ''}`;
}

/** Folders that hold the factory's files and the owner's, so that each of the factory's is named. */
const MIXED = ['.github', '.claude'];
/** @param {Map<string, unknown>} files the factory's @param {string[]} folders */
const ownIn = (files, folders) =>
  [...files.keys()].filter((f) => folders.includes(f.split('/')[0])).sort();

/** @param {string} path */
const escapeIgnore = (path) => path.replace(/[?[\]]/g, '\\$&');
/** GitHub's filter patterns have these signs of their own. @param {string} path */
const escapeFilter = (path) => path.replace(/[?+[\]!]/g, '\\$&');

/**
 * Has what the factory runs leave the owner's files alone: a change to them alone starts no release,
 * and their settings aren't type-checked. (ESLint reads the list from the settings itself.)
 * @param {{ files: Map<string, Buffer | string>, alone: string[], existing: string[], paths: string[], places: ReturnType<typeof factoryPlaces> }} input
 */
function leaveAlone({ files, alone, existing, paths, places }) {
  if (!alone.length) return;
  const file = '.github/workflows/release.yml';
  const text = files.get(file);
  if (text !== undefined) {
    const line = /^( *)paths-ignore: \[(.*)\]$/m.exec(String(text));
    if (!line) throw new Error(`${file} has no paths-ignore to add to`);
    const skipped = line[2].split(',').map((item) => item.trim().slice(1, -1));
    if (!skipped.includes(PRODUCT_FILE)) skipped.push(PRODUCT_FILE);
    skipped.push(...alone.map((p) => escapeFilter(p) + (p.endsWith('/') ? '**' : '')));
    // With code of the owner's, new files of theirs mustn't start a release either. GitHub takes no exception
    // from paths-ignore, so this says what does start one. The last match wins.
    const starts = [
      ...places.folders.filter((f) => !MIXED.includes(f)).map((folder) => `${folder}/**`),
      ...ownIn(files, MIXED),
      ...places.files.filter((name) => !MERGED.includes(name) || name === 'package.json'),
    ].filter((item) => !skipped.includes(item));
    const inside = skipped.filter((item) => places.folders.includes(item.split('/')[0]));
    const [key, items] = existing.length
      ? ['paths', [...starts, ...inside.filter((i) => !IDLE.includes(i)).map((i) => `!${i}`)]]
      : ['paths-ignore', skipped];
    const list = items.map((item) => `${line[1]}  - '${item.replace(/'/g, "''")}'`);
    files.set(
      file,
      String(text).replace(line[0], () => [`${line[1]}${key}:`, ...list].join('\n')),
    );
  }
  if (existing.length && files.has('tsconfig.json')) {
    const tsconfig = JSON.parse(String(files.get('tsconfig.json')));
    // The factory's own settings files, and none that the owner has or adds.
    const configs = places.files.filter((f) => f.endsWith('.config.ts') && !paths.includes(f));
    tsconfig.include = tsconfig.include.flatMap((/** @type {string} */ item) =>
      item === '*.config.ts' ? configs : [item],
    );
    files.set('tsconfig.json', `${JSON.stringify(tsconfig, null, 2)}\n`);
  }
}

/** @param {string} theirs @param {string} ours */
const joined = (theirs, ours) =>
  theirs.trim() ? `${theirs.replace(/\s*$/, '')}\n\n${ours}` : ours;
/** The lines that aren't blank or a comment. @param {string} text */
const added = (text) => text.split('\n').filter((line) => line && !line.startsWith('#'));

/**
 * Each file of this name in the repo, with the root's as given.
 * @param {string[]} paths @param {(p: string) => string} read @param {string} name @param {string} root
 */
const nestedFiles = (paths, read, name, root) => {
  const nested = paths.filter((p) => p.endsWith(`/${name}`));
  return new Map([[name, root], ...nested.map((p) => /** @type {const} */ ([p, read(p)]))]);
};

/**
 * Asks git about paths in a new repo in a temporary folder, so that the owner's repo and their own git
 * settings play no part.
 * @param {Map<string, string>} rules  the files that git reads for it
 * @param {string[]} paths
 * @param {string[]} args
 */
function askGit(rules, paths, args) {
  const dir = mkdtempSync(join(tmpdir(), 'factory-ask-'));
  try {
    gitIn(dir, ['init', '-q']);
    // Without them, git can't tell that a name is a folder.
    for (const folder of new Set([...paths, ...rules.keys()].flatMap(folders)))
      mkdirSync(join(dir, folder), { recursive: true });
    for (const [file, text] of rules) writeFileSync(join(dir, file), text);
    const none = ['-c', 'core.excludesFile=', '-c', 'core.attributesFile='];
    const input = paths.map((p) => `${p}\0`).join('');
    const { out, err } = gitIn(dir, [...none, ...args], { input });
    // check-ignore exits 1 when nothing is ignored, so its exit code doesn't tell.
    if (/^(?:fatal|error):/m.test(err)) throw new Error(`git ${args[0]} failed: ${err}`);
    return out.split('\0');
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

/** The files that wouldn't keep their line endings. @param {Map<string, string>} rules @param {string[]} paths */
function lineEndings(rules, paths) {
  const args = ['check-attr', '-z', '--stdin', 'eol', 'working-tree-encoding', 'filter'];
  const fields = askGit(rules, paths, args);
  const found = new Set();
  for (let i = 0; i + 2 < fields.length; i += 3) {
    const [path, name, value] = fields.slice(i, i + 3);
    if (name === 'eol' ? value === 'crlf' : !['unspecified', 'unset'].includes(value))
      found.add(path);
  }
  return [...found];
}

/**
 * Which of these paths git would ignore, and by which rule.
 * @param {Map<string, string>} rules
 * @param {string[]} paths
 */
function ignored(rules, paths) {
  const fields = askGit(rules, paths, ['check-ignore', '--no-index', '-z', '-v', '--stdin']);
  const found = [];
  for (let i = 0; i + 3 < fields.length; i += 4)
    if (!fields[i + 2].startsWith('!'))
      found.push({ file: fields[i], rule: fields[i + 2], path: fields[i + 3] });
  return found;
}

/**
 * Lines that keep git seeing the owner's files where the factory's rules would hide them, such as a
 * site's own dist/. Files that may hold a secret stay hidden: git keeps the ones it has.
 * @param {string[]} paths @param {(p: string) => string} read
 * @param {string} theirs @param {string} ours
 */
function keepTracked(paths, read, theirs, ours) {
  const before = new Set(
    ignored(nestedFiles(paths, read, '.gitignore', theirs), paths).map((h) => h.path),
  );
  const secrets = ours.split('\n').filter((l) => /^(?:\.env|\*\.|credentials|\*service)/.test(l));
  /** @type {string[]} */
  const lines = [];
  // One folder may be inside another that is hidden too.
  for (let round = 0; round < 20; round += 1) {
    const text = joined(theirs, ours + lines.map((l) => `${l}\n`).join(''));
    const now = ignored(nestedFiles(paths, read, '.gitignore', text), paths).filter(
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

/**
 * Makes the adoption's commit on factory/adopt, on top of main, in a temporary worktree. Nothing of the
 * checkout changes, and nothing at all when it can't be made.
 * @param {Repo} repo
 * @param {Adoption} adoption
 * @param {{ platforms: string[], env?: NodeJS.ProcessEnv }} options
 * @returns {{ sha: string, problems: Problem[] }}
 */
export function commitAdoption(repo, adoption, { platforms, env = process.env }) {
  clearStopped(repo.root, env);
  const temp = realpathSync(mkdtempSync(join(tmpdir(), WORKTREE)));
  writeFileSync(join(temp, 'pid'), String(process.pid));
  const dir = join(temp, 'repo');
  // The owner's own git hooks aren't for this commit, and large files aren't needed for it.
  const quiet = ['-c', `core.hooksPath=${join(temp, 'no-hooks')}`];
  const inside = { ...env, GIT_LFS_SKIP_SMUDGE: '1' };
  const git = (/** @type {string} */ cwd, /** @type {string[]} */ ...args) => {
    const r = gitIn(cwd, [...quiet, ...args], { env: inside });
    if (!r.ok) throw new AdoptError(`git ${args[0]} failed: ${r.err || r.out.trim()}`);
    return r.out.trim();
  };
  try {
    git(repo.root, 'worktree', 'add', '-q', '--detach', dir, repo.base);
    for (const [file, contents] of adoption.files) {
      mkdirSync(dirname(join(dir, file)), { recursive: true });
      writeFileSync(join(dir, file), contents);
    }
    // A script of the owner's, such as one that sets up git hooks, isn't to run here.
    const failed = pnpmInstall(dir, inside, ['--ignore-scripts', '--no-frozen-lockfile']);
    if (failed) throw new AdoptError(failed);
    allowBuilds(dir);
    tidy(dir, [
      'spec/INTENT.md',
      'pnpm-workspace.yaml',
      'tsconfig.json',
      '.github/workflows/release.yml',
      ...MERGED,
    ]);

    // By name, since adding everything could rewrite the line endings of the owner's files.
    const sparse = gitIn(dir, ['config', '--bool', 'core.sparseCheckout']).out.trim() === 'true';
    git(dir, 'add', '-f', ...(sparse ? ['--sparse'] : []), '--', ...adoption.files.keys());
    const touched = git(dir, 'diff', '--cached', '--name-only', '-z').split('\0').filter(Boolean);
    const allowed = new Set([...adoption.added, ...Object.keys(adoption.merged)]);
    const other = touched.filter((file) => !allowed.has(file));
    if (other.length) throw new Error(`it would have changed ${other.join(', ')}`);
    git(
      ...[dir, ...identity(repo, inside), 'commit', '-q', '-m', 'chore: add the factory'],
      ...[
        '-m',
        `Existing files stay as they are, except ${Object.keys(adoption.merged).join(', ') || 'none'}.`,
      ],
      ...['-m', `factory plugin ${pluginVersion()}; platforms: ${platforms.join(', ')}`],
      ...['-m', ADOPT_TRAILER],
    );
    const sha = git(dir, 'rev-parse', 'HEAD');
    git(repo.root, 'branch', '--no-track', '-f', ADOPT_BRANCH, sha);
    return { sha, problems: [] };
  } catch (err) {
    if (!(err instanceof AdoptError)) throw err;
    return { sha: '', problems: [{ problem: err.message, fix: 'put that right, then try again' }] };
  } finally {
    gitIn(repo.root, ['worktree', 'remove', '--force', dir], { env });
    rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

class AdoptError extends Error {}

/** How the script's temporary folders start. */
const WORKTREE = 'factory-adopt-';

/** Removes the worktree of a run that was stopped half-way. @param {string} root @param {NodeJS.ProcessEnv} env */
function clearStopped(root, env) {
  const { out } = gitIn(root, ['worktree', 'list', '--porcelain'], { env });
  for (const [, dir] of out.matchAll(/^worktree (.+)$/gm)) {
    const temp = dirname(dir);
    if (!basename(temp).startsWith(WORKTREE) || !existsSync(join(temp, 'pid'))) continue;
    try {
      process.kill(Number(readFileSync(join(temp, 'pid'), 'utf8')), 0);
    } catch {
      gitIn(root, ['worktree', 'remove', '--force', dir], { env });
      rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  }
}

/**
 * Lets the owner's packages run their install scripts, as npm does. pnpm fails an install over each one that
 * pnpm-workspace.yaml doesn't mention.
 * @param {string} dir
 */
function allowBuilds(dir) {
  const state = join(dir, 'node_modules', '.modules.yaml');
  if (!existsSync(state)) return;
  // pnpm writes it as JSON.
  /** @type {string[]} */
  const pending = JSON.parse(readFileSync(state, 'utf8')).pendingBuilds ?? [];
  const file = join(dir, 'pnpm-workspace.yaml');
  const text = readFileSync(file, 'utf8');
  const names = new Set(pending.map((id) => /^(@?[^@]+)@/.exec(id)?.[1] ?? '').filter(Boolean));
  const lines = [...names]
    .filter((name) => !text.includes(`'${name}':`))
    .sort()
    .map((name) => `  '${name}': true\n`);
  if (!lines.length) return;
  const block = `# Packages that the repo had already run their install scripts, as before.\n`;
  writeFileSync(
    file,
    /^allowBuilds:\n/m.test(text)
      ? text.replace(/^allowBuilds:\n/m, (line) => `${line}  ${block}${lines.join('')}`)
      : `${text}\n${block}allowBuilds:\n${lines.join('')}`,
  );
}

/** The packages that the adoption's commit lets run install scripts. @param {string} text pnpm-workspace.yaml */
export const allowedBuilds = (text) =>
  [...text.matchAll(/^ {2}'?([^':\s]+)'?: true$/gm)].map(([, name]) => name);

/** Has git ignore the intent file, which waits in the checkout. @param {string} root @param {NodeJS.ProcessEnv} [env] */
export function ignoreIntent(root, env = process.env) {
  const path = gitIn(root, ['rev-parse', '--git-path', 'info/exclude'], { env }).out.trim();
  const file = resolve(root, path);
  const text = existsSync(file) ? readFileSync(file, 'utf8') : '';
  if (text.split(/\r?\n/).includes(`/${ADOPT_INTENT}`)) return;
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, `${text && !text.endsWith('\n') ? '\n' : ''}/${ADOPT_INTENT}\n`);
}

/** Who commits when git doesn't know: GitHub's no-reply address, which shows no one's own. @param {Repo} repo @param {NodeJS.ProcessEnv} env */
function identity(repo, env) {
  if (gitIn(repo.root, ['var', 'GIT_COMMITTER_IDENT'], { env }).ok) return [];
  const me = ghJson(['api', 'user'], { cwd: repo.root, env });
  const email = `${me.id}+${me.login}@users.noreply.github.com`;
  return ['-c', `user.name=${me.login}`, '-c', `user.email=${email}`];
}

/** Formats what the product's own check would complain of. @param {string} dir @param {string[]} files */
function tidy(dir, files) {
  const prettier = join(dir, 'node_modules', 'prettier', 'bin', 'prettier.cjs');
  if (!existsSync(prettier)) return;
  const there = files.filter((file) => existsSync(join(dir, file)));
  const args = [prettier, '--write', '--ignore-unknown', ...there];
  const r = spawnSync(process.execPath, args, { cwd: dir, encoding: 'utf8' });
  if (r.status !== 0) throw new AdoptError(`Prettier failed: ${(r.stderr ?? '').trim()}`);
}
