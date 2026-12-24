// What the npm registry knows about a package.

import { allows, isRange } from '../upgrades/version-ranges.mjs'
import { compareVersions, formatVersion, isPreRelease, parseVersion } from '../upgrades/versions.mjs'
import { fetchDate, fetchJson } from './http.mjs'

/** @typedef {import('../upgrades/dependencies.mjs').Manifest} Manifest */
/** @typedef {import('../upgrades/versions.mjs').Version} Version */

const ONE_DAY = 24 * 60 * 60 * 1000 // milliseconds

// npm's short answer: it lists the versions without their READMEs and authors, and is several times smaller
const SHORT_ANSWER = { Accept: 'application/vnd.npm.install-v1+json' }

/**
 * The package.json of a published version, or null when there is no such version.
 * @param {string} packageName
 * @param {Version} version
 */
export function fetchManifest(packageName, version) {
  return fetchJson(`${addressOf(packageName)}/${formatVersion(version)}`)
}

/**
 * The package.json of the version that `npm install <name>@<wanted>` would install, or null when there is none.
 * @param {string} packageName
 * @param {string} wanted  a tag like "latest", a version, or a range like "18" and "^18.2.0"
 */
export async function fetchManifestFor(packageName, wanted) {
  const isWholeVersion = /^\d+\.\d+\.\d+/.test(wanted)
  if (isWholeVersion || !isRange(wanted)) {
    return fetchJson(`${addressOf(packageName)}/${encodeURIComponent(wanted)}`)
  }
  const fitting = (await fetchPublishedVersions(packageName)).filter(version => allows(wanted, version))
  const newest = fitting.sort(compareVersions).at(-1)
  return newest ? fetchManifest(packageName, newest) : null
}

/**
 * The package.json of the latest version, or null when npm does not have the package. A version that is younger than a
 * day does not count yet: when something is wrong with a release, or when it is even an attack, that usually shows
 * within hours. The newest versions of pnpm and Yarn do not install it either.
 * @param {string} packageName
 * @returns {Promise<any>}
 */
export async function fetchLatestManifest(packageName) {
  const latest = await fetchManifestFor(packageName, 'latest')
  const version = parseVersion(latest?.version)
  if (!version || !(await isBrandNew(latest))) return latest

  const published = await fetchPublishedManifests(packageName)
  const newest = await findNewest(published.filter(older => compareVersions(older.version, version) < 0))
  return newest ? fetchManifest(packageName, newest.version) : latest
}

/**
 * The newest one of some versions, without those that are younger than a day.
 * @template {{ version: Version, manifest: Manifest }} Published
 * @param {Published[]} published
 * @returns {Promise<Published | null>}
 */
export async function findNewest(published) {
  for (const candidate of published.toSorted((a, b) => compareVersions(b.version, a.version))) {
    if (!(await isBrandNew(candidate.manifest))) return candidate
  }
  return null
}

/** @param {Manifest} manifest */
async function isBrandNew({ dist }) {
  if (!dist) return false
  // The date of the file is the quick way: npm's own list of all dates can have 40 MB for a single package
  const publishedAt = await fetchDate(dist.tarball).catch(() => null)
  return publishedAt !== null && Date.now() - publishedAt.getTime() < ONE_DAY
}

/**
 * All versions that were ever published, without pre-releases.
 * @param {string} packageName
 * @returns {Promise<Version[]>}
 */
export async function fetchPublishedVersions(packageName) {
  const manifests = await fetchPublishedManifests(packageName)
  return manifests.map(({ version }) => version)
}

/**
 * All versions that were ever published, without pre-releases, each with the most important parts of its package.json:
 * what it needs, and where to download it.
 * @param {string} packageName
 * @returns {Promise<{ version: Version, manifest: Manifest }[]>}
 */
export async function fetchPublishedManifests(packageName) {
  const answer = await fetchJson(addressOf(packageName), SHORT_ANSWER)
  return Object.entries(answer?.versions ?? {}).flatMap(([text, manifest]) => {
    const version = parseVersion(text)
    return version && !isPreRelease(text) ? [{ version, manifest }] : []
  })
}

/**
 * How often a package was downloaded in the last week. 0 when npm does not have it.
 * @param {string} packageName
 * @returns {Promise<number>}
 */
export async function fetchWeeklyDownloads(packageName) {
  const answer = await fetchJson(
    `https://registry.npmjs.org/-/v1/search?size=20&text=${encodeURIComponent(packageName)}`,
  )
  const found = answer?.objects?.find(item => item.package.name === packageName)
  return found?.downloads?.weekly ?? 0
}

/** "@scope/name" → "https://registry.npmjs.org/@scope%2Fname" */
function addressOf(packageName) {
  return `https://registry.npmjs.org/${packageName.replace('/', '%2F')}`
}
