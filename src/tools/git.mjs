// Runs git.

import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const run = promisify(execFile)

const MAX_OUTPUT = 256 * 1024 * 1024 // bytes

/**
 * Runs a git command. Throws when it fails.
 * @param {string} folder
 * @param {...string} args
 * @returns {Promise<string>} what git prints
 */
export async function git(folder, ...args) {
  const { stdout } = await run('git', args, { cwd: folder, maxBuffer: MAX_OUTPUT })
  return stdout
}

/**
 * Like git, for commands that print paths with a zero byte after each of them, which is what the option -z does.
 * @param {string} folder
 * @param {...string} args
 * @returns {Promise<string[]>}
 */
export async function gitPaths(folder, ...args) {
  const output = await git(folder, ...args)
  return output.split('\0').filter(path => path !== '')
}
