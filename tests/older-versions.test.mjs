import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { installOlderVersions } from '../src/trial/older-versions.mjs'
import { createDependency, createFolder, mockDownloads } from './helpers.mjs'

const REASON = 'vue-tsc does not work with TypeScript 7 yet.'

/**
 * Asks for an older version of typescript in a project that has just got the new one.
 * @param {import('node:test').TestContext} t
 * @param {string} packageManager  code for Node that plays the package manager
 */
async function goBackTo(t, version, packageManager) {
  const folder = await createFolder(t, { 'package.json': { devDependencies: { typescript: '~7.1.2' } } })
  mockDownloads(t, { 'https://registry.npmjs.org/typescript/6.0.3': { version: '6.0.3' } })
  const typescript = createDependency('typescript', '5.2.2', '7.1.2')
  const trial = {
    copy: { folder },
    manager: { folder, install: [process.execPath, '-e', packageManager] },
    packages: [{ folder: '' }],
    upgraded: [typescript],
  }
  const wanted = [{ package: 'typescript', version, reason: REASON }]
  const result = await installOlderVersions(/** @type {any} */ (trial), [typescript], wanted)
  return { ...result, typescript, packageJson: await readFile(join(folder, 'package.json'), 'utf8') }
}

test('installs the older version', async t => {
  const { setBack, notes, typescript, packageJson } = await goBackTo(t, '6.0.3', '')
  const dependency = { ...typescript, target: [6, 0, 3], manifest: { version: '6.0.3' } }
  assert.deepEqual(setBack, [{ dependency, latest: [7, 1, 2], reason: REASON }])
  assert.deepEqual(notes, [])
  assert.equal(packageJson, '{"devDependencies":{"typescript":"~6.0.3"}}')
})

test('brings the new version back when the older one cannot be installed', async t => {
  const refusesOldOne = `
    const text = require('node:fs').readFileSync('package.json', 'utf8')
    if (text.includes('6.0.3')) throw new Error('No matching version')`
  const { setBack, notes, packageJson } = await goBackTo(t, '6.0.3', refusesOldOne)
  assert.deepEqual(setBack, [])
  assert.match(notes[0], /^The older versions of typescript cannot be installed: [^]*No matching version/)
  assert.equal(packageJson, '{"devDependencies":{"typescript":"~7.1.2"}}')
})

test('accepts only what is possible', async t => {
  const { setBack, notes } = await goBackTo(t, '6.0.99', 'throw new Error("must not run")')
  assert.deepEqual([setBack, notes], [[], ['typescript cannot get the version 6.0.99 instead of the new one.']])
})
