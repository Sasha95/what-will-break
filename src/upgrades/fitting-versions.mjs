// Finds the newest versions that fit together. The latest versions often do not: a plugin may not support the newest
// version of its tool yet.

import { fetchManifest, fetchPublishedManifests, findNewest } from '../tools/npm.mjs'
import { findUnmetNeeds, neededRanges } from './requirements.mjs'
import { allows } from './version-ranges.mjs'
import { compareVersions } from './versions.mjs'

/** @typedef {import('./dependencies.mjs').Dependency} Dependency */
/** @typedef {import('./dependencies.mjs').Manifest} Manifest */
/** @typedef {import('./requirements.mjs').Need} Need */
/** @typedef {import('./versions.mjs').Version} Version */

/**
 * A package that gets an older version than the latest one, so that everything fits together.
 * @typedef {object} HeldBack
 * @property {Dependency} dependency  with the version that fits
 * @property {Version} latest
 * @property {Need[]} reasons  what does not fit when it gets the latest version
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
