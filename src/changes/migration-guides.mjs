// Migration guides: what the authors of a package wrote for people who come from an older version. Release notes often
// do no more than point to them, so without the guides the most important part would be missing.
//
// A guide is a file in the package's repository or, when there is none, a page that the release notes link to. The file
// is better: it can be read as it was at the time of a release, while a page may already describe a newer version.

import { repositoryFileAddress } from '../tools/github.mjs'
import { fetchText } from '../tools/http.mjs'
import { compareVersions, formatVersion, isSameMinor } from '../upgrades/versions.mjs'
import { readWebPage } from './web-page.mjs'

/** @typedef {import('../upgrades/upgrades.mjs').Upgrade} Upgrade */
/** @typedef {import('../upgrades/versions.mjs').Version} Version */
/** @typedef {import('./release-notes.mjs').ReleaseNote} ReleaseNote */

/**
 * @typedef {object} Guide
 * @property {Version} release  the breaking release that it prepares for
 * @property {string} address
 * @property {string | null} text  null when a page that the release notes link to could not be read
 */

/**
 * Where to look for guides.
 * @typedef {object} Sources
 * @property {Version[]} breaking  the releases of the upgrade that may break code, oldest first
 * @property {Version[]} published  all versions of the package
 * @property {ReleaseNote[]} notes
 * @property {string[]} repositoryFiles
 */

/**
 * Finds the guides for the breaking releases of an upgrade.
 * @param {Upgrade} upgrade
 * @param {Sources} sources
 * @returns {Promise<Guide[]>} oldest release first
 */
export async function findMigrationGuides(upgrade, sources) {
  const documents = sources.repositoryFiles.filter(isDocument)
  const found = await Promise.all(
    sources.breaking.map(async (release, index) => {
      const previous = sources.breaking[index - 1] ?? upgrade.from
      return (
        (await readOwnFile(release, previous, documents, upgrade)) ??
        (await readGeneralFile(release, previous, documents, upgrade, sources)) ??
        (await readLinkedPage(release, sources.notes))
      )
    }),
  )
  const guides = found.filter(guide => guide !== null)
  return guides.filter(({ address, text }, index) => {
    const isRepeated = guides.slice(index + 1).some(later => later.address === address && later.text === text)
    return !isRepeated
  })
}

// ---- Files in the repository ----

const DOCUMENT = /\.(md|mdx|markdown)$/i
const UNRELATED_FOLDER = /(^|\/)(\.[^/]+|node_modules|tests?|__\w+__|fixtures|examples?|templates?)\//i

/** @param {string} path */
function isDocument(path) {
  return DOCUMENT.test(path) && !UNRELATED_FOLDER.test(path)
}

/**
 * The name of a document, without the parts that say nothing: "docs/migration/index.md" → "migration", and
 * "docs/20.upgrade.md" → "upgrade", because such a number is only the place in a menu.
 */
function documentName(path) {
  const [file, folder] = path.replace(DOCUMENT, '').split('/').reverse()
  return (file === 'index' && folder ? folder : file).replace(/^\d+[.-]/, '')
}

/**
 * Reads the guide that has the release in its name, like "docs/migrating_to_8.md". Some are named after the version
 * that they start from, like "migrate-from-v4.md"; the title tells the two kinds apart.
 * @returns {Promise<Guide | null>}
 */
async function readOwnFile(release, previous, documents, upgrade) {
  const nameOfRelease = closestTo(upgrade, documents.filter(path => isNamedAfter(release, path)))
  const nameOfPrevious = closestTo(upgrade, documents.filter(path => isNamedAfter(previous, path)))
  for (const path of [nameOfRelease, nameOfPrevious]) {
    if (!path) continue
    const address = repositoryFileAddress(upgrade.repository, path)
    const text = (await fetchText(address)) ?? ''
    const isAboutRelease = path === nameOfRelease ? !startsFrom(release, text) : startsFrom(previous, text)
    if (isAboutRelease && text !== '') return { release, address, text }
  }
  return null
}

/**
 * Whether the name of a document has a version in it: "migrating_to_8", "upgrading/v7", "CHANGES_7.0.0". The last
 * number counts: "v15-v16" is about version 16.
 */
