// Step 3: which code do the upgrades affect, and what breaks when everything is upgraded together?

import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describeManifestChanges } from '../changes/package-files.mjs'
import { collectReleaseNotes } from '../changes/release-notes.mjs'
import { describeFiles, findImportLines } from '../project/source-files.mjs'
import { describeResult, describeTogether } from '../report/report.mjs'
import { printProgress, printReport } from '../report/terminal.mjs'
import { createGate, mapWithLimit } from '../tools/concurrency.mjs'
import { fingerprint } from '../tools/memory.mjs'
import { createTemporaryFolder } from '../tools/temporary-folder.mjs'
import { writeBriefing } from './briefing.mjs'
import { READ_ONLY_PROMPT, systemPrompt, togetherPrompt, upgradesPrompt } from './prompts.mjs'

/** @typedef {import('../changes/release-notes.mjs').CollectedNotes} CollectedNotes */
/** @typedef {import('../project/source-files.mjs').SourceFile} SourceFile */
/** @typedef {import('../tools/claude.mjs').Answer} Answer */
/** @typedef {import('../tools/claude.mjs').ClaudeCode} ClaudeCode */
/** @typedef {import('../tools/claude.mjs').Place} Place */
/** @typedef {import('../upgrades/dependencies.mjs').Dependency} Dependency */
/** @typedef {import('../upgrades/requirements.mjs').Requirements} Requirements */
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
 * What is known about all upgrades together, before Claude looks at them.
 * @typedef {object} AllUpgrades
 * @property {Requirements} requirements
 * @property {Dependency[]} smallUpgrades  the ones that should not break anything, so they are not checked one by one
 */

/**
 * What came out for all upgrades together.
 * @typedef {Requirements & TogetherAnswer} TogetherResult
 *
 * @typedef {object} TogetherAnswer
 * @property {Answer | null} answer  null when Claude did not have to look at it
 * @property {string | null} notChecked  the reason why Claude could not look at it
 */

const COLLECT_AT_ONCE = 6
const BRIEFINGS_AT_ONCE = 8
const UPGRADES_PER_RUN = 6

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
 * @param {AllUpgrades} all
 * @param {{ folder: string, sourceFiles: SourceFile[] }} project
 * @param {ClaudeCode} claude
 * @returns {Promise<{ results: Result[], together: TogetherResult }>}
 */
export async function findAffectedCode(results, all, { folder, sourceFiles }, claude) {
  const upgrades = results.map(({ upgrade }) => upgrade)
  const instructions = systemPrompt(describeFiles(sourceFiles, upgrades.flatMap(namesOf)))
  const temporary = await createTemporaryFolder()
  try {
    const project = {
      folder,
      systemPromptFile: join(temporary.path, 'system-prompt.txt'),
      state: fingerprint([instructions, ...sourceFiles.flatMap(({ path, lines }) => [path, ...lines])]),
    }
    await writeFile(project.systemPromptFile, instructions)

    printProgress('Claude is reading the release notes…')
    const groups = splitIntoGroups(results)
    const cacheIsFilled = groups.length > 1 ? fillCache(claude, project) : null
    /** @type {Ask} */
    const ask = async (prompt, otherFolders) => {
      await cacheIsFilled
      return claude.findAffectedCode(prompt, project, otherFolders)
    }

    // Each group goes on as soon as its own notes are ready
    const briefings = startBriefings(results, claude)
    const checkedGroups = groups.map(async group => {
      const briefed = await Promise.all(group.map(result => briefings.get(result)))
      const checked = await checkGroup(briefed, upgrades, ask)
      checked.forEach(result => printReport(describeResult(result)))
      return checked
    })
    const checked = (await Promise.all(checkedGroups)).flat()
    const together = await checkTogether(checked, all, ask)
    printReport(describeTogether(together))
    return { results: checked, together }
  } finally {
    await temporary.remove()
  }
}

/** @typedef {(prompt: string, otherFolders?: string[]) => Promise<Answer>} Ask  asks Claude about the project */

/**
 * Every run of Claude gets the files of the project. When they are in Claude's cache, they cost a twentieth. But runs
 * that start at the same time cannot use what the others put there, so one run comes first and only reads the files.
 * @param {ClaudeCode} claude
 * @param {import('../tools/claude.mjs').Project} project
 */
async function fillCache(claude, project) {
  // When something is wrong with Claude, the next runs will say it
  await claude.findAffectedCode(READ_ONLY_PROMPT, project).catch(() => null)
}

/**
 * Writes the briefings, several at the same time. The longest notes come first, because they take the longest.
 * @param {Result[]} results
 * @param {ClaudeCode} claude
 * @returns {Map<Result, Promise<Result>>}
 */
