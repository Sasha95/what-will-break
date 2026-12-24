import assert from 'node:assert/strict'
import { readdir, symlink, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { findAnswer, fingerprint, forgetOldAnswers, keepAnswer } from '../src/tools/memory.mjs'
import { createFolder, setVariable } from './helpers.mjs'

const YESTERDAY = new Date(Date.now() - 25 * 60 * 60 * 1000)

/** Gives the test its own cache folder */
async function createCache(t) {
  const caches = await createFolder(t, {})
  setVariable(t, 'XDG_CACHE_HOME', caches)
  return join(caches, 'what-will-break')
}

test('keeps answers for a day', async t => {
  const cache = await createCache(t)
  assert.equal(await findAnswer('q1'), null)
  await forgetOldAnswers() // There is no folder yet

  await keepAnswer('q1', { places: [] })
  await keepAnswer('q2', '- removed render')
  assert.deepEqual(await findAnswer('q1'), { places: [] })
  assert.equal(await findAnswer('q2'), '- removed render')

  await utimes(join(cache, 'q1.json'), YESTERDAY, YESTERDAY)
  assert.equal(await findAnswer('q1'), null)
  await forgetOldAnswers()
  assert.deepEqual(await readdir(cache), ['q2.json'])
})

test('is not disturbed by another run that deletes old answers too', async t => {
  const cache = await createCache(t)
  await keepAnswer('q1', 'yes')
  await symlink('nowhere', join(cache, 'q2.json')) // It is in the list, but it cannot be found any more
  await forgetOldAnswers()
  assert.equal(await findAnswer('q1'), 'yes')
})

test('works without a cache folder', async t => {
  const folder = await createFolder(t, { file: '' })
  setVariable(t, 'XDG_CACHE_HOME', join(folder, 'file')) // Nothing can be written there
  await keepAnswer('q1', 'yes')
  assert.equal(await findAnswer('q1'), null)
  await forgetOldAnswers()
})

test('ignores a damaged answer', async t => {
  const cache = await createCache(t)
  await keepAnswer('q1', 'yes')
  await writeFile(join(cache, 'q1.json'), '{"places":')
  assert.equal(await findAnswer('q1'), null)
})

test('has another fingerprint for other data', () => {
  const fingerprints = [['ab', 'c'], ['a', 'bc'], ['abc'], ['abc', ''], []].map(fingerprint)
  assert.equal(new Set(fingerprints).size, 5)
  assert.equal(fingerprint(['a', 'b']), fingerprint(['a', 'b']))
})