function isNamedAfter([major, minor], path) {
  const folderAndFile = path.split('/').slice(-2).join('/')
  const lastNumber = documentName(path).match(/\d+(\.\d+)*/g)?.at(-1)
  if (!/migrat|upgrad|breaking|changes/i.test(folderAndFile) || !lastNumber) return false

  const [first, second = 0] = lastNumber.split('.').map(Number)
  return first === major && (major > 0 || second === minor)
}

// "MIGRATION.md", "docs/guide/migration.md", "UPGRADING.md", "docs/upgrade-guide.md"
const GENERAL_NAME = /^(migration|migrating|migrate|upgrade|upgrading|breaking[-_ ]?changes)([-_ ]?(guide|notes))?$/i

/**
 * Reads a guide without a version in its name. Such a file has a section for every release, or it is rewritten each
 * time: the guide of Vitest 5 does not say any more what changed in Vitest 4. So it is read as it was in the last
 * version before the next breaking release.
 * @returns {Promise<Guide | null>}
 */
async function readGeneralFile(release, previous, documents, upgrade, { breaking, published }) {
  const path = closestTo(upgrade, documents.filter(document => GENERAL_NAME.test(documentName(document))))
  if (!path) return null

  const tags = possibleTags(lastVersionLike(release, breaking, published), upgrade)
  const isLatest = release === breaking.at(-1)
  const possiblePaths = new Set([path, path.replace(/\/index(\.\w+)$/, '$1')]) // A page can become a folder later
  for (const ref of [...tags, 'HEAD']) {
    for (const possiblePath of possiblePaths) {
      const address = repositoryFileAddress(upgrade.repository, possiblePath, ref)
      const text = await fetchText(address)
      if (text === null) continue

      const section = sectionAbout(release, text)
      if (section) return { release, address, text: section }
      const isFromThatTime = ref !== 'HEAD' || isLatest
      if (isFromThatTime && (startsFrom(previous, text) || mentions(release, text))) return { release, address, text }
    }
  }
  return null
}

/** The last version before the next breaking release: 4.1.12 for 4.0.0 */
function lastVersionLike(release, breaking, published) {
  const next = breaking[breaking.indexOf(release) + 1]
  const candidates = next ? published.filter(version => compareVersions(version, next) < 0) : published
  return candidates.toSorted(compareVersions).at(-1) ?? release
}

function possibleTags(version, upgrade) {
  const number = formatVersion(version)
  return [`v${number}`, number, `${upgrade.packages[0].name}@${number}`].map(tag => `refs/tags/${tag}`)
}

/**
 * The path that fits a package best. A repository can have guides for several packages ("react/migrating-to-v5.md" and
 * "vue/migrating-to-v5.md"), for one topic only ("next-image-upgrade-to-13.md"), and translations, which are usually
 * in a deeper folder than the original.
 * @param {Upgrade} upgrade
 * @param {string[]} paths
 * @returns {string | undefined}
 */
function closestTo(upgrade, paths) {
  const packageWords = words(upgrade.packages[0].name)
  const isOwnWord = word => packageWords.includes(word)
  const otherTopics = path => words(documentName(path)).filter(word => !isOwnWord(word) && !USUAL_WORD.test(word))
  const ownWords = path => words(path).filter(isOwnWord)
  const order = (a, b) =>
    otherTopics(a).length - otherTopics(b).length || ownWords(b).length - ownWords(a).length || a.length - b.length
  return paths.toSorted(order)[0]
}

const USUAL_WORD = /^(migrat\w*|upgrad\w*|breaking|changes|guide|notes|version|from|to|v?\d+|x)$/

function words(text) {
  return text.toLowerCase().split(/[\W_]+/).filter(word => word !== '')
}

// ---- Pages that the release notes link to ----

const MARKDOWN_LINK = /\[([^[\]]*)\]\((https?:\/\/[^\s)]+)(?:\s[^)]*)?\)/g
const BARE_ADDRESS = /https?:\/\/[^\s)\]<>"']+/g
const ABOUT_UPGRADES = /migrat|upgrad/i
const ABOUT_THE_RELEASE = /announc|blog|breaking|release[-_ ]?(note|post)|what.?s[-_ ]new/i
const GITHUB_ACTIVITY = /github\.com\/[^/]+\/[^/]+\/(pull|issues|commit|compare|releases|milestone)/

