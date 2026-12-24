// The files of the project: as they are now, or as they were at a commit.

import { readdir } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { readTextInside } from '../tools/files.mjs'
import { git, gitPaths } from '../tools/git.mjs'

const SKIPPED_FOLDERS = new Set(['node_modules', 'dist', 'build', 'coverage', 'out'])

/**
 * @typedef {object} ProjectFiles
 * @property {(path: string) => Promise<string | null>} read  the text of a file, null when it does not exist
 * @property {() => Promise<string[]>} list  the paths of all files, relative to the project folder
 */

/**
 * The files as they are now.
 * @param {string} projectDir
 * @returns {ProjectFiles}
 */
export function currentFiles(projectDir) {
  return {
    read: path => readTextInside(projectDir, path),
    list: async () => {
      const paths = (await listFilesWithGit(projectDir)) ?? (await listFiles(projectDir, projectDir))
      return paths.filter(path => !isInSkippedFolder(path))
    },
  }
}

/**
 * The files as they were at the point where the current state and a commit went apart. For a branch that is where it
 * began, so what others changed on the main branch since then does not count.
 * @param {string} projectDir
 * @param {string} commit  anything that git understands: "origin/main", "HEAD~1", "v1.2.0"
 * @returns {Promise<ProjectFiles>}
 */
export async function filesAtCommit(projectDir, commit) {
  const id = await git(projectDir, 'rev-parse', '--verify', '--end-of-options', `${commit}^{commit}`).catch(() => {
    throw new Error(`git does not know the commit "${commit}"`)
  })
  // A shallow clone, like the ones on CI servers, may not have the commit where both began
  const start = (await git(projectDir, 'merge-base', id.trim(), 'HEAD').catch(() => id)).trim()
  return {
    read: path => git(projectDir, 'show', `${start}:./${path}`).catch(() => null),
    list: async () => {
      const paths = await gitPaths(projectDir, 'ls-tree', '-r', '-z', '--name-only', start)
      return paths.filter(path => !isInSkippedFolder(path))
    },
  }
}

/** @param {string} path */
function isInSkippedFolder(path) {
  return path.split('/').some(folder => SKIPPED_FOLDERS.has(folder))
}

/**
 * All files that git tracks or would track, so everything in .gitignore is left out. Null outside a git repository.
 * @param {string} projectDir
 * @returns {Promise<string[] | null>}
 */
function listFilesWithGit(projectDir) {
  return gitPaths(projectDir, 'ls-files', '-z', '--cached', '--others', '--exclude-standard').catch(() => null)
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
