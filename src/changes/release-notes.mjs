// Step 2: what changed between the current version and the new one?

import { listRepositoryFiles } from '../tools/github.mjs'
import { fetchPublishedVersions } from '../tools/npm.mjs'
import { breakingReleases, compareVersions, formatVersion, isSameMinor } from '../upgrades/versions.mjs'
import { changelogNotes } from './changelog.mjs'
import { githubReleaseNotes } from './github-releases.mjs'
import { findMigrationGuides } from './migration-guides.mjs'

/** @typedef {import('../upgrades/upgrades.mjs').Upgrade} Upgrade */
/** @typedef {import('../upgrades/versions.mjs').Version} Version */
/** @typedef {import('./migration-guides.mjs').Guide} Guide */

/**
 * What a project wrote about one release. The text starts with a heading.
 * @typedef {object} ReleaseNote
 * @property {Version} version
 * @property {string} text
 */

/**
 * What the authors of the packages wrote about an upgrade, ready for Claude.
 * @typedef {object} CollectedNotes
 * @property {string} text  the release notes, '' when there are none
 * @property {Version[]} versions  the releases that the release notes cover
 * @property {string} guidesText  the migration guides, '' when there are none
 * @property {Guide[]} guides
 * @property {Version[]} missing  breaking releases without notes and without a guide
 * @property {string | null} problem  the failed download that made this incomplete: "api.github.com answered HTTP 403"
 */

// Limits in characters. Both texts together are about 80,000 tokens. The model that shortens them costs more when there
// are over 100,000.
const NOTES_LIMIT = 130_000
const BREAKING_RELEASES_LIMIT = 100_000 // the part of it that all breaking releases share
const OTHER_RELEASE_LIMIT = 15_000 // for each of the other releases
const GUIDES_LIMIT = 150_000

/**
 * Collects the release notes and the migration guides. Release notes come from GitHub releases and from the changelog.
 * Many projects write the details in only one of the two places (the releases of Vite, for example, just link to its
 * changelog), so the longer text wins.
 * @param {Upgrade} upgrade
 * @returns {Promise<CollectedNotes>}
 */
export async function collectReleaseNotes(upgrade) {
  const published = await fetchPublishedVersions(upgrade.packages[0].name)
  const breaking = breakingReleases(published, upgrade.from, upgrade.to)

  /** @type {string[]} */
  const problems = []
  const orElse = fallback => error => {
    problems.push(error.message)
    return fallback
  }
  const repositoryFiles = upgrade.repository
    ? await listRepositoryFiles(upgrade.repository).catch(orElse(null)) // null: nobody knows which files there are
    : []
  const releases = await githubReleaseNotes(upgrade, breaking).catch(orElse([]))
  const changelog = await changelogNotes(upgrade, repositoryFiles).catch(orElse([]))
  const guides = await findMigrationGuides(upgrade, {
    breaking,
    published,
    notes: [...releases, ...changelog],
    repositoryFiles: repositoryFiles ?? [],
  }).catch(orElse([]))

  const notes = longestPerVersion([releases, changelog])
  const isDescribed = release =>
    notes.some(({ version }) => isSameMinor(version, release)) ||
    guides.some(guide => guide.release === release && guide.text !== null)
  const missing = breaking.filter(release => !isDescribed(release))
  const isComplete = notes.length > 0 && missing.length === 0 && repositoryFiles !== null
  return {
    ...fitIntoPrompt(notes, breaking),
    guidesText: joinGuides(guides),
    guides,
    missing,
    problem: isComplete ? null : (problems[0] ?? null),
  }
}

/**
 * Merges the sources into one note per version: the longest one.
 * @param {ReleaseNote[][]} sources
 * @returns {ReleaseNote[]}
 */
function longestPerVersion(sources) {
  /** @type {Map<string, ReleaseNote>} */
  const longest = new Map()
  for (const notes of sources) {
    for (const [version, note] of joinSameVersions(notes)) {
      const longestSoFar = longest.get(version)?.text ?? ''
      if (note.text.length > longestSoFar.length) longest.set(version, note)
    }
  }
  return [...longest.values()]
}

