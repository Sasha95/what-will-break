// Picks the scripts of the project that tell whether it works: builds, type checks, linters and tests.

import { access } from 'node:fs/promises'
import { join } from 'node:path'

/** @typedef {import('../project/package-manager.mjs').PackageManager} PackageManager */
/** @typedef {import('../project/project.mjs').ProjectPackage} ProjectPackage */

/**
 * @typedef {object} Script
 * @property {string} name  "test", or "test (packages/api)" for a package of a monorepo
 * @property {string[]} command
 * @property {string[] | null} fixer  the command that repairs what this script finds: "npm run lint:fix" for "lint"
 * @property {string} folder  relative to the project folder
 */

/** @typedef {Record<string, string>} Commands  the scripts of a package.json, by their names */

// The first word of a name says what a script is for: "test:unit", "lint", "check-types"
const BUILDS = /^(build|compile)\b/
const CHECKS = /^(build|compile|check|type-?check|types?|tsc|lint|eslint|stylelint|biome|tests?|unit)\b/
const FORMATS = /^(format|prettier)\b/
const ONLY_COMPARES = /\s(--check|-c|--list-different|-l)\b/
const HAS_FIXER = /^(lint|eslint|stylelint|biome|format|prettier)\b/
const FIXES = /\s(--fix|--write|-w)\b/

// Next to "test", a script like "test:mysql" is a part of it, or the same for another environment. The same goes for
// builds. Only a check of the types is something else.
const VARIANT = /^(test|build)[:-](?!types?\b|typings\b|typescript\b|tsd\b)/

// These scripts never end, change files, need a browser or Docker, or have another purpose
const NAMES_TO_AVOID =
  /\b(watch|dev|serve|start|fix|write|updates?|staged|cov|coverage|e2e|browsers?|ui|debug|docker|clean|reset|deploy|publish|release|analyze|bench|perf)\b/
const COMMANDS_TO_AVOID = [
  /--watch(All)?\b(?![= ]false)|\b(vitest|tsx) watch\b|\bnodemon\b/,
  /--write\b|\b(prettier|tsc)\b.* -w\b/,
  /\b(playwright|cypress|testcafe|nightwatch|wdio|web-test-runner|wtr|e2e|docker)\b/,
  /\bkarma start\b(?!.*--single-run)/,
  /\bno test specified\b/, // from "npm init"
]
const OPENS_KARMA = /\bng test\b(?!.*(--watch[= ]false|--no-watch))/ // It shows a browser, and waits for changes

// Commands that run other scripts. "bun test" is not one of them, because that is a test runner of its own.
const RUNS_ONE = /^(?:(?:npm|pnpm|yarn)(?: run)?|bun run) (.+)$/
const RUNS_SEVERAL = /^(?:npm-run-all|run-s|run-p) (.+)$/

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
  const scriptsOf = projectPackage => {
    const { folder, scripts } = projectPackage
    const wanted = Object.keys(scripts).filter(name => wantedNames.includes(name))
    const names = wantedNames.length > 0 ? wanted : findUsefulScripts(projectPackage)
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
 * The names of the scripts that tell whether a package works.
 * @param {ProjectPackage} projectPackage
 */
function findUsefulScripts({ scripts, dependencies }) {
  const useful = Object.keys(scripts).filter(name => isUseful(name, scripts, dependencies))
  const main = useful.filter(name => !useful.includes(name.match(VARIANT)?.[1]))
  return [...new Set(main.flatMap(name => splitUp(name, scripts, useful)))]
}

/**
 * @param {string} name
 * @param {Commands} scripts
 * @param {Record<string, string>} dependencies
 */
function isUseful(name, scripts, dependencies) {
  const isCheck = CHECKS.test(name) || (FORMATS.test(name) && ONLY_COMPARES.test(scripts[name]))
  if (!isCheck || NAMES_TO_AVOID.test(name)) return false

  const toAvoid = Object.hasOwn(dependencies, 'karma') ? [...COMMANDS_TO_AVOID, OPENS_KARMA] : COMMANDS_TO_AVOID
  return !commandsOf(name, scripts).some(command => toAvoid.some(pattern => pattern.test(command)))
}

/**
 * A script can do nothing but run others, like "npm run lint && npm run unit". Then these take its place, because they
 * tell better what fails, and nothing runs twice.
 * @param {string} name
 * @param {Commands} scripts
 * @param {string[]} useful  the names of all useful scripts
 * @returns {string[]}
 */
function splitUp(name, scripts, useful) {
  const steps = stepsOf(name, scripts)
  const isOther = word => word !== name && useful.includes(word)
  const onlyRunsOthers = steps.every(words => words.length > 0 && words.every(isOther))
  return onlyRunsOthers ? steps.flat().flatMap(other => splitUp(other, scripts, useful)) : [name]
}

/**
 * The command of a script, and the commands of all scripts that it runs
 * @param {string} name
 * @param {Commands} scripts
 */
function commandsOf(name, scripts) {
  const names = new Set([name])
  for (const each of names) {
    const words = stepsOf(each, scripts).flat()
    for (const word of words) if (Object.hasOwn(scripts, word)) names.add(word) // The outer loop comes to it as well
  }
  return [...names].map(each => scripts[each])
}

/**
 * What each step of a script runs, as far as that are other scripts. "npm run lint && jest && run-p types unit" becomes
 * [["lint"], [], ["types", "unit"]].
 * @param {string} name
 * @param {Commands} scripts
 */
function stepsOf(name, scripts) {
  return scripts[name].split('&&').map(step => {
    const command = step.replace(/["']|\{@\}|\s--\s*$/g, '').trim() // run-p "build {@}" --
    const [, several] = command.match(RUNS_SEVERAL) ?? []
    if (!several) return command.match(RUNS_ONE)?.[1].split(/\s+/) ?? []
    const patterns = several.split(/\s+/).filter(word => !word.startsWith('-'))
    return patterns.flatMap(pattern => findMatching(pattern, scripts))
  })
}

/**
 * "lint:*" → ["lint:js", "lint:css"]
 * @param {string} pattern
 * @param {Commands} scripts
 */
function findMatching(pattern, scripts) {
  if (!pattern.includes('*')) return [pattern]
  const [start, end] = pattern.split(/\*+/)
  return Object.keys(scripts).filter(name => name.startsWith(start) && name.endsWith(end))
}

/**
 * The script of a linter or formatter that repairs the code itself: "lint:fix" for "lint", "format" for "format:check".
 * Many a "lint" does it already, and then running it again would not help.
 * @param {string} name
 * @param {Commands} scripts
 */
function findFixer(name, scripts) {
  const [tool] = name.match(HAS_FIXER) ?? []
  if (!tool || FIXES.test(scripts[name])) return undefined
  return Object.keys(scripts).find(other => other.match(HAS_FIXER)?.[0] === tool && FIXES.test(scripts[other]))
}

/**
 * Whether the project uses TypeScript, but no script checks the types. Many projects leave that to the editor.
 * @param {ProjectPackage[]} packages
 * @param {string} projectFolder
 */
async function needsTypeCheck([main, ...others], projectFolder) {
  if (!main.dependencies.typescript) return false
  const commands = [
    ...findUsefulScripts(main).flatMap(name => commandsOf(name, main.scripts)),
    ...others.flatMap(({ scripts }) => Object.values(scripts)),
  ]
  if (commands.some(command => /\btsc\b/.test(command))) return false
  return access(join(projectFolder, 'tsconfig.json')).then(
    () => true,
    () => false,
  )
}
