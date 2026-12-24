// The scripts of the project that tell whether it works: builds, type checks, linters and tests.

import { access } from 'node:fs/promises'
import { join } from 'node:path'
import { runCommand } from './commands.mjs'

/** @typedef {import('../project/package-manager.mjs').PackageManager} PackageManager */
/** @typedef {import('../project/project.mjs').ProjectPackage} ProjectPackage */

/**
 * @typedef {object} Script
 * @property {string} name  "test", or "test (packages/api)" for a package of a monorepo
 * @property {string[]} command
 * @property {string[] | null} fixer  the command that repairs what this script finds: "npm run lint:fix" for "lint"
 * @property {string} folder  relative to the project folder
 */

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

// The first word of a name says what a script is for: "test:unit", "lint", "check-types"
const BUILDS = /^(build|compile)\b/
const CHECKS = /^(build|compile|check|type-?check|types?|tsc|lint|eslint|stylelint|biome|tests?|unit)\b/
const FORMATS = /^(format|prettier)\b/
const ONLY_COMPARES = /\s(--check|-c|--list-different|-l)\b/
const HAS_FIXER = /^(lint|eslint|stylelint|biome|format|prettier)\b/
const FIXES = /\s(--fix|--write|-w)\b/

// These scripts wait for something, change files, need a browser or Docker, or do the same as others with more effort
const NAMES_TO_AVOID = /\b(watch|dev|serve|start|fix|write|update|staged|cov|coverage|e2e|ui|debug|docker)\b/
const COMMANDS_TO_AVOID =
  /--watch|--write|\b(prettier|tsc)\b.* -w\b|\b(nodemon|playwright|cypress|e2e|docker|no test specified)\b/

// The words around the names in a command that only runs other scripts: "npm run lint && npm run unit"
const RUNS_SCRIPTS = /^(npm|pnpm|yarn|bun|run|npm-run-all|run-s|run-p|&&|--|--parallel|\{@\})$/

const MAX_SECONDS = 10 * 60

/**
 * Picks the scripts to run. The ones that build come first, because others can need their result.
 * @param {ProjectPackage[]} packages  the one in the project folder comes first
 * @param {string[]} wantedNames  the scripts that the user has named; empty when what-will-break has to choose
 * @param {PackageManager} manager
 * @param {string} projectFolder
 * @returns {Promise<Script[]>}
 */
export async function chooseScripts(packages, wantedNames, manager, projectFolder) {
  const unknown = wantedNames.filter(name => !packages.some(({ scripts }) => Object.hasOwn(scripts, name)))
  if (unknown.length > 0) throw new Error(`no such script in package.json: ${unknown.join(', ')}`)

  /** @param {ProjectPackage} projectPackage */
  const scriptsOf = ({ folder, scripts }) => {
    const wanted = Object.keys(scripts).filter(name => wantedNames.includes(name))
    const names = wantedNames.length > 0 ? wanted : findUsefulScripts(scripts)
    return names.map(name => {
      const fixer = findFixer(name, scripts)
      return {
        name: folder === '' ? name : `${name} (${folder})`,
        command: [...manager.runScript, name],
        fixer: fixer ? [...manager.runScript, fixer] : null,
        folder,
      }
    })
  }

  const [main, ...others] = packages
  const mainScripts = scriptsOf(main) // In a monorepo, these usually run the scripts of the other packages
  const scripts = mainScripts.length > 0 ? mainScripts : others.flatMap(scriptsOf)
  if (wantedNames.length === 0 && (await needsTypeCheck(packages, projectFolder))) {
    scripts.push({ name: 'tsc --noEmit', command: [...manager.runProgram, 'tsc', '--noEmit'], fixer: null, folder: '' })
  }
  return [...scripts.filter(({ name }) => BUILDS.test(name)), ...scripts.filter(({ name }) => !BUILDS.test(name))]
}

/**
 * The names of the scripts that tell whether the project works.
 * @param {Record<string, string>} scripts
 */
function findUsefulScripts(scripts) {
  const useful = Object.keys(scripts).filter(name => isUseful(name, scripts[name]))
  return useful.filter(name => {
    const others = useful.filter(other => other !== name)
    return !onlyRunsOthers(scripts[name], others)
  })
}

/**
 * Whether a command does nothing but run other useful scripts. Then these are enough, and they tell better what fails.
 * @param {string} command
 * @param {string[]} others  the names of the other scripts
 */
function onlyRunsOthers(command, others) {
  const words = command.replace(/["']/g, '').split(/\s+/)
  const names = words.filter(word => !RUNS_SCRIPTS.test(word))
  return names.length > 0 && names.length < words.length && names.every(name => others.includes(name))
}

/**
 * @param {string} name
 * @param {string} command
 */
function isUseful(name, command) {
  if (NAMES_TO_AVOID.test(name) || COMMANDS_TO_AVOID.test(command)) return false
  return CHECKS.test(name) || (FORMATS.test(name) && ONLY_COMPARES.test(command))
}

/**
 * The script of a linter or formatter that repairs the code itself: "lint:fix" for "lint", "format" for "format:check".
 * @param {string} name
 * @param {Record<string, string>} scripts
 */
function findFixer(name, scripts) {
  const [tool] = name.match(HAS_FIXER) ?? []
  return Object.keys(scripts).find(other => other.match(HAS_FIXER)?.[0] === tool && tool && FIXES.test(scripts[other]))
}

/**
 * Whether the project uses TypeScript, but has no script that checks the types. Many projects leave that to the editor.
 * @param {ProjectPackage[]} packages
 * @param {string} projectFolder
 */
async function needsTypeCheck(packages, projectFolder) {
  const [{ dependencies }] = packages
  const hasTypeCheck = packages.some(({ scripts }) => Object.values(scripts).some(text => /\btsc\b/.test(text)))
  if (hasTypeCheck || !dependencies.typescript) return false
  return access(join(projectFolder, 'tsconfig.json')).then(
    () => true,
    () => false,
  )
}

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
    const ended = await runCommand(script.command, join(projectFolder, script.folder), MAX_SECONDS)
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
    const run = command => runCommand(command, join(projectFolder, script.folder), maxSeconds)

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
