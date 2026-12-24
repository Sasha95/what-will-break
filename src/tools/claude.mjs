// Runs Claude Code, as `claude -p`, with the user's own login.
//
// Release notes are written by strangers, so nothing in them may lead to more than a wrong answer. In the project,
// Claude can only read files. In the copy that --try and --fix make, it can change them. It never runs a command.

import { execFile } from 'node:child_process'
import { tmpdir } from 'node:os'
import { relative, resolve } from 'node:path'
import { createGate } from './concurrency.mjs'
import { readTextInside, SECRET_FILES } from './files.mjs'
import { findAnswer, fingerprint, keepAnswer } from './memory.mjs'
import { onExit } from './on-exit.mjs'

/**
 * A place in the code that has to change.
 * @typedef {object} Place
 * @property {string} package  the package whose upgrade affects it
 * @property {string} file  relative to the project folder
 * @property {number} line
 * @property {string} symbol  the API or the pattern that is affected
 * @property {string} change  what is different after the upgrade
 * @property {string} fix
 */

/**
 * What needs attention but has no single line, like a new minimum Node version.
 * @typedef {object} Remark
 * @property {string} package
 * @property {string} text
 */

/**
 * A package that has to get an older version than planned, because others do not work with the new one yet.
 * @typedef {object} OlderVersion
 * @property {string} package
 * @property {string} version  "6.0.3", or a range like "^6.0.0" that stands for its newest version
 * @property {string} reason
 */

/**
 * What Claude says after it has changed files. The places are the ones that it has changed.
 * @typedef {Answer & { olderVersions: OlderVersion[], memo: string }} ChangeAnswer  memo: what it wants to know the
 *   next time, because it remembers nothing
 */

/**
 * What the questions are about.
 * @typedef {object} Project
 * @property {string} folder
 * @property {string} systemPromptFile  what Claude is told before every question
 * @property {string} state  a fingerprint of the system prompt and of all files
 */

/**
 * @typedef {object} Answer
 * @property {Place[]} places
 * @property {Remark[]} remarks
 * @property {Place[]} leftOut  places that Claude named, but that the project does not have
 */

const TIMEOUT_MINUTES = 20
const RUNS_AT_ONCE = 8

const ALWAYS = [
  ['--print'], // answer once and exit
  ['--output-format', 'json'],
  ['--safe-mode'], // no hooks, plugins, skills or CLAUDE.md
  ['--setting-sources', 'user'], // the user's settings can hold the login; a project's settings could run a command
  ['--strict-mcp-config'], // no MCP servers
  ['--disallowedTools', SECRET_FILES.map(beginning => `Read(**/${beginning}*)`).join(',')], // also when it searches
  ['--no-session-persistence'], // keep these runs out of the user's list of sessions
  ['--effort', 'medium'], // a higher one that the user has set for other work could cost several times as much
].flat()

// What Claude has to answer with, as JSON schemas. All questions about a project have the same one, because requests can
// share Claude's cache only when they begin in the same way.
const objectWith = properties => ({ type: 'object', properties, required: Object.keys(properties) })
const listOf = properties => ({ type: 'array', items: objectWith(properties) })
const TEXT = { type: 'string' }
const PLACES = listOf({ package: TEXT, file: TEXT, line: { type: 'integer' }, symbol: TEXT, change: TEXT, fix: TEXT })
const REMARKS = listOf({ package: TEXT, text: TEXT })
const OLDER_VERSIONS = listOf({ package: TEXT, version: TEXT, reason: TEXT })

const answerWith = properties => ['--json-schema', JSON.stringify(objectWith(properties))]
const FINDINGS = answerWith({ places: PLACES, remarks: REMARKS })
const CHANGES = answerWith({ places: PLACES, remarks: REMARKS, olderVersions: OLDER_VERSIONS, memo: TEXT })

// "dontAsk" refuses what the user has not allowed, like files outside the project. "acceptEdits" also allows to change
// files, but only in the folder where Claude runs.
const CAN_READ = ['--tools', 'Read,Grep,Glob', '--permission-mode', 'dontAsk']
const CAN_EDIT = ['--tools', 'Read,Grep,Glob,Edit,Write', '--permission-mode', 'acceptEdits']
const ONLY_WRITES = ['--tools', '', '--model', 'haiku', '--system-prompt', 'You read long texts and shorten them.']

/** Claude Code, and what it has cost so far */
export class ClaudeCode {
  /** The price of all runs in dollars, at API prices. With a subscription they count against its limits instead. */
  cost = 0
  /** How many answers were known from an earlier run, and cost nothing */
  knownAnswers = 0
  #gate = createGate(RUNS_AT_ONCE)
  #asksAgain

  /** @param {boolean} [asksAgain]  whether to ask also when the answer is known from an earlier run */
  constructor(asksAgain = false) {
    this.#asksAgain = asksAgain
  }

