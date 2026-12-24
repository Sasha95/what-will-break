// Shared by the tests: temporary projects, canned downloads and a stand-in for Claude Code, so that no test needs the
// network or an account.

import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { parseVersion } from '../src/upgrades/versions.mjs'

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
 * Creates a git repository with one commit, on the branch "main".
 * @param {TestContext} t
 * @param {Record<string, string | object>} files
 * @returns {Promise<string>} the path of the folder
 */
export async function createRepository(t, files) {
  const folder = await createFolder(t, files)
  const git = (...args) => execFileSync('git', args, { cwd: folder })
  git('init', '--quiet', '--initial-branch', 'main')
  git('config', 'user.name', 'Test')
  git('config', 'user.email', 'test@example.com')
  git('add', '--all')
  git('commit', '--quiet', '--allow-empty', '--message', 'First commit')
  return folder
}

/**
 * Stands for the copy of a project that --try and --fix make.
 * @param {string} folder  a git repository, like the one from createRepository
 * @returns {import('../src/trial/project-copy.mjs').ProjectCopy}
 */
export function asCopy(folder) {
  const start = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: folder, encoding: 'utf8' }).trim()
  return { folder, topFolder: folder, original: folder, start, changedByScripts: new Set(), remove: async () => {} }
}

/**
 * Answers downloads without the network. An address that is not in the list does not exist (HTTP 404).
 * @param {TestContext} t
 * @param {Record<string, string | object | number | Error | Response>} answers  address → a text, bytes, an object to
 *   send as JSON, the HTTP status of a failure, the error of a server that cannot be reached, or a complete answer
 * @returns {string[]} the addresses that were asked for, updated while the test runs
 */
export function mockDownloads(t, answers) {
  /** @type {string[]} */
  const requested = []
  t.mock.method(globalThis, 'fetch', async address => {
    requested.push(address)
    const answer = answers[address] ?? 404
    if (answer instanceof Error) throw answer
    if (answer instanceof Response) return answer.clone()
    if (typeof answer === 'number') return new Response('', { status: answer })
    const isReady = typeof answer === 'string' || answer instanceof Uint8Array
    return new Response(isReady ? answer : JSON.stringify(answer))
  })
  return requested
}

/**
 * Like mockDownloads, for a test that starts a program of its own. All other addresses are really asked, so that the
 * test can have its own server.
 * @param {Record<string, object>} answers  address → an object to send as JSON
 * @returns {string[]} the options for Node
 */
export function withDownloads(answers) {
  const code = `
    const answers = ${JSON.stringify(answers)}
    const { fetch } = globalThis
    globalThis.fetch = async (address, request) => {
      if (address in answers) return new Response(JSON.stringify(answers[address]))
      return address.startsWith('http://127.0.0.1') ? fetch(address, request) : new Response('', { status: 404 })
    }`
  return ['--import', `data:text/javascript,${encodeURIComponent(code)}`]
}

/**
 * npm's answer with the versions of a package.
 * @param {string[]} versions
 */
export function published(...versions) {
  return { versions: Object.fromEntries(versions.map(version => [version, {}])) }
}

/**
 * GitHub's answer with all files of a repository.
 * @param {string[]} paths
 */
export function fileList(...paths) {
  return { tree: paths.map(path => ({ type: 'blob', path })) }
}

/**
 * A package as npm stores it: a compressed tar archive.
 * @param {Record<string, string>} files  path → text
 */
export function createPackage(files) {
  const blocks = Object.entries(files).flatMap(([path, text]) => [tarHeader(path, text.length), paddedToBlock(text)])
  return gzipSync(Buffer.concat([...blocks, Buffer.alloc(1024)])) // Two empty blocks mark the end
}

/**
 * The block in front of a file in a tar archive.
 * @param {string} path
 * @param {number} size
 * @param {string} [type]  '0' for a file, '2' for a link, '5' for a folder
 */
export function tarHeader(path, size, type = '0') {
  const header = Buffer.alloc(512)
  header.write(path, 0)
  header.write(size.toString(8).padStart(11, '0'), 124)
  header.write(type, 156)
  header.write('ustar', 257)
  return header
}

/** @param {string} text */
export function paddedToBlock(text) {
  return Buffer.concat([Buffer.from(text), Buffer.alloc((512 - (text.length % 512)) % 512)])
}

/**
 * Puts a program first in the PATH, for the time of the test.
 * @param {TestContext} t
 * @param {string} name
 * @param {string} code  for Node
 */
export async function installProgram(t, name, code) {
  const folder = await createFolder(t, {})
  await writeFile(join(folder, name), `#!/usr/bin/env node\n${code}`, { mode: 0o755 })
  setVariable(t, 'PATH', folder + delimiter + process.env.PATH)
}

/**
 * Installs a program that plays npm. "npm install" writes a lock file, and packages that have only a version. It fails
 * when package.json has the dependency "not-installable". "npm run" runs a script like the real one.
 * @param {TestContext} t
 */
