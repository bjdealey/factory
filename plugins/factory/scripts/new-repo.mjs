#!/usr/bin/env node
// @ts-check
// Creates a product repo (SPEC-bootstrap), called by Define once the name and platforms are
// known: renders the templates, installs the guard hooks, makes the first commit on main,
// creates develop, pushes both, creates the labels and the ledger, then prints the protection
// command (for the owner to run) and the product's setup checklist.
//
// Everything that can fail is checked before anything is created on GitHub. The repo is
// public by default, because rulesets and environments need GitHub Pro on private repos.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import {
  allSteps,
  checkStep,
  defaultExec,
  formatNext,
  formatResults,
  nextStep,
  selectSteps,
} from './lib/checklist.mjs';
import { GitHubUnavailableError, ghJson, ghRun, ghSucceeds } from './lib/gh.mjs';
import { installHooks } from './lib/hooks.mjs';
import { PLUGIN_ROOT, factoryRepo, pluginVersion } from './lib/plugin.mjs';
import { pnpmInstall } from './lib/pnpm.mjs';
import {
  PRODUCT_FILE,
  ProductError,
  extensionSettings,
  mobileSettings,
  newExtensionKey,
  platformProblem,
} from './lib/product.mjs';
import {
  TEMPLATES_DIR,
  TemplateError,
  operateSources,
  renderTemplates,
  templateValues,
} from './lib/templates.mjs';

const USAGE = `usage: node new-repo.mjs --name <name> --platforms <web|web,api|mobile|extension> [--visibility public|private]
                         [--dir <folder>] [--owner <owner>] [--title "<title>"] [--description "<text>"]
                         mobile also needs: --app-id <com.example.name> --stores <ios,android>
                         extension also needs: --sites <https://www.example.com/*,…>, and takes --permissions <alarms,notifications>
  --dir    where to create it (default: ./<name>; must not be inside another git repo)
exit codes: 0 created, 1 failed (the output says how far it got), 2 bad usage, 4 GitHub unreachable`;

class Failure extends Error {}

/** @param {string} text */
const say = (text) => process.stdout.write(`${text}\n`);

/**
 * Runs git, returning stdout; throws Failure with git's message.
 * @param {string[]} args
 * @param {string} cwd
 * @param {NodeJS.ProcessEnv} env
 */
