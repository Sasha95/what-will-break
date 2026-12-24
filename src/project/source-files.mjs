// The code and the settings of the project, as texts: to find the lines that import a package, and to show the project
// to Claude.

import { mapWithLimit } from '../tools/concurrency.mjs'
import { mayHoldSecrets } from '../tools/files.mjs'

/** @typedef {import('./project-files.mjs').ProjectFiles} ProjectFiles */

const CODE = /\.([cm]?[jt]sx?|vue|svelte|astro)$/
const OTHER_TEXT = /\.(css|scss|less|html|json5?|ya?ml|toml|sh|prisma|graphql)$/
const WITHOUT_EXTENSION = /(^|\/)(\.\w+(rc|ignore|version)|\.husky\/[\w-]+|Dockerfile[\w.-]*)$/
const GENERATED = /(^|\/)(package-lock|npm-shrinkwrap|pnpm-lock)\.|\.min\./
const MAX_FILE_LENGTH = 1_000_000 // characters; a longer file is almost certainly generated
const FILES_AT_ONCE = 32

/**
 * A code file or a config file of the project.
 * @typedef {object} SourceFile
 * @property {string} path  relative to the project folder
 * @property {string[]} lines
 */

/**
 * @param {ProjectFiles} files
 * @returns {Promise<SourceFile[]>}
 */
export async function readSourceFiles(files) {
  const paths = (await files.list()).filter(isSourceFile)
  const read = await mapWithLimit(paths, FILES_AT_ONCE, async path => ({ path, text: await files.read(path) }))
  return read.flatMap(({ path, text }) => {
    const isUsable = text !== null && text.length <= MAX_FILE_LENGTH // git also lists files that were just deleted
    return isUsable ? { path, lines: text.split('\n') } : []
  })
}

/** @param {string} path */
export function isCode(path) {
  return CODE.test(path)
}

/**
 * Whether a test runner has written the file, to compare with it the next time: "__snapshots__/app.test.js.snap"
 * @param {string} path
 */
export function isSnapshot(path) {
  return path.endsWith('.snap')
}

/** @param {string} path */
function isSourceFile(path) {
  const isText = isCode(path) || OTHER_TEXT.test(path) || WITHOUT_EXTENSION.test(path)
  return isText && !GENERATED.test(path) && !mayHoldSecrets(path)
}

// ---- Lines that import a package ----

const MAX_LINE_LENGTH = 200

/**
 * The lines of code that name one of the packages as a module: import, require, import(), re-exports and subpaths like
 * "react-dom/client".
 * @param {SourceFile[]} sourceFiles
 * @param {string[]} packageNames
 * @returns {string[]} for example "src/main.jsx:2: import ReactDOM from 'react-dom'"
 */
export function findImportLines(sourceFiles, packageNames) {
  const names = packageNames.map(escapeForRegExp).join('|')
  const quotedModule = new RegExp(`(['"\`])(?:${names})(?:/[^'"\`\\s]*)?\\1`)

  const found = []
  for (const { path, lines } of sourceFiles.filter(file => isCode(file.path))) {
    lines.forEach((line, index) => {
      if (quotedModule.test(line)) found.push(`${path}:${index + 1}: ${line.trim().slice(0, MAX_LINE_LENGTH)}`)
    })
  }
  return found
}

/** @param {string} text */
function escapeForRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

// ---- The project as one text ----

const MAX_TEXT_LENGTH = 150_000 // characters, about 45,000 tokens
const MAX_LENGTH_PER_FILE = 30_000
const SETTINGS = /(^|\/)(package\.json|[^/]*\.config\.\w+|[tj]sconfig[^/]*|\.[^/]+|Dockerfile[^/]*)$|\.ya?ml$/

/**
 * Writes the files of the project into one text, with line numbers. In a large project not all of them fit. Then
 * settings come first, because every upgrade can affect them, and after them the files that import the packages.
 * @param {SourceFile[]} sourceFiles
 * @param {string[]} packageNames  the packages that are upgraded
 * @returns {{ text: string, leftOut: string[] }} leftOut: the paths of the files that are not in the text
 */
export function describeFiles(sourceFiles, packageNames) {
  const importing = new Set(findImportLines(sourceFiles, packageNames).map(line => line.split(':')[0]))
  const rank = ({ path }) => (SETTINGS.test(path) ? 0 : importing.has(path) ? 1 : 2)

  const included = new Set()
  let room = MAX_TEXT_LENGTH
  for (const file of sourceFiles.toSorted((a, b) => rank(a) - rank(b))) {
    const { length } = describeFile(file)
    if (length > Math.min(room, MAX_LENGTH_PER_FILE)) continue // A shorter one may still fit
    included.add(file)
    room -= length
  }
  return {
    text: sourceFiles
      .filter(file => included.has(file))
      .map(describeFile)
      .join('\n'),
    leftOut: sourceFiles.filter(file => !included.has(file)).map(({ path }) => path),
  }
}

/** @param {SourceFile} file */
function describeFile({ path, lines }) {
  const numbered = lines.map((line, index) => `${index + 1}\t${line}`)
  return `<file path="${path}">\n${numbered.join('\n')}\n</file>`
}
