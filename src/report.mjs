// What the user sees. The report goes to stdout, progress messages go to stderr.

import { compareVersions, formatVersion, isBreakingUpgrade } from './versions.mjs'

/** @typedef {import('./dependencies.mjs').Dependency} Dependency */
/** @typedef {import('./dependencies.mjs').Lookup} Lookup */
/** @typedef {import('./upgrades.mjs').Upgrade} Upgrade */
/** @typedef {import('./requirements.mjs').HeldBack} HeldBack */
/** @typedef {import('./check.mjs').Result} Result */
/** @typedef {import('./check.mjs').TogetherResult} TogetherResult */
/** @typedef {import('./trial/scripts.mjs').ScriptResult} ScriptResult */
/** @typedef {import('./trial/trial.mjs').TrialResult} TrialResult */

/** @param {string} text */
export function print(text) {
  console.log(printable(text))
}

/** @param {string} text */
export function printProgress(text) {
  console.error(printable(text))
}

/**
 * Tells which upgrades will be checked, and which dependencies will not and why.
 * @param {Upgrade[]} upgrades
 * @param {Lookup[]} lookups
 * @param {import('./options.mjs').Options} options
 */
export function printUpgrades(upgrades, lookups, { requests, since }) {
  for (const { name, skipped, failed } of lookups) {
    if (skipped) printProgress(`Skipped ${name}: ${skipped}`)
    if (failed) printProgress(`Could not look up ${name}: ${failed}`)
  }

  const compared = lookups.flatMap(lookup => lookup.found ?? [])
  if (requests.size > 0) {
    const notBreaking = compared.filter(({ current, target }) => !isBreakingUpgrade(current, target))
    for (const dependency of notBreaking) print(`${describeDependency(dependency)}: not a breaking upgrade`)
  }

  if (upgrades.length > 0) {
    printProgress(`${count(upgrades.length, 'breaking upgrade')}: ${upgrades.map(describeUpgrade).join('; ')}`)
  } else if (since) {
    print(`No breaking upgrades since ${since} (${count(compared.length, 'package')} changed).`)
  } else {
    print(`No breaking upgrades (${compared.length} of ${count(lookups.length, 'package')} compared with npm).`)
  }
}

/**
 * Names the packages that do not get their latest version, and why.
 * @param {HeldBack[]} heldBack
 */
export function printHeldBack(heldBack) {
  if (heldBack.length === 0) return
  print('\nNot the latest version, because it does not fit the others:')
  for (const { dependency, latest, reasons } of heldBack) {
    const why = reasons.map(({ by, dependency: needed, range }) =>
      by.name === dependency.name ? `it needs ${needed.name} ${range}` : `${describeTarget(by)} needs ${range}`,
    )
    print(`- ${describeTarget(dependency)} instead of ${formatVersion(latest)}: ${joinWords(why)}`)
  }
}

/**
 * Prints what was found for one upgrade.
 * @param {Result} result
 */
export function printResult({ upgrade, notes, importLines, briefing, answer, notChecked }) {
  print(`\n${describeUpgrade(upgrade)}`)
  if (notChecked || !notes) {
    print(`  Not checked: ${notChecked}`)
    return
  }
  const comparedFiles = Boolean(briefing?.unpacked)

  const guides = notes.guides.filter(guide => guide.text !== null)
  const sources = [
    ...(notes.versions.length > 0 ? [`the release notes of ${count(notes.versions.length, 'version')}`] : []),
    ...(guides.length > 0 ? [count(guides.length, 'migration guide')] : []),
    ...(comparedFiles ? ['the files of both versions'] : []),
  ]
  if (answer) {
    const checked = `(checked against ${joinWords(sources)})`
    if (answer.places.length === 0) print(`  Nothing to change ${checked}.`)
    else print(`  ${count(answer.places.length, 'place')} to change ${checked}:`)
    printAnswer(answer)
  } else {
    print(`  Found ${joinWords([...sources, `${count(importLines.length, 'line')} with an import`])}.`)
  }
  printGaps(notes, comparedFiles)
}

