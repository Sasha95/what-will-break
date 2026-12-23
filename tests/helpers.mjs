// Shared by the tests: temporary projects, canned downloads and a stand-in for Claude Code, so that no test needs the
// network or an account.

import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { parseVersion } from '../src/versions.mjs'

/** @typedef {import('node:test').TestContext} TestContext */

/**
 * Creates a folder with the given files and deletes it after the test.
 * @param {TestContext} t
 * @param {Record<string, string | object>} files  path → text, or an object to write as JSON
 * @returns {Promise<string>} the path of the folder
 */
export async function createFolder(t, files) {
  const folder = await realpath(await mkdtemp(join(tmpdir(), 'what-will-break-')))
  t.after(() => rm(folder, { recursive: true }))
  for (const [path, content] of Object.entries(files)) {
    const text = typeof content === 'string' ? content : JSON.stringify(content)
    await mkdir(dirname(join(folder, path)), { recursive: true })
    await writeFile(join(folder, path), text)
  }
  return folder
}

/**
 * Answers downloads without the network. An address that is not in the list does not exist (HTTP 404).
 * @param {TestContext} t
 * @param {Record<string, string | object | number | Error>} answers  address → a text, an object to send as JSON, the
 *   HTTP status of a failure, or the error of a server that cannot be reached
 * @returns {string[]} the addresses that were asked for, updated while the test runs
 */
export function mockDownloads(t, answers) {
  /** @type {string[]} */
  const requested = []
  t.mock.method(globalThis, 'fetch', async address => {
    requested.push(address)
    const answer = answers[address] ?? 404
    if (answer instanceof Error) throw answer
    if (typeof answer === 'number') return new Response('', { status: answer })
    return new Response(typeof answer === 'string' ? answer : JSON.stringify(answer))
  })
  return requested
}

/**
 * npm's answer with the versions of a package.
 * @param {string[]} versions
 */
export function published(...versions) {
  return { versions: Object.fromEntries(versions.map(version => [version, {}])) }
}

/**
 * Puts a program that plays Claude Code first in the PATH.
 * @param {TestContext} t
 * @param {{ stdout?: string | object, stderr?: string, exitCode?: number }} behavior
 * @returns {Promise<() => Promise<{ args: string[], prompt: string, env: Record<string, string>, folder: string }>>}
 *   reads how the program was called
 */
export async function installFakeClaude(t, { stdout = '', stderr = '', exitCode = 0 }) {
  const folder = await createFolder(t, {})
  const callFile = join(folder, 'call.json')
  const output = typeof stdout === 'string' ? stdout : JSON.stringify(stdout)
  const program = `#!/usr/bin/env node
const { readFileSync, writeFileSync } = require('node:fs')
const call = { args: process.argv.slice(2), prompt: readFileSync(0, 'utf8'), env: process.env, folder: process.cwd() }
writeFileSync(${JSON.stringify(callFile)}, JSON.stringify(call))
process.stdout.write(${JSON.stringify(output)})
process.stderr.write(${JSON.stringify(stderr)})
process.exitCode = ${exitCode}
`
  await writeFile(join(folder, 'claude'), program, { mode: 0o755 })
  setVariable(t, 'PATH', folder + delimiter + process.env.PATH)
  return async () => JSON.parse(await readFile(callFile, 'utf8'))
}

/**
 * What Claude Code prints when it has found the given places.
 * @param {Partial<import('../src/claude.mjs').Place>[]} places
 * @param {string[]} [remarks]
 */
export function claudeAnswer(places, remarks = []) {
  const example = { file: 'index.js', line: 1, symbol: 'render', change: 'render was removed.', fix: 'Use createRoot.' }
  const structured_output = { places: places.map(place => ({ ...example, ...place })), remarks }
  return { type: 'result', is_error: false, result: '', structured_output }
}

/**
 * Sets an environment variable for the time of the test, or removes it when the value is undefined.
 * @param {TestContext} t
 * @param {string} name
 * @param {string | undefined} value
 */
export function setVariable(t, name, value) {
  const before = process.env[name]
  const set = to => {
    if (to === undefined) delete process.env[name]
    else process.env[name] = to
  }
  set(value)
  t.after(() => set(before))
}

/**
 * Shorter to write than an array: v('1.2.3')
 * @param {string} text
 */
export function v(text) {
  return parseVersion(text) ?? []
}

/**
 * An upgrade of one or more packages from the repository "owner/repo".
 * @param {string} from
 * @param {string} to
 * @param {string[]} [names]
 * @returns {import('../src/dependencies.mjs').Upgrade}
 */
export function createUpgrade(from, to, names = ['pkg']) {
  const [current, latest] = [v(from), v(to)]
  const repository = 'owner/repo'
  const packages = names.map(name => ({ name, current, latest, repository, directory: '' }))
  return { packages, from: current, to: latest, repository }
}
