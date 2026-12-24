// A copy of the whole git repository in a temporary folder. The upgrade is tried there, so the original stays as it is,
// whatever happens.

import { appendFile, cp, rm } from 'node:fs/promises'
import { basename, join, relative } from 'node:path'
import { isSnapshot } from '../project/source-files.mjs'
import { readTextInside } from '../tools/files.mjs'
import { git, gitPaths } from '../tools/git.mjs'
import { createTemporaryFolder } from '../tools/temporary-folder.mjs'

/**
 * @typedef {object} ProjectCopy
 * @property {string} folder  the project folder
 * @property {string} topFolder  the top folder of the repository. In a monorepo it can be above the project folder.
 * @property {string} original  the top folder of the original repository
 * @property {string} start  the commit where the upgrade begins
 * @property {Set<string>} changedByScripts  the files that the scripts of the project have changed themselves, relative
 *   to the project folder
 * @property {() => Promise<void>} remove
 */

const NEVER_COMMITTED = ['node_modules', '.pnpm-store']
const ENVIRONMENT_FILES = '.env*' // Usually git ignores them, but tests can need them

// Hooks and signatures are for the user's own commits
const WITHOUT_HOOKS = ['-c', 'core.hooksPath=/dev/null']
const COMMIT = [...WITHOUT_HOOKS, 'commit', '--quiet', '--no-gpg-sign']

/**
 * @param {string} projectDir
 * @param {boolean} withUncommitted  whether to copy also what is not committed yet. When not, there must not be any
 *   uncommitted changes, because the user would miss them in the result.
 * @returns {Promise<ProjectCopy>}
 */
export async function copyProject(projectDir, withUncommitted) {
  const original = await findTopFolder(projectDir)
  if (!withUncommitted) await refuseUncommittedChanges(original)

  const temporary = await createTemporaryFolder()
  try {
    const topFolder = join(temporary.path, basename(original))
    await git(original, ...WITHOUT_HOOKS, 'clone', '--quiet', '--shared', original, topFolder)
    await ignoreFiles(topFolder, NEVER_COMMITTED)
    await copyAuthor(original, topFolder)
    await copyEnvironmentFiles(original, topFolder)
    if (withUncommitted) await copyUncommittedChanges(original, topFolder)

    const start = (await git(topFolder, 'rev-parse', 'HEAD')).trim()
    const folder = join(topFolder, relative(original, projectDir))
    return { folder, topFolder, original, start, changedByScripts: new Set(), remove: temporary.remove }
  } catch (error) {
    await temporary.remove()
    throw error
  }
}

/** @param {string} projectDir */
async function findTopFolder(projectDir) {
  try {
    const topFolder = await git(projectDir, 'rev-parse', '--show-toplevel')
    await git(projectDir, 'rev-parse', '--verify', 'HEAD')
    return topFolder.trimEnd()
  } catch {
    throw new Error('--try and --fix need a git repository with at least one commit')
  }
}

/** @param {string} original */
async function refuseUncommittedChanges(original) {
  const status = await git(original, 'status', '--porcelain', '--untracked-files=no', '--ignore-submodules=all')
  if (status === '') return
  throw new Error(`--fix begins at your last commit, so commit or stash your changes first:\n${status.trimEnd()}`)
}

/**
 * The user is the author of the commits in the copy too, because --fix hands them over.
 * @param {string} original
 * @param {string} topFolder
 */
async function copyAuthor(original, topFolder) {
  for (const [setting, fallback] of [
    ['user.name', 'what-will-break'],
    ['user.email', 'what-will-break@localhost'],
  ]) {
    const value = await git(original, 'config', setting).catch(() => fallback)
    await git(topFolder, 'config', setting, value.trim())
  }
}

/**
 * A link becomes a file, so that no script in the copy can change what it leads to.
 * @param {string} original
 * @param {string} topFolder
 */
async function copyEnvironmentFiles(original, topFolder) {
  const onlyThese = [`:(glob)**/${ENVIRONMENT_FILES}`, ':(glob,exclude)**/node_modules/**']
  const ignored = ['--others', '--ignored', '--exclude-standard']
  for (const path of await gitPaths(original, 'ls-files', '-z', ...ignored, '--', ...onlyThese)) {
    const copied = cp(join(original, path), join(topFolder, path), { dereference: true })
    await copied.catch(() => null) // A link can lead nowhere. When a script needs the file, it will say so.
  }
}

/**
 * Brings the copy to the state of the original, and commits that, so that it does not get mixed up with the upgrade.
 * @param {string} original
 * @param {string} topFolder
 */
async function copyUncommittedChanges(original, topFolder) {
  const all = ['--no-renames', '--untracked-files=all', '--ignore-submodules=all']
  for (const line of await gitPaths(original, 'status', '--porcelain', '-z', ...all)) {
    const path = line.slice(3) // " M changed.js", " D deleted.js", "?? new.js"
    if (path.endsWith('/')) continue // Another repository inside this one
    await rm(join(topFolder, path), { force: true })
    await cp(join(original, path), join(topFolder, path), { verbatimSymlinks: true }).catch(ignoreMissingFile)
  }
  await git(topFolder, 'add', '--all')
  await git(topFolder, ...COMMIT, '--allow-empty', '--message', 'Changes that are not committed yet')
}

/** @param {NodeJS.ErrnoException} error  from copying a file that the user has deleted */
function ignoreMissingFile(error) {
  if (error.code !== 'ENOENT') throw error
}

/**
 * Lets git ignore files, without changing the .gitignore of the project.
 * @param {string} topFolder
 * @param {string[]} patterns
 */
