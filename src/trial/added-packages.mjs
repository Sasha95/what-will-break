// Claude may add packages to package.json and remove them. This checks what it did, and installs it.

import { readFile, writeFile } from 'node:fs/promises'
import { fetchLatestManifest, fetchWeeklyDownloads } from '../tools/npm.mjs'
import { isFromNpm } from '../upgrades/dependencies.mjs'
import { cutMiddle } from './commands.mjs'
import { installPackages } from './install.mjs'
import { formatLike } from './new-versions.mjs'

const MIN_WEEKLY_DOWNLOADS = 10_000
const MAX_OUTPUT_IN_NOTE = 1_000 // characters

/** @typedef {Map<string, string>} PackageFiles  the texts of package.json files by their paths */

/**
 * @param {string[]} paths
 * @returns {Promise<PackageFiles>}
 */
export async function readPackageFiles(paths) {
  return new Map(
    await Promise.all(paths.map(async path => /** @type {const} */ ([path, await readFile(path, 'utf8')]))),
  )
}

/**
 * Installs the packages that Claude has added, unless they look wrong. When that fails, package.json gets its old text
 * back, so that the project can always be installed.
 * @param {import('../project/package-manager.mjs').PackageManager & { folder: string }} manager
 * @param {PackageFiles} before  the package.json files before Claude changed them
 * @returns {Promise<string[]>} what had to be taken back, in whole sentences
 */
export async function installAddedPackages(manager, before) {
  const notes = []
  for (const [path, text] of before) {
    for (const name of await reviewPackageJson(path, text)) {
      notes.push(`${name} was not added to package.json, because hardly anybody uses a package with this name.`)
    }
  }
  const after = await readPackageFiles([...before.keys()])
  if ([...before].every(([path, text]) => after.get(path) === text)) return notes

  const { hasPassed, output } = await installPackages(manager)
  if (hasPassed) return notes
  for (const [path, text] of before) await writeFile(path, text)
  await installPackages(manager)
  const reason = cutMiddle(output, MAX_OUTPUT_IN_NOTE)
  return [...notes, `The changes in package.json were taken back, because they could not be installed: ${reason}`]
}

/**
 * Takes back what Claude may not do in a package.json: change the version of a package, or add one that hardly anybody
 * uses. A name that Claude has only made up could belong to an attacker. An added package gets the version of today
 * when Claude left it open.
 * @param {string} path
 * @param {string} before  the text before Claude changed it
 * @returns {Promise<string[]>} the names of the packages that were taken out again
 */
async function reviewPackageJson(path, before) {
  const text = await readFile(path, 'utf8')
  const packageJson = parseJson(text)
  if (text === before || !packageJson) return [] // Installing will show what is wrong with it

  const { dependencies, devDependencies, optionalDependencies } = JSON.parse(before)
  const known = { ...optionalDependencies, ...devDependencies, ...dependencies }
  const refused = []
  for (const list of [packageJson.dependencies, packageJson.devDependencies, packageJson.optionalDependencies]) {
    for (const [name, range] of Object.entries(list ?? {})) {
      if (Object.hasOwn(known, name)) {
        list[name] = known[name]
      } else if ((await fetchWeeklyDownloads(name)) < MIN_WEEKLY_DOWNLOADS) {
        delete list[name]
        refused.push(name)
      } else if (range === 'latest' || !isFromNpm(range)) {
        const { version } = await fetchLatestManifest(name)
        list[name] = `^${version}`
      }
    }
  }
  await writeFile(path, formatLike(text, packageJson))
  return refused
}

/** @param {string} text */
function parseJson(text) {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}
