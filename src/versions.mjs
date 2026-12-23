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
 * Whether going from `current` to `latest` may break code. These upgrades do, by the rules of semantic versioning:
 *   - a new major version:            18.3.1 → 19.0.0
 *   - before 1.0, a new minor:         0.3.1 → 0.4.0
 *   - before 0.1, any new version:     0.0.3 → 0.0.4
 * @param {Version} current
 * @param {Version} latest
 */
export function isBreakingUpgrade(current, latest) {
  if (compareVersions(latest, current) <= 0) return false

  const [major, minor] = current
  if (major > 0) return latest[0] > major
  if (minor > 0) return latest[0] > 0 || latest[1] > minor
  return true
}

/**
 * The major releases between two versions, or the minor ones before 1.0: 17.0.2 → 19.1.0 gives 18.0.0 and 19.0.0.
 * Works with the numbers only, so some of the releases may not exist.
 * @param {Version} from
 * @param {Version} to
 * @returns {Version[]}
 */
export function majorReleasesBetween(from, to) {
  const releases = []
  if (to[0] > 0) {
    for (let major = from[0] + 1; major <= to[0]; major++) releases.push([major, 0, 0])
  } else {
    for (let minor = from[1] + 1; minor <= to[1]; minor++) releases.push([0, minor, 0])
  }
  return releases
}

/**
 * What a release is by its number: x.0.0 is a 'major' one, x.y.0 a 'minor' one, x.y.z a 'patch'.
 * Before 1.0 a new minor version may break code, so 0.x.0 counts as 'major'.
 * @param {Version} version
 * @returns {'major' | 'minor' | 'patch'}
 */
export function releaseType([major, minor, patch]) {
  if (patch > 0) return 'patch'
  if (major > 0 && minor > 0) return 'minor'
  return 'major'
}

// One version inside a range, with the operator in front of it: "^18.2.0", ">= 16", "<19", "1.x".
const VERSION_IN_RANGE = /(<=?|>=?|[\^~=])?\s*v?(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-[\w.-]+)?/g

/**
 * The lowest version that a range from package.json allows:
 * "^18.2.0" → 18.2.0, "18.x" → 18.0.0, "^19.0.0 || ^18.1.0" → 18.1.0.
 * Null when the range does not say: "latest", "*", "<19".
 * @param {string} range
 * @returns {Version | null}
 */
export function lowestAllowedVersion(range) {
  const isTag = /^(?!v\d)[a-z]/i.test(range.trim()) // "latest", "next-14"
  if (isTag) return null

  const alternatives = range.split('||').map(lowerBound)
  const known = alternatives.filter(version => version !== null)
  return known.sort(compareVersions)[0] ?? null
}

/** The lower bound of a range without "||": ">=16 <19" → 16.0.0 */
function lowerBound(range) {
  for (const [, operator = '', major, minor = '0', patch = '0'] of range.matchAll(VERSION_IN_RANGE)) {
    const isUpperBound = operator.startsWith('<')
    if (!isUpperBound) return [major, minor, patch].map(Number)
  }
  return null
}
