// The whole run, step by step:
//
//   1. dependencies.mjs   finds the dependencies and asks npm about their new versions
//      upgrades.mjs       picks the breaking upgrades
//   2. release-notes.mjs  collects what changed: release notes and migration guides
//   3. check.mjs          lets Claude Code find the code that the upgrades affect
//   4. report.mjs         prints the places to change

import { ClaudeCode } from './claude.mjs'
import { collectNotes, findAffectedCode } from './check.mjs'
import { mapWithLimit } from './concurrency.mjs'
import { listChangedDependencies, listDependencies, lookUp } from './dependencies.mjs'
import { readOptions, USAGE } from './options.mjs'
import { currentFiles, filesAtCommit } from './project-files.mjs'
import { readPackages } from './project.mjs'
import * as report from './report.mjs'
import { findFittingVersions } from './requirements.mjs'
import { readSourceFiles } from './source-files.mjs'
import { findBreakingUpgrades } from './upgrades.mjs'

/** @typedef {import('./check.mjs').Result} Result */
/** @typedef {import('./check.mjs').TogetherResult} TogetherResult */
/** @typedef {import('./dependencies.mjs').Dependency} Dependency */
/** @typedef {import('./dependencies.mjs').Lookup} Lookup */
/** @typedef {import('./options.mjs').Options} Options */

const EXIT_NOTHING_TO_CHANGE = 0
const EXIT_SOMETHING_TO_CHANGE = 1
const EXIT_INCOMPLETE = 2

const LOOKUPS_AT_ONCE = 8

/**
 * Runs the command line tool.
 * @param {string[]} args  the arguments after the command's name
 * @param {string} projectDir
 * @returns {Promise<number>} the exit code
 */
export async function main(args, projectDir) {
  try {
    const options = readOptions(args)
    if (options.wantsHelp) {
      report.print(USAGE)
      return EXIT_NOTHING_TO_CHANGE
    }
    return await checkProject(projectDir, options)
  } catch (error) {
    report.printProgress(`what-will-break: ${error.message}`)
    return EXIT_INCOMPLETE
  }
}

/**
 * Checks the upgrades of a project and prints the report.
 * @param {string} projectDir
 * @param {Options} options
 * @returns {Promise<number>} the exit code
 */
async function checkProject(projectDir, options) {
  const files = currentFiles(projectDir)
  const { upgraded, others } = await lookUpDependencies(projectDir, options)
  const latest = upgraded.flatMap(lookup => lookup.found ?? [])

  // Without a wish of the user, a package that does not fit the others gets the newest version that does
  const isFree = options.requests.size === 0 && options.since === null
  const { fitting, heldBack } = isFree ? await findFittingVersions(latest) : { fitting: latest, heldBack: [] }

  const upgrades = findBreakingUpgrades(fitting)
  report.printUpgrades(upgrades, upgraded, options)
  report.printHeldBack(heldBack)
  if (upgrades.length === 0) return exitCodeFor(upgraded, [], null)

  const sourceFiles = await readSourceFiles(files)
  const noted = await collectNotes(upgrades, sourceFiles)
  if (options.isDryRun) {
    noted.forEach(report.printResult)
    return exitCodeFor(upgraded, noted, null)
  }

  const claude = new ClaudeCode()
  const dependencies = [...fitting, ...others]
  const { results, together } = await findAffectedCode(noted, dependencies, projectDir, sourceFiles, claude)
  report.printSummary(results, together, heldBack)
  report.printCost(claude.cost)
  return exitCodeFor(upgraded, results, together)
}

/**
 * Asks npm about all dependencies of the project.
 * @param {string} projectDir
 * @param {Options} options
 * @returns {Promise<{ upgraded: Lookup[], others: Dependency[] }>} upgraded: the ones that the user wants to upgrade;
 *   others: the ones that stay as they are, but may not fit the new versions
 */
async function lookUpDependencies(projectDir, { requests, since }) {
  const packages = await readPackages(currentFiles(projectDir))
  const candidates = since
    ? await listChangedDependencies(await readPackages(await filesAtCommit(projectDir, since)), packages, projectDir)
    : await listDependencies(packages, requests, projectDir)

  report.printProgress(`Looking up ${report.count(candidates.length, 'package')} on npm…`)
  const lookups = await mapWithLimit(candidates, LOOKUPS_AT_ONCE, lookUp)
  return {
    upgraded: lookups.filter((_, index) => candidates[index].wanted !== null),
    others: lookups.filter((_, index) => candidates[index].wanted === null).flatMap(lookup => lookup.found ?? []),
  }
}

/**
 * A failure matters more than the places that were found: without it there could be more of them.
 * @param {Lookup[]} lookups
 * @param {Result[]} results
 * @param {TogetherResult | null} together  null when Claude did not look
 */
function exitCodeFor(lookups, results, together) {
  const isIncomplete =
    lookups.some(lookup => lookup.failed) ||
    results.some(({ notes, notChecked }) => notChecked || notes?.problem) ||
    Boolean(together?.notChecked)
  if (isIncomplete) return EXIT_INCOMPLETE

  const answers = [...results, together].flatMap(result => result?.answer ?? [])
  const hasSomethingToChange = answers.some(({ places }) => places.length > 0) || Boolean(together?.conflicts.length)
  return hasSomethingToChange ? EXIT_SOMETHING_TO_CHANGE : EXIT_NOTHING_TO_CHANGE
}
