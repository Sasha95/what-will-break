// Code that Claude adds only to see what happens in a script that fails. It is taken out again as soon as the script has
// run with it.

import { rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { printProgress, printScript } from '../report/terminal.mjs'
import { readTextInside } from '../tools/files.mjs'
import { acceptChanges, ignoreNewFiles, listChangedFiles } from './project-copy.mjs'
import { runScriptsAgain } from './scripts.mjs'

/** @typedef {import('./project-copy.mjs').ProjectCopy} ProjectCopy */
/** @typedef {import('./scripts.mjs').ScriptResult} ScriptResult */
/** @typedef {import('./trial.mjs').Trial} Trial */

// The comments around it
export const BEGIN = 'what-will-break: begin'
export const END = 'what-will-break: end'
const TEMPORARY_CODE = new RegExp(`^.*${BEGIN}.*\\n[^]*?^.*${END}.*(\\n|$)`, 'gm')

/**
 * Runs the failing scripts with the temporary code, if there is some. The other scripts do not see it, because it would
 * only disturb them: a linter, for example, does not like code that prints something.
 * @param {Trial} trial
 * @param {ScriptResult[]} failures
 * @returns {Promise<ScriptResult[]>} the scripts that still fail, with what they print now; none without such code
 */
export async function runWithTemporaryCode({ copy, before }, failures) {
  const files = await listFilesWithTemporaryCode(copy)
  if (files.length === 0) return []
  const scripts = failures.map(({ script }) => script)
  printProgress(`Running ${scripts.map(({ name }) => name).join(', ')} with code that prints more…`)
  const beforeThem = before.filter(({ script }) => scripts.includes(script))
  const results = await runScriptsAgain(beforeThem, copy.folder, printScript)
  await ignoreNewFiles(copy)
  await removeTemporaryCode(copy)
  await acceptChanges(copy)
  return results.filter(({ hasNewProblem }) => hasNewProblem)
}

/** @param {ProjectCopy} copy */
export async function removeTemporaryCode(copy) {
  for (const { path, text } of await listFilesWithTemporaryCode(copy)) {
    const rest = text.replace(TEMPORARY_CODE, '')
    if (rest.trim() === '') await rm(path)
    else await writeFile(path, rest)
  }
}

/** @param {ProjectCopy} copy */
async function listFilesWithTemporaryCode(copy) {
  const files = []
  for (const file of await listChangedFiles(copy)) {
    const text = await readTextInside(copy.folder, file)
    if (text?.includes(BEGIN)) files.push({ path: join(copy.folder, file), text })
  }
  return files
}
