// @ts-check
// The PR that adds the factory to a repo with code (spec/interfaces.md, "scripts/adopt-repo.mjs"). Only
// the owner merges it, so it says all that it adds and what it could affect.
import { GitHubUnavailableError, ghRun } from './gh.mjs';
import { AFTER_MERGE } from './adoption.mjs';
import { ADOPT_BRANCH, allowedBuilds, gitIn } from './adopt.mjs';

/**
 * Pushes the adoption's branch, unless GitHub has it, and opens its PR, unless there is one. Returns the PR's
 * link. Throws GitHubUnavailableError when GitHub refuses either: the branch stays.
 * @param {import('./adopt.mjs').Repo} repo
 * @param {import('./adopt.mjs').Adoption} adoption
 * @param {{ title: string, env?: NodeJS.ProcessEnv }} options
 */
export function openAdoption(repo, adoption, { title, env = process.env }) {
  if (repo.pr) return repo.pr;
  if (!repo.started) {
    // The owner's own hook would run their tests on it, or stop it.
    const push = ['push', '-q', '--no-verify', '--no-recurse-submodules', 'origin'];
    const pushed = gitIn(repo.root, [...push, `refs/heads/${ADOPT_BRANCH}`], { env });
    if (!pushed.ok)
      throw new GitHubUnavailableError(`${ADOPT_BRANCH} couldn't be pushed: ${pushed.err}`);
  }
  const { name } = repo;
  const at = repo.tip || `refs/heads/${ADOPT_BRANCH}`;
  const workspace = gitIn(repo.root, ['show', `${at}:pnpm-workspace.yaml`], { env });
  const builds = workspace.ok ? allowedBuilds(workspace.out) : [];
  const subject = `Add the factory for ${title}`;
  const out = ghRun(
    [
      'pr',
      'create',
      '--repo',
      name,
      '--base',
      'main',
      '--head',
      ADOPT_BRANCH,
      '--title',
      subject,
      '--body-file',
      '-',
    ],
    { cwd: repo.root, env, input: adoptionBody(adoption, builds, repo.pages) },
  );
  return out.trim().split('\n').at(-1) ?? '';
}

/** @param {string[]} items */
const bullets = (items) => items.map((item) => `- ${item}`).join('\n');
/** GitHub takes 65,536 characters, so a very long list ends with a count. @param {string[]} items */
const short = (items) =>
  items.length > 150 ? [...items.slice(0, 150), `and ${items.length - 150} more`] : items;
/** @param {string[]} items */
const few = (items) => short(items).join(', ');
/** @param {string} text */
const code = (text) => (text.includes('`') ? `\`\` ${text} \`\`` : `\`${text}\``);

/**
 * @param {import('./adopt.mjs').Adoption} adoption
 * @param {string[]} builds  the packages that run an install script
 * @param {import('./adopt.mjs').Pages | null} source  how GitHub builds the site
 */
export function adoptionBody({ added, merged, existing, renamed, live, jekyll }, builds, source) {
  const { from, branch, folder } = source ?? { from: 'branch', branch: 'main', folder: '' };
  const guess =
    from === 'unknown' && jekyll.kind !== 'workflow'
      ? 'How it is built couldn\'t be read, so look under Settings, then Pages. If that says "Deploy from a branch", `main` and `/ (root)`, this holds; for anything else, the new files could be on the site: '
      : '';
  const pages = live.some(({ kind }) => kind === 'pages');
  const workflows = live.filter(({ kind }) => kind === 'workflow').map(({ what }) => code(what));
  const names = Object.keys(merged);
  const file = code(`${folder}_config.yml`);
  const site = {
    added: `There is no ${file}, so this PR adds one that keeps the new files out of the site. Everything else is served as before.`,
    workflow:
      'A workflow of yours publishes it, and decides when, and what is on it. If it publishes the whole repo, the new files will be there too: to avoid that, have it publish only the site. There are no secrets in them.',
    elsewhere: `It's built from the branch ${code(branch)}, which this PR doesn't change.`,
    'add-lines': `Its ${file} stays as it is, so the new files would be on the site too. To keep them out, add these lines under \`exclude:\` there, on \`main\`. You can do that before you merge:\n\n\`\`\`yaml\n${jekyll.lines.map((line) => `  - ${line}\n`).join('')}\`\`\`\n`,
    'all-served': `It has a \`.nojekyll\`, so GitHub serves every file in ${folder ? code(folder) : 'the repo'}, and will serve the new ones there too. There are no secrets in them.`,
    none: '',
  }[jekyll.kind];
  const later = existing.length
    ? ' The same goes for files you add beside it later: the factory checks only its own folders, such as `apps/`, `packages/` and `scripts/`, and its own files.'
    : '';
  const ownTests = renamed.includes('test')
    ? " **`npm test` now runs the factory's tests, and `npm run original:test` runs yours**, so correct any README that says otherwise."
    : '';
  return `This adds the factory's files to the repo. No existing file is moved, deleted or replaced.
**Only you merge it.** It doesn't start the factory's own release.

## What changes

${bullets([
  `${added.length} new files (listed below).`,
  names.length
    ? `${names.length} existing ${names.length > 1 ? 'files are' : 'file is'} changed only as listed here: ${names.map(code).join(', ')}.`
    : 'No existing file changes.',
])}
${names.map((file) => `\n**${code(file)}**\n\n${bullets(short(merged[file].map(code)))}\n`).join('')}
<details><summary>New files</summary>

${bullets(short(added.map(code)))}

</details>

## What to check before you merge

${bullets([
  ...(renamed.length
    ? [
        `**Renamed scripts:** ${renamed.map((name) => `${code(name)} is now ${code(`original:${name}`)}`).join(', ')}. If a host outside GitHub, such as Netlify or Vercel, runs one of them, give it the script's own command there before you merge: that works before and after.`,
      ]
    : []),
  `**A host that builds from this repo** will find \`pnpm-lock.yaml\` and a script called \`build\`, and may start to use them. If you have one, set its commands there first.`,
  ...(builds.length
    ? [
        `**Install scripts:** ${builds.map(code).join(', ')} ${builds.length > 1 ? 'run one' : 'runs one'} when installed, as with npm. \`pnpm-workspace.yaml\` allows it. Change \`true\` to \`false\` there for any you don't trust.`,
      ]
    : []),
  ...(pages ? [`**The live site:** GitHub Pages serves this repo. ${guess}${site}`.trim()] : []),
  ...(workflows.length
    ? [
        `**Your workflows** stay as they are: ${few(workflows)}. Those for pull requests run on this one too, so see that they pass. **Any that runs on a push to \`main\`, such as a deploy or a publish, runs when you merge.**`,
      ]
    : []),
])}

## What is different afterwards

- **Your existing code isn't checked by the factory**, and your existing tests aren't part of \`ci\`. Run them yourself, or keep the workflow that does.${later}${ownTests}
- Once \`main\` is protected, which is a setup step of yours, every change to it needs a PR with a green \`ci\`, also a change to your existing files.

## Next

${AFTER_MERGE}

🤖 Generated with [Claude Code](https://claude.com/claude-code)
`;
}
