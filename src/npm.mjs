// What the npm registry knows about a package.

import { fetchJson } from './http.mjs'
import { allows, isRange } from './version-ranges.mjs'
import { compareVersions, formatVersion, isPreRelease, parseVersion } from './versions.mjs'

/** @typedef {import('./versions.mjs').Version} Version */
/** @typedef {import('./dependencies.mjs').Manifest} Manifest */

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