export async function installFakeNpm(t) {
  const code = `
const { spawnSync } = require('node:child_process')
const { mkdirSync, readFileSync, writeFileSync } = require('node:fs')
const [command, script] = process.argv.slice(2)
const { scripts, dependencies = {}, overrides = {} } = JSON.parse(readFileSync('package.json', 'utf8'))
if (command === 'run') {
  process.exitCode = spawnSync(scripts[script], { shell: true, stdio: 'inherit' }).status
} else if (dependencies['not-installable']) {
  console.error('npm error code E404')
  process.exitCode = 1
} else {
  for (const [name, range] of Object.entries(dependencies)) {
    const version = (overrides[name]?.['.'] ?? range).replace(/^[^0-9]+/, '')
    mkdirSync('node_modules/' + name, { recursive: true })
    writeFileSync('node_modules/' + name + '/package.json', JSON.stringify({ version }))
  }
  writeFileSync('package-lock.json', JSON.stringify({ versions: dependencies }))
}
`
  await installProgram(t, 'npm', code)
}

/**
 * What a program prints, and which files it writes into the folder where it runs.
 * @typedef {{ stdout?: string | object, stderr?: string, exitCode?: number, files?: Record<string, string> }} Behavior
 */

/**
 * @typedef {object} Call
 * @property {string[]} args
 * @property {string} prompt
 * @property {string} systemPrompt
 * @property {Record<string, string>} env
 * @property {string} folder
 */

/**
 * Installs a program that plays Claude Code.
 * @param {TestContext} t
 * @param {Behavior} behavior
 * @param {Behavior} [aboutAllTogether]  for the question about all upgrades together; the same when it is left out
 * @param {Behavior} [whenChanging]  for the times when it may change files; the same when it is left out
 * @returns {Promise<() => Promise<Call[]>>} reads how the program was called, in the order of the calls
 */
export async function installFakeClaude(t, behavior, aboutAllTogether = behavior, whenChanging = behavior) {
  const callsFile = join(await createFolder(t, { 'calls.jsonl': '' }), 'calls.jsonl')
  const code = `
const { appendFileSync, readFileSync, writeFileSync } = require('node:fs')
const prompt = readFileSync(0, 'utf8')
const args = process.argv.slice(2)
const systemPromptFile = args[args.indexOf('--system-prompt-file') + 1]
const systemPrompt = args.includes('--system-prompt-file') ? readFileSync(systemPromptFile, 'utf8') : ''
const call = { args, prompt, systemPrompt, env: process.env, folder: process.cwd() }
appendFileSync(${JSON.stringify(callsFile)}, JSON.stringify(call) + '\\n')

const behaviors = ${JSON.stringify({ usual: behavior, aboutAllTogether, whenChanging })}
const isAboutAllTogether = /all upgraded at the same time/.test(prompt)
const situation = args.includes('acceptEdits') ? 'whenChanging' : isAboutAllTogether ? 'aboutAllTogether' : 'usual'
const { stdout = '', stderr = '', exitCode = 0, files = {} } = behaviors[situation]
for (const [file, text] of Object.entries(files)) writeFileSync(file, text)
process.stdout.write(typeof stdout === 'string' ? stdout : JSON.stringify(stdout))
process.stderr.write(stderr)
process.exitCode = exitCode
`
  await installProgram(t, 'claude', code)
  setVariable(t, 'XDG_CACHE_HOME', await createFolder(t, {})) // It has said nothing yet that could be remembered
  return async () => {
    const calls = await readFile(callsFile, 'utf8')
    return calls.trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
  }
}

/**
 * What Claude Code prints when it has found the given places.
 * @param {Partial<import('../src/tools/claude.mjs').Place>[]} places
 * @param {string[]} [remarks]
 */
export function claudeAnswer(places, remarks = []) {
  const example = {
    package: 'react',
    file: 'index.js',
    line: 1,
    symbol: 'render',
    change: 'render was removed.',
    fix: 'Use createRoot.',
  }
  const structured_output = {
    places: places.map(place => ({ ...example, ...place })),
    remarks: remarks.map(text => ({ package: 'react', text })),
    olderVersions: [],
    memo: '',
  }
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
 * @param {string} name
 * @param {string} from
 * @param {string} to
 * @param {import('../src/upgrades/dependencies.mjs').Manifest} [manifest]  the package.json of the new version
 * @returns {import('../src/upgrades/dependencies.mjs').Dependency}
 */
export function createDependency(name, from, to, manifest = {}) {
  return { name, usedIn: [''], current: v(from), target: v(to), repository: 'owner/repo', directory: '', manifest }
}

/**
 * An upgrade of one or more packages from the repository "owner/repo".
 * @param {string} from
 * @param {string} to
 * @param {string[]} [names]
 * @returns {import('../src/upgrades/upgrades.mjs').Upgrade}
 */
export function createUpgrade(from, to, names = ['pkg']) {
  const packages = names.map(name => createDependency(name, from, to))
  return { packages, from: v(from), to: v(to), repository: 'owner/repo' }
}
