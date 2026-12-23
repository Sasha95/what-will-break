// Release notes from GitHub releases.

import { fetchJson } from './http.mjs'
import { compareVersions, formatVersion, isBetween } from './versions.mjs'

/** @typedef {import('./versions.mjs').Version} Version */
/** @typedef {import('./dependencies.mjs').Upgrade} Upgrade */
/** @typedef {import('./release-notes.mjs').ReleaseNote} ReleaseNote */

/**
 * A release on GitHub. The package name comes from the tag and is '' for tags like "v19.0.0".
 * @typedef {object} Release
 * @property {string} tag
 * @property {string} packageName
 * @property {Version} version
 * @property {string} body
 */

const PAGE_SIZE = 100 // the most that GitHub returns at once
const MAX_PAGES = 5
const MAX_MISSED_RELEASES = 10

/**
 * The repository of an npm package as "owner/name", or null when it is not on GitHub.
 * npm allows several spellings: "git+https://github.com/react/react.git", "git@github.com:user/repo.git",
 * "github:user/repo", "user/repo", or an object with one of them as its `url`.
 * @param {string | { url?: string } | undefined} repository
 * @returns {string | null}
 */
export function githubRepository(repository) {
  const address = typeof repository === 'string' ? repository : (repository?.url ?? '')
  const match =
    address.match(/github\.com[/:]([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:[#/]|$)/) ??
    address.match(/^(?:github:)?([\w.-]+)\/([\w.-]+)$/)
  return match ? `${match[1]}/${match[2]}` : null
}

/**
 * Takes a release tag apart. Null for pre-releases and for tags without a version.
 *   "v19.0.0"           → { packageName: '', version: [19, 0, 0] }
 *   "react-dom@19.0.0"  → { packageName: 'react-dom', version: [19, 0, 0] }
 *   "pkg-v1.2.0"        → { packageName: 'pkg', version: [1, 2, 0] }
 * @param {string} tag
 */
export function parseTag(tag) {
  const match = tag.match(/^(.*?)[@/-]?v?(\d+)\.(\d+)\.(\d+)$/)
  return match ? { packageName: match[1], version: match.slice(2).map(Number) } : null
}

/**
 * The notes of the GitHub releases that belong to an upgrade.
 * @param {Upgrade} upgrade
 * @param {Version[]} breaking  the releases of the upgrade that may break code
 * @returns {Promise<ReleaseNote[]>}
 */
export async function githubReleaseNotes(upgrade, breaking) {
  if (!upgrade.repository) return []

  const releases = await listReleases(upgrade, breaking)
  releases.push(...(await findMissedReleases(upgrade, breaking, releases)))
  return ownReleases(releases, upgrade)
    .filter(release => release.body !== '' && isBetween(release.version, upgrade.from, upgrade.to))
    .map(release => ({ version: release.version, text: `## ${release.tag}\n\n${release.body}` }))
}

/** Reads the repository's list of releases page by page, newest first, until it has all that the upgrade needs */
async function listReleases(upgrade, breaking) {
  const releases = []
  for (let page = 1; page <= MAX_PAGES; page++) {
    const batch = await askGithub(`${upgrade.repository}/releases?per_page=${PAGE_SIZE}&page=${page}`)
    if (!batch) break // GitHub does not have this repository (any more)

    releases.push(...toReleases(batch))
    const isLastPage = batch.length < PAGE_SIZE
    if (isLastPage || coverUpgrade(ownReleases(releases, upgrade), upgrade, breaking)) break
  }
  return releases
}

/**
 * Whether the releases go back far enough. It is not enough to reach the current version: 14.2.30 can be a late fix
 * for an old version, published after 15.0.0. So the breaking releases have to be there too.
 */
function coverUpgrade(releases, upgrade, breaking) {
  const reachCurrentVersion = releases.some(release => compareVersions(release.version, upgrade.from) <= 0)
  return reachCurrentVersion && versionsWithoutRelease(breaking, releases).length === 0
}

function versionsWithoutRelease(versions, releases) {
  const hasRelease = version => releases.some(release => compareVersions(release.version, version) === 0)
  return versions.filter(version => !hasRelease(version))
}

/**
 * Projects like Next.js publish hundreds of pre-releases, so a breaking release can be further back than the pages
 * that were read. Asks GitHub for these releases one by one, by the tags that they may have.
 */
async function findMissedReleases(upgrade, breaking, releases) {
  const own = ownReleases(releases, upgrade)
  const oldestKnown = own.at(-1)
  if (!oldestKnown) return []

  const missed = versionsWithoutRelease(breaking, own).reverse().slice(0, MAX_MISSED_RELEASES) // newest first
  const tags = missed.flatMap(version => possibleTags(version, oldestKnown))
  const lookups = tags.map(tag => askGithub(`${upgrade.repository}/releases/tags/${encodeURIComponent(tag)}`))
  const answers = await Promise.all(lookups)
  return toReleases(answers.filter(answer => answer !== null))
}

/**
 * The tags that a release may have: one in the style of a known release ("astro@5.2.0" → "astro@5.0.0"), or a plain
 * one from the time before the repository had several packages ("v5.0.0").
 */
function possibleTags(version, known) {
  const sameStyle = known.tag.replace(formatVersion(known.version), formatVersion(version))
  return [...new Set([sameStyle, `v${formatVersion(version)}`])]
}

/**
 * The releases of the upgrade's packages, without the ones of other packages in the same repository.
 *
 * Repositories with several packages use tags like "react-dom@19.0.0", the others use plain ones like "v19.0.0".
 * When a repository has both at the same time, the plain ones belong to another package. But when all plain ones are
 * older than ours, the repository only changed its style (Socket.IO went from "4.7.5" to "socket.io@4.8.0"), and they
 * are ours too.
 * @param {Release[]} releases  newest first
 * @param {Upgrade} upgrade
 * @returns {Release[]}
 */
function ownReleases(releases, upgrade) {
  const names = new Set(upgrade.packages.flatMap(({ name }) => [name, withoutScope(name)]))
  const isNamed = release => names.has(release.packageName)
  const isPlain = release => release.packageName === ''

  const oldestNamed = releases.findLastIndex(isNamed)
  if (oldestNamed === -1) return releases.filter(isPlain)

  const plainOnesAreOlder = releases.findIndex(isPlain) > oldestNamed
  return releases.filter(release => isNamed(release) || (plainOnesAreOlder && isPlain(release)))
}

/** "@vitejs/plugin-react" → "plugin-react" */
function withoutScope(name) {
  return name.replace(/^@[^/]+\//, '')
}

/** The releases in GitHub's answers, without drafts, pre-releases and tags that have no version */
function toReleases(answers) {
  const releases = []
  for (const { tag_name: tag, body, draft, prerelease } of answers) {
    const parsed = parseTag(tag)
    if (parsed && !draft && !prerelease) releases.push({ tag, ...parsed, body: (body ?? '').trim() })
  }
  return releases
}

/**
 * GitHub's answer, or null when there is no such thing.
 * @param {string} path  the part of the address after api.github.com/repos/
 */
async function askGithub(path) {
  const token = process.env.GITHUB_TOKEN
  const headers = { 'User-Agent': 'what-will-break', Accept: 'application/vnd.github+json' }
  if (token) headers.Authorization = `Bearer ${token}`
  try {
    return await fetchJson(`https://api.github.com/repos/${path}`, headers)
  } catch (error) {
    const mayBeRateLimit = /HTTP (403|429)$/.test(error.message)
    if (mayBeRateLimit && !token) error.message += '; set GITHUB_TOKEN for a higher limit'
    throw error
  }
}
