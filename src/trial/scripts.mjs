// Runs the scripts of the project before and after the upgrade, and finds out which problems are new.

import { join } from 'node:path'
import { runCommand } from './commands.mjs'

/** @typedef {import('./choose-scripts.mjs').Script} Script */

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
    const ended = await runScript(script.command, join(projectFolder, script.folder), MAX_SECONDS)
    const result = { ...ended, script, failedBefore: false, hasNewProblem: false, hasUsedFixer: false }
    results.push(result)
    onResult(result)
  }
  return results
}

/**
 * Runs the same scripts again, after the upgrade.
 * @param {ScriptResult[]} before  how they ended before the upgrade
 * @param {string} projectFolder
 * @param {(result: ScriptResult) => void} onResult  is called after each script
 * @returns {Promise<ScriptResult[]>}
 */
export async function runScriptsAgain(before, projectFolder, onResult) {
  const results = []
  for (const resultBefore of before) {
    const { script, seconds } = resultBefore
    const maxSeconds = Math.min(MAX_SECONDS, 60 + 3 * seconds) // A script that takes much longer now is stuck
    const run = command => runScript(command, join(projectFolder, script.folder), maxSeconds)

    let ended = await run(script.command)
    // Without a problem before the upgrade, everything that the fixer changes has to do with the upgrade
    const usesFixer = !ended.hasPassed && resultBefore.hasPassed && script.fixer !== null
    if (usesFixer) {
      await run(script.fixer)
      ended = await run(script.command)
    }
    const result = {
      ...ended,
      script,
      failedBefore: !resultBefore.hasPassed,
      hasNewProblem: hasNewProblem(ended, resultBefore),
      hasUsedFixer: usesFixer,
    }
    results.push(result)
    onResult(result)
  }
  return results
}

/**
 * Tests can print how much of every file they have covered. That long table says nothing about failures, but it would
 * push them out of the report and of what Claude gets to see.
 * @type {typeof runCommand}
 */
async function runScript(command, folder, maxSeconds) {
  const result = await runCommand(command, folder, maxSeconds)
  const isTable = line => line.split('|').length > 5 // File | % Stmts | % Branch | % Funcs | % Lines | Uncovered Lines
  const lines = result.output.split('\n').filter(line => !isTable(line))
  return { ...result, output: lines.join('\n') }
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
