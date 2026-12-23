// Finds the lines of the project that import a package. Claude gets them as a starting point for its own search.

import { execFile } from 'node:child_process'
import { readdir, readFile } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { promisify } from 'node:util'
import { mapWithLimit } from './concurrency.mjs'

const run = promisify(execFile)

const CODE_FILE = /\.([cm]?[jt]sx?|vue|svelte|astro)$/
const SKIPPED_FOLDERS = new Set(['node_modules', 'dist', 'build', 'coverage', 'out'])
const MAX_FILE_LENGTH = 1_000_000 // characters; a longer file is almost certainly generated
const MAX_LINE_LENGTH = 200
const FILES_AT_ONCE = 32

/**
 * A code file of the project.
 * @typedef {object} SourceFile
 * @property {string} path  relative to the project folder
 * @property {string[]} lines
 */

/**
 * Reads all code files of the project.
 * @param {string} projectDir
 * @returns {Promise<SourceFile[]>}
 */
export async function readSourceFiles(projectDir) {
  const paths = (await listFilesWithGit(projectDir)) ?? (await listFiles(projectDir, projectDir))
  return mapWithLimit(paths.filter(isCodeFile), FILES_AT_ONCE, async path => {
    // git also lists files that are deleted but not committed yet
    const text = await readFile(join(projectDir, path), 'utf8').catch(() => '')
    return { path, lines: text.length > MAX_FILE_LENGTH ? [] : text.split('\n') }
  })
}

/** @param {string} path */
function isCodeFile(path) {
  const isInSkippedFolder = path.split('/').some(folder => SKIPPED_FOLDERS.has(folder))
  return CODE_FILE.test(path) && !isInSkippedFolder
}

/**
 * All files that git tracks or would track, so everything in .gitignore is left out. Null outside a git repository.
 * @param {string} projectDir
 * @returns {Promise<string[] | null>}
 */
async function listFilesWithGit(projectDir) {
  try {
    const options = { cwd: projectDir, maxBuffer: 256 * 1024 * 1024 }
    const { stdout } = await run('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], options)
    return stdout.split('\0').filter(path => path !== '')
  } catch {
    return null
  }
}

/**
 * All files in a folder and the folders inside it, without hidden and skipped ones.
 * @param {string} folder
 * @param {string} projectDir
 * @returns {Promise<string[]>} paths relative to the project folder
 */
async function listFiles(folder, projectDir) {
  const paths = []
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || SKIPPED_FOLDERS.has(entry.name)) continue
    const path = join(folder, entry.name)
    if (entry.isDirectory()) paths.push(...(await listFiles(path, projectDir)))
    else paths.push(relative(projectDir, path))
  }
  return paths
}

/**
 * The lines that name one of the packages as a module: import, require, import(), re-exports and subpaths like
 * "react-dom/client".
 * @param {SourceFile[]} sourceFiles
 * @param {string[]} packageNames
 * @returns {string[]} for example "src/main.jsx:2: import ReactDOM from 'react-dom'"
 */
export function findImportLines(sourceFiles, packageNames) {
  const names = packageNames.map(escapeForRegExp).join('|')
  const quotedModule = new RegExp(`(['"\`])(?:${names})(?:/[^'"\`\\s]*)?\\1`)

  const found = []
  for (const { path, lines } of sourceFiles) {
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
