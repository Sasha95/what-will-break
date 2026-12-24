// Writes the new versions into the files that name them: package.json, the catalogs of a monorepo, and npm's lock file.

import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { readTextInside } from '../tools/files.mjs'
import { isFromNpm } from '../upgrades/dependencies.mjs'
import { formatVersion } from '../upgrades/versions.mjs'

/** @typedef {import('../upgrades/dependencies.mjs').Dependency} Dependency */

/** @typedef {Map<string, string>} NewVersions  by the names of the packages */

const SETTINGS_FILES = ['pnpm-workspace.yaml', '.yarnrc.yml'] // They can hold catalogs and overrides
const NPM_LOCK_FILES = ['package-lock.json', 'npm-shrinkwrap.json']

/**
 * @param {string} projectFolder
 * @param {string[]} packageFolders  the folders with a package.json, relative to the project folder
 * @param {Dependency[]} dependencies  with their new versions
 */
export async function writeNewVersions(projectFolder, packageFolders, dependencies) {
  // A few packages have a pre-release as their latest version, like "7.6.1-5". Without the label it does not exist.
  const versions = new Map(
    dependencies.map(({ name, target, manifest }) => [name, manifest.version ?? formatVersion(target)]),
  )
  /**
   * @param {string} file
   * @param {(text: string, versions: NewVersions) => string} change
   */
  const changeFile = async (file, change) => {
    const text = await readTextInside(projectFolder, file)
    if (text === null) return
    const changed = change(text, versions)
    if (changed !== text) await writeFile(join(projectFolder, file), changed)
  }

  for (const folder of packageFolders) await changeFile(join(folder, 'package.json'), updatePackageJson)
  for (const file of SETTINGS_FILES) await changeFile(file, updateSettings)
  for (const file of NPM_LOCK_FILES) await changeFile(file, forgetVersions)
}

/**
 * @param {string} text  of a package.json
 * @param {NewVersions} versions
 */
export function updatePackageJson(text, versions) {
  const packageJson = JSON.parse(text)
  const { workspaces, pnpm } = packageJson
  const catalogs = [packageJson, workspaces].flatMap(place => [place?.catalog, ...Object.values(place?.catalogs ?? {})])
  const lists = [
    packageJson.dependencies,
    packageJson.devDependencies,
    packageJson.optionalDependencies,
    packageJson.overrides, // They force a version on all packages, so an old one would undo the upgrade
    packageJson.resolutions,
    pnpm?.overrides,
    ...catalogs,
  ]
  for (const list of lists) {
    for (const [name, range] of Object.entries(list ?? {})) {
      if (versions.has(name) && typeof range === 'string') list[name] = newRange(range, versions.get(name))
    }
  }
  return formatLike(text, packageJson)
}

/**
 * Writes JSON in the way npm does it too: with the indentation and the end of the old text.
 * @param {string} text  the old text
 * @param {object} json
 */
export function formatLike(text, json) {
  const [, indentation] = text.match(/^\{\s*?\n([ \t]+)/) ?? []
  const [end] = text.match(/\s*$/) ?? []
  const lines = JSON.stringify(json, null, indentation)
  return (text.includes('\r\n') ? lines.replaceAll('\n', '\r\n') : lines) + end
}

/**
 * Changes only the lines with these packages, so that comments and everything else stay as they are.
 * @param {string} text  of a settings file in YAML
 * @param {NewVersions} versions
 */
export function updateSettings(text, versions) {
  let section = ''
  const lines = text.split('\n').map(line => {
    section = line.match(/^([\w-]+):/)?.[1] ?? section
    if (!['catalog', 'catalogs', 'overrides'].includes(section)) return line

    const [, start, name, middle, range, end] =
      line.match(/^(\s+['"]?)([^\s'":]+)(['"]?:\s+['"]?)([^\s'"#][^'"#]*?)(['"]?\s*(?:#.*)?)$/) ?? []
    return versions.has(name) ? start + name + middle + newRange(range, versions.get(name)) + end : line
  })
  return lines.join('\n')
}

/**
 * The range for a new version, in the style of the old one: "^1.2.3" → "^2.0.0", "~1.2.3" → "~2.0.0", "1.2.3" → "2.0.0"
 * @param {string} range
 * @param {string} version
 */
function newRange(range, version) {
  const standsElsewhere = /^(catalog:|\$)/.test(range) // in a catalog, or in the list of dependencies: "$react"
  if (standsElsewhere || !isFromNpm(range)) return range
  if (/^\d+\.\d+\.\d+/.test(range)) return version
  return range.startsWith('~') ? `~${version}` : `^${version}`
}

/**
 * Removes the upgraded packages, and what is installed inside of them, from npm's lock file. npm chooses their versions
 * anew then. Otherwise it would compare the new version of one package with the old version of another one, and refuse
 * to install them (ERESOLVE). The other package managers do not have this problem.
 * @param {string} text  of the lock file
 * @param {NewVersions} versions
 */
export function forgetVersions(text, versions) {
  const lock = JSON.parse(text)
  for (const path of Object.keys(lock.packages ?? {})) {
    // "node_modules/react", "packages/web/node_modules/react", "node_modules/react/node_modules/scheduler"
    const [, name] = path.match(/node_modules\/((?:@[^/]+\/)?[^/]+)/) ?? []
    if (versions.has(name)) delete lock.packages[path]
  }
  for (const name of versions.keys()) delete lock.dependencies?.[name] // Lock files of npm 6 and older
  return formatLike(text, lock)
}
