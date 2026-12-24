import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  acceptChanges,
  commitChanges,
  copyProject,
  createBranch,
  deleteEmptiedFiles,
  findOriginalLine,
  ignoreNewFiles,
  listChangedFiles,
  undoAllChanges,
} from '../src/trial/project-copy.mjs'
import { createFolder, createRepository, setVariable } from './helpers.mjs'

const git = (folder, ...args) => execFileSync('git', args, { cwd: folder, encoding: 'utf8' }).trim()

/** Copies a project, and removes the copy after the test */
async function copyForTest(t, project, withUncommitted = true) {
  const copy = await copyProject(project, withUncommitted)
  t.after(copy.remove)
  return copy
}

const readIn = (folder, file) => readFile(join(folder, file), 'utf8')

test('copies the project with everything that is not committed yet', async t => {
  const project = await createRepository(t, {
    '.gitignore': 'node_modules\n.env*\ndist\n',
    'changed.js': 'old',
    'deleted.js': '1',
    'packages/web/package.json': '{}',
  })
  await writeFile(join(project, 'changed.js'), 'new')
  await rm(join(project, 'deleted.js'))
  await writeFile(join(project, 'packages/web/nëw file.js'), 'export {}')
  await symlink('changed.js', join(project, 'link.js'))
  await writeFile(join(project, '.env.test'), 'PORT=1')
  for (const folder of ['node_modules/pkg', 'dist']) await mkdir(join(project, folder), { recursive: true })
  await writeFile(join(project, 'node_modules/pkg/.env'), '')
  await writeFile(join(project, 'dist/index.js'), '')

  const copy = await copyForTest(t, join(project, 'packages/web'))

  assert.equal(copy.folder, join(copy.topFolder, 'packages/web'))
  assert.equal(await readIn(copy.topFolder, 'changed.js'), 'new')
  assert.equal(await readIn(copy.topFolder, 'link.js'), 'new')
  assert.equal(await readIn(copy.topFolder, '.env.test'), 'PORT=1')
  assert.equal(await readIn(copy.folder, 'nëw file.js'), 'export {}')
  for (const path of ['deleted.js', 'node_modules', 'dist']) assert.equal(existsSync(join(copy.topFolder, path)), false)
  assert.equal(git(copy.topFolder, 'status', '--porcelain'), '')
  assert.deepEqual(await listChangedFiles(copy), [])
  // The original has not changed
  assert.equal(git(project, 'log', '--oneline').split('\n').length, 1)
  assert.match(git(project, 'status', '--porcelain'), /M changed\.js/)
})

test('copies linked environment files, so that scripts cannot change the originals', async t => {
  const outside = await createFolder(t, { 'shared.env': 'A=1' })
  const project = await createRepository(t, { '.gitignore': '.env*' })
  await symlink(join(outside, 'shared.env'), join(project, '.env'))
  await symlink('nowhere', join(project, '.env.local'))

  const copy = await copyForTest(t, project)
  await writeFile(join(copy.folder, '.env'), 'A=2')
  assert.equal(await readIn(outside, 'shared.env'), 'A=1')
})

test('refuses uncommitted changes when the result becomes a branch', async t => {
  const project = await createRepository(t, { 'index.js': 'old' })
  await writeFile(join(project, 'notes.txt'), 'A new file does not matter')
  await copyForTest(t, project, false)

  await writeFile(join(project, 'index.js'), 'new')
  await assert.rejects(copyProject(project, false), /commit or stash your changes first:\n M index\.js/)
})

test('explains that it needs git', async t => {
  const folder = await createFolder(t, { 'package.json': '{}' })
  await assert.rejects(copyProject(folder, true), /need a git repository with at least one commit/)
})

test('goes back to the start', async t => {
  const project = await createRepository(t, { 'index.js': 'old', '.gitignore': 'dist' })
  await writeFile(join(project, '.env'), 'A=1')
  const copy = await copyForTest(t, project)
  await mkdir(join(copy.folder, 'node_modules'))
  await mkdir(join(copy.folder, 'dist'))
  for (const file of ['index.js', 'new.js', 'dist/index.js', 'node_modules/index.js']) {
    await writeFile(join(copy.folder, file), 'new')
  }
  await acceptChanges(copy)

  await undoAllChanges(copy)

  assert.equal(await readIn(copy.folder, 'index.js'), 'old')
  assert.equal(await readIn(copy.folder, '.env'), 'A=1')
  for (const path of ['new.js', 'dist', 'node_modules']) assert.equal(existsSync(join(copy.folder, path)), false)
})

