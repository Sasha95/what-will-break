// Lets Claude change the code in the copy until its scripts show no new problems any more.

import { join } from 'node:path'
import { count } from '../report/report.mjs'
import { printProgress, printScript } from '../report/terminal.mjs'
import { compareVersions } from '../upgrades/versions.mjs'
import { installAddedPackages, readPackageFiles } from './added-packages.mjs'
import { installOlderVersions } from './older-versions.mjs'
import { acceptChanges, acceptedState, deleteEmptiedFiles, findOriginalLine, ignoreNewFiles } from './project-copy.mjs'
import { applyPrompt, CHANGE_RULES, repairPrompt } from './prompts.mjs'
import { runScriptsAgain } from './scripts.mjs'
import { removeTemporaryCode, runWithTemporaryCode } from './temporary-code.mjs'

/** @typedef {import('../tools/claude.mjs').ClaudeCode} ClaudeCode */
/** @typedef {import('../tools/claude.mjs').Place} Place */
/** @typedef {import('../tools/claude.mjs').Remark} Remark */
/** @typedef {import('../upgrades/dependencies.mjs').Dependency} Dependency */
/** @typedef {import('./older-versions.mjs').SetBack} SetBack */
/** @typedef {import('./scripts.mjs').ScriptResult} ScriptResult */
/** @typedef {import('./trial.mjs').Trial} Trial */

/** @typedef {Place & { isNewFile: boolean }} ChangedPlace  its line is the one of the original file, if there is one */

/**
 * What came out of the repairs.
 * @typedef {object} RepairResult
 * @property {ScriptResult[]} after  how the scripts end now
 * @property {ChangedPlace[]} places  what Claude has changed beyond the known places
 * @property {Remark[]} remarks
 * @property {SetBack[]} setBack  the packages that got an older version, because others do not work with the new one
 * @property {string | null} problem  why Claude failed
 */

/**
 * What came out of one run of Claude.
 * @typedef {object} Changes
 * @property {ChangedPlace[]} places
 * @property {Remark[]} remarks
 * @property {Remark[]} notes  what what-will-break has to say about the changes, like that a package was not added
 * @property {SetBack[]} setBack
 * @property {boolean} hasChanged
 */

const MAX_REPAIRS = 5

/**
 * First Claude changes the places that the check has found. Then the scripts run, and Claude sees the output of the
 * ones with new problems. This goes on until there are none, or until Claude does not know what else to change.
 * @param {Trial} trial
 * @param {{ places: Place[], remarks: Remark[] }} known  what the check has found
 * @param {ClaudeCode} claude
 * @returns {Promise<RepairResult>}
 */
export async function repair(trial, known, claude) {
  const { before } = trial
  /** @type {Map<string, ChangedPlace>} */
  const places = new Map() // by file and line, because a later repair can change the same place again
  /** @type {Remark[]} */
  let remarks = [] // Claude writes them anew every time, because a repair can settle what was open before
  /** @type {Remark[]} */
  const notes = []
  /** @type {Map<string, SetBack>} */
  const setBack = new Map() // by the names of the packages
  /** @type {ScriptResult[] | null} */
  let after = null // null as long as the scripts have not run with the code as it is now
  let problem = null

  const installed = () =>
    trial.upgraded
      .map(dependency => setBack.get(dependency.name)?.dependency ?? dependency)
      .filter(({ current, target }) => compareVersions(current, target) !== 0)

  /** @param {string} prompt */
  const change = async prompt => {
    const changes = await changeCode(trial, installed(), prompt, claude)
    for (const place of changes.places) places.set(addressOf(place), place)
    remarks = changes.remarks
    notes.push(...changes.notes)
    for (const older of changes.setBack) setBack.set(older.dependency.name, older)
    return changes.hasChanged
  }

  try {
    if (known.places.length > 0) {
      printProgress(`Claude is changing the code (${count(known.places.length, 'place')})…`)
      await change(applyPrompt(installed(), known.places, known.remarks, before))
      known.places.forEach(place => places.delete(addressOf(place))) // The report has them already
    }
    after = await runScriptsOf(trial)
    let failures = after.filter(({ hasNewProblem }) => hasNewProblem)
    for (let runsLeft = MAX_REPAIRS; runsLeft > 0 && failures.length > 0; runsLeft--) {
      printProgress(`Claude is looking at what fails: ${failures.map(({ script }) => script.name).join(', ')}…`)
      const prompt = repairPrompt({
        upgraded: installed(),
        failures,
        before,
        places: [...known.places, ...places.values()],
        remarks: [...known.remarks, ...notes],
        ownRemarks: remarks,
        runsLeft,
      })
      const hasChanged = await change(prompt)
      if (!hasChanged) break
      after = null
      failures = await runWithTemporaryCode(trial, failures)
      if (failures.length > 0) continue
      after = await runScriptsOf(trial)
      failures = after.filter(({ hasNewProblem }) => hasNewProblem)
    }
  } catch (error) {
    problem = error.message
    after = null // Claude may have changed something before it failed
    await removeTemporaryCode(trial.copy)
  }
  return {
    after: after ?? (await runScriptsOf(trial)),
    places: [...places.values()],
    remarks: [...remarks, ...notes],
    setBack: [...setBack.values()],
    problem,
  }
}

/** @param {Place} place */
function addressOf({ file, line }) {
  return `${file}:${line}`
}

/** @param {Trial} trial */
async function runScriptsOf({ copy, before }) {
  printProgress('Running the scripts of the project…')
  const results = await runScriptsAgain(before, copy.folder, printScript)
  await ignoreNewFiles(copy)
  await acceptChanges(copy) // Scripts can also change files that were there before, like a formatter does
  return results
}

/**
 * Runs Claude once, and makes its changes a part of the upgrade.
 * @param {Trial} trial
 * @param {Dependency[]} installed  the upgraded packages, with the versions that they have in the copy now
 * @param {string} prompt
 * @param {ClaudeCode} claude
 * @returns {Promise<Changes>}
 */
async function changeCode(trial, installed, prompt, claude) {
  const { copy, manager, packages } = trial
  const stateBefore = await acceptedState(copy)
  const packageFiles = await readPackageFiles(packages.map(({ folder }) => join(copy.folder, folder, 'package.json')))
  let takenBack = []
  let answer
  try {
    answer = await claude.changeCode(prompt, copy.folder, CHANGE_RULES)
  } finally {
    takenBack = await installAddedPackages(manager, packageFiles)
    await deleteEmptiedFiles(copy)
    await acceptChanges(copy)
  }
  const older = await installOlderVersions(trial, installed, answer.olderVersions)
  await acceptChanges(copy)

  const places = await Promise.all(
    answer.places.map(async place => {
      const line = await findOriginalLine(copy, place.file, place.line)
      return { ...place, line: line ?? place.line, isNewFile: line === null }
    }),
  )
  return {
    places,
    remarks: answer.remarks,
    notes: [...takenBack, ...older.notes].map(text => ({ package: '', text })),
    setBack: older.setBack,
    hasChanged: (await acceptedState(copy)) !== stateBefore,
  }
}
