// Version numbers: reading, comparing, and deciding which upgrades can break code.
//
// A version is an array [major, minor, patch]. Pre-release labels are ignored: "19.0.0-rc.1" counts as 19.0.0.

/** @typedef {number[]} Version  [major, minor, patch] */

/**
 * The first x.y.z version in a text: "v18.2.0 (June 14, 2022)" → [18, 2, 0]. Null when there is none.
 * @param {string | undefined} text
 * @returns {Version | null}
 */
export function parseVersion(text) {
  const match = text?.match(/(\d+)\.(\d+)\.(\d+)/)
  return match ? match.slice(1).map(Number) : null
}

/** @param {Version} version */
export function formatVersion(version) {
  return version.join('.')
}

/**
 * Whether a version has a label, like "19.0.0-rc.1".
 * @param {string} text
 */
export function isPreRelease(text) {
  return text.includes('-')
}

/**
 * Negative when `a` is older than `b`, zero when they are the same, positive when `a` is newer.
 * @param {Version} a
 * @param {Version} b
 */
export function compareVersions(a, b) {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2]
}

/**
 * Whether a version is part of an upgrade: newer than `from`, but not newer than `to`.
 * @param {Version} version
 * @param {Version} from
 * @param {Version} to
 */
export function isBetween(version, from, to) {
  return compareVersions(version, from) > 0 && compareVersions(version, to) <= 0
}

/**
 * Whether two versions differ only in the patch. A project can describe 5.0.0, and then publish it as 5.0.1.
 * @param {Version} a
 * @param {Version} b
 */
export function isSameMinor(a, b) {
  return a[0] === b[0] && a[1] === b[1]
}

/**
 * Whether going from one version to another may break code. These upgrades do, by the rules of semantic versioning:
 *   - a new major version:            18.3.1 → 19.0.0
 *   - before 1.0, a new minor:         0.3.1 → 0.4.0
 *   - before 0.1, any new version:     0.0.3 → 0.0.4
 * @param {Version} from
 * @param {Version} to
 */
export function isBreakingUpgrade(from, to) {
  if (compareVersions(to, from) <= 0) return false

  const [major, minor] = from
  if (major > 0) return to[0] > major
  if (minor > 0) return to[0] > 0 || to[1] > minor
  return true
}

/**
 * The releases of an upgrade that may break code: the first one of every new major version, or of every new minor
 * version before 1.0. From 17.0.2 to 19.1.0 these are 18.0.0 and 19.0.0.
 *
 * It takes the published versions, because the numbers alone can mislead: the first stable TypeScript 5 was 5.0.2, and
 * Material UI went from 7 straight to 9.
 * @param {Version[]} published
 * @param {Version} from
 * @param {Version} to
 * @returns {Version[]} oldest first
 */
export function breakingReleases(published, from, to) {
  const releases = published.filter(version => isBetween(version, from, to)).sort(compareVersions)
  return releases.filter((version, index) => isBreakingUpgrade(releases[index - 1] ?? from, version))
}