test('runs no git hooks', async t => {
  const project = await createRepository(t, { 'index.js': 'old' })
  const copy = await copyForTest(t, project)
  await mkdir(join(copy.folder, 'hooks'))
  for (const hook of ['pre-commit', 'post-commit']) {
    await writeFile(join(copy.folder, 'hooks', hook), '#!/bin/sh\ntouch hook-was-here\nexit 1\n', { mode: 0o755 })
  }
  git(copy.folder, 'config', 'core.hooksPath', 'hooks') // This is what Husky does when the packages are installed

  await acceptChanges(copy)
  await commitChanges(copy, 'With hooks')

  assert.equal(git(copy.folder, 'log', '-1', '--format=%s'), 'With hooks')
  assert.equal(existsSync(join(copy.folder, 'hook-was-here')), false)
})

test('leaves the original alone, also when a git hook has started this tool', async t => {
  const project = await createRepository(t, { 'index.js': 'old' })
  setVariable(t, 'GIT_DIR', join(project, '.git'))
  setVariable(t, 'GIT_INDEX_FILE', join(project, '.git', 'index'))

  const copy = await copyForTest(t, project)
  await writeFile(join(copy.folder, 'index.js'), 'new')
  await acceptChanges(copy)
  await commitChanges(copy, 'Only in the copy')

  assert.equal(git(project, 'log', '--format=%s'), 'First commit')
  assert.equal(git(project, 'status', '--porcelain'), '')
})

test('puts the accepted files into a new branch, without the results of scripts', async t => {
  const project = await createRepository(t, { 'index.js': 'old', 'tsconfig.json': '{}' })
  git(project, 'branch', 'upgrade')
  const copy = await copyForTest(t, project, false)

  await writeFile(join(copy.folder, 'index.js'), 'new')
  await acceptChanges(copy)
  await commitChanges(copy, 'First')
  await commitChanges(copy, 'Nothing has changed since then')
  await writeFile(join(copy.folder, 'eslint.config.js'), 'export default []')
  await acceptChanges(copy)
  await writeFile(join(copy.folder, 'report [1].html'), 'made by a script')
  await writeFile(join(copy.folder, 'tsconfig.json'), '{ "changed": "by a script" }')
  await ignoreNewFiles(copy)
  await acceptChanges(copy)
  await commitChanges(copy, 'Second')

  assert.equal(await createBranch(copy, 'upgrade'), 'upgrade-2')
  assert.equal(await createBranch(copy, 'other'), 'other')
  assert.equal(
    git(project, 'log', '--format=%s by %an', 'upgrade-2'),
    'Second by Test\nFirst by Test\nFirst commit by Test',
  )
  assert.equal(git(project, 'diff', '--name-only', 'main', 'upgrade-2'), 'eslint.config.js\nindex.js\ntsconfig.json')
  // The user's files stay as they are
  assert.equal(git(project, 'status', '--porcelain'), '')
  assert.equal(git(project, 'branch', '--show-current'), 'main')
  assert.equal(await readIn(project, 'index.js'), 'old')
})

test('deletes the files that somebody has emptied', async t => {
  const project = await createRepository(t, { '.eslintrc.json': '{\n}', 'empty.js': '', 'index.js': 'old' })
  const copy = await copyForTest(t, project)
  await writeFile(join(copy.folder, '.eslintrc.json'), '\n')
  await writeFile(join(copy.folder, 'index.js'), 'new')
  await writeFile(join(copy.folder, 'new.js'), '')

  await deleteEmptiedFiles(copy)
  await acceptChanges(copy)

  assert.equal(git(copy.folder, 'status', '--porcelain'), 'D  .eslintrc.json\nM  index.js\nA  new.js')
  assert.equal(await findOriginalLine(copy, '.eslintrc.json', 1), 1)
})

test('finds the original line of a changed one', async t => {
  const project = await createRepository(t, { 'a.js': '1\n2\n3\n4\n5\n6\n7\n8\n' })
  const copy = await copyForTest(t, project)
  // Line 2 became two lines, line 4 is gone, a new line stands after line 6
  await writeFile(join(copy.folder, 'a.js'), '1\n2a\n2b\n3\n5\n6\nnew\n7\n8\n')
  await writeFile(join(copy.folder, 'new.js'), '1\n')
  await acceptChanges(copy)

  const lines = await Promise.all([1, 2, 3, 4, 5, 6, 7, 8, 9].map(line => findOriginalLine(copy, 'a.js', line)))
  assert.deepEqual(lines, [1, 2, 2, 3, 5, 6, 6, 7, 8])
  assert.equal(await findOriginalLine(copy, 'new.js', 1), null)
})
