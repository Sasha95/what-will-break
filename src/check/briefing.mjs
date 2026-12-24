// Puts together what Claude has to know about an upgrade.

import { describeManifestChanges, unpackBothVersions } from '../changes/package-files.mjs'
import { summaryPrompt } from './prompts.mjs'

/** @typedef {import('../changes/package-files.mjs').UnpackedPackages} UnpackedPackages */
/** @typedef {import('../changes/release-notes.mjs').CollectedNotes} CollectedNotes */
/** @typedef {import('../tools/claude.mjs').ClaudeCode} ClaudeCode */
/** @typedef {import('../upgrades/upgrades.mjs').Upgrade} Upgrade */

/**
 * Everything that Claude gets to know about an upgrade.
 * @typedef {object} Briefing
 * @property {Upgrade} upgrade
 * @property {CollectedNotes} notes
 * @property {string} changes  what the notes say, in short; '' when there are none
 * @property {string} manifestChanges  the differences between the package.json files of both versions
 * @property {string[]} importLines  the lines of the project that import the packages
 * @property {UnpackedPackages | null} unpacked  the files of both versions, for the releases that nobody described
 */

// Lengths of texts, in characters
const SHORT_ENOUGH = 6_000
const MAX_PART = 40_000
const MAX_TITLE = 200

/**
 * @param {Upgrade} upgrade
 * @param {CollectedNotes} notes
 * @param {string[]} importLines
 * @param {ClaudeCode} claude
 * @returns {Promise<Briefing>}
 */
export async function writeBriefing(upgrade, notes, importLines, claude) {
  const [changes, manifestChanges, unpacked] = await Promise.all([
    summarize(upgrade, notes.texts, claude),
    describeManifestChanges(upgrade.packages),
    unpackWhenNotesAreMissing(upgrade, notes),
  ])
  return { upgrade, notes, changes, manifestChanges, importLines, unpacked }
}

/**
 * Notes and guides can be a hundred pages long, and most of it is about new features and fixed bugs. A small model
 * picks out what can break something. That costs a cent or two, and the large model has little to read. The small one
 * gets the texts in parts: that is faster, and it overlooks less.
 * @param {Upgrade} upgrade
 * @param {string[]} texts  each starts with a heading that names the version
 * @param {Pick<ClaudeCode, 'shorten'>} claude
 */
export async function summarize(upgrade, texts, claude) {
  const everything = texts.join('\n\n')
  if (everything.length <= SHORT_ENOUGH) return everything
  const summaries = splitIntoParts(texts).map(part => claude.shorten(summaryPrompt(upgrade, part)))
  return (await Promise.all(summaries)).join('\n')
}

/**
 * Puts short texts together and splits long ones.
 * @param {string[]} texts
 */
function splitIntoParts(texts) {
  /** @type {string[][]} */
  const parts = []
  let room = 0 // in the last part
  for (const text of texts.flatMap(splitLongText)) {
    if (text.length >= room) {
      parts.push([])
      room = MAX_PART
    }
    parts.at(-1).push(text)
    room -= text.length
  }
  return parts.map(part => part.join('\n\n'))
}

/**
 * Splits a text that is too long for one part, in front of a heading where possible. Every piece begins with the title
 * of the text, because that names the version.
 * @param {string} text
 */
function splitLongText(text) {
  const title = text.split('\n', 1)[0].slice(0, MAX_TITLE)
  const pieces = []
  let rest = text
  while (rest.length > MAX_PART) {
    const candidates = [rest.lastIndexOf('\n#', MAX_PART), rest.lastIndexOf('\n', MAX_PART)]
    const end = candidates.find(position => position > MAX_PART / 2) ?? MAX_PART
    pieces.push(rest.slice(0, end))
    rest = `${title} (continued)\n${rest.slice(end)}`
  }
  return [...pieces, rest]
}

/**
 * Gets the files of both versions, so that Claude can compare them when nobody wrote down what changed.
 * @param {Upgrade} upgrade
 * @param {CollectedNotes} notes
 */
async function unpackWhenNotesAreMissing(upgrade, notes) {
  if (notes.missing.length === 0) return null
  try {
    return await unpackBothVersions(upgrade.packages)
  } catch (error) {
    if (notes.texts.length > 0) return null // Claude can still check the other releases
    const reason = notes.problem ? ` (${notes.problem})` : ''
    throw new Error(`no release notes found${reason}, and ${error.message}`)
  }
}
