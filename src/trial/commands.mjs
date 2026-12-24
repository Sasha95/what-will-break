// Runs commands in the copy of the project: the package manager, and the scripts of the project.

import { spawn } from 'node:child_process'
import { basename, delimiter, dirname, relative } from 'node:path'
import { stripVTControlCharacters } from 'node:util'
import { SET_FOR_HOOKS } from '../tools/git.mjs'
import { onExit } from '../tools/on-exit.mjs'

/**
 * @typedef {object} CommandResult
 * @property {boolean} hasPassed  whether it ended without an error
 * @property {boolean} wasStopped  whether it took too long
 * @property {string} output  what it printed
 * @property {number} seconds  how long it took
 */

const MAX_OUTPUT = 1_000_000 // characters

/**
 * Runs a command and waits for its end. Never throws: a command that cannot start has not passed.
 * @param {string[]} command  the program and its arguments
 * @param {string} folder
 * @param {number} maxSeconds  after this time it is stopped, and has not passed
 * @param {Record<string, string>} [variables]  environment variables for this command alone
 * @returns {Promise<CommandResult>}
 */
export function runCommand([program, ...args], folder, maxSeconds, variables = {}) {
  return new Promise(resolve => {
    const startedAt = performance.now()
    let output = ''
    let wasStopped = false
    const addOutput = text => (output = cutMiddle(output + text, MAX_OUTPUT))

    // A command can start others, like the server of a test. "detached" puts all of them into a group of their own, so
    // that they can be stopped together.
    const child = spawn(program, args, {
      cwd: folder,
      env: { ...environmentFor(folder), ...variables },
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const stop = () => stopGroup(child.pid)
    const cancelStop = onExit(stop)
    const timer = setTimeout(() => {
      wasStopped = true
      addOutput(`\nStopped by what-will-break, because it did not end in ${Math.round(maxSeconds)} seconds`)
      stop()
    }, maxSeconds * 1000)

    const finish = hasPassed => {
      clearTimeout(timer)
      cancelStop()
      const seconds = (performance.now() - startedAt) / 1000
      resolve({ hasPassed, wasStopped, output: stripVTControlCharacters(output).trim(), seconds })
    }
    child.stdout.setEncoding('utf8').on('data', addOutput)
    child.stderr.setEncoding('utf8').on('data', addOutput)
    child.on('error', error => {
      addOutput(error.message.includes('ENOENT') ? `${program} is not installed` : error.message)
      finish(false)
    })
    child.on('exit', stop) // What it left running would keep "close" from coming
    child.on('close', exitCode => finish(exitCode === 0))
  })
}

/** Stops a program and everything that it started */
function stopGroup(pid) {
  try {
    process.kill(-pid, 'SIGKILL')
  } catch {
    // All of them have ended already
  }
}

const KEYS_OF_THIS_TOOL = /^(GITHUB_TOKEN$|ANTHROPIC|CLAUDE)/ // Neither the packages nor the scripts need them
const SET_BY_NPX = /^(INIT_CWD$|npm_package_|npm_config_(package|local_prefix)$)/ // They lead back to the original

/**
 * The user's environment, without what is only meant for this tool.
 * @param {string} folder  where the command runs
 */
function environmentFor(folder) {
  const { FORCE_COLOR, PATH, ...env } = process.env
  for (const name of Object.keys(env)) {
    if ([KEYS_OF_THIS_TOOL, SET_BY_NPX, SET_FOR_HOOKS].some(pattern => pattern.test(name))) delete env[name]
  }
  return {
    ...env,
    PWD: folder,
    PATH: PATH.split(delimiter)
      .filter(path => !belongsToOriginal(path))
      .join(delimiter),
    CI: 'true', // Test runners end by themselves then, instead of waiting for changes
    NO_COLOR: '1',
    HUSKY: '0', // No git hooks
    YARN_IGNORE_ENGINES: '1', // Yarn 1 would refuse everything when a package.json asks for another version of Node
  }
}

/**
 * npx puts the programs of the original project into PATH: "node_modules/.bin" of its folder and of all folders above.
 * They would hide that a program is missing in the copy.
 * @param {string} path
 */
function belongsToOriginal(path) {
  if (basename(path) !== '.bin') return false
  const projectFolder = dirname(dirname(path))
  return !relative(projectFolder, process.cwd()).startsWith('..')
}

/**
 * Leaves out the paragraphs that came already. When a hundred tests fail for the same reason, one of them says it all.
 * @param {string} text
 */
export function leaveOutRepetitions(text) {
  const known = new Set()
  const kept = []
  for (const paragraph of text.split(/\n(?:[ \t]*\n)+/)) {
    if (!known.has(paragraph)) kept.push(paragraph)
    else if (kept.at(-1) !== '[…]') kept.push('[…]')
    known.add(paragraph)
  }
  return kept.join('\n\n')
}

/**
 * Shortens a long text. The beginning and the end of what a command prints say the most.
 * @param {string} text
 * @param {number} maxLength
 */
export function cutMiddle(text, maxLength) {
  if (text.length <= maxLength) return text
  const half = Math.floor(maxLength / 2)
  return `${text.slice(0, half)}\n[…]\n${text.slice(-half)}`
}
