// Step 1: which dependencies does the project have, which version does it use, and which one should it get?

import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { githubRepository } from '../tools/github.mjs'
import { fetchLatestManifest, fetchManifestFor } from '../tools/npm.mjs'
import { allows, lowestAllowedVersion } from './version-ranges.mjs'
import { compareVersions, formatVersion, isPreRelease, parseVersion } from './versions.mjs'

/** @typedef {import('../project/project.mjs').ProjectPackage} ProjectPackage */
/** @typedef {import('./versions.mjs').Version} Version */

/**
 * A dependency, before npm was asked about it.
 * @typedef {object} Candidate
 * @property {string} name
 * @property {string[]} usedIn  the folders of the packages that have it: '' is the project folder itself
 * @property {Version | null} current  the installed version, or the lowest one that package.json allows
 * @property {string | null} wanted  what to upgrade to: "latest", "18", "^18.2.0"; null when it stays as it is
 * @property {string} [skipped]  why what-will-break cannot handle it
 */

/**
 * A dependency, together with what npm says about it.
 * @typedef {object} Dependency
 * @property {string} name
 * @property {string[]} usedIn
 * @property {Version} current
 * @property {Version} target  the version to upgrade to; the same as `current` when it stays as it is
 * @property {string | null} repository  "owner/name" on GitHub, null when it is hosted elsewhere
 * @property {string} directory  the package's folder in its repository, '' for the root
 * @property {Manifest} manifest  the package.json of the target version
 */

/**
 * The parts of a published package.json that matter here.
 * @typedef {object} Manifest
 * @property {string} [version]
 * @property {{ node?: string }} [engines]
 * @property {Record<string, string>} [dependencies]
 * @property {Record<string, string>} [peerDependencies]
 * @property {Record<string, { optional?: boolean }>} [peerDependenciesMeta]
 * @property {{ tarball: string }} [dist]  where the package can be downloaded
 */

/**
 * What npm answered about a dependency. Exactly one of `found`, `skipped` and `failed` is set.
 * @typedef {object} Lookup
 * @property {string} name
 * @property {Dependency} [found]
 * @property {string} [skipped]  why what-will-break cannot handle this dependency
 * @property {string} [failed]  why there is no answer, although there should be one
 */

/**
 * All dependencies of the project. Each one appears once, even when several packages of a monorepo have it.
 * @param {ProjectPackage[]} packages
 * @param {Map<string, string>} requests  the packages that the user named, with the versions to upgrade them to. When
 *   it is empty, every dependency is upgraded to its latest version.
 * @param {string} projectDir
 * @returns {Promise<Candidate[]>}
 */
export function listDependencies(packages, requests, projectDir) {
  const uses = findUses(packages)
  const unknown = [...requests.keys()].filter(name => !uses.has(name))
  if (unknown.length > 0) throw new Error(`not in package.json: ${unknown.join(', ')}`)

  return Promise.all(
    [...uses].map(async ([name, usesOfPackage]) => {
      const wanted = requests.size === 0 ? 'latest' : (requests.get(name) ?? null)
      return { name, wanted, ...(await describeUses(name, usesOfPackage, projectDir)) }
    }),
  )
}

/**
 * All dependencies, compared with an earlier state of the project. Where package.json names another version now, the
 * upgrade goes from the version of that time to the one of today. All others stay as they are.
 * @param {ProjectPackage[]} packagesBefore
 * @param {ProjectPackage[]} packages
 * @param {string} projectDir
 * @returns {Promise<Candidate[]>}
 */
export function listChangedDependencies(packagesBefore, packages, projectDir) {
  const usesBefore = findUses(packagesBefore)
  return Promise.all(
    [...findUses(packages)].map(async ([name, uses]) => {
      const changedUses = uses.flatMap(use => {
        const rangeBefore = usesBefore.get(name)?.find(({ folder }) => folder === use.folder)?.range
        return rangeBefore && rangeBefore !== use.range ? { ...use, rangeBefore } : []
      })
      if (changedUses.length === 0) return { name, wanted: null, ...(await describeUses(name, uses, projectDir)) }

      const { usedIn, current: today, skipped } = await describeUses(name, changedUses, projectDir)
      const before = oldest(changedUses.map(({ rangeBefore }) => lowestAllowedVersion(rangeBefore)))
      const unclear = before ? undefined : `"${changedUses[0].rangeBefore}" does not say which version it was`
      return { name, wanted: today && formatVersion(today), usedIn, current: before, skipped: skipped ?? unclear }
    }),
  )
}

