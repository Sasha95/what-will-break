// The whole run, step by step:
//
//   1. dependencies.mjs   finds the dependencies whose latest version is a breaking upgrade
//   2. release-notes.mjs  collects what changed: release notes and migration guides
//   3. claude.mjs         lets Claude Code find the code that each upgrade affects
//   4. requirements.mjs   compares the new versions with each other; then Claude looks at all upgrades together
//   5. report.mjs         prints the places to change

import { parseArgs } from 'node:util'
import { findAffectedCode } from './claude.mjs'
import { mapWithLimit } from './concurrency.mjs'
import { findBreakingUpgrades, lookUp, readDependencies } from './dependencies.mjs'
import { describeManifestChanges, unpackBothVersions } from './package-files.mjs'
import { togetherPrompt, upgradePrompt } from './prompts.mjs'
import { collectReleaseNotes } from './release-notes.mjs'
import * as report from './report.mjs'
import { findConflicts, neededNodeVersion } from './requirements.mjs'
import { findImportLines, readSourceFiles } from './source-code.mjs'

/** @typedef {import('./dependencies.mjs').Dependency} Dependency */
/** @typedef {import('./dependencies.mjs').Upgrade} Upgrade */
/** @typedef {import('./dependencies.mjs').Lookup} Lookup */
/** @typedef {import('./claude.mjs').Answer} Answer */
/** @typedef {import('./claude.mjs').Place} Place */
/** @typedef {import('./release-notes.mjs').CollectedNotes} CollectedNotes */
/** @typedef {import('./source-code.mjs').SourceFile} SourceFile */

/**
 * What came out for one upgrade.
 * @typedef {object} Result
 * @property {Upgrade} upgrade
 * @property {string[]} importLines  the lines of the project that import the packages
 * @property {CollectedNotes | null} notes  null when npm did not answer
 * @property {string} manifestChanges  the differences between the package.json files of both versions
 * @property {boolean} comparedFiles  whether Claude also got the files of both versions
 * @property {Answer | null} answer  null in a dry run and when the check failed
 * @property {string | null} notChecked  the reason why the upgrade could not be checked
 * @property {boolean} failed  true when a download or Claude failed, so there may be more to find
 */

/**
 * What came out for all upgrades together.
 * @typedef {object} TogetherResult
 * @property {import('./requirements.mjs').Conflict[]} conflicts
 * @property {import('./requirements.mjs').NodeRequirement | null} node
 * @property {Answer | null} answer  null when Claude did not have to look at it
 * @property {string | null} notChecked  the reason why Claude could not look at it
 */

