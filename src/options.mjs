// The command line: what the user can ask for.

import { parseArgs } from 'node:util'

/**
 * @typedef {object} Options
 * @property {Map<string, string>} requests  the packages that the user named, with the version of each: "latest" when
 *   the user did not name one. Empty when all dependencies are meant.
 * @property {string | null} since  a commit: check the upgrades that were made after it
 * @property {boolean} isDryRun
 * @property {boolean} triesUpgrade  also upgrade a copy of the project and run its scripts there
 * @property {boolean} keepsResult  put the upgraded and fixed project into a new git branch
 * @property {string[]} scripts  the scripts to run in the copy; empty when what-will-break has to choose
 * @property {string | null} markdownFile  where to write the report as Markdown
 * @property {boolean} asksAgain  ask Claude also when the answers are known from an earlier run
 * @property {boolean} wantsHelp
 */

export const USAGE = `Usage: what-will-break [package[@version]...] [options]

Run it in your project folder. It checks every dependency whose latest version is a breaking upgrade, and prints the
lines that have to change. Name packages to check only these: "react", "react@18", "eslint@^9".

  --try              also upgrade a copy of the project, let Claude fix it there, and run its tests and linter
  --fix              the same, and keep the result in a new git branch
  --scripts <names>  the scripts that --try and --fix run, for example "test,lint"
  --since <commit>   check the upgrades that were made since a commit, for example "origin/main"
  --markdown <file>  also write the report to a file, as Markdown
  --dry-run          list the upgrades and what is known about them, without running Claude
  --ask-again        do not use Claude's answers from the last 24 hours, although the code is the same

Exit codes: 0 nothing to change, 1 something has to change, 2 the check failed or is incomplete.`

/**
 * @param {string[]} args  the arguments after the command's name
 * @returns {Options}
 */
export function readOptions(args) {
  const { values, positionals } = parse(args)
  /** @type {Options} */
  const options = {
    requests: new Map(positionals.map(splitVersion)),
    since: values.since ?? null,
    isDryRun: values['dry-run'] ?? false,
    triesUpgrade: Boolean(values.try || values.fix),
    keepsResult: values.fix ?? false,
    scripts:
      values.scripts
        ?.split(',')
        .map(name => name.trim())
        .filter(name => name !== '') ?? [],
    markdownFile: values.markdown ?? null,
    asksAgain: values['ask-again'] ?? false,
    wantsHelp: values.help ?? false,
  }
  const problem = findContradiction(options)
  if (problem) throw new Error(`${problem}\n\n${USAGE}`)
  return options
}

function parse(args) {
  try {
    return parseArgs({
      args,
      allowPositionals: true,
      options: {
        try: { type: 'boolean' },
        fix: { type: 'boolean' },
        scripts: { type: 'string' },
        since: { type: 'string' },
        markdown: { type: 'string' },
        'dry-run': { type: 'boolean' },
        'ask-again': { type: 'boolean' },
        help: { type: 'boolean', short: 'h' },
      },
    })
  } catch (error) {
    throw new Error(`${error.message}\n\n${USAGE}`)
  }
}

/**
 * "react" → ['react', 'latest'], "react@18" → ['react', '18'], "@babel/core@^7" → ['@babel/core', '^7']
 * @param {string} argument
 * @returns {[string, string]}
 */
function splitVersion(argument) {
  const at = argument.lastIndexOf('@')
  if (at <= 0) return [argument, 'latest'] // An "@" at the beginning belongs to the name
  return [argument.slice(0, at), argument.slice(at + 1) || 'latest']
}

/**
 * @param {Options} options
 * @returns {string | null}
 */
function findContradiction({ requests, since, isDryRun, triesUpgrade, scripts, markdownFile }) {
  if (since !== null && requests.size > 0) return '--since checks all upgrades since a commit, so name no packages'
  if (since !== null && triesUpgrade)
    return '--since is about upgrades that are made already, so there is nothing to try'
  if (isDryRun && triesUpgrade) return '--dry-run does not go together with --try and --fix'
  if (isDryRun && markdownFile !== null) return '--dry-run makes no report, so there is nothing for --markdown to write'
  if (scripts.length > 0 && !triesUpgrade) return '--scripts needs --try or --fix'
  return null
}
