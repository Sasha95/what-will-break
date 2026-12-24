// Step 3: which code do the upgrades affect, and what breaks when everything is upgraded together?

import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { collectReleaseNotes } from '../changes/release-notes.mjs'
import { describeFiles, findImportLines } from '../project/source-files.mjs'
import { describeResult, describeTogether } from '../report/report.mjs'
import { printProgress, printReport } from '../report/terminal.mjs'
import { mapWithLimit } from '../tools/concurrency.mjs'
import { fingerprint } from '../tools/memory.mjs'
import { createTemporaryFolder } from '../tools/temporary-folder.mjs'
import { findConflicts, neededNodeVersion } from '../upgrades/requirements.mjs'
import { writeBriefing } from './briefing.mjs'
import { READ_ONLY_PROMPT, systemPrompt, togetherPrompt, upgradesPrompt } from './prompts.mjs'

/** @typedef {import('../changes/release-notes.mjs').CollectedNotes} CollectedNotes */
/** @typedef {import('../project/source-files.mjs').SourceFile} SourceFile */
/** @typedef {import('../tools/claude.mjs').Answer} Answer */
/** @typedef {import('../tools/claude.mjs').ClaudeCode} ClaudeCode */
/** @typedef {import('../tools/claude.mjs').Place} Place */
/** @typedef {import('../upgrades/dependencies.mjs').Dependency} Dependency */
/** @typedef {import('../upgrades/upgrades.mjs').Upgrade} Upgrade */
/** @typedef {import('./briefing.mjs').Briefing} Briefing */

/**
 * What came out for one upgrade.
 * @typedef {object} Result
 * @property {Upgrade} upgrade
 * @property {string[]} importLines  the lines of the project that import the packages
 * @property {CollectedNotes | null} notes  null when npm did not answer
 * @property {Briefing | null} briefing  null in a dry run, and when it could not be written
 * @property {Answer | null} answer  null in a dry run, and when the check failed
 * @property {string | null} notChecked  the reason why the upgrade could not be checked
 */

/**
 * What came out for all upgrades together.
 * @typedef {object} TogetherResult
 * @property {import('../upgrades/requirements.mjs').Conflict[]} conflicts
 * @property {import('../upgrades/requirements.mjs').NodeRequirement | null} node
 * @property {Answer | null} answer  null when Claude did not have to look at it
 * @property {string | null} notChecked  the reason why Claude could not look at it
 */

const COLLECT_AT_ONCE = 6
const SUMMARIES_AT_ONCE = 6
const UPGRADES_PER_RUN = 6
const RUNS_AT_ONCE = 4

/**
 * Finds out what the authors of the packages wrote about each upgrade.
 * @param {Upgrade[]} upgrades
 * @param {SourceFile[]} sourceFiles
 * @returns {Promise<Result[]>}
 */
export function collectNotes(upgrades, sourceFiles) {
  printProgress('Collecting release notes and migration guides…')
  return mapWithLimit(upgrades, COLLECT_AT_ONCE, async upgrade => {
    const importLines = findImportLines(sourceFiles, namesOf(upgrade))
    /** @type {Result} */
    const result = { upgrade, importLines, notes: null, briefing: null, answer: null, notChecked: null }
    try {
      return { ...result, notes: await collectReleaseNotes(upgrade) }
    } catch (error) {
      return { ...result, notChecked: error.message } // One upgrade without notes does not stop the others
    }
  })
}

/**
 * Lets Claude find the code that the upgrades affect. Prints every result as soon as it is there.
 * @param {Result[]} results  from collectNotes
 * @param {Dependency[]} dependencies  all of the project, also the ones without a breaking upgrade
 * @param {string} projectDir
 * @param {SourceFile[]} sourceFiles
 * @param {ClaudeCode} claude
 * @returns {Promise<{ results: Result[], together: TogetherResult }>}
 */
export async function findAffectedCode(results, dependencies, projectDir, sourceFiles, claude) {
  const upgrades = results.map(({ upgrade }) => upgrade)
  const instructions = systemPrompt(describeFiles(sourceFiles, upgrades.flatMap(namesOf)))
  const temporary = await createTemporaryFolder()
  try {
    const project = {
      folder: projectDir,
      systemPromptFile: join(temporary.path, 'system-prompt.txt'),
      state: fingerprint([instructions, ...sourceFiles.flatMap(({ path, lines }) => [path, ...lines])]),
    }
    await writeFile(project.systemPromptFile, instructions)
    /** @type {Ask} */
    const ask = (prompt, otherFolders) => claude.findAffectedCode(prompt, project, otherFolders)

    printProgress('Claude is reading the release notes…')
    const [briefed] = await Promise.all([
      mapWithLimit(results, SUMMARIES_AT_ONCE, result => addBriefing(result, claude)),
      results.length > UPGRADES_PER_RUN && fillCache(ask),
    ])
    const [ready, notReady] = [briefed.filter(isReady), briefed.filter(result => !isReady(result))]
    notReady.forEach(result => printReport(describeResult(result)))

    const checked = await mapWithLimit(splitIntoGroups(ready), RUNS_AT_ONCE, async group => {
      const checkedGroup = await checkGroup(group, upgrades, ask)
      checkedGroup.forEach(result => printReport(describeResult(result)))
      return checkedGroup
    })
    const allResults = [...notReady, ...checked.flat()]
    const together = await checkTogether(allResults, dependencies, ask)
    printReport(describeTogether(together))
    return { results: allResults, together }
  } finally {
    await temporary.remove()
  }
}

