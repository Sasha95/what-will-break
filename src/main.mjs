// The whole run, step by step:
//
//   1. dependencies.mjs   finds the dependencies whose latest version is a breaking upgrade
//   2. release-notes.mjs  collects what changed, from GitHub releases and CHANGELOG.md
//   3. claude.mjs         lets Claude Code find the affected code
//   4. report.mjs         prints the places to change

import { parseArgs } from 'node:util'
import { findAffectedCode } from './claude.mjs'
import { mapWithLimit } from './concurrency.mjs'
import { findBreakingUpgrades, lookUp, readDependencies } from './dependencies.mjs'
import { collectReleaseNotes } from './release-notes.mjs'
import * as report from './report.mjs'
import { findImportLines, readSourceFiles } from './source-code.mjs'

/** @typedef {import('./dependencies.mjs').Upgrade} Upgrade */
/** @typedef {import('./dependencies.mjs').Lookup} Lookup */
/** @typedef {import('./source-code.mjs').SourceFile} SourceFile */

/**
 * What came out for one upgrade.
 * @typedef {object} Result
 * @property {Upgrade} upgrade
 * @property {string[]} importLines  the lines of the project that import the packages
 * @property {import('./release-notes.mjs').CollectedNotes | null} notes  null when npm did not answer
 * @property {import('./claude.mjs').Answer | null} answer  null in a dry run and when the check failed
 * @property {string | null} notChecked  the reason why the upgrade could not be checked
 * @property {boolean} failed  true when a download or Claude failed, so there may be more to find
 */

const USAGE = `Usage: what-will-break [package...] [--dry-run]

Run it in your project folder. It checks every dependency in package.json (or the ones you name) whose latest
version is a breaking upgrade, and prints the lines that have to change.

  --dry-run  list the upgrades and the release notes found, without running Claude

Exit codes: 0 nothing to change, 1 something has to change, 2 the check failed or is incomplete.`

const EXIT_NOTHING_TO_CHANGE = 0
const EXIT_SOMETHING_TO_CHANGE = 1
const EXIT_INCOMPLETE = 2

const LOOKUPS_AT_ONCE = 8
const CLAUDE_RUNS_AT_ONCE = 3

/**
 * Runs the command line tool.
 * @param {string[]} args  the arguments after the command's name
 * @param {string} projectDir
 * @returns {Promise<number>} the exit code
 */
export async function main(args, projectDir) {
  try {
    const { packageNames, isDryRun, wantsHelp } = readArguments(args)
    if (wantsHelp) {
      report.print(USAGE)
      return EXIT_NOTHING_TO_CHANGE
    }
    return await checkProject(projectDir, packageNames, isDryRun)
  } catch (error) {
    report.printProgress(`what-will-break: ${error.message}`)
    return EXIT_INCOMPLETE
  }
}

function readArguments(args) {
  try {
    const { values, positionals } = parseArgs({
      args,
      allowPositionals: true,
      options: { 'dry-run': { type: 'boolean' }, help: { type: 'boolean', short: 'h' } },
    })
    return { packageNames: positionals, isDryRun: values['dry-run'] ?? false, wantsHelp: values.help ?? false }
  } catch (error) {
    throw new Error(`${error.message}\n\n${USAGE}`)
  }
}

/**
 * Checks the dependencies of a project and prints the report.
 * @param {string} projectDir
 * @param {string[]} packageNames  check only these; an empty list means all dependencies
 * @param {boolean} isDryRun
 * @returns {Promise<number>} the exit code
 */
async function checkProject(projectDir, packageNames, isDryRun) {
  const dependencies = await readDependencies(projectDir, packageNames)

  report.printProgress(`Looking up ${report.count(dependencies.length, 'package')} on npm…`)
  const lookups = await mapWithLimit(dependencies, LOOKUPS_AT_ONCE, dependency => lookUp(dependency, projectDir))
  const upgrades = findBreakingUpgrades(lookups.flatMap(lookup => lookup.found ?? []))
  report.printUpgrades(upgrades, lookups, packageNames)
  if (upgrades.length === 0) return exitCodeFor(lookups, [])

  const sourceFiles = await readSourceFiles(projectDir)
  const results = await mapWithLimit(upgrades, CLAUDE_RUNS_AT_ONCE, async upgrade => {
    const result = await checkUpgrade(upgrade, sourceFiles, projectDir, isDryRun)
    report.printResult(result) // Right away: the other upgrades may take minutes
    return result
  })
  if (!isDryRun) report.printSummary(results)
  return exitCodeFor(lookups, results)
}

/**
 * Checks one upgrade. Never throws, so a problem with one upgrade does not stop the others.
 * @param {Upgrade} upgrade
 * @param {SourceFile[]} sourceFiles
 * @param {string} projectDir
 * @param {boolean} isDryRun
 * @returns {Promise<Result>}
 */
async function checkUpgrade(upgrade, sourceFiles, projectDir, isDryRun) {
  const packageNames = upgrade.packages.map(dependency => dependency.name)
  const importLines = findImportLines(sourceFiles, packageNames)
  /** @type {Result} */
  const result = { upgrade, importLines, notes: null, answer: null, notChecked: null, failed: false }
  try {
    const notes = await collectReleaseNotes(upgrade)
    result.notes = notes
    result.failed = notes.problem !== null
    if (notes.text === '') {
      result.notChecked = notes.problem ? `no release notes found (${notes.problem})` : 'no release notes found'
    } else if (!isDryRun) {
      report.printClaudeStarts(upgrade)
      result.answer = await findAffectedCode(upgrade, notes.text, importLines, projectDir)
    }
  } catch (error) {
    result.notChecked = error.message
    result.failed = true
  }
  return result
}

/**
 * A failure matters more than the places that were found: without it there could be more of them.
 * @param {Lookup[]} lookups
 * @param {Result[]} results
 */
function exitCodeFor(lookups, results) {
  const isIncomplete = lookups.some(lookup => lookup.failed) || results.some(result => result.failed)
  if (isIncomplete) return EXIT_INCOMPLETE

  const hasPlaces = results.some(result => result.answer !== null && result.answer.places.length > 0)
  return hasPlaces ? EXIT_SOMETHING_TO_CHANGE : EXIT_NOTHING_TO_CHANGE
}
