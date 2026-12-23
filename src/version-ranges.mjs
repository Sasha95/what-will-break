// Version ranges, as package.json has them: "^18.2.0", ">=16 <19", "1.x", "^8.57.0 || ^9.0.0".
//
// A range becomes a list of spans, one for each part between "||". A version fits when it is in one of the spans.

import { compareVersions } from './versions.mjs'

/** @typedef {import('./versions.mjs').Version} Version */

/**
 * The versions from `from` up to, but not including, `below`. Null means that there is no limit on that side.
 * @typedef {object} Span
 * @property {Version | null} from
 * @property {Version | null} below
 */

/**
 * Whether a text is a range (or a version): "^18.2.0" and "18" are, a tag like "latest" is not.
 * @param {string} text
 */
export function isRange(text) {
  return readRange(text) !== null
}

/**
 * Whether a range allows a version. A range that cannot be read allows every version, so that a spelling we do not
 * know never looks like a problem.
 * @param {string} range
 * @param {Version} version
 */
export function allows(range, version) {
  const spans = readRange(range)
  if (!spans) return true
  return spans.some(({ from, below }) => {
    const isOldEnough = below === null || compareVersions(version, below) < 0
    const isNewEnough = from === null || compareVersions(version, from) >= 0
    return isOldEnough && isNewEnough
  })
}

/**
 * The lowest version that a range from package.json allows:
 * "^18.2.0" → 18.2.0, "18.x" → 18.0.0, "^19.0.0 || ^18.1.0" → 18.1.0.
 * Null when the range does not say: "latest", "*", "<19".
 * @param {string} range
 * @returns {Version | null}
 */
export function lowestAllowedVersion(range) {
  return lowerLimits(range).sort(compareVersions)[0] ?? null
}

/**
 * The lowest version that fits into all ranges, or null when there is none. It has to be the lower limit of one of
 * them: anything lower would not fit into that range, and anything higher would not be the lowest.
 * @param {string[]} ranges
 * @returns {Version | null}
 */
export function lowestVersionForAll(ranges) {
  const candidates = ranges.flatMap(lowerLimits).sort(compareVersions)
  return candidates.find(version => ranges.every(range => allows(range, version))) ?? null
}

/**
 * Where the spans of a range begin: "^20.19.0 || >=22.12.0" → 20.19.0 and 22.12.0
 * @param {string} range
 * @returns {Version[]}
 */
export function lowerLimits(range) {
  const spans = readRange(range) ?? []
  return spans.map(span => span.from).filter(version => version !== null)
}

// One version in a range, with the operator in front of it: "^18.2.0", ">= 16", "<19", "1.x", "*"
const COMPARATOR = /(<=?|>=?|[\^~=])?\s*v?(\d+|[x*])(?:\.(\d+|[x*]))?(?:\.(\d+|[x*]))?(?:[-+][\w.+-]+)?/gi
const HYPHEN_RANGE = /^\s*(\S+)\s+-\s+(\S+)\s*$/ // "1.2.3 - 2.3.4"

/**
 * @param {string} range
 * @returns {Span[] | null} null when it is not a range: "latest", "workspace:*"
 */
function readRange(range) {
  const spans = range.split('||').map(part => {
    const comparators = part.replace(HYPHEN_RANGE, '>=$1 <=$2')
    const isUnreadable = comparators.replace(COMPARATOR, '').trim() !== ''
    return isUnreadable ? null : overlap([...comparators.matchAll(COMPARATOR)].map(toSpan))
  })
  return spans.includes(null) ? null : spans
}

/** The versions that are in all spans: ">=16" and "<19" → from 16.0.0 to below 19.0.0 */
function overlap(spans) {
  const lowerLimits = spans.map(span => span.from).filter(version => version !== null)
  const upperLimits = spans.map(span => span.below).filter(version => version !== null)
  return {
    from: lowerLimits.sort(compareVersions).at(-1) ?? null,
    below: upperLimits.sort(compareVersions)[0] ?? null,
  }
}

/**
 * @param {RegExpMatchArray} comparator  a match of COMPARATOR
 * @returns {Span}
 */
function toSpan([, operator, ...parts]) {
  const wildcard = parts.findIndex(part => part === undefined || /[x*]/i.test(part))
  const numbers = (wildcard === -1 ? parts : parts.slice(0, wildcard)).map(Number) // "1.2.x" → [1, 2]
  if (numbers.length === 0) return { from: null, below: null }

  const version = [...numbers, 0, 0].slice(0, 3)
  if (operator === '>=') return { from: version, below: null }
  if (operator === '>') return { from: next(numbers), below: null }
  if (operator === '<') return { from: null, below: version }
  if (operator === '<=') return { from: null, below: next(numbers) }
  if (operator === '~') return { from: version, below: next(numbers.slice(0, 2)) }
  if (operator === '^') return { from: version, below: next(upToFirstNonZero(numbers)) }
  return { from: version, below: next(numbers) } // "1.2" stands for all of 1.2.x
}

/** The first version after all that start with these numbers: [1, 2] → 1.3.0, [1] → 2.0.0 */
function next(numbers) {
  const higher = [...numbers.slice(0, -1), numbers.at(-1) + 1]
  return [...higher, 0, 0].slice(0, 3)
}

/** The numbers that "^" keeps as they are: [18, 2, 0] → [18], [0, 3, 1] → [0, 3] */
function upToFirstNonZero(numbers) {
  const index = numbers.findIndex(number => number > 0)
  return index === -1 ? numbers : numbers.slice(0, index + 1)
}
