// Release notes from the CHANGELOG.md of a package.

import { repositoryFileAddress, withoutScope } from '../tools/github.mjs'
import { fetchText } from '../tools/http.mjs'
import { formatVersion, isBetween, parseVersion } from '../upgrades/versions.mjs'

/** @typedef {import('../upgrades/dependencies.mjs').Dependency} Dependency */
/** @typedef {import('../upgrades/upgrades.mjs').Upgrade} Upgrade */
/** @typedef {import('./release-notes.mjs').ReleaseNote} ReleaseNote */

/**
 * The notes from the first changelog that says something about the upgrade. Packages that are released together share
 * one changelog, so only the first package is looked up.
 * @param {Upgrade} upgrade
 * @param {string[] | null} repositoryFiles  the files in the package's repository, null when they are not known
 * @returns {Promise<ReleaseNote[]>}
 */
export async function changelogNotes(upgrade, repositoryFiles) {
  let problem
  for (const address of changelogAddresses(upgrade, repositoryFiles)) {
    try {
      const changelog = await fetchText(address)
      const notes = splitChangelog(changelog ?? '').filter(note => isBetween(note.version, upgrade.from, upgrade.to))
      if (notes.length > 0) return notes
    } catch (error) {
      problem = error // The next address may still work
    }
  }
  if (problem) throw problem
  return []
}

/** Where a changelog can be: in the published package, or in the repository */
function changelogAddresses(upgrade, repositoryFiles) {
  const [mainPackage] = upgrade.packages
  const inPackage = `https://cdn.jsdelivr.net/npm/${mainPackage.name}@${formatVersion(upgrade.to)}/CHANGELOG.md`
  const inRepository = findChangelogs(mainPackage, repositoryFiles ?? usualChangelogs(mainPackage))
  return [inPackage, ...inRepository.map(path => repositoryFileAddress(upgrade.repository, path))]
}

/** @param {Dependency} dependency */
function usualChangelogs({ repository, directory }) {
  if (!repository) return []
  return directory ? [`${directory}/CHANGELOG.md`, 'CHANGELOG.md'] : ['CHANGELOG.md']
}

/**
 * The changelogs that can be about a package: in its own folder first, then in the root of the repository. When npm
 * does not know the folder, it is one with the name of the package, like "packages/eslint-config-airbnb-base".
 * @param {Dependency} dependency
 * @param {string[]} files
 */
function findChangelogs({ name, directory }, files) {
  const changelogs = files.filter(path => /(^|\/)(changelog|changes|history)\.(md|markdown)$/i.test(path))
  const folderOf = path => path.split('/').slice(0, -1).join('/')
  const isOwnFolder = folder => (directory ? folder === directory : folder.split('/').at(-1) === withoutScope(name))
  return [
    ...changelogs.filter(path => isOwnFolder(folderOf(path))),
    ...changelogs.filter(path => folderOf(path) === ''),
  ]
}

// A heading that starts with a version: "## 19.0.0 (December 5, 2024)", "# [2.1.0](https://…)", "## v1.2.3",
// "## react-dom@19.0.0", "## <small>6.0.1 (2024-11-28)</small>".
const VERSION_HEADING = /^#+\s+(?:<\w+>)?\[?(?:version |release |@?[^\s@]+@)?v?\d+\.\d+\.\d+/i

/**
 * Splits a changelog into one note per release. The notes of a release start at its heading and end at the next one.
 * @param {string} changelog
 * @returns {ReleaseNote[]}
 */
export function splitChangelog(changelog) {
  /** @type {ReleaseNote[]} */
  const notes = []
  let releaseLevel = Infinity // the level of the latest release heading
  for (const line of withHashHeadings(changelog).split('\n')) {
    const level = headingLevel(line)
    const version = level > 0 ? parseVersion(line) : null

    // "### Requires Node 20.0.0" inside the notes of a release has a version too, but it does not start a new one
    if (version && (VERSION_HEADING.test(line) || level <= releaseLevel)) {
      notes.push({ version, text: line })
      releaseLevel = level
    } else {
      const note = notes.at(-1)
      if (note) note.text += `\n${line}`
    }
  }
  return notes
}

/** Some changelogs, like the one of Express, underline their headings: "5.0.0 / 2024-09-10" above "=====" */
function withHashHeadings(changelog) {
  return changelog.replace(/^(\S.*)\n(={3,}|-{3,})[ \t]*$/gm, (_, title, line) => {
    const marks = line.startsWith('=') ? '#' : '##'
    return `${marks} ${title}`
  })
}

/**
 * 2 for "## Title", 0 for a line that is not a heading
 * @param {string} line
 */
function headingLevel(line) {
  return line.match(/^#+(?=\s)/)?.[0].length ?? 0
}