function git(args, cwd, env) {
  try {
    return execFileSync('git', args, {
      cwd,
      env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (err) {
    const e = /** @type {{ stderr?: string, message?: string }} */ (err);
    throw new Failure(
      `git ${args[0]} failed: ${
        String(e.stderr || e.message)
          .trim()
          .split('\n')[0]
      }`,
    );
  }
}

/**
 * Whether `dir` (or its nearest existing parent) is inside a git work tree.
 * @param {string} dir
 * @param {NodeJS.ProcessEnv} env
 */
function insideGitRepo(dir, env) {
  let at = dir;
  while (!existsSync(at) && dirname(at) !== at) at = dirname(at);
  const r = spawnSync('git', ['rev-parse', '--is-inside-work-tree'], {
    cwd: at,
    env,
    encoding: 'utf8',
  });
  return r.status === 0 && r.stdout.trim() === 'true';
}

/**
 * @param {string[]} argv
 * @returns {number}
 */
function main(argv) {
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      options: {
        name: { type: 'string' },
        platforms: { type: 'string' },
        visibility: { type: 'string', default: 'public' },
        dir: { type: 'string' },
        owner: { type: 'string' },
        title: { type: 'string' },
        description: { type: 'string' },
        'app-id': { type: 'string' },
        stores: { type: 'string' },
        sites: { type: 'string' },
        permissions: { type: 'string' },
      },
    }));
  } catch (err) {
    process.stderr.write(`${err instanceof Error ? err.message : err}\n${USAGE}\n`);
    return 2;
  }
  const list = (/** @type {string | undefined} */ text) =>
    (text ?? '')
      .split(',')
      .map((p) => p.trim())
      .filter(Boolean);
  const platforms = list(values.platforms);
  const problem = platformProblem(platforms);
  if (
    !values.name ||
    !platforms.length ||
    problem ||
    !['public', 'private'].includes(values.visibility)
  ) {
    process.stderr.write(`${problem ? `${problem}\n` : ''}${USAGE}\n`);
    return 2;
  }
  const isMobile = platforms.includes('mobile');
  if (!isMobile && (values['app-id'] !== undefined || values.stores !== undefined)) {
    process.stderr.write(`--app-id and --stores are only for mobile\n${USAGE}\n`);
    return 2;
  }
  const isExtension = platforms.includes('extension');
  if (!isExtension && (values.sites !== undefined || values.permissions !== undefined)) {
    process.stderr.write(`--sites and --permissions are only for an extension\n${USAGE}\n`);
    return 2;
  }
  if (values.owner !== undefined && !/^[\w.-]+$/.test(values.owner)) {
    process.stderr.write(`--owner must be a GitHub user or organisation name\n${USAGE}\n`);
    return 2;
  }
  /** @type {NodeJS.ProcessEnv} */
  const env = { ...process.env };
  delete env.FACTORY_DIR; // the ledger belongs to the new repo
  /** @type {string[]} */
  const done = [];
  let step = 'checking';

  try {
    let mobile;
    let extension;
    /** @type {Record<string, string>} */
    let product;
    try {
      if (isMobile) mobile = mobileSettings(values['app-id'], list(values.stores));
      if (isExtension)
        extension = extensionSettings(
          list(values.sites),
          list(values.permissions),
          newExtensionKey(),
        );
      product = templateValues({
        name: values.name,
        title: values.title,
        description: values.description,
        owner: values.owner ?? 'placeholder',
        factoryRepo: factoryRepo(),
        mobile,
      });
    } catch (err) {
      if (err instanceof TemplateError || err instanceof ProductError) {
        process.stderr.write(`${err.message}\n${USAGE}\n`);
        return 2;
      }
      throw err;
    }
    const me = ghJson(['api', 'user'], { env });
    const owner = values.owner ?? String(me.login);
    product = { ...product, owner, repo: `${owner}/${product.name}` };
    const repo = product.repo;
    const dir = resolve(values.dir ?? product.name);

    if (ghSucceeds(['repo', 'view', repo, '--json', 'name'], { env }).ok) {
      throw new Failure(`${repo} already exists on GitHub`);
    }
    if (existsSync(dir) && readdirSync(dir).length)
      throw new Failure(`${dir} exists and isn't empty`);
    if (insideGitRepo(dirname(dir), env)) {
      throw new Failure(
        `${dir} would be inside another git repo — pass --dir with a folder outside it`,
      );
    }
    if (values.visibility === 'private') {
      say(
        '⚠️  Private repo: rulesets and the production environment need GitHub Pro; protect-repo will report ❌ without it.',
      );
    }

    step = 'rendering the templates';
    say(`→ Rendering templates into ${dir}`);
    mkdirSync(dir, { recursive: true });
    const sources = [
      join(TEMPLATES_DIR, 'common'),
      ...platforms.map((p) => join(TEMPLATES_DIR, p)),
      ...operateSources(platforms),
    ].filter((s) => existsSync(s));
    const files = renderTemplates(sources, dir, product);
    const hooks = installHooks(dir);
    const { name, title, description, factoryRepo: factory } = product;
    writeFileSync(
      join(dir, PRODUCT_FILE),
      `${JSON.stringify(
        {
          ...{ name, title, owner, repo, description, factoryRepo: factory },
          platforms,
          mobile,
          extension,
          visibility: values.visibility,
          factoryVersion: pluginVersion(),
          createdAt: env.FACTORY_NOW ?? new Date().toISOString(),
        },
        null,
        2,
      )}\n`,
    );
    done.push(`rendered ${files.length} files and guard hooks ${hooks} into ${dir}`);

    step = 'installing dependencies';
    say('→ pnpm install (creates the lockfile CI installs from)');
    const failed = pnpmInstall(dir, env);
    if (failed) throw new Failure(failed);
    done.push('installed dependencies');

    step = 'making the first commit';
    say('→ First commit on main');
    git(['init', '-q', '-b', 'main'], dir, env);
    // GitHub's no-reply address, so a public repo never shows a personal email.
    git(['config', 'user.email', `${me.id}+${me.login}@users.noreply.github.com`], dir, env);
    if (
      spawnSync('git', ['config', 'user.name'], { cwd: dir, env, encoding: 'utf8' }).status !== 0
    ) {
      git(['config', 'user.name', String(me.login)], dir, env);
    }
    git(['add', '-A'], dir, env);
    git(
      [
        'commit',
        '-q',
        '-m',
        `chore: start ${product.name} from the factory templates`,
        '-m',
        `factory plugin ${pluginVersion()}, guard hooks ${hooks}; platforms: ${platforms.join(', ')}`,
      ],
      dir,
      env,
    );
    git(['branch', 'develop'], dir, env);
    done.push('committed on main and created develop (local)');

    step = 'creating the GitHub repo';
    say(`→ Creating ${repo} (${values.visibility})`);
    ghRun(
      ['repo', 'create', repo, `--${values.visibility}`, '--description', product.description],
      { env },
    );
    done.push(`created ${repo} on GitHub`);
    const url = ghRun(['repo', 'view', repo, '--json', 'url', '--jq', '.url'], { env }).trim();

    step = 'pushing main and develop';
    say('→ Pushing main and develop');
    git(['remote', 'add', 'origin', url], dir, env);
    git(['push', '-q', '-u', 'origin', 'main'], dir, env);
    git(['push', '-q', '-u', 'origin', 'develop'], dir, env);
    done.push('pushed main and develop');

    step = 'creating labels';
    const labels = JSON.parse(readFileSync(join(dir, 'labels.json'), 'utf8'));
    say(`→ Creating ${labels.length} labels`);
    for (const l of labels) {
      ghRun(
        [
          'label',
          'create',
          l.name,
          '--color',
          l.color,
          '--description',
          l.description,
          '--force',
          '--repo',
          repo,
        ],
        {
          env,
        },
      );
    }
    done.push(`created ${labels.length} labels`);

    step = 'creating the ledger';
    execFileSync(
      process.execPath,
      [
        join(PLUGIN_ROOT, 'scripts', 'ledger.mjs'),
        'init',
        '--product',
        product.name,
        '--repo',
        repo,
        '--platforms',
        platforms.join(','),
      ],
      { cwd: dir, env, stdio: ['ignore', 'pipe', 'pipe'] },
    );
    done.push('created .factory/ledger.json (stage define)');

    const root = PLUGIN_ROOT.replace(/\\/g, '/').replace(/\/$/, '');
    const steps = selectSteps(allSteps(), {
      scope: 'product',
      platforms,
      values: { repo, name: repo.split('/')[1] ?? '', pluginRoot: root },
    });
    const exec = defaultExec(env);
    say('');
    say(`✅ ${repo} is ready at ${dir}`);
    say('');
    say('Next, in your own terminal (Claude is not allowed to change protection):');
    say(`  node "${root}/scripts/protect-repo.mjs" ${repo}`);
    say('');
    say(`Setup checklist for ${repo}:`);
    const results = steps.map((s) => checkStep(s, { exec }));
    const shown = { product: repo, pluginRoot: root };
    say(formatResults(results, shown));
    say('');
    say(
      `Check it again any time: node "${root}/scripts/setup-check.mjs" --product ${repo} --platforms ${platforms.join(',')}`,
    );
    const { next, note } = nextStep(results);
    if (next || note) say('');
    if (next) say(formatNext(next, shown));
    else if (note) say(note);
    return 0;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    process.stderr.write(`new-repo failed while ${step}: ${message}\n`);
    if (done.length)
      process.stderr.write(`Done before that:\n${done.map((d) => `  - ${d}`).join('\n')}\n`);
    return err instanceof GitHubUnavailableError && step === 'checking' ? 4 : 1;
  }
}

process.exitCode = main(process.argv.slice(2));