/**
 * Reads the page that the notes of a release recommend: a migration guide, or else the post that announces the release.
 * @param {Version} release
 * @param {ReleaseNote[]} notes
 * @returns {Promise<Guide | null>}
 */
async function readLinkedPage(release, notes) {
  const links = notes.filter(note => isSameMinor(note.version, release)).flatMap(note => findLinks(note.text))
  const best = links.find(isAbout(ABOUT_UPGRADES)) ?? links.find(isAbout(ABOUT_THE_RELEASE))
  if (!best) return null

  const address = withoutViewer(best.address)
  const text = await readWebPage(address)
  return text === null || mentions(release, text) ? { release, address, text } : null
}

const isAbout = topic => link => topic.test(link.label) || topic.test(link.address)

/** The links in a note, without the ones to pull requests and the like. A bare address has its line as the label. */
function findLinks(note) {
  const links = note.split('\n').flatMap(line => {
    const named = [...line.matchAll(MARKDOWN_LINK)].map(([, label, address]) => ({ label, address }))
    const rest = line.replace(MARKDOWN_LINK, '')
    return [...named, ...[...rest.matchAll(BARE_ADDRESS)].map(([address]) => ({ label: rest, address }))]
  })
  return links.filter(({ address }) => !GITHUB_ACTIVITY.test(address))
}

/** GitHub shows files in a viewer. Their plain text has another address, and no part after "#" is needed. */
function withoutViewer(address) {
  return address
    .replace(/#.*$/, '')
    .replace(/^http:/, 'https:')
    .replace(/^https:\/\/github\.com\/([^/]+\/[^/]+)\/blob\//, 'https://raw.githubusercontent.com/$1/')
}

// ---- What a guide is about ----

/**
 * Whether a text names a release: "v8", "8.0.0", "8.x", "Vite 8" or "to 8", but not "8.1" or "Step 8". Just "8" can be
 * anything.
 */
function mentions([major, minor], text) {
  const number = major > 0 ? `${major}` : `0\\.${minor}`
  const isWholeVersion = '(?!\\.?\\d)'
  const named = `(?:\\bv|\\b(?!${OTHER_NUMBERS})(?:[A-Z][\\w.]{0,30}|to|from) v?)${number}(?:\\.[0x])*${isWholeVersion}`
  const withZero = `(?<![\\d.])${number}(?:\\.[0x])+${isWholeVersion}`
  return new RegExp(`${named}|${withZero}`).test(text)
}

const OTHER_NUMBERS = 'Step|Part|Phase|Option|Strategy|Node'

/** Whether a guide has a title like "Upgrading from v7": then it is about what came after 7 */
function startsFrom(release, text) {
  const title = findHeadings(text.split('\n'))[0]?.title ?? ''
  return mentions(release, title) && !mentions(release, withoutStart(title))
}

/**
 * The part of a guide about one release, from its heading to the next one of the same level. Null when there is no
 * such heading.
 */
function sectionAbout(release, text) {
  const lines = text.split('\n')
  const headings = findHeadings(lines)
  const start = headings.find(({ level, title }) => level <= 2 && mentions(release, withoutStart(title)))
  if (!start) return null

  const end = headings.find(({ line, level }) => line > start.line && level <= start.level)
  return lines.slice(start.line, end?.line).join('\n')
}

/** Leaves only where a heading leads to: "From version 9.x to 10.0.0" → " to 10.0.0", "4.x → 5.x" → "5.x" */
function withoutStart(title) {
  return title.replace(/from\s+(version\s+)?v?\d\S*/gi, '').replace(/v?\d\S*\s*(to|→|->|-)\s+(?=v?\d)/gi, '')
}

/** The headings of a Markdown text. In a code block, "# install it" is a comment. */
function findHeadings(lines) {
  const headings = []
  let isInCodeBlock = false
  lines.forEach((text, line) => {
    if (/^\s*(```|~~~)/.test(text)) isInCodeBlock = !isInCodeBlock
    const heading = isInCodeBlock ? null : text.match(/^(#+)\s+(.*)$/)
    if (heading) headings.push({ line, level: heading[1].length, title: heading[2].slice(0, 200) })
  })
  return headings
}
