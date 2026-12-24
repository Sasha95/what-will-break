// Do the new versions fit together? npm knows it: every package names the versions of Node and of other packages (its
// peer dependencies) that it works with. So this needs neither release notes nor Claude.

import { fetchManifest, fetchPublishedManifests, fetchPublishedVersions, findNewest } from '../tools/npm.mjs'
import { typedPackageOf } from './upgrades.mjs'
import { allows, lowerLimits, lowestVersionForAll } from './version-ranges.mjs'
import { compareVersions } from './versions.mjs'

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
 * A package that gets an older version than the latest one, so that everything fits together.
 * @typedef {object} HeldBack
 * @property {Dependency} dependency  with the version that fits
 * @property {Version} latest
 * @property {Need[]} reasons  what does not fit when it gets the latest version
 */

/**
 * A package whose new version does not fit the others, usually because they do not support it yet.
 * @typedef {object} Conflict
 * @property {Dependency} dependency
 * @property {Need[]} needs  which versions the others need
 * @property {Version | null} newestFitting  the newest version that all of them accept
 */

/**
 * The lowest Node version that all packages accept, and the ones that do not accept a lower one.
 * @typedef {object} NodeRequirement
 * @property {Version} version
 * @property {Dependency[]} neededBy
 */

/**
 * Finds the newest versions that fit together. Starts with the latest version of everything. Where a package does not
 * accept the version of another one, one of the two gets an older version: the one that is too new, or else the one
 * that is too demanding. No package gets older than it is now.
 * @param {Dependency[]} dependencies  with the latest version of each
 * @returns {Promise<{ fitting: Dependency[], heldBack: HeldBack[] }>}
 */
export async function findFittingVersions(dependencies) {
  let fitting = dependencies
  const unsolvable = new Set() // The project has these problems already, or no version is without them
  while (true) {
    const need = findUnmetNeeds(fitting).find(({ by, dependency }) => !unsolvable.has(`${by.name} ${dependency.name}`))
    if (!need) break

    const { by, dependency, range } = need
    const accepted = ({ version }) => allows(range, version)
    const accepting = ({ version, manifest }) => {
      const neededThen = neededRanges(by.name, manifest)[dependency.name]
      // Some authors name what they need only after others had problems with it. That was not different before.
      return neededThen ? allows(neededThen, dependency.target) : version[0] !== by.target[0]
    }
    const older = (await withOlderVersion(dependency, accepted)) ?? (await withOlderVersion(by, accepting))
    if (older) fitting = fitting.map(other => (other.name === older.name ? older : other))
    else unsolvable.add(`${by.name} ${dependency.name}`)
  }
  return { fitting, heldBack: listHeldBack(dependencies, fitting) }
}

/**
 * The same dependency with an older version: the newest one that is suitable. Null when there is none.
 * @param {Dependency} dependency
 * @param {(candidate: { version: Version, manifest: Manifest }) => boolean} isSuitable
 * @returns {Promise<Dependency | null>}
 */
async function withOlderVersion(dependency, isSuitable) {
  const { name, current, target } = dependency
  const published = await fetchPublishedManifests(name).catch(() => []) // Then the conflict stays, and is reported
  const older = published.filter(
    ({ version }) => compareVersions(version, current) >= 0 && compareVersions(version, target) < 0,
  )
  const newest = await findNewest(older.filter(isSuitable))
  if (!newest) return null

  const manifest = (await fetchManifest(name, newest.version).catch(() => null)) ?? newest.manifest
  return { ...dependency, target: newest.version, manifest }
}

/**
 * Tells why some packages do not get their latest version.
 * @param {Dependency[]} latest
 * @param {Dependency[]} fitting  the same packages in the same order
 * @returns {HeldBack[]}
 */
function listHeldBack(latest, fitting) {
  const isHeldBack = dependency => !latest.includes(dependency)
  return latest.flatMap((dependency, index) => {
    const chosen = fitting[index]
    if (chosen === dependency) return []
    const reasons = findUnmetNeeds(fitting.with(index, dependency)).filter(need => {
      if (need.by === dependency) return true
      // When react-dom stays old because react does, then react-dom is not the reason for react. And a package that
      // does not accept the older version either is no reason for it.
      return need.dependency === dependency && !isHeldBack(need.by) && allows(need.range, chosen.target)
    })
    return { dependency: chosen, latest: dependency.target, reasons }
  })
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

/** Without a new version on one of the two sides the conflict is there already, and the upgrade changes nothing */
function isNew({ current, target }) {
  return compareVersions(current, target) !== 0
}

/**
 * What the packages need of each other, but do not get.
 * @param {Dependency[]} dependencies
 * @returns {Need[]}
 */
function findUnmetNeeds(dependencies) {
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
function neededRanges(name, manifest) {
  const typedPackage = typedPackageOf(name)
  const major = manifest.version?.split('.')[0]
  return typedPackage ? { [typedPackage]: `>=${major ?? 0}` } : (manifest.peerDependencies ?? {})
}

/**
 * @param {Dependency[]} dependencies
 * @returns {NodeRequirement | null} null when the packages do not say, or contradict each other
 */
export function neededNodeVersion(dependencies) {
  const needs = dependencies.map(by => ({ by, range: by.manifest.engines?.node })).filter(({ range }) => range)
  const version = lowestVersionForAll(needs.map(({ range }) => range))
  if (!version) return null

  const startsThere = range => lowerLimits(range).some(limit => compareVersions(limit, version) === 0)
  return { version, neededBy: needs.filter(({ range }) => startsThere(range)).map(({ by }) => by) }
}
