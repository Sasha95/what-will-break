import assert from 'node:assert/strict'
import { symlink } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { readTextInside } from '../src/tools/files.mjs'
import { createFolder } from './helpers.mjs'

test('reads the files of a folder, but nothing outside of it', async t => {
  const outside = await createFolder(t, { 'private-key': 'secret' })
  const folder = await createFolder(t, { 'src/main.js': 'code', '..names/can-begin-with-dots.js': 'code' })
  await symlink('src/main.js', join(folder, 'link.js'))
  await symlink('src', join(folder, 'folder'))
  await symlink(join(outside, 'private-key'), join(folder, 'config.json'))
  await symlink(outside, join(folder, 'config'))
  await symlink('nowhere', join(folder, 'broken.js'))

  for (const path of ['src/main.js', 'link.js', 'folder/main.js', '..names/can-begin-with-dots.js']) {
    assert.equal(await readTextInside(folder, path), 'code', path)
  }
  const outsidePath = join('..', outside.split('/').at(-1), 'private-key')
  for (const path of ['config.json', 'config/private-key', outsidePath, 'broken.js', 'missing.js', 'src']) {
    assert.equal(await readTextInside(folder, path), null, path)
  }
})
