// What the user sees. The report goes to stdout, progress messages go to stderr.

import { compareVersions, formatVersion, isBreakingUpgrade } from './versions.mjs'

/** @typedef {import('./dependencies.mjs').Dependency} Dependency */
/** @typedef {import('./dependencies.mjs').Lookup} Lookup */
/** @typedef {import('./dependencies.mjs').Upgrade} Upgrade */
/** @typedef {import('./main.mjs').Result} Result */
/** @typedef {import('./main.mjs').TogetherResult} TogetherResult */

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
 * @param {string[]} askedFor  the packages that the user named; an empty list means all dependencies
 */
export function printUpgrades(upgrades, lookups, askedFor) {
  for (const { name, skipped, failed } of lookups) {
    if (skipped) printProgress(`Skipped ${name}: ${skipped}`)
    if (failed) printProgress(`Could not look up ${name}: ${failed}`)
  }

  const compared = lookups.flatMap(lookup => lookup.found ?? [])
  if (askedFor.length > 0) {
    const notBreaking = compared.filter(({ current, latest }) => !isBreakingUpgrade(current, latest))
    for (const dependency of notBreaking) print(`${describeDependency(dependency)}: not a breaking upgrade`)
  }

  if (upgrades.length > 0) {
    printProgress(`${count(upgrades.length, 'breaking upgrade')}: ${upgrades.map(describeUpgrade).join('; ')}`)
  } else {
    print(`No breaking upgrades (${compared.length} of ${count(lookups.length, 'package')} compared with npm).`)
  }
}

/** @param {Upgrade} upgrade */
export function printClaudeStarts(upgrade) {
  printProgress(`${describeUpgrade(upgrade)}: Claude is checking the code…`)
}

/**
 * Prints what was found for one upgrade.
 * @param {Result} result
 */
export function printResult({ upgrade, notes, importLines, comparedFiles, answer, notChecked }) {
  print(`\n${describeUpgrade(upgrade)}`)
  if (notChecked || !notes) {
    print(`  Not checked: ${notChecked}`)
    return
  }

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
  for (const { file, line, symbol, change, fix } of places) {
    print(`\n  ${file}:${line}  ${symbol}`)
    print(`    ${indentLines(change, 4)}`)
    print(`    Fix: ${indentLines(fix, 9)}`)
  }

  if (remarks.length > 0) {
    print('\n  Also:')
    for (const remark of remarks) print(`  - ${indentLines(withoutBullet(remark), 4)}`)
  }

  if (leftOut > 0) print(`\n  Left out ${count(leftOut, 'place')} that Claude named but the project does not have.`)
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
    const neededBy = joinWords(node.neededBy.map(({ name, latest }) => `${name} ${formatVersion(latest)}`))
    print(`  The new versions need Node ${formatVersion(node.version)} or newer (${neededBy}).`)
  }
  for (const { dependency, needs, newestFitting } of conflicts) {
    print(`\n  ${dependency.name} ${formatVersion(dependency.latest)} does not fit to the others:`)
    for (const { by, range } of needs) print(`  - ${by.name} ${formatVersion(by.latest)} needs ${range}`)
    if (newestFitting) print(`    The newest version that fits is ${formatVersion(newestFitting)}.`)
  }
  if (answer && answer.places.length > 0) print(`\n  ${count(answer.places.length, 'more place')} to change:`)
  if (answer) printAnswer(answer)
  if (notChecked) print(`  Not checked by Claude: ${notChecked}`)
}

/**
 * Prints the last lines of the report: how much there is to do, and what is still unknown.
 * @param {Result[]} results
 * @param {TogetherResult} together
 */
export function printSummary(results, together) {
  const places = [...results, together].flatMap(({ answer }) => answer?.places ?? [])
  const differentPlaces = new Set(places.map(({ file, line }) => `${file}:${line}`)) // Two upgrades can affect one line
  const conflicts = together.conflicts.map(({ dependency }) => dependency.name)
  print(`\n${count(differentPlaces.size, 'place')} to change.`)
  if (conflicts.length > 0) print(`Cannot be upgraded to the latest version yet: ${conflicts.join(', ')}.`)

  const notChecked = results.filter(result => result.notChecked).map(result => describeUpgrade(result.upgrade))
  if (notChecked.length > 0) print(`Not checked: ${notChecked.join('; ')}.`)
}

/** "react 18.2.0 → 19.3.1, react-dom 18.2.0 → 19.3.1" */
function describeUpgrade(upgrade) {
  return upgrade.packages.map(describeDependency).join(', ')
}

function describeDependency({ name, current, latest }) {
  if (compareVersions(current, latest) === 0) return `${name} ${formatVersion(current)}`
  return `${name} ${formatVersion(current)} → ${formatVersion(latest)}`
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
