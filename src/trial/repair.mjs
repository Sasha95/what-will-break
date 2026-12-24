// Lets Claude change the code in the copy until its scripts show no new problems any more.

import { join } from 'node:path'
import { count } from '../report/report.mjs'
import { printProgress, printScript } from '../report/terminal.mjs'
import { installAddedPackages, readPackageFiles } from './added-packages.mjs'
import { acceptChanges, acceptedState, findOriginalLine, ignoreNewFiles } from './project-copy.mjs'
import { applyPrompt, CHANGE_RULES, repairPrompt } from './prompts.mjs'
import { runScriptsAgain } from './scripts.mjs'

/** @typedef {import('../tools/claude.mjs').ClaudeCode} ClaudeCode */
/** @typedef {import('../tools/claude.mjs').Place} Place */
/** @typedef {import('../tools/claude.mjs').Remark} Remark */
/** @typedef {import('./scripts.mjs').ScriptResult} ScriptResult */
/** @typedef {import('./trial.mjs').Trial} Trial */

/** @typedef {Place & { isNewFile: boolean }} ChangedPlace  its line is the one of the original file, if there is one */

const MAX_REPAIRS = 5

/**
 * First Claude changes the places that the check has found. Then the scripts run, and Claude sees the output of the ones
 * with new problems. This goes on until there are none, or until Claude does not know what else to change.
 * @param {Trial} trial
 * @param {{ places: Place[], remarks: Remark[] }} known  what the check has found
 * @param {ClaudeCode} claude
 * @returns {Promise<{ after: ScriptResult[], places: ChangedPlace[], remarks: Remark[], problem: string | null }>}
 *   after: how the scripts end now; places: what Claude has changed beyond the known places; problem: why Claude failed
 */
export async function repair(trial, known, claude) {
  const { before, upgraded } = trial
  /** @type {ChangedPlace[]} */
  const places = []
  /** @type {Remark[]} */
  const remarks = []
  let after
  let problem = null

  /** @param {string} prompt */
  const change = async prompt => {
    const changes = await changeCode(trial, prompt, claude)
    places.push(...changes.places)
    remarks.push(...changes.remarks)
    return changes.hasChanged
  }

  try {
    if (known.places.length > 0) {
      printProgress(`Claude is changing the code (${count(known.places.length, 'place')})…`)
      await change(applyPrompt(upgraded, known.places, known.remarks))
    }
    after = await runScriptsOf(trial)
    for (let repairs = 0; repairs < MAX_REPAIRS; repairs++) {
      const failures = after.filter(({ hasNewProblem }) => hasNewProblem)
      if (failures.length === 0) break
      printProgress(`Claude is looking at what fails: ${failures.map(({ script }) => script.name).join(', ')}…`)
      const hasChanged = await change(repairPrompt(upgraded, failures, before, [...known.places, ...places], remarks))
      if (!hasChanged) break
      after = await runScriptsOf(trial)
    }
  } catch (error) {
    problem = error.message
    after = await runScriptsOf(trial) // Claude may have changed something before it failed
  }
  return { after, places, remarks, problem }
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
 * @param {string} prompt
 * @param {ClaudeCode} claude
 * @returns {Promise<{ places: ChangedPlace[], remarks: Remark[], hasChanged: boolean }>}
 */
async function changeCode({ copy, manager, packages }, prompt, claude) {
  const stateBefore = await acceptedState(copy)
  const packageFiles = await readPackageFiles(packages.map(({ folder }) => join(copy.folder, folder, 'package.json')))
  /** @type {string[]} */
  let notes = []
  let answer
  try {
    answer = await claude.changeCode(prompt, copy.folder, CHANGE_RULES)
  } finally {
    notes = await installAddedPackages(manager, packageFiles)
    await acceptChanges(copy)
  }

  const places = await Promise.all(
    answer.places.map(async place => {
      const line = await findOriginalLine(copy, place.file, place.line)
      return { ...place, line: line ?? place.line, isNewFile: line === null }
    }),
  )
  const remarks = [...answer.remarks, ...notes.map(text => ({ package: '', text }))]
  return { places, remarks, hasChanged: (await acceptedState(copy)) !== stateBefore }
}
