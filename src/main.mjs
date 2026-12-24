// The whole run, step by step:
//
//   1. dependencies.mjs   finds the dependencies and asks npm about their new versions
//      requirements.mjs   finds the newest versions that fit together
//      upgrades.mjs       picks the breaking upgrades
//   2. release-notes.mjs  collects what changed: release notes and migration guides
//   3. check.mjs          lets Claude Code find the code that the upgrades affect
//   4. trial/trial.mjs    for --try and --fix: makes the upgrade in a copy of the project, and lets Claude change the
//                         code there until the scripts of the project pass again
//
// report.mjs decides what the user gets to know, and terminal.mjs prints it.

import { writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { ClaudeCode } from './claude.mjs'
import { collectNotes, findAffectedCode } from './check.mjs'
import { mapWithLimit } from './concurrency.mjs'
import { listChangedDependencies, listDependencies, lookUp } from './dependencies.mjs'
import { addressOnGithub, toMarkdown } from './markdown.mjs'
import { readOptions, USAGE } from './options.mjs'
import { currentFiles, filesAtCommit } from './project-files.mjs'
import { readPackages } from './project.mjs'
import * as report from './report.mjs'
import { findFittingVersions } from './requirements.mjs'
import { readSourceFiles } from './source-files.mjs'
import { print, printCost, printProgress, printReport, printUpgrades } from './terminal.mjs'
import { prepareTrial, runTrial } from './trial/trial.mjs'
import { findBreakingUpgrades } from './upgrades.mjs'

/** @typedef {import('./check.mjs').Result} Result */
/** @typedef {import('./check.mjs').TogetherResult} TogetherResult */
/** @typedef {import('./dependencies.mjs').Dependency} Dependency */
/** @typedef {import('./dependencies.mjs').Lookup} Lookup */
/** @typedef {import('./options.mjs').Options} Options */
/** @typedef {import('./project.mjs').ProjectPackage} ProjectPackage */
/** @typedef {import('./report.mjs').Block} Block */
/** @typedef {import('./requirements.mjs').HeldBack} HeldBack */
/** @typedef {import('./trial/trial.mjs').TrialResult} TrialResult */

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
      print(USAGE)
      return EXIT_NOTHING_TO_CHANGE
    }
    return await checkProject(projectDir, options)
  } catch (error) {
    printProgress(`what-will-break: ${error.message}`)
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
  const packages = await readPackages(files)
  const { lookups, dependencies, heldBack } = await chooseVersions(packages, projectDir, options)
  const upgrades = findBreakingUpgrades(dependencies)
  printUpgrades(upgrades, lookups, options)
  printReport(report.describeHeldBack(heldBack))
  if (upgrades.length === 0) {
    await saveReport([report.NOTHING_TO_CHECK], projectDir, options)
    return exitCodeFor(lookups, [], null, null)
  }

  // The copy is made first, because that costs nothing and shows whether a trial is possible at all
  const trial = options.triesUpgrade ? await prepareTrial(projectDir, packages, dependencies, options) : null
  try {
    const sourceFiles = await readSourceFiles(files)
    const noted = await collectNotes(upgrades, sourceFiles)
    if (options.isDryRun) {
      noted.forEach(result => printReport(report.describeResult(result)))
      return exitCodeFor(lookups, noted, null, null)
    }

    const claude = new ClaudeCode()
    const { results, together } = await findAffectedCode(noted, dependencies, projectDir, sourceFiles, claude)
    const trialResult = trial && (await runTrial(trial, results, together, claude))
    const aboutTrial = trialResult ? report.describeTrial(trialResult) : []
    const summary = report.describeSummary(results, together, heldBack, trialResult)
    printReport([...aboutTrial, ...summary])
    printCost(claude.cost)

    const details = [...results.flatMap(report.describeResult), ...report.describeTogether(together), ...aboutTrial]
    await saveReport([...summary, ...details, ...report.describeHeldBack(heldBack)], projectDir, options)
    return exitCodeFor(lookups, results, together, trialResult)
  } finally {
    await trial?.copy.remove()
  }
}

/**
 * Writes the report to the file that the user has named with --markdown.
 * @param {Block[]} blocks
 * @param {string} projectDir
 * @param {Options} options
 */
async function saveReport(blocks, projectDir, { markdownFile }) {
  if (markdownFile === null) return
  await writeFile(resolve(projectDir, markdownFile), toMarkdown(blocks, await addressOnGithub(projectDir)))
}

/**
 * Finds all dependencies of the project, and the version that each one should get.
 * @param {ProjectPackage[]} packages
 * @param {string} projectDir
 * @param {Options} options
 * @returns {Promise<{ lookups: Lookup[], dependencies: Dependency[], heldBack: HeldBack[] }>} lookups: what npm said
 *   about the ones to upgrade; dependencies: all that npm knows, also the ones that stay as they are
 */
async function chooseVersions(packages, projectDir, { requests, since }) {
  const candidates = since
    ? await listChangedDependencies(await readPackages(await filesAtCommit(projectDir, since)), packages, projectDir)
    : await listDependencies(packages, requests, projectDir)

  printProgress(`Looking up ${report.count(candidates.length, 'package')} on npm…`)
  const answers = await mapWithLimit(candidates, LOOKUPS_AT_ONCE, lookUp)
  const lookups = answers.filter((_, index) => candidates[index].wanted !== null)
  const dependencies = answers.flatMap(lookup => lookup.found ?? [])

  // What the user wants stays as it is. Otherwise, a package that does not fit the others gets an older version.
  if (requests.size > 0 || since) return { lookups, dependencies, heldBack: [] }
  const { fitting, heldBack } = await findFittingVersions(dependencies)
  return { lookups, dependencies: fitting, heldBack }
}

/**
 * A failure matters more than the places that were found: without it there could be more of them.
 * @param {Lookup[]} lookups
 * @param {Result[]} results
 * @param {TogetherResult | null} together  null when Claude did not look
 * @param {TrialResult | null} trial  null when the upgrade was not tried
 */
function exitCodeFor(lookups, results, together, trial) {
  const isIncomplete =
    lookups.some(lookup => lookup.failed) ||
    results.some(({ notes, notChecked }) => notChecked || notes?.problem) ||
    Boolean(together?.notChecked) ||
    Boolean(trial?.problem)
  if (isIncomplete) return EXIT_INCOMPLETE

  const hasNewProblems = Boolean(trial?.after.some(({ hasNewProblem }) => hasNewProblem))
  if (trial?.branch && trial.after.length > 0 && !hasNewProblems) return EXIT_NOTHING_TO_CHANGE // It is changed there
  const places = [...results, together].flatMap(result => result?.answer?.places ?? []).concat(trial?.places ?? [])
  const hasSomethingToChange = places.length > 0 || Boolean(together?.conflicts.length) || hasNewProblems
  return hasSomethingToChange ? EXIT_SOMETHING_TO_CHANGE : EXIT_NOTHING_TO_CHANGE
}
