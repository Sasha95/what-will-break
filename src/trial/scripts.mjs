// Runs the scripts of the project before and after the upgrade, and finds out which problems are new.

import { join } from 'node:path'
import { isSnapshot } from '../project/source-files.mjs'
import { runCommand } from './commands.mjs'
import { acceptChangesOfScripts, listChangedFiles } from './project-copy.mjs'

/** @typedef {import('./choose-scripts.mjs').Script} Script */
/** @typedef {import('./project-copy.mjs').ProjectCopy} ProjectCopy */

/**
 * How a script ended.
 * @typedef {import('./commands.mjs').CommandResult & ScriptFacts} ScriptResult
 *
 * @typedef {object} ScriptFacts
 * @property {Script} script
 * @property {boolean} failedBefore  whether it failed already before the upgrade
 * @property {boolean} hasNewProblem  whether it fails now, and did not do that before in the same way
 * @property {boolean} hasUsedFixer  whether the fixer has changed the code
 */

const MAX_SECONDS = 10 * 60

// Usually the scripts run as if they were in CI. But there, test runners do not write snapshots that are missing.
const OUTSIDE_OF_CI = { CI: '', GITHUB_ACTIONS: '' }

/**
 * Runs scripts one after the other, because they can get in each other's way.
 * @param {Script[]} scripts
 * @param {string} projectFolder
 * @param {(result: ScriptResult) => void} onResult  is called after each script
 * @returns {Promise<ScriptResult[]>}
 */
export async function runScripts(scripts, projectFolder, onResult) {
  const results = []
  for (const script of scripts) {
    const ended = await runInFolderOf(script, script.command, projectFolder, MAX_SECONDS)
    const result = { ...ended, script, failedBefore: false, hasNewProblem: false, hasUsedFixer: false }
    results.push(result)
    onResult(result)
  }
  return results
}

/**
 * Runs the same scripts again in the copy, after the upgrade.
 * @param {ScriptResult[]} before  how they ended before the upgrade
 * @param {ProjectCopy} copy
 * @param {(result: ScriptResult) => void} onResult  is called after each script
 * @returns {Promise<ScriptResult[]>}
 */
export async function runScriptsAgain(before, copy, onResult) {
  const canMissSnapshots = (await listChangedFiles(copy)).some(isSnapshot)
  const results = []
  for (const resultBefore of before) {
    const result = await runScriptAgain(resultBefore, copy.folder, canMissSnapshots)
    results.push(result)
    onResult(result)
  }
  await acceptChangesOfScripts(copy)
  return results
}

/**
 * Runs a script again. When it fails, the tools of the project can help: a linter can repair the code itself, and a
 * test runner can write the snapshots that Claude has removed because they were old.
 * @param {ScriptResult} before
 * @param {string} projectFolder
 * @param {boolean} canMissSnapshots  whether the upgrade has changed snapshots until now
 * @returns {Promise<ScriptResult>}
 */
async function runScriptAgain(before, projectFolder, canMissSnapshots) {
  const { script, seconds } = before
  const maxSeconds = Math.min(MAX_SECONDS, 60 + 3 * seconds) // A script that takes much longer now is stuck
  const run = (command, variables) => runInFolderOf(script, command, projectFolder, maxSeconds, variables)

  let ended = await run(script.command)
  // Without a problem before the upgrade, everything that the fixer changes has to do with the upgrade
  const usesFixer = !ended.hasPassed && before.hasPassed && script.fixer !== null
  if (usesFixer) {
    await run(script.fixer)
    ended = await run(script.command)
  }
  if (!ended.hasPassed && canMissSnapshots && /snapshot/i.test(ended.output)) {
    await run(script.command, OUTSIDE_OF_CI)
    ended = await run(script.command)
  }
  return {
    ...ended,
    script,
    failedBefore: !before.hasPassed,
    hasNewProblem: hasNewProblem(ended, before),
    hasUsedFixer: usesFixer,
  }
}

/**
 * @param {Script} script
 * @param {string[]} command  the one of the script or of its fixer
 * @param {string} projectFolder
 * @param {number} maxSeconds
 * @param {Record<string, string>} [variables]  environment variables for this command alone
 */
async function runInFolderOf(script, command, projectFolder, maxSeconds, variables) {
  const result = await runCommand(command, join(projectFolder, script.folder), maxSeconds, variables)
  return { ...result, output: tidyUp(result.output, projectFolder) }
}

/**
 * Leaves out what would only be in the way, in the report and for Claude.
 * @param {string} output
 * @param {string} projectFolder
 */
function tidyUp(output, projectFolder) {
  // Tests can print a long table that says how much of every file they have covered, but nothing about failures
  const isTable = line => line.split('|').length > 5 // File | % Stmts | % Branch | % Funcs | % Lines | Uncovered Lines
  const lines = output.split('\n').filter(line => !isTable(line))
  // Nobody can open the files of the copy when it is gone. But the project has the same ones.
  return lines.join('\n').replaceAll(`${projectFolder}/`, '').replaceAll(projectFolder, '.')
}

/**
 * Many projects have a linter or a test that fails already. Such a script still tells something: when it prints lines
 * that it did not print before, the upgrade may have broken more.
 * @param {import('./commands.mjs').CommandResult} result
 * @param {ScriptResult} before
 */
function hasNewProblem(result, before) {
  if (result.hasPassed) return false
  if (before.hasPassed) return true
  const known = new Set(comparableLines(before.output))
  return comparableLines(result.output).some(line => !known.has(line))
}

/** The lines of an output without what differs in every run, like the time that something took */
function comparableLines(output) {
  return output.split('\n').map(line => line.replace(/\d+(\.\d+)?/g, '0').trim())
}