async function ignoreFiles(topFolder, patterns) {
  await appendFile(join(topFolder, '.git', 'info', 'exclude'), patterns.map(pattern => `${pattern}\n`).join(''))
}

/**
 * Undoes everything that has happened in the copy since the start. The installed packages go too, because old ones that
 * stay behind could hide that a new version needs something else.
 * @param {ProjectCopy} copy
 */
export async function undoAllChanges({ topFolder, start }) {
  await git(topFolder, 'reset', '--quiet', '--hard', start)
  await git(topFolder, 'clean', '--quiet', '-ffdx', '--exclude', ENVIRONMENT_FILES)
}

/**
 * Claude cannot delete files, so it empties the ones that the project does not need any more. This deletes them.
 * @param {ProjectCopy} copy  with changes that are not accepted yet
 */
export async function deleteEmptiedFiles({ topFolder }) {
  for (const path of await gitPaths(topFolder, 'diff', '--name-only', '--no-renames', '--diff-filter=M', '-z')) {
    const text = await readTextInside(topFolder, path)
    if (text?.trim() === '') await rm(join(topFolder, path))
  }
}

/**
 * Makes everything that has changed until now a part of the upgrade.
 * @param {ProjectCopy} copy
 */
export async function acceptChanges({ topFolder }) {
  await git(topFolder, 'add', '--all')
}

/**
 * A text that stands for all accepted changes: it stays the same as long as none are added.
 * @param {ProjectCopy} copy
 */
export function acceptedState({ topFolder }) {
  return git(topFolder, 'write-tree')
}

/**
 * Makes what the scripts have changed a part of the upgrade: a linter can repair files of the project, for example.
 * @param {ProjectCopy} copy
 */
export async function acceptChangesOfScripts(copy) {
  await ignoreNewFiles(copy)
  const changed = await gitPaths(copy.folder, 'diff', '--name-only', '--no-renames', '--relative', '-z')
  changed.forEach(file => copy.changedByScripts.add(file))
  await acceptChanges(copy)
}

/**
 * Keeps new files out of the upgrade when nobody has accepted them. After the scripts have run, these are their
 * reports, caches and other results. Only snapshots belong to the tests.
 * @param {ProjectCopy} copy
 */
export async function ignoreNewFiles({ topFolder }) {
  const paths = await gitPaths(topFolder, 'ls-files', '-z', '--others', '--exclude-standard')
  const results = paths.filter(path => !isSnapshot(path))
  await ignoreFiles(
    topFolder,
    results.map(path => `/${path.replace(/[*?[\]\\]/g, '\\$&')}`),
  )
}

/**
 * Commits the accepted changes, if there are any.
 * @param {ProjectCopy} copy
 * @param {string} message
 */
export async function commitChanges({ topFolder }, message) {
  const changed = await gitPaths(topFolder, 'diff', '--cached', '--name-only', '-z')
  if (changed.length > 0) await git(topFolder, ...COMMIT, '--message', message)
}

/**
 * The files that the upgrade has changed, relative to the project folder.
 * @param {ProjectCopy} copy
 */
export function listChangedFiles({ folder, start }) {
  return gitPaths(folder, 'diff', '--name-only', '--no-renames', '--relative', '-z', start)
}

/**
 * What the upgrade has changed in a file, in git's format, without the lines around the changes.
 * @param {ProjectCopy} copy
 * @param {string} file  relative to the project folder
 */
export function diffOf({ folder, start }, file) {
  return git(folder, 'diff', '--unified=0', '--no-renames', '--no-ext-diff', '--no-color', start, '--', file)
}

/**
 * Finds the line of the original file that belongs to a line of the changed file. Null when the file is new.
 * @param {ProjectCopy} copy
 * @param {string} file  relative to the project folder
 * @param {number} line
 */
export async function findOriginalLine(copy, file, line) {
  const diff = await diffOf(copy, file)
  if (/^new file mode/m.test(diff)) return null
  if (/^deleted file mode/m.test(diff)) return 1

  // Every "@@ -12,3 +14,2 @@" says: the 3 lines from line 12 on became the 2 lines from line 14 on. Without a number of
  // lines it is one line. When the number is 0, the line is the one before.
  let shift = 0
  for (const [, ...numbers] of diff.matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm)) {
    const [oldStart, oldCount, newStart, newCount] = numbers.map(number => Number(number ?? 1))
    const isBefore = line < newStart || (newCount === 0 && line === newStart)
    if (isBefore) break
    if (line < newStart + newCount) return Math.max(1, oldStart + Math.min(line - newStart, Math.max(oldCount - 1, 0)))
    shift += oldCount - newCount
  }
  return line + shift
}

/**
 * Puts the commits of the copy into a new branch of the original repository.
 * @param {ProjectCopy} copy
 * @param {string} name  gets a number at its end when there is such a branch already
 * @returns {Promise<string>} the name of the branch
 */
export async function createBranch({ topFolder, original }, name) {
  let branch = name
  for (let number = 2; await hasBranch(original, branch); number++) branch = `${name}-${number}`
  await git(original, 'fetch', '--quiet', '--no-tags', '--no-write-fetch-head', topFolder, `HEAD:refs/heads/${branch}`)
  return branch
}

/**
 * @param {string} repository
 * @param {string} branch
 */
async function hasBranch(repository, branch) {
  try {
    await git(repository, 'show-ref', '--verify', '--quiet', `refs/heads/${branch}`)
    return true
  } catch {
    return false
  }
}