/** Names what Claude could not know */
function printGaps({ missing, guides, problem }, comparedFiles) {
  const reason = problem ? ` (${problem})` : ''
  if (missing.length > 0) {
    const instead = comparedFiles ? ', so Claude compared the files of both versions' : ''
    print(`\n  Careful: no release notes were found for ${missing.map(formatVersion).join(', ')}${reason}${instead}.`)
  } else if (problem) {
    print(`\n  Careful: there may be migration guides that were not found${reason}.`)
  }
  for (const { release, address, text } of guides) {
    if (text === null) print(`\n  Careful: this page about ${formatVersion(release)} could not be read: ${address}`)
  }
}

/** @param {import('./claude.mjs').Answer} answer */
function printAnswer({ places, remarks, leftOut }) {
  places.forEach(printPlace)
  printRemarks(remarks)
  if (leftOut.length > 0) {
    print(`\n  Left out ${count(leftOut.length, 'place')} that Claude named but the project does not have.`)
  }
}

/** @param {import('./trial/repair.mjs').ChangedPlace | import('./claude.mjs').Place} place */
function printPlace(place) {
  const { file, line, symbol, change, fix } = place
  const isNewFile = 'isNewFile' in place && place.isNewFile
  print(`\n  ${isNewFile ? `${file} (new file)` : `${file}:${line}`}  ${symbol}`)
  print(`    ${indentLines(change, 4)}`)
  print(`    Fix: ${indentLines(fix, 9)}`)
}

/** @param {import('./claude.mjs').Remark[]} remarks */
function printRemarks(remarks) {
  if (remarks.length === 0) return
  print('\n  Also:')
  for (const { text } of remarks) print(`  - ${indentLines(withoutBullet(text), 4)}`)
}

/**
 * Prints what only shows when everything is upgraded together.
 * @param {TogetherResult} together
 */
export function printTogether({ conflicts, node, answer, notChecked }) {
  const hasSomethingToSay = conflicts.length > 0 || node || answer || notChecked
  if (!hasSomethingToSay) return

  print('\nAll upgrades together')
  if (node) {
    const neededBy = joinWords(node.neededBy.map(describeTarget))
    print(`  The new versions need Node ${formatVersion(node.version)} or newer (${neededBy}).`)
  }
  for (const { dependency, needs, newestFitting } of conflicts) {
    print(`\n  ${describeTarget(dependency)} does not fit the others:`)
    for (const { by, range } of needs) print(`  - ${describeTarget(by)} needs ${range}`)
    if (newestFitting) print(`    The newest version that fits is ${formatVersion(newestFitting)}.`)
  }
  if (answer && answer.places.length > 0) print(`\n  ${count(answer.places.length, 'more place')} to change:`)
  if (answer) printAnswer(answer)
  if (notChecked) print(`  Not checked by Claude: ${notChecked}`)
}

/**
 * Tells how a script of the project has ended.
 * @param {ScriptResult} result
 */
export function printScript({ script, hasPassed, hasUsedFixer, seconds }) {
  const help = hasUsedFixer ? ` after ${script.fixer.join(' ')}` : ''
  printProgress(`  ${script.name} ${hasPassed ? 'passes' : 'fails'}${help} (${count(Math.ceil(seconds), 'second')})`)
}

const LAST_LINES = 20

/**
 * Prints what came out of the upgrade in the copy of the project.
 * @param {TrialResult} trial
 */
