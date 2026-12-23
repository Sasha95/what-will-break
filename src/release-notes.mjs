// Step 2: what changed between the current and the latest version?

import { changelogNotes } from './changelog.mjs'
import { githubReleaseNotes } from './github-releases.mjs'
import { fetchPublishedVersions } from './npm.mjs'
import { breakingReleases, compareVersions, formatVersion } from './versions.mjs'

/** @typedef {import('./versions.mjs').Version} Version */
/** @typedef {import('./dependencies.mjs').Upgrade} Upgrade */

/**
 * What a project wrote about one release. The text starts with a heading.
 * @typedef {object} ReleaseNote
 * @property {Version} version
 * @property {string} text
 */

/**
 * The release notes of an upgrade, ready for Claude.
 * @typedef {object} CollectedNotes
 * @property {string} text  '' when nothing was found
 * @property {Version[]} versions  the releases that the text covers
 * @property {Version[]} missing  breaking releases without any notes: Claude cannot know what changed in them
 * @property {string | null} problem  the failed download behind the missing notes: "api.github.com answered HTTP 403"
 */

// Limits in characters. The whole text is about 15,000 tokens, a small part of what Claude can read at once.
const TEXT_LIMIT = 60_000
const BREAKING_RELEASES_LIMIT = 45_000 // shared equally by all breaking releases
const OTHER_RELEASE_LIMIT = 10_000 // for each of the other releases

/**
 * Collects the notes from GitHub releases and from the changelog. Many projects write the details in only one of the
 * two places (the releases of Vite, for example, just link to its changelog), so the longer text wins.
 * @param {Upgrade} upgrade
 * @returns {Promise<CollectedNotes>}
 */
export async function collectReleaseNotes(upgrade) {
  const published = await fetchPublishedVersions(upgrade.packages[0].name)
  const breaking = breakingReleases(published, upgrade.from, upgrade.to)

  const sources = await Promise.allSettled([githubReleaseNotes(upgrade, breaking), changelogNotes(upgrade)])
  const found = sources.map(source => (source.status === 'fulfilled' ? source.value : []))
  const failed = sources.find(source => source.status === 'rejected')

  const notes = longestPerVersion(found)
  const missing = breaking.filter(version => !hasNotesFor(version, notes))
  const isComplete = notes.length > 0 && missing.length === 0
  const problem = failed && !isComplete ? failed.reason.message : null
  return { ...fitIntoPrompt(notes, breaking), missing, problem }
}

/**
 * Whether there are notes for a breaking release. Another patch of the same version counts too: a project can describe
 * 5.0.0, and then publish it as 5.0.1.
 * @param {Version} release
 * @param {ReleaseNote[]} notes
 */
function hasNotesFor(release, notes) {
  return notes.some(({ version }) => version[0] === release[0] && version[1] === release[1])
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

  const sorted = [...notes].sort(oldestFirst)
  const breakingNotes = sorted.filter(isBreaking)
  const share = Math.floor(BREAKING_RELEASES_LIMIT / breakingNotes.length)
  const otherNotes = sorted.filter(note => !isBreaking(note)).map(note => shorten(note, OTHER_RELEASE_LIMIT))
  const mostImportantFirst = [
    ...breakingNotes.map(note => shorten(note, share)),
    ...otherNotes.filter(note => !isPatch(note)),
    ...otherNotes.filter(isPatch),
  ]

  const kept = []
  let room = TEXT_LIMIT
  for (const note of mostImportantFirst) {
    if (note.text.length > room) continue // A shorter one may still fit
    kept.push(note)
    room -= note.text.length
  }

  kept.sort(oldestFirst)
  return { text: kept.map(note => note.text).join('\n\n'), versions: kept.map(note => note.version) }
}

/** Takes the ballast out of a note, and cuts it at the end of a line when it is still too long */
function shorten({ version, text: original }, limit) {
  const text = withoutGithubLinks(original)
  if (text.length <= limit) return { version, text }

  const lastLineEnd = text.lastIndexOf('\n', limit)
  const beginning = text.slice(0, lastLineEnd > 0 ? lastLineEnd : limit)
  return { version, text: `${beginning}\n\n(The rest of these notes was left out.)` }
}

/**
 * "[#28733](https://github.com/…/28733) by [@acdlite](https://github.com/acdlite)" → "#28733 by @acdlite".
 * Links to pull requests and people can be half of the text, and Claude cannot open them anyway.
 */
function withoutGithubLinks(text) {
  return text.replace(/\[([^[\]]*)\]\(https?:\/\/github\.com\/[^()\s]*\)/g, '$1')
}
