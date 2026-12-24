// The whole run, step by step. Each step has its own folder:
//
//   1. upgrades/  finds the dependencies, and the newest versions of them that fit together
//   2. changes/   collects what changed in these versions: release notes and migration guides
//   3. check/     lets Claude find the code that the upgrades affect
//   4. trial/     for --try and --fix: makes the upgrade in a copy of the project, and lets Claude change the code
//                 there until the scripts of the project pass again
//
// project/ reads the files of the project, report/ shows what came out, and tools/ has what several steps need.

import { writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { collectNotes, findAffectedCode } from './check/check.mjs'
import { readOptions, USAGE } from './options.mjs'
import { currentFiles, filesAtCommit } from './project/project-files.mjs'
import { findPackageManager } from './project/package-manager.mjs'
import { readPackages } from './project/project.mjs'
import { readSourceFiles } from './project/source-files.mjs'
import { addressOnGithub, toMarkdown } from './report/markdown.mjs'
import * as report from './report/report.mjs'
import { print, printCost, printProgress, printReport, printUpgrades } from './report/terminal.mjs'
import { ClaudeCode } from './tools/claude.mjs'
import { mapWithLimit } from './tools/concurrency.mjs'
import { forgetOldAnswers } from './tools/memory.mjs'
import { prepareTrial, runTrial } from './trial/trial.mjs'
import { listChangedDependencies, listDependencies, lookUp } from './upgrades/dependencies.mjs'
import { findFittingVersions } from './upgrades/fitting-versions.mjs'
import { findRequirements } from './upgrades/requirements.mjs'
import { findBreakingUpgrades, findSmallUpgrades } from './upgrades/upgrades.mjs'

/** @typedef {import('./check/check.mjs').Result} Result */
/** @typedef {import('./check/check.mjs').TogetherResult} TogetherResult */
/** @typedef {import('./options.mjs').Options} Options */
/** @typedef {import('./project/project.mjs').ProjectPackage} ProjectPackage */
/** @typedef {import('./report/report.mjs').Block} Block */
/** @typedef {import('./trial/trial.mjs').TrialResult} TrialResult */
/** @typedef {import('./upgrades/dependencies.mjs').Dependency} Dependency */
/** @typedef {import('./upgrades/dependencies.mjs').Lookup} Lookup */
/** @typedef {import('./upgrades/fitting-versions.mjs').HeldBack} HeldBack */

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
    await saveReport(report.describeNothingToCheck(lookups), projectDir, options)
    return exitCodeFor(lookups, [], null, null)
  }

  // The copy is made first, because that costs nothing and shows whether a trial is possible at all
  const trial = options.triesUpgrade ? await prepareTrial(projectDir, packages, dependencies, options) : null
  try {
    const sourceFiles = await readSourceFiles(files)
    const noted = await collectNotes(upgrades, sourceFiles)
    const requirements = await findRequirements(dependencies, packages, await findPackageManager(projectDir))
    if (options.isDryRun) {
      noted.forEach(result => printReport(report.describeResult(result)))
      printReport(report.describeTogether({ ...requirements, answer: null, notChecked: null }))
      return exitCodeFor(lookups, noted, null, null)
    }

    await forgetOldAnswers()
    const claude = new ClaudeCode(options.asksAgain)
    const all = { requirements, smallUpgrades: findSmallUpgrades(dependencies) }
    const project = { folder: projectDir, sourceFiles }
    const { results, together } = await findAffectedCode(noted, all, project, claude)
    const trialResult = trial && (await runTrial(trial, results, together, claude))
    const aboutTrial = trialResult ? report.describeTrial(trialResult) : []
    const summary = report.describeSummary(lookups, heldBack, results, together, trialResult)
    printReport([...aboutTrial, ...summary])
    printCost(claude)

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
  const doesNotFit = Boolean(together?.conflicts.length || together?.missingPeers.length)
  const hasSomethingToChange = places.length > 0 || doesNotFit || hasNewProblems
  return hasSomethingToChange ? EXIT_SOMETHING_TO_CHANGE : EXIT_NOTHING_TO_CHANGE
}
