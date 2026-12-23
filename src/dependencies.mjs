// Step 1: which dependencies of the project have a breaking upgrade?

import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { githubRepository } from './github-releases.mjs'
import { fetchJson } from './http.mjs'
import { compareVersions, isBreakingUpgrade, lowestAllowedVersion, parseVersion } from './versions.mjs'

/** @typedef {import('./versions.mjs').Version} Version */

/**
 * A dependency from package.json, together with what npm says about it.
 * @typedef {object} Dependency
 * @property {string} name
 * @property {Version} current  the installed version, or the lowest one that package.json allows
 * @property {Version} latest  what `npm install <name>@latest` would install
 * @property {string | null} repository  "owner/name" on GitHub, null when it is hosted elsewhere
 * @property {string} directory  the package's folder in its repository, '' for the root
 */

/**
 * What npm answered about a dependency. Exactly one of `found`, `skipped` and `failed` is set.
 * @typedef {object} Lookup
 * @property {string} name
 * @property {Dependency} [found]
 * @property {string} [skipped]  why whatbreaks cannot handle this dependency
 * @property {string} [failed]  why npm did not answer; trying again may help
 */

/**
 * A breaking upgrade to check. Packages that are released together, like react and react-dom, form one upgrade.
 * @typedef {object} Upgrade
 * @property {Dependency[]} packages
 * @property {Version} from  the oldest current version of the packages
 * @property {Version} to  the latest version, the same for all of them
 * @property {string | null} repository
 */

/**
 * The dependencies listed in the project's package.json.
 * @param {string} projectDir
 * @param {string[]} onlyNames  return just these; an empty list means all of them
 * @returns {Promise<{ name: string, range: string }[]>}
 */
export async function readDependencies(projectDir, onlyNames) {
  const packageJson = await readPackageJson(projectDir)
  const ranges = { ...packageJson.optionalDependencies, ...packageJson.devDependencies, ...packageJson.dependencies }

  const unknown = onlyNames.filter(name => !Object.hasOwn(ranges, name))
  if (unknown.length > 0) throw new Error(`not in package.json: ${unknown.join(', ')}`)

  const names = onlyNames.length > 0 ? onlyNames : Object.keys(ranges)
  return names.map(name => ({ name, range: ranges[name] }))
}

async function readPackageJson(projectDir) {
  let text
  try {
    text = await readFile(join(projectDir, 'package.json'), 'utf8')
  } catch {
    throw new Error('no package.json here: run whatbreaks in your project folder')
  }
  try {
    return JSON.parse(text)
  } catch (error) {
    throw new Error(`package.json is not valid JSON: ${error.message}`)
  }
}

/**
 * Finds the current and the latest version of a dependency. Never throws, so one package cannot stop the whole run.
 * @param {{ name: string, range: string }} dependency
 * @param {string} projectDir
 * @returns {Promise<Lookup>}
 */
export async function lookUp({ name, range }, projectDir) {
  if (!isFromNpm(range)) return { name, skipped: `"${range}" does not come from the npm registry` }

  const current = (await installedVersion(name, projectDir)) ?? lowestAllowedVersion(range)
  if (!current) return { name, skipped: `not installed, and "${range}" does not say which version you use` }

  let manifest
  try {
    manifest = await fetchJson(`https://registry.npmjs.org/${name.replace('/', '%2F')}/latest`)
  } catch (error) {
    return { name, failed: error.message }
  }
  const latest = parseVersion(manifest?.version)
  if (!latest) return { name, skipped: 'not on npm' }

  const repository = githubRepository(manifest.repository)
  const directory = manifest.repository?.directory ?? ''
  return { name, found: { name, current, latest, repository, directory } }
}

/**
 * Whether a version in package.json stands for the npm package with that name. "file:../lib", "workspace:*",
 * "user/repo" or "npm:other-package@1.0.0" do not. npm may well have a package with the same name, but it is not the
 * one that the project uses.
 */
function isFromNpm(range) {
  const isStillThatPackage = /^(catalog|patch):/.test(range) // its version is in a shared list, or it has local changes
  const hasProtocolOrPath = /[:/]/.test(range)
  return isStillThatPackage || !hasProtocolOrPath
}

/**
 * The version in node_modules, or null when the package is not installed. Looks in the project folder and then in
 * every folder above it, like Node does, because workspaces keep shared packages in their root folder.
 */
async function installedVersion(name, projectDir) {
  let folder = projectDir
  while (true) {
    try {
      const manifest = await readFile(join(folder, 'node_modules', name, 'package.json'), 'utf8')
      return parseVersion(JSON.parse(manifest).version)
    } catch {
      // Not in this folder, so try the one above
    }
    const parent = dirname(folder)
    if (parent === folder) return null
    folder = parent
  }
}

/**
 * Picks the dependencies whose latest version is a breaking upgrade. The ones released together (from one repository,
 * with the same latest version) become one upgrade, so they share the release notes and one run of Claude.
 * @param {Dependency[]} dependencies
 * @returns {Upgrade[]}
 */
export function findBreakingUpgrades(dependencies) {
  /** @type {Upgrade[]} */
  const upgrades = []
  for (const dependency of dependencies) {
    const { current, latest, repository } = dependency
    if (!isBreakingUpgrade(current, latest)) continue

    const releasedTogether = upgrades.find(
      upgrade => repository !== null && upgrade.repository === repository && compareVersions(upgrade.to, latest) === 0,
    )
    if (releasedTogether) {
      releasedTogether.packages.push(dependency)
      if (compareVersions(current, releasedTogether.from) < 0) releasedTogether.from = current
    } else {
      upgrades.push({ packages: [dependency], from: current, to: latest, repository })
    }
  }
  return upgrades
}