/** @typedef {{ folder: string, range: string }} Use  a package of the project that has a dependency */

/**
 * @param {ProjectPackage[]} packages
 * @returns {Map<string, Use[]>} by the name of the dependency
 */
function findUses(packages) {
  const ownNames = new Set(packages.map(({ name }) => name)) // The packages of a monorepo can depend on each other
  /** @type {Map<string, Use[]>} */
  const uses = new Map()
  for (const { folder, dependencies } of packages) {
    for (const [name, range] of Object.entries(dependencies)) {
      if (!ownNames.has(name)) uses.set(name, [...(uses.get(name) ?? []), { folder, range }])
    }
  }
  return uses
}

/**
 * Finds out which version the project uses. When its packages have different ones, the oldest counts, because that is
 * where the longest upgrade begins.
 * @param {string} name
 * @param {Use[]} uses
 * @param {string} projectDir
 * @returns {Promise<Pick<Candidate, 'usedIn' | 'current' | 'skipped'>>}
 */
async function describeUses(name, uses, projectDir) {
  const usesFromNpm = uses.filter(({ range }) => isFromNpm(range))
  const versions = await Promise.all(
    usesFromNpm.map(async ({ folder, range }) => {
      const installed = await installedVersion(name, join(projectDir, folder))
      return installed && allows(range, installed) ? installed : lowestAllowedVersion(range)
    }),
  )
  const usedIn = usesFromNpm.map(({ folder }) => folder)
  const current = oldest(versions)
  if (current) return { usedIn, current }

  const [{ range }] = usesFromNpm.length > 0 ? usesFromNpm : uses
  const skipped = isFromNpm(range)
    ? `not installed, and "${range}" does not say which version you use`
    : `"${range}" does not come from the npm registry`
  return { usedIn, current, skipped }
}

/** @param {(Version | null)[]} versions */
function oldest(versions) {
  return versions.filter(version => version !== null).sort(compareVersions)[0] ?? null
}

/**
 * Whether a version in package.json stands for the npm package with that name. "file:../lib", "workspace:*",
 * "user/repo" or "npm:other-package@1.0.0" do not. npm may well have a package with the same name, but it is not the
 * one that the project uses.
 * @param {string} range
 */
export function isFromNpm(range) {
  const isStillThatPackage = /^(catalog|patch):/.test(range) // its version is in a shared list, or it has local changes
  const hasProtocolOrPath = /[:/]/.test(range)
  return isStillThatPackage || !hasProtocolOrPath
}

/**
 * The version in node_modules, or null when the package is not installed. Looks in a folder and then in every folder
 * above it, like Node does, because monorepos keep shared packages in their root folder.
 * @param {string} name
 * @param {string} startFolder
 * @returns {Promise<Version | null>}
 */
export async function installedVersion(name, startFolder) {
  let folder = startFolder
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
 * Asks npm about a dependency. Never throws, so one package cannot stop the whole run.
 * @param {Candidate} candidate
 * @returns {Promise<Lookup>}
 */
export async function lookUp({ name, usedIn, current, wanted, skipped }) {
  if (skipped || !current) return { name, skipped }

  let manifest
  try {
    manifest = await fetchNewManifest(name, wanted ?? formatVersion(current))
  } catch (error) {
    return { name, failed: error.message }
  }
  const target = parseVersion(manifest?.version)
  if (!target) return { name, skipped: 'not on npm' }

  const repository = githubRepository(manifest.repository)
  const directory = manifest.repository?.directory ?? ''
  return { name, found: { name, usedIn, current, target, repository, directory, manifest } }
}

/**
 * The package.json of the version that a dependency gets. Null when npm does not know the package at all: then it
 * comes from a private registry.
 * @param {string} name
 * @param {string} wanted
 * @returns {Promise<any>}
 */
async function fetchNewManifest(name, wanted) {
  if (wanted === 'latest') return fetchLatestManifest(name)

  const manifest = await fetchManifestFor(name, wanted)
  if (!manifest) {
    const isOnNpm = (await fetchManifestFor(name, 'latest')) !== null
    if (isOnNpm) throw new Error(`npm does not have ${name}@${wanted}`)
    return null
  }
  if (isPreRelease(manifest.version)) {
    throw new Error(`${manifest.version} is a pre-release, and there are no complete release notes for those`)
  }
  return manifest
}