/**
 * One source can have several notes for a version: a release for each package (socket.io and socket.io-client), or
 * changelog entries for its pre-releases. They belong together.
 */
function joinSameVersions(notes) {
  /** @type {Map<string, ReleaseNote>} */
  const joined = new Map()
  for (const { version, text } of notes) {
    const key = formatVersion(version)
    const earlier = joined.get(key)
    joined.set(key, { version, text: earlier ? `${earlier.text}\n\n${text}` : text })
  }
  return joined
}

/**
 * Puts the notes into one text, oldest release first. When there is too much, the breaking releases get their place
 * first, then the minor ones, then the patches.
 * @param {ReleaseNote[]} notes
 * @param {Version[]} breaking
 * @returns {{ text: string, versions: Version[] }}
 */
export function fitIntoPrompt(notes, breaking) {
  const oldestFirst = (a, b) => compareVersions(a.version, b.version)
  const isBreaking = note => breaking.some(version => compareVersions(version, note.version) === 0)
  const isPatch = note => note.version[2] > 0

  const sorted = notes.map(note => ({ ...note, text: withoutGithubLinks(note.text) })).sort(oldestFirst)
  const otherNotes = sorted.filter(note => !isBreaking(note)).map(note => shorten(note, OTHER_RELEASE_LIMIT))
  const mostImportantFirst = [
    ...shortenTogether(sorted.filter(isBreaking), BREAKING_RELEASES_LIMIT),
    ...otherNotes.filter(note => !isPatch(note)),
    ...otherNotes.filter(isPatch),
  ]

  const kept = []
  let room = NOTES_LIMIT
  for (const note of mostImportantFirst) {
    if (note.text.length > room) continue // A shorter one may still fit
    kept.push(note)
    room -= note.text.length
  }

  kept.sort(oldestFirst)
  return { text: kept.map(note => note.text).join('\n\n'), versions: kept.map(note => note.version) }
}

/** @param {Guide[]} guides */
function joinGuides(guides) {
  const readable = guides.flatMap(({ release, address, text }) =>
    text === null ? [] : { text: `# Migration guide for ${formatVersion(release)}, from ${address}\n\n${text}` },
  )
  return shortenTogether(readable, GUIDES_LIMIT)
    .map(guide => guide.text)
    .join('\n\n')
}

/**
 * Shortens texts until all of them fit into the room. Short ones stay as they are, and the long ones share the rest
 * equally, so none is lost completely.
 * @template {{ text: string }} Item
 * @param {Item[]} items
 * @param {number} room
 * @returns {Item[]}
 */
function shortenTogether(items, room) {
  const lengths = items.map(({ text }) => text.length).sort((a, b) => a - b)
  let limit = room
  let left = room
  for (const [index, length] of lengths.entries()) {
    limit = Math.floor(left / (lengths.length - index)) // what each of the remaining texts may take
    if (length > limit) break
    left -= length
  }
  return items.map(item => shorten(item, limit))
}

/**
 * Cuts a text at the end of a line when it is too long.
 * @template {{ text: string }} Item
 * @param {Item} item
 * @param {number} limit
 * @returns {Item}
 */
function shorten(item, limit) {
  if (item.text.length <= limit) return item

  const lastLineEnd = item.text.lastIndexOf('\n', limit)
  const beginning = item.text.slice(0, lastLineEnd > 0 ? lastLineEnd : limit)
  return { ...item, text: `${beginning}\n\n(The rest of this text was left out.)` }
}

/**
 * "[#28733](https://github.com/…/28733) by [@acdlite](https://github.com/acdlite)" → "#28733 by @acdlite".
 * Links to pull requests and people can be half of the text, and Claude cannot open them anyway.
 */
function withoutGithubLinks(text) {
  return text.replace(/\[([^[\]]*)\]\(https?:\/\/github\.com\/[^()\s]*\)/g, '$1')
}