export function printTrial({ after, places, remarks, silencedChecks, changedFiles, problem }) {
  const names = results => joinWords(results.map(({ script }) => script.name))
  const passing = after.filter(({ hasPassed }) => hasPassed)
  const failingAsBefore = after.filter(({ hasPassed, hasNewProblem }) => !hasPassed && !hasNewProblem)
  const failing = after.filter(({ hasNewProblem }) => hasNewProblem)

  print('\nThe upgrade in a copy of the project')
  if (problem) print(`  Not finished: ${indentLines(problem, 4)}`)
  if (changedFiles.length > 0) print(`  ${count(changedFiles.length, 'file')} changed.`)
  if (after.length === 0) print('  Nothing has checked the result, because no script of the project could.')
  if (passing.length > 0) print(`  Passes with the new versions: ${names(passing)}.`)
  if (failingAsBefore.length > 0) print(`  Fails in the same way as before the upgrade: ${names(failingAsBefore)}.`)
  for (const { script, output } of failing) {
    print(`\n  Fails with the new versions: ${script.name}`)
    print(`    ${indentLines(output.split('\n').slice(-LAST_LINES).join('\n'), 4)}`)
  }

  if (places.length > 0) print(`\n  ${count(places.length, 'more place')} had to change:`)
  places.forEach(printPlace)
  printRemarks(remarks)
  if (silencedChecks.length > 0) {
    print('\n  Look at these changes, because they switch off a check:')
    for (const text of silencedChecks) print(`  - ${text}`)
  }
}

/**
 * Prints the last lines of the report: how much there is to do, and what is still unknown.
 * @param {Result[]} results
 * @param {TogetherResult} together
 * @param {HeldBack[]} heldBack
 * @param {TrialResult | null} trial  null when the upgrade was not tried
 */
export function printSummary(results, together, heldBack, trial) {
  const places = [...results, together].flatMap(({ answer }) => answer?.places ?? []).concat(trial?.places ?? [])
  const differentPlaces = new Set(places.map(({ file, line }) => `${file}:${line}`)) // Two upgrades can affect one line
  print(`\n${count(differentPlaces.size, 'place')} to change.`)

  const namesIn = items => items.map(({ dependency }) => dependency.name).join(', ')
  if (heldBack.length > 0) print(`Cannot be upgraded to the latest version yet: ${namesIn(heldBack)}.`)
  if (together.conflicts.length > 0) print(`Does not fit the others: ${namesIn(together.conflicts)}.`)

  const notChecked = results.filter(result => result.notChecked).map(result => describeUpgrade(result.upgrade))
  if (notChecked.length > 0) print(`Not checked: ${notChecked.join('; ')}.`)

  const failing = trial?.after.filter(({ hasNewProblem }) => hasNewProblem) ?? []
  if (failing.length > 0) print(`Fails with the new versions: ${failing.map(({ script }) => script.name).join(', ')}.`)

  if (trial?.branch) {
    print(`\nThe upgrade is in the new branch ${trial.branch}: one commit with the new versions, one with the code.`)
    print(`See what has changed in the code: git show ${trial.branch}`)
  }
}

/** @param {number} dollars */
export function printCost(dollars) {
  if (dollars > 0) printProgress(`Claude: $${dollars.toFixed(2)} at API prices. A subscription covers it.`)
}

/** "react 18.2.0 → 19.3.1, react-dom 18.2.0 → 19.3.1" */
function describeUpgrade(upgrade) {
  return upgrade.packages.map(describeDependency).join(', ')
}

function describeDependency({ name, current, target }) {
  if (compareVersions(current, target) === 0) return `${name} ${formatVersion(current)}`
  return `${name} ${formatVersion(current)} → ${formatVersion(target)}`
}

/** "react 19.3.1" */
function describeTarget({ name, target }) {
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

/** ["a", "b", "c"] → "a, b and c" */
function joinWords(words) {
  return words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`
}

/** Claude sometimes writes a remark as a list item: "- React 19 needs …" → "React 19 needs …" */
function withoutBullet(text) {
  return text.replace(/^\s*[-*•]\s+/, '')
}

/** Moves every line after the first one to the right, to where the first one starts */
function indentLines(text, spaces) {
  return text.trim().replaceAll('\n', `\n${' '.repeat(spaces)}`)
}

/**
 * Removes control characters, except for line breaks and tabs. Parts of the output are written by strangers (release
 * notes, by way of Claude), and escape sequences could change what the terminal shows.
 */
function printable(text) {
  return text.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '')
}
