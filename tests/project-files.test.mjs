import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { currentFiles, filesAtCommit } from '../src/project/project-files.mjs'
import { createFolder, createRepository } from './helpers.mjs'

const sorted = async files => (await files.list()).sort()

test('lists the files of a folder, without packages, build output and hidden folders', async t => {
  const folder = await createFolder(t, {
    'src/App.tsx': '',
    'README.md': '',
    'node_modules/react/index.js': '',
    'packages/web/dist/bundle.js': '',
    '.cache/old.js': '',
  })
  const files = currentFiles(folder)
  assert.deepEqual(await sorted(files), ['README.md', 'src/App.tsx'])
  assert.equal(await files.read('missing.js'), null)
})

test('leaves out what git ignores', async t => {
  const folder = await createRepository(t, { '.gitignore': 'generated/', 'dist/bundle.js': '', 'src/old.js': '' })
  await writeFile(join(folder, 'src/new.js'), '')
  assert.deepEqual(await sorted(currentFiles(folder)), ['.gitignore', 'src/new.js', 'src/old.js'])
})

test('reads the files as they were at a commit', async t => {
  const folder = await createRepository(t, { 'web/package.json': 'old', 'web/gone.js': '', 'other.js': '' })
  await writeFile(join(folder, 'web/package.json'), 'new')
  await rm(join(folder, 'web/gone.js'))

  const files = await filesAtCommit(join(folder, 'web'), 'HEAD')
  assert.deepEqual(await sorted(files), ['gone.js', 'package.json'])
  assert.equal(await files.read('package.json'), 'old')
  assert.equal(await files.read('missing.json'), null)
})

test('compares a branch with the place where it began', async t => {
  const folder = await createRepository(t, { 'package.json': 'at the beginning' })
  const git = (...args) => execFileSync('git', args, { cwd: folder })
  const commit = async text => {
    await writeFile(join(folder, 'package.json'), text)
    git('commit', '--quiet', '--all', '--message', text)
  }
  git('branch', 'feature')
  await commit('somebody changed main')
  git('checkout', '--quiet', 'feature')
  await commit('our change')

  const files = await filesAtCommit(folder, 'main')
  assert.equal(await files.read('package.json'), 'at the beginning')
})

test('says when git does not know a commit', async t => {
  const folder = await createRepository(t, {})
  for (const commit of ['nowhere', '--help']) {
    await assert.rejects(filesAtCommit(folder, commit), { message: `git does not know the commit "${commit}"` })
  }
})