const USAGE = `Usage: what-will-break [package...] [--dry-run]

Run it in your project folder. It checks every dependency in package.json (or the ones you name) whose latest
version is a breaking upgrade, and prints the lines that have to change.

  --dry-run  list the upgrades and what is known about them, without running Claude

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
  const found = lookups.flatMap(lookup => lookup.found ?? [])
  const upgrades = findBreakingUpgrades(found)
  report.printUpgrades(upgrades, lookups, packageNames)
  if (upgrades.length === 0) return exitCodeFor(lookups, [], null)

  const sourceFiles = await readSourceFiles(projectDir)
  const results = await mapWithLimit(upgrades, CLAUDE_RUNS_AT_ONCE, async upgrade => {
    const result = await checkUpgrade(upgrade, upgrades, sourceFiles, projectDir, isDryRun)
    report.printResult(result) // Right away: the other upgrades may take minutes
    return result
  })
  const together = await checkTogether(found, upgrades, results, projectDir)
  report.printTogether(together)
  if (!isDryRun) report.printSummary(results, together)
  return exitCodeFor(lookups, results, together)
}

/**
 * Checks one upgrade. Never throws, so a problem with one upgrade does not stop the others.
 * @param {Upgrade} upgrade
 * @param {Upgrade[]} allUpgrades
 * @param {SourceFile[]} sourceFiles
 * @param {string} projectDir
 * @param {boolean} isDryRun
 * @returns {Promise<Result>}
 */
async function checkUpgrade(upgrade, allUpgrades, sourceFiles, projectDir, isDryRun) {
  const packageNames = upgrade.packages.map(dependency => dependency.name)
  const importLines = findImportLines(sourceFiles, packageNames)
  /** @type {Result} */
  const result = {
    upgrade,
    importLines,
    notes: null,
    manifestChanges: '',
    comparedFiles: false,
    answer: null,
    notChecked: null,
    failed: false,
  }
  try {
    const notes = await collectReleaseNotes(upgrade)
    result.notes = notes
    result.failed = notes.problem !== null
    if (isDryRun) return result

    const manifestChanges = await describeManifestChanges(upgrade.packages)
    const unpacked = await unpackWhenNotesAreMissing(upgrade, notes)
    result.manifestChanges = manifestChanges
    result.comparedFiles = unpacked !== null

    const otherUpgrades = allUpgrades.filter(other => other !== upgrade)
    const prompt = upgradePrompt({ upgrade, otherUpgrades, notes, manifestChanges, importLines, unpacked })
    report.printClaudeStarts(upgrade)
    result.answer = await findAffectedCode(prompt, projectDir, unpacked?.root).finally(() => unpacked?.remove())
  } catch (error) {
    result.notChecked = error.message
    result.failed = true
  }
  return result
}

/**
 * Gets the files of both versions, so that Claude can compare them when nobody wrote down what changed.
 * @param {Upgrade} upgrade
 * @param {CollectedNotes} notes
 */
async function unpackWhenNotesAreMissing(upgrade, notes) {
  if (notes.missing.length === 0) return null
  try {
    return await unpackBothVersions(upgrade.packages)
  } catch (error) {
    const hasSomething = notes.text !== '' || notes.guidesText !== ''
    if (hasSomething) return null // Claude can still check the other releases
    const reason = notes.problem ? ` (${notes.problem})` : ''
    throw new Error(`no release notes found${reason}, and ${error.message}`)
  }
}

/**
 * Checks what only shows when everything is upgraded together. Never throws.
 * @param {Dependency[]} found  all dependencies, also the ones without a breaking upgrade
 * @param {Upgrade[]} upgrades
 * @param {Result[]} results
 * @param {string} projectDir
 * @returns {Promise<TogetherResult>}
 */
async function checkTogether(found, upgrades, results, projectDir) {
  /** @type {TogetherResult} */
  const together = {
    conflicts: await findConflicts(found),
    node: neededNodeVersion(found),
    answer: null,
    notChecked: null,
  }
  const answers = results.flatMap(({ answer }) => answer ?? [])
  if (upgrades.length === 1 || answers.length === 0) return together // One check alone has already seen everything

  try {
    report.printProgress('All upgrades together: Claude is checking the code…')
    const knownPlaces = answers.flatMap(answer => answer.places)
    const manifestChanges = results.map(result => result.manifestChanges).filter(changes => changes !== '')
    const prompt = togetherPrompt(upgrades, together, manifestChanges.join('\n\n'), knownPlaces)
    const answer = await findAffectedCode(prompt, projectDir)
    together.answer = { ...answer, places: answer.places.filter(place => !knownPlaces.some(isSamePlace(place))) }
  } catch (error) {
    together.notChecked = error.message
  }
  return together
}

/** @param {Place} place */
function isSamePlace({ file, line, symbol }) {
  return other => other.file === file && other.line === line && other.symbol === symbol
}

/**
 * A failure matters more than the places that were found: without it there could be more of them.
 * @param {Lookup[]} lookups
 * @param {Result[]} results
 * @param {TogetherResult | null} together  null when there was nothing to check
 */
function exitCodeFor(lookups, results, together) {
  const isIncomplete =
    lookups.some(lookup => lookup.failed) || results.some(result => result.failed) || Boolean(together?.notChecked)
  if (isIncomplete) return EXIT_INCOMPLETE

  const answers = [...results, together].flatMap(result => result?.answer ?? [])
  const hasSomethingToChange = answers.some(({ places }) => places.length > 0) || Boolean(together?.conflicts.length)
  return hasSomethingToChange ? EXIT_SOMETHING_TO_CHANGE : EXIT_NOTHING_TO_CHANGE
}
