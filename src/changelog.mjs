// Release notes from the CHANGELOG.md of a package.

import { fetchText } from './http.mjs'
import { formatVersion, isBetween, parseVersion } from './versions.mjs'

/** @typedef {import('./dependencies.mjs').Upgrade} Upgrade */
/** @typedef {import('./release-notes.mjs').ReleaseNote} ReleaseNote */

/**
 * The notes from the first changelog that says something about the upgrade. Packages that are released together share
 * one changelog, so only the first package is looked up.
 * @param {Upgrade} upgrade
 * @returns {Promise<ReleaseNote[]>}
 */
export async function changelogNotes(upgrade) {
  let problem
  for (const address of changelogAddresses(upgrade)) {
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

/**
 * Where a changelog can be: in the published package, in the package's folder on GitHub, or in the repository's root.
 * @param {Upgrade} upgrade
 */
function changelogAddresses(upgrade) {
  const { name, directory } = upgrade.packages[0]
  const addresses = [`https://cdn.jsdelivr.net/npm/${name}@${formatVersion(upgrade.to)}/CHANGELOG.md`]
  if (upgrade.repository) {
    const root = `https://raw.githubusercontent.com/${upgrade.repository}/HEAD`
    if (directory) addresses.push(`${root}/${directory}/CHANGELOG.md`)
    addresses.push(`${root}/CHANGELOG.md`)
  }
  return addresses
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
  for (const line of changelog.split('\n')) {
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

/**
 * 2 for "## Title", 0 for a line that is not a heading
 * @param {string} line
 */
function headingLevel(line) {
  return line.match(/^#+(?=\s)/)?.[0].length ?? 0
}