/** @typedef {(prompt: string, otherFolders?: string[]) => Promise<Answer>} Ask  asks Claude about the project */

/**
 * Every run of Claude gets the files of the project. When they are in Claude's cache, they cost a twentieth. But runs
 * that start at the same time cannot use what the others put there, so one run comes first and only reads the files.
 * @param {Ask} ask
 */
async function fillCache(ask) {
  await ask(READ_ONLY_PROMPT).catch(() => null) // When something is wrong with Claude, the next runs will say it
}

/**
 * @param {Result} result
 * @param {ClaudeCode} claude
 * @returns {Promise<Result>}
 */
async function addBriefing(result, claude) {
  const { upgrade, notes, importLines } = result
  if (!notes) return result
  try {
    return { ...result, briefing: await writeBriefing(upgrade, notes, importLines, claude) }
  } catch (error) {
    return { ...result, notChecked: error.message }
  }
}

/** @param {Result} result */
function isReady(result) {
  return result.briefing !== null
}

/**
 * Splits the upgrades into groups of about the same size. Each group is one run of Claude.
 * @param {Result[]} results
 * @returns {Result[][]}
 */
function splitIntoGroups(results) {
  const groupCount = Math.ceil(results.length / UPGRADES_PER_RUN)
  const size = Math.ceil(results.length / groupCount)
  return Array.from({ length: groupCount }, (_, index) => results.slice(index * size, (index + 1) * size))
}

/**
 * Checks some upgrades in one run of Claude. Never throws, so a problem with one group does not stop the others.
 * @param {Result[]} group
 * @param {Upgrade[]} allUpgrades
 * @param {Ask} ask
 * @returns {Promise<Result[]>}
 */
async function checkGroup(group, allUpgrades, ask) {
  const upgrades = group.map(({ upgrade }) => upgrade)
  const briefings = group.flatMap(({ briefing }) => briefing ?? [])
  const unpacked = briefings.flatMap(briefing => briefing.unpacked ?? [])
  try {
    printProgress(`Claude is checking the code for ${upgrades.flatMap(namesOf).join(', ')}…`)
    const otherUpgrades = allUpgrades.filter(upgrade => !upgrades.includes(upgrade))
    const answer = await ask(
      upgradesPrompt(briefings, otherUpgrades),
      unpacked.map(({ root }) => root),
    )
    return group.map(result => ({ ...result, answer: takePart(answer, result.upgrade, upgrades) }))
  } catch (error) {
    return group.map(result => ({ ...result, notChecked: error.message }))
  } finally {
    await Promise.all(unpacked.map(({ remove }) => remove()))
  }
}

/**
 * The part of an answer that is about one of the upgrades. What names none of them goes to the first one, so that
 * nothing gets lost.
 * @param {Answer} answer
 * @param {Upgrade} upgrade
 * @param {Upgrade[]} upgrades  all that the question was about
 * @returns {Answer}
 */
function takePart({ places, remarks, leftOut }, upgrade, upgrades) {
  const upgradeOf = name => upgrades.find(candidate => namesOf(candidate).includes(name)) ?? upgrades[0]
  const isOwn = item => upgradeOf(item.package) === upgrade
  return { places: places.filter(isOwn), remarks: remarks.filter(isOwn), leftOut: leftOut.filter(isOwn) }
}

/** @param {Upgrade} upgrade */
function namesOf(upgrade) {
  return upgrade.packages.map(({ name }) => name)
}

/**
 * Checks what only shows when everything is upgraded together. Never throws.
 * @param {Result[]} results
 * @param {Dependency[]} dependencies
 * @param {Ask} ask
 * @returns {Promise<TogetherResult>}
 */
async function checkTogether(results, dependencies, ask) {
  /** @type {TogetherResult} */
  const together = {
    conflicts: await findConflicts(dependencies),
    node: neededNodeVersion(dependencies),
    answer: null,
    notChecked: null,
  }
  const answers = results.flatMap(({ answer }) => answer ?? [])
  if (results.length === 1 || answers.length === 0) return together // One check alone has already seen everything

  try {
    printProgress('Claude is looking at all upgrades together…')
    const knownPlaces = answers.flatMap(({ places }) => places)
    const manifestChanges = results.flatMap(({ briefing }) => briefing?.manifestChanges || []).join('\n\n')
    const upgrades = results.map(({ upgrade }) => upgrade)
    const answer = await ask(togetherPrompt(upgrades, together, manifestChanges, knownPlaces))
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
