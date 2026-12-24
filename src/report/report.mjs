// What the report says. How it looks is up to terminal.mjs and markdown.mjs.

import { isSnapshot } from '../project/source-files.mjs'
import { compareVersions, formatVersion } from '../upgrades/versions.mjs'

/** @typedef {import('../check/check.mjs').Result} Result */
/** @typedef {import('../check/check.mjs').TogetherResult} TogetherResult */
/** @typedef {import('../tools/claude.mjs').Answer} Answer */
/** @typedef {import('../tools/claude.mjs').Place} Place */
/** @typedef {import('../tools/claude.mjs').Remark} Remark */
/** @typedef {import('../trial/repair.mjs').ChangedPlace} ChangedPlace */
/** @typedef {import('../trial/trial.mjs').TrialResult} TrialResult */
/** @typedef {import('../upgrades/dependencies.mjs').Dependency} Dependency */
/** @typedef {import('../upgrades/dependencies.mjs').Lookup} Lookup */
/** @typedef {import('../upgrades/fitting-versions.mjs').HeldBack} HeldBack */
/** @typedef {import('../upgrades/upgrades.mjs').Upgrade} Upgrade */

/**
 * The report is a list of blocks. Every heading begins a new section.
 * @typedef {{ type: 'heading', text: string }} Heading
 * @typedef {{ type: 'text', lines: string[] }} Text
 * @typedef {{ type: 'list', title: string, items: string[] }} List
 * @typedef {{ type: 'place', place: Place | ChangedPlace }} PlaceToChange
 * @typedef {{ type: 'output', title: string, output: string }} Output  what a command has printed
 * @typedef {Heading | Text | List | PlaceToChange | Output} Block
 */

const LAST_LINES = 20 // The end of an output usually says what is wrong
const MAX_FILE_NAMES = 10 // in one sentence

/** @returns {Heading} */
const heading = text => ({ type: 'heading', text })
/** @returns {Text} */
const text = (...lines) => ({ type: 'text', lines })
/** @returns {List} */
const list = (title, items) => ({ type: 'list', title, items })

export const NO_BREAKING_UPGRADES = 'No breaking upgrades'

/**
 * The whole report when there is no breaking upgrade.
 * @param {Lookup[]} lookups
 * @returns {Block[]}
 */
export function describeNothingToCheck(lookups) {
  const failed = namesOfFailed(lookups)
  return [heading(NO_BREAKING_UPGRADES), ...(failed.length > 0 ? [text(`Not checked: ${failed.join('; ')}.`)] : [])]
}

/**
 * The packages that npm gave no answer about: "vite (registry.npmjs.org answered HTTP 503)"
 * @param {Lookup[]} lookups
 */
function namesOfFailed(lookups) {
  return lookups.filter(({ failed }) => failed).map(({ name, failed }) => `${name} (${failed})`)
}

/**
 * Names the packages that do not get their latest version, and why.
 * @param {HeldBack[]} heldBack
 * @returns {Block[]}
 */
export function describeHeldBack(heldBack) {
  if (heldBack.length === 0) return []
  const items = heldBack.map(({ dependency, latest, reasons }) => {
    const why = reasons.map(({ by, dependency: needed, range }) =>
      by.name === dependency.name ? `it needs ${needed.name} ${range}` : `${nameWithTarget(by)} needs ${range}`,
    )
    return describeOlderVersion(dependency, latest, joinWords(why))
  })
  return [heading('Not the latest version, because it does not fit the others'), list('', items)]
}

/**
 * "typescript 6.0.3 instead of 7.1.2: ts-jest 29.4.15 needs >=4.3 <7"
 * @param {Dependency} dependency  with the older version
 * @param {import('../upgrades/versions.mjs').Version} latest
 * @param {string} reason
 */
function describeOlderVersion(dependency, latest, reason) {
  return `${nameWithTarget(dependency)} instead of ${formatVersion(latest)}: ${reason}`
}

/**
 * Says what was found for one upgrade.
 * @param {Result} result
 * @returns {Block[]}
 */
export function describeResult({ upgrade, notes, importLines, briefing, answer, notChecked }) {
  const title = heading(describeUpgrade(upgrade))
  if (notChecked || !notes) return [title, text(`Not checked: ${notChecked}`)]

  const comparedFiles = Boolean(briefing?.unpacked)
  const guides = notes.guides.filter(guide => guide.text !== null)
  const sources = [
    ...(notes.versions.length > 0 ? [`the release notes of ${count(notes.versions.length, 'version')}`] : []),
    ...(guides.length > 0 ? [count(guides.length, 'migration guide')] : []),
    ...(comparedFiles ? ['the files of both versions'] : []),
  ]
  const gaps = describeGaps(notes, comparedFiles)
  if (!answer) {
    const found = joinWords([...sources, `${count(importLines.length, 'line')} with an import`])
    return [title, text(`Found ${found}.`), ...gaps]
  }

  const checked = `(checked against ${joinWords(sources)})`
  const outcome =
    answer.places.length === 0
      ? `Nothing to change ${checked}.`
      : `${count(answer.places.length, 'place')} to change ${checked}:`
  return [title, text(outcome), ...describeAnswer(answer), ...gaps]
}

