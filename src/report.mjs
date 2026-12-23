// Step 4: what the user sees. The report goes to stdout, progress messages go to stderr.

import { compareVersions, formatVersion, isBreakingUpgrade } from './versions.mjs'

/** @typedef {import('./dependencies.mjs').Dependency} Dependency */
/** @typedef {import('./dependencies.mjs').Lookup} Lookup */
/** @typedef {import('./dependencies.mjs').Upgrade} Upgrade */
/** @typedef {import('./main.mjs').Result} Result */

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
export function printResult({ upgrade, notes, importLines, answer, notChecked }) {
  print(`\n${describeUpgrade(upgrade)}`)
  if (notChecked || !notes) {
    print(`  Not checked: ${notChecked}`)
    return
  }

  const source = `the release notes of ${count(notes.versions.length, 'version')}`
  if (answer) printAnswer(answer, source)
  else print(`  Found ${source} and ${count(importLines.length, 'line')} with an import.`)

  if (notes.missing.length > 0) {
    const reason = notes.problem ? ` (${notes.problem})` : ''
    print(`\n  Careful: no release notes were found for ${notes.missing.map(formatVersion).join(', ')}${reason}.`)
  }
}

function printAnswer({ places, remarks, leftOut }, source) {
  if (places.length === 0) print(`  Nothing to change (checked against ${source}).`)
  else print(`  ${count(places.length, 'place')} to change (checked against ${source}):`)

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
 * Prints the last lines of the report: how much there is to do, and what is still unknown.
 * @param {Result[]} results
 */
export function printSummary(results) {
  const placeCount = results.reduce((sum, { answer }) => sum + (answer ? answer.places.length : 0), 0)
  print(`\n${count(placeCount, 'place')} to change.`)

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
