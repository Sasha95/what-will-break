import assert from 'node:assert/strict'
import { rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { findSilencedChecks } from '../src/trial/silenced-checks.mjs'
import { asCopy, createRepository } from './helpers.mjs'

/** Changes a file, and returns what it switches off now */
async function change(t, before, after) {
  const folder = await createRepository(t, { 'app.js': before })
  await writeFile(join(folder, 'app.js'), after)
  return findSilencedChecks(asCopy(folder))
}

test('finds lines that switch off a check', async t => {
  assert.deepEqual(await change(t, 'a()\nit(b)', '// @ts-ignore\na()\nit.skip(b)'), [
    'app.js: // @ts-ignore',
    'app.js: it.skip(b)',
  ])
  const moreRules = await change(t, '// eslint-disable-line no-var', '// eslint-disable-line no-var, no-undef')
  assert.deepEqual(moreRules, ['app.js: // eslint-disable-line no-var, no-undef'])
  const allRules = await change(t, '/* eslint-disable no-var, no-undef */', '/* eslint-disable */')
  assert.deepEqual(allRules, ['app.js: /* eslint-disable */'])
})

test('says nothing when a line switches off as much as before, or less', async t => {
  assert.deepEqual(await change(t, '// eslint-disable-line old-name\na()', 'a()\n// eslint-disable-line new-name'), [])
  assert.deepEqual(await change(t, '// eslint-disable-line no-var, no-undef', '// eslint-disable-line no-undef'), [])
  assert.deepEqual(await change(t, '/* eslint-disable */', '/* eslint-disable no-var -- it is old */'), [])
})

test('finds deleted tests', async t => {
  const folder = await createRepository(t, { 'app.js': '', 'tests/app.js': '', 'tests/data.json': '{}' })
  await Promise.all(['app.js', 'tests/app.js', 'tests/data.json'].map(file => rm(join(folder, file))))
  assert.deepEqual(await findSilencedChecks(asCopy(folder)), ['tests/app.js was deleted'])
})
