// What the npm registry knows about a package.

import { fetchJson } from './http.mjs'
import { parseVersion } from './versions.mjs'

/** @typedef {import('./versions.mjs').Version} Version */

// npm's short answer: it lists the versions without their READMEs and authors, and is several times smaller
const VERSIONS_ONLY = { Accept: 'application/vnd.npm.install-v1+json' }

/**
 * The package.json of the latest version, or null when npm does not have the package.
 * @param {string} packageName
 */
export function fetchLatestManifest(packageName) {
  return fetchJson(`${addressOf(packageName)}/latest`)
}

/**
 * All versions that were ever published, without pre-releases.
 * @param {string} packageName
 * @returns {Promise<Version[]>}
 */
export async function fetchPublishedVersions(packageName) {
  const answer = await fetchJson(addressOf(packageName), VERSIONS_ONLY)
  const stable = Object.keys(answer?.versions ?? {}).filter(version => !version.includes('-'))
  return stable.map(parseVersion).filter(version => version !== null)
}

/** "@scope/name" → "https://registry.npmjs.org/@scope%2Fname" */
function addressOf(packageName) {
  return `https://registry.npmjs.org/${packageName.replace('/', '%2F')}`
}
