// What do the new versions need of Node, and of each other? npm knows it: every package names the versions that it
// works with (its engines and its peer dependencies). So this needs neither release notes nor Claude.

import { fetchManifest, fetchPublishedVersions } from '../tools/npm.mjs'
import { typedPackageOf } from './upgrades.mjs'
import { allows, lowerLimits, lowestVersionForAll } from './version-ranges.mjs'
import { compareVersions } from './versions.mjs'

/** @typedef {import('../project/package-manager.mjs').PackageManager} PackageManager */
/** @typedef {import('../project/project.mjs').ProjectPackage} ProjectPackage */
/** @typedef {import('./dependencies.mjs').Dependency} Dependency */
/** @typedef {import('./dependencies.mjs').Manifest} Manifest */
/** @typedef {import('./versions.mjs').Version} Version */

/**
 * What one package needs of another one.
 * @typedef {object} Need
 * @property {Dependency} by  the package that names the range
 * @property {Dependency} dependency  the package that the range is about
 * @property {string} range
 */

/**
 * A package whose new version does not fit the others, usually because they do not support it yet.
 * @typedef {object} Conflict
 * @property {Dependency} dependency
 * @property {Need[]} needs  which versions the others need
 * @property {Version | null} newestFitting  the newest version that all of them accept
 */

/**
 * A package that a new version needs, but that the project does not have.
 * @typedef {object} MissingPeer
 * @property {Dependency} by  the package that needs it
 * @property {string} name
 * @property {string} range
 */

/**
 * The lowest Node version that all packages accept, and the ones that do not accept a lower one.
 * @typedef {object} NodeRequirement
 * @property {Version} version
 * @property {Dependency[]} neededBy
 */

/**
 * What all new versions together need.
 * @typedef {object} Requirements
 * @property {NodeRequirement | null} node  null when the packages do not say, or contradict each other
 * @property {MissingPeer[]} missingPeers
 * @property {Conflict[]} conflicts
 */

/**
 * @param {Dependency[]} dependencies
 * @param {ProjectPackage[]} packages
 * @param {PackageManager} manager
 * @returns {Promise<Requirements>}
 */
export async function findRequirements(dependencies, packages, manager) {
  const ownNames = new Set(packages.flatMap(projectPackage => Object.keys(projectPackage.dependencies)))
  return {
    node: neededNodeVersion(dependencies),
    missingPeers: manager.addsPeers ? [] : await findMissingPeers(dependencies, ownNames),
    conflicts: await findConflicts(dependencies),
  }
}

/**
 * Finds new versions that do not fit together.
 * @param {Dependency[]} dependencies
 * @returns {Promise<Conflict[]>}
 */
export async function findConflicts(dependencies) {
  const unmet = findUnmetNeeds(dependencies).filter(({ by, dependency }) => isNew(by) || isNew(dependency))
  const conflicting = dependencies.filter(dependency => unmet.some(need => need.dependency === dependency))
  return Promise.all(
    conflicting.map(async dependency => {
      const needs = unmet.filter(need => need.dependency === dependency)
      const published = await fetchPublishedVersions(dependency.name).catch(() => []) // The conflict is worth more
      const fitting = published.filter(version => needs.every(({ range }) => allows(range, version)))
      return { dependency, needs, newestFitting: fitting.sort(compareVersions).at(-1) ?? null }
    }),
  )
}

/**
 * Finds the packages that new versions need, but that the project does not have.
 * @param {Dependency[]} dependencies
 * @param {Set<string>} ownNames  the names of all dependencies of the project, also of those that are not from npm
 * @returns {Promise<MissingPeer[]>}
 */
export async function findMissingPeers(dependencies, ownNames) {
  const missing = dependencies.filter(isNew).flatMap(by =>
    Object.entries(by.manifest.peerDependencies ?? {})
      .filter(([name]) => !ownNames.has(name) && !by.manifest.peerDependenciesMeta?.[name]?.optional)
      .map(([name, range]) => ({ by, name, range })),
  )
  // What the old version needed too is not a matter of the upgrade
  const areNew = await Promise.all(
    missing.map(async ({ by, name }) => {
      const before = await fetchManifest(by.name, by.current).catch(() => null)
      return before !== null && !before.peerDependencies?.[name]
    }),
  )
  return missing.filter((_, index) => areNew[index])
}

/** Without a new version on one of the two sides the conflict is there already, and the upgrade changes nothing */
function isNew({ current, target }) {
  return compareVersions(current, target) !== 0
}

/**
 * What the packages need of each other, but do not get.
 * @param {Dependency[]} dependencies
 * @returns {Need[]}
 */
export function findUnmetNeeds(dependencies) {
  const byName = new Map(dependencies.map(dependency => [dependency.name, dependency]))
  return dependencies.flatMap(by =>
    Object.entries(neededRanges(by.name, by.manifest)).flatMap(([name, range]) => {
      const dependency = byName.get(name)
      return dependency && !allows(range, dependency.target) ? { by, dependency, range } : []
    }),
  )
}

/**
 * The versions of other packages that a package accepts. The types of a package do not name them, but they are of no
 * use for an older version: @types/react 19 needs react 19.
 * @param {string} name
 * @param {Manifest} manifest
 * @returns {Record<string, string>}
 */
export function neededRanges(name, manifest) {
  const typedPackage = typedPackageOf(name)
  const major = manifest.version?.split('.')[0]
  return typedPackage ? { [typedPackage]: `>=${major ?? 0}` } : (manifest.peerDependencies ?? {})
}

/**
 * @param {Dependency[]} dependencies
 * @returns {NodeRequirement | null}
 */
export function neededNodeVersion(dependencies) {
  const needs = dependencies.map(by => ({ by, range: by.manifest.engines?.node })).filter(({ range }) => range)
  const version = lowestVersionForAll(needs.map(({ range }) => range))
  if (!version) return null

  const startsThere = range => lowerLimits(range).some(limit => compareVersions(limit, version) === 0)
  return { version, neededBy: needs.filter(({ range }) => startsThere(range)).map(({ by }) => by) }
}