/**
 * Names what Claude could not know.
 * @returns {Block[]}
 */
function describeGaps({ missing, guides, problem }, comparedFiles) {
  const blocks = []
  const reason = problem ? ` (${problem})` : ''
  if (missing.length > 0) {
    const instead = comparedFiles ? ', so Claude compared the files of both versions' : ''
    blocks.push(
      text(`Careful: no release notes were found for ${missing.map(formatVersion).join(', ')}${reason}${instead}.`),
    )
  } else if (problem) {
    blocks.push(text(`Careful: there may be migration guides that were not found${reason}.`))
  }
  const unreadable = guides.filter(guide => guide.text === null)
  const warnings = unreadable.map(
    ({ release, address }) => `Careful: this page about ${formatVersion(release)} could not be read: ${address}`,
  )
  return [...blocks, ...warnings.map(warning => text(warning))]
}

/**
 * @param {Answer} answer
 * @returns {Block[]}
 */
function describeAnswer({ places, remarks, leftOut }) {
  const blocks = [...places.map(placeToChange), ...describeRemarks(remarks)]
  if (leftOut.length === 0) return blocks
  return [
    ...blocks,
    text(`Left out ${count(leftOut.length, 'place')} that Claude named but the project does not have.`),
  ]
}

/**
 * @param {Place | ChangedPlace} place
 * @returns {PlaceToChange}
 */
function placeToChange(place) {
  return { type: 'place', place }
}

/**
 * @param {Remark[]} remarks
 * @returns {Block[]}
 */
function describeRemarks(remarks) {
  if (remarks.length === 0) return []
  const withoutBullet = remark => remark.text.replace(/^\s*[-*•]\s+/, '') // Claude sometimes writes a list item
  return [list('Also:', remarks.map(withoutBullet))]
}

/**
 * Says what only shows when everything is upgraded together.
 * @param {TogetherResult} together
 * @returns {Block[]}
 */
export function describeTogether({ node, missingPeers, conflicts, answer, notChecked }) {
  /** @type {Block[]} */
  const blocks = []
  if (node) {
    const neededBy = joinWords(node.neededBy.map(nameWithTarget))
    blocks.push(text(`The new versions need Node ${formatVersion(node.version)} or newer (${neededBy}).`))
  }
  if (missingPeers.length > 0) {
    const items = missingPeers.map(({ by, name, range }) => `${name} ${range}, for ${nameWithTarget(by)}`)
    blocks.push(list('Add these packages too, because Yarn does not install them on its own:', items))
  }
  for (const { dependency, needs, newestFitting } of conflicts) {
    const advice = newestFitting ? ` (the newest version that fits is ${formatVersion(newestFitting)})` : ''
    blocks.push(
      list(
        `${nameWithTarget(dependency)} does not fit the others${advice}:`,
        needs.map(({ by, range }) => `${nameWithTarget(by)} needs ${range}`),
      ),
    )
  }
  if (answer && answer.places.length > 0) blocks.push(text(`${count(answer.places.length, 'more place')} to change:`))
  if (answer) blocks.push(...describeAnswer(answer))
  if (notChecked) blocks.push(text(`Not checked by Claude: ${notChecked}`))
  if (answer && blocks.length === 0) blocks.push(text('Nothing else to change.'))
  return blocks.length > 0 ? [heading('All upgrades together'), ...blocks] : []
}

/**
 * Says what came out of the upgrade in the copy of the project.
 * @param {TrialResult} trial
 * @returns {Block[]}
 */
