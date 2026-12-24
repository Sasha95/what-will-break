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

const SHORT_ENOUGH = 6_000 // characters

/**
 * @param {Upgrade} upgrade
 * @param {CollectedNotes} notes
 * @param {string[]} importLines
 * @param {ClaudeCode} claude
 * @returns {Promise<Briefing>}
 */
export async function writeBriefing(upgrade, notes, importLines, claude) {
  const [changes, manifestChanges, unpacked] = await Promise.all([
    summarize(upgrade, notes, claude),
    describeManifestChanges(upgrade.packages),
    unpackWhenNotesAreMissing(upgrade, notes),
  ])
  return { upgrade, notes, changes, manifestChanges, importLines, unpacked }
}

/**
 * Notes and guides can be a hundred pages long, and most of it is about new features and fixed bugs. A small model
 * picks out what can break something. That costs less than a cent, and the large model has little to read.
 * @param {Upgrade} upgrade
 * @param {CollectedNotes} notes
 * @param {ClaudeCode} claude
 */
async function summarize(upgrade, notes, claude) {
  const everything = [notes.guidesText, notes.text].filter(text => text !== '').join('\n\n')
  return everything.length <= SHORT_ENOUGH ? everything : claude.shorten(summaryPrompt(upgrade, notes))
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
    const hasSomething = notes.text !== '' || notes.guidesText !== ''
    if (hasSomething) return null // Claude can still check the other releases
    const reason = notes.problem ? ` (${notes.problem})` : ''
    throw new Error(`no release notes found${reason}, and ${error.message}`)
  }
}
