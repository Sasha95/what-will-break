// The report as Markdown, for example for a comment on GitHub.
//
// Parts of it were written by strangers: release notes, by way of Claude. So these texts must not become HTML, links or
// pictures, and must not notify anybody.

import { git } from '../tools/git.mjs'

/** @typedef {import('./report.mjs').Block} Block */
/** @typedef {import('./report.mjs').PlaceToChange} PlaceToChange */

/**
 * @param {Block[]} blocks
 * @param {string | null} address  where the files of the project are on the web; null when the places get no links
 * @returns {string}
 */
export function toMarkdown(blocks, address) {
  return blocks.map((block, index) => `${toText(block, index === 0, address)}\n`).join('\n')
}

/**
 * @param {Block} block
 * @param {boolean} isFirst
 * @param {string | null} address
 */
function toText(block, isFirst, address) {
  switch (block.type) {
    case 'heading':
      return `${isFirst ? '##' : '###'} ${escape(block.text)}`
    case 'text':
      return block.lines.map(escape).join('\\\n') // The backslash keeps the line break
    case 'list':
      return [escape(block.title), block.items.map(item => `- ${escape(item)}`).join('\n')].filter(Boolean).join('\n\n')
    case 'place':
      return placeToText(block, address)
    case 'output':
      return `${escape(block.title)}\n\n${codeBlock(block.output)}`
  }
}

/**
 * @param {PlaceToChange} block
 * @param {string | null} address
 */
function placeToText({ place }, address) {
  const { file, line, symbol, change, fix } = place
  const isNewFile = 'isNewFile' in place && place.isNewFile
  const position = code(isNewFile ? file : `${file}:${line}`)
  const hasLink = address !== null && !isNewFile
  const where = hasLink ? `[${position}](${address}${encodePath(file)}#L${line})` : position
  const what = `- ${where}${isNewFile ? ' (new file)' : ''} ${code(symbol)}: ${escape(change)}`

  const isSentence = fix.trim().endsWith('.')
  const isOneLine = !fix.trim().includes('\n')
  if (isSentence) return `${what} **Fix:** ${escape(fix)}`
  if (isOneLine) return `${what} **Fix:** ${code(fix)}`
  const language = file.match(/\.(\w+)$/)?.[1] ?? ''
  return `${what}\n\n${codeBlock(fix, language)}`.replace(/\n(?=[^\n])/g, '\n  ') // Still a part of the list item
}

/** Next.js has folders like "app/(shop)/[id]" */
function encodePath(path) {
  return encodeURI(path).replace(/[()[\]#?]/g, character => `%${character.charCodeAt(0).toString(16).toUpperCase()}`)
}

const CODE = /(`+)[^`]+\1/ // `like this`
const WEB_ADDRESS = /(?:https?:\/\/|www\.)[^\s<>"'`]*[^\s<>"'`.,:;!?()[\]{}]/
const NOTIFIES = /@(?![\w.-]+\/)|#/ // "@name" notifies a person, "#12" links to an issue. "@types/react" does neither.
const FORMATS = /[\\`*_~[\]<>&]/
const TO_REPLACE = new RegExp([CODE, WEB_ADDRESS, NOTIFIES, FORMATS].map(({ source }) => source).join('|'), 'g')

/**
 * Makes a text from outside harmless. `Code` between backticks stays code, and web addresses become code.
 * @param {string} text
 */
function escape(text) {
  return withoutLineBreaks(text).replace(TO_REPLACE, match => {
    if (match.length > 1) return match.startsWith('`') ? match : code(match)
    return NOTIFIES.test(match) ? `${match}&#8203;` : `\\${match}` // An invisible character, or a backslash
  })
}

/**
 * A text in a line, shown as code. The text itself can have backticks, so there are more of them around it.
 * @param {string} text
 */
function code(text) {
  const fence = '`'.repeat(longestFence(text) + 1)
  const padding = text.includes('`') ? ' ' : ''
  return fence + padding + withoutLineBreaks(text) + padding + fence
}

/**
 * @param {string} text
 * @param {string} [language]  for the colors
 */
function codeBlock(text, language = '') {
  const fence = '`'.repeat(Math.max(longestFence(text) + 1, 3))
  return `${fence}${language}\n${text.trimEnd()}\n${fence}`
}

/** @param {string} text */
function longestFence(text) {
  return Math.max(0, ...(text.match(/`+/g) ?? []).map(({ length }) => length))
}

/** @param {string} text */
function withoutLineBreaks(text) {
  return text.trim().replace(/\s+/g, ' ')
}

/**
 * Where GitHub shows the files of the project. Only a GitHub action knows that, so it is null everywhere else.
 * @param {string} projectDir
 */
export async function addressOnGithub(projectDir) {
  const { GITHUB_ACTIONS, GITHUB_SERVER_URL, GITHUB_REPOSITORY } = process.env
  if (!GITHUB_ACTIONS) return null
  const commit = await git(projectDir, 'rev-parse', 'HEAD')
  const folder = await git(projectDir, 'rev-parse', '--show-prefix') // '' or "packages/web/"
  return `${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY}/blob/${commit.trim()}/${encodePath(folder.trim())}`
}