export function describeTrial(trial) {
  const { after, places, remarks, setBack, silencedChecks, changedFiles, changedByScripts, problem } = trial
  const names = results => joinWords(results.map(({ script }) => script.name))
  const passing = after.filter(({ hasPassed }) => hasPassed)
  const failingAsBefore = after.filter(({ hasPassed, hasNewProblem }) => !hasPassed && !hasNewProblem)
  const failing = after.filter(({ hasNewProblem }) => hasNewProblem)

  const facts = [
    changedFiles.length > 0 && `${count(changedFiles.length, 'file')} changed.`,
    changedByScripts.length > 0 &&
      `The scripts of the project changed ${changedByScripts.length} of them, like a linter that repairs code: ${listSome(changedByScripts)}.`,
    after.length === 0 && 'Nothing has checked the result, because no script of the project could.',
    passing.length > 0 && `Passes with the new versions: ${names(passing)}.`,
    failingAsBefore.length > 0 && `Fails in the same way as before the upgrade: ${names(failingAsBefore)}.`,
  ].filter(Boolean)
  /** @type {Block[]} */
  const blocks = [heading('The upgrade in a copy of the project')]
  if (problem) blocks.push({ type: 'output', title: 'Not finished:', output: problem })
  if (facts.length > 0) blocks.push(text(...facts))
  for (const { script, failedBefore, output } of failing) {
    const how = failedBefore ? 'Fails in another way than before the upgrade' : 'Fails with the new versions'
    const end = output.split('\n').slice(-LAST_LINES).join('\n')
    blocks.push({ type: 'output', title: `${how}: ${script.name}`, output: end })
  }
  if (setBack.length > 0) {
    const items = setBack.map(({ dependency, latest, reason }) => describeOlderVersion(dependency, latest, reason))
    blocks.push(list('Not the latest version, because the project does not work with it yet:', items))
  }
  if (places.length > 0) blocks.push(text(`${count(places.length, 'more place')} had to change:`))
  blocks.push(...places.map(placeToChange), ...describeRemarks(remarks))
  const snapshots = changedFiles.filter(isSnapshot)
  if (snapshots.length > 0) {
    blocks.push(list('Look at these snapshots, because the tests compare with them from now on:', snapshots))
  }
  if (silencedChecks.length > 0) {
    blocks.push(list('Look at these changes, because they switch off a check:', silencedChecks))
  }
  return blocks
}

/**
 * Says how much there is to do, and what is still unknown.
 * @param {Lookup[]} lookups
 * @param {HeldBack[]} heldBack
 * @param {Result[]} results
 * @param {TogetherResult} together
 * @param {TrialResult | null} trial  null when the upgrade was not tried
 * @returns {Block[]}
 */
export function describeSummary(lookups, heldBack, results, together, trial) {
  const places = [...results, together].flatMap(({ answer }) => answer?.places ?? []).concat(trial?.places ?? [])
  const differentPlaces = new Set(places.map(({ file, line }) => `${file}:${line}`)) // Two upgrades can affect one line
  const notChecked = [
    ...results.filter(result => result.notChecked).map(({ upgrade }) => describeUpgrade(upgrade)),
    ...(together.notChecked ? ['all upgrades together'] : []),
    ...namesOfFailed(lookups),
  ]
  const failing = trial?.after.filter(({ hasNewProblem }) => hasNewProblem) ?? []
  const older = [...heldBack, ...(trial?.setBack ?? [])]
  const namesIn = items => items.map(({ dependency }) => dependency.name).join(', ')
  const lines = [
    older.length > 0 && `Cannot be upgraded to the latest version yet: ${namesIn(older)}.`,
    together.missingPeers.length > 0 && `Has to be added: ${together.missingPeers.map(({ name }) => name).join(', ')}.`,
    together.conflicts.length > 0 && `Does not fit the others: ${namesIn(together.conflicts)}.`,
    notChecked.length > 0 && `Not checked: ${notChecked.join('; ')}.`,
    failing.length > 0 && `Fails with the new versions: ${failing.map(({ script }) => script.name).join(', ')}.`,
  ].filter(Boolean)

  const outcome = trial?.branch ? 'had to change' : 'to change'
  /** @type {Block[]} */
  const blocks = [heading(`${count(differentPlaces.size, 'place')} ${outcome}`)]
  if (lines.length > 0) blocks.push(text(...lines))
  if (trial?.branch) {
    blocks.push(
      text(
        `The upgrade is in the new branch ${trial.branch}: one commit with the new versions, one with the code.`,
        `See what has changed in the code: git show ${trial.branch}`,
      ),
    )
  }
  return blocks
}

/**
 * "react 18.2.0 → 19.3.1, react-dom 18.2.0 → 19.3.1"
 * @param {Upgrade} upgrade
 */
export function describeUpgrade(upgrade) {
  return upgrade.packages.map(describeDependency).join(', ')
}

/** @param {Dependency} dependency */
export function describeDependency({ name, current, target }) {
  if (compareVersions(current, target) === 0) return `${name} ${formatVersion(current)}`
  return `${name} ${formatVersion(current)} → ${formatVersion(target)}`
}

/**
 * "react 19.3.1"
 * @param {Dependency} dependency
 */
function nameWithTarget({ name, target }) {
  return `${name} ${formatVersion(target)}`
}

/**
 * "1 place", "2 places"
 * @param {number} number
 * @param {string} word
 */
export function count(number, word) {
  return `${number} ${word}${number === 1 ? '' : 's'}`
}

/**
 * "a.js, b.js and 7 more"
 * @param {string[]} files
 */
function listSome(files) {
  if (files.length <= MAX_FILE_NAMES) return joinWords(files)
  return joinWords([...files.slice(0, MAX_FILE_NAMES), `${files.length - MAX_FILE_NAMES} more`])
}

/**
 * ["a", "b", "c"] → "a, b and c"
 * @param {string[]} words
 */
function joinWords(words) {
  return words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`
}