function startBriefings(results, claude) {
  const gate = createGate(BRIEFINGS_AT_ONCE)
  const lengthOf = ({ notes }) => notes?.text.length ?? 0
  const longestFirst = results.toSorted((a, b) => lengthOf(b) - lengthOf(a))
  return new Map(longestFirst.map(result => [result, gate(() => addBriefing(result, claude))]))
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
 * @param {Result[]} group  the ones without a briefing stay as they are
 * @param {Upgrade[]} allUpgrades
 * @param {Ask} ask
 * @returns {Promise<Result[]>}
 */
async function checkGroup(group, allUpgrades, ask) {
  const briefings = group.flatMap(({ briefing }) => briefing ?? [])
  if (briefings.length === 0) return group

  const upgrades = briefings.map(({ upgrade }) => upgrade)
  const unpacked = briefings.flatMap(briefing => briefing.unpacked ?? [])
  const update = change => group.map(result => (result.briefing ? { ...result, ...change(result) } : result))
  try {
    printProgress(`Claude is checking the code for ${upgrades.flatMap(namesOf).join(', ')}…`)
    const otherUpgrades = allUpgrades.filter(upgrade => !upgrades.includes(upgrade))
    const answer = await ask(
      upgradesPrompt(briefings, otherUpgrades),
      unpacked.map(({ root }) => root),
    )
    return update(({ upgrade }) => ({ answer: takePart(answer, upgrade, upgrades) }))
  } catch (error) {
    return update(() => ({ notChecked: error.message }))
  } finally {
    await Promise.all(unpacked.map(({ remove }) => remove()))
  }
}

/**
 * The part of an answer that is about one of the upgrades.
 * @param {Answer} answer
 * @param {Upgrade} upgrade
 * @param {Upgrade[]} upgrades  all that the question was about
 * @returns {Answer}
 */
function takePart({ places, remarks, leftOut }, upgrade, upgrades) {
  const isOwn = item => findUpgrade(item.package, upgrades) === upgrade
  return { places: places.filter(isOwn), remarks: remarks.filter(isOwn), leftOut: leftOut.filter(isOwn) }
}

/**
 * Finds the upgrade of a package. Claude does not always write its exact name, but also "zod 4.1", or "jest-dom" for
 * "@testing-library/jest-dom". What names no upgrade goes to the first one, so that nothing gets lost.
 * @param {string} text  what Claude wrote
 * @param {Upgrade[]} upgrades
 */
function findUpgrade(text, upgrades) {
  const [written] = text.split(/[\s,]/)
  const findBy = isMeant => upgrades.find(upgrade => namesOf(upgrade).some(isMeant))
  return findBy(name => name === written) ?? findBy(name => name.endsWith(`/${written}`)) ?? upgrades[0]
}

/** @param {Upgrade} upgrade */
function namesOf(upgrade) {
  return upgrade.packages.map(({ name }) => name)
}

/**
 * Checks what only shows when everything is upgraded together. Never throws.
 * @param {Result[]} results
 * @param {AllUpgrades} all
 * @param {Ask} ask
 * @returns {Promise<TogetherResult>}
 */
async function checkTogether(results, { requirements, smallUpgrades }, ask) {
  /** @type {TogetherResult} */
  const together = { ...requirements, answer: null, notChecked: null }
  const answers = results.flatMap(({ answer }) => answer ?? [])
  const isOnlyOne = results.length === 1 && smallUpgrades.length === 0 // Then its own check has seen everything
  if (isOnlyOne || answers.length === 0) return together

  try {
    printProgress('Claude is looking at all upgrades together…')
    const known = {
      places: answers.flatMap(({ places }) => places),
      remarks: answers.flatMap(({ remarks }) => remarks),
    }
    const manifestChanges = [
      ...results.map(({ briefing }) => briefing?.manifestChanges),
      await describeManifestChanges(smallUpgrades),
    ]
    const upgrades = results.map(({ upgrade }) => upgrade)
    const answer = await ask(
      togetherPrompt({
        upgrades,
        smallUpgrades,
        requirements,
        manifestChanges: manifestChanges.filter(Boolean).join('\n\n'),
        known,
      }),
    )
    together.answer = { ...answer, places: answer.places.filter(place => !known.places.some(isSamePlace(place))) }
  } catch (error) {
    together.notChecked = error.message
  }
  return together
}

/** @param {Place} place */
function isSamePlace({ file, line, symbol }) {
  return other => other.file === file && other.line === line && other.symbol === symbol
}