  /**
   * Lets Claude look for affected places in the project.
   * @param {string} prompt
   * @param {Project} project
   * @param {string[]} [otherFolders]  more folders that Claude may read. They are temporary.
   * @returns {Promise<Answer>}
   */
  async findAffectedCode(prompt, project, otherFolders = []) {
    // The temporary folders have other names every time, but that does not make it another question
    const question = otherFolders.reduce((text, folder, index) => text.replaceAll(folder, `folder ${index}`), prompt)
    return this.#askOnce([question, project.state], async () => {
      const folders = otherFolders.length > 0 ? ['--add-dir', ...otherFolders] : []
      const args = [...CAN_READ, ...FINDINGS, '--system-prompt-file', project.systemPromptFile, ...folders]
      const { structured_output: answer } = await this.#run(prompt, project.folder, args)
      return checkPlaces(answer, project.folder)
    })
  }

  /**
   * Lets Claude change the files in a folder.
   * @param {string} prompt
   * @param {string} folder
   * @param {string} systemPrompt
   * @returns {Promise<ChangeAnswer>}
   */
  async changeCode(prompt, folder, systemPrompt) {
    const args = [...CAN_EDIT, ...CHANGES, '--system-prompt', systemPrompt]
    const { structured_output: answer } = await this.#run(prompt, folder, args)
    return { ...answer, ...(await checkPlaces(answer, folder)) }
  }

  /**
   * Lets a small, cheap model shorten a text.
   * @param {string} prompt
   * @returns {Promise<string>}
   */
  async shorten(prompt) {
    return this.#askOnce([prompt], async () => (await this.#run(prompt, tmpdir(), ONLY_WRITES)).result)
  }

  /**
   * Finds the answer from an earlier run, or else asks.
   * @template Answer
   * @param {string[]} question  everything that the answer depends on
   * @param {() => Promise<Answer>} ask
   * @returns {Promise<Answer>}
   */
  async #askOnce(question, ask) {
    const key = fingerprint([process.env.ANTHROPIC_MODEL ?? '', ...question])
    const known = this.#asksAgain ? null : await findAnswer(key)
    if (known !== null) {
      this.knownAnswers++
      return known
    }
    const answer = await ask()
    await keepAnswer(key, answer)
    return answer
  }

  /**
   * Runs Claude Code once, as soon as there are not too many other runs.
   * @param {string} prompt
   * @param {string} folder
   * @param {string[]} args
   * @returns {Promise<{ result: string, structured_output: any }>}
   */
  #run(prompt, folder, args) {
    return this.#gate(() => this.#start(prompt, folder, args))
  }

  /**
   * @param {string} prompt
   * @param {string} folder
   * @param {string[]} args
   */
  #start(prompt, folder, args) {
    // Without CLAUDECODE it also starts from inside a Claude Code session. It has no use for the GitHub token.
    const { CLAUDECODE, GITHUB_TOKEN, ...env } = process.env
    env.FORCE_PROMPT_CACHING_5M = '1' // A run takes minutes, so it does not need the cache that is kept for an hour
    const options = { cwd: folder, env, timeout: TIMEOUT_MINUTES * 60_000, maxBuffer: 64 * 1024 * 1024 }

    return new Promise((resolveAnswer, reject) => {
      const program = execFile('claude', [...ALWAYS, ...args], options, (error, stdout, stderr) => {
        const answer = parseJson(stdout)
        this.cost += answer?.total_cost_usd ?? 0
        const isComplete = !args.includes('--json-schema') || answer?.structured_output
        if (answer && !answer.is_error && isComplete) resolveAnswer(answer)
        else reject(new Error(explainFailure(error, answer, stderr)))
      })
      const cancelStop = onExit(() => program.kill())
      program.on('exit', cancelStop)
      program.stdin?.on('error', () => {}) // Claude Code did not start; the callback above reports it
      program.stdin?.end(prompt)
    })
  }
}

/** @param {string} text */
function parseJson(text) {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

/**
 * Says why Claude Code gave no answer.
 * @param {import('node:child_process').ExecFileException | null} error
 * @param {{ is_error: boolean, result?: string, errors?: string[] } | null} answer  what it printed, when it was JSON
 * @param {string} stderr
 */
function explainFailure(error, answer, stderr) {
  if (error?.code === 'ENOENT') return 'Claude Code not found: install it and sign in, https://code.claude.com'
  if (error?.killed) return `Claude Code did not finish in ${TIMEOUT_MINUTES} minutes`
  if (/unknown option/.test(stderr)) return 'your Claude Code is too old: run "claude update"'
  if (answer && !answer.is_error) return 'Claude did not answer in the expected format'

  const reason = answer?.result || answer?.errors?.join('; ') || stderr.trim() || 'it stopped without a message'
  return `Claude Code failed: ${reason.slice(0, 300)}`
}

/**
 * Separates the places that exist, which means a real line of a file inside the project, from the others.
 * @param {{ places: Place[], remarks: Remark[] }} answer
 * @param {string} projectDir
 * @returns {Promise<Answer>} with the places sorted by file and line
 */
async function checkPlaces({ places, remarks }, projectDir) {
  const existing = []
  const leftOut = []
  for (const place of places) {
    const file = relative(projectDir, resolve(projectDir, place.file))
    const text = await readTextInside(projectDir, file)
    const lineCount = text === null ? 0 : text.split('\n').length
    if (place.line >= 1 && place.line <= lineCount) existing.push({ ...place, file })
    else leftOut.push(place)
  }
  existing.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line)
  return { places: existing, remarks, leftOut }
}
