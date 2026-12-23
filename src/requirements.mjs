// Do the new versions fit together? npm knows it: every package names the versions of Node and of other packages (its
// peer dependencies) that it works with. So this needs neither release notes nor Claude.

import { fetchPublishedVersions } from './npm.mjs'
import { allows, lowerLimits, lowestVersionForAll } from './version-ranges.mjs'
import { compareVersions } from './versions.mjs'

/** @typedef {import('./versions.mjs').Version} Version */
/** @typedef {import('./dependencies.mjs').Dependency} Dependency */

/**
 * A package whose latest version does not fit the others, usually because they do not support it yet.
 * @typedef {object} Conflict
 * @property {Dependency} dependency
 * @property {{ by: Dependency, range: string }[]} needs  which versions the others need
 * @property {Version | null} newestFitting  the newest version that all of them accept
 */

/**
 * The lowest Node version that all packages accept, and the ones that do not accept a lower one.
 * @typedef {object} NodeRequirement
 * @property {Version} version
 * @property {Dependency[]} neededBy
 */

/**
 * Finds the packages that cannot all be upgraded to their latest version.
 * @param {Dependency[]} dependencies
 * @returns {Promise<Conflict[]>}
 */
export async function findConflicts(dependencies) {
  /** @type {Conflict[]} */
  const conflicts = []
  for (const dependency of dependencies) {
    const needs = dependencies
      .map(by => ({ by, range: by.manifest.peerDependencies?.[dependency.name] }))
      .filter(({ by, range }) => range && !allows(range, dependency.latest) && (isNew(by) || isNew(dependency)))
    if (needs.length === 0) continue

    const ranges = needs.map(({ range }) => range)
    conflicts.push({ dependency, needs, newestFitting: await newestVersionFor(dependency.name, ranges) })
  }
  return conflicts
}

/** Without a new version on one of the two sides the conflict is there already, and the upgrade changes nothing */
function isNew({ current, latest }) {
  return compareVersions(current, latest) !== 0
}

async function newestVersionFor(packageName, ranges) {
  const published = await fetchPublishedVersions(packageName).catch(() => []) // The conflict is worth more than this
  const fitting = published.filter(version => ranges.every(range => allows(range, version)))
  return fitting.sort(compareVersions).at(-1) ?? null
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
