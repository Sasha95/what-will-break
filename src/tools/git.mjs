// Runs git.

import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const run = promisify(execFile)

const MAX_OUTPUT = 256 * 1024 * 1024 // bytes

/**
 * git sets these variables for the hooks that it starts. When this tool runs in a hook, they would lead every git
 * command to the user's repository, also the ones that are meant for the copy of it.
 */
export const SET_FOR_HOOKS = /^GIT_(DIR|COMMON_DIR|WORK_TREE|INDEX_FILE|OBJECT_DIRECTORY|PREFIX)$/

/**
 * Runs a git command. Throws when it fails.
 * @param {string} folder
 * @param {...string} args
 * @returns {Promise<string>} what git prints
 */
export async function git(folder, ...args) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !SET_FOR_HOOKS.test(name)))
  const { stdout } = await run('git', args, { cwd: folder, env, maxBuffer: MAX_OUTPUT })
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
