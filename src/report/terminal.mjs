// What the user sees in the terminal. The report goes to stdout, progress messages go to stderr.

import { isBreakingUpgrade } from '../upgrades/versions.mjs'
import { count, describeDependency, describeUpgrade } from './report.mjs'

/** @typedef {import('../upgrades/dependencies.mjs').Lookup} Lookup */
/** @typedef {import('../upgrades/upgrades.mjs').Upgrade} Upgrade */
/** @typedef {import('./report.mjs').Block} Block */
/** @typedef {import('./report.mjs').PlaceToChange} PlaceToChange */

/** @param {string} text */
export function print(text) {
  console.log(printable(text))
}

/** @param {string} text */
export function printProgress(text) {
  console.error(printable(text))
}

/**
 * Prints a part of the report: headings on the left, and everything else a bit to the right below them.
 * @param {Block[]} blocks
 */
export function printReport(blocks) {
  blocks.forEach((block, index) => {
    if (block.type === 'heading') {
      print(`\n${block.text}`)
    } else {
      const isUnderHeading = blocks[index - 1]?.type === 'heading'
      print(`${isUnderHeading ? '' : '\n'}  ${indentLines(toText(block), 2)}`)
    }
  })
}

/** @param {Exclude<Block, import('./report.mjs').Heading>} block */
function toText(block) {
  switch (block.type) {
    case 'text':
      return block.lines.join('\n')
    case 'list':
      return [block.title, ...block.items.map(item => `- ${indentLines(item, 2)}`)].filter(Boolean).join('\n')
    case 'place':
      return placeToText(block)
    case 'output':
      return `${block.title}\n  ${indentLines(block.output, 2)}`
  }
}

/** @param {PlaceToChange} block */
function placeToText({ place }) {
  const { file, line, symbol, change, fix } = place
  const isNewFile = 'isNewFile' in place && place.isNewFile
  return [
    `${isNewFile ? `${file} (new file)` : `${file}:${line}`}  ${symbol}`,
    `  ${indentLines(change, 2)}`,
    `  Fix: ${indentLines(fix, 7)}`,
  ].join('\n')
}

/**
 * Tells which upgrades will be checked, and which dependencies will not and why.
 * @param {Upgrade[]} upgrades
 * @param {Lookup[]} lookups
 * @param {import('../options.mjs').Options} options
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
 * Tells how a script of the project has ended.
 * @param {import('../trial/scripts.mjs').ScriptResult} result
 */
export function printScript({ script, hasPassed, hasUsedFixer, seconds }) {
  const help = hasUsedFixer ? ` after ${script.fixer.join(' ')}` : ''
  printProgress(`  ${script.name} ${hasPassed ? 'passes' : 'fails'}${help} (${count(Math.ceil(seconds), 'second')})`)
}

/** @param {import('../tools/claude.mjs').ClaudeCode} claude */
export function printCost({ cost, knownAnswers }) {
  if (cost > 0) printProgress(`Claude: $${cost.toFixed(2)} at API prices. A subscription covers it.`)
  if (knownAnswers > 0) {
    const answers = `${count(knownAnswers, 'answer')} from an earlier run`
    printProgress(`Used ${answers} of Claude, because the questions were the same. --ask-again gets new ones.`)
  }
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
