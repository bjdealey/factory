// @ts-check
// What the ledger means for a person: the one next action, issue counts, and the short summary
// the SessionStart hook prints. Shared by hooks/session-start.mjs, scripts/status.mjs and the
// resume skill, so they can never disagree. Pure functions: no I/O.

/** @typedef {import('./ledger-core.mjs').Ledger} Ledger */
/**
 * @typedef {{
 *   who: 'you' | 'claude' | 'nobody',
 *   text: string,
 *   command: string | null,
 *   url: string | null
 * }} NextAction
 */

const ISSUE_ORDER = ['done', 'in-progress', 'ready', 'planned', 'blocked'];

/**
 * The plugin skill behind each command a next action can name, and the task in
 * tasks/todo.md that builds it. Until that skill exists, the command is reported as
 * "arrives with <task>" instead of being run.
 * @type {Record<string, { skill: string, task: string }>}
 */
export const COMMANDS = {
  '/factory:start': { skill: 'start', task: 'T35' },
  '/factory:build': { skill: 'build', task: 'T41' },
  '/factory:verify': { skill: 'verify', task: 'T45' },
  '/factory:resume': { skill: 'resume', task: 'T12' },
};

/**
 * @param {string} command e.g. "/factory:start --continue"
 * @returns {{ skill: string, task: string, args: string } | null}
 */
export function commandSkill(command) {
  const [name, ...args] = command.split(' ');
  const known = COMMANDS[name];
  return known ? { ...known, args: args.join(' ') } : null;
}

/**
 * @param {string} repo owner/name
 * @param {number} pr
 * @returns {string}
 */
export function prUrl(repo, pr) {
  return `https://github.com/${repo}/pull/${pr}`;
}

/**
 * @param {string} repo
 * @param {number} issue
 * @returns {string}
 */
export function issueUrl(repo, issue) {
  return `https://github.com/${repo}/issues/${issue}`;
}

/**
 * The single next step, and who takes it.
 * @param {Ledger} ledger
 * @returns {NextAction}
 */
export function nextAction(ledger) {
  const { gate1, gate2 } = ledger.gates;
  // An app has no staging and no production.
  const mobile = ledger.platforms?.includes('mobile');
  // Nor has an extension: it's a zip on GitHub.
  const extension = ledger.platforms?.includes('extension');
  switch (ledger.stage) {
    case 'define':
      return {
        who: 'claude',
        text: 'Finish Define, up to the spec, the plan and the issues, and open the spec PR.',
        command: '/factory:start --continue',
        url: null,
      };
    case 'gate1':
      if (!gate1) {
        return {
          who: 'claude',
          text: 'Open the spec PR.',
          command: '/factory:start --continue',
          url: null,
        };
      }
      if (gate1.state === 'passed') {
        return {
          who: 'claude',
          text: `The spec PR #${gate1.pr} merged. Make its issues ready, then build them.`,
          command: '/factory:start --wait',
          url: null,
        };
      }
      return {
        who: 'you',
        text: `Gate 1: review the spec PR #${gate1.pr}; merging it approves the spec, plan and issues.`,
        command: null,
        url: prUrl(ledger.repo, gate1.pr),
      };
    case 'build': {
      const left = ledger.issues.filter(
        (i) => i.state === 'ready' || i.state === 'in-progress',
      ).length;
      return {
        who: 'claude',
        text: `Build the ${left} remaining issue(s).`,
        command: '/factory:build',
        url: null,
      };
    }
    case 'verify':
      return {
        who: 'claude',
        text: extension
          ? 'Verify develop by building its preview here, and open the release PR.'
          : mobile
            ? 'Verify develop by its preview run and open the release PR.'
            : 'Verify develop on staging and open the release PR.',
        command: '/factory:verify',
        url: null,
      };
    case 'gate2':
      if (!gate2) {
        return {
          who: 'claude',
          text: 'Open the release PR.',
          command: '/factory:verify',
          url: null,
        };
      }
      if (gate2.state === 'passed') {
        return {
          who: 'claude',
          text: `The release PR #${gate2.pr} merged. Watch its release until it's published.`,
          command: '/factory:verify',
          url: null,
        };
      }
      return {
        who: 'you',
        text: `Gate 2: read the release dossier and merge the release PR #${gate2.pr} to ${extension ? 'publish it as a zip on GitHub' : mobile ? 'send it to testers' : 'ship to production'}.`,
        command: null,
        url: prUrl(ledger.repo, gate2.pr),
      };
    case 'released':
    case 'operate': {
      const version = ledger.release ? ` ${ledger.release.tag}` : '';
      return {
        who: 'nobody',
        text: `Released${version}${extension ? ' as a zip on GitHub' : mobile ? ' to testers' : ''}. Support runs in the cloud tasks; nothing needs doing. To add a feature, run /factory:start "<feature>".`,
        command: null,
        url: null,
      };
    }
    case 'blocked': {
      const blocked = ledger.blocked;
      const reason = blocked?.reason ?? 'unknown reason';
      return {
        who: 'you',
        text: `Blocked: ${reason}. Fix that, then run /factory:resume.`,
        command: null,
        url: blocked?.issue ? issueUrl(ledger.repo, blocked.issue) : null,
      };
    }
    default:
      return {
        who: 'claude',
        text: 'Unknown stage; run /factory:resume.',
        command: '/factory:resume',
        url: null,
      };
  }
}

/**
 * Issue counts in pipeline order, e.g. "1 done, 1 in progress, 1 ready, 1 blocked".
 * @param {Ledger} ledger
 * @returns {string}
 */
export function issueCounts(ledger) {
  /** @type {Record<string, number>} */
  const counts = {};
  for (const issue of ledger.issues) counts[issue.state] = (counts[issue.state] ?? 0) + 1;
  return ISSUE_ORDER.filter((state) => counts[state])
    .map((state) => `${counts[state]} ${state.replace('-', ' ')}`)
    .join(', ');
}

/**
 * The summary the SessionStart hook prints: at most 6 lines.
 * @param {Ledger} ledger
 * @param {(skill: string) => boolean} [hasSkill] whether this plugin version has the skill
 * @returns {string[]}
 */
export function sessionSummary(ledger, hasSkill = () => true) {
  const next = nextAction(ledger);
  const lines = [`factory: ${ledger.product} (${ledger.repo}) is at stage "${ledger.stage}".`];
  if (ledger.blocked) {
    const issue = ledger.blocked.issue ? ` (issue #${ledger.blocked.issue})` : '';
    lines.push(`Blocked since ${ledger.blocked.since.slice(0, 10)}${issue}.`);
  }
  const counts = issueCounts(ledger);
  if (counts) lines.push(`Issues: ${counts}.`);
  const who = { you: 'You', claude: 'Claude', nobody: 'Nobody' }[next.who];
  lines.push(`Next (${who}): ${next.text}${next.url ? ` ${next.url}` : ''}`);
  if (next.command) {
    const target = commandSkill(next.command);
    const pending = target && !hasSkill(target.skill) ? ` (arrives with ${target.task})` : '';
    lines.push(`Command: ${next.command}${pending}`);
  }
  lines.push('Details: /factory:status');
  return lines.slice(0, 6);
}

/**
 * Agent calls in runs that started in the 7 days before `now`.
 * @param {Ledger} ledger
 * @param {string} now
 * @returns {number}
 */
export function agentCallsThisWeek(ledger, now) {
  const since = Date.parse(now) - 7 * 24 * 60 * 60 * 1000;
  return (ledger.runs ?? [])
    .filter((run) => Date.parse(run.startedAt) >= since)
    .reduce((total, run) => total + run.agentCalls, 0);
}
